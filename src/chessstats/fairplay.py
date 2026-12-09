"""Fair-play suspicion: deterministic outlier scoring of one game's opponent,
referenced against the pool of all engine-verified slots analyzed in this DB.

Honest limits (mirrored in the payload): the engine config is depth-16 /
multipv-3 (Stockfish 19), so "perfect" means "matches the engine's top
line", not "impossible for a human"; a single game is a single sample;
there is no input telemetry. This is a suspicion signal, never an
accusation. D-19: pure numbers, no LLM.

Signals (gates are percentiles of the reference class, computed per report;
"contested" = win chance 0.1-0.9 BEFORE the move, gating every move signal:
in dead material — lost or won — any quiet move is "engine-perfect", so
quality stats there are noise). The accuracy/perfect reference is the
opponent's RATING BAND (+/- BAND_ELO Elo; the whole pool when the band is
too thin or the rating is unknown):
- midgame_accuracy : D-7 accuracy over contested non-forced moves, scored
  against the rating band (top of band = engine-level play at that rating)
- perfect_rate     : share of contested moves within 0.02 win-chance of the
  engine top choice; scored on the band tail (p95/p99)
- flat_clock       : per-move TIME SPENT CV (stdev/mean) at the LOW extreme
  -> robotic, position-independent time use. chess.com gives the REMAINING
  clock, so spend is derived (prev_own_clock + inc - cur_own_clock): CV on
  the remaining clock is meaningless (it shrinks just because a game is long).
  Known platform bots (lichess AI) are skipped: their clock is robotic by design
- fast_perfect_burst: longest run of consecutive <2.5s engine-perfect
  contested moves, scored on the pool percentile (p95 -> +1 mild, p99 -> +2
  strong; in practice 3+ / 4+ in a row). Prep looks like this too, so a
  burst is never decisive alone.
"""
from __future__ import annotations

import re
import sqlite3
import statistics

MIN_MOVES = 16           # qualifying midgame moves needed for a verdict
MIN_PERFECT_MOVES = 24   # perfect-rate needs a bigger sample to mean anything
DECISIVE_DIFF = 0.10     # contested window: 0.1 <= wc_before <= 0.9
BAND_ELO = 300            # +/- Elo window for the rating-banded reference
MIN_BAND_SLOTS = 40       # a thinner band falls back to the global pool

LEVELS = ("clear", "watch", "suspicious", "highly_suspicious")
CAVEATS = [
    "suspicion signal, not an accusation — no input telemetry, one game is one sample",
    "engine config depth-16/multipv-3 (Stockfish 19): 'perfect' = matches the top line, not 'inhuman'",
    "preparation and sandbagged ratings can look identical to assistance",
    "burst signal counts only moves in contested positions (win chance "
    "0.1-0.9 before the move): in dead endings every move is 'perfect'",
]


def _slot_stats(moves: list[dict]) -> dict | None:
    """Per-color-slot move stats; None if the slot is too short to judge."""
    # clock_ms is the REMAINING clock (chess.com [%clk]), not time spent:
    # spend per move = prev_own_clock + inc - cur_own_clock, with inc
    # (seconds added per move) recovered as the max positive clock jump
    # (spend >= 0 means a clock can rise by at most inc); first own move
    # is skipped (its spend needs the game's base time).
    inc = 0
    for a, b in zip(moves, moves[1:]):
        if a["clock_ms"] is not None and b["clock_ms"] is not None:
            inc = max(inc, b["clock_ms"] - a["clock_ms"])
    spent: list[int] = []
    prev = None
    for m in moves:
        if m["clock_ms"] is not None:
            if prev is not None:
                s = prev + inc - m["clock_ms"]
                if s >= 0:
                    m["spent_ms"] = s
                    spent.append(s)
            prev = m["clock_ms"] + inc
    contested = (lambda m: m["wc_before"] is not None
                 and DECISIVE_DIFF <= m["wc_before"] <= 1 - DECISIVE_DIFF)
    qual = [m for m in moves
            if contested(m) and m["piece_count"] < 28
            and not m["is_only_move"] and m["wc_loss"] is not None]
    acc = (100.0 * (1.0 - sum(min(1.5, 10.0 * max(0.0, m["wc_loss"]))
                              for m in qual) / len(qual))
           if len(qual) >= MIN_MOVES else None)
    perfect = (sum(1 for m in qual if m["wc_loss"] <= 0.02) / len(qual)
               if len(qual) >= MIN_PERFECT_MOVES else None)
    cv = (statistics.pstdev(spent) / statistics.mean(spent)
          if len(spent) >= MIN_MOVES and statistics.mean(spent) else None)
    run = cur = 0
    for m in moves:
        # a fast perfect move only means something when the position BEFORE
        # it was contested: in dead material every quiet move is
        # "engine-perfect" — both the lost shuffle (game 617) and the won
        # conversion finish are noise
        fast_perfect = (contested(m) and m["piece_count"] < 28
                        and not m["is_only_move"]
                        and m["wc_loss"] is not None
                        and m["wc_loss"] <= 0.02
                        and m.get("spent_ms") is not None
                        and m["spent_ms"] < 2500)
        cur = cur + 1 if fast_perfect else 0
        run = max(run, cur)
    return {"midgame_acc": acc, "perfect_rate": perfect, "clock_cv": cv,
            "burst": run, "qual_moves": len(qual), "clock_moves": len(spent)}


