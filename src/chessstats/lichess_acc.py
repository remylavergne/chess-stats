"""Lichess accuracy metric (mirrors lila modules/analyse/src/main/AccuracyPercent
.scala and scalachess core/src/main/scala/eval.scala WinPercent).

Pure functions, no DB access — like label policies this is a recompute over
cached evaluations (D-4), never new engine work. Pieces:

1. win_percent: white-POV win percent of a position,
   50 + 50*(2/(1+exp(-0.00368208*cp))-1), cp clamped to +-1000; mate scores
   saturate at the ceiling with the mate's sign (WinPercent.fromCentiPawns).
2. move_accuracy: 100 if the mover's win% did not drop, else the curve-fit
   decay 103.167*e^(-0.043544*winDiff) - 3.167 + 1 (uncertainty bonus),
   clamped [0,100] (AccuracyPercent.fromWinPercents).
3. game_accuracy: per color, (volatility-weighted mean + harmonic mean)/2
   over that color's move accuracies (gameAccuracy): sliding windows over the
   white-POV win% sequence (window size ((n-1)/10) squeezed to 2..8) weight
   every pair inside with stddev(window win%) squeezed to 0.5..12.

Input convention (lila infosWithInitial + white-POV forceAsCp): the list is
[start position, after ply 1, after ply 2, ...], each entry (cp, mate_in)
WHITE-POV (mate_in>0 = white delivers). The test suite ports lila's
AccuracyPercentTest goldens through game_accuracy directly.
"""
from __future__ import annotations

import math

WIN_CHANCE_K = 0.00368208      # scalachess WinPercent.MULTIPLIER
CP_CEILING = 1000.0            # scalachess Eval.Cp.CEILING
ACC_A = 103.1668100711649      # lila scipy curve_fit constants over
ACC_K = 0.04354415386753951    # [(0,100),(5,75),(10,60),(20,42),(40,20),
ACC_B = -3.166924740191411     # (60,5),(80,0),(90,0),(100,0)] (in-code comment)
UNCERTAINTY_BONUS = 1.0

INITIAL_CP = 15.0              # lila evals.legacyInitial


def win_percent(cp: float, mate_in: int | None = None) -> float:
    """Win percent (POV of cp's sign) of a position, 0..100."""
    if mate_in is not None:
        ceiled = CP_CEILING if mate_in > 0 else -CP_CEILING
    else:
        ceiled = min(max(cp, -CP_CEILING), CP_CEILING)
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-WIN_CHANCE_K * ceiled)) - 1.0)


def move_accuracy(before: float, after: float) -> float:
    """Lichess per-move accuracy from mover-POV win% before/after."""
    if after >= before:
        return 100.0
    raw = ACC_A * math.exp(-ACC_K * (before - after)) + ACC_B
    return min(max(raw + UNCERTAINTY_BONUS, 0.0), 100.0)


def _squeeze(x: float, lo: float, hi: float) -> float:
    return min(max(x, lo), hi)


def _stddev(values: list[float]) -> float:
    n = len(values)
    mean = sum(values) / n
    return math.sqrt(sum((x - mean) ** 2 for x in values) / n)


