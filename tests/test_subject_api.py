"""End-to-end subject check over the API: stub the public fetch (offline),
run the check job, and verify the ingest isolation, the analysis, the
aggregated report, and the single-flight guards (reuse same player, replace
another player, cancel, 404)."""
from concurrent.futures import ThreadPoolExecutor
import pathlib
import threading
import time

import pytest
from fastapi.testclient import TestClient

from chessstats.api import create_app
from chessstats.core.contracts import GameInventoryEntry, RawPayload
from chessstats.db import open_db
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.sources.lichess import LichessAdapter, _split_stream

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
CC = "remylavergne"
SUBJECT = "Ludi_KZ"          # the fixture lichess game's opponent

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


class StubAdapter(ChessComAdapter):
    """Serves the first fixture archive from disk (no network)."""

    def list_inventory(self, account, since_utc_ms=None):
        f = self._files()[0]
        ym = f.stem.replace("archive_", "").replace("_", "/")
        return [GameInventoryEntry(source_game_id=ym, last_modified_utc_ms=0)]

    def fetch(self, account, source_game_ids):
        payloads, games = [], []
        for ym in source_game_ids:
            f = next(x for x in self._files()
                     if x.name == f"archive_{ym.replace('/', '_')}.json")
            content = f.read_bytes()
            parsed = self.parse_archive(content)
            payloads.append(RawPayload(
                kind="archive",
                url=f"https://www.chess.com/pub/player/{account}/games/{ym}",
                content=content, source="chesscom",
                fetched_utc_ms=int(time.time() * 1000),
                source_game_ids=[g.source_game_id for g in parsed]))
            games.extend(parsed)
        return payloads, games

    @staticmethod
    def _files():
        return [sorted(FIX.glob("archive_*.json"))[0]]


class StubLichessAdapter(LichessAdapter):
    """Serves the fixture PGN stream; fetch_recent truncates it the way the
    real API's max= does (the stream is 4 games; the check asks for 20).
    Set `gate` to hold the fetch inside a running job (single-flight tests)."""

    gate: threading.Event | None = None

    def validate_account(self, account):
        pass

    def fetch_recent(self, account, limit=20):
        if self.gate is not None:
            self.gate.wait(15)
        text = (FIX / "lichess_stream.pgn").read_text()
        gs = []
        for block in _split_stream(text):
            try:
                gs.append(self.parse_pgn_game(block))
            except Exception:
                pass
        return [RawPayload(kind="pgn",
                           url=f"https://lichess.org/api/games/user/{account}",
                           content=text.encode(), source="lichess",
                           fetched_utc_ms=int(time.time() * 1000),
                           source_game_ids=[g.source_game_id for g in gs])], gs[:limit]


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    db = tmp_path_factory.mktemp("subjapi") / "subj.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     lichess_adapter_factory=StubLichessAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     auto_coach=False)
    return TestClient(app), db


def _wait_job(c: TestClient, job_id: int, timeout=240) -> dict:
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = c.get(f"/jobs/{job_id}").json()
        if j["status"] in ("complete", "failed", "cancelled"):
            return j
        time.sleep(0.3)
    raise TimeoutError(f"job {job_id} not done")


