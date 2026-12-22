"""Deep play analysis — kaladin-inspired features over the precomputed cache.

Deterministic, no LLM, no Stockfish re-run (same contract as stats.py, D-5/D-19):
every number is a pure aggregate over already-stored tables (move, position,
evaluation, move_label, opening, game) that a coach narrative can cite verbatim.
Five features, each fast (indexed SQL + light Python, per-account) and explicit
(value + reason + concrete example):

  material_trajectory  material standing over the game, by phase, worst exchanges
  eval_curve           win-probability shape: swings, chokes, comebacks, clarity
  missed_alternatives  "what else was there": engine top-choice rate, forced-ness
  recent_form          rolling windows + trend slope: "am I improving?"
  deep_analysis        the unified report tying all of the above together

Material uses a direct FEN-placement parse (no chess.Board): ~6x faster than
building boards and asserted equal to analysis.material_balance in
tests/test_deep_analysis.py. Nothing here re-runs the engine or calls an LLM.
"""
from __future__ import annotations

import json
import sqlite3
import threading

from . import stats
from .stats import _self_player, _policy, ACC_SQL, _PHASE_CASE

# Piece values mirror analysis.PIECE_VALUE (king = 0: material excludes it).
_FEN_VAL = {"p": 1, "n": 3, "b": 3, "r": 5, "q": 9, "k": 0}
# Phase thresholds mirror stats._PHASE_CASE (position.piece_count).
_PHASE_OPENING, _PHASE_MIDDLEGAME = 28, 16
# Win-chance bands for the eval-curve clarity split.
_CLEAR, _BALANCED_BAND = 0.65, 0.10
# A momentum swing bigger than this (between two of my moves) counts as a swing.
_SWING = 0.25
# Choke / comeback win-chance gates.
_WON, _LOST = 0.60, 0.35
# "Am I improving?" is flat below this accuracy move per 30 days.
_FLAT_PER_MONTH = 0.5


def _fen_material(fen: str) -> tuple[int, int]:
    """(white, black) material from the FEN placement field — a direct parse, no
    chess.Board. Asserted against analysis.material_balance in tests."""
    white = black = 0
    for ch in fen.split(" ", 1)[0]:
        if ch == "/" or ch.isdigit():
            continue
        val = _FEN_VAL[ch.lower()]
        if ch.isupper():
            white += val
        else:
            black += val
    return white, black


def _balance(fen: str, color: str) -> int:
    """Material balance from `color`'s point of view (positive = ahead)."""
    w, b = _fen_material(fen)
    return (w - b) if color == "white" else (b - w)


def _phase(piece_count: int) -> str:
    if piece_count >= _PHASE_OPENING:
        return "opening"
    if piece_count >= _PHASE_MIDDLEGAME:
        return "middlegame"
    return "endgame"


def _window(months: int, time_class: str | None) -> tuple[str, list]:
    """Shared game-window WHERE fragment: months inlined (int-cast, like
    stats.py), time_class parameterised."""
    where, params = "", []
    if months:
        where += (" AND g.start_utc >= strftime('%s','now','-{} months')*1000"
                  .format(int(months)))
    if time_class and time_class != "all":
        where += " AND g.time_class=?"
        params.append(time_class)
    return where, params


def _my_result(result: str, color: str) -> str:
    if result == "draw":
        return "draw"
    won = ((result == "white" and color == "white")
           or (result == "black" and color == "black"))
    return "win" if won else "loss"


def _engine_best(reason: str | None) -> dict | None:
    """The engine's preferred move, lifted out of the stored label reason JSON
    (populated only when the played move was not the engine's top choice)."""
    if not reason:
        return None
    try:
        d = json.loads(reason)
    except (ValueError, TypeError):
        return None
    out = {k: d[k] for k in ("engine_best_uci", "engine_best_san", "engine_line")
           if d.get(k)}
    return out or None


# --------------------------------------------------------------- material ----

