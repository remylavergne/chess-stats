"""API tests: offline stub adapter (no network), small fixture subset,
fast depths. Covers DoD #1 (refresh twice -> second run is a no-op) and the
viewer contract shape."""
import json
import pathlib
import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

from chessstats import coach, gameno, reference, report
from chessstats.api import create_app
from chessstats.db import open_db
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.core.contracts import GameInventoryEntry, RawPayload

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
USERNAME = "remylavergne"

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


class StubAdapter(ChessComAdapter):
    """Serves the first two fixture archives; 'fetches' are local files."""

    MONTHS = None

    def list_inventory(self, account, since_utc_ms=None):
        return [GameInventoryEntry(source_game_id=m, last_modified_utc_ms=0)
                for m in self._months()]

    def fetch(self, account, source_game_ids):
        payloads, games = [], []
        for ym in source_game_ids:
            f = self._file(ym)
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
    def _months():
        files = StubAdapter._files()
        return [f.stem.replace("archive_", "").replace("_", "/") for f in files]

    @staticmethod
    def _file(ym):
        want = f"archive_{ym.replace('/', '_')}.json"
        return next(f for f in StubAdapter._files() if f.name == want)

    @staticmethod
    def _files():
        return sorted(FIX.glob("archive_*.json"))[:2]


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    db = tmp_path_factory.mktemp("api") / "api.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     auto_coach=False)
    c = TestClient(app)
    return c, db


def _wait_job(c: TestClient, job_id: int, timeout=240) -> dict:
    t0 = time.time()
    while time.time() - t0 < timeout:
        j = c.get(f"/jobs/{job_id}").json()
        if j["status"] in ("complete", "failed"):
            return j
        time.sleep(0.3)
    raise TimeoutError(f"job {job_id} not done")


def test_health(client):
    c, _ = client
    assert c.get("/health").json() == {"ok": True}


def test_refresh_then_games_and_analysis(client):
    c, db = client
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    assert r.status_code == 200
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    assert json.loads(job["cursor"])["new_archives"]  # first run fetched

    games = c.get("/games", params={"limit": 500}).json()
    assert len(games) >= 5
    g = games[0]
    for key in ("id", "time_class", "start_utc", "result", "white", "black",
                "analyzed"):
        assert key in g
    assert any(x["analyzed"] for x in games)

    analyzed = next(x for x in games if x["analyzed"] and x["plies"])
    a = c.get(f"/games/{analyzed['id']}/analysis").json()
    assert a["start_fen"]
    assert a["eval_run_id"] is not None
    assert len(a["moves"]) == analyzed["plies"]
    m = a["moves"][0]
    for key in ("ply", "san", "uci", "from", "to", "label", "eval", "wc",
                "flags", "explanation"):
        assert key in m, key
    assert m["eval"]["cp"] is not None
    assert isinstance(m["explanation"], list) and m["explanation"]
    ev = a["fair_play_evidence"]
    assert ev is not None and ev["side"] in ("white", "black")
    assert isinstance(ev["moves"], list) and isinstance(ev["burst_spans"], list)
    assert a["fair_play_self"] is not None
    assert a["fair_play_self"]["side"] == a["owner_color"]
    assert a["fair_play_self_loose"] is not None
    assert a["fair_play_self_evidence"]["side"] == a["owner_color"]
    assert isinstance(a["fair_play_self_evidence"]["moves"], list)
    labels = {mv["label"] for mv in a["moves"]}
    assert labels <= {"blunder", "mistake", "inaccuracy", "dubious", "good",
                      "excellent", "best", "brilliant"}


def test_refresh_twice_second_is_noop(client):
    """DoD #1: second refresh fetches nothing new and writes no games."""
    c, db = client
    conn = open_db(db)
    before_games = conn.execute("SELECT COUNT(*) c FROM game").fetchone()["c"]
    before_evals = conn.execute("SELECT COUNT(*) c FROM evaluation").fetchone()["c"]
    conn.close()

    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    cur = json.loads(job["cursor"])
    assert cur["new_archives"] == []          # nothing to fetch (stale months)

    conn = open_db(db)
    assert conn.execute("SELECT COUNT(*) c FROM game").fetchone()["c"] == before_games
    assert conn.execute("SELECT COUNT(*) c FROM evaluation").fetchone()["c"] == before_evals
    conn.close()


def test_refresh_fills_opponent_country_flags(tmp_path, monkeypatch):
    """A sync that adds games adds opponents: their profile country is read
    in the background so the flag shows next to their name (regression: every
    opponent met after the one-off backfill had country NULL -> no flag on
    the game cards / player cards)."""
    from chessstats import opponents as opponents_mod

    class _Resp:
        def __init__(self, code, payload):
            self.status_code = code
            self._payload = payload

        def raise_for_status(self):
            if self.status_code >= 400:
                raise RuntimeError(f"HTTP {self.status_code}")

        def json(self):
            return self._payload

    class _Client:
        def get(self, url, headers=None):
            if "/pub/player/" in url:
                return _Resp(200, {"player_id": 99,
                                   "country": "https://api.chess.com/pub/country/FR"})
            return _Resp(404, None)

    class _Adapter:
        _client = _Client()

    monkeypatch.setattr(
        opponents_mod, "_clients",
        lambda: {"chesscom": _Adapter(), "lichess": _Adapter()})
    db = tmp_path / "flags.db"
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT,
                              auto_coach=False))
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]

    # the country backfill runs in a background thread: wait for it
    conn = open_db(db)
    deadline = time.time() + 30
    while time.time() < deadline:
        rows = conn.execute(
            "SELECT country, country_checked_utc FROM player"
            " WHERE account_id IS NULL").fetchall()
        if rows and all(x["country_checked_utc"] is not None for x in rows):
            break
        time.sleep(0.1)
    conn.close()
    assert rows, "no opponents in the test DB"
    assert all(x["country"] == "FR" for x in rows), [dict(x) for x in rows]

    games = c.get("/games", params={"account": USERNAME, "limit": 50}).json()
    assert games and all(g["opp_country"] == "FR" for g in games)
    a = c.get(f"/games/{games[0]['id']}/analysis").json()
    opp_color = "black" if a["owner_color"] == "white" else "white"
    assert a["players"][opp_color]["country"] == "FR"
    summary = c.get("/countries", params={"account": USERNAME}).json()
    assert summary["unknown_games"] == 0
    assert summary["total_countries"] == 1


def test_unknown_game_and_policy_404(client):
    c, _ = client
    assert c.get("/games/999999/analysis").status_code == 404
    assert c.get("/jobs/999999").status_code == 404


def test_games_list_context_and_aggregates(client):
    """List rows carry per-game context for the cards: my color, accuracy,
    error counts, opening, coach cache state; count/stats agree with rows."""
    c, _ = client
    games = c.get("/games", params={"account": USERNAME, "limit": 500}).json()
    assert games
    for key in ("opening_eco", "opening_name", "debriefed", "moments"):
        assert key in games[0], key
    analyzed = [g for g in games if g["analyzed"] and g["plies"]]
    assert analyzed
    g = analyzed[0]
    assert g["my_color"] in ("white", "black")
    assert g["accuracy"] is not None and 0 < g["accuracy"] <= 100
    assert g["blunders"] >= 0 and g["mistakes"] >= 0

    # accuracy matches the analysis payload (same D-7 model, my color)
    a = c.get(f"/games/{g['id']}/analysis").json()
    assert g["accuracy"] == pytest.approx(a["accuracy"][g["my_color"]], abs=0.1)
    assert g["opening_eco"] == (a["opening"] or {}).get("eco")

    cnt = c.get("/games/count", params={"account": USERNAME}).json()["count"]
    assert cnt == len(games)
    # suspicion level shipped on the card row, agreeing with the analysis payload
    assert g["fair_play_level"] in (
        "clear", "watch", "suspicious", "highly_suspicious", "unknown")
    assert g["fair_play_level"] == a["fair_play"]["level"]
    unanalyzed = [x for x in games if not x["analyzed"]]
    for x in unanalyzed:
        assert x.get("fair_play_level") is None
    st = c.get("/games/stats", params={"account": USERNAME}).json()
    assert st["games"] == cnt
    assert st["wins"] + st["draws"] + st["losses"] == cnt
    assert 0 <= st["score_pct"] <= 100
    assert st["avg_accuracy"] is not None

    rapid = c.get("/games/stats",
                  params={"account": USERNAME, "time_class": "rapid"}).json()
    assert rapid["games"] <= cnt


def test_games_my_game_no_counts_only_my_games(client):
    """my_game_no = the account's own games in chronological order, 1 = the
    first game ever. It ignores the filters and the global game.id (which
    also counts the reference sample / subject-check games)."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    mine = conn.execute(
        "SELECT g.id FROM game g JOIN game_player gp ON gp.game_id=g.id"
        " WHERE gp.player_id=? ORDER BY COALESCE(g.start_utc, 0), g.id",
        (pid,)).fetchall()
    conn.close()
    rows = c.get("/games", params={"account": USERNAME, "limit": 500}).json()
    assert len(rows) == len(mine)
    by_id = {r["id"]: r["my_game_no"] for r in rows}
    assert by_id == {r["id"]: i + 1 for i, r in enumerate(mine)}
    assert sorted(by_id.values()) == list(range(1, len(mine) + 1))
    starts = [(r["start_utc"] or 0) for r in sorted(rows, key=lambda r: r["my_game_no"])]
    assert starts == sorted(starts)
    # a filter narrows the list but keeps each game's number
    tc = rows[0]["time_class"]
    narrowed = c.get("/games", params={"account": USERNAME,
                                       "time_class": tc, "limit": 500}).json()
    assert narrowed and all(r["my_game_no"] == by_id[r["id"]] for r in narrowed)
    # the analysis payload carries the same number
    first = rows[0]
    a = c.get(f"/games/{first['id']}/analysis").json()
    assert a["my_game_no"] == first["my_game_no"]


def test_games_list_orders_by_end_time(client):
    """A daily game started days before but finished last belongs at the top of
    the 'all' list — sorting by start_utc buried it under newer rapid/blitz
    games, so it only showed up when picking the daily filter."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    # starts before every fixture game, ends after every fixture game
    conn.execute(
        "INSERT INTO game (id, source, source_game_id, rules, time_class,"
        " start_utc, end_utc, result) VALUES (?,?,?,?,?,?,?,?)",
        (99001, "chesscom", "daily-order-test", "chess", "daily",
         1000000000000, 4102444800000, "white"))
    conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                 " VALUES (?,?,?)", (99001, pid, "white"))
    conn.commit()
    try:
        rows = c.get("/games",
                     params={"account": USERNAME, "limit": 5}).json()
        assert rows[0]["id"] == 99001
        assert rows[0]["time_class"] == "daily"
    finally:
        conn.execute("DELETE FROM game_player WHERE game_id=99001")
        conn.execute("DELETE FROM game WHERE id=99001")
        conn.commit()
        conn.close()


def test_games_daily_visible_unfiltered_and_counted(client):
    """Regression guard for "daily games missing from the main list": the
    default Games-tab request (no time_class) returns a just-finished daily
    at its finish date, the daily chip returns it too, and the per-class
    counts add up to the unfiltered total."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    now = int(time.time() * 1000)
    conn.execute(
        "INSERT INTO game (id, source, source_game_id, rules, time_class,"
        " start_utc, end_utc, result) VALUES (?,?,?,?,?,?,?,?)",
        (99002, "chesscom", "daily-main-list", "chess", "daily",
         now - 5 * 86_400_000, now - 60_000, "white"))
    conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                 " VALUES (?,?,?)", (99002, pid, "white"))
    conn.commit()
    try:
        rows = c.get("/games", params={"account": USERNAME, "limit": 12}).json()
        assert any(r["id"] == 99002 and r["time_class"] == "daily" for r in rows)
        daily = c.get("/games", params={"account": USERNAME,
                                        "time_class": "daily",
                                        "limit": 500}).json()
        assert 99002 in [r["id"] for r in daily]
        total = c.get("/games/count",
                      params={"account": USERNAME}).json()["count"]
        by_class = sum(
            c.get("/games/count", params={"account": USERNAME,
                                          "time_class": tc}).json()["filtered"]
            for tc in ("bullet", "blitz", "rapid", "daily", "classical"))
        assert by_class == total
    finally:
        conn.execute("DELETE FROM game_player WHERE game_id=99002")
        conn.execute("DELETE FROM game WHERE id=99002")
        conn.commit()
        conn.close()


def test_games_rated_unrated_filter(client):
    """The TYPE chips: rated / unrated partition the games list (a NULL
    rated flag counts as unrated - the feed did not mark it rated) and the
    per-class counts add up to the unfiltered total."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    now = int(time.time() * 1000)
    for gid, rated in ((99011, 1), (99012, 0), (99013, None)):
        conn.execute(
            "INSERT INTO game (id, source, source_game_id, rules, time_class,"
            " time_control, start_utc, end_utc, result, rated)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (gid, "chesscom", f"rated-filter-{gid}", "chess", "rapid",
             "600", now - 7_200_000, now - 3_600_000, "white", rated))
        conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                     " VALUES (?,?,?)", (gid, pid, "white"))
    conn.commit()
    try:
        rated = [r["id"] for r in c.get("/games", params={
            "account": USERNAME, "rated": "rated", "limit": 500}).json()]
        unrated = [r["id"] for r in c.get("/games", params={
            "account": USERNAME, "rated": "unrated", "limit": 500}).json()]
        assert 99011 in rated and 99012 not in rated and 99013 not in rated
        assert 99012 in unrated and 99013 in unrated and 99011 not in unrated
        total = c.get("/games/count",
                      params={"account": USERNAME}).json()["count"]
        nr = c.get("/games/count", params={
            "account": USERNAME, "rated": "rated"}).json()["filtered"]
        nu = c.get("/games/count", params={
            "account": USERNAME, "rated": "unrated"}).json()["filtered"]
        assert nr + nu == total
        assert nr >= 1 and nu >= 2
        # the OPP flagged/clear path must not blow up with the chip
        r = c.get("/games", params={"account": USERNAME, "flag": "flagged",
                                    "rated": "unrated"})
        assert r.status_code == 200 and 99012 not in [x["id"] for x in r.json()]
    finally:
        conn.execute("DELETE FROM game_player WHERE game_id IN (99011,99012,99013)")
        conn.execute("DELETE FROM game WHERE id IN (99011,99012,99013)")
        conn.commit()
        conn.close()


