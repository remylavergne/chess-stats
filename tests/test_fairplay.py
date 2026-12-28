"""Unit tests for the fair-play scoring internals: rating-band reference,
platform-bot clock suppression, and the score gates. Pure functions, no DB."""
import pytest

from chessstats.fairplay import (BAND_ELO, MIN_BAND_SLOTS, _attach_maia,
                                 _band_ref, _is_bot, _level, _offender_groups,
                                 _PROFILES, _score, _slot_stats, _spearman,
                                 _suspicion_side)


def _global_ref(cv, burst, share=0.0, rho=None, top3=None):
    return {"acc": [], "perfect": [], "cv": cv, "burst": burst,
            "rho": rho or [], "top3": top3 or [],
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
    # these synthetic slots carry no cv/burst/top3 -> the thin signal arrays
    # keep the global reference; perfect_share is copied too
    assert ref["cv"] is g["cv"] and ref["burst"] is g["burst"]
    assert ref["top3"] is g["top3"] and ref["rho"] is g["rho"]
    assert ref["perfect_share"] == 0.25


def _band_stats(entries):
    """entries: (rating, acc, perfect, cv, burst, top3) -> slot dicts."""
    return {(i, "white"): {"rating": r, "midgame_acc": a, "perfect_rate": p,
                           "clock_cv": cv, "burst": b, "top3_share": t}
            for i, (r, a, p, cv, b, t) in enumerate(entries)}


def _tc_stats(entries):
    """entries: (rating, acc, perfect, time_class) -> slot dicts."""
    return {(i, "white"): {"rating": r, "midgame_acc": a, "perfect_rate": p,
                           "time_class": tc}
            for i, (r, a, p, tc) in enumerate(entries)}


def test_band_ref_stratifies_by_time_class_when_thick():
    g = _global_ref([0.5, 1.0], [0, 1])
    rapid = [(1000, 80.0, 0.5, "rapid")] * MIN_BAND_SLOTS
    blitz = [(1000, 90.0, 0.8, "blitz")] * MIN_BAND_SLOTS
    stats = _tc_stats(rapid + blitz)
    rref, rdesc = _band_ref(stats, 1000, g, "rapid")
    assert rdesc["slots"] == MIN_BAND_SLOTS
    assert set(rref["acc"]) == {80.0}
    bref, bdesc = _band_ref(stats, 1000, g, "blitz")
    assert bdesc["slots"] == MIN_BAND_SLOTS
    assert set(bref["acc"]) == {90.0}
    # without a time class the mixed band is kept (80 + 90)
    mref, mdesc = _band_ref(stats, 1000, g)
    assert mdesc["slots"] == 2 * MIN_BAND_SLOTS
    assert set(mref["acc"]) == {80.0, 90.0}
    # a thin cadence falls back to the mixed band, never the global pool
    thin = _tc_stats(rapid[: MIN_BAND_SLOTS - 1] + blitz)
    fref, fdesc = _band_ref(thin, 1000, g, "rapid")
    assert fdesc is not None
    assert fdesc["slots"] == 2 * MIN_BAND_SLOTS - 1
    assert set(fref["acc"]) == {80.0, 90.0}


def test_compute_self_check_counts_reference_slots_only():
    from chessstats import fairplay
    low = [(1000, 70.0, 0.5, "rapid")] * 95
    high = [(1000, 95.0, 0.95, "rapid")] * 5
    stats = _tc_stats(low + high)
    for i, s in enumerate(stats.values()):
        s.update({"is_reference": True, "clock_cv": None, "burst": 0,
                  "timing_rho": None, "top3_share": None})
    # a non-reference slot and a reference slot with no data are ignored /
    # counted unknown respectively
    stats[(900, "white")] = {"midgame_acc": 99.0, "perfect_rate": 1.0,
                             "clock_cv": 0.1, "burst": 1,
                             "timing_rho": None, "top3_share": None,
                             "rating": 2000, "time_class": "rapid",
                             "is_reference": False}
    stats[(901, "white")] = {"midgame_acc": None, "perfect_rate": None,
                             "clock_cv": None, "burst": 0,
                             "timing_rho": None, "top3_share": None,
                             "rating": 1000, "time_class": "rapid",
                             "is_reference": True}
    ref = fairplay._ref([s for s in stats.values() if s])
    out = fairplay._compute_self_check(stats, ref)
    assert out["slots"] == 101
    assert out["judgeable"] == 100
    assert out["unknown"] == 1
    assert out["clear"] == 95 and out["non_clear"] == 5
    assert out["watch"] == 5 and out["suspicious"] == 0
    assert out["share"] == 0.05


def test_reference_self_check_caches_and_invalidation(monkeypatch):
    from chessstats import fairplay
    calls = {"n": 0}
    stats = {(1, "white"): {"midgame_acc": None, "clock_cv": None,
                            "rating": 1000, "is_reference": True}}
    monkeypatch.setattr(fairplay, "_ref_stats",
                        lambda conn, policy: (stats, {
                            "acc": [], "perfect": [], "cv": [], "burst": [],
                            "rho": [], "top3": [], "perfect_share": 0.0,
                            "n_slots": 1}))
    monkeypatch.setattr(fairplay, "_compute_self_check",
                        lambda st, ref: calls.__setitem__("n", calls["n"] + 1)
                        or {"slots": 0})
    fairplay.invalidate_level_cache()
    fairplay.reference_self_check(None)
    fairplay.reference_self_check(None)
    assert calls["n"] == 1
    fairplay.invalidate_level_cache()
    fairplay.reference_self_check(None)
    assert calls["n"] == 2


def test_band_ref_bands_clock_burst_and_top3():
    """The rating-sensitive shape signals follow the band too: in-band
    high-Elo slots (slow clock, bursts, engine lines) must not be compared
    against the low-Elo-leaning global pool. timing_vs_difficulty is
    rating-neutral and stays global."""
    g = _global_ref([0.6], [0], rho=[0.0], top3=[0.2])
    inb = [(1000, 80.0, 0.5, 1.2, 5, 0.6)] * MIN_BAND_SLOTS
    out = [(400, 60.0, 0.3, 0.7, 0, 0.2)] * MIN_BAND_SLOTS
    ref, desc = _band_ref(_band_stats(inb + out), 1000, g)
    assert desc is not None
    assert ref["cv"] == [1.2] * MIN_BAND_SLOTS      # banded, not global
    assert ref["burst"] == [5] * MIN_BAND_SLOTS
    assert ref["top3"] == [0.6] * MIN_BAND_SLOTS
    assert ref["rho"] is g["rho"]                    # rating-neutral: global


def test_band_ref_thin_shape_arrays_keep_global_per_signal():
    g = _global_ref([0.6], [0, 1], rho=[0.0], top3=[0.2])
    # acc/perfect fill the band, but only 3 slots carry cv/burst/top3
    entries = ([(1000, 80.0, 0.5, 1.2, 5, 0.6)] * 3
               + [(1000, 80.0, 0.5, None, None, None)] * (MIN_BAND_SLOTS - 3))
    ref, desc = _band_ref(_band_stats(entries), 1000, g)
    assert desc is not None
    assert ref["cv"] is g["cv"] and ref["burst"] is g["burst"]
    assert ref["top3"] is g["top3"]


def test_score_burst_uses_the_rating_band_not_the_global_pool():
    """A 2200 opponent with burst 4 is at the global 95th percentile (the
    pool leans low-Elo) but ordinary for 2200: the banded reference must
    not flag it."""
    g = _global_ref([0.6], [0] * 19 + [10], rho=[0.0], top3=[0.5])
    entries = ([(2200, 70.0, 0.6, 1.0, 2, 0.5)] * 37
               + [(2200, 70.0, 0.6, 1.0, 6, 0.5)] * 3)
    bref, bdesc = _band_ref(_band_stats(entries), 2200, g)
    st = {"midgame_acc": None, "perfect_rate": None, "clock_cv": None,
          "burst": 4, "timing_rho": None, "top3_share": None, "rating": 2200}
    _, sig_g = _score(st, g, band_ok=True)          # global: 4 = p95 -> mild
    assert next(s for s in sig_g if s["key"] == "fast_perfect_burst")["verdict"] == "mild"
    pts_b, sig_b = _score(st, bref, band_ok=bdesc is not None)
    assert next(s for s in sig_b if s["key"] == "fast_perfect_burst")["verdict"] == "normal"
    assert pts_b == 0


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


def test_band_ref_memo_is_per_band_and_dropped_on_invalidation():
    """The rating-index + band memo speeds up the repeated per-game lookups
    (~1.1k per fair-play pass) and must never serve a band across a
    reference invalidation."""
    from chessstats import fairplay
    fairplay.invalidate_level_cache()
    g = _global_ref([0.5, 1.0], [0, 1], share=0.25)
    stats = _stats([(1000, 80.0, 0.5)] * 50 + [(2000, 95.0, 0.9)] * 60)
    a, da = _band_ref(stats, 1000, g)
    b, db = _band_ref(stats, 1000, g)
    assert a is b and da is db                       # served from the memo
    assert da == {"center": 1000, "width": BAND_ELO, "slots": 50}
    assert a["acc"] == [80.0] * 50                   # out-of-band dropped
    # another rating gets its own band, no cross-talk
    d, dd = _band_ref(stats, 2000, g)
    assert dd["slots"] == 60 and d["acc"] == [95.0] * 60
    fairplay.invalidate_level_cache()
    assert fairplay._BAND_CACHE == {} and fairplay._BAND_INDEX == {}
    c, dc = _band_ref(stats, 1000, g)
    assert c is not a and dc == da and c["acc"] == a["acc"]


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


def test_spearman_monotonic_ties_and_degenerate():
    assert _spearman([1, 2, 3, 4], [10, 20, 30, 40]) == 1.0
    assert _spearman([1, 2, 3, 4], [40, 30, 20, 10]) == -1.0
    # ties get average ranks: identical sequences -> perfect rho
    assert _spearman([1, 2, 2, 3], [5, 7, 7, 9]) == 1.0
    assert _spearman([1, 2, 3], [1, 2]) is None        # length mismatch
    assert _spearman([1], [1]) is None                 # fewer than 3 points
    assert _spearman([5, 5, 5], [1, 2, 3]) is None     # constant side


def _bot_moves(margins, spends, wc_losses, ucis=None, pvs=None):
    """Synthetic daily-class slot: clock_ms IS the spend; contested midgame.
    cp1=100 / cp2=100-margin so the difficulty margin is `margins[i]`."""
    n = len(spends)
    return [{"time_class": "daily", "clock_ms": s, "wc_before": 0.5,
             "wc_after": 0.4, "wc_loss": wc_losses[i], "is_only_move": False,
             "piece_count": 20, "uci": (ucis or [None] * n)[i],
             "cp1": 100, "cp2": 100 - margins[i], "mate1": None, "mate2": None,
             "pv1": (pvs or [None] * n)[i], "pv2": None, "pv3": None}
            for i, s in enumerate(spends)]


def test_slot_stats_timing_rho_human_vs_bot():
    margins = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
               110, 120, 130, 140, 150, 160]
    human = _bot_moves(margins, [1000 * (i + 1) for i in range(16)],
                       [0.01] * 16)
    # humanized bot: random-looking delays uncorrelated with difficulty
    bot = _bot_moves(margins,
                     [3000, 1000, 5000, 2000, 4000, 1500, 6000, 2500,
                      3500, 1200, 4500, 2200, 5500, 2800, 3800, 1800],
                     [0.01] * 16)
    st_h, st_b = _slot_stats(human), _slot_stats(bot)
    assert st_h["timing_rho"] == 1.0          # spend tracks difficulty
    assert st_b["timing_rho"] is not None
    assert st_b["timing_rho"] < 0.5           # delay ignores difficulty


