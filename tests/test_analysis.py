"""End-to-end: fixtures -> ingest -> Stockfish runs -> labels (small depths).

Uses depth 10/12 + 8 positions to keep CI fast; the depth-16/22 budget is a
production config (D-11), the pipeline shape is identical.
"""
import json
import pathlib
import sqlite3

import pytest

from chessstats.analysis import Analyzer, ensure_run, is_sacrifice
from chessstats.db import open_db
from chessstats.engine.stockfish import StockfishPool
from chessstats.ingest import Ingestor
from chessstats.labeling import ChessComLikeV1
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.core.contracts import RawPayload

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
USERNAME = "remylavergne"

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


@pytest.fixture(scope="module")
def analyzed(tmp_path_factory):
    conn = open_db(tmp_path_factory.mktemp("analysis") / "a.db")
    adapter = ChessComAdapter()
    # one small-ish archive, first 6 games -> real moves, bounded runtime
    pgn_games, payloads = [], []
    for f in sorted(FIX.glob("archive_*.json")):
        games = adapter.parse_archive(f.read_bytes())
        if not games:
            continue
        take = games[:6]
        payloads.append(RawPayload(
            kind="archive", url=str(f), content=f.read_bytes(), source="chesscom",
            fetched_utc_ms=0, source_game_ids=[g.source_game_id for g in take]))
        pgn_games.extend(take)
        break
    res = Ingestor(conn, USERNAME).ingest(payloads, pgn_games)
    assert res.games_new + res.games_invalid == len(pgn_games) and res.games_new >= 4

    pool = StockfishPool(2, hash_mb=32)
    an = Analyzer(conn, pool)
    game_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE rules='chess' ORDER BY id")]
    out = an.full_pipeline(game_ids, ChessComLikeV1(),
                           standard_params=FAST_STANDARD,
                           brilliant_params=FAST_BRILLIANT)
    pool.close()
    return conn, out, game_ids


def test_evals_written_with_provenance(analyzed):
    conn, out, _ = analyzed
    assert out["standard"].positions_searched > 0
    rows = conn.execute(
        "SELECT e.*, er.provider, er.engine_version FROM evaluation e "
        "JOIN eval_run er ON er.id=e.eval_run_id").fetchall()
    assert len(rows) > 0
    assert all(r["provider"] == "stockfish" and r["engine_version"].startswith("Stockfish")
               for r in rows)
    # multipv lines: at least one position with 3 lines, ordered by score
    by_pos = {}
    for r in rows:
        by_pos.setdefault((r["position_id"], r["eval_run_id"]), []).append(r)
    multi = [v for v in by_pos.values() if len(v) >= 3]
    assert multi
    lines = sorted(multi[0], key=lambda r: r["multipv"])
    scores = [r["cp"] if r["mate_in"] is None else (10000 if r["mate_in"] > 0 else -10000)
              for r in lines]
    assert scores[0] >= scores[1] >= scores[2]


def test_every_labelable_move_labeled(analyzed):
    conn, out, game_ids = analyzed
    q = ",".join("?" * len(game_ids))
    labeled = conn.execute(
        f"SELECT COUNT(*) c FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q})", game_ids).fetchone()["c"]
    evaluable = conn.execute(
        f"SELECT COUNT(*) c FROM move m "
        f"WHERE m.game_id IN ({q}) "
        f"AND m.played_position_id IN (SELECT position_id FROM evaluation WHERE multipv=1) "
        f"AND m.next_position_id IN (SELECT position_id FROM evaluation WHERE multipv=1)",
        game_ids).fetchone()["c"]
    assert labeled == evaluable
    assert labeled > 100


def test_label_distribution_sane(analyzed):
    conn, _, game_ids = analyzed
    q = ",".join("?" * len(game_ids))
    counts = {r["label"]: r["c"] for r in conn.execute(
        f"SELECT ml.label, COUNT(*) c FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q}) GROUP BY ml.label", game_ids)}
    assert counts, "no labels"
    assert sum(counts.values()) > 100
    assert set(counts) <= {"blunder", "mistake", "inaccuracy", "dubious",
                           "good", "excellent", "best", "brilliant"}
    # at 400 ELO most moves are not brilliant, but plenty are best-ish
    assert counts.get("best", 0) > 0
    # reason JSON present with engine facts on non-best moves
    row = conn.execute(
        f"SELECT ml.reason FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q}) AND ml.label='blunder' LIMIT 1",
        game_ids).fetchone()
    if row and row["reason"]:
        assert "wc_loss" in json.loads(row["reason"])


