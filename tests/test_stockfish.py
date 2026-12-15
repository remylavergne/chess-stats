"""Live Stockfish smoke tests (fast: tiny depths, 1 worker, small hash)."""
import pytest

from chessstats.engine.stockfish import StockfishPool, params_hash

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
MATE_IN_1 = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"   # Ra8#


@pytest.fixture(scope="module")
def pool():
    p = StockfishPool(1, hash_mb=16)
    yield p
    p.close()


def test_engine_identity(pool):
    assert "Stockfish" in pool.engine_name
    assert pool.engine_version.startswith("Stockfish")


def test_start_position_evaluated(pool):
    res = pool.evaluate_batch([(START, 8, 1)])
    lines = res[(START, 1)]
    assert len(lines) == 1
    ev = lines[0]
    assert ev.depth == 8
    assert ev.cp is not None and abs(ev.cp) < 80      # start ~ equal
    assert ev.pv_uci[0] in {"e2e4", "d2d4", "c2c4", "g1f3", "g2g3", "b1c3",
                            "d2d3", "e2e3", "g2g4", "b2b3", "f2f3", "a2a3",
                            "b2b4", "g1f2", "a2a4", "h2h3", "h2h4", "c2c3",
                            "f2f4"}


def test_mate_found(pool):
    res = pool.evaluate_batch([(MATE_IN_1, 8, 1)])
    (ev,) = res[(MATE_IN_1, 1)]
    assert ev.mate_in == 1
    assert ev.pv_uci[0] == "a1a8"
    assert ev.cp is None


def test_multipv_returns_lines_ordered(pool):
    res = pool.evaluate_batch([(START, 8, 3)])
    lines = res[(START, 3)]
    assert len(lines) == 3
    scores = [l.cp if l.cp is not None else 0 for l in lines]
    assert scores[0] >= scores[1] >= scores[2]
    pvs = {l.pv_uci[0] for l in lines}
    assert len(pvs) == 3                              # distinct first moves


def test_first_found_depth_within_range(pool):
    res = pool.evaluate_batch([(MATE_IN_1, 10, 1)])
    (ev,) = res[(MATE_IN_1, 1)]
    assert ev.first_found_depth is not None and 1 <= ev.first_found_depth <= 10


def test_batch_dedups_by_position(pool):
    res = pool.evaluate_batch([(START, 8, 1), (START, 8, 1), (MATE_IN_1, 8, 1)])
    assert len(res) == 2


def test_fairy_fen_refused_not_fatal(pool):
    """Stockfish 19 EXITS on fairy FENs (lichess "From Position" starts:
    >16 pieces / >8 pawns) — the pool must report None for that job and keep
    serving the rest of the batch (job-wedge regression)."""
    fairy = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/QQQQKQQQ w kq -"
    many_pawns = "rnbqkb2/pppppp1P/8/6p1/8/8/PPPPPPPP/QQQQKQQQ b Qq -"
    res = pool.evaluate_batch([(fairy, 8, 3), (MATE_IN_1, 8, 1),
                               (many_pawns, 8, 1), (START, 8, 1)])
    assert res[(fairy, 3)] is None
    assert res[(many_pawns, 1)] is None
    (ev,) = res[(MATE_IN_1, 1)]                      # batch survived the deaths
    assert ev.mate_in == 1
    (ev2,) = res[(START, 1)]
    assert ev2.depth == 8


def test_position_deadline_skips_and_pool_survives(pool):
    """A hopeless search with a tiny deadline: the watchdog kills the engine,
    the job maps to None (never blocks the batch), and the worker respawns a
    fresh engine for the next job."""
    res = pool.evaluate_batch([(START, 30, 1), (MATE_IN_1, 8, 1)],
                              deadline_s=0.5)
    assert res[(START, 1)] is None
    (ev,) = res[(MATE_IN_1, 1)]
    assert ev.mate_in == 1
    # and the pool keeps serving afterwards (a fresh engine is in place)
    res2 = pool.evaluate_batch([(MATE_IN_1, 8, 1)])
    (ev2,) = res2[(MATE_IN_1, 1)]
    assert ev2.mate_in == 1


def test_params_hash_stable():
    assert params_hash({"depth": 16, "multipv": 3}) == params_hash(
        {"multipv": 3, "depth": 16})
    assert params_hash({"depth": 16}) != params_hash({"depth": 15})
