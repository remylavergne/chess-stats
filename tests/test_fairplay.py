"""Unit tests for the fair-play scoring internals: rating-band reference,
platform-bot clock suppression, and the score gates. Pure functions, no DB."""
from chessstats.fairplay import (BAND_ELO, MIN_BAND_SLOTS, _band_ref, _is_bot,
                                 _offender_groups, _score, _slot_stats)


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


def _mk_moves(clock_ms_list, time_class):
    """Synthetic slot moves; acc/perfect fields inert (wc_before=None) so the
    clock-spend branch is what gets exercised."""
    return [{"clock_ms": v, "time_class": time_class, "wc_before": None,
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