def test_rerun_hits_cache_zero_new_evals(analyzed):
    conn, out, game_ids = analyzed
    pool = StockfishPool(1, hash_mb=32)
    try:
        run_id = ensure_run(conn, pool, FAST_STANDARD)
        before = conn.execute(
            "SELECT COUNT(*) c FROM evaluation WHERE eval_run_id=?", (run_id,)).fetchone()["c"]
        again = Analyzer(conn, pool).analyze(FAST_STANDARD, game_ids=game_ids)
        after = conn.execute(
            "SELECT COUNT(*) c FROM evaluation WHERE eval_run_id=?", (run_id,)).fetchone()["c"]
        assert again.positions_searched == 0      # cache-first (MVP DoD #2)
        assert after == before
        assert again.eval_run_id == out["standard"].eval_run_id  # same run identity
    finally:
        pool.close()


def test_labels_recompute_idempotent(analyzed):
    conn, _, game_ids = analyzed
    pool = StockfishPool(1, hash_mb=32)
    try:
        an = Analyzer(conn, pool)
        run_id = ensure_run(conn, pool, FAST_STANDARD)
        first = conn.execute(
            "SELECT COUNT(*) c FROM move_label").fetchone()["c"]
        n = an.label_games(game_ids, run_id, ChessComLikeV1())
        second = conn.execute("SELECT COUNT(*) c FROM move_label").fetchone()["c"]
        assert n > 0 and second == first          # INSERT OR REPLACE, no dupes
    finally:
        pool.close()


def test_analysis_state_marks_done(analyzed):
    conn, _, game_ids = analyzed
    run_id = conn.execute("SELECT MIN(id) id FROM eval_run").fetchone()["id"]
    rows = conn.execute(
        "SELECT status, plies_done FROM analysis_state WHERE eval_run_id=?",
        (run_id,)).fetchall()
    assert rows
    assert all(r["status"] == "complete" and r["plies_done"] > 0 for r in rows)


def test_campaign_runs_marked_complete(analyzed):
    conn, out, _ = analyzed
    runs = {r["status"] for r in conn.execute("SELECT status FROM eval_run")}
    assert runs == {"complete"}          # both passes finished cleanly
    assert all(r["finished_utc"] is not None for r in
               conn.execute("SELECT finished_utc FROM eval_run"))


def test_zero_move_game_marked_skipped(tmp_path):
    """An aborted game with no move has nothing to analyse: it must be
    skipped, not marked complete (it would count as analyzed in aggregates)."""
    conn = open_db(tmp_path / "empty.db")
    pool = StockfishPool(1, hash_mb=16)
    try:
        conn.execute(
            "INSERT INTO game(source, source_game_id, start_utc, result, "
            "time_class) VALUES ('chesscom','empty-1', 1700000000000, "
            "'white', 'rapid')")
        conn.commit()
        gid = conn.execute("SELECT id FROM game WHERE source_game_id='empty-1'"
                           ).fetchone()["id"]
        an = Analyzer(conn, pool)
        out = an.full_pipeline([gid], ChessComLikeV1(),
                               standard_params=FAST_STANDARD,
                               brilliant_params=FAST_BRILLIANT)
        st = conn.execute("SELECT status FROM analysis_state WHERE game_id=?",
                          (gid,)).fetchone()
        assert st["status"] == "skipped_variant"
        assert out["games_skipped"] == 1
    finally:
        pool.close()


def test_is_sacrifice_offered_rule():
    """D-11 redefinition (2026-12-09): the opponent's best reply must
    capture the very piece the mover just moved; the deficit must be
    piece-level (>= 2) and real (>= 4, or a king take)."""
    # Bxh7+ pattern (real move, game 628): bishop offered on h7, KING
    # recaptures, deficit 2 -> sacrifice
    assert is_sacrifice(
        "r4rk1/p1pp2pp/1p6/6Q1/P3B1NN/6PP/1q2b3/6K1 w - -",
        "r4rk1/p1pp2pB/1p6/6Q1/P5NN/6PP/1q2b3/6K1 b - -",
        "e4h7", "g8h7") is True
    # minor trade, pawn recapture, deficit 2 -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pp2pppp/3p4/4p3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pp2pppp/3p4/4N3/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "f3e5", "d6e5") is False
    # queen offered for a pawn (deficit 8) -> sacrifice, any recapture
    assert is_sacrifice(
        "rnbqkbnr/pppp1ppp/4p3/3p4/8/3Q4/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pppp1ppp/4p3/3Q4/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "d3d5", "e6d5") is True
    # pawn grab (deficit 1) -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pppppppp/8/8/1p6/8/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pppppppp/8/8/1p6/P7/PPPP1PPP/RNBQKB1R b KQkq - 0 1",
        "a2a3", "b4a3") is False
    # quiet move, reply captures elsewhere -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pp2pppp/3p4/4p3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pp2pppp/3p4/4N3/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "f3e5", "a7a6") is False
