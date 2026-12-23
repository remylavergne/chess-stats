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


class _FakeProc:
    def __init__(self, out_lines, wait_raises=False, kill_raises=False):
        import io
        self.stdout = io.StringIO("".join(out_lines))
        self.stdin = io.StringIO()
        self.wait_raises = wait_raises
        self.kill_raises = kill_raises
        self.killed = False

    def wait(self, timeout=None):
        if self.wait_raises:
            raise RuntimeError("wait failed")
        return 0

    def kill(self):
        if self.kill_raises:
            raise RuntimeError("kill failed")
        self.killed = True


def test_process_handshake_evaluate_and_field(monkeypatch):
    from chessstats.engine import stockfish as sf
    lines = [
        "Stockfish 19 by test\n",
        "uciok\n",
        "readyok\n",
        "info depth 10 multipv 1 score cp 20 pv e2e4 e7e5\n",
        "info depth 12 multipv 1 score cp 30 nps 900 pv e2e4 e7e5\n",
        "info depth 10 multipv 2 score mate 3 pv d2d4\n",
        "bestmove e2e4 ponder e7e5\n",
    ]
    monkeypatch.setattr(sf.subprocess, "Popen",
                        lambda *a, **k: _FakeProc(lines))
    proc = sf.StockfishProcess("/fake", 16)
    assert proc.engine_name == "Stockfish 19 by test"
    assert proc.engine_version == proc.engine_name
    out = proc.evaluate("fen", 12, multipv=2)
    assert len(out) == 2
    first, second = out
    assert first.cp == 30 and first.depth == 12 and first.nps == 900
    assert first.pv_uci == ["e2e4", "e7e5"]
    assert first.first_found_depth == 10
    assert second.mate_in == 3 and second.pv_uci == ["d2d4"]
    assert sf._field(["depth", "x"], "depth") is None
    assert sf._field(["depth"], "depth") is None
    assert sf._field(["depth", "7"], "depth") == 7
    assert sf._field([], "depth") is None


def test_process_death_and_unsearchable_error(monkeypatch):
    from chessstats.engine import stockfish as sf
    # dies during the handshake
    monkeypatch.setattr(sf.subprocess, "Popen",
                        lambda *a, **k: _FakeProc([]))
    with pytest.raises(RuntimeError, match="process died"):
        sf.StockfishProcess("/fake", 16)
    # dies during evaluate
    monkeypatch.setattr(sf.subprocess, "Popen", lambda *a, **k: _FakeProc([
        "Stockfish 19 by test\n", "uciok\n", "readyok\n",
        "info depth 5 multipv 1 score cp 0 pv e2e4\n"]))
    proc = sf.StockfishProcess("/fake", 16)
    with pytest.raises(RuntimeError, match="process died"):
        proc.evaluate("fen", 5)
    # engine refuses a fairy FEN
    monkeypatch.setattr(sf.subprocess, "Popen", lambda *a, **k: _FakeProc([
        "Stockfish 19 by test\n", "uciok\n", "readyok\n",
        "info string CRITICAL ERROR: Unsupported position\n"]))
    proc2 = sf.StockfishProcess("/fake", 16)
    with pytest.raises(sf.UnsearchablePosition) as exc:
        proc2.evaluate("fairy", 5)
    assert exc.value.fen == "fairy"


def test_process_close_kills_on_wait_failure(monkeypatch):
    from chessstats.engine import stockfish as sf
    fake = _FakeProc(["Stockfish 19 by test\n", "uciok\n", "readyok\n"],
                     wait_raises=True)
    monkeypatch.setattr(sf.subprocess, "Popen", lambda *a, **k: fake)
    proc = sf.StockfishProcess("/fake", 16)
    proc.close()
    assert fake.killed is True


def test_respawn_swallows_close_error(monkeypatch):
    from chessstats.engine import stockfish as sf
    class Bad:
        def close(self):
            raise RuntimeError("boom")
    sentinel = object()
    monkeypatch.setattr(sf, "StockfishProcess", lambda *a, **k: sentinel)
    assert sf.StockfishPool._respawn(Bad(), "/fake", 16) is sentinel


class _Event:
    def __init__(self, values):
        self.values = iter(values)

    def wait(self, timeout):
        return next(self.values)


class _NullLock:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_watchdog_skips_finished_and_swallows_kill_errors(monkeypatch):
    import time as _time
    from chessstats.engine import stockfish as sf
    pool = object.__new__(sf.StockfishPool)
    pool._state_lock = _NullLock()
    pool._killed = {}
    pool._procs = {}
    pool._watch_stop = _Event([False, True])
    started = _time.monotonic() - 100

    # entry vanished before the re-check -> skipped (line 220)
    class Vanishing(dict):
        def get(self, key, default=None):
            return None
    pool._inflight = Vanishing({0: ("fen", started, 1.0)})
    pool._watchdog_loop()
    assert pool._killed == {}

    # kill raises -> swallowed; _killed records the fen
    pool._inflight = {0: ("fen", started, 1.0)}
    bad = _FakeProc([], kill_raises=True)
    pool._procs = {0: bad}
    pool._watch_stop = _Event([False, True])
    pool._watchdog_loop()
    assert pool._killed == {0: "fen"}


def test_pool_supports_only_chess():
    from chessstats.engine import stockfish as sf
    from chessstats.core.contracts import Rules
    pool = object.__new__(sf.StockfishPool)
    assert pool.supports(Rules.CHESS) is True
    assert pool.supports(Rules.CHESS960) is False


def test_worker_records_engine_failure_and_continues(monkeypatch):
    import queue
    import threading
    from chessstats.engine import stockfish as sf

    class FakeSP:
        def __init__(self, *a, **k):
            pass

        def evaluate(self, fen, depth, multipv):
            if fen == "boom":
                raise RuntimeError("crash")
            return ["ok"]

        def close(self):
            pass

    monkeypatch.setattr(sf, "StockfishProcess", FakeSP)
    pool = object.__new__(sf.StockfishPool)
    pool._q = queue.Queue()
    pool._state_lock = threading.Lock()
    pool._inflight = {}
    pool._procs = {}
    pool._killed = {}
    pool.path, pool.hash_mb = "/fake", 16
    sink = {}
    pool._q.put(("boom", 5, 1, sink, None))
    pool._q.put(("fine", 5, 1, sink, None))
    pool._q.put(None)
    t = threading.Thread(target=pool._worker, args=(0,))
    t.start()
    t.join(5)
    assert not t.is_alive()
    assert sink == {("boom", 1): None, ("fine", 1): ["ok"]}
