"""Dashboard/stats tests: deterministic aggregates + the opening classifier.
Reuses the stub-adapter fixture DB from test_api (fast depths, offline)."""
import time

import pytest
from fastapi.testclient import TestClient

from chessstats.db import open_db
from chessstats.labeling import accuracy_from_losses
from chessstats.opening import classify_fens, load_book
from chessstats import stats

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT, _wait_job


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    from chessstats.api import create_app
    db = tmp_path_factory.mktemp("dash") / "dash.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


# ------------------------------------------------------------------ openings

def test_classify_fens_deviation_and_odds():
    book = load_book()
    import chess
    # 1. e4 e5 2. Nf3 f6 3. Ke2?? — legal but off-book: deviation at its ply,
    # still keeps a book opening (deepest match before leaving)
    b = chess.Board()
    fens = []
    for uci in ("e2e4", "e7e5", "g1f3", "f7f6"):
        b.push(chess.Move.from_uci(uci))
        fens.append(" ".join(b.fen().split()[:4]))
    info = classify_fens(fens, book)
    assert info.eco and info.name
    assert info.deviation_ply in (4, None)  # whether f6 is a known rare line
    # 1.e4 c5 2.Nf3 d6 3.d4 — Sicilian family guaranteed
    b = chess.Board()
    fens = []
    for uci in ("e2e4", "c7c5", "g1f3", "d7d6", "d2d4"):
        b.push(chess.Move.from_uci(uci))
        fens.append(" ".join(b.fen().split()[:4]))
    info = classify_fens(fens, book)
    assert info.eco and info.eco[0] == "B" and "Sicilian" in info.name
    # 1.a3 (Anderssen) then 1...e5 is also in the book (Hippopotamus);
    # first definitely-off-book response is a rare one -> find a guaranteed
    # miss: 1.a3 b6 2.g4?? no; simply drive until the walk leaves the book
    # and assert deviation equals the first ply whose fen is absent.
    b = chess.Board()
    fens = []
    for uci in ("a2a3", "b7b6", "g2g4", "c7c6", "g4g5", "h7h6", "g5g6"):
        b.push(chess.Move.from_uci(uci))
        fens.append(" ".join(b.fen().split()[:4]))
    info = classify_fens(fens, book)
    missing = [i + 1 for i, f in enumerate(fens) if f not in book]
    assert missing, "test line must leave the book"
    assert info.eco == "A00"
    assert info.deviation_ply == missing[0]


def test_trend_result_semantics(client):
    """draw must not classify as win (regression guard on the CASE logic)."""
    c, db = client
    conn = open_db(db)
    draws = conn.execute("SELECT id FROM game WHERE result='draw' AND moves_ply>0 LIMIT 1").fetchone()
    conn.close()
    if draws is None:
        pytest.skip("no drawn analyzed game in fixture subset")
    trend = c.get("/dashboard/accuracy", params={"account": USERNAME}).json()
    row = next((t for t in trend if t["game_id"] == draws["id"]), None)
    assert row and row["result"] == "draw"


def test_openings_assigned_in_fixture_db(client):
    c, db = client
    conn = open_db(db)
    n_games = conn.execute("SELECT COUNT(*) c FROM game WHERE moves_ply>0").fetchone()["c"]
    n_open = conn.execute("SELECT COUNT(*) c FROM opening").fetchone()["c"]
    conn.close()
    assert 0 < n_open <= n_games


# ------------------------------------------------------------------ overview

def test_overview_shape_and_ranges(client):
    c, _ = client
    o = c.get("/dashboard/overview", params={"account": USERNAME}).json()
    assert o["games"] > 0
    assert o["wins"] + o["draws"] + o["losses"] == o["games"]
    assert 0.0 <= o["score_pct"] <= 100.0
    for side in ("white", "black"):
        assert 0.0 <= o["accuracy"].get(side, 0.0) <= 100.0
    assert sum(o["label_counts"].values()) == sum(o["plies"].values())
    # errors/game is total big errors over ALL analyzed games (not the mean
    # over error-bearing games only): clean games count in the denominator
    big = o["label_counts"].get("blunder", 0) + o["label_counts"].get("mistake", 0)
    analyzed = conn_games_with_labels(client[1])
    assert o["big_errors_per_game"] == pytest.approx(round(big / analyzed, 2))
    assert c.get("/dashboard/overview", params={"account": "nobody"}).status_code == 404