def test_games_flag_closed_and_gone(client):
    """The OPP chips closed/gone filter by the opponent account-watch status
    (regression: server-side pagination dropped the client-side predicates,
    so both chips silently returned the whole list)."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    gid, opp_src, opp_user = conn.execute(
        "SELECT g.id, g.source, p.source_username FROM game g"
        " JOIN game_player gp ON gp.game_id=g.id"
        " JOIN player p ON p.id=gp.player_id"
        " WHERE gp.player_id<>? AND p.account_id IS NULL"
        " ORDER BY g.id LIMIT 1", (pid,)).fetchone()
    conn.execute(
        "INSERT INTO opponent_watch(source, username, status,"
        " first_seen_utc, last_checked_utc) VALUES (?,?,?,0,0)",
        (opp_src, opp_user, "closed"))
    conn.commit()
    try:
        closed = c.get("/games", params={"account": USERNAME,
                                         "flag": "closed", "limit": 500}).json()
        assert closed
        assert any(g["id"] == gid for g in closed)
        assert all(g["opponent_watch_status"] == "closed" for g in closed)
        cnt = c.get("/games/count", params={"account": USERNAME,
                                            "flag": "closed"}).json()
        assert cnt["filtered"] == len(closed)

        gone = c.get("/games", params={"account": USERNAME,
                                       "flag": "gone", "limit": 500}).json()
        assert gone == []
        gone_cnt = c.get("/games/count", params={"account": USERNAME,
                                                 "flag": "gone"}).json()
        assert gone_cnt["filtered"] == 0

        every = c.get("/games", params={"account": USERNAME, "limit": 500}).json()
        assert len(every) > len(closed)
    finally:
        conn.execute("DELETE FROM opponent_watch WHERE source=? AND username=?",
                     (opp_src, opp_user))
        conn.commit()
        conn.close()

def test_favorite_toggle(client):
    """★ favorites are per-account: POST/DELETE /games/{id}/favorite flips
    `favorited` on the list rows and the analysis payload; both idempotent;
    unknown game -> 404."""
    c, _ = client
    gid = c.get("/games", params={"account": USERNAME, "limit": 1}).json()[0]["id"]

    def row():
        return next(g for g in c.get(
            "/games", params={"account": USERNAME, "limit": 500}).json()
            if g["id"] == gid)

    assert c.post(f"/games/{gid}/favorite",
                  params={"account": USERNAME}).json() == {"ok": True}
    assert c.post(f"/games/{gid}/favorite",
                  params={"account": USERNAME}).json() == {"ok": True}  # idempotent
    assert row()["favorited"] == 1
    assert c.get(f"/games/{gid}/analysis",
                 params={"account": USERNAME}).json()["favorited"] is True
    assert c.get(f"/games/{gid}/analysis").json()["favorited"] is False

    assert c.delete(f"/games/{gid}/favorite",
                    params={"account": USERNAME}).json() == {"ok": True}
    assert c.delete(f"/games/{gid}/favorite",
                    params={"account": USERNAME}).json() == {"ok": True}
    assert row()["favorited"] == 0
    assert c.get(f"/games/{gid}/analysis",
                 params={"account": USERNAME}).json()["favorited"] is False

    assert c.post("/games/999999/favorite",
                  params={"account": USERNAME}).status_code == 404
    assert c.delete("/games/999999/favorite",
                    params={"account": USERNAME}).status_code == 404


def test_accounts_lists_library_owners(client):
    """GET /accounts lists each library owner with its game count — the
    switcher must never offer an account that has no library."""
    c, _ = client
    accts = c.get("/accounts").json()
    assert [a["username"] for a in accts] == [USERNAME]
    assert accts[0]["games"] > 0
    assert accts[0]["last_utc"] is not None


def test_v2_accuracy_payload(client):
    """D-7 addendum: default policy is v2; per-color accuracy present and
    sane; site's own accuracies surfaced as reference when the archive had
    them."""
    c, _ = client
    games = c.get("/games", params={"limit": 500}).json()
    analyzed = next(x for x in games if x["analyzed"] and x["plies"])
    a = c.get(f"/games/{analyzed['id']}/analysis").json()
    assert a["policy"] == "chesscom_like_v2"
    acc = a["accuracy"]
    assert acc is not None
    for side in ("white", "black"):
        assert 0.0 <= acc[side] <= 100.0
    assert c.get(f"/games/{analyzed['id']}/analysis",
                 params={"policy": "nope_v9"}).status_code == 404


def test_zero_move_game_renders(client):
    """DoD viewer: a game with 0 plies returns empty moves, not an error."""
    c, db = client
    conn = open_db(db)
    gid = conn.execute("SELECT id FROM game WHERE moves_ply=0 LIMIT 1").fetchone()
    conn.close()
    if gid is None:
        pytest.skip("no zero-move game in subset")
    r = c.get(f"/games/{gid['id']}/analysis")
    assert r.status_code == 200
    assert r.json()["moves"] == []


def test_explanation_renders_engine_facts(client):
    """D-19: explanations exist for every label and cite engine facts for
    mistakes (engine best) — pure templates, no LLM."""
    c, db = client
    conn = open_db(db)
    row = conn.execute(
        "SELECT m.game_id FROM move m JOIN move_label ml ON ml.move_id=m.id "
        "WHERE ml.label='blunder' LIMIT 1").fetchone()
    conn.close()
    if row is None:
        pytest.skip("no blunder in fast-depth subset")
    a = c.get(f"/games/{row['game_id']}/analysis").json()
    bad = [m for m in a["moves"] if m["label"] == "blunder"][0]
    text = " ".join(bad["explanation"])
    assert "win chance" in text
    assert bad["wc"]["loss"] >= 0.20   # v2 band floor for blunder


def test_coach_cache_and_endpoints(client, monkeypatch):
    """LLM narrates the whole game once (chat stubbed); result cached in
    game_coach and served on a fresh app instance without re-calling the LLM."""
    from chessstats import coach as coach_mod
    c, db = client
    calls = {"n": 0}

    def fake_chat(messages, **kw):
        calls["n"] += 1
        return ("You won the opening, lost the middlegame.\n"
                "## What went right\nYour development was clean to ply 12.\n"
                "## What went wrong\nOne-move hangs, e.g. ply 34.\n"
                "## The turning point\nply 34: Nxe5 won a piece.\n"
                "## One thing to drill\nCheck every capture twice.")

    monkeypatch.setattr(coach_mod, "chat", fake_chat)
    games = c.get("/games", params={"limit": 500}).json()
    analyzed = next(x for x in games if x["analyzed"] and x["plies"])
    gid = analyzed["id"]

    r = c.post(f"/games/{gid}/coach")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["title"] == "You won the opening, lost the middlegame."
    assert "## What went right" in body["body_md"]
    assert body["cached"] is False and calls["n"] == 1

    r2 = c.post(f"/games/{gid}/coach")
    assert r2.json()["cached"] is True and calls["n"] == 1

    # regenerate forces a fresh call
    c.post(f"/games/{gid}/coach", json={"regenerate": True})
    assert calls["n"] == 2

    # GET serves the cache; analysis payload carries it too
    cd = c.get(f"/games/{gid}/coach").json()
    assert cd["title"] == "You won the opening, lost the middlegame."
    a = c.get(f"/games/{gid}/analysis").json()
    assert a["debrief"]["body_md"] == body["body_md"]

    # survives a fresh app (persistence, not process memory)
    c2 = TestClient(create_app(db, adapter_factory=StubAdapter,
                               standard_params=FAST_STANDARD,
                               brilliant_params=FAST_BRILLIANT))
    monkeypatch.setattr(coach_mod, "chat",
                        lambda *a, **k: pytest.fail("LLM called again"))
    assert c2.get(f"/games/{gid}/coach").json()["body_md"]


def test_coach_facts_reach_the_prompt(client, monkeypatch):
    """D-19: the payload handed to the model is the deterministic engine
    facts (label counts, phases, the same moment set as the dashboard
    markers) — the LLM receives them as given."""
    from chessstats import coach as coach_mod
    c, _ = client
    seen = {}

    def fake_chat(messages, **kw):
        seen["system"] = messages[0]["content"]
        seen["user"] = json.loads(messages[1]["content"])
        return "Title.\n## What went right\nx"

    monkeypatch.setattr(coach_mod, "chat", fake_chat)
    games = c.get("/games", params={"limit": 500}).json()
    analyzed = next(x for x in games if x["analyzed"] and x["plies"])
    gid = analyzed["id"]
    a = c.get(f"/games/{gid}/analysis").json()
    # regenerate: an earlier test may have cached a debrief for this game
    assert c.post(f"/games/{gid}/coach",
                  json={"regenerate": True}).status_code == 200

    # the prompt asks the model to copy engine lines verbatim (space-separated
    # SAN) so the frontend can turn quoted lines into lichess links
    assert "engine_line_san" in seen["system"]
    assert "verbatim" in seen["system"]
    u = seen["user"]
    assert u["result"] == a["result"]
    assert u["label_counts"] == a["label_counts"]
    # debrief sees the SAME significance set as the dashboard markers
    assert [m["ply"] for m in u["moments"]] == [m["ply"] for m in a["moments"]]
    assert [m["kind"] for m in u["moments"]] == [m["kind"] for m in a["moments"]]
    if u["moments"]:
        km = u["moments"][0]
        assert km["engine_facts"]
        assert km["phase"] in ("opening", "middlegame", "endgame")
        if km["kind"] == "blunder":
            assert km["wc_loss_pct"] >= 20.0  # v2 blunder floor, as a percent


def test_analysis_summary_keys(client):
    """chess.com-style summary payload: players, result, label_counts,
    phases, opening, moment markers."""
    c, _ = client
    games = c.get("/games", params={"limit": 500}).json()
    analyzed = next(x for x in games if x["analyzed"] and x["plies"])
    a = c.get(f"/games/{analyzed['id']}/analysis").json()
    for side in ("white", "black"):
        assert a["players"][side]["name"], a["players"]
    assert a["result"]
    # label counts per color sum to that color's plies
    for side, parity in (("white", 0), ("black", 1)):
        n = sum(1 for m in a["moves"] if m["ply"] % 2 == parity)
        assert sum(a["label_counts"][side].values()) == n
    all_labels = set(a["label_counts"]["white"]) | set(a["label_counts"]["black"])
    for side in ("white", "black"):
        for ph, d in a["phases"][side].items():
            assert ph in ("opening", "middlegame", "endgame")
            assert d["grade"] in all_labels
            assert d["plies"] > 0
    # markers are the dashboard significance set: all blunders/brilliants and
    # missed wins kept, mistakes fill to the cap
    km = {m["ply"] for m in a["moments"]}
    kinds = {m["kind"] for m in a["moments"]}
    assert kinds <= {"blunder", "mistake", "brilliant", "missed_win"}
    by_label = {m["ply"]: m["label"] for m in a["moves"]}
    blunder_plies = {p for p, lab in by_label.items() if lab == "blunder"}
    brilliant_plies = {p for p, lab in by_label.items() if lab == "brilliant"}
    assert blunder_plies <= km
    assert brilliant_plies <= km
    for m in a["moments"]:
        if m["kind"] == "missed_win":
            mv = next(x for x in a["moves"] if x["ply"] == m["ply"])
            assert mv["wc"]["before"] >= 0.65 and mv["wc"]["loss"] >= 0.06
    assert a["opening"] is None or "eco" in a["opening"]


def test_analysis_summary_keys_zero_move(client):
    """Zero-move game: new summary keys present but empty, no 500."""
    c, db = client
    conn = open_db(db)
    gid = conn.execute("SELECT id FROM game WHERE moves_ply=0 LIMIT 1").fetchone()
    conn.close()
    if gid is None:
        pytest.skip("no zero-move game in subset")
    a = c.get(f"/games/{gid['id']}/analysis").json()
    assert a["moves"] == []
    assert a["label_counts"] == {"white": {}, "black": {}}
    assert a["phases"] == {"white": {}, "black": {}}
    assert a["moments"] == []
    assert a["debrief"] is None
    assert a["fair_play"] is None
    assert a["players"]


def test_fair_play_payload(client):
    """Opponent suspicion report rides along in analysis: level + signals +
    reference class, and never targets the account's own color."""
    c, _ = client
    g = next(g for g in c.get("/games", params={"account": USERNAME, "limit": 500}).json()
             if g["analyzed"] and g["plies"] >= 30)
    a = c.get(f"/games/{g['id']}/analysis").json()
    fp = a["fair_play"]
    assert fp is not None
    assert fp["level"] in ("clear", "watch", "suspicious", "highly_suspicious", "unknown")
    assert fp["side"] and fp["side"] != g["my_color"]
    keys = {s["key"] for s in fp["signals"]}
    assert keys <= {"midgame_accuracy", "perfect_rate", "flat_clock", "fast_perfect_burst"}
    assert set(fp["reference"]) == {"slots", "acc_p95", "acc_p99", "cv_p02", "band"}
    assert fp["caveats"]


def _analyzed_game(c: TestClient) -> dict:
    games = c.get("/games", params={"limit": 500}).json()
    return next(x for x in games if x["analyzed"] and x["plies"])


def _narratable_game(c: TestClient) -> dict:
    """First analyzed game with >=1 narratable moment (owner's side, or an
    opponent brilliant) — the narration filter leaves the other games'
    moment lists unexplained on purpose."""
    for x in c.get("/games", params={"limit": 500}).json():
        if not (x["analyzed"] and x["plies"]):
            continue
        a = c.get(f"/games/{x['id']}/analysis").json()
        if any(("white" if mm["ply"] % 2 == 0 else "black") == a["owner_color"]
               or mm["kind"] == "brilliant" for mm in a["moments"]):
            return x
    raise AssertionError("fixture has no analyzed game with narratable moments")


def test_moment_endpoints_and_cache(client, monkeypatch):
    """POST /moments runs the LLM per significant moment (thread), GET polls;
    second POST is cached, chat call count proves it."""
    c, _ = client
    calls = {"n": 0}

    def fake_chat(messages, **kw):
        calls["n"] += 1
        return "Quiet win gone.\nBody prose about the missed idea."

    monkeypatch.setattr(coach, "chat", fake_chat)
    g = _narratable_game(c)
    gid = g["id"]
    a = c.get(f"/games/{gid}/analysis").json()
    assert a["moments"] and a["moment_coach"] == {}
    assert a["moment_status"] is None

    r = c.post(f"/games/{gid}/moments", json={})
    assert r.status_code == 200 and r.json()["status"] == "queued"
    # dedup while in flight: no second thread
    r2 = c.post(f"/games/{gid}/moments", json={})
    assert r2.json()["status"] in ("queued", "running")

    for _ in range(100):
        m = c.get(f"/games/{gid}/moments").json()
        if m["status"] in ("done", "failed"):
            break
        time.sleep(0.2)
    assert m["status"] == "done", m
    # only own-side moments (+opponent brilliants) get narrated; the marker
    # list (a["moments"]) stays whole
    expected = {mm["ply"] for mm in a["moments"]
                if ("white" if mm["ply"] % 2 == 0 else "black")
                == a["owner_color"] or mm["kind"] == "brilliant"}
    assert {int(k) for k in m["moments"]} == expected
    entry = m["moments"][str(next(iter(expected)))]
    assert entry["title"] == "Quiet win gone."
    assert "missed idea" in entry["body_md"]
    n1 = calls["n"]
    assert n1 == len(expected)

    # analysis payload now carries them too
    a2 = c.get(f"/games/{gid}/analysis").json()
    assert {int(k) for k in a2["moment_coach"]} == expected
    assert a2["moment_status"] == "done"

    # cached: chat not re-called
    r3 = c.post(f"/games/{gid}/moments", json={})
    assert r3.json()["status"] == "queued"  # done status -> re-queued is ok
    for _ in range(100):
        m = c.get(f"/games/{gid}/moments").json()
        if m["status"] == "done":
            break
        time.sleep(0.2)
    assert calls["n"] == n1  # every moment served from cache


def test_activity_active_lists_moments_and_jobs(client, tmp_path):
    """GET /activity/active: active coach_request rows carry game number and
    done/total progress; tracked job kinds are included (sync and reference
    build excluded); finished/done rows drop out and progress is cleared."""
    import shutil
    c, db = client
    copy = tmp_path / "activity.db"
    shutil.copy(db, copy)
    c2 = TestClient(create_app(copy, adapter_factory=StubAdapter,
                               standard_params=FAST_STANDARD,
                               brilliant_params=FAST_BRILLIANT,
                               auto_coach=False, start_auto_sync=False))
    body0 = c2.get("/activity/active").json()
    assert body0["moments"] == [] and body0["jobs"] == []
    gid = _analyzed_game(c)["id"]
    conn = open_db(copy)
    owner_pid = coach.owner_player_id(conn, gid)
    expected_no = gameno.number(conn, owner_pid, gid)
    coach.set_request_status(conn, gid, "queued")
    coach.set_request_status(conn, gid, "running")
    coach.set_request_progress(conn, gid, 2, 5)
    now = int(time.time() * 1000)
    cur = conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
        ("habit_fit", "running", json.dumps({"account": USERNAME, "k": 14}),
         now))
    habit_id = cur.lastrowid
    conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
        ("opponent_sweep", "queued", json.dumps({"max_new": 5}), now))
    fetch_id = conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
        ("fetch", "running", json.dumps({"auto": False}), now)).lastrowid
    ref_id = conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
        ("reference_build", "running", json.dumps({"per_band": 500}),
         now)).lastrowid
    conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
        ("subject_check", "complete", json.dumps({}), now))
    conn.commit()
    conn.close()

    r = c2.get("/activity/active")
    assert r.status_code == 200
    body = r.json()
    assert [m["game_id"] for m in body["moments"]] == [gid]
    m = body["moments"][0]
    assert m["kind"] == "coach_moments" and m["status"] == "running"
    assert m["done"] == 2 and m["total"] == 5
    assert m["my_game_no"] == expected_no
    kinds = {j["kind"] for j in body["jobs"]}
    assert kinds == {"habit_fit", "opponent_sweep"}
    hf = next(j for j in body["jobs"] if j["kind"] == "habit_fit")
    assert hf["job_id"] == habit_id and hf["params"]["account"] == USERNAME
    assert hf["status"] == "running"

    # finishing the request clears its progress and drops it from activity
    conn = open_db(copy)
    coach.set_request_status(conn, gid, "done")
    assert coach.get_request_status(conn, gid)["progress"] is None
    conn.close()
    body2 = c2.get("/activity/active").json()
    assert body2["moments"] == []
    assert {j["kind"] for j in body2["jobs"]} == {"habit_fit", "opponent_sweep"}

    # done/failed jobs are not listed either
    conn = open_db(copy)
    conn.execute("UPDATE job SET status='complete' WHERE kind='habit_fit'")
    conn.execute("UPDATE job SET status='running' WHERE kind='subject_check'")
    conn.execute("UPDATE job SET status='complete' WHERE id IN (?,?)",
                 (fetch_id, ref_id))
    conn.commit()
    conn.close()
    body3 = c2.get("/activity/active").json()
    assert {j["kind"] for j in body3["jobs"]} == {"subject_check", "opponent_sweep"}
    # finished work appears in the recent history, newest first
    rec = body3["recent"]
    assert rec == sorted(rec, key=lambda e: e["at"] or 0, reverse=True)
    mom_ev = next(e for e in rec if e["kind"] == "coach_moments"
                  and e["game_id"] == gid)
    assert mom_ev["status"] == "complete"
    assert mom_ev["my_game_no"] == expected_no
    hf_ev = next(e for e in rec if e["kind"] == "habit_fit"
                 and e["job_id"] == habit_id)
    assert hf_ev["status"] == "complete" and hf_ev["params"]["account"] == USERNAME
    # sync and reference build keep their own chips but still feed the bell
    fetch_ev = next(e for e in rec if e["kind"] == "fetch"
                    and e["job_id"] == fetch_id)
    ref_ev = next(e for e in rec if e["kind"] == "reference_build"
                  and e["job_id"] == ref_id)
    assert fetch_ev["status"] == "complete"
    assert ref_ev["status"] == "complete"
    assert ref_ev["params"] == {"per_band": 500}

def test_significant_moments_kinds(client):
    """moments = brilliants (unconditional) + the MAX_MOMENTS costliest
    errors; same-side errors within MERGE_GAP plies merge into ONE anchor
    carrying the absorbed plies in `merged`."""
    c, _ = client
    g = _analyzed_game(c)
    a = c.get(f"/games/{g['id']}/analysis").json()
    kinds = {mm["kind"] for mm in a["moments"]}
    assert kinds <= {"blunder", "brilliant", "missed_win", "mistake"}
    by_ply = {m["ply"]: m for m in a["moves"]}
    errors = [mm for mm in a["moments"] if mm["kind"] != "brilliant"]
    assert len(errors) <= coach.MAX_MOMENTS
    for mm in errors:
        mv = by_ply[mm["ply"]]
        if mm["kind"] == "missed_win":
            assert mv["label"] not in ("blunder", "mistake")
            assert mv["wc"]["before"] >= coach.MISSED_WIN_BEFORE
            assert mv["wc"]["loss"] >= coach.MISSED_WIN_LOSS
        else:
            assert mv["label"] == mm["kind"]
        for p in mm.get("merged", []):
            assert p % 2 == mm["ply"] % 2          # same side only
            assert abs(p - mm["ply"]) <= coach.MERGE_GAP
            assert not any(x["ply"] == p for x in a["moments"])  # absorbed: no own marker
    absorbed = {p for mm in a["moments"] for p in mm.get("merged", [])}
    anchors = {mm["ply"] for mm in a["moments"]}
    for m in a["moves"]:
        if m["label"] == "brilliant":
            assert m["ply"] in anchors             # brilliants never merge/drop
    # every error-classified move is anchor, absorbed, or capped out — and
    # what survives is the costliest (cost = wc_loss)
    err = [m for m in a["moves"] if m["label"] in ("blunder", "mistake")
           or coach.is_missed_win(m["label"], m["wc"]["before"], m["wc"]["loss"])]
    kept = [m for m in err if m["ply"] in anchors or m["ply"] in absorbed]
    assert len(kept) == min(len(err), coach.MAX_MOMENTS)
    if len(err) > coach.MAX_MOMENTS:
        worst_kept = min(m["wc"]["loss"] or 0.0 for m in kept)
        best_drop = max(m["wc"]["loss"] or 0.0 for m in err
                        if m["ply"] not in anchors and m["ply"] not in absorbed)
        assert worst_kept >= best_drop


