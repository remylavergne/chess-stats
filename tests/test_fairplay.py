"""Unit tests for the fair-play scoring internals: rating-band reference,
platform-bot clock suppression, and the score gates. Pure functions, no DB."""
from chessstats.fairplay import (BAND_ELO, MIN_BAND_SLOTS, _band_ref, _is_bot,
                                 _score)


def _global_ref(cv, burst, share=0.0):
    return {"acc": [], "perfect": [], "cv": cv, "burst": burst,
            "perfect_share": share, "n_slots": 0}


def _stats(slots):
    """slots: list of (rating, acc, perfect) -> {(i,'white'): stat}."""
    return {(i, "white"): {"rating": r, "midgame_acc": a, "perfect_rate": p}
            for i, (r, a, p) in enumerate(slots)}


def test_is_bot_matches_lichess_ai_levels():
    for n in ("lichess AI level 3", "Lichess AI Level 8", "lichess ai level 1"):
        assert _is_bot(n) is True


def test_is_bot_rejects_humans_with_ai_substring():
    for n in ("kokolaix", "MYAINI", "Faizan710", "Amanjain417", "AI_Expert99"):
        assert _is_bot(n) is False


def test_is_bot_rejects_partial_and_none():
    assert _is_bot("lichess AI") is False
    assert _is_bot("lichess AI level") is False
    assert _is_bot("lichess AI level abc") is False
    assert _is_bot(None) is False
    assert _is_bot("") is False


def test_band_ref_unknown_rating_falls_back_to_global():
    g = _global_ref([0.5], [0])
    ref, desc = _band_ref(_stats([(1000, 80.0, 0.5)]), None, g)
    assert ref is g and desc is None


def test_band_ref_thin_band_falls_back_to_global():
    g = _global_ref([0.5], [0])
    stats = _stats([(1000, 80.0, 0.5)] * (MIN_BAND_SLOTS - 1))
    ref, desc = _band_ref(stats, 1000, g)
    assert ref is g and desc is None


def test_band_ref_full_band_restricts_and_describes():
    g = _global_ref([0.5, 1.0], [0, 1], share=0.25)
    # 50 slots at 1000 (in band) + 20 at 2000 (out of band)
    stats = _stats([(1000, 80.0, 0.5)] * 50 + [(2000, 95.0, 0.9)] * 20)
    ref, desc = _band_ref(stats, 1000, g)
    assert desc == {"center": 1000, "width": BAND_ELO, "slots": 50}
    assert ref["n_slots"] == 50
    # acc/perfect restricted to the in-band slots only
    assert ref["acc"] == [80.0] * 50
    assert ref["perfect"] == [0.5] * 50
    # cv / burst / perfect_share are copied from the global reference
    assert ref["cv"] is g["cv"] and ref["burst"] is g["burst"]
    assert ref["perfect_share"] == 0.25


def test_band_ref_edge_is_inclusive_beyond_is_not():
    g = _global_ref([0.5], [0])
    edge = 1000 + BAND_ELO            # exactly at the edge -> in band
    beyond = edge + 1                 # one past the edge -> out
    stats = _stats([(1000, 80.0, 0.5)] * MIN_BAND_SLOTS
                   + [(edge, 82.0, 0.6)] * 5
                   + [(beyond, 99.0, 0.99)] * 5)
    ref, desc = _band_ref(stats, 1000, g)
    assert desc["slots"] == MIN_BAND_SLOTS + 5
    assert 82.0 in ref["acc"]         # edge slot included
    assert 99.0 not in ref["acc"]     # beyond slot excluded


def _score_ref():
    # cv spread so a near-zero cv ranks at the flat extreme (pc = 100)
    return {"acc": [50.0, 60.0, 70.0], "perfect": [0.1, 0.2, 0.3],
            "cv": [0.5, 0.6, 0.7, 0.8], "burst": [0, 1, 2, 3],
            "perfect_share": 0.0}


def _score_slot(is_bot):
    return {"midgame_acc": None, "perfect_rate": None,
            "clock_cv": 0.01, "burst": 0, "is_bot": is_bot}


def test_score_human_flat_clock_scores_strong():
    pts, signals = _score(_score_slot(False), _score_ref())
    keys = {s["key"] for s in signals}
    assert "flat_clock" in keys
    fc = next(s for s in signals if s["key"] == "flat_clock")
    assert fc["verdict"] == "strong" and fc["percentile"] == 100
    assert pts == 2


def test_score_bot_flat_clock_suppressed():
    pts, signals = _score(_score_slot(True), _score_ref())
    keys = {s["key"] for s in signals}
    assert "flat_clock" not in keys
    # only the (normal) burst signal remains; no clock points
    assert pts == 0