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

import bisect
import re
import sqlite3
import statistics
import threading

from . import gameno

MIN_MOVES = 16           # qualifying midgame moves needed for a verdict
MIN_PERFECT_MOVES = 24   # perfect-rate needs a bigger sample to mean anything
MIN_DEVIATIONS = 8      # non-perfect moves needed for the deviation-shape signal
MIN_MAIA_MOVES = 24     # moves with a Maia-3 prediction needed for maia_top1_rate
QUALITY_GATE_P = 95     # strict engine-level quality tail that unlocks bot-shape
DECISIVE_DIFF = 0.10     # contested window: 0.1 <= wc_before <= 0.9
BAND_ELO = 300            # +/- Elo window for the rating-banded reference
MIN_BAND_SLOTS = 40       # a thinner band => no band-quality signal (guard)
# A game belongs to the fair-play reference pool only when it is the
# session's own (a kind='self' player sits in it) or part of the Lichess
# reference sample (is_reference=1). Subject-check games are third-party
# samples: they carry neither and must never dilute the baseline.
POOL_GAME_COND = (
    "(g.is_reference = 1 OR EXISTS ("
    "SELECT 1 FROM game_player _sx JOIN player _sy ON _sy.id = _sx.player_id "
    "WHERE _sx.game_id = g.id AND _sy.kind = 'self'))"
)

# Signals that describe the QUALITY of play (not only timing / move shape).
# Sole timing outliers — a flat clock or one fast burst at p95 — are common
# in ordinary games and were the bulk of `watch` false positives; the level
# gate requires real quality evidence (see `quality_min` below).
QUALITY_SIGNAL_KEYS = frozenset({
    "midgame_accuracy", "perfect_rate", "maia_agreement", "rating_plausibility",
})

# scoring profiles: (mild_pct, strong_pct) per signal, the quality gate that
# unlocks the bot-shape pair, the level point thresholds (high, suspicious,
# watch), and the minimum quality-signal points required before any non-clear
# verdict. "strict" is the verdict the dot shows; "loose" is the discreet
# secondary pass — lower percentiles, lower gate, lower thresholds, but a
# higher quality-evidence bar because its lower percentiles fire more often.
# Both share the same signals + pool.
_PROFILES = {
    "strict": {"midgame_accuracy": (95, 99), "perfect_rate": (95, 99),
               "maia_agreement": (95, 99),
               "flat_clock": (95, 98), "fast_perfect_burst": (95, 99),
               "timing_vs_difficulty": (95, 98), "engine_line_deviation": (95, 99),
               "gate": QUALITY_GATE_P, "levels": (5, 3, 1),
               "quality_min": 2},
    "loose": {"midgame_accuracy": (90, 95), "perfect_rate": (90, 95),
              "maia_agreement": (90, 95),
              "flat_clock": (90, 95), "fast_perfect_burst": (90, 95),
              "timing_vs_difficulty": (90, 95), "engine_line_deviation": (90, 95),
              "gate": 80, "levels": (4, 2, 1), "quality_min": 3},
}
# rating plausibility: an opponent below PLAUS_RATING_MAX whose quality tops
# the PLAUS_CEILING_P-th percentile of the thick sub-PLAUS_POOL_MAX pool plays
# beyond what that rating produces — an absolute, band-independent anchor.
PLAUS_RATING_MAX = 600
PLAUS_POOL_MAX = 500
PLAUS_CEILING_P = 99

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
    "signals are banded to the opponent's rating (+/-300 Elo: accuracy, "
    "perfect rate, Maia agreement, clock flatness, fast-perfect bursts, "
    "engine-line share) - timing-vs-difficulty is rating-neutral (global); "
    "an opponent whose rating is unknown or whose peer band is thinner than "
    "MIN_BAND_SLOTS is scored on clock/burst only against the global pool "
    "(not rating-conditioned: mid/high opponents' percentiles then drift)",
    "rating plausibility is an absolute low-Elo anchor, scored only below "
    "~600 Elo (above that the percentile band is the honest comparator)",
    "the reference pool is your analyzed library plus a Lichess open-database "
    "sample (~500 real-time games per 200-Elo band from 400 up; bullet and "
    "daily excluded) — a Lichess human population, not chess.com",
    "maia_agreement compares the played move to Maia-3 5M's top-1 move at "
    "the mover's rating (a human-move model): following a 'move at your "
    "rating' helper matches it nearly every time, humans ~2 times in 5; "
    "moves without a prediction are skipped",
]


_TC_RE = re.compile(r"^\s*(\d+)(?:\+(\d+))?\s*$")


def _increment_ms(time_control: str | None) -> int | None:
    """Clock increment in ms parsed from canonical `base+inc` (seconds), or
    None when the header is missing/unparseable (e.g. daily `1/259200`)."""
    if not time_control:
        return None
    m = _TC_RE.match(str(time_control))
    if not m:
        return None
    return int(m.group(2) or 0) * 1000


def _clock_spends(moves: list[dict]) -> list[int]:
    """Derive per-move time spent (ms) and store `spent_ms` on each move.

    clock_ms semantics differ by time class:
     - real-time (rapid/blitz/classical): clock_ms is the REMAINING clock
       (chess.com [%clk] counts down), so spend per move =
       prev_own_clock + inc - cur_own_clock; inc is parsed from
       `time_control` (`600+5` -> 5000 ms), with the old max-positive-jump
       estimate only as a headerless fallback; first own move skipped (its
       spend needs the game's base time).
     - daily (correspondence): there is NO running clock - chess.com reports
       per-move ELAPSED time in [%clk], so clock_ms IS the spend already.
       Feeding it to the countdown formula manufactures fake flatness (a
       false flat_clock flag); use clock_ms directly as spent instead.
    """
    is_daily = bool(moves) and moves[0].get("time_class") == "daily"
    spent: list[int] = []
    if is_daily:
        for m in moves:
            if m["clock_ms"] is not None and m["clock_ms"] > 0:
                m["spent_ms"] = m["clock_ms"]
                spent.append(m["clock_ms"])
        return spent
    inc = None
    for m in moves:
        inc = _increment_ms(m.get("time_control"))
        if inc is not None:
            break
    if inc is None:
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
            prev = m["clock_ms"]
    return spent


