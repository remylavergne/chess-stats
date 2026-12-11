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

- timing_vs_difficulty (BOT-SHAPE, gated): Spearman rho between per-move
  time spent and position difficulty — the engine margin cp(top1)-cp(top2)
  of the labeled run's multipv evaluations. Humans slow down when the top
  choices are close; a humanized auto-bot's delay ignores difficulty
  (rho ~ 0). Scored on the LOW rho tail (p95 mild / p98 strong, inverted
  like flat_clock) and ONLY counted when engine-level quality already
  shows (midgame_accuracy or perfect_rate at p95+ of the reference) — a
  lone timing oddity on an ordinary human is not a fingerprint.
- engine_line_deviation (BOT-SHAPE, gated): share of non-perfect contested
  moves (wc_loss > 0.02) that are still one of the engine's top-3 choices
  (the played uci heads a multipv-1..3 pv of the same run). MultiPV-style
  "human-like" picks stay inside engine lines; human blunders leave them.
  Scored on the HIGH tail (p95 mild / p99 strong), same quality gate.
  Together the two carry Checkmate-style tools across their parameter
  extremes: at high depth without humanization the plain signals saturate;
  with humanized delays + MultiPV picks these two fire instead.
"""
from __future__ import annotations

import re
import sqlite3
import statistics

MIN_MOVES = 16           # qualifying midgame moves needed for a verdict
MIN_PERFECT_MOVES = 24   # perfect-rate needs a bigger sample to mean anything
MIN_DEVIATIONS = 8      # non-perfect moves needed for the deviation-shape signal
QUALITY_GATE_P = 95     # engine-level quality tail that unlocks bot-shape signals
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
    "bot-shape signals (timing_vs_difficulty, engine_line_deviation) only "
    "score on engine-level quality; a tuned low-depth bot with strong "
    "humanization can still blend in",
]


def _slot_stats(moves: list[dict]) -> dict | None:
    """Per-color-slot move stats; None if the slot is too short to judge."""
    # clock_ms semantics differ by time class:
    #  - real-time (rapid/blitz/classical): clock_ms is the REMAINING clock
    #    (chess.com [%clk] counts down), so spend per move =
    #    prev_own_clock + inc - cur_own_clock, with inc (seconds added per
    #    move) recovered as the max positive clock jump (spend >= 0 means a
    #    clock can rise by at most inc); first own move is skipped (its spend
    #    needs the game's base time).
    #  - daily (correspondence): there is NO running clock - chess.com reports
    #    per-move ELAPSED time in [%clk], so clock_ms IS the spend already.
    #    Feeding it to the countdown formula manufactures fake flatness (a
    #    false flat_clock flag); use clock_ms directly as spent instead.
    is_daily = bool(moves) and moves[0].get("time_class") == "daily"
    spent: list[int] = []
    if is_daily:
        for m in moves:
            if m["clock_ms"] is not None and m["clock_ms"] > 0:
                m["spent_ms"] = m["clock_ms"]
                spent.append(m["clock_ms"])
    else:
        inc = 0
        for a, b in zip(moves, moves[1:]):
            if a["clock_ms"] is not None and b["clock_ms"] is not None:
                inc = max(inc, b["clock_ms"] - a["clock_ms"])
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

    # bot-shape inputs: difficulty margin (cp top1 - cp top2, same labeled
    # run, no forced mate) and engine-line membership of the played move
    for m in moves:
        cp1, cp2 = m.get("cp1"), m.get("cp2")
        m["margin"] = (abs(cp1 - cp2)
                       if cp1 is not None and cp2 is not None
                       and m.get("mate1") is None and m.get("mate2") is None
                       else None)
        uci = m.get("uci")
        m["in_top3"] = bool(uci) and any(
            m.get(f"pv{i}") and m[f"pv{i}"].split()[0] == uci
            for i in (1, 2, 3))
    pairs = [(m["spent_ms"], m["margin"]) for m in qual
             if m.get("spent_ms") is not None and m["margin"] is not None]
    rho = (_spearman([p[0] for p in pairs], [p[1] for p in pairs])
           if len(pairs) >= MIN_MOVES else None)
    nonperf = [m for m in qual if m["wc_loss"] > 0.02]
    top3_share = (sum(1 for m in nonperf if m["in_top3"]) / len(nonperf)
                  if len(nonperf) >= MIN_DEVIATIONS else None)
    return {"midgame_acc": acc, "perfect_rate": perfect, "clock_cv": cv,
            "burst": run, "qual_moves": len(qual), "clock_moves": len(spent),
            "timing_rho": rho, "top3_share": top3_share}


def _slots(conn: sqlite3.Connection, policy: str) -> dict[tuple[int, str], list[dict]]:
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not pol:
        raise KeyError(f"policy {policy!r} not found")
    out: dict[tuple[int, str], list[dict]] = {}
    ev: dict[tuple[int, int, int], tuple] = {}
    for r in conn.execute(
            """SELECT position_id, eval_run_id, multipv, cp, mate_in, pv
               FROM evaluation
               WHERE eval_run_id IN (SELECT DISTINCT eval_run_id
                                     FROM move_label WHERE policy_id=?)""",
            (pol["id"],)):
        ev[(r["position_id"], r["eval_run_id"], r["multipv"])] = (
            r["cp"], r["mate_in"], r["pv"])
    for r in conn.execute(
            """SELECT m.game_id AS gid,
                      (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                          AS color,
                      pp.piece_count, m.clock_ms, ml.wc_loss, ml.is_only_move,
                      ml.wc_before, ml.wc_after, g.time_class,
                      m.uci, m.played_position_id AS pid, ml.eval_run_id AS run
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id AND g.rules='chess'
               JOIN position pp ON pp.id=m.played_position_id
               ORDER BY m.game_id, m.ply""", (pol["id"],)):
        d = dict(r)
        pid, run = d.pop("pid"), d.pop("run")
        for mp in (1, 2, 3):        # engine lines of the labeled run
            e = ev.get((pid, run, mp))
            d[f"cp{mp}"], d[f"mate{mp}"], d[f"pv{mp}"] = e if e else (None,) * 3
        out.setdefault((d["gid"], d["color"]), []).append(d)
    return out


def _pct_rank(v: float, arr: list[float]) -> float:
    """percentile rank of v (0-100) in ascending arr."""
    return 100.0 * sum(1 for x in arr if x < v) / len(arr)


def _spearman(xs: list, ys: list) -> float | None:
    """Spearman rho: Pearson on average ranks (ties handled); None when
    degenerate (fewer than 3 points, or a constant side)."""
    if len(xs) < 3 or len(xs) != len(ys):
        return None

    def ranks(v: list) -> list[float]:
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        i = 0
        while i < len(order):
            j = i
            while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
                j += 1
            avg = (i + j) / 2 + 1
            for k in range(i, j + 1):
                r[order[k]] = avg
            i = j + 1
        return r

    rx, ry = ranks(xs), ranks(ys)
    mx, my = statistics.mean(rx), statistics.mean(ry)
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    den = (sum((a - mx) ** 2 for a in rx)
           * sum((b - my) ** 2 for b in ry)) ** 0.5
    return num / den if den else None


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
             "rho": global_ref["rho"], "top3": global_ref["top3"],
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
    pa = (_pct_rank(st["midgame_acc"], ref["acc"])
          if st["midgame_acc"] is not None else None)
    if pa is not None:
        p = 2 if pa >= 99 else 1 if pa >= 95 else 0
        add("midgame_accuracy", "mild" if p == 1 else "strong" if p else "normal",
            {"value": round(st["midgame_acc"], 1), "percentile": round(pa)}, p)
    pp = (_pct_rank(st["perfect_rate"], ref["perfect"])
          if st["perfect_rate"] is not None else None)
    if pp is not None:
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
    # bot-shape signals: only on top of engine-level quality (either quality
    # signal at p95+) — a timing oddity or off-line deviation on its own is
    # not an assistance fingerprint
    if ((pa is not None and pa >= QUALITY_GATE_P)
            or (pp is not None and pp >= QUALITY_GATE_P)):
        if st.get("timing_rho") is not None and ref["rho"]:
            # timing outlier: flags the low-rho tail — time spent strongly
            # anti-correlates with the best-move gap (margin)
            pr = 100.0 - _pct_rank(st["timing_rho"], ref["rho"])
            p = 2 if pr >= 98 else 1 if pr >= 95 else 0
            add("timing_vs_difficulty",
                "mild" if p == 1 else "strong" if p else "normal",
                {"value": round(st["timing_rho"], 2), "percentile": round(pr)}, p)
        if st.get("top3_share") is not None and ref["top3"]:
            p3 = _pct_rank(st["top3_share"], ref["top3"])
            p = 2 if p3 >= 99 else 1 if p3 >= 95 else 0
            add("engine_line_deviation",
                "strong" if p == 2 else "mild" if p == 1 else "normal",
                {"value": round(st["top3_share"], 2), "percentile": round(p3)}, p)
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
        "rho": sorted(s["timing_rho"] for s in ref_stats
                      if s["timing_rho"] is not None),
        "top3": sorted(s["top3_share"] for s in ref_stats
                       if s["top3_share"] is not None),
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


# suspicion severity for the cross-game aggregation; "clear"/"unknown" are
# deliberately absent — they never mark an opponent as a suspect.
_SEVERITY = {"watch": 1, "suspicious": 2, "highly_suspicious": 3}


def _opponent_observations(conn: sqlite3.Connection, self_player_id: int) -> list:
    """One row per (analyzed game, opponent) among the games this self player
    appeared in: the opponent's site handle and rating, plus which side self
    played. Ordered oldest-game-first so callers keep the latest rating.
    Pure SQL — no engine scoring happens here."""
    return conn.execute(
        """SELECT g.id AS game_id, g.source AS source,
                  gp_self.color AS my_color,
                  p_opp.source_username AS username, gp_opp.rating AS rating
           FROM game g
           JOIN game_player gp_self ON gp_self.game_id = g.id
                AND gp_self.player_id = ?
           JOIN game_player gp_opp ON gp_opp.game_id = g.id
                AND gp_opp.color != gp_self.color
           JOIN player p_opp ON p_opp.id = gp_opp.player_id
           WHERE EXISTS (SELECT 1 FROM analysis_state s
                         WHERE s.game_id = g.id AND s.status = 'complete')
           ORDER BY g.start_utc""",
        (self_player_id,)).fetchall()


def _offender_groups(rows: list, min_games: int = 2) -> list[dict]:
    """Pure aggregation — the reliable core of repeat-offender detection, no
    DB. `rows` are per-game opponent observations
    [{game_id, source, username, rating, level}], oldest game first. An
    opponent is a repeat offender when at least `min_games` of their games
    scored watch / suspicious / highly_suspicious. Identity is the schema's
    human key (source, username), case-sensitive per UNIQUE(source,
    source_username). Platform bots and blank handles are excluded: a suspect
    must be an identifiable human. Sorted worst-level first, then flag count,
    then site, then handle."""
    groups: dict = {}
    for r in rows:
        handle = (r["username"] or "").strip()
        if not handle or _is_bot(handle):
            continue
        g = groups.setdefault((r["source"], handle),
                              {"source": r["source"], "username": handle,
                               "rating": None, "levels": [], "game_ids": []})
        g["levels"].append(r["level"])
        g["game_ids"].append(r["game_id"])
        if r["rating"] is not None:        # oldest-first rows -> latest wins
            g["rating"] = r["rating"]
    offenders = []
    for g in groups.values():
        flagged = [lv for lv in g["levels"] if lv in _SEVERITY]
        if len(flagged) < min_games:
            continue
        offenders.append({
            "source": g["source"], "username": g["username"],
            "rating": g["rating"], "flagged": len(flagged),
            "games": len(g["levels"]),
            "worst_level": max(flagged, key=lambda lv: _SEVERITY[lv]),
            "game_ids": sorted(g["game_ids"]),
        })
    offenders.sort(key=lambda o: (-_SEVERITY[o["worst_level"]],
                                  -o["flagged"], o["source"], o["username"]))
    return offenders


def repeat_offenders(conn: sqlite3.Connection, self_player_id: int,
                     min_games: int = 2,
                     policy: str = "chesscom_like_v2") -> list[dict]:
    """Opponents this account flagged (watch or worse) in at least `min_games`
    of their analyzed games — the cross-game "this player keeps triggering"
    view behind the per-game fair-play dot. Each game contributes its
    opponent-side worst level from levels() (one reference pass). Bots and
    anonymous opponents never appear. Worst level first."""
    obs = _opponent_observations(conn, self_player_id)
    if not obs:
        return []
    game_ids = [r["game_id"] for r in obs]
    self_colors = {r["game_id"]: r["my_color"] for r in obs}
    lv = levels(conn, game_ids, self_colors, policy)
    return _offender_groups(
        [{"game_id": r["game_id"], "source": r["source"],
          "username": r["username"], "rating": r["rating"],
          "level": lv.get(r["game_id"], "unknown")} for r in obs],
        min_games)