def test_subject_check_end_to_end(client):
    c, db = client
    # bootstrap the session library first (one chess.com archive)
    job = _wait_job(c, c.post("/refresh", json={"username": CC,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]

    # the subject check: fetch Ludi_KZ's recent games (the fixture stream),
    # ingest under the session, analyze
    r = c.post("/fairplay/subject/check",
               json={"source": "lichess", "username": SUBJECT, "limit": 20})
    assert r.status_code == 200, r.text
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    import json
    cur = json.loads(job["cursor"])
    assert cur["fetched"] >= 1
    assert cur["new_games"] >= 1          # the fixture game was new

    # ingest isolation: the subject's game did NOT attach to the session's
    # self player (its white side is thibault, the fixture's self handle —
    # that side is the session's; the SUBJECT side is an opponent row)
    conn = open_db(db)
    try:
        kinds = conn.execute(
            """SELECT p.source_username, p.kind FROM player p
               JOIN game_player gp ON gp.player_id=p.id
               JOIN game g ON g.id=gp.game_id
               WHERE g.source='lichess'""").fetchall()
        assert any(r["kind"] == "opponent" and r["source_username"] == SUBJECT
                   for r in kinds)
        # no self player was created for the subject
        assert conn.execute(
            "SELECT COUNT(*) c FROM player WHERE kind='self' "
            "AND source_username=?", (SUBJECT,)).fetchone()["c"] == 0
    finally:
        conn.close()

    # the report: the subject's recent games, aggregated
    rep = c.get("/fairplay/subject/report",
                params={"source": "lichess", "username": SUBJECT}).json()
    assert rep["username"] == SUBJECT
    assert rep["games_found"] >= 1
    assert rep["games_analyzed"] >= 1
    assert rep["verdict"] in ("clear", "watch", "elevated", "strong",
                              "insufficient_data")
    assert rep["per_game"][0]["game_id"] >= 1
    assert isinstance(rep["caveats"], list) and rep["caveats"]
    # the 120-decision guard: the fixture games are short, so the verdict
    # must refuse to conclude rather than flag
    if not rep["enough_data"]:
        assert rep["verdict"] == "insufficient_data"

    # an unknown source is rejected
    r2 = c.post("/fairplay/subject/check",
                json={"source": "chess", "username": "x"})
    assert r2.status_code == 422

    # 404 for a player with no games in the DB
    r3 = c.get("/fairplay/subject/report",
               params={"source": "lichess", "username": "no_such_player"})
    assert r3.status_code == 404


def _wait_running(c: TestClient, job_id: int, timeout=10.0) -> None:
    t0 = time.time()
    while time.time() - t0 < timeout:
        if c.get(f"/jobs/{job_id}").json()["status"] == "running":
            return
        time.sleep(0.05)
    raise TimeoutError(f"job {job_id} never started")


def test_subject_check_reuse_replace_cancel(client):
    """Single-flight without the 409 dead-end: same player reuses the
    running job, another player cancels it and replaces it, and an explicit
    cancel stops a running check."""
    c, _ = client
    gate = threading.Event()
    StubLichessAdapter.gate = gate
    try:
        # 1. two simultaneous clicks (React StrictMode double-fires the
        # effect in dev) while the stub fetch holds the job in `running`:
        # ONE job is created, one caller launches and the other reuses it
        with ThreadPoolExecutor(max_workers=2) as ex:
            rs = list(ex.map(lambda _: c.post(
                "/fairplay/subject/check",
                json={"source": "lichess", "username": "Ludi_KZ"}), range(2)))
        assert all(r.status_code == 200 for r in rs), [r.text for r in rs]
        ids = {r.json()["job_id"] for r in rs}
        assert len(ids) == 1, [r.json() for r in rs]
        j1 = ids.pop()
        assert sum(1 for r in rs if not r.json()["reused"]) == 1
        _wait_running(c, j1)

        # 2. same player again (any case) → the same job, reused: no 409,
        # no duplicate fetch
        r2 = c.post("/fairplay/subject/check",
                    json={"source": "lichess", "username": "ludi_kz"})
        assert r2.status_code == 200
        assert r2.json()["job_id"] == j1 and r2.json()["reused"] is True

        # 3. another player → the running job is cancelled, a new one starts
        r3 = c.post("/fairplay/subject/check",
                    json={"source": "lichess", "username": "Other_Player"})
        assert r3.status_code == 200
        j2 = r3.json()["job_id"]
        assert j2 != j1 and r3.json()["replaced"] == j1

        # release the fetch: j1 sees the cancel flag after its fetch and
        # finishes cancelled; j2 then takes the lock and completes
        gate.set()
        assert _wait_job(c, j1)["status"] == "cancelled"
        job2 = _wait_job(c, j2)
        assert job2["status"] == "complete", job2["error"]

        # 4. explicit cancel of a running check
        gate.clear()
        r4 = c.post("/fairplay/subject/check",
                    json={"source": "lichess", "username": "Third_Player"})
        j3 = r4.json()["job_id"]
        _wait_running(c, j3)
        rc = c.post("/fairplay/subject/cancel", json={"job_id": j3})
        assert rc.status_code == 200 and rc.json()["cancel_requested"] is True
        gate.set()
        assert _wait_job(c, j3)["status"] == "cancelled"

        # 5. unknown job → 404
        r404 = c.post("/fairplay/subject/cancel", json={"job_id": 999999})
        assert r404.status_code == 404
    finally:
        StubLichessAdapter.gate = None
        gate.set()