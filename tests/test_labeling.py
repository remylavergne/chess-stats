"""Pure unit tests for the labeling policy (no engine, no DB)."""
import pytest

from chessstats.core.contracts import (
    AlternativeEval,
    Evaluation,
    MoveEvalContext,
)
from chessstats.labeling import (
    ChessComLikeV1,
    ChessComLikeV2,
    accuracy_from_losses,
    wc_from_cp,
)


def ev(cp=None, mate=None, pv=(), depth=16, found=None):
    return Evaluation(fen="x", cp=cp, mate_in=mate, depth=depth, nps=None,
                      pv_uci=list(pv), first_found_depth=found)


def ctx(*, before, after, played_uci, alternatives=(), found=None,
        is_sac=False, is_capture=False):
    return MoveEvalContext(
        fen="fen", san="Ne5", uci=played_uci,
        evaluation=before, played_eval=after,
        best_move_uci=(before.pv_uci[0] if before.pv_uci else None),
        best_move_san="Nf3",
        alternatives=list(alternatives), found_at_depth=found,
        is_sac=is_sac, is_capture=is_capture, gave_check=False, piece="N")


P = ChessComLikeV1()


def test_wc_logistic_and_mate():
    assert wc_from_cp(0, None) == 0.5
    assert 0.84 < wc_from_cp(300, None) < 0.86   # lichess-style 400-base logistic
    assert 0.14 < wc_from_cp(-300, None) < 0.16
    assert wc_from_cp(None, 2) == 0.999      # mover mates
    assert wc_from_cp(None, -1) == 0.001     # mover gets mated


def test_engine_best_is_best():
    lab = P.classify(ctx(before=ev(cp=50, pv=["e2e4", "e7e5"]),
                         after=ev(cp=-50),          # opponent POV flip inside
                         played_uci="e2e4"))
    assert lab.label == "best"
    assert lab.wc_loss == pytest.approx(0.0, abs=1e-9)


def test_big_loss_is_blunder_with_engine_best_in_reason():
    lab = P.classify(ctx(before=ev(cp=300, pv=["d4d5"]),
                         after=ev(cp=300),          # after flip: mover down 300
                         played_uci="a2a3"))
    assert lab.label == "blunder"
    assert lab.wc_loss > 0.3
    assert lab.reason["engine_best_uci"] == "d4d5"
    assert "a2a3" not in lab.reason["engine_line"]


def test_tiny_loss_non_best_is_excellent():
    lab = P.classify(ctx(before=ev(cp=10, pv=["e2e4"]),
                         after=ev(cp=-9),           # mover: 10 -> 9
                         played_uci="e2e3"))
    assert lab.label == "excellent"


def test_mistake_and_inaccuracy_bands():
    # mover wc loss ~0.20 -> mistake (0.15..0.30)
    lab = P.classify(ctx(before=ev(cp=150, pv=["e2e4"]),
                         after=ev(cp=-20), played_uci="b1c3"))
    assert lab.wc_loss > 0.15 and lab.label == "mistake"


def test_mate_scores_classify_from_mover_side():
    # mover had mate-in-2 available; played a idle move AFTER which the
    # opponent (STMe at next position) mates the mover: mate_in=+2 there.
    lab = P.classify(ctx(before=ev(mate=2, pv=["a1a8"]),
                         after=ev(mate=2), played_uci="g2g3"))
    assert lab.label == "blunder"     # gave a forced mate away


def test_brilliant_gate_needs_candidate_and_depth():
    deep = P.classify(ctx(before=ev(cp=0, pv=["d1h5"]),
                          after=ev(cp=0), played_uci="d1h5",
                          found=18, is_sac=True))
    assert deep.label == "brilliant"
    assert "depth 18" in deep.reason["brilliant_reason"]

    shallow = P.classify(ctx(before=ev(cp=0, pv=["d1h5"]),
                             after=ev(cp=0), played_uci="d1h5",
                             found=8, is_sac=True))
    assert shallow.label == "best"

    deep_not_cand = P.classify(ctx(before=ev(cp=0, pv=["d1h5"]),
                                   after=ev(cp=0), played_uci="d1h5",
                                   found=18, is_sac=False))
    assert deep_not_cand.label == "best"      # no sac, no only-move


def test_only_move_detection():
    alt = AlternativeEval(uci="a2a3", evaluation=ev(cp=-400))
    lab = P.classify(ctx(before=ev(cp=0, pv=["g1f3"]),
                         after=ev(cp=0), played_uci="g1f3",
                         alternatives=[alt]))
    assert lab.is_only_move is True
    # with a close alternative: not forced
    alt2 = AlternativeEval(uci="g2g3", evaluation=ev(cp=-5))
    lab2 = P.classify(ctx(before=ev(cp=0, pv=["g1f3"]),
                          after=ev(cp=0), played_uci="g1f3",
                          alternatives=[alt2]))
    assert lab2.is_only_move is False