def material_trajectory(conn: sqlite3.Connection, account: str,
                        policy: str = "chesscom_like_v2", months: int = 0,
                        time_class: str | None = None) -> dict:
    """Material standing over the game from my side: average balance per phase,
    how often I am materially ahead/down, the worst exchanges where I lost at
    least a piece's worth of material, and my average closing balance. Pure FEN
    math on stored positions — no engine, no LLM."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    where, params = _window(months, time_class)
    rows = conn.execute(
        f"""SELECT m.game_id, m.ply, m.san AS san, gp.color AS color, g.result,
                   pp.fen AS fen_before, np.fen AS fen_after,
                   pos.piece_count AS piece_count, ml.label AS label
            FROM move m
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            JOIN position pp ON pp.id = m.played_position_id
            JOIN position pos ON pos.id = m.played_position_id
            LEFT JOIN position np ON np.id = m.next_position_id
            LEFT JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            WHERE gp.player_id = ?{where}
            ORDER BY m.game_id, m.ply""",
        (pol, me, *params)).fetchall()

    phase_bal: dict[str, list[int]] = {"opening": [], "middlegame": [], "endgame": []}
    games: dict[int, list] = {}
    for r in rows:
        color = r["color"]
        bal = _balance(r["fen_before"], color)
        phase_bal[_phase(r["piece_count"])].append(bal)
        games.setdefault(r["game_id"], []).append(
            (r["ply"], bal, _phase(r["piece_count"]), r["label"], r["san"]))
    drops: list[dict] = []
    closing: list[int] = []
    for gid, seq in games.items():
        closing.append(seq[-1][1])
        for (ply0, bal0, ph0, lab0, san0), (ply1, bal1, _ph1, _lab1, _san1) in \
                zip(seq, seq[1:]):
            delta = bal1 - bal0
            # the balance delta spans my move + the opponent's reply, so only
            # attribute it when MY move was the error (a clean Best/Good move
            # followed by an opponent promotion is not my drop)
            if delta <= -2 and lab0 in ("blunder", "mistake", "inaccuracy"):
                drops.append({"game_id": gid, "ply": ply0, "move_no": ply0 // 2 + 1,
                              "san": san0, "phase": ph0, "drop": delta,
                              "label": lab0})
    drops.sort(key=lambda d: d["drop"])
    return {
        "policy": policy,
        "games": len(games),
        "plies": len(rows),
        "by_phase": [
            {"phase": ph, "plies": len(v),
             "avg_balance": round(sum(v) / len(v), 2),
             "ahead_pct": round(100 * sum(1 for x in v if x >= 2) / len(v), 1),
             "down_pct": round(100 * sum(1 for x in v if x <= -2) / len(v), 1)}
            for ph, v in phase_bal.items() if v
        ],
        "avg_closing_balance": (round(sum(closing) / len(closing), 2)
                                if closing else None),
        "material_losses": len(drops),
        "worst_drops": drops[:5],
    }


# -------------------------------------------------------------- eval curve ---

def eval_curve(conn: sqlite3.Connection, account: str,
               policy: str = "chesscom_like_v2", months: int = 0,
               time_class: str | None = None) -> dict:
    """The shape of my win-probability over the game (my point of view): how
    much it moves between my turns (volatility), big momentum swings, chokes
    (clearly winning then losing) and comebacks, and how clear vs balanced my
    positions were. From move_label wc_before/wc_after — no engine, no LLM."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    where, params = _window(months, time_class)
    rows = conn.execute(
        f"""SELECT m.game_id, m.ply, gp.color AS color, g.result,
                   ml.wc_before, ml.wc_after
            FROM move m
            JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id = ?{where}
            ORDER BY m.game_id, m.ply""",
        (pol, me, *params)).fetchall()

    games: dict[int, dict] = {}
    for r in rows:
        g = games.setdefault(r["game_id"],
                             {"wc": [], "result": _my_result(r["result"], r["color"])})
        g["wc"].append(r["wc_before"])
    all_wc = [w for g in games.values() for w in g["wc"]]
    deltas: list[float] = []
    swings = 0
    for g in games.values():
        for a, b in zip(g["wc"], g["wc"][1:]):
            d = b - a
            deltas.append(abs(d))
            if abs(d) >= _SWING:
                swings += 1
    chokes = comebacks = my_losses = my_wins = 0
    for g in games.values():
        peak, trough = max(g["wc"]), min(g["wc"])
        if g["result"] == "loss":
            my_losses += 1
            if peak >= _WON:
                chokes += 1
        elif g["result"] == "win":
            my_wins += 1
            if trough <= _LOST:
                comebacks += 1
    n_wc = len(all_wc)
    return {
        "policy": policy,
        "games": len(games),
        "plies": n_wc,
        "avg_wc": round(sum(all_wc) / n_wc, 3) if n_wc else None,
        "volatility": round(sum(deltas) / len(deltas), 3) if deltas else None,
        "big_swings": swings,
        "big_swings_per_game": round(swings / len(games), 2) if games else None,
        "clear_pct": (round(100 * sum(1 for w in all_wc
                                      if w >= _CLEAR or w <= 1 - _CLEAR) / n_wc, 1)
                      if n_wc else None),
        "balanced_pct": (round(100 * sum(1 for w in all_wc
                                         if abs(w - 0.5) <= _BALANCED_BAND) / n_wc, 1)
                         if n_wc else None),
        "chokes": chokes,
        "chokes_per_loss": round(chokes / my_losses, 2) if my_losses else None,
        "comebacks": comebacks,
        "comebacks_per_win": round(comebacks / my_wins, 2) if my_wins else None,
    }