def test_slot_stats_top3_share_and_minimums():
    # 10 non-perfect contested moves, 8 of them engine top-3 heads
    ucis = [f"e{i}e4" for i in range(10)]
    pvs = [f"e{i}e4 d7d5" if i < 8 else "c7c5" for i in range(10)]
    st = _slot_stats(_bot_moves([20] * 10, [5000] * 10, [0.05] * 10,
                                ucis, pvs))
    assert st["top3_share"] == 0.8
    # 7 non-perfect moves: below MIN_DEVIATIONS -> None
    st2 = _slot_stats(_bot_moves([20] * 7, [5000] * 7, [0.05] * 7,
                                 ucis[:7], pvs[:7]))
    assert st2["top3_share"] is None


def _bot_shape_ref():
    return {"acc": [50.0, 60.0, 70.0], "perfect": [0.1, 0.2, 0.3],
            "cv": [0.5, 0.6, 0.7, 0.8], "burst": [0, 1, 2, 3],
            "rho": [0.3, 0.4, 0.5, 0.6, 0.7],
            "top3": [0.0, 0.1, 0.2, 0.3, 0.4],
            "perfect_share": 0.0}


def _engine_slot(**over):
    st = {"midgame_acc": None, "perfect_rate": 0.99, "clock_cv": 0.6,
          "burst": 0, "is_bot": False,
          "timing_rho": 0.02, "top3_share": 0.75}
    st.update(over)
    return st