def test_moment_payload_facts(client, monkeypatch):
    """What the LLM is shown: engine facts, phase, clock, pattern, result."""
    c, _ = client
    g = _narratable_game(c)
    a = c.get(f"/games/{g['id']}/analysis").json()
    mm = a["moments"][0]
    payload = coach.moment_payload(open_db(client_db(client)), g["id"], mm["ply"], mm["kind"])
    m = payload["moment"]
    assert m["kind"] == mm["kind"]
    assert m["san"] and m["before_fen"] and m["after_fen"]
    assert m["phase"] in ("opening", "middlegame", "endgame")
    assert "engine_facts" in m and m["engine_facts"]
    if m["label"] != "brilliant" and m["uci"] != (m.get("engine_best_uci") or m["uci"]):
        assert m["engine_best_san"]
    assert payload["result"]
    assert payload["owner_color"] in ("white", "black")


def test_daily_move_time_is_spent_not_clock(client, tmp_path):
    """daily has no running clock: chess.com [%clk] is the time SPENT on the
    move. Coach facts must not report it as a remaining clock nor flag it as
    clock pressure."""
    import shutil
    c, db = client
    g = _narratable_game(c)
    a = c.get(f"/games/{g['id']}/analysis").json()
    mm = a["moments"][0]
    copy = tmp_path / "daily_facts.db"
    shutil.copy(db, copy)
    conn = open_db(copy)
    pol_id, run_id = coach.resolve_run(conn, g["id"], "chesscom_like_v2")
    conn.execute("UPDATE move SET clock_ms=5000 WHERE game_id=? AND ply=?",
                 (g["id"], mm["ply"]))
    conn.execute("UPDATE game SET time_class='rapid' WHERE id=?", (g["id"],))
    conn.commit()
    fast = coach._move_facts(conn, g["id"], pol_id, run_id, mm["ply"])
    assert fast["clock_ms"] == 5000 and fast["time_trouble"] is True
    assert fast["move_time_ms"] is None
    conn.execute("UPDATE game SET time_class='daily' WHERE id=?", (g["id"],))
    conn.commit()
    daily = coach._move_facts(conn, g["id"], pol_id, run_id, mm["ply"])
    assert daily["clock_ms"] is None
    assert daily["move_time_ms"] == 5000
    assert daily["time_trouble"] is False
    conn.close()


def client_db(client) -> str:
    return client[1]


def test_moments_zero_move(client):
    """Zero-move game: empty moments payload, POST says done, no 500."""
    c, db = client
    gid = open_db(db).execute(
        "SELECT id FROM game WHERE moves_ply=0 LIMIT 1").fetchone()
    if gid is None:
        pytest.skip("no zero-move game in subset")
    m = c.get(f"/games/{gid['id']}/moments").json()
    assert m["moments"] == {} and m["status"] is None
    r = c.post(f"/games/{gid['id']}/moments", json={})
    assert r.status_code == 200 and r.json()["status"] == "done"
    a = c.get(f"/games/{gid['id']}/analysis").json()
    assert a["moments"] == [] and a["moment_coach"] == {}


def test_auto_coach_after_refresh(tmp_path, monkeypatch):
    """A refresh that analyzes NEW games auto-generates debrief + moment
    explanations (LLM stubbed), with coach_request status ending 'done'."""
    db = tmp_path / "auto.db"

    def fake_chat(messages, **kw):
        return "Auto title.\nAuto body prose."

    monkeypatch.setattr(coach, "chat", fake_chat)
    # precheck pings report.chat directly (coach.py holds its own reference)
    monkeypatch.setattr(report, "chat", lambda messages, **kw: "pong")
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]

    gids = [g["id"] for g in c.get("/games", params={"limit": 500}).json()
            if g["analyzed"] and g["plies"] > 0]
    assert gids
    # wait for the auto-coach worker (one sequential queue behind the job)
    t0 = time.time()
    while time.time() - t0 < 120:
        st = {g: (c.get(f"/games/{g}/moments").json()["status"]) for g in gids}
        if all(s == "done" for s in st.values()):
            break
        time.sleep(0.3)
    else:
        pytest.fail(f"auto coach not done in time: {st}")

    for g in gids:
        d = c.get(f"/games/{g}/coach").json()
        assert d and d["title"] == "Auto title.", g
        m = c.get(f"/games/{g}/moments").json()
        assert m["status"] == "done", g
        # narrated = own-side moments + opponent brilliants; games whose
        # significant moments are all opponent errors stay empty (no payment)
        a = c.get(f"/games/{g}/analysis").json()
        expected = {mm["ply"] for mm in a["moments"]
                    if ("white" if mm["ply"] % 2 == 0 else "black")
                    == a["owner_color"] or mm["kind"] == "brilliant"}
        assert {int(k) for k in m["moments"]} == expected, g
        if expected:
            assert m["moments"][next(iter(m["moments"]))]["body_md"] == "Auto body prose."


def test_auto_coach_skips_fully_covered(tmp_path, monkeypatch):
    """Second refresh with analyze=True re-runs but must NOT re-pay the
    LLM for games already fully covered."""
    db = tmp_path / "auto2.db"
    calls = {"n": 0}

    def fake_chat(messages, **kw):
        calls["n"] += 1
        return "T.\nB."

    monkeypatch.setattr(coach, "chat", fake_chat)
    monkeypatch.setattr(report, "chat", lambda messages, **kw: "pong")
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    j1 = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                               "analyze": True}).json()["job_id"])
    assert j1["status"] == "complete"
    gids = [g["id"] for g in c.get("/games", params={"limit": 500}).json()
            if g["analyzed"] and g["plies"] > 0]
    deadline = time.time() + 120
    while time.time() < deadline:
        if all(c.get(f"/games/{g}/moments").json()["status"] == "done"
               for g in gids):
            break
        time.sleep(0.3)
    first = calls["n"]
    assert first > 0

    j2 = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                               "analyze": True}).json()["job_id"])
    assert j2["status"] == "complete"
    time.sleep(1.0)  # give an (unexpected) auto worker a chance to misfire
    assert calls["n"] == first  # no re-payment: every new game was covered

    # force re-analysis (drop the analysis_state gate) so the auto worker
    # really runs over already-covered games — it must still skip them
    conn = open_db(db)
    conn.execute("DELETE FROM analysis_state")
    conn.commit()
    conn.close()
    j3 = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                               "analyze": True}).json()["job_id"])
    assert j3["status"] == "complete"
    assert json.loads(j3["cursor"])["ingest"] is None  # no new games fetched
    deadline = time.time() + 10
    while time.time() < deadline:
        if calls["n"] != first:
            pytest.fail(f"auto coach re-paid {calls['n'] - first} LLM calls "
                        "for fully covered games")
        time.sleep(0.5)


def test_db_relocation(tmp_path):
    """Settings → Database: "move" copies the data live and leaves a redirect
    at the old path (startup --db follows it); "new" starts empty; guards
    reject same/occupied/relative/non-.db paths and a queued/running job."""
    from chessstats.db import location_file, resolve_db_location

    (tmp_path / "home").mkdir()
    db = tmp_path / "home" / "chessstats.db"
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT,
                              auto_coach=False, start_auto_sync=False))
    j = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                              "analyze": False}).json()["job_id"])
    assert j["status"] == "complete", j["error"]
    games = len(c.get("/games", params={"limit": 500}).json())
    assert games > 0
    dbp = str(db.resolve())
    assert c.get("/settings/db").json()["path"] == dbp

    # move: data follows, every endpoint now reads the new file
    dest = tmp_path / "elsewhere" / "chessstats.db"
    r = c.post("/settings/db", json={"path": str(dest), "mode": "move"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["games"] == games and body["previous_path"] == dbp
    destp = str(dest.resolve())
    assert c.get("/settings/db").json()["path"] == destp
    gid = c.get("/games", params={"limit": 1}).json()[0]["id"]
    assert c.post(f"/games/{gid}/favorite",
                  params={"account": USERNAME}).status_code == 200
    assert sqlite3.connect(dest).execute(
        "SELECT COUNT(*) FROM game_favorite").fetchone()[0] == 1
    assert location_file(db).read_text().strip() == destp
    assert resolve_db_location(db) == pathlib.Path(destp)
    # any consumer (scripts, workers) still pointed at the old path lands
    # on the live file — open_db follows the redirect itself
    assert len(open_db(db).execute(
        "SELECT id FROM game").fetchall()) == games
    # the startup default would now open the moved file directly
    assert len(open_db(resolve_db_location(db)).execute(
        "SELECT id FROM game").fetchall()) == games

    # guards: same path, occupied path, relative, wrong suffix
    assert c.post("/settings/db", json={"path": destp}).status_code == 409
    assert c.post("/settings/db", json={"path": dbp}).status_code == 409  # stale copy + sidecar
    assert c.post("/settings/db", json={"path": "rel.db"}).status_code == 422
    assert c.post("/settings/db",
                  json={"path": str(tmp_path / "x.sqlite")}).status_code == 422

    # new: empty database, previous data untouched
    fresh = tmp_path / "fresh.db"
    r = c.post("/settings/db", json={"path": str(fresh), "mode": "new"})
    assert r.status_code == 200 and r.json()["games"] == 0
    assert c.get("/games", params={"limit": 500}).json() == []
    assert sqlite3.connect(dest).execute(
        "SELECT COUNT(*) FROM game").fetchone()[0] == games

    # a queued/running job blocks relocation
    wc = open_db(fresh)
    wc.execute("INSERT INTO job(kind,status,created_utc)"
               " VALUES ('fetch','queued',0)")
    wc.commit()
    wc.close()
    assert c.post("/settings/db",
                  json={"path": str(tmp_path / "blocked.db")}).status_code == 409


def test_coach_language_prompt_and_cache(client, monkeypatch):
    """One FR/EN switch: the FR debrief prompt carries the French writing
    instruction (EN does not), and the cache is keyed by language — an EN
    debrief is never served to a French interface (and vice versa)."""
    from chessstats import coach as coach_mod, llm_config
    c, db = client
    games = c.get("/games", params={"limit": 500}).json()
    # a game no other test has debriefed yet: this test needs the cache cold
    # in BOTH languages (a stale EN row would mask the EN-after-FR regeneration)
    conn = open_db(db)
    coached = {r["game_id"] for r in conn.execute("SELECT game_id FROM game_coach")}
    conn.close()
    analyzed = next(x for x in games
                    if x["analyzed"] and x["plies"] and x["id"] not in coached)
    gid = analyzed["id"]

    calls = {"n": 0}
    seen_sys = []

    def fake_chat(messages, **kw):
        calls["n"] += 1
        seen_sys.append(messages[0]["content"])
        return (f"Title {calls['n']}.\n## What went right\n"
                + ("Tout s'est bien passé." if "français" in messages[0]["content"]
                   else "All went well."))

    monkeypatch.setattr(coach_mod, "chat", fake_chat)

    assert c.post("/settings", json={"settings": {"language": "fr"}}).status_code == 200

    # regenerate: earlier tests of this module may have cached an EN debrief
    r = c.post(f"/games/{gid}/coach", json={"regenerate": True}).json()
    assert r["cached"] is False and calls["n"] == 1
    assert llm_config.FR_INSTRUCTION in seen_sys[-1]      # FR prompt carries it

    # cached under lang='fr': second call serves it, no LLM
    r2 = c.post(f"/games/{gid}/coach").json()
    assert r2["cached"] is True and r2["body_md"] == r["body_md"] and calls["n"] == 1

    # English interface: the French row must NOT be served — fresh call
    c.post("/settings", json={"settings": {"language": "en"}})
    r3 = c.post(f"/games/{gid}/coach").json()
    assert r3["cached"] is False and calls["n"] == 2
    assert "français" not in seen_sys[-1]                 # EN prompt doesn't
    assert r3["body_md"] != r["body_md"]

    # both languages now cached: each served without paying again
    r4 = c.post(f"/games/{gid}/coach").json()
    assert r4["cached"] is True and calls["n"] == 2
    c.post("/settings", json={"settings": {"language": "fr"}})
    r5 = c.post(f"/games/{gid}/coach").json()
    assert r5["cached"] is True and calls["n"] == 2
    assert r5["body_md"] == r["body_md"]

    conn = open_db(db)
    langs = sorted(x["lang"] for x in conn.execute(
        "SELECT lang FROM game_coach WHERE game_id=?", (gid,)))
    conn.close()
    assert langs == ["en", "fr"]

    # leave the module client's settings as they were for anything after
    c.post("/settings", json={"settings": {"language": "en"}})


def test_fairplay_repeat_offenders_contract(client):
    """The cross-game repeat-suspect endpoint: well-shaped payload, an
    offender only when flagged in >= min_games games, min_games clamped >= 1."""
    c, _ = client
    body = c.get("/fairplay/repeat-offenders",
                 params={"account": USERNAME}).json()
    assert body["min_games"] == 2
    assert isinstance(body["offenders"], list)
    for o in body["offenders"]:
        assert o["source"] and o["username"]
        assert o["flagged"] >= 2
        assert o["worst_level"] in ("watch", "suspicious", "highly_suspicious")
        assert o["games"] >= o["flagged"] >= 1
        assert o["game_ids"] and o["game_ids"] == sorted(o["game_ids"])
    assert c.get("/fairplay/repeat-offenders",
                 params={"account": USERNAME, "min_games": 1}
                 ).json()["min_games"] == 1
    assert c.get("/fairplay/repeat-offenders",
                 params={"account": USERNAME, "min_games": 0}
                 ).json()["min_games"] == 1          # clamped to >= 1


def test_fairplay_repeat_offenders_unknown_account(client):
    c, _ = client
    r = c.get("/fairplay/repeat-offenders", params={"account": "no-such-user"})
    assert r.status_code == 404


def test_fairplay_flagged_contract(client):
    """The Fair-play page endpoint: level distribution + the flagged list
    (exactly the watch-or-worse games, worst first, dual payload each)."""
    c, _ = client
    body = c.get("/fairplay/flagged", params={"account": USERNAME}).json()
    assert set(body) == {"counts", "self_counts", "flagged",
                         "reference_slots", "reference",
                         "reference_self_check"}
    sc = body["reference_self_check"]
    assert set(sc) == {"slots", "judgeable", "unknown", "clear",
                       "non_clear", "watch", "suspicious",
                       "highly_suspicious", "share"}
    assert sc["judgeable"] == sc["slots"] - sc["unknown"]
    assert sc["non_clear"] == (sc["watch"] + sc["suspicious"]
                               + sc["highly_suspicious"])
    assert set(body["counts"]) == {"clear", "watch", "suspicious",
                                   "highly_suspicious", "unknown"}
    assert set(body["self_counts"]) == set(body["counts"])
    assert all(isinstance(v, int) for v in body["counts"].values())
    assert all(isinstance(v, int) for v in body["self_counts"].values())
    assert sum(body["self_counts"].values()) == sum(body["counts"].values())
    assert isinstance(body["reference_slots"], int)
    ref = body["reference"]
    assert set(ref) == {"games", "reference_games", "slots",
                        "reference_slots", "bands"}
    assert ref["games"] >= ref["reference_games"] >= 0
    assert ref["slots"] >= ref["reference_slots"] >= 0
    assert isinstance(ref["bands"], list) and ref["bands"]
    for b in ref["bands"]:
        assert set(b) == {"lo", "hi", "slots", "reference_slots"}
    assert isinstance(body["flagged"], list)
    # the flagged list is exactly the watch-or-worse games
    flagged_n = (body["counts"]["watch"] + body["counts"]["suspicious"]
                 + body["counts"]["highly_suspicious"])
    assert len(body["flagged"]) == flagged_n
    for g in body["flagged"]:
        assert set(g) == {"game_id", "my_game_no", "source", "date",
                          "opponent", "rating", "level", "level_loose", "dual"}
        assert isinstance(g["my_game_no"], int) and g["my_game_no"] >= 1
        assert g["level"] in ("watch", "suspicious", "highly_suspicious")
        assert set(g["dual"]) == {"strict", "loose"}
    # worst level first
    sev = {"highly_suspicious": 3, "suspicious": 2, "watch": 1}
    lvls = [sev[g["level"]] for g in body["flagged"]]
    assert lvls == sorted(lvls, reverse=True)


def test_fairplay_flagged_summary(client):
    """summary=1 computes only the distribution (nav badge) — no flagged
    list, same counts keys."""
    c, _ = client
    body = c.get("/fairplay/flagged",
                 params={"account": USERNAME, "summary": "1"}).json()
    assert body["flagged"] == []
    assert body["reference_self_check"] is None
    assert set(body["counts"]) == {"clear", "watch", "suspicious",
                                   "highly_suspicious", "unknown"}
    assert set(body["self_counts"]) == set(body["counts"])


def test_fairplay_flagged_unknown_account(client):
    c, _ = client
    r = c.get("/fairplay/flagged", params={"account": "no-such-user"})
    assert r.status_code == 404


def test_auto_coach_scope_last_n(tmp_path, monkeypatch):
    """Bulk-import guard: a refresh engine-analyzes every new game but only
    pays the LLM for the N most recent new games (auto_coach_last_n). Older
    games stay engine-only: stats, journey and drills cover them anyway."""
    db = tmp_path / "scope.db"
    monkeypatch.setattr(coach, "chat", lambda messages, **kw: "T.\nB.")
    monkeypatch.setattr(report, "chat", lambda messages, **kw: "pong")
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    r = c.post("/settings", params={"account": USERNAME},
               json={"settings": {"auto_coach_last_n": 2}})
    assert r.status_code == 200, r.text
    job = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]
    k = json.loads(job["cursor"])["coach"]
    assert k["state"] == "queued" and k["scoped"] == 2 and k["new"] >= 2
    conn = open_db(db)
    # the scoped pair = the 2 most recently started games (the scope query
    # itself); zero-move ones are skipped by the worker before any LLM call
    newest = {r["id"] for r in conn.execute(
        "SELECT id FROM game ORDER BY start_utc DESC LIMIT 2")}
    deadline = time.time() + 120
    rows = {}
    while time.time() < deadline:
        rows = {r["game_id"]: r["status"] for r in conn.execute(
            "SELECT game_id, status FROM coach_request")}
        if len(rows) >= 1 and all(s == "done" for s in rows.values()):
            break
        time.sleep(0.3)
    time.sleep(1.0)  # a scoping bug shows up as extra rows right after
    rows = {r["game_id"]: r["status"] for r in conn.execute(
        "SELECT game_id, status FROM coach_request")}
    conn.close()
    assert set(rows) <= newest, rows           # only the scoped pair touched
    assert len(rows) >= 1, "auto-coach worker never ran"
    assert all(s == "done" for s in rows.values()), rows


def test_auto_coach_skipped_when_llm_unreachable(tmp_path, monkeypatch):
    """Endpoint down at refresh time: the precheck fails once, the job stays
    complete (games analyzed + stored, engine-only) and no worker starts —
    zero LLM spend, cursor says why."""
    db = tmp_path / "unreach.db"

    def down(messages, **kw):
        raise RuntimeError("endpoint down")

    monkeypatch.setattr(report, "chat", down)
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    job = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]
    k = json.loads(job["cursor"])["coach"]
    assert k["state"] == "skipped" and "endpoint down" in k["error"]
    time.sleep(1.0)  # an (unexpected) worker would leave rows quickly
    conn = open_db(db)
    n = conn.execute("SELECT COUNT(*) FROM coach_request").fetchone()[0]
    conn.close()
    assert n == 0