def _slot_stats(moves: list[dict]) -> dict | None:
    """Per-color-slot move stats; None if the slot is too short to judge."""
    spent = _clock_spends(moves)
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
    maia_q = [m for m in qual if m.get("maia_top1")]
    maia_rate = (sum(1 for m in maia_q if m["uci"] == m["maia_top1"])
                 / len(maia_q)
                 if len(maia_q) >= MIN_MAIA_MOVES else None)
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
    return {"midgame_acc": acc, "perfect_rate": perfect, "maia_top1_rate": maia_rate,
            "clock_cv": cv,
            "burst": run, "qual_moves": len(qual), "clock_moves": len(spent),
            "timing_rho": rho, "top3_share": top3_share,
            "time_class": moves[0].get("time_class") if moves else None}


def _attach_maia(conn: sqlite3.Connection, slots: dict) -> None:
    """Add each move's Maia-3 top-1 move at the slot's rating pair as
    `maia_top1` (uci or None): self_elo = the mover's rating (fallback: the
    opponent's), oppo_elo = the opponent's rating (fallback: the mover's) —
    the exact pair `chessstats.maia.pending` predicts for.  No maia_move
    rows => the key stays absent (the maia_agreement signal is skipped)."""
    if not slots:
        return
    try:
        rows = conn.execute(
            "SELECT position_id, self_elo, oppo_elo, top1_uci FROM maia_move"
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []
    pred = {(r["position_id"], r["self_elo"], r["oppo_elo"]): r["top1_uci"]
            for r in rows}
    if not pred:
        return
    rating = {(r["game_id"], r["color"]): r["rating"]
              for r in conn.execute(
                  "SELECT game_id, color, rating FROM game_player")}
    for (gid, color), moves in slots.items():
        other = "black" if color == "white" else "white"
        own = rating.get((gid, color))
        opp = rating.get((gid, other))
        selo = own if own is not None else opp
        oelo = opp if opp is not None else selo
        for m in moves:
            m["maia_top1"] = (pred.get((m.get("pid"), selo, oelo))
                              if selo is not None else None)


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
            f"""SELECT m.game_id AS gid,
                      (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                          AS color,
                      pp.piece_count, m.clock_ms, ml.wc_loss, ml.is_only_move,
                      ml.wc_before, ml.wc_after, g.time_class, g.time_control,
                      m.uci, m.played_position_id AS pid, ml.eval_run_id AS run
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id AND g.rules='chess'
                    AND {POOL_GAME_COND}
               JOIN position pp ON pp.id=m.played_position_id
               ORDER BY m.game_id, m.ply""", (pol["id"],)):
        d = dict(r)
        pid, run = d["pid"], d.pop("run")   # keep pid: _attach_maia keys on it
        for mp in (1, 2, 3):        # engine lines of the labeled run
            e = ev.get((pid, run, mp))
            d[f"cp{mp}"], d[f"mate{mp}"], d[f"pv{mp}"] = e if e else (None,) * 3
        out.setdefault((d["gid"], d["color"]), []).append(d)
    _attach_maia(conn, out)
    return out


def _pct_rank(v: float, arr: list[float]) -> float:
    """percentile rank of v (0-100) in ascending arr."""
    return 100.0 * bisect.bisect_left(arr, v) / len(arr)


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


def _rating_index(stats: dict) -> tuple[list[int], list[dict]]:
    """Rating-sorted (ratings, slots) view of `stats`, cached per stats dict
    (the dict itself is kept alive so its id cannot be recycled)."""
    with _LEVEL_LOCK:
        hit = _BAND_INDEX.get(id(stats))
    if hit is not None and hit[0] is stats:
        return hit[1], hit[2]
    pairs = sorted(
        ((s["rating"], s) for s in stats.values()
         if s and s.get("rating") is not None),
        key=lambda p: p[0])
    ratings = [p[0] for p in pairs]
    rows = [p[1] for p in pairs]
    with _LEVEL_LOCK:
        _BAND_INDEX[id(stats)] = (stats, ratings, rows)
    return ratings, rows