def test_bot_shape_signals_need_quality_gate():
    # perfect_rate 0.99 vs [0.1, 0.2, 0.3] -> p100 -> gate open:
    # rho 0.02 below the whole pool -> pr 100 -> strong (+2);
    # top3 0.75 above the whole pool -> p100 -> strong (+2)
    pts, signals = _score(_engine_slot(), _bot_shape_ref())
    keys = {s["key"]: s for s in signals}
    assert "timing_vs_difficulty" in keys and "engine_line_deviation" in keys
    assert keys["timing_vs_difficulty"]["verdict"] == "strong"
    assert keys["engine_line_deviation"]["verdict"] == "strong"
    assert pts >= 4
    # same shape, quality BELOW the gate -> bot-shape signals never added
    pts2, signals2 = _score(_engine_slot(perfect_rate=0.3, midgame_acc=60.0),
                            _bot_shape_ref())
    keys2 = {s["key"] for s in signals2}
    assert "timing_vs_difficulty" not in keys2
    assert "engine_line_deviation" not in keys2


def test_bot_shape_signals_skip_empty_pools():
    ref = _bot_shape_ref()
    ref["rho"], ref["top3"] = [], []
    _, signals = _score(_engine_slot(), ref)   # gate open, pools empty
    keys = {s["key"] for s in signals}
    assert "timing_vs_difficulty" not in keys
    assert "engine_line_deviation" not in keys


def _obs(gid, source, username, level, rating=None):
    return {"game_id": gid, "source": source, "username": username,
            "rating": rating, "level": level}


def test_offender_groups_needs_min_games_flags():
    rows = [_obs(1, "chesscom", "x", "watch"),
            _obs(2, "chesscom", "x", "clear"),
            _obs(3, "chesscom", "y", "watch"),
            _obs(4, "chesscom", "y", "watch")]
    out = _offender_groups(rows, min_games=2)
    assert [o["username"] for o in out] == ["y"]      # x flagged once only
    assert out[0]["flagged"] == 2 and out[0]["games"] == 2


def test_offender_groups_min_games_one_includes_single_flag():
    rows = [_obs(1, "chesscom", "x", "watch"),
            _obs(2, "chesscom", "y", "clear")]
    assert [o["username"] for o in _offender_groups(rows, min_games=1)] == ["x"]


def test_offender_groups_worst_level_orders_first():
    rows = [_obs(1, "chesscom", "low", "watch"),
            _obs(2, "chesscom", "low", "watch"),
            _obs(3, "chesscom", "high", "highly_suspicious"),
            _obs(4, "chesscom", "high", "suspicious")]
    out = _offender_groups(rows, min_games=2)
    assert [o["username"] for o in out] == ["high", "low"]
    assert out[0]["worst_level"] == "highly_suspicious"
    assert out[1]["worst_level"] == "watch"


def test_offender_groups_then_sorts_by_flag_count():
    rows = [_obs(1, "chesscom", "aaa", "watch"), _obs(2, "chesscom", "aaa", "watch"),
            _obs(3, "lichess", "bbb", "watch"), _obs(4, "lichess", "bbb", "watch"),
            _obs(5, "lichess", "bbb", "watch")]
    out = _offender_groups(rows, min_games=2)
    assert [o["username"] for o in out] == ["bbb", "aaa"]   # 3 flags beats 2


def test_offender_groups_excludes_bots_and_blank_handles():
    rows = [_obs(1, "lichess", "lichess AI level 3", "watch"),
            _obs(2, "lichess", "lichess AI level 3", "watch"),
            _obs(3, "chesscom", "", "watch"),
            _obs(4, "chesscom", None, "watch"),
            _obs(5, "chesscom", "   ", "watch"),
            _obs(6, "chesscom", "human", "watch"),
            _obs(7, "chesscom", "human", "watch")]
    assert [o["username"] for o in _offender_groups(rows, min_games=2)] == ["human"]


def test_offender_groups_clear_and_unknown_never_flag():
    rows = [_obs(1, "chesscom", "x", "clear"),
            _obs(2, "chesscom", "x", "unknown"),
            _obs(3, "chesscom", "x", "clear")]
    assert _offender_groups(rows, min_games=1) == []


def test_offender_groups_identity_is_source_plus_username():
    rows = [_obs(1, "chesscom", "same", "watch"), _obs(2, "chesscom", "same", "watch"),
            _obs(3, "lichess", "same", "watch"), _obs(4, "lichess", "same", "watch")]
    out = _offender_groups(rows, min_games=2)
    assert len(out) == 2
    assert {o["source"] for o in out} == {"chesscom", "lichess"}


def test_offender_groups_username_is_case_sensitive():
    # UNIQUE(source, source_username) is case-sensitive: Bob and bob are two keys
    rows = [_obs(1, "chesscom", "Bob", "watch"), _obs(2, "chesscom", "bob", "watch")]
    assert _offender_groups(rows, min_games=2) == []


def test_offender_groups_latest_rating_wins():
    rows = [_obs(1, "chesscom", "x", "watch", rating=1500),
            _obs(2, "chesscom", "x", "watch", rating=1600),
            _obs(3, "chesscom", "x", "watch", rating=None)]
    assert _offender_groups(rows, min_games=2)[0]["rating"] == 1600


def test_offender_groups_game_ids_are_sorted():
    rows = [_obs(5, "chesscom", "x", "watch"), _obs(2, "chesscom", "x", "watch"),
            _obs(9, "chesscom", "x", "watch")]
    assert _offender_groups(rows, min_games=2)[0]["game_ids"] == [2, 5, 9]


def _mk_moves(clock_ms_list, time_class, time_control=None):
    """Synthetic slot moves; acc/perfect fields inert (wc_before=None) so the
    clock-spend branch is what gets exercised."""
    return [{"clock_ms": v, "time_class": time_class,
             "time_control": time_control, "wc_before": None,
             "wc_after": None, "wc_loss": None, "piece_count": 20,
             "is_only_move": False} for v in clock_ms_list]


def test_slot_stats_daily_spent_is_raw_clock_ms():
    # daily: chess.com reports per-move ELAPSED time in clock_ms, so the
    # spend IS clock_ms (no countdown derivation).
    vals = [82000, 5800, 166000, 43600, 63300, 9700, 571000, 12000,
            95000, 30000, 78000, 41000, 60000, 22000, 51000, 15000]
    st = _slot_stats(_mk_moves(vals, "daily"))
    assert st["clock_moves"] == len(vals)
    # cv must equal the raw spread, not a countdown artifact
    import statistics
    assert abs(st["clock_cv"] - statistics.pstdev(vals) / statistics.mean(vals)) < 1e-9


def test_slot_stats_daily_linear_clock_is_not_flagged_flat():
    # Regression for the false flat_clock flag: a linearly DECREASING clock_ms
    # is perfectly flat (cv~0) under the countdown formula, but daily clock_ms
    # is variable elapsed time, so the raw spread must show through.
    vals = list(range(600000, 600000 - 16 * 10000, -10000))
    st = _slot_stats(_mk_moves(vals, "daily"))
    assert st["clock_moves"] == 16
    assert st["clock_cv"] > 0.05          # variable, not robotic-flat