# ----------------------------------------------------- missed alternatives ----

def missed_alternatives(conn: sqlite3.Connection, account: str,
                        policy: str = "chesscom_like_v2", months: int = 0,
                        time_class: str | None = None) -> dict:
    """'What else was there': how often I played the engine's top choice, how
    forced my positions were, the average centipawn cost of the next-best line,
    and my costliest errors with the move the engine preferred (lifted from the
    stored reason JSON). From the multipv cache — no engine re-run, no LLM."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    where, params = _window(months, time_class)
    rows = conn.execute(
        f"""SELECT m.game_id, m.ply, m.san, m.uci, ml.label, ml.wc_loss,
                   ml.is_only_move, ml.reason,
                   e1.pv AS pv1, e1.cp AS cp1, e2.cp AS cp2
            FROM move m
            JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            JOIN evaluation e1 ON e1.position_id = m.played_position_id
                 AND e1.eval_run_id = ml.eval_run_id AND e1.multipv = 1
            LEFT JOIN evaluation e2 ON e2.position_id = m.played_position_id
                 AND e2.eval_run_id = ml.eval_run_id AND e2.multipv = 2
            WHERE gp.player_id = ?{where}""",
        (pol, me, *params)).fetchall()

    n = len(rows)
    best = only = 0
    alt_gaps: list[int] = []
    label_counts: dict[str, int] = {}
    err_wc: dict[str, list[float]] = {}
    worst: list[dict] = []
    for r in rows:
        lab = r["label"]
        label_counts[lab] = label_counts.get(lab, 0) + 1
        pv1 = (r["pv1"] or "").split()
        if pv1 and pv1[0] == r["uci"]:
            best += 1
        if r["is_only_move"]:
            only += 1
        if r["cp1"] is not None and r["cp2"] is not None:
            alt_gaps.append(r["cp1"] - r["cp2"])
        if lab in ("blunder", "mistake"):
            err_wc.setdefault(lab, []).append(r["wc_loss"])
            worst.append({"game_id": r["game_id"], "ply": r["ply"],
                          "move_no": r["ply"] // 2 + 1, "label": lab,
                          "played_san": r["san"],
                          "wc_loss": round(r["wc_loss"], 3),
                          "engine_best": _engine_best(r["reason"])})
    worst.sort(key=lambda w: -w["wc_loss"])
    return {
        "policy": policy,
        "moves": n,
        "engine_top_rate": round(100 * best / n, 1) if n else None,
        "forced_pct": round(100 * only / n, 1) if n else None,
        "alt_gap_avg_cp": round(sum(alt_gaps) / len(alt_gaps), 1) if alt_gaps else None,
        "label_counts": label_counts,
        "error_cost": {lab: {"count": len(v), "avg_wc_loss": round(sum(v) / len(v), 3)}
                       for lab, v in err_wc.items()},
        "worst_errors": worst[:5],
    }


# ------------------------------------------------------------- recent form ---

def _lin_slope(xs: list[float], ys: list[float]) -> float | None:
    """Least-squares slope of ys over xs. None when degenerate (<2 pts, flat x)."""
    n = len(xs)
    if n < 2:
        return None
    mx, my = sum(xs) / n, sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    den = sum((x - mx) ** 2 for x in xs)
    return None if den == 0 else num / den


def recent_form(conn: sqlite3.Connection, account: str,
                policy: str = "chesscom_like_v2", time_class: str | None = None,
                windows: tuple[int, ...] = (30, 90, 180)) -> dict:
    """'Am I improving?': accuracy / errors-per-game / score in trailing windows
    anchored at my most recent game (a sync gap does not zero the present), plus
    the least-squares slope of per-game accuracy over time. Extends
    week_over_week to a longer horizon. No engine, no LLM."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    anchor = conn.execute(
        "SELECT MAX(g.start_utc) AS t FROM game g JOIN game_player gp"
        " ON gp.game_id=g.id WHERE gp.player_id=?", (me,)).fetchone()["t"]
    if anchor is None:
        return {"anchor": None, "windows": [], "trend": None}
    DAY = 86_400_000
    tc_sql, tc_params = ("", [])
    if time_class and time_class != "all":
        tc_sql, tc_params = " AND g.time_class=?", [time_class]

    out: list[dict] = []
    for days in windows:
        t_lo = anchor - days * DAY + 1
        agg = conn.execute(
            f"""SELECT COUNT(DISTINCT g.id) AS games, COUNT(*) AS plies,
                       {ACC_SQL} AS accuracy,
                       SUM(ml.label IN ('blunder','mistake')) AS big
                FROM move m
                JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                     AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                           WHERE game_id = m.game_id
                                           AND status = 'complete')
                JOIN game g ON g.id = m.game_id
                JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                     (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                WHERE gp.player_id = ? AND g.start_utc >= ? AND g.start_utc < ?
                      {tc_sql}""",
            [pol, me, t_lo, anchor + 1, *tc_params]).fetchone()
        score = conn.execute(
            f"""SELECT COUNT(*) AS games,
                       SUM(CASE WHEN (g.result='white' AND gp.color='white')
                                 OR (g.result='black' AND gp.color='black')
                            THEN 1 ELSE 0 END) AS wins,
                       SUM(g.result='draw') AS draws
                FROM game g JOIN game_player gp ON gp.game_id = g.id
                WHERE gp.player_id = ? AND g.start_utc >= ? AND g.start_utc < ?
                      {tc_sql}""",
            [me, t_lo, anchor + 1, *tc_params]).fetchone()
        ng = score["games"]
        out.append({
            "days": days, "from_utc": t_lo, "to_utc": anchor + 1,
            "games": ng, "analyzed_games": agg["games"], "plies": agg["plies"],
            "accuracy": (round(agg["accuracy"], 1)
                         if agg["accuracy"] is not None else None),
            "errors_per_game": round(agg["big"] / ng, 2) if ng else None,
            "score_pct": (round(100 * (score["wins"] + 0.5 * score["draws"]) / ng, 1)
                          if ng else None),
        })
    # trend: per-game accuracy against time (days relative to the anchor)
    grows = conn.execute(
        f"""SELECT g.start_utc, {ACC_SQL} AS accuracy
            FROM move m
            JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id = ?{tc_sql}
            GROUP BY g.id ORDER BY g.start_utc""",
        [pol, me, *tc_params]).fetchall()
    pts = [(r["start_utc"], r["accuracy"]) for r in grows
           if r["accuracy"] is not None]
    xs = [(t - anchor) / DAY for t, _ in pts]
    ys = [a for _, a in pts]
    slope = _lin_slope(xs, ys)
    per_month = round(slope * 30, 2) if slope is not None else None
    direction = ("flat" if per_month is None or abs(per_month) < _FLAT_PER_MONTH
                 else "improving" if per_month > 0 else "declining")
    return {"anchor": anchor, "windows": out,
            "trend": {"games": len(grows), "slope_per_30d": per_month,
                      "direction": direction}}