def _band_ref(stats: dict, rating: int | None, global_ref: dict,
              time_class: str | None = None
              ) -> tuple[dict, dict | None]:
    """Percentile references restricted to slots within +/-BAND_ELO of
    `rating`; returns (global reference, None) when the rating is unknown or
    the band is too thin to be honest — the caller then scores NO band-relative
    signal for that slot (the global pool is low-Elo-dominated, so comparing
    a mid/high-rated opponent against it would inflate their percentiles into
    false positives).

    Every rating-sensitive signal is banded: acc/perfect/maia AND the shape
    signals that drift with rating in real data — clock_cv (medians 0.80 at
    0-200 Elo -> 0.90 at 1000 -> 1.19 at 2200), fast-perfect burst (p95 2 at
    400 -> 6 at 2200) and engine_line top-3 share (p95 0.47 at 400 -> 0.67 at
    2200). An individual band array thinner than MIN_BAND_SLOTS keeps the
    global reference for that signal only. timing_vs_difficulty (rho) shows no
    rating drift (p5 ~ -0.40 in every band) and stays global. The low-Elo
    plausibility ceiling travels along.

    When `time_class` is given the band is restricted to slots of the same
    cadence (blitz vs rapid/classical have different clock dynamics) as long
    as the restricted band still holds MIN_BAND_SLOTS judgeable slots for
    accuracy and perfect-rate; otherwise the mixed-cadence band is kept.
    Returns (reference, band descriptor)."""
    if rating is None:
        return global_ref, None
    key = (id(stats), id(global_ref), rating, time_class)
    with _LEVEL_LOCK:
        hit = _BAND_CACHE.get(key)
        if hit is not None and hit[0] is stats and hit[1] is global_ref:
            return hit[2]
    ratings, rows = _rating_index(stats)
    lo = bisect.bisect_left(ratings, rating - BAND_ELO)
    hi = bisect.bisect_right(ratings, rating + BAND_ELO)
    band = rows[lo:hi]
    if time_class:
        same = [s for s in band if s.get("time_class") == time_class]
        if (sum(1 for s in same if s["midgame_acc"] is not None) >= MIN_BAND_SLOTS
                and sum(1 for s in same
                         if s["perfect_rate"] is not None) >= MIN_BAND_SLOTS):
            band = same
    acc = sorted(s["midgame_acc"] for s in band if s["midgame_acc"] is not None)
    perfect = sorted(s["perfect_rate"] for s in band
                     if s["perfect_rate"] is not None)
    maia = sorted(s["maia_top1_rate"] for s in band
                  if s.get("maia_top1_rate") is not None)
    cv = sorted(s["clock_cv"] for s in band if s.get("clock_cv") is not None)
    burst = sorted(s["burst"] for s in band if s.get("burst") is not None)
    top3 = sorted(s["top3_share"] for s in band
                  if s.get("top3_share") is not None)
    if len(acc) < MIN_BAND_SLOTS or len(perfect) < MIN_BAND_SLOTS:
        out: tuple[dict, dict | None] = (global_ref, None)
    else:
        out = ({"acc": acc, "perfect": perfect, "maia": maia,
                "cv": cv if len(cv) >= MIN_BAND_SLOTS else global_ref["cv"],
                "burst": (burst if len(burst) >= MIN_BAND_SLOTS
                          else global_ref["burst"]),
                "top3": (top3 if len(top3) >= MIN_BAND_SLOTS
                         else global_ref["top3"]),
                "rho": global_ref["rho"],
                "perfect_share": global_ref["perfect_share"],
                "n_slots": len(band),
                "low_ceiling_acc": global_ref.get("low_ceiling_acc"),
                "low_ceiling_perfect": global_ref.get("low_ceiling_perfect"),
                "low_pool_n": global_ref.get("low_pool_n")},
               {"center": rating, "width": BAND_ELO, "slots": len(band)})
    with _LEVEL_LOCK:
        _BAND_CACHE[key] = (stats, global_ref, out)
    return out


def _p_of(pct: float, mild: int, strong: int) -> int:
    return 2 if pct >= strong else 1 if pct >= mild else 0


