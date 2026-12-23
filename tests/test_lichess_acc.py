"""Lichess accuracy: goldens ported from lila's AccuracyPercentTest.scala
(modules/analyse/src/test). compute(cps) mirrors lila's test helper:
prepend the 15cp initial eval (evals.legacyInitial) and aggregate white-start.
"""
import pytest

from chessstats.lichess_acc import game_accuracy, move_accuracy, win_percent


def compute(cps):
    return game_accuracy([(cp, None) for cp in ([15.0] + list(cps))])


def compute_black(cps):
    return game_accuracy([(cp, None) for cp in ([15.0] + list(cps))],
                         start_white=False)


def fill20(cp):
    return [cp] * 20


class TestWinPercent:
    def test_symmetric_at_zero(self):
        assert win_percent(0) == pytest.approx(50.0)

    def test_monotonic_and_saturating(self):
        assert win_percent(100) > win_percent(50) > win_percent(0)
        # cp ceiling ±1000 (scalachess Eval.Cp.CEILING)
        assert win_percent(2000) == pytest.approx(win_percent(1000))
        assert win_percent(-3000) == pytest.approx(win_percent(-1000))

    def test_mate_saturates_at_ceiling_with_sign(self):
        assert win_percent(None, 3) == pytest.approx(win_percent(1000))
        assert win_percent(None, -5) == pytest.approx(win_percent(-1000))

    def test_curve_point(self):
        # known point of the 0.00368208 logistic
        assert win_percent(100) == pytest.approx(59.1027, abs=1e-3)


class TestMoveAccuracy:
    def test_no_loss_is_100(self):
        assert move_accuracy(50, 60) == 100.0
        assert move_accuracy(50, 50) == 100.0

    def test_curve_fit_points(self):
        # lila fit points: ~42 at 20% loss, ~5 at 60% loss (in-code comment)
        assert move_accuracy(60, 60) == 100.0
        assert move_accuracy(70, 50) == pytest.approx(41.0, abs=1)
        assert move_accuracy(80, 20) == pytest.approx(5.4, abs=1)

    def test_clamped_at_zero(self):
        assert move_accuracy(90, 0) == 0.0


class TestLilaGoldens:
    """Tolerances exactly as in AccuracyPercentTest.scala."""

    def test_perfect_game_both_100(self):
        acc = compute([15, 15])
        assert acc["white"] == pytest.approx(100, abs=1)
        assert acc["black"] == pytest.approx(100, abs=1)

    def test_two_rook_up_losses_white_low(self):
        acc = compute([-900, -900])
        assert acc["white"] == pytest.approx(10, abs=5)
        assert acc["black"] == pytest.approx(100, abs=1)

    def test_white_free_rook_black_blunder(self):
        acc = compute([15, 900])
        assert acc["white"] == pytest.approx(100, abs=1)
        assert acc["black"] == pytest.approx(10, abs=5)

    def test_mate_losses_both_low(self):
        acc = compute([-900, 0])
        assert acc["white"] == pytest.approx(10, abs=5)
        assert acc["black"] == pytest.approx(10, abs=5)

    def test_20_moves_one_white_blunder(self):
        acc = compute(fill20(15) + [-900])
        assert acc["white"] == pytest.approx(50, abs=5)
        assert acc["black"] == pytest.approx(100, abs=1)

    def test_5_moves_lose_queen_both_76(self):
        acc = compute([-50, 15] * 5)
        assert acc["white"] == pytest.approx(76, abs=8)
        assert acc["black"] == pytest.approx(76, abs=8)

    def test_50_moves_lose_queen_white_76(self):
        acc = compute([-50, 15] * 50)
        assert acc["white"] == pytest.approx(76, abs=8)
        assert acc["black"] == pytest.approx(76, abs=8)

    def test_50_moves_lose_rook_white_54(self):
        acc = compute([-135, 15] * 50)
        assert acc["white"] == pytest.approx(54, abs=8)
        assert acc["black"] == pytest.approx(54, abs=8)

    def test_50_moves_lose_bishop_white_20(self):
        acc = compute([-435, 15] * 50)
        assert acc["white"] == pytest.approx(20, abs=8)
        assert acc["black"] == pytest.approx(20, abs=8)

    def test_black_starts_lose_queen(self):
        # black to move first: [900,900] white-POV = black gives up a rook
        acc = compute_black([900, 900])
        assert acc["white"] == pytest.approx(100, abs=1)
        assert acc["black"] == pytest.approx(10, abs=5)

    def test_black_starts_free_rook_white_blunder(self):
        acc = compute_black([15, -900])
        assert acc["white"] == pytest.approx(10, abs=5)
        assert acc["black"] == pytest.approx(100, abs=1)

    def test_black_starts_mate_losses(self):
        acc = compute_black([900, 0])
        assert acc["white"] == pytest.approx(10, abs=5)
        assert acc["black"] == pytest.approx(10, abs=5)

    def test_short_game_is_none(self):
        acc = game_accuracy([(15, None), (15, None)])
        assert acc == {"white": None, "black": None}

    def test_missing_evals_are_skipped_not_nan(self):
        # window size 2 here: only the pairs touching the missing position
        # are dropped; the blunder pair before the gap still counts, no None
        # ever leaks into the means
        acc = game_accuracy([(15, None), (-900, None), (None, None),
                             (15, None), (-900, None)])
        assert acc["white"] is not None and acc["white"] < 20
        assert acc["black"] == pytest.approx(100.0)