def conn_games_with_labels(db):
    """Games that have at least one labeled move for SELF (analyzed games)."""
    from chessstats.db import open_db
    conn = open_db(db)
    try:
        return conn.execute(
            "SELECT COUNT(DISTINCT g.id) FROM game g JOIN game_player gp"
            " ON gp.game_id=g.id JOIN player p ON p.id=gp.player_id"
            " JOIN move m ON m.game_id=g.id JOIN move_label ml"
            " ON ml.move_id=m.id AND ml.policy_id=(SELECT id FROM label_policy"
            " WHERE name='chesscom_like_v2')"
            " AND gp.color=(CASE WHEN m.ply%2=0 THEN 'white' ELSE 'black' END)"
            " WHERE p.kind='self' AND p.source_username=?", (USERNAME,)).fetchone()[0]
    finally:
        conn.close()


def test_accuracy_trend_matches_python_model(client):
    """The SQLite ACC_SQL must agree with labeling.accuracy_from_losses
    (they are two implementations of the same contract)."""
    c, db = client
    trend = c.get("/dashboard/accuracy", params={"account": USERNAME}).json()
    assert trend, "fixture corpus should yield rows"
    assert all(0.0 <= t["accuracy"] <= 100.0 for t in trend)
    conn = open_db(db)
    pol = conn.execute("SELECT id FROM label_policy WHERE name='chesscom_like_v2'").fetchone()["id"]
    sample = trend[:: max(1, len(trend) // 8)][:8]
    for t in sample:
        rows = conn.execute(
            """SELECT ml.wc_loss AS l FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id
               JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                    (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
               WHERE g.id=? AND gp.player_id=?""", (pol, t["game_id"],
               conn.execute("SELECT p.id FROM player p JOIN account a ON a.id=p.account_id"
                            " WHERE a.username=? AND p.kind='self'", (USERNAME,)).fetchone()["id"])).fetchall()
        expect = round(accuracy_from_losses([r["l"] for r in rows]), 1)
        assert t["accuracy"] == expect, (t["game_id"], t["accuracy"], expect)
    conn.close()
    # months filter trims (nothing older than the fixtures, but the sql must run)
    assert isinstance(c.get("/dashboard/accuracy",
                            params={"account": USERNAME, "months": 12}).json(), list)


def test_accuracy_trend_posted_accuracy(client):
    """Rows carry their platform; chess.com's posted accuracy comes from
    source_extra.accuracies for self's color; lichess never has one."""
    c, db = client
    conn = open_db(db)
    row = conn.execute(
        "SELECT g.id, gp.color FROM game g"
        " JOIN game_player gp ON gp.game_id=g.id"
        " JOIN player p ON p.id=gp.player_id"
        " WHERE p.kind='self' AND g.source='chesscom'"
        " ORDER BY g.start_utc LIMIT 1").fetchone()
    assert row is not None
    conn.execute("UPDATE game SET source_extra=? WHERE id=?",
                 ('{"accuracies": {"white": 61.2, "black": 47.8}}', row["id"]))
    conn.commit()
    conn.close()
    trend = c.get("/dashboard/accuracy", params={"account": USERNAME}).json()
    mine = next(t for t in trend if t["game_id"] == row["id"])
    assert mine["source"] == "chesscom"
    assert mine["posted_accuracy"] == (61.2 if row["color"] == "white" else 47.8)
    assert all(t["source"] == "chesscom" for t in trend)
    # a chess.com game with no accuracies in its extra -> None
    conn = open_db(db)
    other = conn.execute(
        "SELECT g.id FROM game g JOIN game_player gp ON gp.game_id=g.id"
        " JOIN player p ON p.id=gp.player_id"
        " WHERE p.kind='self' AND g.id<>? ORDER BY g.start_utc LIMIT 1",
        (row["id"],)).fetchone()
    conn.execute("UPDATE game SET source_extra='{}' WHERE id=?", (other["id"],))
    conn.commit()
    conn.close()
    trend = c.get("/dashboard/accuracy", params={"account": USERNAME}).json()
    assert next(t for t in trend if t["game_id"] == other["id"])["posted_accuracy"] is None
    assert stats._posted_accuracy(
        "lichess", '{"accuracies": {"white": 50, "black": 50}}', "white") is None
    assert stats._posted_accuracy("chesscom", "not json", "white") is None


def test_repertoire_rows(client):
    c, _ = client
    rows = c.get("/dashboard/openings", params={"account": USERNAME}).json()
    assert rows
    for r in rows:
        assert r["games"] >= 1 and r["as_white"] + r["as_black"] == r["games"]
        assert 0.0 <= r["score_pct"] <= 100.0
        assert r["wins"] + r["draws"] + r["losses"] == r["games"]
    total = sum(r["games"] for r in rows)
    conn = open_db(client[1])
    labeled = conn.execute(
        "SELECT COUNT(DISTINCT g.id) c FROM game g JOIN opening o ON o.game_id=g.id"
        " JOIN move_label ml ON ml.policy_id=(SELECT id FROM label_policy WHERE name='chesscom_like_v2')"
        " JOIN move m ON m.id=ml.move_id AND m.game_id=g.id").fetchone()["c"]
    conn.close()
    assert total <= labeled  # limit truncates; never invents games


def test_error_profile_buckets(client):
    c, _ = client
    p = c.get("/dashboard/errors", params={"account": USERNAME}).json()
    for key in ("by_phase", "by_time_class", "by_clock", "by_game_stage"):
        assert key in p and isinstance(p[key], list)
    assert "by_piece" not in p  # dropped: not actionable
    assert all(0.0 <= e["error_rate"] <= 1.0 for e in p["by_clock"])
    phases = {e["phase"] for e in p["by_phase"]}
    assert phases <= {"opening", "middlegame", "endgame"}
    stages = p["by_game_stage"]
    assert all(s["start_ply"] % 20 == 0 for s in stages)
    if stages:
        assert stages[0]["start_ply"] == 0


def test_turning_points(client):
    c, _ = client
    p = c.get("/dashboard/turning-points",
              params={"account": USERNAME, "limit": 50}).json()
    assert p, "fixture data has errors"
    assert all(r["kind"] in ("blunder", "mistake", "missed_win") for r in p)
    losses = [r["wc_loss_pct"] for r in p]
    assert losses == sorted(losses, reverse=True)
    for r in p:
        assert 0.0 <= r["wc_before"] <= 1.0 and 0.0 <= r["wc_after"] <= 1.0
        assert r["ply"] >= 0 and r["move_no"] == r["ply"] // 2 + 1
    mw = [r for r in p if r["kind"] == "missed_win"]
    for r in mw:
        assert r["label"] not in ("blunder", "mistake")
    # mover-POV: losing more than you had going in
    assert all(r["wc_after"] <= r["wc_before"] for r in mw)
    p1 = c.get("/dashboard/turning-points",
               params={"account": USERNAME, "time_class": "rapid"}).json()
    assert all(r["time_class"] == "rapid" for r in p1)


def test_skill_axes(client):
    c, _ = client
    p = c.get("/dashboard/skill-axes", params={"account": USERNAME}).json()
    assert p["games"] > 0
    keys = {a["key"] for a in p["axes"]}
    assert {"tactics", "consistency", "vision", "composure",
            "conversion", "openings", "endgame"} >= keys
    for a in p["axes"]:
        assert a["games"] > 0
        best, avg = a["best"], a["avg"]
        if a["higher_better"]:
            assert best >= avg
        else:
            assert best <= avg
    hist = p["history"]
    assert hist and [h["month"] for h in hist] == sorted(h["month"] for h in hist)
    assert sum(h["games"] for h in hist) == p["games"]


def test_skill_axes_ignore_tiny_games(client, tmp_path):
    """Games with fewer than MIN_GAME_MOVES of your moves must not join the
    skill profile (a 1-move 'best' game would peg vision's best at 100%)."""
    import shutil
    _, db = client
    copy = tmp_path / "axes.db"
    shutil.copy(db, copy)
    conn = open_db(copy)
    base = stats.skill_axes(conn, USERNAME)
    me = stats._self_player(conn, USERNAME)
    pol = stats._policy(conn, "chesscom_like_v2")
    run_id = conn.execute(
        "SELECT eval_run_id FROM analysis_state WHERE status='complete' LIMIT 1"
    ).fetchone()["eval_run_id"]
    gid = conn.execute(
        "INSERT INTO game(source, source_game_id, start_utc, result, "
        "time_class, rules, moves_ply) VALUES "
        "('chesscom','tiny-1', 1760000000000, 'white', 'rapid', 'chess', 1)"
    ).lastrowid
    p1 = conn.execute(
        "INSERT INTO position(fen, hash64, piece_count) VALUES "
        "('tiny-fen-a', 1, 32)").lastrowid
    p2 = conn.execute(
        "INSERT INTO position(fen, hash64, piece_count) VALUES "
        "('tiny-fen-b', 2, 32)").lastrowid
    mid = conn.execute(
        "INSERT INTO move(game_id, ply, san, uci, piece, from_sq, to_sq, "
        "played_position_id, next_position_id, clock_ms) VALUES "
        "(?, 0, 'e4', 'e2e4', 'p', 'e2', 'e4', ?, ?, 60000)",
        (gid, p1, p2)).lastrowid
    conn.execute(
        "INSERT INTO game_player(game_id, player_id, color) VALUES (?,?,'white')",
        (gid, me))
    conn.execute(
        "INSERT INTO move_label(move_id, eval_run_id, policy_id, label, "
        "cp_loss, wc_before, wc_after, wc_loss) VALUES (?,?,?,'best',0,0.5,0.5,0)",
        (mid, run_id, pol))
    conn.execute(
        "INSERT INTO analysis_state(game_id, eval_run_id, status, plies_done, "
        "updated_utc) VALUES (?,?,'complete',1,0)", (gid, run_id))
    conn.commit()
    after = stats.skill_axes(conn, USERNAME)
    assert after == base


def test_clock_pressure_stats_exclude_daily(client, tmp_path):
    """daily clock_ms is per-move elapsed time, not a running clock: daily
    games must not feed the clock-pressure buckets nor the time-management
    axis."""
    import shutil
    _, db = client
    copy = tmp_path / "daily_clock.db"
    shutil.copy(db, copy)
    conn = open_db(copy)
    before = stats.error_profile(conn, USERNAME)["by_clock"]
    assert any(b["bucket"] != "no_clock" and b["plies"] > 0 for b in before)
    conn.execute("UPDATE game SET time_class='daily'")
    conn.commit()
    assert stats.error_profile(conn, USERNAME)["by_clock"] == []
    axes = {a["key"] for a in stats.skill_axes(conn, USERNAME)["axes"]}
    assert "composure" not in axes
    conn.close()


def test_rating_trend_estimates(client):
    c, db = client
    p = c.get("/dashboard/rating", params={"account": USERNAME}).json()
    pts = p["points"]
    assert pts, "fixture corpus should yield rating points"
    assert [x["start_utc"] for x in pts] == sorted(x["start_utc"] for x in pts)
    for x in pts:
        assert x["result"] in ("win", "draw", "loss")
        if x["opp_rating"] is not None:
            assert 100 <= x["opp_rating"] <= 4000
    # posted ratings survive and running elo tracks them loosely
    mine = [x["my_rating"] for x in pts if x["my_rating"]]
    assert mine
    run = [x["running_elo"] for x in pts if x["running_elo"] is not None]
    assert run and abs(run[-1] - max(mine)) < 400, (run[-1], max(mine))
    all_est = p["estimates"]["all"]
    assert all_est["ml_elo"] is not None
    assert 0 <= all_est["score_pct"] <= 100
    if all_est["ci95"]:
        lo, hi = all_est["ci95"]
        assert lo <= all_est["ml_elo"] <= hi
    # the fit is over the field excluding our games: n>0 only if opponent
    # fixture games exist (stub corpus has only self games -> n small)
    fit = p["accuracy_fit"]
    assert "n" in fit
    # all-time peaks: every posted rating seen, window-independent, per class
    peaks = p["peaks"]
    assert peaks, "fixture has posted ratings -> peaks must exist"
    assert peaks["all"]["rating"] == max(mine)
    for cl, pk in peaks.items():
        if cl != "all":
            assert pk["rating"] == max(x["my_rating"] for x in pts
                                       if x["time_class"] == cl and x["my_rating"])


def test_rating_trend_exclude_class(client):
    """exclude=<class> drops it from points, per-class estimates and peaks."""
    c, _ = client
    base = c.get("/dashboard/rating", params={"account": USERNAME}).json()
    classes = sorted({p["time_class"] for p in base["points"]})
    assert classes
    drop = classes[0]
    p = c.get("/dashboard/rating",
              params={"account": USERNAME, "exclude": drop}).json()
    assert all(x["time_class"] != drop for x in p["points"])
    assert drop not in p["estimates"] and drop not in p["peaks"]
    if len(classes) == 1:
        assert not p["points"]
    else:
        kept = {x["time_class"] for x in p["points"]}
        assert kept and drop not in kept
        for cl in kept:
            assert p["peaks"][cl]["rating"] == max(
                x["my_rating"] for x in p["points"]
                if x["time_class"] == cl and x["my_rating"])


def test_rating_trend_rated_main_source_only(client):
    """Points and peaks use rated games of the account's main platform only:
    unrated games carry placeholder ratings, other platforms other pools."""
    c, db = client
    p = c.get("/dashboard/rating", params={"account": USERNAME}).json()
    pts = p["points"]
    assert pts
    conn = open_db(db)
    ids = [x["game_id"] for x in pts]
    q = ",".join("?" * len(ids))
    rows = conn.execute(
        f"SELECT id, source, rated FROM game WHERE id IN ({q})", ids).fetchall()
    assert all(r["rated"] == 1 and r["source"] == "chesscom" for r in rows)
    expected = conn.execute(
        """SELECT COUNT(DISTINCT g.id) c FROM game g
           JOIN game_player gp ON gp.game_id=g.id
           JOIN move m ON m.game_id=g.id
           JOIN analysis_state s ON s.game_id=g.id AND s.status='complete'
           WHERE g.source='chesscom' AND g.rated=1""").fetchone()["c"]
    assert len(pts) == expected
    # peaks must equal the max rated rating per class, ignoring unrated games
    for cl, pk in p["peaks"].items():
        if cl == "all":
            exp = conn.execute(
                """SELECT MAX(gp.rating) r FROM game g
                   JOIN game_player gp ON gp.game_id=g.id
                   WHERE gp.player_id=(SELECT id FROM player
                       WHERE account_id=(SELECT id FROM account WHERE name=?)
                         AND kind='self')
                     AND g.rated=1 AND g.source='chesscom'""",
                (USERNAME,)).fetchone()["r"]
        else:
            exp = conn.execute(
                """SELECT MAX(gp.rating) r FROM game g
                   JOIN game_player gp ON gp.game_id=g.id
                   WHERE gp.player_id=(SELECT id FROM player
                       WHERE account_id=(SELECT id FROM account WHERE name=?)
                         AND kind='self')
                     AND g.rated=1 AND g.source='chesscom' AND g.time_class=?""",
                (USERNAME, cl)).fetchone()["r"]
        assert pk["rating"] == exp, (cl, pk, exp)


def test_rating_accuracy_fit_excludes_reference_and_gates_implied(
        client, tmp_path, monkeypatch):
    """The accuracy->rating field fit ignores the reference pool, and a weak
    fit (low r2) must not emit a misleading implied_elo."""
    import shutil
    _, db = client
    copy = tmp_path / "fit.db"
    shutil.copy(db, copy)
    conn = open_db(copy)
    base = stats._rating_trend_compute(conn, USERNAME)
    assert base["accuracy_fit"]["n"] > 0
    conn.execute("UPDATE game SET is_reference=1")
    conn.commit()
    gone = stats._rating_trend_compute(conn, USERNAME)
    assert gone["accuracy_fit"]["n"] == 0
    assert "implied_elo" not in gone["accuracy_fit"]
    conn.execute("UPDATE game SET is_reference=0")
    conn.commit()
    # weak fit -> no chip; strong fit -> chip present
    monkeypatch.setattr(stats, "_acc_fit", lambda pairs: {
        "n": len(pairs), "slope": 10.0, "intercept": 0.0, "r2": 0.01,
        "field_avg_accuracy": 60.0})
    weak = stats._rating_trend_compute(conn, USERNAME)
    assert "implied_elo" not in weak["accuracy_fit"]
    monkeypatch.setattr(stats, "_acc_fit", lambda pairs: {
        "n": len(pairs), "slope": 10.0, "intercept": 100.0, "r2": 0.6,
        "field_avg_accuracy": 60.0})
    strong = stats._rating_trend_compute(conn, USERNAME)
    assert "implied_elo" in strong["accuracy_fit"]


def test_rating_trend_matches_python_model(client):
    """Running Elo must equal a pure-python K=20 pass over the same points."""
    c, _ = client
    p = c.get("/dashboard/rating", params={"account": USERNAME}).json()
    run = None
    for x in p["points"]:
        s = {"win": 1.0, "draw": 0.5, "loss": 0.0}[x["result"]]
        if run is not None and x["opp_rating"]:
            e = 1.0 / (1.0 + 10.0 ** ((x["opp_rating"] - run) / 400.0))
            run += 20 * (s - e)
        if run is None and x["my_rating"]:
            run = float(x["my_rating"])
        if run is not None:
            assert x["running_elo"] == pytest.approx(round(run, 1))


def test_load_book_skips_malformed_rows_and_bad_pgn(tmp_path):
    from chessstats import opening
    tsv = tmp_path / "book.tsv"
    tsv.write_text(
        "eco\tname\tpgn\n"
        "A00\tToo Few\n"
        "A01\tBad PGN\t1. e4 e5 2. Ke3\n"
        "A02\tGood\t1. e4 e5\n")
    book = opening.load_book(tsv)
    assert book, "the valid row must still load"
    assert all(v[0] == "A02" for v in book.values())


def test_classify_fens_offbook_first_move_loses_deviation():
    info = classify_fens(["not-in-book"], {})
    assert info.eco is None and info.name is None
    assert info.deviation_ply == 1
    info2 = classify_fens(["nope1", "nope2"], {})
    assert info2.deviation_ply == 1
    info3 = classify_fens(["hit", "miss"], {"hit": ("A00", "X", 1)})
    assert (info3.eco, info3.deviation_ply) == ("A00", 2)


def test_assign_openings_filters_ids_and_stops_on_bad_moves(tmp_path):
    from chessstats.opening import assign_openings
    conn = open_db(tmp_path / "open.db")
    try:
        conn.execute("INSERT INTO account(id,source,username,added_utc)"
                     " VALUES (1,'chesscom','me',0)")
        conn.execute("INSERT INTO player(id,name,kind,account_id,source,"
                     "source_username) VALUES (1,'me','self',1,'chesscom','me')")
        conn.execute("UPDATE account SET self_player_id=1 WHERE id=1")
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (1,'start','1',1,32)")
        for gid, moves in ((1, [("e2e4", 0), ("e7e5", 1)]),
                           (2, [("zzzz", 0)]),
                           (3, [("e2e5", 0)])):
            conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                         " start_utc,result) VALUES (?,'t',?,'rapid',0,'white')",
                         (gid, f"g{gid}"))
            for uci, ply in moves:
                conn.execute(
                    "INSERT INTO move(game_id,ply,san,uci,piece,from_sq,to_sq,"
                    " played_position_id,next_position_id)"
                    " VALUES (?,?,?,?,'p','e2','e4',1,1)", (gid, ply, uci, uci))
        conn.commit()
        assert assign_openings(conn, [1]) == 1
        row = conn.execute("SELECT eco FROM opening WHERE game_id=1").fetchone()
        assert row and row["eco"]
        assert assign_openings(conn, [2, 3]) == 2
        # the malformed/illegal games get no opening data (empty fen walk)
        bad = {r["game_id"]: (r["eco"], r["deviation_ply"])
               for r in conn.execute(
                   "SELECT game_id, eco, deviation_ply FROM opening"
                   " WHERE game_id IN (2,3)")}
        assert bad == {2: (None, None), 3: (None, None)}
    finally:
        conn.close()


def test_stats_helpers_edge_cases(client):
    c, db = client
    conn = open_db(db)
    try:
        with pytest.raises(KeyError):
            stats._policy(conn, "no_such_policy")
        assert stats._ml_elo([], []) == 0.0
        assert stats._bootstrap_ci([1500.0] * 9, [1.0] * 9) is None
        fit = stats._acc_fit([(50.0 + i, 1000.0 + i * 10) for i in range(20)])
        assert fit["n"] == 20 and "slope" in fit and "r2" in fit
        assert stats._posted_accuracy("chesscom", "not json", "white") is None
        assert stats._posted_accuracy(
            "chesscom", '{"accuracies": {"white": "bad"}}', "white") is None
        assert stats._repeat_detail(conn, 1, 1, "Z9", "nope", 1, "e4",
                                    "e2", "e4") is None
    finally:
        conn.close()


def test_stats_window_filters_and_empty_account(client, tmp_path):
    c, db = client
    conn = open_db(db)
    try:
        rapid = stats.accuracy_trend(conn, USERNAME, time_class="rapid")
        assert rapid and all(r["time_class"] == "rapid" for r in rapid)
        everything = stats.accuracy_trend(conn, USERNAME, time_class="all")
        assert len(everything) >= len(rapid)

        wow = stats.week_over_week(conn, USERNAME, time_class="rapid")
        assert wow["current"] is not None
        assert wow["current"]["to_utc"] - wow["current"]["from_utc"] == 7 * 86400000

        empty_casc = stats.cascades(conn, USERNAME, months=1,
                                    time_class="ultra")
        assert empty_casc["error_moves"] == 0 and empty_casc["clean_moves"] == 0
        empty_leak = stats.rating_leakage(conn, USERNAME, months=1,
                                          time_class="ultra")
        assert empty_leak["rated_games"] == 0 and empty_leak["bands"] == []
    finally:
        conn.close()

    # an account with no games: week_over_week returns the null shape
    empty = open_db(tmp_path / "wow_empty.db")
    try:
        empty.execute("INSERT INTO account(id,source,username,added_utc)"
                      " VALUES (1,'chesscom','nobody',0)")
        empty.execute("INSERT INTO player(id,name,kind,account_id,source,"
                      "source_username) VALUES (1,'nobody','self',1,"
                      "'chesscom','nobody')")
        empty.execute("UPDATE account SET self_player_id=1 WHERE id=1")
        empty.execute("INSERT INTO label_policy(id,name,definition,"
                      "definition_hash,created_utc) VALUES (1,"
                      "'chesscom_like_v2','{}','h',0)")
        empty.commit()
        out = stats.week_over_week(empty, "nobody")
        assert out == {"current": None, "previous": None, "delta": None}
    finally:
        empty.close()


def test_opening_coach_repeat_detail_override(client, monkeypatch):
    c, db = client
    conn = open_db(db)
    try:
        monkeypatch.setattr(stats, "_repeat_detail", lambda *a, **k: None)
        oc = stats.opening_coach(conn, USERNAME, min_games=1)
        assert oc["lines"]
        for ln in oc["lines"]:
            if ln["repeat"] is not None:
                assert "example_game_id" not in ln["repeat"]
    finally:
        conn.close()