def test_slot_stats_daily_skips_non_positive_clock():
    # daily clock_ms of 0/None (e.g. first move, unknown elapsed) is skipped.
    vals = [0, 5000, None, 7000, 9000, 11000, 13000, 15000, 17000, 19000,
            21000, 23000, 25000, 27000, 29000, 31000, 33000]
    st = _slot_stats(_mk_moves(vals, "daily"))
    assert st["clock_moves"] == 15        # 0 and None dropped (17 -> 15)


def test_slot_stats_rapid_countdown_formula_unchanged():
    # rapid/blitz: clock_ms is the REMAINING clock (countdown); spend is
    # derived (prev + inc - cur) EXACTLY as before the daily fix. A linear
    # 10s/move countdown -> constant spend (flat) and the first move skipped.
    vals = list(range(600000, 600000 - 17 * 10000, -10000))   # 17 moves
    st = _slot_stats(_mk_moves(vals, "rapid"))
    assert st["clock_moves"] == 16        # 17 moves, first skipped -> 16 spent
    assert st["clock_cv"] == 0.0          # constant 10000ms spend -> flat
    moves = _mk_moves(vals, "rapid")
    _slot_stats(moves)
    assert moves[0].get("spent_ms") is None
    assert all(moves[i]["spent_ms"] == 10000 for i in range(1, 17))
    assert moves[1]["spent_ms"] != moves[1]["clock_ms"]   # derived, not raw


def test_slot_stats_increment_zero_think_and_varied_spends():
    """Regression: the increment was added twice (prev = clock + inc then
    + inc again), and inferred from max positive jump instead of the time
    control. With `600+10`, instant moves spend 0 (not 10s); with `300+5`,
    each derived spend matches the real elapsed time."""
    zero = list(range(600000, 600000 + 17 * 10000, 10000))
    moves = _mk_moves(zero, "rapid", "600+10")
    st = _slot_stats(moves)
    assert st["clock_moves"] == 16
    assert all(m.get("spent_ms") == 0 for m in moves[1:])

    spends = [300, 700, 2500, 900, 1200, 4000, 800, 1500, 2000, 600,
              3000, 1000, 500, 2500, 700, 900]
    c = 300000
    clocks = [c]
    for s in spends:
        c = c + 5000 - s
        clocks.append(c)
    moves2 = _mk_moves(clocks, "rapid", "300+5")
    st2 = _slot_stats(moves2)
    assert st2["clock_moves"] == 16
    assert [m.get("spent_ms") for m in moves2[1:]] == spends


def test_slot_stats_increment_fallback_single_add_without_header():
    """Rows without a parseable time_control still use the max-jump estimate,
    but only add it once (prev_clock + inc - cur_clock)."""
    zero = list(range(600000, 600000 + 17 * 10000, 10000))
    moves = _mk_moves(zero, "rapid", None)
    st = _slot_stats(moves)
    assert st["clock_moves"] == 16
    assert all(m.get("spent_ms") == 0 for m in moves[1:])


def _plaus_ref():
    """A reference carrying a low-Elo plausibility ceiling (acc 50, perf 0.5)."""
    return {"acc": [], "perfect": [], "cv": [0.5], "burst": [0, 1],
            "rho": [], "top3": [], "perfect_share": 0.0, "n_slots": 0,
            "low_ceiling_acc": 50.0, "low_ceiling_perfect": 0.5}


def _plaus_slot(rating, acc, perf):
    return {"midgame_acc": acc, "perfect_rate": perf, "clock_cv": None,
            "burst": 0, "is_bot": False, "timing_rho": None,
            "top3_share": None, "rating": rating}


def test_rating_plausibility_strong_when_both_over_ceiling():
    # rating 400 (< PLAUS_RATING_MAX), acc 70 > 50 AND perfect 0.9 > 0.5
    _, signals = _score(_plaus_slot(400, 70.0, 0.9), _plaus_ref(), band_ok=False)
    k = {s["key"]: s for s in signals}
    assert "rating_plausibility" in k
    assert k["rating_plausibility"]["verdict"] == "strong"
    assert k["rating_plausibility"]["ceiling_acc"] == 50.0
    assert k["rating_plausibility"]["ceiling_perfect"] == 0.5


def test_rating_plausibility_mild_when_only_acc_over():
    _, signals = _score(_plaus_slot(400, 70.0, 0.3), _plaus_ref(), band_ok=False)
    k = {s["key"]: s for s in signals}
    assert k["rating_plausibility"]["verdict"] == "mild"


def test_rating_plausibility_absent_when_under_ceiling():
    _, signals = _score(_plaus_slot(400, 40.0, 0.3), _plaus_ref(), band_ok=False)
    assert "rating_plausibility" not in {s["key"] for s in signals}


def test_rating_plausibility_absent_for_high_rating():
    # rating >= PLAUS_RATING_MAX (600): the absolute anchor never applies
    _, signals = _score(_plaus_slot(800, 95.0, 0.99), _plaus_ref(), band_ok=False)
    assert "rating_plausibility" not in {s["key"] for s in signals}


def test_rating_plausibility_uses_whichever_ceiling_exists():
    # acc ceiling missing, perfect ceiling present -> perfect-driven still fires
    ref = _plaus_ref()
    ref["low_ceiling_acc"] = None
    _, signals = _score(_plaus_slot(400, None, 0.9), ref, band_ok=False)
    k = {s["key"]: s for s in signals}
    assert k["rating_plausibility"]["verdict"] == "mild"
    assert k["rating_plausibility"]["ceiling_acc"] is None


def test_thin_band_skips_band_quality_and_bot_shape():
    # band_ok=False (thin peer band / unknown rating): no band-relative quality
    # signals and no bot-shape gate — clock/burst/plausibility still apply.
    ref = {"acc": [40.0, 45.0, 50.0], "perfect": [0.1, 0.2, 0.3],
           "cv": [0.5], "burst": [1, 2, 3], "rho": [], "top3": [],
           "perfect_share": 0.0, "n_slots": 3}
    st = {"midgame_acc": 95.0, "perfect_rate": 0.99, "clock_cv": None,
          "burst": 0, "is_bot": False, "timing_rho": 0.02, "top3_share": 0.9,
          "rating": 1200}
    _, signals = _score(st, ref, band_ok=False)
    keys = {s["key"] for s in signals}
    assert "midgame_accuracy" not in keys
    assert "perfect_rate" not in keys
    assert "timing_vs_difficulty" not in keys
    assert "engine_line_deviation" not in keys
    # sanity: with band_ok=True the same data does fire the quality signals
    _, signals2 = _score(st, ref, band_ok=True)
    keys2 = {s["key"] for s in signals2}
    assert "midgame_accuracy" in keys2 and "perfect_rate" in keys2


