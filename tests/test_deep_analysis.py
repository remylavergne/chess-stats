"""Deep-analysis feature tests.

Pure helpers (FEN material, balance, phase, window, result, engine-best,
slope) are asserted exactly. The four kaladin-inspired features and the
unified report run against the stub-adapter fixture DB (fast depths,
offline — same pattern as test_dashboard.py) for structure + loose
invariants, so they stay deterministic regardless of fixture contents.
"""
import pytest
from fastapi.testclient import TestClient

from chessstats.db import open_db
from chessstats import deep_analysis as da

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT, _wait_job


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    from chessstats.api import create_app
    db = tmp_path_factory.mktemp("deep") / "deep.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


@pytest.fixture(scope="module")
def conn(client):
    co = open_db(client[1])
    yield co
    co.close()


# ---------------------------------------------------------------- pure helpers

def test_fen_material_counts_pieces():
    start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    assert da._fen_material(start) == (39, 39)  # 8p+2n+2b+2r+1q per side
    assert da._fen_material("4k3/8/8/8/8/8/8/4K3 w - -") == (0, 0)  # kings only
    assert da._fen_material("Q3k3/8/8/8/8/8/8/4K3 w - -") == (9, 0)


def test_fen_material_matches_material_balance(conn):
    """The lightweight FEN parser must agree with analysis.material_balance."""
    import chess
    from chessstats.analysis import material_balance
    fens = [r[0] for r in conn.execute("SELECT fen FROM position LIMIT 400")]
    assert fens, "fixture DB has no positions"
    for f in fens:
        w, b = da._fen_material(f)
        bd = chess.Board(f)
        assert material_balance(bd, chess.WHITE) == w - b
        assert material_balance(bd, chess.BLACK) == b - w


def test_balance_is_color_relative():
    start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"
    assert da._balance(start, "white") == 0
    assert da._balance(start, "black") == 0
    up = "Q3k3/8/8/8/8/8/8/4K3 w - -"  # white is up a queen
    assert da._balance(up, "white") == 9
    assert da._balance(up, "black") == -9


def test_phase_thresholds():
    assert da._phase(32) == "opening"
    assert da._phase(28) == "opening"
    assert da._phase(27) == "middlegame"
    assert da._phase(16) == "middlegame"
    assert da._phase(15) == "endgame"
    assert da._phase(2) == "endgame"


def test_my_result_semantics():
    assert da._my_result("white", "white") == "win"
    assert da._my_result("black", "black") == "win"
    assert da._my_result("white", "black") == "loss"
    assert da._my_result("black", "white") == "loss"
    assert da._my_result("draw", "white") == "draw"
    assert da._my_result("draw", "black") == "draw"


def test_engine_best_extracts_and_filters():
    reason = ('{"engine_best_uci":"e2e4","engine_best_san":"e4",'
              '"engine_line":"e2e4 e7e5"}')
    assert da._engine_best(reason) == {
        "engine_best_uci": "e2e4", "engine_best_san": "e4",
        "engine_line": "e2e4 e7e5"}
    assert da._engine_best('{"engine_best_uci":"e2e4"}') == {"engine_best_uci": "e2e4"}
    assert da._engine_best(None) is None
    assert da._engine_best("") is None
    assert da._engine_best("not json") is None
    assert da._engine_best('{"foo":"bar"}') is None  # no relevant keys


def test_lin_slope():
    assert da._lin_slope([0, 1, 2], [0, 2, 4]) == 2.0
    assert da._lin_slope([0, 1, 2], [4, 2, 0]) == -2.0
    assert da._lin_slope([0, 1], [5, 5]) == 0.0
    assert da._lin_slope([0], [1]) is None        # <2 points
    assert da._lin_slope([1, 1], [1, 2]) is None  # flat x -> degenerate


def test_window_fragment():
    where, params = da._window(0, None)
    assert where == "" and params == []
    where, params = da._window(3, None)
    assert "months" in where and params == []
    where, params = da._window(0, "blitz")
    assert "time_class=?" in where and params == ["blitz"]
    where, params = da._window(0, "all")
    assert where == "" and params == []
    where, params = da._window(2, "rapid")
    assert "months" in where and "time_class=?" in where and params == ["rapid"]


# ------------------------------------------------------------- seeded features

def test_material_trajectory_structure(conn):
    out = da.material_trajectory(conn, USERNAME)
    assert out["policy"] == "chesscom_like_v2"
    assert out["games"] > 0 and out["plies"] > 0
    assert isinstance(out["by_phase"], list) and out["by_phase"]
    for ph in out["by_phase"]:
        assert set(ph) == {"phase", "plies", "avg_balance", "ahead_pct", "down_pct"}
        assert 0 <= ph["ahead_pct"] <= 100 and 0 <= ph["down_pct"] <= 100
    assert isinstance(out["worst_drops"], list)
    for d in out["worst_drops"]:
        # only drops caused by MY own error move, never a clean move followed
        # by the opponent's reply (promotion etc.)
        assert d["label"] in ("inaccuracy", "mistake", "blunder")
        assert d["san"]


