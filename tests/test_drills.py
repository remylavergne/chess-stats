"""Drill mode tests: queue composition from the fixture games' labels,
engine-graded attempts, SRS state transitions. Reuses the stub-adapter
fixture DB from test_api (fast depths, offline)."""
import datetime
import time

import pytest
from fastapi.testclient import TestClient

from chessstats.db import open_db

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT, _wait_job


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    from chessstats.api import create_app
    db = tmp_path_factory.mktemp("drills") / "drills.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     auto_coach=False)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


def test_queue_only_own_labeled_errors(client):
    c, db = client
    q = c.get(f"/drills/queue?account={USERNAME}&limit=50").json()
    assert len(q["items"]) > 0
    with open_db(db) as conn:
        for it in q["items"]:
            row = conn.execute(
                """SELECT ml.label, m.ply, gp.color, g.end_utc
                   FROM move m JOIN move_label ml ON ml.move_id=m.id
                        AND ml.policy_id=(SELECT id FROM label_policy WHERE name='chesscom_like_v2')
                   JOIN game g ON g.id=m.game_id
                   JOIN game_player gp ON gp.game_id=g.id
                        AND (m.ply % 2 = 0) = (gp.color='white')
                   JOIN player p ON p.id=gp.player_id JOIN account a ON a.id=p.account_id
                   WHERE m.id=? AND a.username=? AND p.kind='self'""",
                (it["move_id"], USERNAME)).fetchone()
            assert row and row["label"] == it["label"] in ("blunder", "mistake")
    # deck order: worst first, except for the same-game spread (a game's
    # surplus reps wait behind another game's card — never adjacent)
    losses = [it["wc_loss"] for it in q["items"]]
    assert losses[0] == max(losses)
    games = [it["game_id"] for it in q["items"]]
    assert all(games[i] != games[i + 1] for i in range(len(games) - 1))
    for it in q["items"]:
        assert it["best_uci"] and it["before_fen"] and not it["scheduled"]
        # the opponent's move that produced the position travels with the
        # item so the drill board can tint its from/to squares
        assert it["prev_uci"] and len(it["prev_uci"]) in (4, 5)


def test_attempt_best_move_scores_hit_and_schedules(client):
    c, db = client
    item = c.get(f"/drills/queue?account={USERNAME}&limit=1").json()["items"][0]
    r = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"],
        "uci": item["best_uci"], "solve_ms": 12000}).json()
    assert r["verdict"] == "best" and r["hit"]
    assert r["solve_ms"] == 12000
    assert r["after_fen"].split(" ")[1] != item["before_fen"].split(" ")[1]
    with open_db(db) as conn:
        row = conn.execute("SELECT * FROM drill_state WHERE move_id=?",
                           (item["move_id"],)).fetchone()
        day = conn.execute("SELECT solve_ms, solve_n FROM drill_day WHERE day=?",
                           (datetime.date.today().isoformat(),)).fetchone()
    assert row["successes"] == 1 and row["interval_min"] == 10
    assert row["due_utc"] > int(time.time() * 1000)
    # the graded solve time lands on the position and the daily sums
    assert row["last_solve_ms"] == 12000
    assert day["solve_ms"] == 12000 and day["solve_n"] == 1


def test_attempt_wrong_move_verdict_and_ladder(client):
    c, db = client
    item = c.get(f"/drills/queue?account={USERNAME}&limit=1").json()["items"][0]
    # pick a legal non-best move locally against the drill fen
    import chess
    b = chess.Board(item["before_fen"])
    alt = next(m for m in b.legal_moves if m.uci() != item["best_uci"])
    r = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"],
        "uci": alt.uci()}).json()
    assert not r["hit"]
    assert r["verdict"] in ("excellent", "good", "inaccuracy", "mistake", "blunder")
    with open_db(db) as conn:
        row = conn.execute("SELECT * FROM drill_state WHERE move_id=?",
                           (item["move_id"],)).fetchone()
    assert row["lapses"] >= 1 and row["interval_min"] == 10