def test_loose_profile_flags_what_strict_calls_normal():
    # acc 50 sits at p92 of the pool: strict midgame_accuracy (95,99) -> normal;
    # loose (90,95) -> mild. Same data, different verdict.
    ref = {"acc": [10.0] * 23 + [90.0, 95.0], "perfect": [], "cv": [0.5],
           "burst": [0, 1], "rho": [], "top3": [], "perfect_share": 0.0,
           "n_slots": 25}
    st = {"midgame_acc": 50.0, "perfect_rate": None, "clock_cv": None,
          "burst": 0, "is_bot": False, "timing_rho": None,
          "top3_share": None, "rating": None}
    pts_s, sig_s = _score(st, ref, profile=_PROFILES["strict"])
    pts_l, sig_l = _score(st, ref, profile=_PROFILES["loose"])
    ks = {s["key"]: s for s in sig_s}
    kl = {s["key"]: s for s in sig_l}
    assert ks["midgame_accuracy"]["verdict"] == "normal"
    assert kl["midgame_accuracy"]["verdict"] == "mild"
    assert pts_s == 0 and pts_l == 1


def test_level_uses_profile_thresholds():
    # strict levels (5,3,1) vs loose (4,2,1); default is strict. Signals are
    # passed when known: a non-clear verdict needs quality evidence.
    q_strong = [{"key": "midgame_accuracy", "verdict": "strong"}]
    q_mild = [{"key": "midgame_accuracy", "verdict": "mild"}]
    q_mild2 = [{"key": "midgame_accuracy", "verdict": "mild"},
               {"key": "perfect_rate", "verdict": "mild"}]
    assert _level(2, _PROFILES["strict"], q_strong) == "watch"       # 2 < 3
    assert _level(2, _PROFILES["loose"], q_strong + q_mild) == "suspicious"
    assert _level(4, _PROFILES["strict"], q_strong + q_mild2) == "suspicious"
    assert _level(4, _PROFILES["loose"],
                  q_strong + q_strong) == "highly_suspicious"
    assert _level(3, None, q_strong + q_mild) == "suspicious"
    # legacy/no-signal callers still use the point thresholds
    assert _level(3) == "suspicious"


def test_timing_only_outliers_do_not_raise_a_verdict():
    # Regressions from the user's real games (700 / 677 / 353): a single mild
    # flat-clock or fast-burst outlier scored `watch`; two timing-only signals
    # could even reach `suspicious` in the loose pass. They stay clear.
    flat = {"key": "flat_clock", "verdict": "mild"}
    burst = {"key": "fast_perfect_burst", "verdict": "mild"}
    strong_flat = {"key": "flat_clock", "verdict": "strong"}
    strong_burst = {"key": "fast_perfect_burst", "verdict": "strong"}
    assert _level(1, _PROFILES["strict"], [flat]) == "clear"
    assert _level(1, _PROFILES["loose"], [strong_flat]) == "clear"
    assert _level(4, _PROFILES["strict"], [strong_flat, strong_burst]) == "clear"
    assert _level(4, _PROFILES["loose"], [strong_flat, strong_burst]) == "clear"
    # maia mild + burst mild (game 677 own side): quality points = 1 -> clear
    maia_mild = {"key": "maia_agreement", "verdict": "mild"}
    assert _level(2, _PROFILES["strict"], [maia_mild, burst]) == "clear"
    # loose pass turns both into strong (quality points = 2) -> still clear,
    # loose needs 3 quality points.
    assert _level(4, _PROFILES["loose"],
                  [{"key": "maia_agreement", "verdict": "strong"},
                   strong_burst]) == "clear"


def test_quality_evidence_unlocks_watch():
    acc_mild = {"key": "midgame_accuracy", "verdict": "mild"}
    perf_mild = {"key": "perfect_rate", "verdict": "mild"}
    maia_strong = {"key": "maia_agreement", "verdict": "strong"}
    # two mild quality signals -> strict watch
    assert _level(2, _PROFILES["strict"], [acc_mild, perf_mild]) == "watch"
    # one strong quality signal (ATLAS-blue shape) -> strict watch
    assert _level(2, _PROFILES["strict"], [maia_strong]) == "watch"
    # quality mild + timing strong -> raw score 3 but only 1 quality point:
    # strict needs 2 quality points -> clear; adding a second quality mild
    # crosses the quality bar and the score bar.
    assert _level(3, _PROFILES["strict"],
                  [acc_mild, {"key": "fast_perfect_burst",
                              "verdict": "strong"}]) == "clear"
    assert _level(3, _PROFILES["strict"],
                  [acc_mild, perf_mild,
                   {"key": "fast_perfect_burst",
                    "verdict": "strong"}]) == "suspicious"


def _patch_scoring(monkeypatch):
    """Swap _ref_stats/_worst for fakes and hand back (module, call counter).
    Exercises the levels_dual cache plumbing with no DB: the counter counts
    reference passes, so a cache hit is a pass that never happens."""
    from chessstats import fairplay
    calls = {"ref": 0}

    def fake_ref(conn, policy):
        calls["ref"] += 1
        return {}, {}

    def fake_worst(stats, game_id, self_color, ref, profile=None):
        return ("suspicious", "black", 3)

    monkeypatch.setattr(fairplay, "_ref_stats", fake_ref)
    monkeypatch.setattr(fairplay, "_worst", fake_worst)
    return fairplay, calls


def test_levels_dual_caches_verdicts_and_skips_reference_pass(monkeypatch):
    fairplay, calls = _patch_scoring(monkeypatch)
    fairplay.invalidate_level_cache()
    colors = {1: "white", 2: "black"}
    r1 = fairplay.levels_dual(None, [1, 2], colors, "cache_policy")
    assert r1 == {1: {"strict": "suspicious", "loose": "suspicious"},
                  2: {"strict": "suspicious", "loose": "suspicious"}}
    assert calls["ref"] == 1                       # cold: one reference pass
    r2 = fairplay.levels_dual(None, [1, 2], colors, "cache_policy")
    assert r2 == r1                                # same verdicts...
    assert calls["ref"] == 1                       # ...no second pass
    # a game not yet cached forces a fresh pass for the misses only
    r3 = fairplay.levels_dual(None, [1, 2, 3], {**colors, 3: "white"},
                              "cache_policy")
    assert calls["ref"] == 2
    assert r3[3] == {"strict": "suspicious", "loose": "suspicious"}
    fairplay.invalidate_level_cache()


def test_invalidate_level_cache_forces_recompute(monkeypatch):
    fairplay, calls = _patch_scoring(monkeypatch)
    fairplay.invalidate_level_cache()
    fairplay.levels_dual(None, [7], {7: "white"}, "cache_policy")
    assert calls["ref"] == 1                       # cold
    fairplay.levels_dual(None, [7], {7: "white"}, "cache_policy")
    assert calls["ref"] == 1                       # warm: served from cache
    fairplay.invalidate_level_cache()
    fairplay.levels_dual(None, [7], {7: "white"}, "cache_policy")
    assert calls["ref"] == 2                       # cleared -> recompute
    fairplay.invalidate_level_cache()