def _score(st: dict, ref: dict, profile: dict | None = None,
           band_ok: bool = True) -> tuple[int, list[dict]]:
    """points + per-signal detail; gates are the reference class's own tail.

    `profile` selects the threshold set (default strict). `band_ok=False`
    (rating unknown or peer band too thin) skips the band-relative quality
    signals and the bot-shape gate entirely — clock/burst (global reference)
    and the absolute low-Elo plausibility ceiling still apply. When `ref` is
    a band reference (`_band_ref`), cv/burst/top3 are already the band's own
    arrays (per-signal fallback to global inside `_band_ref`); rho is global."""
    prof = profile or _PROFILES["strict"]
    signals, pts = [], 0
    def add(key, verdict, detail, points):
        nonlocal pts
        pts += points
        signals.append({"key": key, "verdict": verdict, **detail})
    pa = pp = None
    if band_ok:
        if st["midgame_acc"] is not None:
            pa = _pct_rank(st["midgame_acc"], ref["acc"])
            mild, strong = prof["midgame_accuracy"]
            p = _p_of(pa, mild, strong)
            add("midgame_accuracy", "mild" if p == 1 else "strong" if p else "normal",
                {"value": round(st["midgame_acc"], 1), "percentile": round(pa)}, p)
        if st["perfect_rate"] is not None:
            pp = _pct_rank(st["perfect_rate"], ref["perfect"])
            mild, strong = prof["perfect_rate"]
            p = _p_of(pp, mild, strong)
            add("perfect_rate", "mild" if p == 1 else "strong" if p else "normal",
                {"value": round(st["perfect_rate"], 3), "percentile": round(pp),
                 "pool_perfect_share": ref["perfect_share"]}, p)
        if st.get("maia_top1_rate") is not None and ref.get("maia"):
            pm = _pct_rank(st["maia_top1_rate"], ref["maia"])
            mild, strong = prof["maia_agreement"]
            p = _p_of(pm, mild, strong)
            add("maia_agreement",
                "mild" if p == 1 else "strong" if p else "normal",
                {"value": round(st["maia_top1_rate"], 3),
                 "percentile": round(pm)}, p)
    if st["clock_cv"] is not None and not st.get("is_bot"):
        pc = 100.0 - _pct_rank(st["clock_cv"], ref["cv"])  # low cv = flat = up
        mild, strong = prof["flat_clock"]
        p = _p_of(pc, mild, strong)
        add("flat_clock", "mild" if p == 1 else "strong" if p else "normal",
            {"value": round(st["clock_cv"], 2), "percentile": round(pc)}, p)
    pb = _pct_rank(st["burst"], ref["burst"])
    mild, strong = prof["fast_perfect_burst"]
    p = _p_of(pb, mild, strong)
    add("fast_perfect_burst", "strong" if p == 2 else "mild" if p == 1 else "normal",
        {"value": st["burst"], "percentile": round(pb)}, p)
    # bot-shape signals: only on top of engine-level quality (either quality
    # signal at the profile gate) — a timing oddity or off-line deviation on
    # its own is not an assistance fingerprint
    if band_ok and ((pa is not None and pa >= prof["gate"])
                    or (pp is not None and pp >= prof["gate"])):
        if st.get("timing_rho") is not None and ref["rho"]:
            # timing outlier: flags the low-rho tail — time spent strongly
            # anti-correlates with the best-move gap (margin)
            pr = 100.0 - _pct_rank(st["timing_rho"], ref["rho"])
            mild, strong = prof["timing_vs_difficulty"]
            p = _p_of(pr, mild, strong)
            add("timing_vs_difficulty",
                "mild" if p == 1 else "strong" if p else "normal",
                {"value": round(st["timing_rho"], 2), "percentile": round(pr)}, p)
        if st.get("top3_share") is not None and ref["top3"]:
            p3 = _pct_rank(st["top3_share"], ref["top3"])
            mild, strong = prof["engine_line_deviation"]
            p = _p_of(p3, mild, strong)
            add("engine_line_deviation",
                "strong" if p == 2 else "mild" if p == 1 else "normal",
                {"value": round(st["top3_share"], 2), "percentile": round(p3)}, p)
    # rating plausibility (absolute, band-independent): a sub-PLAUS_RATING_MAX
    # opponent playing above the low-Elo ceiling is beyond what that rating
    # produces. Applies even when the peer band is too thin to judge.
    rating = st.get("rating")
    if rating is not None and rating < PLAUS_RATING_MAX:
        ceil_acc = ref.get("low_ceiling_acc")
        ceil_perf = ref.get("low_ceiling_perfect")
        over_acc = (ceil_acc is not None and st["midgame_acc"] is not None
                    and st["midgame_acc"] > ceil_acc)
        over_perf = (ceil_perf is not None and st["perfect_rate"] is not None
                     and st["perfect_rate"] > ceil_perf)
        if over_acc or over_perf:
            p = 2 if (over_acc and over_perf) else 1
            add("rating_plausibility", "strong" if p == 2 else "mild",
                {"value": (round(st["midgame_acc"], 1)
                           if st["midgame_acc"] is not None
                           else round(st["perfect_rate"], 3)),
                 "ceiling_acc": ceil_acc, "ceiling_perfect": ceil_perf}, p)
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
        "maia": sorted(s["maia_top1_rate"] for s in ref_stats
                       if s.get("maia_top1_rate") is not None),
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


def _quality_points(signals: list[dict]) -> int:
    """Points contributed by quality/plausibility signals (mild=1, strong=2).
    Timing-only outliers do not count toward the non-clear quality gate."""
    return sum(2 if s["verdict"] == "strong" else 1
               for s in signals
               if s["key"] in QUALITY_SIGNAL_KEYS and s["verdict"] != "normal")


def _level(pts: int, profile: dict | None = None,
           signals: list[dict] | None = None) -> str:
    """Verdict for `pts` under `profile`. When `signals` is supplied, a
    non-clear verdict also needs at least `quality_min` quality-signal points:
    isolated timing bursts / flat clocks stay clear."""
    prof = profile or _PROFILES["strict"]
    if signals is not None and _quality_points(signals) < prof.get("quality_min", 0):
        return "clear"
    high, susp, watch = prof["levels"]
    return ("highly_suspicious" if pts >= high else
            "suspicious" if pts >= susp else
            "watch" if pts >= watch else "clear")


