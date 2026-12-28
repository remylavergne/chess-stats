"""SQL query budgets: guard against N+1 regressions on the hot read endpoints.

Every GET counts the statements executed on API-opened SQLite connections
(trace callback). The budgets below are ceilings measured on the fixture DB
plus a small margin; a per-row query (the f006bd6 habits N+1 class) busts
them. The list endpoints are additionally checked to stay flat when the row
count or the page size grows.
"""
import pytest
from fastapi.testclient import TestClient

from chessstats.api import create_app
from chessstats.db import open_db

from test_api import FAST_BRILLIANT, FAST_STANDARD, USERNAME, StubAdapter, _wait_job

# connection bootstrap noise, not endpoint work
_NOISE = ("PRAGMA BUSY_TIMEOUT", "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT",
          "RELEASE")


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    db = tmp_path_factory.mktemp("budget") / "budget.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT, auto_coach=False)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


@pytest.fixture
def sql_log(monkeypatch):
    """Record every statement run on connections opened through the API."""
    import chessstats.api as api_mod

    log: list[str] = []
    real_open = api_mod.open_db

    def wrapped(*args, **kwargs):
        conn = real_open(*args, **kwargs)
        conn.set_trace_callback(log.append)
        return conn

    monkeypatch.setattr(api_mod, "open_db", wrapped)
    return log


def _statements(log: list[str]) -> list[str]:
    clean = [" ".join(s.split()) for s in log]
    return [s for s in clean if not s.upper().startswith(_NOISE)]


def _get(c: TestClient, log: list[str], path: str, params: dict | None = None):
    log.clear()
    r = c.get(path, params=params or {})
    return r, _statements(log)


def test_query_budgets(client, sql_log):
    c, _ = client
    account = {"account": USERNAME}
    games = c.get("/games", params={**account, "limit": 50}).json()
    analyzed = next(g["id"] for g in games if g["analyzed"])

    # (path, params, max statements) — measured on the fixture DB, tight
    # enough that a per-row query (games rows, label counts, opening slots…)
    # fails.
    cases = [
        ("/games", {**account, "limit": 100}, 20),          # measured 18
        ("/games/count", account, 10),                       # 8
        ("/games/stats", account, 8),                        # 6
        ("/games/stats", {**account, "time_class": "rapid"}, 8),
        (f"/games/{analyzed}/analysis", account, 42),        # 40 (both evidence sides)
        (f"/games/{analyzed}/moments", account, 8),          # 6
        ("/nav/badges", account, 12),                        # 10
        ("/fairplay/repeat-offenders", account, 5),          # 3
        ("/fairplay/flagged", account, 8),                   # 6
        ("/fairplay/flagged", {**account, "summary": "1"}, 8),
        ("/fairplay/reference", None, 4),                    # 2
        ("/dashboard/overview", account, 10),                # 8
        ("/dashboard/accuracy", account, 6),                 # 4
        ("/dashboard/openings", {**account, "limit": 30}, 6),  # 4
        ("/dashboard/rating", account, 9),                   # 7
        ("/dashboard/errors", account, 9),                   # 7
        ("/dashboard/turning-points", account, 6),           # 4
        ("/dashboard/skill-axes", account, 8),               # 6
        ("/dashboard/habits", account, 7),                   # 5
        ("/dashboard/patterns", account, 20),                # 17
        ("/dashboard/progress", account, 10),                # 8
        ("/dashboard/opening-coach", account, 6),            # 4
        ("/dashboard/cascades", account, 6),                 # 4
        ("/dashboard/rating-leakage", account, 5),           # 3
        ("/dashboard/book", account, 7),                     # 5
        ("/dashboard/deep-analysis", account, 48),           # 44
        ("/openings", account, 58),                          # 52
        ("/journey", account, 8),                            # 6
        ("/countries", account, 5),                          # 3
        ("/drills/stats", account, 9),                       # 7
        ("/drills/queue", {**account, "limit": 20}, 7),      # 5
        ("/report/latest", account, 7),                      # 5
        ("/report/history", account, 7),                     # 5
        ("/activity/active", None, 6),                       # 4
    ]
    failures = []
    for path, params, budget in cases:
        r, stmts = _get(c, sql_log, path, params)
        if r.status_code != 200:
            failures.append(f"{path} -> {r.status_code}: {r.text[:200]}")
        elif len(stmts) > budget:
            failures.append(
                f"{path} {params or ''}: {len(stmts)} queries > {budget}\n  "
                + "\n  ".join(stmts[:40]))
    if failures:
        pytest.fail("query budgets exceeded:\n" + "\n".join(failures))