def test_prewarm_warms_self_color_keys(monkeypatch):
    """prewarm_levels must warm the cache under each account's REAL self color
    (the exact key /games?account= asks for); a self_color=None prewarm would
    silently never hit. Minimal in-memory DB + the patched no-DB scoring."""
    import sqlite3
    fairplay, calls = _patch_scoring(monkeypatch)
    fairplay.invalidate_level_cache()
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE account (self_player_id INTEGER)")
    conn.execute("CREATE TABLE game_player "
                 "(game_id INTEGER, player_id INTEGER, color TEXT)")
    conn.execute("CREATE TABLE analysis_state (game_id INTEGER, status TEXT)")
    conn.execute("INSERT INTO account VALUES (1)")
    conn.execute("INSERT INTO game_player VALUES (10, 1, 'white')")
    conn.execute("INSERT INTO analysis_state VALUES (10, 'complete')")
    fairplay.prewarm_levels(conn, "test_policy")
    assert calls["ref"] == 1                        # prewarm: one pass
    r = fairplay.levels_dual(conn, [10], {10: "white"}, "test_policy")
    assert calls["ref"] == 1                        # /games-style: cache hit
    assert r[10] == {"strict": "suspicious", "loose": "suspicious"}
    r2 = fairplay.levels_dual(conn, [10], {10: "black"}, "test_policy")
    assert calls["ref"] == 2                        # other color = new key
    fairplay.invalidate_level_cache()
    conn.close()


def test_slot_stats_maia_top1_rate():
    ucis = [f"a{i:02d}" for i in range(24)]
    moves = _bot_moves([10] * 24, [5000] * 24, [0.05] * 24, ucis=ucis)
    for i, m in enumerate(moves):
        m["maia_top1"] = m["uci"] if i < 12 else "zz99"
    st = _slot_stats(moves)
    assert st["maia_top1_rate"] == 0.5
    # fewer than MIN_MAIA_MOVES predictions -> no rate (signal skipped)
    for m in moves[:4]:
        m["maia_top1"] = None
    assert _slot_stats(moves)["maia_top1_rate"] is None


def test_maia_agreement_signal_scores_on_band_tail():
    ref = dict(_score_ref())
    ref["maia"] = [0.1] * 19 + [0.9]   # 20 values: 0.5 -> p95 (mild)
    st = {"midgame_acc": None, "perfect_rate": None, "maia_top1_rate": 0.5,
          "clock_cv": None, "burst": 0}
    pts, signals = _score(st, ref)
    sig = next(s for s in signals if s["key"] == "maia_agreement")
    assert sig["verdict"] == "mild" and sig["percentile"] == 95
    assert pts == 1
    st["maia_top1_rate"] = 0.95
    pts2, signals2 = _score(st, ref)
    sig2 = next(s for s in signals2 if s["key"] == "maia_agreement")
    assert sig2["verdict"] == "strong"
    assert pts2 == 2


def test_maia_agreement_skipped_without_reference():
    st = {"midgame_acc": None, "perfect_rate": None, "maia_top1_rate": 1.0,
          "clock_cv": None, "burst": 0}
    pts, signals = _score(st, _score_ref())   # no 'maia' array in this ref
    assert "maia_agreement" not in {s["key"] for s in signals}
    assert pts == 0


def test_attach_maia_uses_slot_rating_pair():
    import sqlite3
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE maia_move (position_id INTEGER, self_elo INTEGER,"
                 " oppo_elo INTEGER, top1_uci TEXT)")
    conn.execute("CREATE TABLE game_player (game_id INTEGER, color TEXT,"
                 " rating INTEGER)")
    conn.execute("INSERT INTO maia_move VALUES (7, 400, 450, 'e2e4')")
    conn.execute("INSERT INTO maia_move VALUES (7, 450, 400, 'd2d4')")
    conn.execute("INSERT INTO game_player VALUES (1, 'white', 400)")
    conn.execute("INSERT INTO game_player VALUES (1, 'black', 450)")
    slots = {(1, "white"): [{"pid": 7, "uci": "e2e4"}],
             (1, "black"): [{"pid": 7, "uci": "d2d4"}]}
    _attach_maia(conn, slots)
    assert slots[(1, "white")][0]["maia_top1"] == "e2e4"
    assert slots[(1, "black")][0]["maia_top1"] == "d2d4"
    conn.close()

def test_attach_maia_empty_and_missing_table():
    import sqlite3
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    _attach_maia(conn, {})
    slots = {(1, "white"): [{"pid": 7, "uci": "e2e4"}]}
    _attach_maia(conn, slots)             # no maia_move table -> OperationalError
    assert "maia_top1" not in slots[(1, "white")][0]
    conn.close()


def _ref_for_suspicion():
    return {"acc": [50.0, 60.0, 70.0], "perfect": [0.1, 0.2, 0.3],
            "cv": [0.5, 0.8], "burst": [0, 1], "rho": [0.1, 0.2],
            "top3": [0.2, 0.4], "perfect_share": 0.0, "n_slots": 3}


def test_suspicion_side_prefers_known_clear_over_unknown_both_orders():
    """An ownerless game with one empty side must not depend on color order:
    known clear (0 points) beats unknown (None)."""
    ref = _ref_for_suspicion()
    stats = {(1, "black"): {"midgame_acc": 50.0, "perfect_rate": 0.1,
                            "clock_cv": 0.8, "burst": 0, "timing_rho": 0.2,
                            "top3_share": 0.2, "rating": 1000}}
    for colors in (["white", "black"], ["black", "white"]):
        out = _suspicion_side(stats, ref, 1, colors, _PROFILES["strict"])
        assert out["side"] == "black"
        assert out["level"] == "clear" and out["score"] == 0


def test_suspicion_side_and_decorate_branches(monkeypatch):
    from chessstats import fairplay
    ref = _ref_for_suspicion()
    # no slot at all
    bad = fairplay._suspicion_side({}, ref, 1, ["white", "black"],
                                   fairplay._PROFILES["strict"])
    assert bad["level"] == "unknown"
    assert bad["reason"] == "no labeled moves for this side"
    # insufficient slot
    stats = {(1, "white"): {"midgame_acc": None, "clock_cv": None,
                            "rating": 1000},
             (1, "black"): {"midgame_acc": 90.0, "perfect_rate": 0.8,
                            "clock_cv": 0.5, "burst": 2, "timing_rho": 0.1,
                            "top3_share": 0.5, "rating": 1000}}
    monkeypatch.setattr(fairplay, "_band_ref",
                        lambda stats, rating, ref, time_class=None: (ref, None))
    monkeypatch.setattr(
        fairplay, "_score",
        lambda *a, **k: (3, [{"key": "midgame_accuracy",
                              "verdict": "strong"}]))
    side = fairplay._suspicion_side(stats, ref, 1, ["white"],
                                    fairplay._PROFILES["strict"])
    assert side["level"] == "unknown" and side["reason"] == "insufficient data"
    both = fairplay._suspicion_side(stats, ref, 1, ["white", "black"],
                                    fairplay._PROFILES["strict"])
    assert both["side"] == "black" and both["level"] == "suspicious"
    # _decorate with no candidate (best None) and empty reference arrays
    empty_ref = {"acc": [], "perfect": [], "cv": [], "burst": [], "rho": [],
                 "top3": [], "perfect_share": 0.0, "n_slots": 0}
    out = fairplay._decorate(None, empty_ref, 9, "p")
    assert out["level"] == "unknown" and out["side"] is None
    assert out["reference"] == {"slots": 0, "acc_p95": None, "acc_p99": None,
                                "cv_p02": None, "band": None}
    assert out["game_id"] == 9 and out["policy"] == "p"