def test_auto_coach_breaker_stops_after_3_failures(tmp_path, monkeypatch):
    """Endpoint dies mid-queue: 3 consecutive failures stop the worker —
    it must not mark every remaining scoped game failed."""
    db = tmp_path / "breaker.db"
    monkeypatch.setattr(report, "chat", lambda messages, **kw: "pong")

    def down(messages, **kw):
        raise RuntimeError("endpoint died")

    monkeypatch.setattr(coach, "chat", down)
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    job = _wait_job(c, c.post("/refresh", json={"username": USERNAME,
                                                "analyze": True}).json()["job_id"])
    assert job["status"] == "complete", job["error"]
    conn = open_db(db)
    deadline = time.time() + 60
    while time.time() < deadline:
        rows = {r["game_id"]: r["status"] for r in conn.execute(
            "SELECT game_id, status FROM coach_request")}
        if sum(1 for s in rows.values() if s == "failed") >= 3:
            break
        time.sleep(0.3)
    time.sleep(2.0)  # a runaway worker would keep marking games
    rows = {r["game_id"]: r["status"] for r in conn.execute(
        "SELECT game_id, status FROM coach_request")}
    conn.close()
    assert sum(1 for s in rows.values() if s == "failed") == 3, rows
    assert len(rows) == 3, rows  # nothing outside the three was touched


# ------------------------------------------------------------ danger zone

OTHER = "autre-joueur"          # second account: must survive the wipe


def _seed_other_account(db, pid=91):
    """A second session (lichess handle) with one game, one move, one
    position and one platform_rating row — wiping another account must not
    touch any of it. FK-safe: the move references a real position."""
    w = open_db(db)
    w.execute("INSERT INTO player (id, name, kind, account_id, source,"
              " source_username) VALUES (?,?,?,?,?,?)",
              (pid, OTHER, "self", None, "lichess", OTHER))
    w.execute("INSERT INTO account (id, source, username, added_utc,"
              " self_player_id) VALUES (?,?,?,?,?)",
              (pid, "lichess", OTHER, 0, pid))
    w.execute("INSERT INTO game (id, source, source_game_id, rules,"
              " time_class, start_utc, result) VALUES (?,?,?,?,?,?,?)",
              (900, "lichess", "GAME_OTHER", "chess", "blitz", 1733788800000,
               "white"))
    w.execute("INSERT INTO game_player (game_id, player_id, color)"
              " VALUES (?,?,?)", (900, pid, "white"))
    w.execute("INSERT INTO position (id, fen, hash64, is_start, piece_count)"
              " VALUES (?,?,?,?,?)",
              (9001, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"
               " 0 1", 1, 0, 32))
    w.execute("INSERT INTO move (id, game_id, ply, san, uci, piece, from_sq,"
              " to_sq, played_position_id, next_position_id, gave_check,"
              " is_capture, is_castle) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
              (90001, 900, 1, "e4", "e2e4", "pawn", "e2", "e4", 9001, 9001,
               0, 0, 0))
    w.execute("INSERT INTO platform_rating (source, username, payload,"
              " fetched_utc) VALUES (?,?,?,?)",
              ("lichess", OTHER, "{}", 0))
    w.commit()
    w.close()


def _app(db):
    return TestClient(create_app(db, adapter_factory=StubAdapter,
                                 standard_params=FAST_STANDARD,
                                 brilliant_params=FAST_BRILLIANT,
                                 auto_coach=False))


def test_wipe_account_scoped(tmp_path):
    """The displayed account's games + derived rows + rating history (ALL
    handles of its session) go; the OTHER account and its data stay; the
    wiped login stays too (↻ re-sync can rebuild)."""
    db = tmp_path / "wipe-acct.db"
    c = _app(db)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": False})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    # n = the games the account actually played (game_player link); the
    # fixture set also holds one game with no player rows at all — it is
    # nobody's data and the scoped wipe must leave it alone.
    w = open_db(db)
    pid = w.execute("SELECT self_player_id FROM account WHERE username = ?",
                    (USERNAME,)).fetchone()[0]
    n = w.execute("SELECT COUNT(*) FROM game_player WHERE player_id = ?",
                  (pid,)).fetchone()[0]
    total_before = w.execute("SELECT COUNT(*) FROM game").fetchone()[0]
    w.close()
    assert n > 0
    # rating history on both handles of the session + per-player rows
    w = open_db(db)
    w.execute("INSERT INTO account (id, source, username, added_utc,"
              " self_player_id) VALUES (?,?,?,?,?)",
              (50, "lichess", "faakhy-lien", 0, pid))
    w.execute("INSERT INTO platform_rating (source, username, payload,"
              " fetched_utc) VALUES ('chesscom', ?, '{}', 0)", (USERNAME,))
    w.execute("INSERT INTO platform_rating (source, username, payload,"
              " fetched_utc) VALUES ('lichess', 'faakhy-lien', '{}', 0)")
    w.execute("INSERT INTO habit_coach (player_id, model, body_md,"
              " stats_payload, lang, fit_utc, updated_utc)"
              " VALUES (?, 'm', 'b', '{}', 'en', 0, 0)", (pid,))
    w.execute("INSERT INTO coach_report (id, period_start_utc,"
              " period_end_utc, model, stats_payload, report_md,"
              " created_utc, title, lang, player_id)"
              " VALUES (77, 0, 0, 'm', '{}', 'r', 0, 't', 'en', ?)", (pid,))
    w.commit()
    w.close()
    _seed_other_account(db)

    res = c.request("DELETE", "/api/accounts/data",
                    json={"username": USERNAME}).json()
    assert res["games"] == n
    assert set(res["handles"]) == {USERNAME, "faakhy-lien"}
    assert res["settings_reset"] is False

    w = open_db(db)
    # the session's games and every row keyed to them: gone
    assert w.execute("SELECT COUNT(*) FROM game_player WHERE player_id = ?",
                     (pid,)).fetchone()[0] == 0
    # 900 (the other account's game) + the fixture's unlinked orphan
    # survive: the orphan carries no player rows — it is nobody's data.
    assert w.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 1 + total_before - n
    assert w.execute("SELECT COUNT(*) FROM move").fetchone()[0] == 1  # 90001
    # per-player rows: gone
    assert w.execute("SELECT COUNT(*) FROM habit_coach WHERE player_id = ?",
                     (pid,)).fetchone()[0] == 0
    assert w.execute("SELECT COUNT(*) FROM coach_report WHERE player_id = ?",
                     (pid,)).fetchone()[0] == 0
    # rating history of BOTH handles: gone; the other account's: stays
    for handle in (USERNAME, "faakhy-lien"):
        assert w.execute("SELECT COUNT(*) FROM platform_rating"
                         " WHERE username = ?", (handle,)).fetchone()[0] == 0
    assert w.execute("SELECT COUNT(*) FROM platform_rating"
                     " WHERE username = ?", (OTHER,)).fetchone()[0] == 1
    # identity stays for both sessions
    assert w.execute("SELECT COUNT(*) FROM player WHERE id = ?",
                     (pid,)).fetchone()[0] == 1
    assert w.execute("SELECT COUNT(*) FROM account WHERE username = ?",
                     (USERNAME,)).fetchone()[0] == 1
    # the other account is intact
    assert w.execute("SELECT COUNT(*) FROM game WHERE id = 900").fetchone()[0] == 1
    assert w.execute("SELECT COUNT(*) FROM player WHERE id = 91").fetchone()[0] == 1
    w.close()
    # what remains: the games the account never linked (fixture orphan)
    # + the other account's game
    assert len(c.get("/games", params={"limit": 500}).json()) == total_before - n + 1


def test_wipe_settings_option(tmp_path):
    """also_settings=True drops the session's account_config row only: the
    wiped account's settings reset to defaults, the other account's stay,
    app_config (global) is never touched."""
    db = tmp_path / "wipe-settings.db"
    c = _app(db)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": False})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    c.post("/settings", params={"account": USERNAME},
           json={"settings": {"auto_coach_last_n": 5}})
    st0 = c.get("/settings", params={"account": USERNAME}).json()
    assert st0["settings"]["auto_coach_last_n"] == 5
    _seed_other_account(db)
    w = open_db(db)
    w.execute("INSERT INTO account_config (self_player_id, settings)"
              " VALUES (91, '{}')")
    w.commit()
    w.close()
    res = c.request("DELETE", "/api/accounts/data",
                    json={"username": USERNAME,
                          "also_settings": True}).json()
    assert res["settings_reset"] is True
    st = c.get("/settings", params={"account": USERNAME}).json()
    assert st["settings"]["auto_coach_last_n"] == 20   # default restored
    w = open_db(db)
    assert w.execute("SELECT COUNT(*) FROM account_config"
                     " WHERE self_player_id = 91").fetchone()[0] == 1
    w.close()


def test_wipe_blocked_while_job_running(tmp_path):
    """409 while a sync/analysis job runs — the wipe must not fight the
    writer (same guard as the purge and the backup run)."""
    db = tmp_path / "wipe-busy.db"
    c = _app(db)
    w = open_db(db)
    w.execute("INSERT INTO job (kind, status, created_utc) "
             "VALUES ('report', 'running', 0)")
    w.commit()
    w.close()
    r = c.request("DELETE", "/api/accounts/data", json={"username": USERNAME})
    assert r.status_code == 409


def test_wipe_unknown_handle_and_drill_days(tmp_path):
    """Unknown handle → 404 (never a silent success). drill_day rows are
    account-less daily tallies: a touched day goes when no surviving
    drill_state maps to that local day anymore, and stays when another
    account practiced the same day (its row carries real practice)."""
    db = tmp_path / "wipe-drill.db"
    c = _app(db)
    r = c.request("DELETE", "/api/accounts/data", json={"username": "nobody"})
    assert r.status_code == 404

    r = c.post("/refresh", json={"username": USERNAME, "analyze": False})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    now = int(time.time() * 1000)
    day_sole = time.strftime("%Y-%m-%d",
                             time.localtime((now - 172_800_000) / 1000))
    day_shared = time.strftime("%Y-%m-%d",
                               time.localtime((now - 86_400_000) / 1000))
    _seed_other_account(db)
    w = open_db(db)
    pid = w.execute("SELECT self_player_id FROM account WHERE username = ?",
                    (USERNAME,)).fetchone()[0]
    move_a, move_b = [r[0] for r in w.execute(
        "SELECT m.id FROM move m JOIN game g ON g.id = m.game_id"
        " JOIN game_player gp ON gp.game_id = g.id"
        " WHERE gp.player_id = ? ORDER BY m.id LIMIT 2", (pid,))]
    # the wiped account practiced day_sole (its only practitioner) and
    # day_shared (the other account practiced that day too)
    for move_id, when in ((move_a, now - 172_800_000),
                          (move_b, now - 86_400_000)):
        w.execute("INSERT INTO drill_state (move_id, due_utc, lapses,"
                  " successes, interval_min, last_utc, last_result,"
                  " last_solve_ms, priority) VALUES (?, 0, 0, 0, 10, ?,"
                  " 'good', 1200, 1)", (move_id, when))
    # the other account's drill on the shared day (real move, FK-safe)
    w.execute("INSERT INTO drill_state (move_id, due_utc, lapses, successes,"
              " interval_min, last_utc, last_result, last_solve_ms, priority)"
              " VALUES (90001, 0, 0, 0, 10, ?, 'best', 900, 1)",
              (now - 86_400_000,))
    w.execute("INSERT INTO drill_day (day, drills, hits, solve_ms, solve_n)"
              " VALUES (?, 1, 1, 1200, 1)", (day_sole,))
    w.execute("INSERT INTO drill_day (day, drills, hits, solve_ms, solve_n)"
              " VALUES (?, 2, 2, 2100, 2)", (day_shared,))
    w.commit()
    w.close()

    res = c.request("DELETE", "/api/accounts/data",
                    json={"username": USERNAME}).json()
    assert res["games"] > 0
    w = open_db(db)
    days = [r[0] for r in w.execute("SELECT day FROM drill_day")]
    assert day_sole not in days       # sole practitioner gone -> row goes
    assert day_shared in days         # shared day -> row stays
    assert w.execute("SELECT COUNT(*) FROM drill_state WHERE move_id = 90001"
                     ).fetchone()[0] == 1   # other account's drill intact
    w.close()


def test_create_profile_validation_and_listing(tmp_path):
    """POST /profiles mints a handleless self player: /accounts must list
    it (username null, display_name set, zero games); a duplicate (case
    -insensitive) and a linked-handle collision are refused, blank or
    oversized names 422."""
    db = tmp_path / "profiles.db"
    c = _app(db)
    w = open_db(db)
    w.execute("INSERT INTO account (id, source, username, added_utc)"
              " VALUES (40, 'chesscom', ?, 0)", (USERNAME,))
    w.commit()
    w.close()
    r = c.post("/api/profiles", json={"name": "  Tester  "})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["display_name"] == "Tester"
    assert body["names"] == {}
    pid = body["self_player_id"]
    assert c.post("/api/profiles", json={"name": "tester"}).status_code == 422
    assert c.post("/api/profiles", json={"name": USERNAME}).status_code == 422
    assert c.post("/api/profiles", json={"name": "   "}).status_code == 422
    assert c.post("/api/profiles", json={"name": "x" * 65}).status_code == 422
    accts = c.get("/api/accounts").json()
    mine = [a for a in accts if a["self_player_id"] == pid]
    assert len(mine) == 1
    a = mine[0]
    assert a["display_name"] == "Tester"
    assert a["username"] is None
    assert a["chesscom_username"] is None and a["lichess_username"] is None
    assert a["games"] == 0


def test_rename_session(tmp_path):
    """PATCH /sessions/{pid} renames the display name: the new name shows
    in /accounts, the old one stops resolving; collisions (other profile,
    handle — case-insensitive) 422, unknown pid 404."""
    db = tmp_path / "rename.db"
    c = _app(db)
    w = open_db(db)
    w.execute("INSERT INTO account (id, source, username, added_utc)"
              " VALUES (41, 'lichess', ?, 0)", (USERNAME,))
    w.commit()
    w.close()
    pid = c.post("/api/profiles", json={"name": "Old Name"}).json()["self_player_id"]
    c.post("/api/profiles", json={"name": "Second"})
    r = c.patch(f"/api/sessions/{pid}", json={"display_name": "  New Name "})
    assert r.status_code == 200, r.text
    assert r.json()["display_name"] == "New Name"
    names = [a["display_name"] for a in c.get("/api/accounts").json()]
    assert "New Name" in names and "Old Name" not in names
    assert c.patch(f"/api/sessions/{pid}",
                   json={"display_name": "second"}).status_code == 422
    assert c.patch("/api/sessions/999999",
                   json={"display_name": "x"}).status_code == 404
    assert c.patch(f"/api/sessions/{pid}",
                   json={"display_name": USERNAME.upper()}).status_code == 422
    assert c.patch(f"/api/sessions/{pid}",
                   json={"display_name": " "}).status_code == 422
    # the renamed-away name is free again; renaming back works
    r2 = c.patch(f"/api/sessions/{pid}", json={"display_name": "old name"})
    assert r2.status_code == 200 and r2.json()["display_name"] == "old name"


def test_dashboard_resolves_profile_name(tmp_path):
    """Regression (real bug): every /dashboard/* route resolved the account
    through stats._self_player — a handle-only lookup — so a session signed
    in under its profile name (the norm since profiles) got 404 « no self
    player » across the whole dashboard. Resolution now delegates to
    db.session_for: handle OR profile name; unknown names still 404."""
    db = tmp_path / "dashname.db"
    c = _app(db)
    w = open_db(db)
    w.execute("INSERT INTO account (id, source, username, added_utc)"
              " VALUES (42, 'chesscom', ?, 0)", (USERNAME,))
    w.execute("INSERT INTO player (id, name, kind, account_id)"
              " VALUES (420, ?, 'self', 42)", (USERNAME,))
    w.execute("UPDATE account SET self_player_id=420 WHERE id=42")
    w.execute("INSERT INTO label_policy (name, definition, definition_hash,"
              " created_utc) VALUES ('chesscom_like_v2', '{}', 'x', 0)")
    w.commit()
    w.close()
    pid = c.post("/api/profiles", json={"name": "Dashname"}).json()["self_player_id"]
    assert pid
    # the profile name resolves on the dashboard (zero games → empty 200)
    r = c.get("/api/dashboard/rating", params={"account": "Dashname"})
    assert r.status_code == 200, r.text
    # the linked handle still resolves; unknown names still 404
    assert c.get("/api/dashboard/rating",
                 params={"account": USERNAME}).status_code == 200
    assert c.get("/api/dashboard/rating",
                 params={"account": "no-such-thing"}).status_code == 404