def _slots(conn: sqlite3.Connection, policy: str) -> dict[tuple[int, str], list[dict]]:
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not pol:
        raise KeyError(f"policy {policy!r} not found")
    out: dict[tuple[int, str], list[dict]] = {}
    for r in conn.execute(
        """SELECT m.game_id AS gid,
                  (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                      AS color,
                  pp.piece_count, m.clock_ms, ml.wc_loss, ml.is_only_move,
                  ml.wc_before, ml.wc_after
           FROM move m
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN position pp ON pp.id=m.played_position_id
           ORDER BY m.game_id, m.ply""", (pol["id"],)):
        out.setdefault((r["gid"], r["color"]), []).append(dict(r))
    return out


def _pct_rank(v: float, arr: list[float]) -> float:
    """percentile rank of v (0-100) in ascending arr."""
    return 100.0 * sum(1 for x in arr if x < v) / len(arr)


def _is_bot(name: str | None) -> bool:
    """lichess platform bots ("lichess AI level N") are not human opponents:
    their clock is robotic by construction, so flat_clock must not score them."""
    return bool(name and re.match(r"(?i)^lichess ai level \d+$", name.strip()))


def _band_ref(stats: dict, rating: int | None, global_ref: dict) -> tuple[dict, dict | None]:
    """acc/perfect percentiles restricted to slots within +/-BAND_ELO of
    `rating`; falls back to the global reference when the rating is unknown
    or the band is too thin to be honest. cv/burst stay global (they are not
    rating-sensitive). Returns (reference, band descriptor | None)."""
    if rating is None:
        return global_ref, None
    band = [s for s in stats.values()
            if s and s.get("rating") is not None
            and abs(s["rating"] - rating) <= BAND_ELO]
    band = [s for s in band if s]
    acc = sorted(s["midgame_acc"] for s in band if s["midgame_acc"] is not None)
    perfect = sorted(s["perfect_rate"] for s in band
                     if s["perfect_rate"] is not None)
    if len(acc) < MIN_BAND_SLOTS or len(perfect) < MIN_BAND_SLOTS:
        return global_ref, None
    return ({"acc": acc, "perfect": perfect,
             "cv": global_ref["cv"], "burst": global_ref["burst"],
             "perfect_share": global_ref["perfect_share"],
             "n_slots": len(band)},
            {"center": rating, "width": BAND_ELO, "slots": len(band)})


def _score(st: dict, ref: dict) -> tuple[int, list[dict]]:
    """points + per-signal detail; gates are the reference class's own tail."""
    signals, pts = [], 0
    def add(key, verdict, detail, points):
        nonlocal pts
        pts += points
        signals.append({"key": key, "verdict": verdict, **detail})
    if st["midgame_acc"] is not None:
        pa = _pct_rank(st["midgame_acc"], ref["acc"])
        p = 2 if pa >= 99 else 1 if pa >= 95 else 0
        add("midgame_accuracy", "mild" if p == 1 else "strong" if p else "normal",
            {"value": round(st["midgame_acc"], 1), "percentile": round(pa)}, p)
    if st["perfect_rate"] is not None:
        pp = _pct_rank(st["perfect_rate"], ref["perfect"])
        p = 2 if pp >= 99 else 1 if pp >= 95 else 0
        add("perfect_rate", "mild" if p == 1 else "strong" if p else "normal",
            {"value": round(st["perfect_rate"], 3), "percentile": round(pp),
             "pool_perfect_share": ref["perfect_share"]}, p)
    if st["clock_cv"] is not None and not st.get("is_bot"):
        pc = 100.0 - _pct_rank(st["clock_cv"], ref["cv"])  # low cv = flat = up
        p = 2 if pc >= 98 else 1 if pc >= 95 else 0
        add("flat_clock", "mild" if p == 1 else "strong" if p else "normal",
            {"value": round(st["clock_cv"], 2), "percentile": round(pc)}, p)
    pb = _pct_rank(st["burst"], ref["burst"])
    add("fast_perfect_burst", "strong" if pb >= 99 else "mild" if pb >= 95 else "normal",
        {"value": st["burst"], "percentile": round(pb)},
        2 if pb >= 99 else 1 if pb >= 95 else 0)
    return pts, signals


def _ref(ref_stats: list[dict]) -> dict:
    """Reference-class percentiles over all judgeable slots in the DB."""
    return {
        "acc": sorted(s["midgame_acc"] for s in ref_stats
                      if s["midgame_acc"] is not None),
        "cv": sorted(s["clock_cv"] for s in ref_stats
                     if s["clock_cv"] is not None),
        "perfect": sorted(s["perfect_rate"] for s in ref_stats
                          if s["perfect_rate"] is not None),
        "burst": sorted(s["burst"] for s in ref_stats if s is not None),
        "perfect_share": round(
            sum(1 for s in ref_stats if s and s["perfect_rate"] == 1.0)
            / max(1, sum(1 for s in ref_stats
                         if s and s["perfect_rate"] is not None)), 3),
        "n_slots": len(ref_stats),
    }