def test_levels_suspicion_and_dual_with_fakes(tmp_path, monkeypatch):
    from chessstats import fairplay
    from chessstats.db import open_db
    conn = open_db(tmp_path / "fp.db")
    try:
        conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                     "start_utc,result) VALUES (1,'t','g1','rapid',0,'white')")
        conn.commit()
        ref = _ref_for_suspicion()
        monkeypatch.setattr(fairplay, "_ref_stats",
                            lambda conn, policy: ({}, ref))
        assert fairplay.levels(conn, [1, 2], {1: "white"}, "p") == {
            1: "unknown", 2: "unknown"}
        with pytest.raises(LookupError):
            fairplay.suspicion(conn, 99)
        with pytest.raises(LookupError):
            fairplay.suspicion_dual(conn, 99)
        stats = {(1, "black"): {"midgame_acc": 90.0, "perfect_rate": 0.8,
                                "clock_cv": 0.5, "burst": 2, "timing_rho": 0.1,
                                "top3_share": 0.5, "rating": 1000}}
        monkeypatch.setattr(fairplay, "_ref_stats",
                            lambda conn, policy: (stats, ref))
        one = fairplay.suspicion(conn, 1, self_color="white", profile="loose")
        assert one["side"] == "black" and one["game_id"] == 1
        both = fairplay.suspicion_dual(conn, 1, self_color="white")
        assert set(both) == {"strict", "loose"}
        assert both["strict"]["game_id"] == 1
    finally:
        conn.close()


def _fp_db(tmp_path):
    from chessstats.db import open_db
    conn = open_db(tmp_path / "fpobs.db")
    conn.execute("INSERT INTO player(id,name,kind,source,source_username)"
                 " VALUES (1,'me','self','chesscom','me')")
    conn.execute("INSERT INTO player(id,name,kind,source,source_username)"
                 " VALUES (2,'opp','opponent','chesscom','opp')")
    conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                 "start_utc,result) VALUES (1,'chesscom','g1','rapid',1000,"
                 "'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
                 " VALUES (1,1,'white',1500),(1,2,'black',1600)")
    conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,"
                 "started_utc,status) VALUES (1,'stockfish','{}','h',0,"
                 "'complete')")
    conn.execute("INSERT INTO analysis_state(game_id,eval_run_id,status,"
                 "updated_utc) VALUES (1,1,'complete',0)")
    conn.commit()
    return conn


def test_opponent_observations_and_repeat_offenders(tmp_path, monkeypatch):
    from chessstats import fairplay
    conn = _fp_db(tmp_path)
    try:
        obs = fairplay._opponent_observations(conn, 1)
        assert len(obs) == 1 and obs[0]["username"] == "opp"
        assert obs[0]["my_color"] == "white"

        monkeypatch.setattr(fairplay, "levels",
                            lambda conn, gids, sc, policy: {g: "watch"
                                                            for g in gids})
        offenders = fairplay.repeat_offenders(conn, 1, min_games=1)
        assert [o["username"] for o in offenders] == ["opp"]
        assert offenders[0]["flagged"] == 1

        conn.execute("DELETE FROM game_player WHERE player_id=1")
        conn.commit()
        assert fairplay.repeat_offenders(conn, 1) == []
    finally:
        conn.close()


def test_flagged_games_counts_summary_and_no_observations(tmp_path, monkeypatch):
    from chessstats import fairplay, reference
    conn = _fp_db(tmp_path)
    try:
        monkeypatch.setattr(reference, "pool_bands",
                            lambda conn, policy: {"bands": []})
        sentinel = {"slots": 3, "share": 0.01}
        monkeypatch.setattr(fairplay, "reference_self_check",
                            lambda conn, policy="chesscom_like_v2": sentinel)
        empty = fairplay.flagged_games(conn, 999)
        assert empty["flagged"] == [] and empty["reference_slots"] == 0
        assert empty["counts"]["clear"] == 0
        assert empty["reference_self_check"] == sentinel

        ref = _ref_for_suspicion()
        monkeypatch.setattr(fairplay, "_ref_stats",
                            lambda conn, policy: ({}, ref))
        monkeypatch.setattr(fairplay, "gameno", type(
            "G", (), {"numbering": staticmethod(lambda conn, pid: {1: 7})}))
        def fake_worst(stats, gid, sc, ref, profile=None):
            return ("suspicious", "black", 3)
        monkeypatch.setattr(fairplay, "_worst", fake_worst)
        def fake_side(stats, ref, gid, colors, profile):
            return {"side": "black", "level": "suspicious", "score": 3,
                    "signals": [], "reason": None, "_ref": ref,
                    "_band": None}
        monkeypatch.setattr(fairplay, "_suspicion_side", fake_side)
        full = fairplay.flagged_games(conn, 1)
        assert full["reference_self_check"] == sentinel
        assert full["counts"]["suspicious"] == 1
        assert full["flagged"][0]["game_id"] == 1
        assert full["flagged"][0]["my_game_no"] == 7
        assert full["flagged"][0]["level_loose"] == "suspicious"
        summary = fairplay.flagged_games(conn, 1, summary=True)
        assert summary["flagged"] == []
        assert summary["reference_self_check"] is None
        assert summary["counts"]["suspicious"] == 1
        assert summary["self_counts"]["unknown"] == 1
    finally:
        conn.close()


def test_self_suspicion_dual_scores_own_side(tmp_path, monkeypatch):
    from chessstats import fairplay
    conn = _fp_db(tmp_path)
    try:
        ref = _ref_for_suspicion()
        stats = {(1, "white"): {"midgame_acc": 90.0, "perfect_rate": 0.8,
                                "clock_cv": 0.5, "burst": 2, "timing_rho": 0.1,
                                "top3_share": 0.5, "rating": 1000}}
        monkeypatch.setattr(fairplay, "_ref_stats",
                            lambda c, p: (stats, ref))
        out = fairplay.self_suspicion_dual(conn, 1, "white")
        assert out["strict"]["side"] == "white"
        assert out["strict"]["level"] in ("clear", "watch", "suspicious",
                                          "highly_suspicious")
        out_other = fairplay.self_suspicion_dual(conn, 1, "black")
        assert out_other["strict"]["side"] == "black"
        assert out_other["strict"]["level"] == "unknown"
        none = fairplay.self_suspicion_dual(conn, 1, None)
        assert none["strict"]["side"] is None
        with pytest.raises(LookupError):
            fairplay.self_suspicion_dual(conn, 999, "white")
    finally:
        conn.close()