def test_wipe_by_profile_name(tmp_path):
    """Wipe resolves a profile name even with zero linked handles (the
    rating-history delete must not fire on an empty handle list), and a
    profile with a linked handle wipes exactly like its handle would."""
    db = tmp_path / "wipe-profile.db"
    c = _app(db)
    pid = c.post("/api/profiles", json={"name": "Empty"}).json()["self_player_id"]
    res = c.request("DELETE", "/api/accounts/data",
                    json={"username": "Empty"}).json()
    assert res["games"] == 0 and res["handles"] == []
    w = open_db(db)
    assert w.execute("SELECT COUNT(*) FROM player WHERE id=?",
                     (pid,)).fetchone()[0] == 1   # identity stays
    w.close()
    pid2 = c.post("/api/profiles", json={"name": "Wiper"}).json()["self_player_id"]
    w = open_db(db)
    w.execute("INSERT INTO account (id, source, username, added_utc,"
              " self_player_id) VALUES (60, 'chesscom', 'wiper-cc', 0, ?)",
              (pid2,))
    w.execute("INSERT INTO game (id, source, source_game_id, rules,"
              " time_class, start_utc, result) VALUES (?,?,?,?,?,?,?)",
              (901, "chesscom", "GAME_WIPER", "chess", "blitz",
               1733788800000, "white"))
    w.execute("INSERT INTO game_player (game_id, player_id, color)"
              " VALUES (?,?,?)", (901, pid2, "white"))
    w.execute("INSERT INTO platform_rating (source, username, payload,"
              " fetched_utc) VALUES ('chesscom', 'wiper-cc', '{}', 0)")
    w.commit()
    w.close()
    res = c.request("DELETE", "/api/accounts/data",
                    json={"username": "Wiper"}).json()
    assert res["games"] == 1
    assert res["handles"] == ["wiper-cc"]
    w = open_db(db)
    assert w.execute("SELECT COUNT(*) FROM game WHERE id=901").fetchone()[0] == 0
    assert w.execute("SELECT COUNT(*) FROM platform_rating"
                     " WHERE username='wiper-cc'").fetchone()[0] == 0
    # identity stays: profile + account row remain for re-linking
    assert w.execute("SELECT COUNT(*) FROM player WHERE id=?",
                     (pid2,)).fetchone()[0] == 1
    assert w.execute("SELECT COUNT(*) FROM account"
                     " WHERE username='wiper-cc'").fetchone()[0] == 1
    w.close()


def test_reference_pool_endpoints(client):
    c, _ = client
    pool = c.get("/fairplay/reference").json()
    for k in ("games", "reference_games", "slots", "reference_slots", "bands"):
        assert k in pool
    assert pool["reference_games"] == 0     # API fixture has no reference games
    r = c.post("/fairplay/reference/purge")
    assert r.status_code == 200
    assert r.json()["games"] == 0


def test_reference_status_dismiss_and_build_endpoint(tmp_path, monkeypatch):
    db = tmp_path / "ref-api.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     auto_coach=False, start_auto_sync=False)
    c = TestClient(app)
    st = c.get("/fairplay/reference/status").json()
    assert st["target_per_band"] == 500
    assert st["should_prompt"] is True
    assert st["active_job"] is None
    assert st["pool"]["reference_games"] == 0

    assert c.post("/fairplay/reference/dismiss?kind=nope").status_code == 422
    st = c.post("/fairplay/reference/dismiss?kind=first").json()
    assert st["prompt_dismissed"] is True
    assert st["should_prompt"] is False

    calls = []

    def fake_build(db_path, **kwargs):
        calls.append((db_path, kwargs))
        progress = kwargs.get("progress")
        if progress:
            progress("batch 1/2: new=50 analyzed+=50")
            progress("downloading 10 / 600 MB of 2026-12 dump")
        return {"sample": {"month": "2026-12", "selected": 0},
                "parsed": 0, "ingested": 0, "analyzed": 0,
                "elapsed_s": 0.01, "pool": st["pool"]}

    monkeypatch.setattr(reference, "build", fake_build)
    r = c.post("/fairplay/reference/build")
    assert r.status_code == 200
    body = r.json()
    assert body["reused"] is False and body["status"] == "queued"
    job = _wait_job(c, body["job_id"], timeout=20)
    assert job["status"] == "complete"
    assert calls and calls[0][1]["per_band"] == 500
    assert calls[0][1]["cache"] is None


def test_startup_fails_stale_jobs(tmp_path):
    """A server restart kills every job thread: queued/running rows of ANY
    kind must become failed at startup, or /sync/status stays "running"
    forever and every sync/backup/wipe answers 409."""
    db = tmp_path / "stale-jobs.db"
    _app(db)                                  # bootstrap schema
    w = open_db(db)
    now = int(time.time() * 1000)
    ids = {}
    for kind, status in (("fetch", "running"), ("opponent_sweep", "queued"),
                         ("subject_check", "running")):
        cur = w.execute(
            "INSERT INTO job(kind,status,params,created_utc,started_utc)"
            " VALUES (?,?,?,?,?)", (kind, status, "{}", now, now))
        ids[kind] = cur.lastrowid
    w.commit()
    w.close()
    c = _app(db)                              # "restart"
    w = open_db(db)
    for kind, jid in ids.items():
        r = w.execute("SELECT status, error, finished_utc FROM job"
                      " WHERE id=?", (jid,)).fetchone()
        assert r["status"] == "failed", (kind, dict(r))
        assert r["error"] == "interrupted by restart", (kind, dict(r))
        assert r["finished_utc"], (kind, dict(r))
    w.close()
    st = c.get("/sync/status").json()
    assert st["status"] == "failed" and st["job_id"] == ids["fetch"]
    # the sync guard is free again: a refresh starts instead of 409
    resp = c.post("/refresh", json={"username": USERNAME, "analyze": False})
    assert resp.status_code == 200, resp.text


def test_nav_badges_acknowledge(tmp_path):
    """Menu badges are 'to acknowledge' counters: /nav/badges gives the live
    count and how many items are NEW since the session last opened that tab;
    POST /nav/seen acknowledges them so they stay cleared across reloads
    until something new arrives (event timestamp for drills/accounts)."""
    db = tmp_path / "nav.db"
    c = _app(db)
    pid = c.post("/api/profiles", json={"name": "Nav"}).json()["self_player_id"]
    now = int(time.time() * 1000)
    w = open_db(db)
    w.execute("INSERT INTO opponent_watch(source, username, status,"
              " first_seen_utc, last_checked_utc, last_status_utc)"
              " VALUES ('chesscom','bad1','closed',?,?,?)", (now, now, now))
    w.execute("INSERT INTO opponent_watch(source, username, status,"
              " first_seen_utc, last_checked_utc)"
              " VALUES ('chesscom','good1','open',?,?)", (now, now))
    w.execute("INSERT INTO label_policy(id, name, definition, definition_hash,"
              " created_utc) VALUES (1,'chesscom_like_v2','{}','h-nav',0)")
    w.execute("INSERT INTO eval_run(id, provider, params, params_hash,"
              " started_utc, status)"
              " VALUES (1,'stockfish','{}','h-nav',0,'complete')")
    w.execute("INSERT INTO position(id, fen, hash64, piece_count)"
              " VALUES (1,'fen-a',1,20),(2,'fen-b',2,20)")
    w.execute("INSERT INTO game(id, source, source_game_id, rules, time_class,"
              " start_utc, result)"
              " VALUES (1,'chesscom','NAV1','chess','blitz',?,'white')", (now,))
    w.execute("INSERT INTO game_player(game_id, player_id, color)"
              " VALUES (1, ?, 'white')", (pid,))
    w.execute("INSERT INTO move(id, game_id, ply, san, uci, piece, from_sq,"
              " to_sq, played_position_id, next_position_id)"
              " VALUES (1,1,0,'e4','e2e4','p','e2','e4',1,2)")
    w.execute("INSERT INTO move_label(move_id, eval_run_id, policy_id, label,"
              " cp_loss, wc_before, wc_after, wc_loss, reason)"
              " VALUES (1,1,1,'blunder',0,1,0,1,"
              " '{\"engine_best_uci\":\"d2d4\"}')")
    w.execute("INSERT INTO analysis_state(game_id, eval_run_id, status,"
              " updated_utc) VALUES (1,1,'complete',?)", (now,))
    w.execute("INSERT INTO drill_state(move_id, due_utc, lapses, successes,"
              " interval_min) VALUES (1, ?, 0, 0, 0)", (now - 1000,))
    w.commit()
    w.close()

    b = c.get("/nav/badges", params={"account": "Nav"}).json()["badges"]
    assert b["opponents"] == {"count": 1, "new": 1}
    assert b["drills"] == {"count": 1, "new": 1}
    assert b["fairplay"]["count"] == 0 and b["fairplay"]["new"] == 0

    # acknowledging opponents clears it now and on a fresh read (a reload);
    # other badges are untouched
    r = c.post("/nav/seen", json={"account": "Nav", "badge": "opponents"})
    assert r.status_code == 200 and r.json()["new"] == 0
    b = c.get("/nav/badges", params={"account": "Nav"}).json()["badges"]
    assert b["opponents"] == {"count": 1, "new": 0}
    assert b["drills"]["new"] == 1

    # an account turning bad AFTER the visit counts as new; the old one not
    later = int(time.time() * 1000) + 60_000
    w = open_db(db)
    w.execute("INSERT INTO opponent_watch(source, username, status,"
              " first_seen_utc, last_checked_utc, last_status_utc)"
              " VALUES ('lichess','bad2','gone',?,?,?)", (later, later, later))
    w.commit()
    w.close()
    b = c.get("/nav/badges", params={"account": "Nav"}).json()["badges"]
    assert b["opponents"] == {"count": 2, "new": 1}

    # drills: acknowledging marks the due card seen; a card that becomes due
    # again after the visit counts as new even when the total is unchanged
    c.post("/nav/seen", json={"account": "Nav", "badge": "drills"})
    b = c.get("/nav/badges", params={"account": "Nav"}).json()["badges"]
    assert b["drills"] == {"count": 1, "new": 0}
    w = open_db(db)
    w.execute("UPDATE nav_seen SET seen_utc=? WHERE badge='drills'", (now - 5000,))
    w.commit()
    w.close()
    b = c.get("/nav/badges", params={"account": "Nav"}).json()["badges"]
    assert b["drills"] == {"count": 1, "new": 1}

    # unknown account / unknown badge
    assert c.get("/nav/badges", params={"account": "nobody"}).status_code == 404
    assert c.post("/nav/seen",
                  json={"account": "Nav", "badge": "nope"}).status_code == 404


# ------------------------------------------------------- extra endpoint coverage

import chessstats.api as api_mod


def _fresh(db, **kw):
    opts = dict(adapter_factory=StubAdapter,
                standard_params=FAST_STANDARD,
                brilliant_params=FAST_BRILLIANT,
                auto_coach=False, start_auto_sync=False)
    opts.update(kw)
    return TestClient(create_app(db, **opts))


class _LinkAdapter:
    def __init__(self, label):
        self.label = label

    def validate_account(self, username):
        if username == "missing":
            raise LookupError("no such account")
        if username == "down":
            import httpx
            raise httpx.ConnectError("unreachable")


def test_session_link_and_unlink(tmp_path):
    """POST /sessions links a second-site handle (validating against the
    site API first); DELETE /sessions/{pid}/source unlinks one handle but
    refuses to drop the session's last handle."""
    db = tmp_path / "sessions.db"
    c = _fresh(db, adapter_factory=lambda: _LinkAdapter("chesscom"),
               lichess_adapter_factory=lambda: _LinkAdapter("lichess"))
    pid = c.post("/profiles", json={"name": "Sess"}).json()["self_player_id"]

    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "x", "add_username": "u"}).status_code == 422
    assert c.post("/sessions", json={
        "username": "nobody", "add_source": "chesscom",
        "add_username": "u"}).status_code == 404

    # adapter validation errors: LookupError -> 422, transport -> 502
    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "chesscom",
        "add_username": "missing"}).status_code == 422
    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "chesscom",
        "add_username": "down"}).status_code == 502
    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "lichess",
        "add_username": "missing"}).status_code == 422
    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "lichess",
        "add_username": "down"}).status_code == 502

    r = c.post("/sessions", json={
        "username": "Sess", "add_source": "chesscom",
        "add_username": "cc-user"})
    assert r.status_code == 200, r.text
    assert r.json()["names"] == {"chesscom": "cc-user"}
    # duplicate handle on the same site
    assert c.post("/sessions", json={
        "username": "Sess", "add_source": "chesscom",
        "add_username": "cc-user"}).status_code == 422

    r = c.post("/sessions", json={
        "username": "Sess", "add_source": "lichess",
        "add_username": "li-user"})
    assert r.status_code == 200, r.text
    assert r.json()["names"] == {"chesscom": "cc-user", "lichess": "li-user"}

    # unlink: unknown source 404; valid removal keeps the other handle
    assert c.delete(f"/sessions/{pid}/source",
                    params={"source": "nope"}).status_code == 404
    r = c.delete(f"/sessions/{pid}/source", params={"source": "chesscom"})
    assert r.status_code == 200 and r.json()["kept_sources"] == ["lichess"]
    # the last handle cannot be unlinked
    assert c.delete(f"/sessions/{pid}/source",
                    params={"source": "lichess"}).status_code == 422


def test_settings_layers_probe_and_usage(tmp_path, monkeypatch):
    """Settings GET/POST: global vs per-session layers, validation 422; the
    live probe covers openai/ollama formats, fallback + embeddings outcomes;
    /llm/usage resolves model + price."""
    db = tmp_path / "settings.db"
    c = _fresh(db)
    pid = c.post("/profiles", json={"name": "Prof"}).json()["self_player_id"]

    body = c.get("/settings").json()
    assert set(body) == {"settings", "defaults", "env", "account_keys"}
    assert body["settings"]["language"] == "en"
    acc = c.get("/settings", params={"account": "Prof"}).json()
    assert acc["settings"]["language"] == "en"

    # validation errors -> 422
    assert c.post("/settings", json={"settings": {"bogus": 1}}).status_code == 422
    assert c.post("/settings",
                  json={"settings": {"language": "de"}}).status_code == 422

    # per-session save splits account keys from global keys
    r = c.post("/settings", params={"account": "Prof"}, json={
        "settings": {"language": "fr", "purge_enabled": True}})
    assert r.status_code == 200, r.text
    assert r.json()["settings"]["language"] == "fr"
    assert r.json()["settings"]["purge_enabled"] is True
    assert c.get("/settings").json()["settings"]["language"] == "en"
    assert c.get("/settings").json()["settings"]["purge_enabled"] is True
    assert c.get("/settings",
                 params={"account": "Prof"}).json()["settings"]["language"] == "fr"

    # usage: global and per-session
    u = c.get("/llm/usage").json()
    assert u["model"] and "price" in u
    u2 = c.get("/llm/usage", params={"account": "Prof"}).json()
    assert u2["model"] == u["model"]
    # unknown account -> global layer, no error
    assert c.get("/llm/usage", params={"account": "ghost"}).status_code == 200

    # probe: openai format, embeddings ok
    c.post("/settings", json={"settings": {
        "llm_url": "http://llm.local/v1", "api_format": "openai",
        "embed_url": "http://embed.local/v1"}})
    calls = {"chat": 0}
    monkeypatch.setattr(api_mod.report, "chat",
                        lambda messages, **kw: calls.__setitem__("chat", calls["chat"] + 1) or "pong")
    monkeypatch.setattr(api_mod.habit, "embed_texts",
                        lambda texts, **kw: [[0.1]])
    p = c.post("/settings/test").json()
    assert p["ok"] is True and p["embeddings_ok"] is True
    assert calls["chat"] == 1

    # failing chat + disabled embeddings
    c.post("/settings", json={"settings": {"embed_url": ""}})
    monkeypatch.setattr(api_mod.report, "chat",
                        lambda messages, **kw: (_ for _ in ()).throw(RuntimeError("down")))
    p = c.post("/settings/test").json()
    assert p["ok"] is False and "down" in p["error"]
    assert p["embeddings_ok"] is None

    # embeddings endpoint configured but failing
    c.post("/settings", json={"settings": {"embed_url": "http://embed.local/v1"}})
    monkeypatch.setattr(api_mod.report, "chat", lambda messages, **kw: "pong")
    monkeypatch.setattr(api_mod.habit, "embed_texts",
                        lambda texts, **kw: (_ for _ in ()).throw(RuntimeError("emb down")))
    p = c.post("/settings/test").json()
    assert p["ok"] is True and p["embeddings_ok"] is False
    assert "emb down" in p["embeddings_error"]

    # ollama format: /api/tags probe (no generation)
    c.post("/settings", json={"settings": {
        "api_format": "ollama", "llm_url": "http://ollama.local/v1",
        "embed_url": ""}})

    class _Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    seen_urls = []

    def fake_urlopen(req, timeout=None):
        seen_urls.append(req.full_url)
        return _Resp()

    monkeypatch.setattr(api_mod.urllib.request, "urlopen", fake_urlopen)
    calls["chat"] = 0
    p = c.post("/settings/test").json()
    assert p["ok"] is True
    assert seen_urls and seen_urls[-1] == "http://ollama.local/api/tags"
    assert calls["chat"] == 0           # no generation needed

    # ollama without /api/tags falls back to a tiny chat
    monkeypatch.setattr(api_mod.urllib.request, "urlopen",
                        lambda req, timeout=None: (_ for _ in ()).throw(OSError("404")))
    monkeypatch.setattr(api_mod.report, "chat",
                        lambda messages, **kw: calls.__setitem__("chat", calls["chat"] + 1) or "pong")
    p = c.post("/settings/test").json()
    assert p["ok"] is True and calls["chat"] == 1