def game_accuracy(white_pov: list[tuple[float | None, int | None]],
                  start_white: bool = True) -> dict[str, float | None]:
    """Per-color lichess game accuracy (white/black -> 0..100 or None).

    white_pov: infosWithInitial order — start eval then one entry per played
    ply — white-POV (cp, mate_in); entries with cp=None and mate_in=None are
    missing evals (pair skipped). Pair i covers evals (i, i+1); its mover is
    white iff (i % 2 == 0) == start_white (lila Color.fromWhite).
    """
    out: dict[str, float | None] = {"white": None, "black": None}
    n = len(white_pov)
    if n < 3:  # <2 moves: lila returns None (needs at least two pairs)
        return out
    wps: list[float | None] = []
    for cp, mate in white_pov:
        wps.append(None if cp is None and mate is None
                   else win_percent(cp if cp is not None else 0.0, mate))

    window_size = _squeeze((n - 1) // 10, 2, 8)
    windows = [wps[:window_size]] * (min(window_size, n) - 2)
    windows += [wps[i:i + window_size] for i in range(n - window_size + 1)]
    weights: list[float | None] = []
    for win in windows:
        vals = [w for w in win if w is not None]
        weights.append(_squeeze(_stddev(vals), 0.5, 12.0)
                       if len(vals) == len(win) else None)

    pairs: dict[str, list[tuple[float, float]]] = {"white": [], "black": []}
    for i in range(n - 1):
        prev, nxt, weight = wps[i], wps[i + 1], weights[i]
        if prev is None or nxt is None or weight is None:
            continue
        color = "white" if (i % 2 == 0) == start_white else "black"
        # lila: color.fold(p, n) -> mover-POV before/after
        b, a = (prev, nxt) if color == "white" else (100.0 - prev, 100.0 - nxt)
        pairs[color].append((move_accuracy(b, a), weight))

    for color, items in pairs.items():
        if not items:
            continue
        wsum = sum(w for _, w in items)
        weighted = sum(acc * w for acc, w in items) / wsum
        harmonic = len(items) / sum(1.0 / max(1.0, acc) for acc, _ in items)
        out[color] = (weighted + harmonic) / 2.0
    return out


# --------------------------------------------------------------------- DB glue

def recompute(conn, game_ids: list[int] | None = None) -> int:
    """Upsert game_lichess_accuracy from cached multipv-1 evals (D-4: pure
    recompute over the eval cache, no engine). Uses each game's *complete*
    standard run from analysis_state; a game without one is skipped.
    Returns number of games written."""
    import time

    if game_ids is None:
        game_ids = [r["game_id"] for r in conn.execute(
            "SELECT game_id FROM analysis_state WHERE status='complete'")]
    written = 0
    for gid in game_ids:
        run = conn.execute(
            "SELECT eval_run_id FROM analysis_state WHERE game_id=? "
            "AND status='complete'", (gid,)).fetchone()
        moves = conn.execute(
            "SELECT played_position_id, next_position_id FROM move "
            "WHERE game_id=? ORDER BY ply", (gid,)).fetchall()
        if not run or not moves:
            continue
        pos_ids = [moves[0]["played_position_id"],
                   *(m["next_position_id"] for m in moves)]
        marks = ",".join("?" * len(set(pos_ids)))
        evs = {r["position_id"]: (r["cp"], r["mate_in"]) for r in conn.execute(
            f"SELECT position_id, cp, mate_in FROM evaluation "
            f"WHERE eval_run_id=? AND multipv=1 AND position_id IN ({marks})",
            (run["eval_run_id"], *set(pos_ids)))}
        turns = {r["id"]: r["fen"].split()[1] == "w" for r in conn.execute(
            f"SELECT id, fen FROM position WHERE id IN ({marks})",
            tuple(set(pos_ids)))}
        white_pov: list[tuple[float | None, int | None]] = []
        for pid in pos_ids:  # stored cp/mate_in are side-to-move POV
            ev = evs.get(pid)
            if ev is None:
                white_pov.append((None, None))
                continue
            cp, mate = ev
            if not turns.get(pid, True):  # black to move -> flip to white POV
                cp = -cp if cp is not None else None
                mate = -mate if mate is not None else None
            white_pov.append((cp, mate))
        acc = game_accuracy(white_pov)
        conn.execute(
            "INSERT OR REPLACE INTO game_lichess_accuracy"
            "(game_id,eval_run_id,white,black,computed_utc) VALUES (?,?,?,?,?)",
            (gid, run["eval_run_id"], acc["white"], acc["black"],
             int(time.time() * 1000)))
        written += 1
    conn.commit()
    return written