# -------------------------------------------------------- unified report -----

def _error_shape(conn: sqlite3.Connection, account: str, policy: str,
                 months: int, time_class: str | None) -> dict:
    """Windowed error shape (phase x clock) for the unified report — mirrors
    stats.error_profile but honours the months/time_class window."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    where, params = _window(months, time_class)
    phase = conn.execute(
        f"""SELECT {_PHASE_CASE} AS phase, ml.label AS label, COUNT(*) AS n
            FROM move m
            JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            JOIN position pos ON pos.id = m.played_position_id
            WHERE gp.player_id = ?
                  AND ml.label IN ('blunder','mistake','inaccuracy'){where}
            GROUP BY phase, label""", (pol, me, *params)).fetchall()
    clock = conn.execute(
        f"""SELECT CASE WHEN m.clock_ms IS NULL THEN 'no_clock'
                        WHEN m.clock_ms < 10000 THEN '<10s'
                        WHEN m.clock_ms < 30000 THEN '10-30s'
                        ELSE '>30s' END AS bucket,
                   COUNT(*) AS plies,
                   SUM(ml.label IN ('blunder','mistake')) AS big
            FROM move m
            JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 AND ml.eval_run_id = (SELECT eval_run_id FROM analysis_state
                                       WHERE game_id = m.game_id
                                       AND status = 'complete')
            JOIN game g ON g.id = m.game_id
            JOIN game_player gp ON gp.game_id = g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id = ?{where} AND g.time_class != 'daily'
            GROUP BY bucket""", (pol, me, *params)).fetchall()
    return {
        "by_phase": [{"phase": r["phase"], "label": r["label"], "n": r["n"]}
                     for r in phase],
        "by_clock": [{"bucket": r["bucket"], "plies": r["plies"],
                      "error_rate": (round(r["big"] / r["plies"], 3)
                                     if r["plies"] else None)}
                     for r in clock],
    }


# Memoized unified report: the endpoint gets hammered with the same
# (account, policy, months, time_class) over and over, and the report is
# deterministic and DB-derived, so a dict cache skips the whole rebuild
# (~0.3 s → ~0 s on hit). Invalidated alongside the trend/level caches
# when analysis moves labels or an account is wiped.
_DEEP_CACHE: dict[tuple, dict] = {}
_DEEP_LOCK = threading.Lock()


def invalidate_deep_cache() -> None:
    with _DEEP_LOCK:
        _DEEP_CACHE.clear()


def deep_analysis(conn: sqlite3.Connection, account: str,
                  policy: str = "chesscom_like_v2", months: int = 0,
                  time_class: str | None = None) -> dict:
    """The unified deep-analysis report: the four kaladin-inspired features plus
    a compact context block (headline overview, costliest decisions, windowed
    phase/clock error shape, top openings). Deterministic and citable end to
    end; built entirely on precomputed tables so it stays well inside the
    latency budget. The LLM narrative, if any, is a separate layer (D-5)."""
    key = (account, policy, months, time_class)
    with _DEEP_LOCK:
        hit = _DEEP_CACHE.get(key)
    if hit is not None:
        return hit
    out = {
        "account": account, "policy": policy,
        "window": {"months": months, "time_class": time_class},
        "material": material_trajectory(conn, account, policy, months, time_class),
        "eval_curve": eval_curve(conn, account, policy, months, time_class),
        "alternatives": missed_alternatives(conn, account, policy, months, time_class),
        "form": recent_form(conn, account, policy, time_class),
        "context": {
            "overview": stats.overview(conn, account, policy=policy),
            "turning_points": stats.turning_points(
                conn, account, months=months, policy=policy,
                time_class=time_class, limit=5),
            "error_shape": _error_shape(conn, account, policy, months, time_class),
            "top_openings": stats.repertoire(
                conn, account, limit=5, policy=policy),
        },
    }
    with _DEEP_LOCK:
        _DEEP_CACHE[key] = out
    return out