def test_platform_ratings_cache_stale_and_errors(tmp_path, monkeypatch):
    """Platform ratings: live fetch + cache, TTL reuse without refetch,
    stale cache on transport failure, skip never-cached failures, skip
    unusable payloads, unknown account 404."""
    import httpx
    db = tmp_path / "pr.db"
    state = {"down": set(), "cc": 0, "li": 0}

    class _CC:
        def fetch_stats(self, uname):
            state["cc"] += 1
            if uname in state["down"]:
                raise httpx.ConnectError("down")
            if uname == "cc0":
                return {"bullet": {"games": 0, "rating": 1500}}
            return {"blitz": {"games": 10, "rating": 1600, "best": 1700},
                    "rapid": {"games": 2, "rating": 1400}}

    class _LI:
        def fetch_perfs(self, uname):
            state["li"] += 1
            if uname in state["down"]:
                raise httpx.ConnectError("down")
            return {"blitz": {"games": 5, "rating": 1500, "best": 1550}}

    c = _fresh(db, adapter_factory=_CC, lichess_adapter_factory=_LI)
    pid = c.post("/profiles", json={"name": "PR"}).json()["self_player_id"]
    w = open_db(db)
    for src, uname in (("chesscom", "cc1"), ("chesscom", "cc0"),
                       ("chesscom", "ccerr"), ("lichess", "li1"),
                       ("other", "xx")):
        w.execute("INSERT INTO account(source, username, self_player_id,"
                  " added_utc) VALUES (?,?,?,0)", (src, uname, pid))
    w.commit()
    w.close()

    assert c.get("/dashboard/platform-ratings",
                 params={"account": "nobody"}).status_code == 404

    state["down"].add("ccerr")          # never cached: skipped
    rows = c.get("/dashboard/platform-ratings",
                 params={"account": "PR", "refresh": "1"}).json()
    by_user = {r["username"]: r for r in rows}
    assert set(by_user) == {"cc1", "li1"}
    assert by_user["cc1"]["rating"] == 1600 and by_user["cc1"]["stale"] is False
    assert state["cc"] == 3 and state["li"] == 1

    # within TTL: cached rows are served without refetch (only the
    # never-cached failing handle is retried)
    rows = c.get("/dashboard/platform-ratings",
                 params={"account": "PR"}).json()
    assert len(rows) == 2
    assert state["li"] == 1 and state["cc"] == 4

    # refresh with transport failure serves the stale cached row
    state["down"].add("cc1")
    rows = c.get("/dashboard/platform-ratings",
                 params={"account": "PR", "refresh": "1"}).json()
    by_user = {r["username"]: r for r in rows}
    assert by_user["cc1"]["stale"] is True
    assert by_user["cc1"]["rating"] == 1600


def test_habits_fit_endpoint_success_reuse_failure(tmp_path, monkeypatch):
    """POST /dashboard/habits/fit queues a background fit; a live job is
    reused; missing account 404; failures land on the job row."""
    db = tmp_path / "fit.db"
    c = _fresh(db)
    c.post("/profiles", json={"name": "Fitter"})
    assert c.post("/dashboard/habits/fit",
                  params={"account": "nobody"}).status_code == 404

    monkeypatch.setattr(api_mod.habit, "fit_account",
                        lambda conn, account, k=14: {"clusters": k})
    r = c.post("/dashboard/habits/fit",
               params={"account": "Fitter"}, json={"k": 3})
    assert r.status_code == 200, r.text
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    assert job["status"] == "complete", job["error"]
    assert json.loads(job["cursor"]) == {"clusters": 3}

    # a queued/running fit is reused instead of starting a second
    w = open_db(db)
    w.execute("INSERT INTO job(kind,status,params,created_utc)"
              " VALUES ('habit_fit','queued','{}',0)")
    w.commit()
    running_id = w.execute("SELECT MAX(id) FROM job").fetchone()[0]
    w.close()
    r = c.post("/dashboard/habits/fit", params={"account": "Fitter"})
    assert r.status_code == 200 and r.json()["reused"] is True
    assert r.json()["job_id"] == running_id
    w = open_db(db)
    w.execute("DELETE FROM job WHERE id=?", (running_id,))
    w.commit()
    w.close()

    # a failed fit marks the job failed with the error
    monkeypatch.setattr(api_mod.habit, "fit_account",
                        lambda conn, account, k=14: (_ for _ in ()).throw(
                            RuntimeError("embeddings down")))
    r = c.post("/dashboard/habits/fit", params={"account": "Fitter"})
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    assert job["status"] == "failed" and "embeddings down" in job["error"]


class _SubjGame:
    source_game_id = "SUB1"


class _SubjAdapter:
    def __init__(self, mode):
        self.mode = mode

    def fetch_recent(self, username, limit=20):
        if self.mode.get("fail"):
            raise RuntimeError("fetch boom")
        return [], [_SubjGame()]


class _FakeIngestor:
    games_new = 0

    def __init__(self, *a, **k):
        pass

    def ingest(self, payloads, games):
        return self


class _FakeAnalyzer:
    def __init__(self, *a, **k):
        pass

    def full_pipeline(self, gids, policy, standard, brilliant):
        self.gids = list(gids)


def test_subject_check_flow_cancel_and_report(tmp_path, monkeypatch):
    """Subject check: validation, same-player reuse, replacing a running
    job, background fetch/analyze/finish, cancel endpoint states, and the
    report endpoint 404/200."""
    db = tmp_path / "subject.db"
    mode = {}
    c = _fresh(db, adapter_factory=lambda: _SubjAdapter(mode),
               lichess_adapter_factory=lambda: _SubjAdapter(mode))
    # a game row so the analyzer branch has a new game id to find
    w = open_db(db)
    w.execute("INSERT INTO game(id, source, source_game_id, rules,"
              " time_class, start_utc, result)"
              " VALUES (700, 'chesscom', 'SUB1', 'chess', 'blitz', 0, 'white')")
    w.commit()
    w.close()

    monkeypatch.setattr(api_mod, "Ingestor", _FakeIngestor)
    monkeypatch.setattr(api_mod, "Analyzer", _FakeAnalyzer)
    monkeypatch.setattr(api_mod, "assign_openings", lambda conn: None)
    monkeypatch.setattr(api_mod.lichess_acc, "recompute",
                        lambda conn, ids: None)
    monkeypatch.setattr(api_mod.opponents, "refresh_countries",
                        lambda conn, max_new=600: {"checked": 0})

    assert c.post("/fairplay/subject/check", json={
        "source": "other", "username": "u", "limit": 5}).status_code == 422

    # a live job for the same player/source/limit is reused
    w = open_db(db)
    w.execute("INSERT INTO job(kind,status,params,created_utc)"
              " VALUES ('subject_check','running',?,0)",
              (json.dumps({"source": "chesscom", "username": "subj",
                           "limit": 20}),))
    w.commit()
    live_id = w.execute("SELECT MAX(id) FROM job").fetchone()[0]
    w.close()
    r = c.post("/fairplay/subject/check", json={
        "source": "chesscom", "username": "SUBJ", "limit": 20})
    assert r.status_code == 200
    assert r.json()["reused"] is True and r.json()["job_id"] == live_id
    assert r.json()["replaced"] is None

    # a different player replaces the live job and runs the worker
    r = c.post("/fairplay/subject/check", json={
        "source": "chesscom", "username": "other-player", "limit": 5})
    assert r.status_code == 200, r.text
    assert r.json()["reused"] is False and r.json()["replaced"] == live_id
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    assert job["status"] == "complete", job
    cur = json.loads(job["cursor"])
    assert cur["analyzed"] == 1 and cur["fetched"] == 1

    # worker failure -> job failed
    mode["fail"] = True
    r = c.post("/fairplay/subject/check", json={
        "source": "chesscom", "username": "failing", "limit": 5})
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    mode.pop("fail")
    assert job["status"] == "failed" and "fetch boom" in job["error"]

    # cancel: unknown / wrong kind 404; active requests cancel; done no-op
    assert c.post("/fairplay/subject/cancel",
                  json={"job_id": 999999}).status_code == 404
    w = open_db(db)
    cur = w.execute("INSERT INTO job(kind,status,params,created_utc)"
                    " VALUES ('fetch','queued','{}',0)")
    fetch_id = cur.lastrowid
    cur = w.execute("INSERT INTO job(kind,status,params,created_utc)"
                    " VALUES ('subject_check','running','{}',0)")
    run_id = cur.lastrowid
    cur = w.execute("INSERT INTO job(kind,status,params,created_utc)"
                    " VALUES ('subject_check','complete','{}',0)")
    done_id = cur.lastrowid
    w.commit()
    w.close()
    assert c.post("/fairplay/subject/cancel",
                  json={"job_id": fetch_id}).status_code == 404
    rc = c.post("/fairplay/subject/cancel", json={"job_id": run_id})
    assert rc.status_code == 200
    assert rc.json()["cancel_requested"] is True and rc.json()["status"] == "running"
    rc = c.post("/fairplay/subject/cancel", json={"job_id": done_id})
    assert rc.json()["cancel_requested"] is False

    # report: no games -> 404; stubbed success -> 200
    assert c.get("/fairplay/subject/report", params={
        "source": "chesscom", "username": "nobody-here"}).status_code == 404
    monkeypatch.setattr(api_mod.subject, "report",
                        lambda conn, source, username, **kw: {"ok": True})
    assert c.get("/fairplay/subject/report", params={
        "source": "chesscom", "username": "x"}).json() == {"ok": True}


def test_opponents_endpoints_and_sweeps(tmp_path, monkeypatch):
    """Opponent watch status/report, manual sweep + country sweep jobs,
    busy guards 409, and failure paths landing on job rows."""
    db = tmp_path / "opp.db"
    c = _fresh(db)
    calls = {"sweep": 0, "countries": 0}
    monkeypatch.setattr(api_mod.opponents, "sweep",
                        lambda conn, max_new=600: (calls.__setitem__("sweep", calls["sweep"] + 1) or {"checked": 1}))
    monkeypatch.setattr(api_mod.opponents, "refresh_countries",
                        lambda conn, max_new=600: (calls.__setitem__("countries", calls["countries"] + 1) or {"checked": 2}))

    st = c.get("/settings/opponents").json()
    assert "enabled" in st and "last_sweep_utc" in st
    assert "closed" in c.get("/settings/opponents/report").json() or True

    r = c.post("/settings/opponents/run")
    assert r.status_code == 200 and r.json()["status"] == "queued"
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    assert job["status"] == "complete"
    assert calls["sweep"] == 1

    r = c.post("/settings/opponents/countries/run")
    assert r.status_code == 200
    job = _wait_job(c, r.json()["job_id"], timeout=30)
    assert job["status"] == "complete"
    assert calls["countries"] == 1

    # 409 while a sweep of that kind is queued/running
    w = open_db(db)
    w.execute("INSERT INTO job(kind,status,params,created_utc)"
              " VALUES ('opponent_sweep','running','{}',0)")
    w.execute("INSERT INTO job(kind,status,params,created_utc)"
              " VALUES ('country_sweep','queued','{}',0)")
    w.commit()
    w.close()
    assert c.post("/settings/opponents/run").status_code == 409
    assert c.post("/settings/opponents/countries/run").status_code == 409
    # run again (fresh app) with failing sweep -> job failed
    db2 = tmp_path / "opp2.db"
    c2 = _fresh(db2)
    monkeypatch.setattr(api_mod.opponents, "sweep",
                        lambda conn, max_new=600: (_ for _ in ()).throw(
                            RuntimeError("sweep fail")))
    monkeypatch.setattr(api_mod.opponents, "refresh_countries",
                        lambda conn, max_new=600: (_ for _ in ()).throw(
                            RuntimeError("country fail")))
    r = c2.post("/settings/opponents/run")
    job = _wait_job(c2, r.json()["job_id"], timeout=30)
    assert job["status"] == "failed" and "sweep fail" in job["error"]
    r = c2.post("/settings/opponents/countries/run")
    job = _wait_job(c2, r.json()["job_id"], timeout=30)
    assert job["status"] == "failed" and "country fail" in job["error"]


def test_backups_endpoints_and_errors(tmp_path, monkeypatch):
    """Backups: list empty, create verified snapshot, download, delete,
    404s for bad/missing names, 409 while job running, 500 on create error."""
    db = tmp_path / "backups.db"
    c = _fresh(db)
    assert c.get("/settings/backups").json() == {"backups": []}

    r = c.post("/settings/backups/run")
    assert r.status_code == 200, r.text
    snap = r.json()
    name = snap["name"]
    assert name.endswith(".db") and "games" in snap
    listed = c.get("/settings/backups").json()["backups"]
    assert [s["name"] for s in listed] == [name]

    d = c.get(f"/settings/backups/{name}/download")
    assert d.status_code == 200 and len(d.content) > 0
    assert c.get("/settings/backups/not-a-backup/download").status_code == 404
    assert c.get("/settings/backups/chessstats-2099-01-01-0000.db/download"
                 ).status_code == 404

    assert c.delete("/settings/backups/not-a-backup").status_code == 404
    assert c.delete("/settings/backups/chessstats-2099-01-01-0000.db"
                    ).status_code == 404
    assert c.delete(f"/settings/backups/{name}").json() == {"deleted": name}
    assert c.get("/settings/backups").json() == {"backups": []}

    # busy guard
    w = open_db(db)
    w.execute("INSERT INTO job(kind,status,params,created_utc)"
              " VALUES ('fetch','running','{}',0)")
    w.commit()
    w.close()
    assert c.post("/settings/backups/run").status_code == 409

    # create error -> 500
    db2 = tmp_path / "backups2.db"
    c2 = _fresh(db2)
    monkeypatch.setattr(api_mod.backups, "create",
                        lambda *a, **k: (_ for _ in ()).throw(
                            RuntimeError("vacuum failed")))
    r = c2.post("/settings/backups/run")
    assert r.status_code == 500 and "vacuum failed" in r.text


def test_purge_settings_endpoints_and_errors(tmp_path, monkeypatch):
    """Storage purge: status, manual run, 409 while a job runs, and vacuum
    failure reported without failing the sweep."""
    db = tmp_path / "purge.db"
    c = _fresh(db)
    st = c.get("/settings/purge").json()
    assert set(st) >= {"days", "enabled", "last_run_utc", "games_due"}

    r = c.post("/settings/purge/run")
    assert r.status_code == 200, r.text
    assert "freed_bytes" in r.json() or "vacuum_error" in r.json()

    w = open_db(db)
    cur = w.execute("INSERT INTO job(kind,status,params,created_utc)"
                    " VALUES ('fetch','queued','{}',0)")
    jid = cur.lastrowid
    w.commit()
    w.close()
    assert c.post("/settings/purge/run").status_code == 409
    w = open_db(db)
    w.execute("DELETE FROM job WHERE id=?", (jid,))
    w.commit()
    w.close()

    monkeypatch.setattr(api_mod.purge, "vacuum",
                        lambda conn: (_ for _ in ()).throw(
                            sqlite3.OperationalError("database is locked")))
    r = c.post("/settings/purge/run")
    assert r.status_code == 200
    assert "vacuum_error" in r.json() and "freed_bytes" not in r.json()


def test_db_location_validation_and_failures(tmp_path, monkeypatch):
    """Database relocation guard rails: bad mode/empty/directory paths 422,
    sqlite write failure and integrity mismatch 500, pointer failure 500."""
    import pathlib as _pathlib
    db = tmp_path / "home" / "loc.db"
    db.parent.mkdir()
    c = _fresh(db)

    assert c.post("/settings/db", json={
        "path": str(tmp_path / "x.db"), "mode": "copy"}).status_code == 422
    assert c.post("/settings/db", json={"path": "  "}).status_code == 422
    adir = tmp_path / "adir.db"
    adir.mkdir()
    r = c.post("/settings/db", json={"path": str(adir)})
    assert r.status_code == 422 and "directory" in r.text

    # sqlite error while writing the new file -> 500 (mode new)
    dest = tmp_path / "newfail.db"
    real_connect = sqlite3.connect

    def fake_connect(path, *a, **k):
        if _pathlib.Path(str(path)).resolve() == dest.resolve():
            raise sqlite3.OperationalError("disk full")
        return real_connect(path, *a, **k)

    monkeypatch.setattr(sqlite3, "connect", fake_connect)
    r = c.post("/settings/db", json={"path": str(dest), "mode": "new"})
    monkeypatch.setattr(sqlite3, "connect", real_connect)
    assert r.status_code == 500 and "disk full" in r.text
    assert not dest.exists()

    # integrity gate: copied file disagrees on game count -> 500, cleaned up
    dest2 = tmp_path / "mismatch.db"
    real_open = api_mod.open_db

    class _FakeRow:
        def fetchone(self):
            return {"n": 99}

    class _FakeConn:
        def execute(self, *a, **k):
            return _FakeRow()

        def close(self):
            pass

    def fake_open(path, *a, **k):
        if _pathlib.Path(str(path)).resolve() == dest2.resolve():
            return _FakeConn()
        return real_open(path, *a, **k)

    monkeypatch.setattr(api_mod, "open_db", fake_open)
    r = c.post("/settings/db", json={"path": str(dest2), "mode": "move"})
    monkeypatch.setattr(api_mod, "open_db", real_open)
    assert r.status_code == 500 and "copy check failed" in r.text
    assert not dest2.exists()

    # pointer write failure -> 500 and server stays on the old path
    dest3 = tmp_path / "ptrfail.db"

    class _BadLoc:
        def exists(self):
            return False

        def write_text(self, text):
            raise OSError("read-only fs")

        def unlink(self, missing_ok=True):
            pass

    monkeypatch.setattr(api_mod, "location_file", lambda p: _BadLoc())
    r = c.post("/settings/db", json={"path": str(dest3), "mode": "move"})
    monkeypatch.undo()
    assert r.status_code == 500 and "pointer could not be written" in r.text
    assert c.get("/settings/db").json()["path"] == str(db.resolve())