def test_flagged_games_self_counts(tmp_path, monkeypatch):
    from chessstats import fairplay, reference
    conn = _fp_db(tmp_path)
    try:
        monkeypatch.setattr(reference, "pool_bands",
                            lambda conn, policy: {"bands": []})
        ref = _ref_for_suspicion()
        monkeypatch.setattr(fairplay, "_ref_stats", lambda c, p: ({}, ref))
        monkeypatch.setattr(fairplay, "_worst",
                            lambda *a, **k: ("clear", "black", 0))
        monkeypatch.setattr(fairplay, "_worst_colors",
                            lambda *a, **k: ("watch", "white", 1))
        out = fairplay.flagged_games(conn, 1)
        assert out["counts"]["clear"] == 1
        assert out["self_counts"]["watch"] == 1
    finally:
        conn.close()


def test_move_evidence_flags_bursts_and_rating_pair(tmp_path):
    """Per-move evidence for the eval-chart overlay: only quality-window
    moves, flags for perfect/fast/maia/top3, spent from time_control, margins,
    and consecutive fast-perfect burst spans."""
    from chessstats.db import open_db
    from chessstats import fairplay
    conn = open_db(tmp_path / "evidence.db")
    try:
        conn.execute("INSERT INTO player(id,name,kind) VALUES "
                     "(1,'white','opponent'),(2,'black','opponent')")
        conn.execute("INSERT INTO game(id,source,source_game_id,rules,"
                     "time_class,time_control,start_utc,result) VALUES "
                     "(1,'chesscom','g1','chess','rapid','300+5',0,'white')")
        conn.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
                     " VALUES (1,1,'white',1500),(1,2,'black',1600)")
        conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,"
                     "started_utc,status) VALUES (1,'stockfish','{}','h',0,"
                     "'complete')")
        conn.execute("INSERT INTO label_policy(id,name,definition,"
                     "definition_hash,created_utc) VALUES "
                     "(1,'chesscom_like_v2','{}','ph',0)")
        # (ply, uci, clock_ms, wc_loss, piece_count, maia_top1 or None,
        #  pv moves for multipv 1/2/3, cp1/cp2)
        specs = [
            (0, "e2e4", 300000, 0.0, 20, "d2d4", ("e2e4", "d2d4", "g1f3"), 100, 40),
            (2, "g1f3", 301000, 0.0, 20, "g1f3", ("g1f3", "d2d4", "c2c4"), 120, 50),
            (4, "d2d4", 300500, 0.05, 20, "e2e4", ("g1f3", "d2d4", "c2c4"), 100, 80),
            (6, "c2c4", 304000, 0.0, 20, "e2e4", ("c2c4", "d2d4", "g1f3"), 100, 40),
            (8, "f2f4", 307500, 0.0, 20, "f2f4", ("f2f4", "d2d4", "g1f3"), 100, 40),
            (10, "h2h4", 307000, 0.10, 20, "e2e4", ("a2a3", "b2b3", "c2c3"), 100, 40),
            (12, "b2b3", 306000, 0.0, 30, None, ("b2b3", None, None), 100, 40),
        ]
        for idx, (ply, uci, clock, wcloss, pc, maia, pvs, cp1, cp2) in enumerate(specs):
            pid = idx + 1
            conn.execute("INSERT INTO position(id,fen,hash64,is_start,"
                         "piece_count) VALUES (?,?,?,0,?)",
                         (pid, f"fen-{pid}", pid, pc))
            cur = conn.execute(
                "INSERT INTO move(game_id,ply,san,uci,piece,from_sq,to_sq,"
                "clock_ms,played_position_id,next_position_id) "
                "VALUES (1,?,?,?,'p','e2','e4',?,?,?)",
                (ply, uci, uci, clock, pid, pid))
            conn.execute(
                "INSERT INTO move_label(move_id,eval_run_id,policy_id,label,"
                "cp_loss,wc_before,wc_after,wc_loss,is_only_move) "
                "VALUES (?,1,1,'good',?,0.5,?,?,0)",
                (cur.lastrowid, wcloss * 10, 0.5 - wcloss, wcloss))
            for mp, (pv, cp) in enumerate(zip(pvs, (cp1, cp2, 0)), 1):
                conn.execute(
                    "INSERT INTO evaluation(position_id,eval_run_id,multipv,"
                    "cp,depth,pv) VALUES (?,1,?,?,16,?)",
                    (pid, mp, cp, pv))
            if maia is not None:
                conn.execute(
                    "INSERT INTO maia_move(position_id,model,self_elo,"
                    "oppo_elo,top1_uci,created_utc) "
                    "VALUES (?,'maia3-5m',1500,1600,?,0)", (pid, maia))
                # wrong pair must not be chosen (mover rating comes first)
                conn.execute(
                    "INSERT INTO maia_move(position_id,model,self_elo,"
                    "oppo_elo,top1_uci,created_utc) "
                    "VALUES (?,'maia3-5m',1600,1500,'zz99',0)", (pid,))
        conn.commit()
        ev = fairplay.move_evidence(conn, 1, "white")
        assert ev["side"] == "white"
        by = {m["ply"]: m for m in ev["moves"]}
        assert set(by) == {0, 2, 4, 6, 8, 10}       # ply 12 is out of window
        assert by[2]["spent_ms"] == 4000
        assert by[2]["perfect"] and by[2]["maia_match"]
        assert not by[2]["fast_perfect"]
        assert by[2]["maia_top1"] == "g1f3" and by[2]["margin_cp"] == 70
        assert by[4]["perfect"] is False and by[4]["in_top3"] is True
        assert by[4]["spent_ms"] == 5500
        assert by[6]["fast_perfect"] and by[6]["spent_ms"] == 1500
        assert by[8]["fast_perfect"] and by[8]["maia_match"]
        assert by[10]["in_top3"] is False
        assert by[0]["spent_ms"] is None
        assert ev["burst_spans"] == [
            {"from_ply": 6, "to_ply": 8, "length": 2}]
        assert fairplay.move_evidence(conn, 1, None) is None
        assert fairplay.move_evidence(conn, 1, "white", "missing") is None
        assert fairplay.move_evidence(conn, 999, "white") == {
            "side": "white", "moves": [], "burst_spans": []}
    finally:
        conn.close()