def _compute_ref_stats(conn: sqlite3.Connection, policy: str):
    """All per-slot stats + the reference class, one DB pass. Each slot stat
    also carries the player's rating and a known-bot flag (for rating banding
    and for skipping platform bots' robotic clock). The reference also carries
    the low-Elo plausibility ceiling (p-th percentile of the thick sub-500
    pool) used by the absolute rating-plausibility signal."""
    slots = _slots(conn, policy)
    stats = {k: _slot_stats(ms) for k, ms in slots.items()}
    meta = {(r["gid"], r["color"]): (r["rating"], _is_bot(r["name"]))
            for r in conn.execute(
                """SELECT gp.game_id AS gid, gp.color, gp.rating, p.name
                   FROM game_player gp JOIN player p ON p.id=gp.player_id""")}
    ref_ids = {r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE is_reference=1")}
    for k, s in stats.items():
        if s is not None:
            s["rating"], s["is_bot"] = meta.get(k, (None, False))
            s["is_reference"] = k[0] in ref_ids
    ref = _ref([s for s in stats.values() if s])
    low = [s for s in stats.values()
           if s and s.get("rating") is not None and s["rating"] < PLAUS_POOL_MAX]
    low_acc = sorted(s["midgame_acc"] for s in low
                     if s["midgame_acc"] is not None)
    low_perf = sorted(s["perfect_rate"] for s in low
                      if s["perfect_rate"] is not None)
    ref["low_ceiling_acc"] = (
        round(low_acc[int(PLAUS_CEILING_P / 100 * len(low_acc))], 1)
        if low_acc else None)
    ref["low_ceiling_perfect"] = (
        round(low_perf[int(PLAUS_CEILING_P / 100 * len(low_perf))], 3)
        if low_perf else None)
    ref["low_pool_n"] = len(low)
    return stats, ref


# Whole-DB reference-pass cache: every reference-pass consumer (levels,
# suspicion, flagged_games) calls _ref_stats, and each pass loads all analyzed
# moves + games and re-scores ~40k slots — ~7s on the full library, and it ran
# on EVERY /fair-play request (flagged_games does not use the per-game
# _LEVEL_CACHE). Memoize the (policy -> stats, ref) result; the analyzer
# invalidates via invalidate_level_cache() when labels change or an account is
# wiped. Callers treat the result read-only (the scoring helpers only read
# stats/ref), so sharing one instance per policy is safe.
_REF_CACHE: dict[str, tuple[dict, dict]] = {}
_SELF_CHECK_CACHE: dict[str, dict] = {}

# Band-reference memo tied to the reference pass. `_worst`/`_suspicion_side`
# ask for the same (rating, time_class) band once per game side, and each
# `_band_ref` used to scan the whole ~20k-slot stats dict and re-sort its
# arrays (~1.1k scans, ~2 s per /nav/badges or /fair-play call, starving the
# event loop). The sorted rating index and the per-band result stay alive
# with the stats/global-ref objects they were built from and are dropped
# with them by `invalidate_level_cache()`.
_BAND_INDEX: dict[int, tuple[dict, list[int], list[dict]]] = {}
_BAND_CACHE: dict[tuple, tuple[dict, dict, tuple[dict, dict | None]]] = {}


def _ref_stats(conn: sqlite3.Connection, policy: str):
    """(stats, ref) for the policy, memoized. Read-only for callers."""
    with _LEVEL_LOCK:
        hit = _REF_CACHE.get(policy)
    if hit is None:
        hit = _compute_ref_stats(conn, policy)
        with _LEVEL_LOCK:
            _REF_CACHE[policy] = hit
    return hit


# Rating anchor granularity for the self-check band cache: the band is 600
# Elo wide, so anchoring its centre on a 25-Elo grid shifts the window by at
# most 12.5 Elo while collapsing ~2,000 distinct ratings into <100 caches.
_SELF_CHECK_STEP = 25


def _compute_self_check(stats: dict, ref: dict) -> dict:
    """False-positive guardrail: score every reference-sample side with the
    strict profile against its own rating band (same time-class
    stratification as live verdicts) and count how many stay clear. A healthy
    pool should leave the vast majority clear under its own thresholds."""
    prof = _PROFILES["strict"]
    counts = {"clear": 0, "watch": 0, "suspicious": 0,
              "highly_suspicious": 0, "unknown": 0}
    band_cache: dict[tuple, tuple] = {}
    for st in stats.values():
        if not st or not st.get("is_reference"):
            continue
        if st["midgame_acc"] is None and st["clock_cv"] is None:
            counts["unknown"] += 1
            continue
        rating = st.get("rating")
        anchor = (round(rating / _SELF_CHECK_STEP) * _SELF_CHECK_STEP
                  if rating is not None else None)
        key = (anchor, st.get("time_class"))
        hit = band_cache.get(key)
        if hit is None:
            hit = _band_ref(stats, anchor, ref, st.get("time_class"))
            band_cache[key] = hit
        band, bdesc = hit
        pts, signals = _score(st, band, prof, band_ok=bdesc is not None)
        lvl = _level(pts, prof, signals)
        counts[lvl] = counts.get(lvl, 0) + 1
    total = sum(counts.values())
    judgeable = total - counts["unknown"]
    non_clear = (counts["watch"] + counts["suspicious"]
                 + counts["highly_suspicious"])
    return {"slots": total, "judgeable": judgeable,
            "unknown": counts["unknown"], "clear": counts["clear"],
            "non_clear": non_clear, "watch": counts["watch"],
            "suspicious": counts["suspicious"],
            "highly_suspicious": counts["highly_suspicious"],
            "share": round(non_clear / max(1, judgeable), 4)}


def reference_self_check(conn: sqlite3.Connection,
                         policy: str = "chesscom_like_v2") -> dict:
    """Cached self-check of the reference sample (see `_compute_self_check`)."""
    stats, ref = _ref_stats(conn, policy)
    with _LEVEL_LOCK:
        hit = _SELF_CHECK_CACHE.get(policy)
    if hit is None:
        hit = _compute_self_check(stats, ref)
        with _LEVEL_LOCK:
            _SELF_CHECK_CACHE[policy] = hit
    return dict(hit)


def _worst_colors(stats: dict, game_id: int, colors: list[str], ref: dict,
                  profile: dict | None = None
                  ) -> tuple[str | None, str | None, int | None]:
    """(level, side, points) for the scariest side among `colors` of one
    game, each scored against its own rating band; a thin/unknown band skips
    the band-quality signals (see _band_ref)."""
    best_lvl, best_side, best_pts = None, None, None
    for color in colors:
        st = stats.get((game_id, color))
        if st is None or (st["midgame_acc"] is None and st["clock_cv"] is None):
            if best_lvl is None or best_lvl == "unknown":
                best_lvl, best_side, best_pts = "unknown", color, None
            continue
        band, bdesc = _band_ref(stats, st.get("rating"), ref,
                                st.get("time_class"))
        pts, signals = _score(st, band, profile, band_ok=bdesc is not None)
        if best_pts is None or pts > best_pts:
            best_lvl, best_side, best_pts = (
                _level(pts, profile, signals), color, pts)
    return best_lvl, best_side, best_pts


def _worst(stats: dict, game_id: int, self_color: str | None, ref: dict,
           profile: dict | None = None) -> tuple[str | None, str | None, int | None]:
    """(level, side, points) for the scariest non-self color of one game,
    each scored against its own rating band; a thin/unknown band skips the
    band-quality signals (see _band_ref)."""
    colors = (["white", "black"] if self_color is None
              else [c for c in ("white", "black") if c != self_color])
    return _worst_colors(stats, game_id, colors, ref, profile)


def levels(conn: sqlite3.Connection, game_ids: list[int],
           self_colors: dict[int, str | None] | None = None,
           policy: str = "chesscom_like_v2",
           profile: str = "strict") -> dict[int, str]:
    """Opponent suspicion level for many games in ONE reference pass (list view)."""
    stats, ref = _ref_stats(conn, policy)
    prof = _PROFILES[profile]
    out = {}
    for gid in game_ids:
        lvl, _, _ = _worst(stats, gid, (self_colors or {}).get(gid), ref, prof)
        out[gid] = lvl or "unknown"
    return out


# Per-game suspicion-level cache. levels_dual's cost is dominated by
# _ref_stats (the whole-DB reference pass); the per-game _worst scoring is
# cheap. /games re-asks for the same analyzed games, so a fully-warm call
# serves every verdict from here and skips _ref_stats entirely. ANY new
# analysis moves the global reference, so invalidate_level_cache() clears
# the WHOLE cache when the analyzer writes labels (analysis.full_pipeline)
# -- coarse on purpose: new games shift the percentile gates for every
# existing game too.
_LEVEL_CACHE: dict[tuple[int, str, str | None], dict] = {}
_LEVEL_LOCK = threading.Lock()


def invalidate_level_cache() -> None:
    """Drop every cached level and the reference pass; call after
    labels/analysis change (or an account wipe)."""
    with _LEVEL_LOCK:
        _LEVEL_CACHE.clear()
        _REF_CACHE.clear()
        _SELF_CHECK_CACHE.clear()
        _BAND_CACHE.clear()
        _BAND_INDEX.clear()


def levels_dual(conn: sqlite3.Connection, game_ids: list[int],
                self_colors: dict[int, str | None] | None = None,
                policy: str = "chesscom_like_v2") -> dict[int, dict]:
    """{gid: {"strict": level, "loose": level}} in ONE reference pass -- the
    list view ships both verdicts (the loose pass is the discreet secondary
    indicator). Serves cached verdicts when possible; only the games not yet
    cached pay the _ref_stats reference pass."""
    sc_of = self_colors or {}
    with _LEVEL_LOCK:
        out: dict[int, dict] = {}
        missing: list[int] = []
        for gid in game_ids:
            hit = _LEVEL_CACHE.get((gid, policy, sc_of.get(gid)))
            if hit is not None:
                out[gid] = dict(hit)
            else:
                missing.append(gid)
        if not missing:
            return out
    stats, ref = _ref_stats(conn, policy)
    computed: dict[int, dict] = {}
    for gid in missing:
        sc = sc_of.get(gid)
        s_lvl, _, _ = _worst(stats, gid, sc, ref, _PROFILES["strict"])
        l_lvl, _, _ = _worst(stats, gid, sc, ref, _PROFILES["loose"])
        computed[gid] = {"strict": s_lvl or "unknown",
                         "loose": l_lvl or "unknown"}
    with _LEVEL_LOCK:
        for gid, pair in computed.items():
            _LEVEL_CACHE[(gid, policy, sc_of.get(gid))] = pair
            out[gid] = dict(pair)
    return out


def prewarm_levels(conn: sqlite3.Connection,
                   policy: str = "chesscom_like_v2") -> None:
    """Warm the level cache for the games /games?account=<self> will ask for,
    so the first list view is served entirely from cache instead of paying the
    whole-DB reference pass. The verdict cache is keyed by (game, policy,
    self_color) and _worst scores only the non-self side, so the prewarm must
    resolve each account's real self color per game -- a self_color=None
    prewarm would never hit. Best-effort: callers run it in the background
    (startup thread / after analysis), never in a request path."""
    self_ids = [r["sp"] for r in conn.execute(
        "SELECT DISTINCT self_player_id AS sp FROM account "
        "WHERE self_player_id IS NOT NULL")]
    if not self_ids:
        return
    sm = ",".join("?" * len(self_ids))
    sc_of: dict[int, str] = {}
    for r in conn.execute(
            f"SELECT gp.game_id AS gid, gp.color FROM game_player gp "
            f"JOIN analysis_state s ON s.game_id=gp.game_id "
            f"  AND s.status='complete' "
            f"WHERE gp.player_id IN ({sm})", self_ids):
        sc_of.setdefault(r["gid"], r["color"])
    if sc_of:
        levels_dual(conn, list(sc_of.keys()), sc_of, policy)


def _suspicion_side(stats: dict, ref: dict, game_id: int, colors: list,
                    profile: dict) -> dict:
    """Best (highest-scoring) non-self side for one profile; internal keys
    _ref/_band ride along for the caller to decorate."""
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
            band, bdesc = _band_ref(stats, st.get("rating"), ref,
                                    st.get("time_class"))
            pts, signals = _score(st, band, profile, band_ok=bdesc is not None)
            cand = {"side": color, "level": _level(pts, profile, signals),
                    "score": pts,
                    "signals": signals, "reason": None,
                    "_ref": band, "_band": bdesc}
        cand_rank = -1 if cand["score"] is None else cand["score"]
        best_rank = -1 if best is None or best["score"] is None else best["score"]
        if best is None or cand_rank > best_rank:
            best = cand
    return best


def _decorate(best: dict | None, ref: dict, game_id: int,
              policy: str) -> dict:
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


def suspicion(conn: sqlite3.Connection, game_id: int,
              self_color: str | None = None,
              policy: str = "chesscom_like_v2",
              profile: str = "strict") -> dict:
    """Score the opponent's slot for one game against its rating band. account
    picks which side is "self" (skipped); without it the worst side is
    reported. side=None + reason="insufficient data" when the slot is too
    short to judge honestly. `profile` selects the threshold set."""
    game = conn.execute("SELECT id FROM game WHERE id=?", (game_id,)).fetchone()
    if not game:
        raise LookupError(f"game {game_id} not found")
    stats, ref = _ref_stats(conn, policy)
    colors = (["white", "black"] if self_color is None
              else [c for c in ("white", "black") if c != self_color])
    return _decorate(_suspicion_side(stats, ref, game_id, colors,
                                     _PROFILES[profile]), ref, game_id, policy)


def suspicion_dual(conn: sqlite3.Connection, game_id: int,
                   self_color: str | None = None,
                   policy: str = "chesscom_like_v2") -> dict:
    """{"strict": payload, "loose": payload} for one game — ONE reference pass,
    both threshold sets. The game page shows the strict verdict as the dot and
    the loose pass as the discreet secondary indicator."""
    game = conn.execute("SELECT id FROM game WHERE id=?", (game_id,)).fetchone()
    if not game:
        raise LookupError(f"game {game_id} not found")
    stats, ref = _ref_stats(conn, policy)
    colors = (["white", "black"] if self_color is None
              else [c for c in ("white", "black") if c != self_color])
    return {"strict": _decorate(_suspicion_side(stats, ref, game_id, colors,
                                                _PROFILES["strict"]),
                                ref, game_id, policy),
            "loose": _decorate(_suspicion_side(stats, ref, game_id, colors,
                                               _PROFILES["loose"]),
                               ref, game_id, policy)}


def self_suspicion_dual(conn: sqlite3.Connection, game_id: int,
                        self_color: str | None,
                        policy: str = "chesscom_like_v2") -> dict:
    """{"strict": payload, "loose": payload} for the account's OWN side of
    one game — same reference pool, rating band and thresholds as opponents,
    for false-positive calibration (what would make an honest player look
    suspicious)."""
    game = conn.execute("SELECT id FROM game WHERE id=?", (game_id,)).fetchone()
    if not game:
        raise LookupError(f"game {game_id} not found")
    stats, ref = _ref_stats(conn, policy)
    colors = [self_color] if self_color in ("white", "black") else []
    return {"strict": _decorate(_suspicion_side(stats, ref, game_id, colors,
                                                _PROFILES["strict"]),
                                ref, game_id, policy),
            "loose": _decorate(_suspicion_side(stats, ref, game_id, colors,
                                               _PROFILES["loose"]),
                               ref, game_id, policy)}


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
                  p_opp.source_username AS username, gp_opp.rating AS rating,
                  g.start_utc AS start_utc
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


def flagged_games(conn: sqlite3.Connection, self_player_id: int,
                  policy: str = "chesscom_like_v2",
                  summary: bool = False) -> dict:
    """Fair-play page overview in ONE reference pass: the level distribution
    across this account's analyzed games, plus the full strict/loose payload
    (signals included) for every watch-or-worse game. `summary` computes only
    the distribution — the nav badge uses it to skip building the list."""
    from . import reference as reference_mod
    pool = reference_mod.pool_bands(conn, policy)
    obs = _opponent_observations(conn, self_player_id)
    counts = {"clear": 0, "watch": 0, "suspicious": 0,
              "highly_suspicious": 0, "unknown": 0}
    self_counts = {"clear": 0, "watch": 0, "suspicious": 0,
                   "highly_suspicious": 0, "unknown": 0}
    if not obs:
        return {"counts": counts, "self_counts": self_counts, "flagged": [],
                "reference_slots": 0, "reference": pool,
                "reference_self_check": (
                    None if summary else reference_self_check(conn, policy))}
    stats, ref = _ref_stats(conn, policy)
    nums = gameno.numbering(conn, self_player_id)
    flagged = []
    for r in obs:
        gid, sc = r["game_id"], r["my_color"]
        lvl, _, _ = _worst(stats, gid, sc, ref, _PROFILES["strict"])
        lvl = lvl or "unknown"
        counts[lvl] = counts.get(lvl, 0) + 1
        slvl, _, _ = _worst_colors(stats, gid, [sc], ref, _PROFILES["strict"])
        slvl = slvl or "unknown"
        self_counts[slvl] = self_counts.get(slvl, 0) + 1
        if summary or lvl not in _SEVERITY:
            continue
        colors = [c for c in ("white", "black") if c != sc]
        strict = _decorate(_suspicion_side(stats, ref, gid, colors,
                                           _PROFILES["strict"]),
                           ref, gid, policy)
        loose = _decorate(_suspicion_side(stats, ref, gid, colors,
                                          _PROFILES["loose"]),
                          ref, gid, policy)
        flagged.append({"game_id": gid, "my_game_no": nums.get(gid),
                        "source": r["source"],
                        "date": r["start_utc"], "opponent": r["username"],
                        "rating": r["rating"], "level": strict["level"],
                        "level_loose": loose["level"],
                        "dual": {"strict": strict, "loose": loose}})
    flagged.sort(key=lambda f: (-_SEVERITY[f["level"]], -(f["date"] or 0)))
    return {"counts": counts, "self_counts": self_counts, "flagged": flagged,
            "reference_slots": ref["n_slots"], "reference": pool,
            "reference_self_check": (
                None if summary else reference_self_check(conn, policy))}


def _pv_head(pv: str | None) -> str | None:
    if not pv:
        return None
    parts = pv.split()
    return parts[0] if parts else None


def move_evidence(conn: sqlite3.Connection, game_id: int, side: str | None,
                  policy: str = "chesscom_like_v2") -> dict | None:
    """Per-move fair-play evidence for the eval-chart overlay.

    Only moves in the quality window (contested, non-forced, piece_count < 28,
    labeled wc_loss) are listed; each carries the flags that feed the
    aggregate signals: perfect (wc_loss <= .02), fast_perfect (< 2.5 s),
    maia_match (played uci == Maia-3 top-1 at the mover's rating pair),
    in_top3 (played uci heads a multipv 1..3 line), plus spent_ms and the
    top1-top2 margin (`margin_cp`) for the timing/difficulty view.
    `burst_spans` marks consecutive fast-perfect runs (>= 2 moves)."""
    if side not in ("white", "black"):
        return None
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not pol:
        return None
    rows = conn.execute(
        """SELECT m.ply, m.uci, m.clock_ms, g.time_class, g.time_control,
                  pp.piece_count, pp.id AS pid, ml.eval_run_id AS run_id,
                  ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_only_move
           FROM move m
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN position pp ON pp.id=m.played_position_id
           WHERE m.game_id=?
             AND (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)=?
           ORDER BY m.ply""", (pol["id"], game_id, side)).fetchall()
    if not rows:
        return {"side": side, "moves": [], "burst_spans": []}
    pids = [r["pid"] for r in rows]
    run_ids = sorted({r["run_id"] for r in rows})
    marks = ",".join("?" * len(pids))
    rmarks = ",".join("?" * len(run_ids))
    ev: dict[tuple[int, int, int], tuple] = {}
    for r in conn.execute(
            f"""SELECT position_id, eval_run_id, multipv, cp, mate_in, pv
                FROM evaluation
                WHERE position_id IN ({marks})
                  AND eval_run_id IN ({rmarks})
                  AND multipv BETWEEN 1 AND 3""", (*pids, *run_ids)):
        ev[(r["position_id"], r["eval_run_id"], r["multipv"])] = (
            r["cp"], r["mate_in"], r["pv"])
    # Maia top-1 at the mover's rating pair (mover rating, fallback opponent)
    ratings = {r["color"]: r["rating"] for r in conn.execute(
        "SELECT color, rating FROM game_player WHERE game_id=?", (game_id,))}
    other = "black" if side == "white" else "white"
    own, opp = ratings.get(side), ratings.get(other)
    selo = own if own is not None else opp
    oelo = opp if opp is not None else selo
    maia: dict[int, str] = {}
    if selo is not None:
        for r in conn.execute(
                f"""SELECT position_id, self_elo, oppo_elo, top1_uci
                    FROM maia_move WHERE position_id IN ({marks})""", tuple(pids)):
            if (r["self_elo"], r["oppo_elo"]) == (selo, oelo):
                maia[r["position_id"]] = r["top1_uci"]
    moves = [{"ply": r["ply"], "uci": r["uci"], "clock_ms": r["clock_ms"],
              "time_class": r["time_class"],
              "time_control": r["time_control"]} for r in rows]
    _clock_spends(moves)
    spends = {m["ply"]: m.get("spent_ms") for m in moves}
    out = []
    burst_spans, run_start, run_end, run_len = [], None, None, 0

    def close_run() -> None:
        nonlocal run_start, run_end, run_len
        if run_len >= 2 and run_start is not None and run_end is not None:
            burst_spans.append({"from_ply": run_start, "to_ply": run_end,
                                "length": run_len})
        run_start, run_end, run_len = None, None, 0

    for r in rows:
        contested = (r["wc_before"] is not None
                     and DECISIVE_DIFF <= r["wc_before"] <= 1 - DECISIVE_DIFF)
        qual = (contested and r["wc_loss"] is not None
                and r["piece_count"] < 28 and not r["is_only_move"])
        perfect = bool(qual and r["wc_loss"] <= 0.02)
        spent = spends.get(r["ply"])
        fast = bool(perfect and spent is not None and spent < 2500)
        if fast:
            if run_start is None:
                run_start = r["ply"]
            run_end = r["ply"]
            run_len += 1
        else:
            close_run()
        if not qual:
            continue
        pid, rid = r["pid"], r["run_id"]
        cp1, mate1, pv1 = ev.get((pid, rid, 1), (None, None, None))
        cp2, mate2, pv2 = ev.get((pid, rid, 2), (None, None, None))
        _, _, pv3 = ev.get((pid, rid, 3), (None, None, None))
        top3 = {_pv_head(pv1), _pv_head(pv2), _pv_head(pv3)}
        top3.discard(None)
        margin = (abs(cp1 - cp2) if cp1 is not None and cp2 is not None
                  and mate1 is None and mate2 is None else None)
        maia_top = maia.get(pid)
        out.append({
            "ply": r["ply"],
            "wc_loss": round(r["wc_loss"], 4),
            "spent_ms": spent,
            "margin_cp": margin,
            "perfect": perfect,
            "fast_perfect": fast,
            "maia_match": bool(maia_top and r["uci"] == maia_top),
            "in_top3": bool(r["uci"] and r["uci"] in top3),
            "maia_top1": maia_top,
        })
    close_run()
    return {"side": side, "moves": out, "burst_spans": burst_spans}