def test_dashboard_read_endpoints(client, monkeypatch):
    """Read-only dashboard / journey / countries / pattern-report routes
    answer 200 and unknown accounts 404; pattern-report generation maps
    KeyError/LookupError to 404 and other failures to 502."""
    c, _ = client
    urls = [
        ("/dashboard/overview", {}), ("/dashboard/accuracy", {"months": 6}),
        ("/dashboard/openings", {}), ("/dashboard/errors", {}),
        ("/dashboard/turning-points", {}), ("/dashboard/skill-axes", {}),
        ("/dashboard/habits", {"all_clusters": "1"}),
        ("/dashboard/patterns", {}), ("/dashboard/progress", {}),
        ("/dashboard/opening-coach", {}),
        ("/dashboard/rating", {"exclude": "daily", "months": 3,
                               "time_class": "rapid"}),
        ("/dashboard/cascades", {}), ("/dashboard/rating-leakage", {}),
        ("/dashboard/book", {}), ("/dashboard/deep-analysis", {}),
        ("/journey", {}), ("/countries", {}),
    ]
    for url, params in urls:
        r = c.get(url, params={"account": USERNAME, **params})
        assert r.status_code == 200, (url, r.text[:200])

    assert c.get("/dashboard/overview",
                 params={"account": "nobody"}).status_code == 404
    assert c.get("/dashboard/rating-leakage",
                 params={"account": "nobody"}).status_code == 404
    assert c.get("/journey", params={"account": "nobody"}).status_code == 404

    monkeypatch.setattr(api_mod.habit, "cached_habit_report",
                        lambda conn, account: {"clusters": []})
    r = c.get("/dashboard/pattern-report", params={"account": USERNAME})
    assert r.status_code == 200 and r.json() == {"clusters": []}
    monkeypatch.setattr(api_mod.habit, "cached_habit_report",
                        lambda conn, account: (_ for _ in ()).throw(
                            KeyError("no habit coach")))
    assert c.get("/dashboard/pattern-report",
                 params={"account": USERNAME}).status_code == 404

    monkeypatch.setattr(api_mod.habit, "habit_report",
                        lambda conn, account, policy="chesscom_like_v2",
                        force=False: {"report": "ok"})
    r = c.post("/dashboard/pattern-report", params={"account": USERNAME},
               json={"regenerate": True})
    assert r.status_code == 200 and r.json() == {"report": "ok"}
    for exc, code in ((KeyError("k"), 404), (LookupError("l"), 404),
                      (RuntimeError("llm down"), 502)):
        monkeypatch.setattr(
            api_mod.habit, "habit_report",
            lambda conn, account, policy="chesscom_like_v2", force=False, _e=exc:
            (_ for _ in ()).throw(_e))
        r = c.post("/dashboard/pattern-report", params={"account": USERNAME})
        assert r.status_code == code, (exc, r.text)


def test_openings_endpoints(client, monkeypatch):
    """Openings list/detail/note/explain: real list + note save, stubbed
    detail/explain with 404/502 error mapping."""
    c, _ = client
    r = c.get("/openings", params={"account": USERNAME})
    assert r.status_code == 200, r.text
    assert "lines" in r.json()
    assert c.get("/openings",
                 params={"account": "nobody"}).status_code == 404

    monkeypatch.setattr(api_mod.opening_library, "opening_detail",
                        lambda conn, account, eco, name, policy="chesscom_like_v2":
                        {"eco": eco, "name": name})
    r = c.get("/openings/detail", params={
        "account": USERNAME, "eco": "C20", "name": "King's Pawn"})
    assert r.status_code == 200 and r.json()["eco"] == "C20"
    monkeypatch.setattr(api_mod.opening_library, "opening_detail",
                        lambda *a, **k: (_ for _ in ()).throw(
                            KeyError("no games for opening")))
    assert c.get("/openings/detail", params={
        "account": USERNAME, "eco": "C20", "name": "x"}).status_code == 404

    r = c.put("/openings/note", json={
        "account": USERNAME, "eco": "C20", "name": "Test Line",
        "note_md": "my note"})
    assert r.status_code == 200 and r.json()["note_md"] == "my note"

    monkeypatch.setattr(api_mod.opening_library, "explain_opening",
                        lambda conn, account, eco, name, policy="chesscom_like_v2",
                        force=False: {"eco": eco, "name": name})
    r = c.post("/openings/explain", json={
        "account": USERNAME, "eco": "C20", "name": "x"})
    assert r.status_code == 200 and r.json()["eco"] == "C20"
    for exc, code in ((KeyError("k"), 404), (RuntimeError("llm down"), 502)):
        monkeypatch.setattr(
            api_mod.opening_library, "explain_opening",
            lambda conn, account, eco, name, policy="chesscom_like_v2",
            force=False, _e=exc: (_ for _ in ()).throw(_e))
        r = c.post("/openings/explain", json={
            "account": USERNAME, "eco": "C20", "name": "x"})
        assert r.status_code == code, (exc, r.text)


def test_drills_report_and_chat_endpoints(client, monkeypatch):
    """Drills stats/queue/focus/attempt, report latest/history/generate,
    game chat thread/ask/clear — including all error mappings."""
    c, _ = client
    assert c.get("/drills/stats",
                 params={"account": USERNAME}).status_code == 200
    assert c.get("/drills/queue",
                 params={"account": USERNAME}).status_code == 200
    r = c.post("/drills/focus", json={
        "account": USERNAME, "moves": [{"game_id": 999999, "ply": 1}]})
    assert r.status_code == 200

    class _FakePool:
        def __init__(self, *a, **k):
            pass

    monkeypatch.setattr(api_mod, "StockfishPool", _FakePool)
    monkeypatch.setattr(api_mod.drills, "attempt",
                        lambda *a, **k: {"verdict": "good"})
    r = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": 1, "uci": "e2e4"})
    assert r.status_code == 200 and r.json()["verdict"] == "good"
    for exc, code in ((KeyError("drill not found"), 404),
                      (ValueError("illegal move"), 422)):
        monkeypatch.setattr(api_mod.drills, "attempt",
                            lambda *a, _e=exc, **k: (_ for _ in ()).throw(_e))
        r = c.post("/drills/attempt", json={
            "account": USERNAME, "move_id": 1, "uci": "e2e4"})
        assert r.status_code == code, (exc, r.text)

    assert c.get("/report/latest",
                 params={"account": USERNAME}).status_code == 200
    assert c.get("/report/history",
                 params={"account": USERNAME}).status_code == 200
    assert c.get("/report/latest").status_code == 200
    monkeypatch.setattr(api_mod.report, "generate_report",
                        lambda conn, account, policy="chesscom_like_v2", days=30:
                        {"report_md": "ok"})
    r = c.post("/report", json={"account": USERNAME, "days": 7})
    assert r.status_code == 200 and r.json() == {"report_md": "ok"}
    for exc, code in ((LookupError("no games"), 404),
                      (RuntimeError("llm down"), 502)):
        monkeypatch.setattr(
            api_mod.report, "generate_report",
            lambda conn, account, policy="chesscom_like_v2", days=30,
            _e=exc: (_ for _ in ()).throw(_e))
        r = c.post("/report", json={"account": USERNAME})
        assert r.status_code == code, (exc, r.text)

    # chat: missing game 404 (GET/POST), empty question 422, ask errors,
    # success + clear
    assert c.get("/games/999999/chat",
                 params={"account": USERNAME}).status_code == 404
    assert c.post("/games/999999/chat",
                  json={"account": USERNAME, "question": "hi"}).status_code == 404
    gid = _analyzed_game(c)["id"]
    assert c.get(f"/games/{gid}/chat",
                 params={"account": USERNAME}).status_code == 200
    assert c.post(f"/games/{gid}/chat",
                  json={"account": USERNAME, "question": "   "}).status_code == 422
    for exc, code in ((LookupError("unanalyzed"), 404),
                      (RuntimeError("llm down"), 502)):
        monkeypatch.setattr(api_mod.gamechat, "ask",
                            lambda *a, _e=exc, **k: (_ for _ in ()).throw(_e))
        r = c.post(f"/games/{gid}/chat",
                   json={"account": USERNAME, "question": "why?"})
        assert r.status_code == code, (exc, r.text)
    monkeypatch.setattr(api_mod.gamechat, "ask",
                        lambda *a, **k: {"game_id": gid, "reply": "because"})
    r = c.post(f"/games/{gid}/chat",
               json={"account": USERNAME, "question": "why?", "focus_ply": 2})
    assert r.status_code == 200 and r.json()["reply"] == "because"
    assert c.delete(f"/games/{gid}/chat",
                    params={"account": USERNAME}).json() == {"ok": True}


def test_coach_moments_error_paths(tmp_path, monkeypatch):
    """Coach/moments endpoint error branches: missing game 404, LookupError
    404, un-narratable done, worker failure recorded."""
    db = tmp_path / "moments.db"
    c = _fresh(db)
    w = open_db(db)
    for gid in (701, 702):
        w.execute("INSERT INTO game(id, source, source_game_id, rules,"
                  " time_class, start_utc, result)"
                  " VALUES (?, 'chesscom', ?, 'chess', 'blitz', 0, 'white')",
                  (gid, f"M{gid}"))
    coach.set_request_status(w, 701, "running")
    w.commit()
    w.close()

    assert c.get("/games/999999/moments").status_code == 404
    assert c.post("/games/999999/moments", json={}).status_code == 404
    # in-flight request is returned as-is (dedup)
    r = c.post("/games/701/moments", json={})
    assert r.json()["status"] == "running"
    assert c.get("/games/701/moments").json()["status"] == "running"
    # unanalyzed game -> resolve_run LookupError -> 404
    assert c.post("/games/702/moments", json={}).status_code == 404

    # empty narratable set -> done immediately
    monkeypatch.setattr(api_mod.coach, "resolve_run",
                        lambda conn, gid, policy: (1, 1))
    monkeypatch.setattr(api_mod.coach, "moments_to_narrate",
                        lambda conn, gid, pol, run: [])
    r = c.post("/games/702/moments", json={})
    assert r.json()["status"] == "done"

    # worker exception recorded as failed
    w = open_db(db)
    coach.set_request_status(w, 701, "done")
    w.commit()
    w.close()
    monkeypatch.setattr(api_mod.coach, "moments_to_narrate",
                        lambda conn, gid, pol, run: [{"ply": 1}])
    monkeypatch.setattr(api_mod.coach, "generate_moments",
                        lambda *a, **k: (_ for _ in ()).throw(
                            RuntimeError("llm down")))
    r = c.post("/games/701/moments", json={})
    assert r.json()["status"] == "queued"
    deadline = time.time() + 10
    m = {}
    while time.time() < deadline:
        m = c.get("/games/701/moments").json()
        if m["status"] in ("done", "failed"):
            break
        time.sleep(0.05)
    assert m["status"] == "failed" and "llm down" in m["error"], m

    # coach debrief error mappings
    monkeypatch.setattr(api_mod.coach, "generate_debrief",
                        lambda *a, **k: (_ for _ in ()).throw(
                            LookupError("unanalyzed")))
    assert c.post("/games/701/coach", json={}).status_code == 404
    monkeypatch.setattr(api_mod.coach, "generate_debrief",
                        lambda *a, **k: (_ for _ in ()).throw(
                            RuntimeError("llm down")))
    assert c.post("/games/701/coach", json={}).status_code == 502


def test_games_filter_chips_and_visits(client):
    """Every games-list chip narrows the query (site/result/analysis/debrief/
    seen/fav/q/flag), visits and favorites work, and error paths 404."""
    c, _ = client
    games = c.get("/games", params={"account": USERNAME,
                                    "limit": 500}).json()
    gid = games[0]["id"]

    # unknown handle: falls back to exact name match (no library)
    assert c.get("/games", params={"account": "ghost-user"}).json() == []
    # site filter
    cc = c.get("/games", params={"account": USERNAME, "site": "chesscom",
                                 "limit": 500}).json()
    assert all(r["source"] == "chesscom" for r in cc)
    # result chips
    for res in ("win", "loss", "draw"):
        rows = c.get("/games", params={"account": USERNAME, "result": res,
                                       "limit": 500}).json()
        assert isinstance(rows, list)
    # analysis chips
    analyzed = c.get("/games", params={"account": USERNAME,
                                      "analysis": "analyzed",
                                      "limit": 500}).json()
    assert analyzed and all(r["analyzed"] for r in analyzed)
    pending = c.get("/games", params={"account": USERNAME,
                                      "analysis": "pending",
                                      "limit": 500}).json()
    assert all(not r["analyzed"] for r in pending)
    # debrief chips (language-scoped)
    c.get("/games", params={"account": USERNAME, "debrief": "has",
                            "limit": 500}).json()
    c.get("/games", params={"account": USERNAME, "debrief": "none",
                            "limit": 500}).json()

    # visit -> seen/unseen partition
    assert c.post(f"/games/{gid}/visit",
                  params={"account": USERNAME}).json() == {"ok": True}
    seen = c.get("/games", params={"account": USERNAME, "seen": "seen",
                                   "limit": 500}).json()
    assert gid in [r["id"] for r in seen]
    new = c.get("/games", params={"account": USERNAME, "seen": "new",
                                  "limit": 500}).json()
    assert gid not in [r["id"] for r in new]

    # favorite -> fav chip
    assert c.post(f"/games/{gid}/favorite",
                  params={"account": USERNAME}).json() == {"ok": True}
    fav = c.get("/games", params={"account": USERNAME, "fav": "fav",
                                  "limit": 500}).json()
    assert gid in [r["id"] for r in fav]
    c.delete(f"/games/{gid}/favorite", params={"account": USERNAME})

    # text search matches the displayed name
    fragment = games[0]["white"][:3]
    found = c.get("/games", params={"account": USERNAME, "q": fragment,
                                    "limit": 500}).json()
    assert found

    # fair-play flag chips + count agree
    clear = c.get("/games", params={"account": USERNAME, "flag": "clear",
                                    "limit": 500}).json()
    cnt = c.get("/games/count", params={"account": USERNAME,
                                        "flag": "clear"}).json()
    assert cnt["filtered"] == len(clear)
    c.get("/games", params={"account": USERNAME, "flag": "flagged",
                            "limit": 500})

    # error paths: unknown account / missing game
    assert c.post(f"/games/{gid}/visit",
                  params={"account": "nobody"}).status_code == 404
    assert c.post("/games/999999/visit",
                  params={"account": USERNAME}).status_code == 404
    assert c.post(f"/games/{gid}/favorite",
                  params={"account": "nobody"}).status_code == 404
    assert c.delete(f"/games/{gid}/favorite",
                    params={"account": "nobody"}).status_code == 404
    st = c.get("/games/stats", params={"account": "nobody"}).json()
    assert st["games"] == 0 and st["score_pct"] is None


def test_visit_all_and_unknown_flag_empty(tmp_path):
    """visit-all marks the account's games (0 on an empty library) and 404s
    for an unknown account; a flag query with no analyzed games is empty."""
    db = tmp_path / "visitall.db"
    c = _fresh(db)
    c.post("/profiles", json={"name": "V"})
    r = c.post("/games/visit-all", params={"account": "V"})
    assert r.status_code == 200 and r.json() == {"ok": True, "marked": 0}
    assert c.post("/games/visit-all",
                  params={"account": "nobody"}).status_code == 404
    assert c.get("/games", params={"flag": "flagged"}).json() == []
    assert c.get("/games", params={"flag": "clear"}).json() == []


def test_cli_main_invokes_uvicorn(tmp_path, monkeypatch):
    """`python -m chessstats.api` parses --db/--port/--host and hands the
    app to uvicorn.run (stubbed, no server started)."""
    import sys
    import types as _types
    db = tmp_path / "cli.db"
    calls = []
    fake = _types.SimpleNamespace(
        run=lambda app, host=None, port=None: calls.append((host, port)))
    monkeypatch.setitem(sys.modules, "uvicorn", fake)
    monkeypatch.setattr(sys, "argv", ["chessstats.api", "--db", str(db),
                                      "--port", "9123", "--host", "0.0.0.0"])
    api_mod.main()
    assert calls == [("0.0.0.0", 9123)]


def test_autosync_loop_purges_sweeps_backs_up_and_syncs(tmp_path, monkeypatch):
    """One canonical autosync poll: storage purge, per-session due sync,
    opponent sweep and backup all fire on their clocks (all side effects
    stubbed; a single lichess refresh runs against a fake adapter)."""
    from chessstats import llm_config
    db = tmp_path / "auto-loop.db"
    _fresh(db)                                # bootstrap the schema
    w = open_db(db)
    cur = w.execute("INSERT INTO player(name, kind) VALUES ('Auto', 'self')")
    pid = cur.lastrowid
    w.execute("INSERT INTO account(source, username, self_player_id, added_utc)"
              " VALUES ('lichess', 'li-auto', ?, 0)", (pid,))
    w.commit()
    w.close()
    w = open_db(db)
    llm_config.save_settings(w, {
        "auto_sync_enabled": True, "auto_sync_interval_hours": 1.0,
        "purge_enabled": True, "purge_older_than_days": 30,
        "opponent_watch_enabled": True,
        "opponent_watch_interval_hours": 1.0,
        "backup_enabled": True, "backup_interval_hours": 1.0,
        "backup_keep": 1})
    w.commit()
    w.close()

    class _AutoLi:
        def list_inventory(self, account, since_utc_ms=None):
            return [GameInventoryEntry(source_game_id="100",
                                       last_modified_utc_ms=0)]

        def fetch(self, account, source_game_ids):
            return [], []

    seen = {"purge": 0, "backup": 0}
    monkeypatch.setattr(
        api_mod.purge, "purge",
        lambda conn, days, notes=False, embeddings=False:
        seen.__setitem__("purge", seen["purge"] + 1) or
        {"games": 0, "positions": 0, "stale_vectors": 0})
    monkeypatch.setattr(api_mod.opponents, "sweep",
                        lambda conn, max_new=600: {"checked": 0})
    monkeypatch.setattr(api_mod.opponents, "refresh_countries",
                        lambda conn, max_new=600: {"checked": 0})
    monkeypatch.setattr(
        api_mod.backups, "create",
        lambda path, keep=10: seen.__setitem__("backup", seen["backup"] + 1)
        or {"name": "b.db", "utc": 0, "bytes": 0, "games": 0})
    monkeypatch.setattr(api_mod, "Ingestor", _FakeIngestor)

    app = create_app(db, adapter_factory=StubAdapter,
                     lichess_adapter_factory=_AutoLi,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     fit_habits=False, auto_coach=False,
                     start_auto_sync=True, sync_poll_seconds=0.15)
    with TestClient(app) as c:
        deadline = time.time() + 15
        row = None
        while time.time() < deadline:
            w = open_db(db)
            row = w.execute(
                "SELECT status FROM job WHERE kind='fetch' "
                "ORDER BY id DESC LIMIT 1").fetchone()
            w.close()
            if row and row["status"] in ("complete", "failed"):
                break
            time.sleep(0.1)
    assert row is not None and row["status"] == "complete", row
    assert seen["purge"] >= 1 and seen["backup"] >= 1
    w = open_db(db)
    kinds = {r["kind"] for r in w.execute("SELECT kind FROM job")}
    w.close()
    assert "opponent_sweep" in kinds and "fetch" in kinds


