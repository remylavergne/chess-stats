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