def test_attempt_rejects_illegal_and_foreign(client):
    c, db = client
    item = c.get(f"/drills/queue?account={USERNAME}&limit=1").json()["items"][0]
    bad = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"], "uci": "e2e4" * 3})
    assert bad.status_code == 422
    missing = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": 99999999, "uci": "e2e4"})
    assert missing.status_code == 404
    other = c.post("/drills/attempt", json={
        "account": "nobody", "move_id": item["move_id"], "uci": item["best_uci"]})
    assert other.status_code == 404


def test_practice_replay_grades_without_touching_srs(client):
    c, db = client
    item = c.get(f"/drills/queue?account={USERNAME}&limit=1").json()["items"][0]
    # graded attempt: miss -> due in 10 min
    import chess
    b = chess.Board(item["before_fen"])
    alt = next(m for m in b.legal_moves if m.uci() != item["best_uci"])
    r1 = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"],
        "uci": alt.uci()}).json()
    assert not r1["hit"] and r1["interval_min"] == 10
    with open_db(db) as conn:
        before = conn.execute("SELECT * FROM drill_state WHERE move_id=?",
                              (item["move_id"],)).fetchone()
        tally = conn.execute("SELECT SUM(drills) FROM drill_day").fetchone()[0]
    # practice replay of the BEST move: verdict grades, schedule frozen
    r2 = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"],
        "uci": item["best_uci"], "practice": True}).json()
    assert r2["verdict"] == "best" and r2["hit"]
    assert r2["interval_min"] == 10  # NOT promoted to 1440
    with open_db(db) as conn:
        after = conn.execute("SELECT * FROM drill_state WHERE move_id=?",
                             (item["move_id"],)).fetchone()
    assert dict(after) == dict(before)  # zero writes
    # practice attempt on a never-drilled move creates no row
    item2 = next(it for it in c.get(f"/drills/queue?account={USERNAME}&limit=5").json()["items"]
                 if it["move_id"] != item["move_id"])
    c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item2["move_id"],
        "uci": item2["best_uci"], "practice": True})
    with open_db(db) as conn:
        assert conn.execute("SELECT 1 FROM drill_state WHERE move_id=?",
                            (item2["move_id"],)).fetchone() is None
        # practice also leaves the daily tally untouched
        assert conn.execute("SELECT SUM(drills) FROM drill_day").fetchone()[0] == tally


def test_streak_counts_graded_days_with_todays_grace(client):
    c, db = client
    with open_db(db) as conn:
        graded = conn.execute("SELECT COUNT(*) FROM drill_state").fetchone()[0]
        t = conn.execute("SELECT drills, hits FROM drill_day").fetchall()
        assert len(t) == 1  # one local day so far
        assert t[0]["drills"] == graded
        # synthetic history: today +1 back, gap, then a 3-day run —
        # local ISO days (streak() buckets local, sqlite date('now') is UTC)
        today = datetime.date.today()
        for off, n in ((1, 2), (2, 4), (4, 1), (5, 3), (6, 1)):
            conn.execute(
                "INSERT INTO drill_day(day, drills, hits) VALUES(?,?,1)",
                ((today - datetime.timedelta(off)).isoformat(), n))
        conn.commit()
    s = c.get(f"/drills/stats?account={USERNAME}").json()
    assert s["streak"] == 3          # today(1) + yesterday(2) + 2d ago(4)
    assert s["longest_streak"] == 3  # the synthetic 4,5,6 run is also 3
    assert s["today_drills"] == graded
    hist = s["history"]
    assert len(hist) == 14 and hist[-1]["drills"] == graded and hist[-2]["drills"] == 2
    assert hist[-3]["drills"] == 4        # two days back, run continues
    assert hist[-4]["drills"] == 0        # the gap shows as an empty bar


def test_stats_track_deck_and_due(client):
    c, db = client
    s = c.get(f"/drills/stats?account={USERNAME}").json()
    assert s["candidates"] > 0
    assert 0 <= s["depth1"] <= s["candidates"]
    assert s["mastered"] == 0
    assert s["hits"] + s["misses"] >= 2  # the two attempts above
    with open_db(db) as conn:
        rows = conn.execute("SELECT due_utc FROM drill_state").fetchall()
        drilled = len(rows)
        tot = conn.execute(
            "SELECT COALESCE(SUM(drills),0) AS a, COALESCE(SUM(hits),0) AS h"
            " FROM drill_day").fetchone()
    # all-time hits/misses are the drill_day totals, not the last result of
    # each card (drill_state only keeps the cards, not every attempt)
    assert s["hits"] == tot["h"]
    assert s["hits"] + s["misses"] == tot["a"]
    # each test pulled a fresh item: the first gets scheduled out of the
    # fresh tier, so the next queue head is a different move
    # (practice attempts grade but create no drill_state rows)
    assert drilled == 3
    assert all(r["due_utc"] > int(time.time() * 1000) for r in rows)
    assert s["due"] == 0 and s["fresh"] == s["candidates"] - drilled