def test_one_color_with_no_valid_pairs_is_skipped():
    # pair 0 (white) and pair 1 (black) have missing evals; pair 2 (white)
    # is valid -> black has no items and is skipped
    acc = game_accuracy([(15.0, None), (None, None), (15.0, None),
                         (20.0, None)])
    assert acc["white"] is not None
    assert acc["black"] is None


def test_weight_none_skips_pair_with_missing_window_value():
    # long enough for a 3-value sliding window; the missing eval sits between
    # the pair endpoints (so prev/nxt exist but the window weight is None)
    seq = [(15.0, None)] * 31
    seq[2] = (None, None)
    acc = game_accuracy(seq)
    assert acc["white"] is not None and acc["black"] is not None


def test_recompute_writes_accuracy_and_skips_incomplete(tmp_path):
    from chessstats.db import open_db
    from chessstats.lichess_acc import recompute
    conn = open_db(tmp_path / "acc.db")
    conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,started_utc,status)"
                 " VALUES (1,'stockfish','{}','h',0,'complete')")
    conn.execute("INSERT INTO player(id,name,kind) VALUES (1,'me','self')")
    fens = ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -")
    for pid, fen in enumerate(fens, 1):
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (?,?,?,0,32)", (pid, fen, pid))
    for gid in (1, 2):
        conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                     "start_utc,result) VALUES (?,'t',?,'rapid',0,'white')",
                     (gid, f"g{gid}"))
        conn.execute("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,"
                     "to_sq,played_position_id,next_position_id)"
                     " VALUES (?,?,0,'e4','e2e4','p','e2','e4',1,2)",
                     (gid, gid))
    conn.execute("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,"
                 "to_sq,played_position_id,next_position_id)"
                 " VALUES (3,1,1,'e5','e7e5','p','e7','e5',2,3)")
    conn.execute("INSERT INTO analysis_state(game_id,eval_run_id,status,updated_utc)"
                 " VALUES (1,1,'complete',0)")       # game 2 has none -> skipped
    conn.execute("INSERT INTO evaluation(position_id,eval_run_id,multipv,cp,"
                 "depth) VALUES (1,1,1,15,16),(2,1,1,25,16),(3,1,1,-10,16)")
    conn.commit()
    assert recompute(conn, [1, 2]) == 1             # explicit ids
    row = conn.execute("SELECT white, black FROM game_lichess_accuracy"
                       " WHERE game_id=1").fetchone()
    assert row["white"] is not None and row["black"] is not None
    assert recompute(conn) == 1                     # None -> all complete games