def _level(pts: int) -> str:
    return ("highly_suspicious" if pts >= 5 else
            "suspicious" if pts >= 3 else
            "watch" if pts >= 1 else "clear")


def _ref_stats(conn: sqlite3.Connection, policy: str):
    """All per-slot stats + the reference class, one DB pass. Each slot stat
    also carries the player's rating and a known-bot flag (for rating banding
    and for skipping platform bots' robotic clock)."""
    slots = _slots(conn, policy)
    stats = {k: _slot_stats(ms) for k, ms in slots.items()}
    meta = {(r["gid"], r["color"]): (r["rating"], _is_bot(r["name"]))
            for r in conn.execute(
                """SELECT gp.game_id AS gid, gp.color, gp.rating, p.name
                   FROM game_player gp JOIN player p ON p.id=gp.player_id""")}
    for k, s in stats.items():
        if s is not None:
            s["rating"], s["is_bot"] = meta.get(k, (None, False))
    return stats, _ref([s for s in stats.values() if s])


def _worst(stats: dict, game_id: int, self_color: str | None,
           ref: dict) -> tuple[str | None, str | None, int | None]:
    """(level, side, points) for the scariest non-self color of one game,
    each scored against its own rating band (global pool as fallback)."""
    colors = (["white", "black"] if self_color is None
              else [c for c in ("white", "black") if c != self_color])
    best_lvl, best_side, best_pts = None, None, None
    for color in colors:
        st = stats.get((game_id, color))
        if st is None or (st["midgame_acc"] is None and st["clock_cv"] is None):
            if best_lvl is None or best_lvl == "unknown":
                best_lvl, best_side, best_pts = "unknown", color, None
            continue
        band, _ = _band_ref(stats, st.get("rating"), ref)
        pts, _ = _score(st, band)
        if best_pts is None or pts > best_pts:
            best_lvl, best_side, best_pts = _level(pts), color, pts
    return best_lvl, best_side, best_pts


def levels(conn: sqlite3.Connection, game_ids: list[int],
           self_colors: dict[int, str | None] | None = None,
           policy: str = "chesscom_like_v2") -> dict[int, str]:
    """Opponent suspicion level for many games in ONE reference pass (list view)."""
    stats, ref = _ref_stats(conn, policy)
    out = {}
    for gid in game_ids:
        lvl, _, _ = _worst(stats, gid, (self_colors or {}).get(gid), ref)
        out[gid] = lvl or "unknown"
    return out


def suspicion(conn: sqlite3.Connection, game_id: int,
              self_color: str | None = None,
              policy: str = "chesscom_like_v2") -> dict:
    """Score the opponent's slot for one game against its rating band (the
    global pool when the band is thin or the rating is unknown). account picks
    which side is "self" (skipped); without it the worst side is reported.
    side=None + reason="insufficient data" when the slot is too short to
    judge honestly."""
    game = conn.execute("SELECT id FROM game WHERE id=?", (game_id,)).fetchone()
    if not game:
        raise LookupError(f"game {game_id} not found")
    stats, ref = _ref_stats(conn, policy)
    colors = (["white", "black"] if self_color is None
              else [c for c in ("white", "black") if c != self_color])
    best = None
    for color in colors:
        st = stats.get((game_id, color))
        if st is None:
            cand = {"side": color, "level": "unknown", "score": None,
                    "signals": [], "reason": "no labeled moves for this side",
                    "_ref": ref, "_band": None}
        elif st["midgame_acc"] is None and st["clock_cv"] is None:
            cand = {"side": color, "level": "unknown", "score": None,
                    "signals": [], "reason": "insufficient data",
                    "_ref": ref, "_band": None}
        else:
            band, bdesc = _band_ref(stats, st.get("rating"), ref)
            pts, signals = _score(st, band)
            cand = {"side": color, "level": _level(pts), "score": pts,
                    "signals": signals, "reason": None,
                    "_ref": band, "_band": bdesc}
        if best is None or (cand["score"] or 0) > (best["score"] or 0):
            best = cand
    if best is None:
        best = {"side": None, "level": "unknown", "score": None,
                "signals": [], "reason": "no players recorded for this game",
                "_ref": ref, "_band": None}
    uref, uband = best.pop("_ref"), best.pop("_band")
    best["reference"] = {"slots": uref["n_slots"],
                         "acc_p95": round(uref["acc"][int(0.95 * len(uref["acc"]))], 1)
                         if uref["acc"] else None,
                         "acc_p99": round(uref["acc"][int(0.99 * len(uref["acc"]))], 1)
                         if uref["acc"] else None,
                         "cv_p02": round(ref["cv"][int(0.02 * len(ref["cv"]))], 2)
                         if ref["cv"] else None,
                         "band": uband}
    best["caveats"] = CAVEATS
    best["game_id"] = game_id
    best["policy"] = policy
    return best