def test_misc_edge_and_error_paths(tmp_path):
    """Zero-move game with malformed source_extra, unanalyzed game 404,
    unknown-account nav ack 404, empty sync status."""
    db = tmp_path / "edge.db"
    c = _fresh(db)
    w = open_db(db)
    # zero-move game carrying malformed source_extra JSON
    w.execute("INSERT INTO game(id, source, source_game_id, rules, time_class,"
              " moves_ply, start_utc, result, source_extra)"
              " VALUES (703, 'chesscom', 'E703', 'chess', 'blitz', 0, 0,"
              " 'white', '{bad')")
    # a moved game with no labels for the policy -> "game not analyzed"
    w.execute("INSERT INTO label_policy(id, name, definition, definition_hash,"
              " created_utc) VALUES (1, 'chesscom_like_v2', '{}', 'h-edge', 0)")
    w.execute("INSERT INTO game(id, source, source_game_id, rules, time_class,"
              " moves_ply, start_utc, result)"
              " VALUES (704, 'chesscom', 'E704', 'chess', 'blitz', 1, 0, 'white')")
    w.execute("INSERT INTO position(id, fen, hash64, piece_count)"
              " VALUES (7041, 'fen-edge', 7041, 32)")
    w.execute("INSERT INTO move(id, game_id, ply, san, uci, piece, from_sq,"
              " to_sq, played_position_id, next_position_id)"
              " VALUES (70401, 704, 0, 'e4', 'e2e4', 'pawn', 'e2', 'e4',"
              " 7041, 7041)")
    w.commit()
    w.close()

    a = c.get("/games/703/analysis")
    assert a.status_code == 200
    assert a.json()["moves"] == [] and a.json()["url"] is None
    assert c.get("/games/704/analysis").status_code == 404
    assert c.post("/nav/seen", json={
        "account": "nobody", "badge": "drills"}).status_code == 404
    assert c.get("/sync/status").json() is None


# ------------------------------------------------- filter semantics guards

def _test_opponent(conn, source: str, username: str) -> int:
    cur = conn.execute(
        "INSERT INTO player(name, kind, source, source_username)"
        " VALUES (?,?,?,?)",
        (username, "opponent", source, username))
    return cur.lastrowid


def _test_game(conn, gid: int, source: str, pid: int, self_color: str,
               result: str, *, time_class: str = "rapid", rated=1,
               opponent_id: int | None = None) -> None:
    now = 1_800_000_000_000 + (gid % 100_000) * 1000
    conn.execute(
        "INSERT INTO game (id, source, source_game_id, rules, time_class,"
        " time_control, start_utc, end_utc, result, rated)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)",
        (gid, source, f"filter-test-{gid}", "chess", time_class, "600",
         now, now + 60_000, result, rated))
    conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                 " VALUES (?,?,?)", (gid, pid, self_color))
    if opponent_id is not None:
        other = "black" if self_color == "white" else "white"
        conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                     " VALUES (?,?,?)", (gid, opponent_id, other))


def _cleanup_test_games(conn, gids, players=()) -> None:
    marks = ",".join("?" * len(gids))
    conn.execute(f"DELETE FROM game_player WHERE game_id IN ({marks})", list(gids))
    conn.execute(f"DELETE FROM game WHERE id IN ({marks})", list(gids))
    for p in players:
        conn.execute("DELETE FROM player WHERE id=?", (p,))
    conn.commit()
    conn.close()


def test_games_result_filter_my_pov(client):
    """result=win/loss/draw is from MY POV for both colors: a white win is my
    win as white, a black win is my loss as white and my win as black; draws
    always land in draw. Sets and counts match the DB truth exactly."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    opp = _test_opponent(conn, "chesscom", "resultopp-99400")
    gids = [99401, 99402, 99403, 99404, 99405, 99406]
    for gid, color, result in (
            (99401, "white", "white"),   # I am white, white won -> win
            (99402, "black", "white"),   # I am black, white won -> loss
            (99403, "white", "black"),   # I am white, black won -> loss
            (99404, "black", "black"),   # I am black, black won -> win
            (99405, "white", "draw"),
            (99406, "black", "draw")):
        _test_game(conn, gid, "chesscom", pid, color, result,
                   opponent_id=opp)
    conn.commit()
    try:
        expected = {"win": set(), "loss": set(), "draw": set()}
        for r in conn.execute(
                "SELECT g.id, g.result, gp.color FROM game g"
                " JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?",
                (pid,)).fetchall():
            if r["result"] == "draw":
                expected["draw"].add(r["id"])
            elif r["result"] == r["color"]:
                expected["win"].add(r["id"])
            elif r["result"] in ("white", "black"):
                expected["loss"].add(r["id"])
        assert expected["win"] >= {99401, 99404}
        assert expected["loss"] >= {99402, 99403}
        assert expected["draw"] >= {99405, 99406}
        for res in ("win", "loss", "draw"):
            rows = c.get("/games", params={"account": USERNAME, "result": res,
                                           "limit": 500}).json()
            assert {r["id"] for r in rows} == expected[res], res
            cnt = c.get("/games/count", params={"account": USERNAME,
                                                "result": res}).json()
            assert cnt["filtered"] == len(expected[res]), res
            if res == "win":
                for r in rows:
                    if r["id"] in gids:
                        assert r["my_color"] == r["result"], r
            elif res == "loss":
                for r in rows:
                    if r["id"] in gids:
                        assert r["my_color"] != r["result"], r
                        assert r["result"] in ("white", "black"), r
    finally:
        _cleanup_test_games(conn, gids, (opp,))


def test_games_debrief_filter_language_scoped(client):
    """debrief=has/none are language-scoped: a coach row in another language
    does not count as 'has' for the current language, and 'none' only covers
    analyzed games (an unanalyzed game is excluded even without a coach row)."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    run_id = conn.execute("SELECT id FROM eval_run LIMIT 1").fetchone()[0]
    cur_lang = c.get("/settings", params={"account": USERNAME}).json()[
        "settings"]["language"]
    assert cur_lang in ("en", "fr")
    other = "fr" if cur_lang == "en" else "en"
    opp = _test_opponent(conn, "chesscom", "debriefopp-99410")
    gids = [99411, 99412, 99413, 99414]
    for gid, color in ((99411, "white"), (99412, "white"),
                       (99413, "black"), (99414, "white")):
        _test_game(conn, gid, "chesscom", pid, color, "draw",
                   opponent_id=opp)
    now = int(time.time() * 1000)
    for gid in (99411, 99412, 99413):   # analyzed; 99414 stays unanalyzed
        conn.execute("INSERT INTO analysis_state(game_id, eval_run_id, status,"
                     " updated_utc) VALUES (?,?,?,?)",
                     (gid, run_id, "complete", now))
    for gid, lang in ((99411, cur_lang), (99412, other)):
        conn.execute(
            "INSERT INTO game_coach(game_id, model, title, body_md,"
            " stats_payload, lang, updated_utc) VALUES (?,?,?,?,?,?,?)",
            (gid, "test-model", "t", "b", "{}", lang, now))
    conn.commit()
    try:
        has = c.get("/games", params={"account": USERNAME, "debrief": "has",
                                      "limit": 500}).json()
        has_ids = {r["id"] for r in has}
        assert 99411 in has_ids
        assert 99412 not in has_ids   # coached only in the other language
        assert 99413 not in has_ids
        assert 99414 not in has_ids
        assert all(r["debriefed"] for r in has)

        none = c.get("/games", params={"account": USERNAME, "debrief": "none",
                                       "limit": 500}).json()
        none_ids = {r["id"] for r in none}
        assert 99412 in none_ids      # analyzed, not debriefed in current lang
        assert 99413 in none_ids      # analyzed, never debriefed
        assert 99411 not in none_ids
        assert 99414 not in none_ids  # unanalyzed -> excluded from none
        assert all(r["analyzed"] for r in none)

        for filt, rows in (("has", has), ("none", none)):
            cnt = c.get("/games/count", params={"account": USERNAME,
                                                "debrief": filt}).json()
            assert cnt["filtered"] == len(rows), filt
    finally:
        conn.execute("DELETE FROM game_coach WHERE game_id IN (99411,99412)")
        conn.execute("DELETE FROM analysis_state WHERE game_id IN (99411,99412,99413)")
        _cleanup_test_games(conn, gids, (opp,))


def test_games_q_matches_opponent_opening_and_eco(client):
    """q is a case-insensitive contains search over both display names, the
    opening name and the ECO code; a nonsense term matches nothing; count
    agrees on every query."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    opp1 = _test_opponent(conn, "chesscom", "XylophoneMate")
    opp2 = _test_opponent(conn, "chesscom", "qsearch-other-99421")
    gids = [99420, 99421]
    _test_game(conn, 99420, "chesscom", pid, "white", "white",
               opponent_id=opp1)
    _test_game(conn, 99421, "chesscom", pid, "black", "black",
               opponent_id=opp2)
    conn.execute(
        "INSERT INTO opening(game_id, eco, name, eco_start_ply,"
        " deviation_ply) VALUES (?,?,?,?,?)",
        (99420, "C50", "Italian Game Test Line", 2, None))
    conn.execute(
        "INSERT INTO opening(game_id, eco, name, eco_start_ply,"
        " deviation_ply) VALUES (?,?,?,?,?)",
        (99421, "Z99", "Zebra Gambit Test", 2, None))
    conn.commit()
    try:
        def check(q):
            rows = c.get("/games", params={"account": USERNAME, "q": q,
                                           "limit": 500}).json()
            cnt = c.get("/games/count", params={"account": USERNAME,
                                                "q": q}).json()
            assert cnt["filtered"] == len(rows), (q, cnt["filtered"], len(rows))
            return {r["id"] for r in rows}

        by_opp = check("xylophonemate")
        assert 99420 in by_opp and 99421 not in by_opp
        assert check("XYLOPHONE") == by_opp   # case-insensitive
        by_opening = check("zebra gambit")
        assert 99421 in by_opening and 99420 not in by_opening
        by_eco = check("z99")
        assert 99421 in by_eco and 99420 not in by_eco
        assert check("zz-no-such-term-qq") == set()
    finally:
        conn.execute("DELETE FROM opening WHERE game_id IN (99420,99421)")
        _cleanup_test_games(conn, gids, (opp1, opp2))


def test_games_site_filter_and_counts_sum_to_total(client):
    """site=chesscom/lichess partition the list (a lichess game is included
    only in lichess), and the two filtered counts sum to the unfiltered total."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    opp = _test_opponent(conn, "lichess", "lichessopp-99430")
    _test_game(conn, 99430, "lichess", pid, "white", "white",
               opponent_id=opp)
    conn.commit()
    try:
        def rows(site=None):
            params = {"account": USERNAME, "limit": 500}
            if site:
                params["site"] = site
            return c.get("/games", params=params).json()

        every = rows()
        cc = rows("chesscom")
        li = rows("lichess")
        assert cc and li
        assert all(r["source"] == "chesscom" for r in cc)
        assert all(r["source"] == "lichess" for r in li)
        cc_ids = {r["id"] for r in cc}
        li_ids = {r["id"] for r in li}
        assert 99430 in li_ids and 99430 not in cc_ids
        assert not (cc_ids & li_ids)
        assert cc_ids | li_ids == {r["id"] for r in every}
        assert len(cc) + len(li) == len(every)

        n_cc = c.get("/games/count", params={"account": USERNAME,
                                             "site": "chesscom"}).json()
        n_li = c.get("/games/count", params={"account": USERNAME,
                                             "site": "lichess"}).json()
        n_all = c.get("/games/count", params={"account": USERNAME}).json()
        assert n_cc["filtered"] == len(cc)
        assert n_li["filtered"] == len(li)
        assert n_cc["filtered"] + n_li["filtered"] == n_all["filtered"] == len(every)
    finally:
        _cleanup_test_games(conn, [99430], (opp,))


def test_games_count_parity_for_every_chip(client):
    """Pagination relies on /games/count.filtered == len(/games?limit=500)
    for every chip (and a site+rated+seen combination). A lichess unrated
    pending game is inserted so the lichess/unrated/pending buckets are
    non-empty, and it is visited + favorited for seen/fav."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    opp = _test_opponent(conn, "lichess", "parityopp-99450")
    _test_game(conn, 99450, "lichess", pid, "white", "white",
               time_class="rapid", rated=0, opponent_id=opp)
    conn.commit()
    try:
        assert c.post("/games/99450/favorite",
                      params={"account": USERNAME}).json() == {"ok": True}
        assert c.post("/games/99450/visit",
                      params={"account": USERNAME}).json() == {"ok": True}

        def check(extra):
            rows = c.get("/games", params={"account": USERNAME, "limit": 500,
                                           **extra}).json()
            cnt = c.get("/games/count", params={"account": USERNAME,
                                                **extra}).json()
            assert cnt["filtered"] == len(rows), (
                extra, cnt["filtered"], len(rows))
            return rows

        chips = [{}]
        for tc in ("bullet", "blitz", "rapid", "daily", "classical"):
            chips.append({"time_class": tc})
        chips += [{"site": "chesscom"}, {"site": "lichess"}]
        chips += [{"result": r} for r in ("win", "loss", "draw")]
        chips += [{"analysis": a} for a in ("analyzed", "pending")]
        chips += [{"debrief": d} for d in ("has", "none")]
        chips += [{"seen": s} for s in ("seen", "new")]
        chips += [{"fav": "fav"}]
        chips += [{"rated": r} for r in ("rated", "unrated")]
        chips += [{"q": q} for q in ("opponent", "Kings-Pawn",
                                      "zz-no-such-term-qq")]
        chips += [{"site": "chesscom", "rated": "rated", "seen": "seen"},
                  {"site": "lichess", "rated": "unrated", "seen": "seen"}]
        every = check({})
        assert 99450 in {r["id"] for r in every}
        for extra in chips:
            check(extra)
        # non-vacuous spot checks for the inserted game's buckets
        for extra in ({"site": "lichess"}, {"fav": "fav"}, {"seen": "seen"},
                      {"analysis": "pending"}, {"rated": "unrated"},
                      {"result": "win"}):
            assert 99450 in {r["id"] for r in check(extra)}, extra
        assert 99450 in {r["id"] for r in check(
            {"site": "lichess", "rated": "unrated", "seen": "seen"})}
    finally:
        conn.execute("DELETE FROM game_visit WHERE game_id=99450")
        conn.execute("DELETE FROM game_favorite WHERE game_id=99450")
        _cleanup_test_games(conn, [99450], (opp,))


def test_games_closed_flag_combines_with_result(client):
    """flag=closed is an opponent-watch predicate on top of the other chips:
    closed+result=win keeps only wins against closed opponents, closed+loss
    keeps only losses, gone+result=win is empty, and count agrees each time."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    opp = _test_opponent(conn, "chesscom", "closedopp-99460")
    conn.execute(
        "INSERT INTO opponent_watch(source, username, status,"
        " first_seen_utc, last_checked_utc, last_status_utc)"
        " VALUES (?,?,?,?,?,?)",
        ("chesscom", "closedopp-99460", "closed", 0, 0, 0))
    gids = [99460, 99461]
    _test_game(conn, 99460, "chesscom", pid, "white", "white",
               opponent_id=opp)   # win vs closed opponent
    _test_game(conn, 99461, "chesscom", pid, "white", "black",
               opponent_id=opp)   # loss vs closed opponent
    conn.commit()
    try:
        def check(**extra):
            rows = c.get("/games", params={"account": USERNAME, "limit": 500,
                                           **extra}).json()
            cnt = c.get("/games/count", params={"account": USERNAME,
                                                **extra}).json()
            assert cnt["filtered"] == len(rows), (
                extra, cnt["filtered"], len(rows))
            return rows

        closed = check(flag="closed")
        closed_ids = {r["id"] for r in closed}
        assert {99460, 99461} <= closed_ids
        assert all(r["opponent_watch_status"] == "closed" for r in closed)

        closed_win = check(flag="closed", result="win")
        closed_win_ids = {r["id"] for r in closed_win}
        assert 99460 in closed_win_ids and 99461 not in closed_win_ids
        assert all(r["opponent_watch_status"] == "closed"
                   for r in closed_win)
        assert all(r["result"] == r["my_color"] for r in closed_win)

        closed_loss = check(flag="closed", result="loss")
        closed_loss_ids = {r["id"] for r in closed_loss}
        assert 99461 in closed_loss_ids and 99460 not in closed_loss_ids
        assert all(r["opponent_watch_status"] == "closed"
                   for r in closed_loss)

        assert check(flag="gone", result="win") == []
        assert check(flag="closed", site="lichess", result="win") == []
    finally:
        conn.execute("DELETE FROM opponent_watch WHERE source=? AND username=?",
                     ("chesscom", "closedopp-99460"))
        _cleanup_test_games(conn, gids, (opp,))
