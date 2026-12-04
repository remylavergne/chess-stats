"""End-to-end two-site session over the API: bootstrap a chess.com library,
link a lichess handle (stubbed validation + stubbed stream fetch), refresh
again, and check the lichess games land analyzed in the SAME library with
source tags, session-keyed reads, and the original-game url."""
import json
import pathlib
import time

import pytest
from fastapi.testclient import TestClient

from chessstats.api import create_app
from chessstats.db import open_db
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.sources.lichess import LichessAdapter, _split_stream
from chessstats.core.contracts import GameInventoryEntry, RawPayload

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
CC = "remylavergne"
LI = "thibault"

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


class StubAdapter(ChessComAdapter):
    """Serves the first fixture archive from disk (no network)."""

    def list_inventory(self, account, since_utc_ms=None):
        f = self._files()[0]
        ym = f.stem.replace("archive_", "").replace("_", "/")
        return [GameInventoryEntry(source_game_id=ym,
                                   last_modified_utc_ms=0)]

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
        return [sorted(FIX.glob("archive_*.json"))[-1]]

    def validate_account(self, account):
        pass


class StubLichessAdapter(LichessAdapter):
    """Serves the fixture PGN stream as one export block; validation is a
    no-op (offline tests must not touch lichess)."""

    def validate_account(self, account):
        pass

    def list_inventory(self, account, since_utc_ms=None):
        return [GameInventoryEntry(source_game_id="1577836800000",  # 2020-01-01
                                   last_modified_utc_ms=0)]

    def fetch(self, account, source_game_ids):
        text = (FIX / "lichess_stream.pgn").read_text()
        gs = []
        for block in _split_stream(text):
            try:
                gs.append(self.parse_pgn_game(block))
            except Exception:
                pass
        wm = source_game_ids[0]
        return [RawPayload(kind="pgn",
                           url=f"https://lichess.org/api/games/user/{account}?since={wm}",
                           content=text.encode(), source="lichess",
                           fetched_utc_ms=int(time.time() * 1000),
                           source_game_ids=[g.source_game_id for g in gs])], gs


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    db = tmp_path_factory.mktemp("liapi") / "two-site.db"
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
        if j["status"] in ("complete", "failed"):
            return j
        time.sleep(0.3)
    raise TimeoutError(f"job {job_id} not done")


def test_bootstrap_chesscom_only(client):
    c, _ = client
    job = _wait_job(c, c.post("/refresh", json={"username": CC,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]
    accs = c.get("/accounts").json()
    assert [a["username"] for a in accs] == [CC]
    assert accs[0]["lichess_username"] is None
    assert c.get("/games", params={"account": CC}).json()
    assert all(g["source"] == "chesscom" for g in
               c.get("/games", params={"account": CC, "limit": 500}).json())


def test_link_rejects_unknown_session(client):
    c, _ = client
    r = c.post("/sessions", json={"username": "nobody", "add_username": LI})
    assert r.status_code == 404


def test_link_lichess_handle(client):
    c, _ = client
    r = c.post("/sessions", json={"username": CC, "add_source": "lichess",
                                  "add_username": LI})
    assert r.status_code == 200, r.text
    assert r.json()["names"] == {"chesscom": CC, "lichess": LI}
    # same handle twice -> refused
    assert c.post("/sessions", json={"username": CC, "add_source": "lichess",
                                     "add_username": LI}).status_code == 422
    # either handle names the same session
    assert c.get("/accounts").json()[0]["lichess_username"] == LI


def test_second_refresh_pulls_lichess_into_one_library(client):
    c, db = client
    before = c.get("/games/count", params={"account": CC}).json()["count"]
    job = _wait_job(c, c.post("/refresh", json={"username": CC,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]
    cur = json.loads(job["cursor"])
    assert cur["lichess_since"]                      # watermark recorded
    assert cur["new_games"] >= 3                     # fixture CHESS games

    games = c.get("/games", params={"account": CC, "limit": 500}).json()
    li = [g for g in games if g["source"] == "lichess"]
    # the flagged three-check game is stored (source='lichess') but has no
    # player rows, so it never surfaces in the list — same as chess.com's 960
    assert len(li) == 3
    assert {g["source_game_id"] for g in li} == {
        "fR6uuB0q", "6gxJT6jm", "my1hdwB0"}
    assert c.get("/games/count", params={"account": CC}).json()["count"] == before + 3

    # a lichess game is analyzed and labelled like any other
    blitz = next(g for g in li if g["source_game_id"] == "fR6uuB0q")
    assert blitz["analyzed"] == 1 and blitz["plies"] > 20
    assert blitz["time_class"] == "blitz" and blitz["opening_eco"]
    a = c.get(f"/games/{blitz['id']}/analysis", params={"account": LI}).json()
    assert a["source"] == "lichess"
    assert a["url"] == "https://lichess.org/fR6uuB0q"
    assert {m["label"] for m in a["moves"]} <= {
        "blunder", "mistake", "inaccuracy", "dubious", "good", "excellent",
        "best", "brilliant"}
    # lichess-scale accuracy computed for the new games too
    assert blitz["lichess_accuracy"] is not None

    # the flagged variant game is stored (reason in source_extra) but has no
    # player rows, so it never surfaces in a session-scoped list
    three = open_db(db).execute("SELECT source_extra e FROM game WHERE source_game_id="
                                "'VwZJhurC' AND source='lichess'").fetchone()
    assert "rules=3check" in three["e"]

    # both handles read the SAME library (session-scoped)
    assert (c.get("/games", params={"account": LI, "limit": 500}).json()
            == games)
    st_cc = c.get("/games/stats", params={"account": CC}).json()
    st_li = c.get("/games/stats", params={"account": LI}).json()
    assert st_cc["games"] == st_li["games"] == len(games)

    # self rows of both sites carry the same player id (one identity)
    rows = open_db(db).execute(
        """SELECT DISTINCT gp.player_id FROM game_player gp
           JOIN game g ON g.id=gp.game_id
           JOIN player p ON p.id=gp.player_id WHERE p.kind='self'""").fetchall()
    assert len(rows) == 1


def test_unlink_keeps_games_and_one_handle_rule(client):
    c, _ = client
    sess = c.get("/accounts").json()[0]
    r = c.delete(f"/sessions/{sess['self_player_id']}/source",
                 params={"source": "chesscom"})
    assert r.json() == {"ok": True, "kept_sources": ["lichess"]}
    # last handle cannot go
    assert c.delete(f"/sessions/{sess['self_player_id']}/source",
                    params={"source": "lichess"}).status_code == 422
    # unknown source for that session
    assert c.delete(f"/sessions/{sess['self_player_id']}/source",
                    params={"source": "chesscom"}).status_code == 404
    # imported games stay (they belong to the session, not the handle)
    li = [g for g in c.get("/games", params={"account": LI, "limit": 500}).json()
          if g["source"] == "lichess"]
    assert len(li) == 3