def test_spread_same_game_breaks_streaks_and_caps():
    """Adjacent blunders of one game look like the same repeated drill:
    the deck must never stack them back-to-back and caps one game's reps."""
    from chessstats.drills import _spread_same_game
    rows = [{"game_id": g} for g in ["a", "a", "a", "a", "a", "b", "c"]]
    games = [r["game_id"] for r in _spread_same_game(rows)]
    assert games == ["a", "b", "a", "c", "a"]      # priority order kept
    assert all(games[i] != games[i + 1] for i in range(len(games) - 1))
    assert games.count("a") == 3                    # cap_per_game=3
    # one-game deck: only the cap applies (nothing to interleave with)
    solo = [{"game_id": "x"} for _ in range(6)]
    assert [r["game_id"] for r in _spread_same_game(solo)] == ["x"] * 3


def test_adaptive_climb_by_solve_speed(client):
    c, db = client
    # instant solve on a fresh card skips a rung: 0 -> 1440 (1d)
    item = c.get(f"/drills/queue?account={USERNAME}&limit=5").json()["items"][0]
    r = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item["move_id"],
        "uci": item["best_uci"], "solve_ms": 3000}).json()
    assert r["hit"] and r["climb"] == 2 and r["interval_min"] == 1440
    # slow solve on a fresh card: rung held at the 10min floor
    item2 = next(it for it in c.get(f"/drills/queue?account={USERNAME}&limit=10").json()["items"]
                 if it["move_id"] != item["move_id"])
    r2 = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item2["move_id"],
        "uci": item2["best_uci"], "solve_ms": 45000}).json()
    assert r2["hit"] and r2["climb"] == 0 and r2["interval_min"] == 10
    # slow solve from a higher rung holds it: 1440 stays 1440
    item3 = next(it for it in c.get(f"/drills/queue?account={USERNAME}&limit=10").json()["items"]
                 if it["move_id"] not in (item["move_id"], item2["move_id"]))
    with open_db(db) as conn:
        conn.execute("INSERT OR IGNORE INTO drill_state(move_id,due_utc,lapses,"
                     "successes,interval_min) VALUES (?,0,0,0,1440)",
                     (item3["move_id"],))
        conn.execute("UPDATE drill_state SET interval_min=1440, due_utc=0 "
                     "WHERE move_id=?", (item3["move_id"],))
        conn.commit()
    r3 = c.post("/drills/attempt", json={
        "account": USERNAME, "move_id": item3["move_id"],
        "uci": item3["best_uci"], "solve_ms": 45000}).json()
    assert r3["hit"] and r3["climb"] == 0 and r3["interval_min"] == 1440


def test_focus_boosts_pattern_moves_to_front(client):
    c, db = client
    q = c.get(f"/drills/queue?account={USERNAME}&limit=50").json()["items"]
    target = q[0]
    r = c.post("/drills/focus", json={"account": USERNAME, "moves": [
        {"game_id": target["game_id"], "ply": target["ply"]},
        {"game_id": target["game_id"], "ply": 99999}]}).json()
    assert r == {"boosted": 1, "skipped": 1}
    q2 = c.get(f"/drills/queue?account={USERNAME}&limit=50").json()["items"]
    assert q2[0]["move_id"] == target["move_id"]
    assert q2[0]["priority"] is True
    # the graded attempt consumes the boost
    c.post("/drills/attempt", json={"account": USERNAME,
                                    "move_id": target["move_id"],
                                    "uci": target["best_uci"]})
    with open_db(db) as conn:
        row = conn.execute("SELECT priority FROM drill_state WHERE move_id=?",
                           (target["move_id"],)).fetchone()
    assert row["priority"] == 0