def test_analysis_label_queries_drive_from_move(client, sql_log):
    """Every per-game move_label query must seek `move` by game_id first.
    Driving from move_label_lookup (eval_run_id, policy_id, label) matches the
    whole eval run (~700k rows on a real DB) and probes move by rowid — ~0.23s
    per query on the game-analysis endpoint."""
    c, db = client
    games = c.get("/games", params={"account": USERNAME, "limit": 50}).json()
    analyzed = next(g["id"] for g in games if g["analyzed"])
    r, stmts = _get(c, sql_log, f"/games/{analyzed}/analysis",
                    {"account": USERNAME})
    assert r.status_code == 200
    queries = [s for s in stmts
               if "move_label" in s and "FROM move m" in s]
    assert queries, "no move_label join found in analysis statements"
    conn = open_db(db)
    try:
        off = []
        for q in queries:
            plan = [row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + q)]
            first = plan[0] if plan else ""
            # the drive table must be an indexed per-game seek (move/game);
            # move_label may never be the outer loop of a per-game query
            if not (first.startswith("SEARCH m ") or first.startswith("SEARCH g ")):
                off.append(f"{first}\n    {q[:200]}")
        assert not off, (
            "analysis query drives from move_label instead of an indexed "
            "per-game table:\n  " + "\n  ".join(off))
    finally:
        conn.close()


def test_games_list_queries_flat_with_page_size(client, sql_log):
    """Listing 100 games must not query per game (opponents, watch status,
    fair-play, flags…): same statement count for 5 and 100 rows."""
    c, _ = client
    r_small, small = _get(c, sql_log, "/games",
                          {"account": USERNAME, "limit": 5})
    r_big, big = _get(c, sql_log, "/games",
                      {"account": USERNAME, "limit": 100})
    assert r_small.status_code == 200 and r_big.status_code == 200
    assert len(r_big.json()) >= len(r_small.json())
    assert len(big) == len(small), (
        f"games queries grow with page size: {len(small)} (limit 5) -> "
        f"{len(big)} (limit 100)\n  " + "\n  ".join(big))


def test_games_list_queries_flat_with_row_count(client, sql_log):
    """Adding many games must not add queries either (no per-row lookup)."""
    c, db = client
    conn = open_db(db)
    pid = conn.execute("SELECT self_player_id FROM account WHERE username=?",
                       (USERNAME,)).fetchone()[0]
    now = 1760000000000
    ids = list(range(98100, 98160))
    for gid in ids:
        conn.execute(
            "INSERT INTO game (id, source, source_game_id, rules, time_class,"
            " start_utc, end_utc, result) VALUES (?,?,?,?,?,?,?,?)",
            (gid, "chesscom", f"budget-{gid}", "chess", "rapid",
             now + gid, now + gid + 60_000, "white"))
        conn.execute("INSERT INTO game_player (game_id, player_id, color)"
                     " VALUES (?,?,?)", (gid, pid, "white"))
    conn.commit()
    try:
        _, before = _get(c, sql_log, "/games",
                         {"account": USERNAME, "limit": 20})
        _, after = _get(c, sql_log, "/games",
                        {"account": USERNAME, "limit": 100})
        assert len(after) == len(before), (
            f"games queries grow with row count: {len(before)} -> {len(after)}"
            "\n  " + "\n  ".join(after))
    finally:
        conn.execute(f"DELETE FROM game_player WHERE game_id IN ({','.join(map(str, ids))})")
        conn.execute(f"DELETE FROM game WHERE id IN ({','.join(map(str, ids))})")
        conn.commit()
        conn.close()