def test_eval_curve_structure(conn):
    out = da.eval_curve(conn, USERNAME)
    assert out["games"] > 0
    for k in ("avg_wc", "volatility", "clear_pct", "balanced_pct",
              "chokes", "comebacks", "big_swings"):
        assert k in out
    if out["clear_pct"] is not None:
        assert 0 <= out["clear_pct"] <= 100
    if out["balanced_pct"] is not None:
        assert 0 <= out["balanced_pct"] <= 100


def test_missed_alternatives_structure(conn):
    out = da.missed_alternatives(conn, USERNAME)
    assert out["moves"] > 0
    assert isinstance(out["label_counts"], dict)
    if out["engine_top_rate"] is not None:
        assert 0 <= out["engine_top_rate"] <= 100
    assert isinstance(out["worst_errors"], list)
    for w in out["worst_errors"]:
        assert {"game_id", "ply", "label", "played_san", "wc_loss"} <= set(w)


def test_recent_form_structure(conn):
    out = da.recent_form(conn, USERNAME)
    assert out["anchor"] is not None
    assert [w["days"] for w in out["windows"]] == [30, 90, 180]
    for w in out["windows"]:
        assert {"days", "games", "analyzed_games", "accuracy",
                "errors_per_game", "score_pct"} <= set(w)
    assert out["trend"]["direction"] in ("improving", "flat", "declining")


def test_deep_analysis_aggregator(conn):
    """The unified report wires the four features + context (and exercises the
    turning_points -> coach -> explain chess import chain) end to end."""
    out = da.deep_analysis(conn, USERNAME)
    assert out["account"] == USERNAME
    assert {"material", "eval_curve", "alternatives", "form", "context"} <= set(out)
    ctx = out["context"]
    assert {"overview", "turning_points", "error_shape", "top_openings"} <= set(ctx)
    assert isinstance(ctx["turning_points"], list)
    assert isinstance(ctx["top_openings"], list)
    assert {"by_phase", "by_clock"} <= set(ctx["error_shape"])


def test_error_shape_clock_excludes_daily(client, tmp_path):
    """The clock-pressure chart must ignore daily games (clock_ms there is
    per-move elapsed time, not remaining clock)."""
    import shutil
    _, db = client
    copy = tmp_path / "deep_daily.db"
    shutil.copy(db, copy)
    conn = open_db(copy)
    before = da._error_shape(conn, USERNAME, "chesscom_like_v2", 0, None)
    assert any(b["bucket"] != "no_clock" and b["plies"] > 0
               for b in before["by_clock"])
    conn.execute("UPDATE game SET time_class='daily'")
    conn.commit()
    after = da._error_shape(conn, USERNAME, "chesscom_like_v2", 0, None)
    assert after["by_clock"] == []
    conn.close()


def test_deep_analysis_memoized(conn):
    """The report is deterministic and DB-derived: identical arguments hit
    the memo (same object back, zero recompute), and invalidate_deep_cache()
    forces a fresh report that matches."""
    da.invalidate_deep_cache()
    a = da.deep_analysis(conn, USERNAME)
    b = da.deep_analysis(conn, USERNAME)
    assert a is b  # memo hit — identical object, no rebuild
    da.invalidate_deep_cache()
    c = da.deep_analysis(conn, USERNAME)
    assert c is not a
    assert c == a  # same inputs, same report


def test_deep_analysis_endpoint(client):
    c, _db = client
    r = c.get("/dashboard/deep-analysis", params={"account": USERNAME})
    assert r.status_code == 200, r.text
    body = r.json()
    assert {"material", "eval_curve", "alternatives", "form", "context"} <= set(body)
    assert body["account"] == USERNAME


def test_deep_analysis_with_window(conn):
    """months>0 exercises the _window SQL fragment end to end (the strftime
    path must stay valid SQLite), returning a well-formed report."""
    out = da.deep_analysis(conn, USERNAME, months=1)
    assert out["window"] == {"months": 1, "time_class": None}
    assert {"material", "eval_curve", "alternatives", "form", "context"} <= set(out)
    assert isinstance(out["material"]["by_phase"], list)


def test_deep_analysis_with_time_class(client):
    """time_class reaches recent_form's SQL fragment (regression: the
    fragment was built with a broken tuple assignment, 500 on any
    non-'all' time class)."""
    c, _db = client
    r = c.get("/dashboard/deep-analysis",
              params={"account": USERNAME, "time_class": "rapid"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["window"]["time_class"] == "rapid"
    assert {"material", "eval_curve", "alternatives", "form", "context"} <= set(body)

def test_recent_form_no_games_returns_empty_report(tmp_path):
    from chessstats.db import open_db
    conn = open_db(tmp_path / "empty.db")
    try:
        conn.execute("INSERT INTO account(id,source,username,added_utc)"
                     " VALUES (1,'chesscom','nobody',0)")
        conn.execute("INSERT INTO player(id,name,kind,account_id,source,"
                     "source_username) VALUES (1,'nobody','self',1,'chesscom',"
                     "'nobody')")
        conn.execute("UPDATE account SET self_player_id=1 WHERE id=1")
        conn.execute("INSERT INTO label_policy(id,name,definition,"
                     "definition_hash,created_utc) VALUES (1,"
                     "'chesscom_like_v2','{}','h',0)")
        conn.commit()
        out = da.recent_form(conn, "nobody")
        assert out == {"anchor": None, "windows": [], "trend": None}
    finally:
        conn.close()