def test_policy_hash_stable_and_nameable():
    assert ChessComLikeV1().policy_name == "chesscom_like_v1"
    assert isinstance(P.definition()["MISTAKE"], float)


# ------------------------------------------------------------- V2 policy

V2 = ChessComLikeV2()


def test_v2_flat_curve_and_bands():
    # k=1200 logistic is much flatter than lichess' k=400
    assert 0.57 < wc_from_cp(150, None, k=V2.WINCHANCE_K) < 0.58
    # after cp is the NEXT position's side-to-move (opponent): +180 means the
    # mover has gone 150 -> -180 (330 cp swing): ep loss ~0.157 -> mistake
    lab = V2.classify(ctx(before=ev(cp=150, pv=["e2e4"]),
                          after=ev(cp=180), played_uci="b1c3"))
    assert 0.10 < lab.wc_loss < 0.20 and lab.label == "mistake"
    # mover 70 -> -75 (~0.069): inaccuracy (0.05..0.10)
    lab = V2.classify(ctx(before=ev(cp=70, pv=["e2e4"]),
                          after=ev(cp=75), played_uci="b1c3"))
    assert 0.05 <= lab.wc_loss < 0.10 and lab.label == "inaccuracy"
    # mover 30 -> -50 (~0.038): good (0.02..0.05)
    lab = V2.classify(ctx(before=ev(cp=30, pv=["e2e4"]),
                          after=ev(cp=50), played_uci="b1c3"))
    assert 0.02 < lab.wc_loss <= 0.05 and lab.label == "good"
    # mover 300 -> -300 (~0.276): blunder (>=0.20)
    lab = V2.classify(ctx(before=ev(cp=300, pv=["e2e4"]),
                          after=ev(cp=300), played_uci="h2h3"))
    assert lab.wc_loss >= 0.20 and lab.label == "blunder"


def test_v2_brilliant_gates_are_sac_only():
    base = dict(before=ev(cp=0, pv=["d1h5"]), after=ev(cp=0),
                played_uci="d1h5", found=18)
    assert V2.classify(ctx(is_sac=True, **base)).label == "brilliant"
    # no sac -> best (the site moved only-move praise to 'Great', no slot)
    assert V2.classify(ctx(is_sac=False, **base)).label == "best"
    # depth no longer gates V2 brilliance (removed 2026-12-09): a shallow
    # find on an offered sac that holds is still brilliant
    assert V2.classify(ctx(is_sac=True, **{**base, "found": 1})).label == "brilliant"


def test_v2_brilliant_position_gates():
    # sacrifice INTO a bad position (wc_after < 0.40) -> best, not brilliant.
    # after cp is next-position STMe (opponent): +500 means opponent winning.
    lab = V2.classify(ctx(before=ev(cp=0, pv=["d1h5"]),
                          after=ev(cp=500),
                          played_uci="d1h5", found=18, is_sac=True))
    assert lab.label == "best"
    # already completely winning (wc_before >= 0.90) without it -> best
    lab = V2.classify(ctx(before=ev(cp=2000, pv=["d1h5"]),
                          after=ev(cp=-2000),
                          played_uci="d1h5", found=18, is_sac=True))
    assert lab.label == "best"


def test_v2_only_move_flag_survives_for_display():
    alt = AlternativeEval(uci="a2a3", evaluation=ev(cp=-400))
    lab = V2.classify(ctx(before=ev(cp=0, pv=["g1f3"]),
                          after=ev(cp=0), played_uci="g1f3",
                          alternatives=[alt]))
    assert lab.is_only_move is True and lab.label == "best"


def test_v2_reason_marks_best():
    lab = V2.classify(ctx(before=ev(cp=50, pv=["e2e4"]),
                          after=ev(cp=-50), played_uci="e2e4"))
    assert lab.label == "best" and lab.reason["is_best"] == 1
    lab = V2.classify(ctx(before=ev(cp=50, pv=["e2e4"]),
                          after=ev(cp=-50), played_uci="e2e3"))
    assert "is_best" not in lab.reason


def test_accuracy_model_matches_calibration_shape():
    # penalty = min(cap, 10*loss) per move; fitted cap 1.5
    assert accuracy_from_losses([0.0]) == pytest.approx(100.0)
    assert accuracy_from_losses([0.01, 0.02]) == pytest.approx(85.0)
    assert accuracy_from_losses([0.5]) == pytest.approx(-50.0)   # capped penalty
    assert accuracy_from_losses([]) == 0.0
