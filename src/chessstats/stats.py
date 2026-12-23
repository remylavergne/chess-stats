"""Dashboard stats layer: deterministic aggregates over label tables. The LLM
never lives here (D-5/D-19): everything returned is a number or a count that
the coach report (phase 4) will later consume verbatim.

All queries take a policy name and an account ("self") so one DB with several
sources/policies stays unambiguous. Accuracy uses the D-7 addendum model
(penalty = min(cap, scale*wc_loss); acc = 100*(1 - mean penalty)); the SQLite
expression below mirrors labeling.accuracy_from_losses exactly — asserted in
tests/test_dashboard.py.
"""
from __future__ import annotations

import datetime
import json
import sqlite3
import threading
import time

from chessstats.db import session_for
from . import gameno

ACC_SQL = "100.0 * (1.0 - AVG(MIN(1.5, 10.0 * MAX(0.0, ml.wc_loss))))"

LABELS = ["brilliant", "best", "excellent", "good",
          "inaccuracy", "mistake", "blunder"]

# phase buckets off position.piece_count (D-6 accelerator already stored):
# 28+ = opening-ish (both sides developed <2 pieces on average), <16 endgame.
_PHASE_CASE = ("CASE WHEN pos.piece_count >= 28 THEN 'opening' "
               "WHEN pos.piece_count >= 16 THEN 'middlegame' "
               "ELSE 'endgame' END")


def _self_player(conn: sqlite3.Connection, account: str) -> int:
    # a handle OR a profile name resolves to its session's canonical self
    # player — same rules as the rest of the API (db.session_for): handle
    # lookup first, then the player-name fallback for handleless profiles
    sess = session_for(conn, account)
    if sess is None:
        raise KeyError(f"no self player for account {account!r}")
    return sess["self_player_id"]


def _policy(conn: sqlite3.Connection, policy: str) -> int:
    row = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not row:
        raise KeyError(f"policy {policy!r} not found")
    return row["id"]


def overview(conn: sqlite3.Connection, account: str,
             policy: str = "chesscom_like_v2") -> dict:
    me, pol = _self_player(conn, account), _policy(conn, policy)
    games = conn.execute(
        """SELECT COUNT(DISTINCT g.id) AS n,
                  SUM(CASE WHEN (g.result='white' AND gp.color='white')
                             OR (g.result='black' AND gp.color='black')
                        THEN 1 ELSE 0 END) AS wins,
                  SUM(g.result='draw') AS draws
           FROM game g JOIN game_player gp ON gp.game_id=g.id
           WHERE gp.player_id=?""", (me,)).fetchone()
    acc = conn.execute(
        f"""SELECT gp.color AS color, {ACC_SQL} AS accuracy, COUNT(*) AS plies
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=? GROUP BY gp.color""", (pol, me)).fetchall()
    labels = conn.execute(
        """SELECT ml.label AS label, COUNT(*) AS n
           FROM move m JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
           JOIN game g ON g.id=m.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           WHERE gp.player_id=? GROUP BY ml.label""", (pol, me)).fetchall()
    # total big errors over ALL analyzed games (clean games count in the
    # denominator; averaging per error-bearing game inflated the tile)
    big_errors = conn.execute(
        """SELECT SUM(ml.label IN ('blunder','mistake')) AS errs,
                  COUNT(DISTINCT g.id) AS analyzed
           FROM move m
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
           JOIN game g ON g.id=m.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           WHERE gp.player_id=?""", (pol, me)).fetchone()
    # lichess-scale accuracy (game_lichess_accuracy: one row per analyzed
    # game; AVG over the games where this account played that color)
    lacc = conn.execute(
        """SELECT gp.color AS color,
                  AVG(CASE WHEN gp.color='white' THEN gla.white
                       ELSE gla.black END) AS acc
           FROM game g
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
           JOIN game_lichess_accuracy gla ON gla.game_id=g.id
           GROUP BY gp.color""", (me,)).fetchall()
    n = games["n"]
    return {
        "account": account, "policy": policy,
        "games": n, "wins": games["wins"], "draws": games["draws"],
        "losses": n - games["wins"] - games["draws"],
        "score_pct": round(100.0 * (games["wins"] + 0.5 * games["draws"]) / n, 1)
        if n else 0.0,
        "accuracy": {r["color"]: round(r["accuracy"], 1) for r in acc},
        "lichess_accuracy": {r["color"]: round(r["acc"], 1)
                             for r in lacc if r["acc"] is not None},
        "plies": {r["color"]: r["plies"] for r in acc},
        "big_errors_per_game": round(big_errors["errs"] / big_errors["analyzed"], 2)
        if big_errors["analyzed"] else 0.0,
        "label_counts": {r["label"]: r["n"] for r in labels},
    }


def accuracy_trend(conn: sqlite3.Connection, account: str, months: int = 0,
                   policy: str = "chesscom_like_v2",
                   time_class: str | None = None) -> list[dict]:
    """Per-game accuracy for SELF, oldest first; months>0 trims the window."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    params = [pol, me]
    where = "WHERE gp.player_id=?"
    if months:
        where += (" AND g.start_utc >= "
                  "strftime('%s','now','-{} months')*1000").format(int(months))
    if time_class and time_class != "all":
        where += " AND g.time_class=?"
        params.append(time_class)
    rows = conn.execute(
        f"""SELECT g.id AS game_id, g.start_utc, g.time_class, g.result, g.source,
                   g.source_extra,
                   gp.color AS color, gp.rating AS rating,
                   {ACC_SQL} AS accuracy, COUNT(*) AS plies,
                   SUM(ml.label='blunder') AS blunders,
                   SUM(ml.label='mistake') AS mistakes,
                   CASE WHEN gp.color='white' THEN gla.white ELSE gla.black
                   END AS lichess_accuracy
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            LEFT JOIN game_lichess_accuracy gla ON gla.game_id=g.id
            {where}
            GROUP BY g.id, gp.color
            ORDER BY g.start_utc""", params).fetchall()
    out = []
    for r in rows:
        out.append({
            "game_id": r["game_id"], "start_utc": r["start_utc"],
            "time_class": r["time_class"], "color": r["color"],
            "source": r["source"],
            "rating": r["rating"], "accuracy": round(r["accuracy"], 1),
            "posted_accuracy": _posted_accuracy(r["source"], r["source_extra"], r["color"]),
            "lichess_accuracy": None if r["lichess_accuracy"] is None
            else round(r["lichess_accuracy"], 1),
            "plies": r["plies"], "blunders": r["blunders"],
            "mistakes": r["mistakes"],
            "result": "win" if ((r["result"] == "white" and r["color"] == "white")
                                 or (r["result"] == "black" and r["color"] == "black"))
            else ("draw" if r["result"] == "draw" else "loss")})
    return out


def _posted_accuracy(source: str | None, source_extra: str | None,
                     color: str) -> float | None:
    """The accuracy the platform itself published for this player's side.

    Only chess.com exposes it (archive `accuracies: {white, black}`), kept on
    the game in source_extra. Lichess' public API/PGN has no per-game
    accuracy, so lichess rows always stay None.
    """
    if source != "chesscom" or not source_extra:
        return None
    try:
        acc = (json.loads(source_extra) or {}).get("accuracies") or {}
    except (ValueError, TypeError):
        return None
    v = acc.get(color)
    if v is None:
        return None
    try:
        return round(float(v), 1)
    except (TypeError, ValueError):
        return None


def repertoire(conn: sqlite3.Connection, account: str, limit: int = 30,
               policy: str = "chesscom_like_v2") -> list[dict]:
    """As-played repertoire: one row per (eco,name); SELF's score, accuracy,
    error rate and how early they leave book (deviation_ply)."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    rows = conn.execute(
        f"""SELECT o.eco AS eco, o.name AS name,
                   COUNT(DISTINCT g.id) AS games,
                   COUNT(DISTINCT CASE WHEN gp.color='white' THEN g.id END) AS as_white,
                   COUNT(DISTINCT CASE WHEN gp.color='black' THEN g.id END) AS as_black,
                   COUNT(DISTINCT CASE WHEN (g.result='white' AND gp.color='white')
                            OR (g.result='black' AND gp.color='black')
                        THEN g.id END) AS wins,
                   COUNT(DISTINCT CASE WHEN g.result='draw' THEN g.id END) AS draws,
                   AVG(o.deviation_ply) AS avg_dev,
                   {ACC_SQL} AS accuracy,
                   AVG(CASE WHEN gp.color='white' THEN gla.white
                        ELSE gla.black END) AS lichess_accuracy,
                   AVG(ml.wc_loss) AS avg_wc_loss,
                   SUM(ml.label IN ('blunder','mistake')) AS big_errors
            FROM opening o
            JOIN game g ON g.id=o.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
            JOIN move m ON m.game_id=g.id
             AND (m.ply % 2 = 0) = (gp.color='white')
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            LEFT JOIN game_lichess_accuracy gla ON gla.game_id=g.id
            GROUP BY o.eco, o.name
            ORDER BY games DESC, accuracy ASC LIMIT ?""",
        (me, pol, limit)).fetchall()
    return [{"eco": r["eco"], "name": r["name"], "games": r["games"],
             "as_white": r["as_white"], "as_black": r["as_black"],
             "wins": r["wins"], "draws": r["draws"],
             "losses": r["games"] - r["wins"] - r["draws"],
             "score_pct": round(100.0 * (r["wins"] + 0.5 * r["draws"]) / r["games"], 1),
             "accuracy": round(r["accuracy"], 1),
             "lichess_accuracy": None if r["lichess_accuracy"] is None
             else round(r["lichess_accuracy"], 1),
             "avg_wc_loss": round(r["avg_wc_loss"], 4),
             "errors_per_game": round(r["big_errors"] / r["games"], 2),
             "avg_deviation_ply": None if r["avg_dev"] is None else round(r["avg_dev"], 1)}
            for r in rows]


def error_profile(conn: sqlite3.Connection, account: str,
                  policy: str = "chesscom_like_v2") -> dict:
    """Raw labels -> training targets: errors by game phase, by piece moved,
    by time class, by clock pressure, and across the game's progression."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    base = """FROM move m
              JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
              JOIN game g ON g.id=m.game_id
              JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                   (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
              WHERE gp.player_id=?"""
    phase = conn.execute(
        f"""SELECT {_PHASE_CASE} AS phase, ml.label AS label, COUNT(*) AS n
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN position pos ON pos.id=m.played_position_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=?
            AND ml.label IN ('blunder','mistake','inaccuracy')
            GROUP BY phase, label""", (pol, me)).fetchall()
    by_class = conn.execute(
        f"""SELECT g.time_class AS time_class, ml.label AS label, COUNT(*) AS n
            {base} AND ml.label IN ('blunder','mistake')
            GROUP BY g.time_class, ml.label""", (pol, me)).fetchall()
    clocks = conn.execute(
        f"""SELECT CASE WHEN m.clock_ms IS NULL THEN 'no_clock'
                        WHEN m.clock_ms < 10000 THEN '<10s'
                        WHEN m.clock_ms < 30000 THEN '10-30s'
                        ELSE '>30s' END AS bucket,
                   COUNT(*) AS plies, AVG(ml.wc_loss) AS avg_wc_loss,
                   SUM(ml.label IN ('blunder','mistake')) AS big_errors
            {base} AND g.time_class != 'daily' GROUP BY bucket""", (pol, me)).fetchall()
    stage = conn.execute(
        f"""SELECT CAST(m.ply/20 AS INT)*20 AS start_ply, COUNT(*) AS plies,
                   AVG(ml.wc_loss) AS avg_wc_loss,
                   SUM(ml.label IN ('blunder','mistake')) AS big_errors
            {base} GROUP BY start_ply ORDER BY start_ply""", (pol, me)).fetchall()
    return {
        "by_phase": [{"phase": r["phase"], "label": r["label"], "n": r["n"]} for r in phase],
        "by_time_class": [{"time_class": r["time_class"], "label": r["label"], "n": r["n"]}
                          for r in by_class],
        "by_clock": [{"bucket": r["bucket"], "plies": r["plies"],
                      "avg_wc_loss": round(r["avg_wc_loss"], 4),
                      "error_rate": round(r["big_errors"] / r["plies"], 3)}
                     for r in clocks],
        "by_game_stage": [{"start_ply": r["start_ply"], "plies": r["plies"],
                           "avg_wc_loss": round(r["avg_wc_loss"], 4),
                           "big_errors": r["big_errors"]} for r in stage],
    }


def turning_points(conn: sqlite3.Connection, account: str, months: int = 0,
                   policy: str = "chesscom_like_v2",
                   time_class: str | None = None, limit: int = 30) -> list[dict]:
    """The costliest individual decisions in the window — the personal hall of
    shame worth drilling: every blunder and mistake, plus every "missed win"
    (gave up a >=65% position while the move itself was not flagged an error by
    the label policy — same rule as coach.is_missed_win). Ordered by
    win-chance cost."""
    from .coach import MISSED_WIN_BEFORE, MISSED_WIN_LOSS, NON_ERROR_LABELS
    me, pol = _self_player(conn, account), _policy(conn, policy)
    labels = ",".join("?" * len(NON_ERROR_LABELS))
    params = [pol, me, *NON_ERROR_LABELS, MISSED_WIN_BEFORE, MISSED_WIN_LOSS]
    where = f"""WHERE gp.player_id=?
               AND (ml.label IN ('blunder','mistake')
                    OR (ml.label IN ({labels})
                        AND ml.wc_before >= ? AND ml.wc_loss >= ?))"""
    if months:
        where += (" AND g.start_utc >= "
                  "strftime('%s','now','-{} months')*1000").format(int(months))
    if time_class and time_class != "all":
        where += " AND g.time_class=?"
        params.append(time_class)
    rows = conn.execute(
        f"""SELECT g.id AS game_id, g.start_utc, g.time_class, g.result,
                   gp.color AS color, m.ply, m.san, m.piece, ml.label,
                   ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_sac,
                   o.eco, o.name AS opening
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            LEFT JOIN opening o ON o.game_id=g.id
            {where}
            ORDER BY ml.wc_loss DESC LIMIT ?""", (*params, limit)).fetchall()
    return [{"game_id": r["game_id"], "start_utc": r["start_utc"],
             "time_class": r["time_class"], "result": r["result"],
             "color": r["color"], "ply": r["ply"], "san": r["san"],
             "piece": r["piece"], "label": r["label"],
             "kind": (r["label"] if r["label"] in ("blunder", "mistake")
                      else "missed_win"),
             "wc_before": round(r["wc_before"], 3),
             "wc_after": round(r["wc_after"], 3),
             "wc_loss_pct": round(r["wc_loss"] * 100, 1), "sac": bool(r["is_sac"]),
             "eco": r["eco"], "opening": r["opening"],
             "move_no": r["ply"] // 2 + 1}
            for r in rows]


MIN_GAME_MOVES = 8


def skill_axes(conn: sqlite3.Connection, account: str,
               policy: str = "chesscom_like_v2") -> dict:
    """Per-game skill axes (a game is a unit you can improve in one sitting).
    Each axis is per-100-moves so games of different length compare honestly;
    avg = your mean across games, best = your single best game — the radar is
    drawn against a personal ceiling, not an arbitrary 100."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    per_game = conn.execute(
        f"""SELECT g.id AS game_id, g.start_utc, COUNT(*) AS plies,
                   SUM(ml.label='blunder') AS blunders,
                   SUM(ml.label='mistake') AS mistakes,
                   SUM(ml.label='inaccuracy') AS inaccuracies,
                   SUM(ml.label IN ('best','brilliant')) AS bests,
                   SUM(CASE WHEN g.time_class != 'daily' AND m.clock_ms < 30000
                            AND ml.label IN ('blunder','mistake')
                            THEN 1 ELSE 0 END) AS rush_errors,
                   SUM(CASE WHEN g.time_class != 'daily'
                            AND m.clock_ms < 30000 THEN 1 ELSE 0 END) AS rush_plies,
                   AVG(CASE WHEN ml.wc_before>=0.65 AND ml.wc_loss>=0.03
                            THEN 1.0 ELSE 0.0 END)
                       AS blown
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=?
            GROUP BY g.id""", (pol, me)).fetchall()
    endgame = conn.execute(
        f"""SELECT g.id AS game_id,
                   SUM(ml.label IN ('blunder','mistake')) * 100.0 / COUNT(*)
                       AS err_per_100
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN position pos ON pos.id=m.played_position_id
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=? AND pos.piece_count < 16
            GROUP BY g.id HAVING COUNT(*) >= 4""", (pol, me)).fetchall()
    opening = conn.execute(
        f"""SELECT g.id AS game_id,
                   SUM(ml.label IN ('blunder','mistake')) * 100.0 / COUNT(*)
                       AS err_per_100
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN opening o ON o.game_id=g.id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.player_id=? AND m.ply < 16
            GROUP BY g.id HAVING COUNT(*) >= 4""", (pol, me)).fetchall()

    def axes_of(r) -> dict:
        n = r["plies"]
        return {
            "tactics": r["blunders"] * 100.0 / n,
            "consistency": r["inaccuracies"] * 100.0 / n,
            "vision": r["bests"] * 100.0 / n,
            "composure": (r["rush_errors"] * 100.0 / r["rush_plies"]
                          if r["rush_plies"] else None),
            "conversion": r["blown"] * 100.0,
        }

    def _month_key(ms: int) -> str:
        d = datetime.datetime.fromtimestamp(ms / 1000, datetime.UTC)
        return f"{d.year:04d}-{d.month:02d}"

    games = []
    eg = {r["game_id"]: r["err_per_100"] for r in endgame}
    op = {r["game_id"]: r["err_per_100"] for r in opening}
    for r in per_game:
        # a game with fewer than MIN_GAME_MOVES of your moves gives a
        # meaningless rate (e.g. 1 move, 1 best -> vision 100%) and would
        # anchor the radar's best/worst endpoints on an outlier
        if r["plies"] < MIN_GAME_MOVES:
            continue
        a = axes_of(r)
        a["openings"] = op.get(r["game_id"])
        a["endgame"] = eg.get(r["game_id"])
        a["month"] = _month_key(r["start_utc"])
        games.append(a)

    names = [
        {"key": "tactics", "name": "tactics", "higher_better": False,
         "hint": "blunders per 100 moves — lower is better"},
        {"key": "consistency", "name": "consistency", "higher_better": False,
         "hint": "inaccuracies per 100 moves — lower is better"},
        {"key": "vision", "name": "engine vision", "higher_better": True,
         "hint": "best/brilliant moves per 100 — higher is better"},
        {"key": "composure", "name": "time management", "higher_better": False,
         "hint": "big errors per 100 moves made with <30s left — lower is better"},
        {"key": "conversion", "name": "holding wins", "higher_better": False,
         "hint": "per 100 moves: how often a >=65% position was weakened "
                 "by 3+ points without the move itself being an error — "
                 "lower is better"},
        {"key": "openings", "name": "opening soundness", "higher_better": False,
         "hint": "blunders+mistakes per 100 moves in the first 8 moves — lower is better"},
        {"key": "endgame", "name": "endgame technique", "higher_better": False,
         "hint": "blunders+mistakes per 100 moves with <16 pieces — lower is better"},
    ]
    out = []
    for n in names:
        vals = [g[n["key"]] for g in games if g[n["key"]] is not None]
        if not vals:
            continue
        avg = sum(vals) / len(vals)
        best = max(vals) if n["higher_better"] else min(vals)
        worst = min(vals) if n["higher_better"] else max(vals)
        out.append({**n, "avg": round(avg, 2), "best": round(best, 2),
                    "worst": round(worst, 2), "games": len(vals)})

    # monthly history of each error axis — "is it actually improving?"
    months = sorted({g["month"] for g in games})
    history = []
    for mkey in months:
        grp = [g for g in games if g["month"] == mkey]
        row = {"month": mkey, "games": len(grp)}
        for n in names:
            vals = [g[n["key"]] for g in grp if g[n["key"]] is not None]
            row[n["key"]] = round(sum(vals) / len(vals), 2) if vals else None
        history.append(row)
    return {"games": len(games), "axes": out, "history": history}


# --------------------------------------------------------------- rating trend

def _score(r: sqlite3.Row) -> float:
    if r["result"] == "draw":
        return 0.5
    if (r["result"] == "white" and r["color"] == "white") or \
       (r["result"] == "black" and r["color"] == "black"):
        return 1.0
    return 0.0


def _expected(my: float, opp: float) -> float:
    return 1.0 / (1.0 + 10.0 ** ((opp - my) / 400.0))


def _ml_elo(rows: list[float], score: list[float]) -> float:
    """Maximum-likelihood rating: the R with sum(expected) == sum(actual).
    Bisection; returns a float even on saturated scores (clamped)."""
    tot = sum(score)
    if not rows:
        return 0.0
    lo, hi = -400.0, 3200.0
    for _ in range(80):
        mid = (lo + hi) / 2
        if sum(_expected(mid, o) for o in rows) > tot:
            hi = mid
        else:
            lo = mid
    return (lo + hi) / 2


def _bootstrap_ci(opp: list[float], score: list[float], iters: int = 300):
    import random
    n = len(opp)
    if n < 10:
        return None
    rng = random.Random(7)
    est = []
    for _ in range(iters):
        idx = [rng.randrange(n) for _ in range(n)]
        est.append(_ml_elo([opp[i] for i in idx], [score[i] for i in idx]))
    est.sort()
    return [round(est[int(0.025 * iters)]), round(est[int(0.975 * iters) - 1])]


ACC_FIT_MIN_R2 = 0.05


def _acc_fit(pairs: list[tuple[float, float]]) -> dict:
    """Least squares rating ~ intercept + slope*accuracy on the whole rated
    field (both colors), so we can ask: what rating does MY raw move accuracy
    map to in this field?"""
    n = len(pairs)
    if n < 20:
        return {"n": n}
    sx = sum(p[0] for p in pairs); sy = sum(p[1] for p in pairs)
    mx, my_ = sx / n, sy / n
    sxx = sum((p[0] - mx) ** 2 for p in pairs)
    sxy = sum((p[0] - mx) * (p[1] - my_) for p in pairs)
    slope = sxy / sxx if sxx else 0.0
    intercept = my_ - slope * mx
    syy = sum((p[1] - my_) ** 2 for p in pairs)
    r2 = (slope * sxy / syy) if syy and sxx else 0.0
    return {"n": n, "slope": round(slope, 3), "intercept": round(intercept, 1),
            "r2": round(r2, 3), "field_avg_accuracy": round(mx, 1)}


# rating_trend cost is dominated by _bootstrap_ci (~2s on the full library,
# re-run per request). Memoize the whole result per (account, window, class,
# exclude); analysis invalidates when labels move, an account wipe clears it.
_TREND_CACHE: dict[tuple, dict] = {}
_TREND_LOCK = threading.Lock()


def invalidate_trend_cache() -> None:
    """Drop cached rating-trend results; call after labels/analysis change or
    an account wipe."""
    with _TREND_LOCK:
        _TREND_CACHE.clear()


def rating_trend(conn: sqlite3.Connection, account: str, months: int = 0,
                 policy: str = "chesscom_like_v2",
                 time_class: str | None = None, k: int = 20,
                 exclude: list[str] | None = None) -> dict:
    """Memoized wrapper over _rating_trend_compute (read-only result)."""
    key = (account, int(months), policy, time_class, int(k),
           tuple(exclude or []))
    with _TREND_LOCK:
        hit = _TREND_CACHE.get(key)
    if hit is None:
        hit = _rating_trend_compute(conn, account, months, policy,
                                    time_class, k, exclude)
        with _TREND_LOCK:
            _TREND_CACHE[key] = hit
    return hit


def _rating_trend_compute(conn: sqlite3.Connection, account: str, months: int = 0,
                 policy: str = "chesscom_like_v2",
                 time_class: str | None = None, k: int = 20,
                 exclude: list[str] | None = None) -> dict:
    """Per-game posted rating vs OUR OWN computed ratings (engine facts only):
    - running_elo: Elo pass (K=20) over results vs posted opponent ratings;
    - ml_elo: max-likelihood rating reproducing the observed score;
    - accuracy-implied: linear fit of posted rating on per-game accuracy
      across the whole rated field, evaluated at our own accuracy.
    Points are oldest-first so the frontend can plot both lines directly.
    `exclude` drops whole time classes (points, estimates, peaks)."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    excl = [c for c in (exclude or []) if c]
    # Rated games of the account's main platform only: unrated/casual games
    # carry placeholder ratings (1500) and chess.com/lichess run separate
    # rating pools, so mixing them destroys the posted-rating line and the
    # all-time peaks.
    src_row = conn.execute(
        """SELECT g.source FROM game g JOIN game_player gp ON gp.game_id=g.id
           WHERE gp.player_id=? AND g.rated=1
           GROUP BY g.source ORDER BY COUNT(*) DESC, g.source LIMIT 1""",
        (me,)).fetchone()
    main_source = src_row["source"] if src_row else None
    params = [pol, me]
    where = "WHERE gp.player_id=? AND g.rated=1"
    if main_source:
        where += " AND g.source=?"
        params.append(main_source)
    if excl:
        where += f" AND COALESCE(g.time_class,'unknown') NOT IN ({','.join('?' * len(excl))})"
        params += excl
    if months:
        where += (" AND g.start_utc >= "
                  "strftime('%s','now','-{} months')*1000").format(int(months))
    if time_class and time_class != "all":
        where += " AND g.time_class=?"
        params.append(time_class)
    rows = conn.execute(
        f"""SELECT g.id AS game_id, g.start_utc, g.time_class, g.result,
                   gp.color AS color, gp.rating AS rating,
                   gpo.rating AS opp_rating,
                   {ACC_SQL} AS accuracy, COUNT(*) AS plies
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            JOIN game_player gpo ON gpo.game_id=g.id AND gpo.color!=gp.color
            {where}
            GROUP BY g.id, gp.color
            ORDER BY g.start_utc""", params).fetchall()

    points = []
    run: float | None = None
    for r in rows:
        s = _score(r)
        if run is not None and r["opp_rating"]:
            run += k * (s - _expected(run, r["opp_rating"]))
        if run is None and r["rating"]:
            run = float(r["rating"])
        points.append({
            "game_id": r["game_id"], "start_utc": r["start_utc"],
            "time_class": r["time_class"], "color": r["color"],
            "result": "win" if s == 1.0 else ("draw" if s == 0.5 else "loss"),
            "my_rating": r["rating"], "opp_rating": r["opp_rating"],
            "accuracy": round(r["accuracy"], 1), "plies": r["plies"],
            "running_elo": round(run, 1) if run is not None else None})

    def est(sub: list[dict]) -> dict:
        have = [(p["opp_rating"], p["result"]) for p in sub if p["opp_rating"]]
        opp = [o for o, _ in have]
        score = [1.0 if res == "win" else 0.5 if res == "draw" else 0.0
                 for _, res in have]
        # class-local K pass (the points' running_elo is global; a class must
        # restart from its own first posted rating)
        run: float | None = None
        for p in sub:
            s = {"win": 1.0, "draw": 0.5, "loss": 0.0}[p["result"]]
            if run is not None and p["opp_rating"]:
                run += k * (s - _expected(run, p["opp_rating"]))
            if run is None and p["my_rating"]:
                run = float(p["my_rating"])
        return {"n": len(have),
                "score_pct": round(100 * sum(score) / len(score), 1) if score else 0.0,
                "ml_elo": round(_ml_elo(opp, score), 1) if score else None,
                "ci95": _bootstrap_ci(opp, score) if score else None,
                "final_running_elo": round(run, 1) if run is not None else None}

    by_class: dict[str, dict] = {}
    for cl in sorted({p["time_class"] for p in points if p["time_class"]}):
        sub = [p for p in points if p["time_class"] == cl]
        if len(sub) >= 3:
            by_class[cl] = est(sub)

    # accuracy->rating least-squares fit over the whole rated FIELD (every
    # analyzed game color-pair, ratings posted by chess.com) — then evaluate
    # the fit at MY accuracy. Only MY OWN color-pairs are excluded, so the
    # estimate stays independent of my posted rating even in a single-account
    # DB (the field is my opponents' games, played against me).
    # the field excludes the Lichess reference pool (its accuracy->rating
    # mix would dominate the fit), unrated games, and other platforms.
    field_src = " AND g.source=?" if main_source else ""
    field_params = [pol] + ([main_source] if main_source else []) + [me]
    field = conn.execute(
        f"""SELECT gp.rating AS rating, {ACC_SQL} AS accuracy,
                   COUNT(*) AS plies
            FROM move m
            JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=m.game_id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            WHERE gp.rating IS NOT NULL
              AND g.is_reference=0 AND g.rated=1{field_src}
              AND NOT EXISTS (SELECT 1 FROM game_player gpm
                              WHERE gpm.game_id=m.game_id
                                AND gpm.player_id=?
                                AND gpm.color=gp.color)
            GROUP BY m.game_id, gp.color""", field_params).fetchall()
    acc_pairs = [(r["accuracy"], float(r["rating"])) for r in field
                 if r["plies"] >= 10]
    fit = _acc_fit(acc_pairs)
    my_accs = [p["accuracy"] for p in points if p["plies"] >= 10]
    if my_accs and "slope" in fit:
        fit["my_avg_accuracy"] = round(sum(my_accs) / len(my_accs), 1)
        # a flat/weak fit cannot infer a rating: leave implied_elo unset so
        # the UI hides the chip instead of showing a misleading number
        if fit.get("r2", 0.0) >= ACC_FIT_MIN_R2:
            fit["implied_elo"] = round(fit["intercept"]
                                       + fit["slope"] * fit["my_avg_accuracy"])
        # field games whose accuracy is within 10 pts of mine = opponents my
        # move quality actually trades blows with; their mean rating is the
        # "comparable strength" estimate, fully independent of my rating.
        near = [(a, r) for a, r in acc_pairs
                if abs(a - fit["my_avg_accuracy"]) <= 10.0]
        if near:
            fit["near_field"] = {
                "n": len(near),
                "avg_rating": round(sum(r for _, r in near) / len(near), 1),
                "avg_accuracy": round(sum(a for a, _ in near) / len(near), 1)}

    # all-time peak posted rating per class (independent of the months window)
    peak_excl = (f" AND COALESCE(g.time_class,'unknown') NOT IN ({','.join('?' * len(excl))})"
                 if excl else "")
    peak_src = " AND g.rated=1" + (" AND g.source=?" if main_source else "")
    peak_params = [me] + ([main_source] if main_source else []) + excl
    peak_rows = conn.execute(
        f"""SELECT COALESCE(g.time_class, 'unknown') AS time_class,
                  gp.rating AS rating, g.start_utc
           FROM game g JOIN game_player gp ON gp.game_id=g.id
           WHERE gp.player_id=? AND gp.rating IS NOT NULL{peak_src}{peak_excl}
           ORDER BY gp.rating DESC, g.start_utc DESC""",
        peak_params).fetchall()
    peaks: dict[str, dict] = {}
    for r in peak_rows:
        peaks.setdefault(r["time_class"],
                         {"rating": r["rating"], "start_utc": r["start_utc"]})
    top = peak_rows[0] if peak_rows else None
    if top:
        peaks["all"] = {"rating": top["rating"], "start_utc": top["start_utc"]}

    return {"points": points,
            "estimates": {"all": est(points), **by_class},
            "peaks": peaks,
            "accuracy_fit": fit}


# ------------------------------------------------------------- week-on-week

def week_over_week(conn: sqlite3.Connection, account: str,
                   policy: str = "chesscom_like_v2",
                   time_class: str | None = None) -> dict:
    """Last 7 days vs the 7 before that: accuracy (chess.com + lichess),
    big errors/game, score%, volume. Windows are anchored at the account's
    most recent game, so a sync gap doesn't zero the current week."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    anchor = conn.execute(
        "SELECT MAX(g.start_utc) AS t FROM game g JOIN game_player gp"
        " ON gp.game_id=g.id WHERE gp.player_id=?", (me,)).fetchone()["t"]
    if anchor is None:
        return {"current": None, "previous": None, "delta": None}
    DAY = 86_400_000
    tc_sql, tc_params = ("", [])
    if time_class and time_class != "all":
        tc_sql, tc_params = " AND g.time_class=?", [time_class]

    def window(t_lo: int, t_hi: int) -> dict:
        # accuracy/errors come from labeled moves of MY color; score and
        # volume from game rows, so unrated-but-labeled still counts
        agg = conn.execute(
            f"""SELECT COUNT(DISTINCT g.id) AS games,
                       COUNT(*) AS plies,
                       {ACC_SQL} AS accuracy,
                       AVG(CASE WHEN gp.color='white' THEN gla.white
                                ELSE gla.black END) AS lichess_acc,
                       SUM(ml.label IN ('blunder','mistake')) AS big_errors,
                       -- proxy, not strict "one-ply tactic": found_at_depth is
                       -- first_found_depth in the depth-16 run, so "engine saw
                       -- the best move immediately" — not "it is a mate-in-1"
                       SUM(ml.label IN ('blunder','mistake')
                           AND ml.found_at_depth=1) AS depth1_errors
                FROM move m
                JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
                JOIN game g ON g.id=m.game_id
                JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                     (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                LEFT JOIN game_lichess_accuracy gla ON gla.game_id=g.id
                WHERE gp.player_id=? AND g.start_utc>=? AND g.start_utc<?{tc_sql}""",
            [pol, me, t_lo, t_hi, *tc_params]).fetchone()
        score = conn.execute(
            f"""SELECT COUNT(*) AS games,
                       SUM(CASE WHEN (g.result='white' AND gp.color='white')
                                  OR (g.result='black' AND gp.color='black')
                             THEN 1 ELSE 0 END) AS wins,
                       SUM(g.result='draw') AS draws
                FROM game g JOIN game_player gp ON gp.game_id=g.id
                WHERE gp.player_id=? AND g.start_utc>=? AND g.start_utc<?{tc_sql}""",
            [me, t_lo, t_hi, *tc_params]).fetchone()
        n = score["games"]
        return {
            "from_utc": t_lo, "to_utc": t_hi,
            "games": n, "analyzed_games": agg["games"], "plies": agg["plies"],
            "accuracy": None if agg["accuracy"] is None else round(agg["accuracy"], 1),
            "lichess_accuracy": None if agg["lichess_acc"] is None
            else round(agg["lichess_acc"], 1),
            "errors_per_game": round(agg["big_errors"] / agg["games"], 2)
            if agg["games"] else None,
            "depth1_per_game": round(agg["depth1_errors"] / agg["games"], 2)
            if agg["games"] else None,
            "score_pct": round(100.0 * (score["wins"] + 0.5 * score["draws"]) / n, 1)
            if n else None,
        }

    cur = window(anchor - 7 * DAY + 1, anchor + 1)
    prev = window(anchor - 14 * DAY + 1, anchor - 7 * DAY + 1)
    delta: dict = {}
    for k in ("accuracy", "lichess_accuracy", "errors_per_game",
              "depth1_per_game", "score_pct"):
        a, b = cur[k], prev[k]
        delta[k] = None if (a is None or b is None) else round(a - b, 1)
    delta["games"] = cur["games"] - prev["games"]
    return {"current": cur, "previous": prev, "delta": delta}


# ----------------------------------------------------------------- cascades

def cascades(conn: sqlite3.Connection, account: str,
             policy: str = "chesscom_like_v2",
             months: int = 0, time_class: str | None = None) -> dict:
    """Error-cascade metric: how often one of my labeled errors is followed
    by ANOTHER of my errors within the next 2 of my moves, vs the same rate
    right after a clean move. DESCRIPTIVE, not causal: the gap blends error
    clustering ("tilt") with genuinely sharper positions after a blunder —
    not matched on position quality. Read it as "my errors cluster"."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    now_ms = int(time.time() * 1000)
    tc_sql, tc_params = ("", [])
    if time_class and time_class != "all":
        tc_sql += " AND g.time_class=?"
        tc_params.append(time_class)
    if months > 0:
        tc_sql += " AND g.start_utc>=?"
        tc_params.append(now_ms - months * 30 * 86_400_000)
    # per game, my moves in ply order: error flag + previous error flag
    rows = conn.execute(
        f"""WITH mine AS (
              SELECT m.game_id, m.ply,
                     ml.label IN ('blunder','mistake') AS err
              FROM move m
              JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
              JOIN game g ON g.id=m.game_id AND g.rules='chess'
              JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                   (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
              WHERE gp.player_id=?{tc_sql}),
            w AS (
              SELECT err,
                     MAX(err) OVER (PARTITION BY game_id ORDER BY ply
                                    ROWS BETWEEN 1 FOLLOWING AND 2 FOLLOWING)
                       AS next_err
              FROM mine)
        SELECT SUM(err=1 AND next_err=1) AS cascades_after_err,
               SUM(err)                  AS err_moves,
               SUM(err=0 AND next_err=1) AS cascades_after_ok,
               SUM(err=0)                AS ok_moves
        FROM w""", [pol, me, *tc_params]).fetchone()
    e = rows["err_moves"] or 0
    o = rows["ok_moves"] or 0
    after_err = None if not e else round(100.0 * (rows["cascades_after_err"] or 0) / e, 1)
    after_ok = None if not o else round(100.0 * (rows["cascades_after_ok"] or 0) / o, 1)
    return {
        "policy": policy,
        "after_error_rate": after_err,     # % of my errors followed by one within 2 plies
        "after_clean_rate": after_ok,      # % of my clean moves so followed
        "ratio": None if not (after_err and after_ok)
        else round(after_err / after_ok, 2),
        "error_moves": e, "clean_moves": o,
    }


# ------------------------------------------------------------ rating leakage

def rating_leakage(conn: sqlite3.Connection, account: str,
                   months: int = 0, time_class: str | None = None) -> dict:
    """Score vs Elo expectation per opponent band (my rating at game time).
    Bands are rating DIFFERENCES so a rating climb doesn't smear history:
    where do points actually leak? Expectancy = standard Elo logistic;
    no math-function dependence — computed in Python (500-ish rows)."""
    me = _self_player(conn, account)
    tc_sql, tc_params = ("", [])
    if time_class and time_class != "all":
        tc_sql += " AND g.time_class=?"
        tc_params.append(time_class)
    if months > 0:
        tc_sql += " AND g.start_utc>=?"
        tc_params.append(int(time.time() * 1000) - months * 30 * 86_400_000)
    rows = conn.execute(
        f"""SELECT gp.rating AS my_r,
                   (SELECT o.rating FROM game_player o
                     WHERE o.game_id=g.id AND o.color != gp.color) AS opp_r,
                   CASE WHEN (g.result='white'  AND gp.color='white')
                          OR (g.result='black' AND gp.color='black') THEN 1.0
                        WHEN g.result='draw' THEN 0.5 ELSE 0.0 END AS score
        FROM game g JOIN game_player gp ON gp.game_id=g.id
        WHERE gp.player_id=? AND g.rules='chess' AND gp.rating IS NOT NULL{tc_sql}""",
        [me, *tc_params]).fetchall()
    # bands on diff = my_r - opp_r (positive: I was the favorite)
    bands = [("vs much stronger", -10**9, -200), ("vs stronger", -200, -100),
             ("even", -100, 100), ("vs weaker", 100, 200),
             ("vs much weaker", 200, 10**9)]
    out = []
    for label, lo, hi in bands:
        sel = [r for r in rows if r["my_r"] and r["opp_r"]
               and lo <= r["my_r"] - r["opp_r"] < hi]
        if not sel:
            continue
        exp = sum(1.0 / (1.0 + 10.0 ** ((r["opp_r"] - r["my_r"]) / 400.0))
                  for r in sel)
        score = sum(r["score"] for r in sel)
        out.append({
            "band": label, "games": len(sel),
            "score_pct": round(100.0 * score / len(sel), 1),
            "expected_pct": round(100.0 * exp / len(sel), 1),
            "delta": round(100.0 * (score - exp) / len(sel), 1),
        })
    return {"bands": out, "rated_games": len(rows)}


# ----------------------------------------------------------- opening coach

def _repeat_detail(conn: sqlite3.Connection, me: int, pol_id: int,
                   eco: str, name: str, ply: int, san: str,
                   from_sq: str, to_sq: str) -> dict | None:
    """Example game + position for the most repeated first error of a line:
    the most recent game where that exact move was the first blunder/mistake,
    with the position before it, the engine's line and the moves leading
    there (so the UI can draw the board and the sequence)."""
    row = conn.execute(
        """WITH errs AS (
              SELECT m.game_id, m.id AS move_id, ROW_NUMBER() OVER (
                         PARTITION BY m.game_id ORDER BY m.ply) AS rn
              FROM move m
              JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
                AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                    WHERE game_id=m.game_id AND status='complete')
              JOIN game_player gp ON gp.game_id=m.game_id
                 AND gp.color=(CASE WHEN m.ply % 2 = 0 THEN 'white'
                                    ELSE 'black' END)
                 AND gp.player_id=?
              WHERE ml.label IN ('blunder','mistake')
           )
           SELECT e.game_id, g.start_utc, m.ply,
                  m.clock_ms, g.time_class, ml.label, ml.wc_before,
                  ml.wc_after, ml.wc_loss,
                  ml.reason,
                  coalesce(ev.pv, json_extract(ml.reason,'$.engine_line'))
                      AS best_line,
                  pp.fen AS before_fen
           FROM errs e
           JOIN opening o ON o.game_id=e.game_id AND o.eco=? AND o.name=?
           JOIN game g ON g.id=e.game_id
           JOIN move m ON m.id=e.move_id
           JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
             AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
           JOIN position pp ON pp.id=m.played_position_id
           LEFT JOIN evaluation ev ON ev.position_id=m.played_position_id
                AND ev.eval_run_id=ml.eval_run_id AND ev.multipv=1
           WHERE e.rn=1 AND m.ply=? AND m.san=? AND m.from_sq=? AND m.to_sq=?
           ORDER BY g.start_utc DESC LIMIT 1""",
        (pol_id, me, eco, name, pol_id, ply, san, from_sq, to_sq)).fetchone()
    if not row:
        return None
    reason = json.loads(row["reason"]) if row["reason"] else {}
    seq = conn.execute(
        """SELECT m.ply, m.san, pn.fen AS fen
           FROM move m JOIN position pn ON pn.id=m.next_position_id
           WHERE m.game_id=? AND m.ply<=? ORDER BY m.ply""",
        (row["game_id"], row["ply"])).fetchall()
    return {
        "before_fen": row["before_fen"],
        "label": row["label"],
        "wc_before": round(row["wc_before"], 3),
        "wc_after": round(row["wc_after"], 3),
        "wc_loss": round(row["wc_loss"], 3),
        "clock_ms": row["clock_ms"],
        "time_class": row["time_class"],
        "best_line": row["best_line"] or reason.get("engine_line"),
        "example_game_id": row["game_id"],
        "example_game_no": gameno.number(conn, me, row["game_id"]),
        "example_start_utc": row["start_utc"],
        "sequence": [{"ply": s["ply"], "san": s["san"], "fen": s["fen"]}
                     for s in seq],
    }


def opening_coach(conn: sqlite3.Connection, account: str,
                  policy: str = "chesscom_like_v2",
                  min_games: int = 5, limit: int = 12,
                  with_detail: bool = True) -> dict:
    """Per repertoire line (eco,name): how often you go wrong, at which ply,
    and the single position you get wrong most often — with what the engine
    wanted instead. 'wrong' = own blunder or mistake; the first one per game
    is where the line was lost."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    rows = conn.execute(
        f"""WITH my_moves AS (
              SELECT m.id, m.game_id, m.ply, m.san, m.from_sq, m.to_sq,
                     ml.label, ml.wc_loss, ml.reason,
                     o.eco AS eco, o.name AS name,
                     ROW_NUMBER() OVER (PARTITION BY o.eco, o.name, m.game_id
                        ORDER BY m.ply) AS first_err
              FROM move m
              JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
            AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=m.game_id AND status='complete')
              JOIN game g ON g.id=m.game_id
              JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                   (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
              JOIN opening o ON o.game_id=g.id AND o.eco IS NOT NULL
              WHERE gp.player_id=? AND ml.label IN ('blunder','mistake')
           ),
           line_stats AS (
              SELECT eco, name,
                     COUNT(DISTINCT game_id) FILTER (WHERE first_err=1) AS wrong_games
              FROM my_moves GROUP BY eco, name
           ),
           line_size AS (
              SELECT o.eco AS eco, o.name AS name, COUNT(DISTINCT g.id) AS games
              FROM opening o JOIN game g ON g.id=o.game_id
              JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
              WHERE o.eco IS NOT NULL GROUP BY o.eco, o.name
           ),
           worst AS (  -- most repeated (ply,san,engine-best) per line
              SELECT eco, name, ply, san, from_sq, to_sq,
                     json_extract(reason,'$.engine_best_san') AS best_san,
                     json_extract(reason,'$.engine_best_uci') AS best_uci,
                     COUNT(*) AS n,
                     AVG(wc_loss) AS avg_loss,
                     ROW_NUMBER() OVER (PARTITION BY eco, name
                        ORDER BY COUNT(*) DESC, AVG(wc_loss) DESC) AS rn
              FROM my_moves WHERE first_err=1
                AND json_extract(reason,'$.engine_best_uci') IS NOT NULL
              GROUP BY eco, name, ply, san, from_sq, to_sq
           )
           SELECT ls.eco, ls.name, s.games, ls.wrong_games,
                  w.ply, w.san, w.from_sq, w.to_sq, w.best_san, w.best_uci,
                  w.n AS miss_count, w.avg_loss,
                  AVG(mm.ply) FILTER (WHERE mm.first_err=1) AS avg_first_ply
           FROM line_stats ls
           JOIN line_size s ON s.eco=ls.eco AND s.name=ls.name
           JOIN my_moves mm ON mm.eco=ls.eco AND mm.name=ls.name
           LEFT JOIN worst w ON w.eco=ls.eco AND w.name=ls.name AND w.rn=1
           WHERE s.games >= ?
           GROUP BY ls.eco, ls.name
           ORDER BY ls.wrong_games DESC, ls.wrong_games*1.0/s.games DESC, s.games DESC
           LIMIT ?""",
        (pol, me, me, min_games, limit)).fetchall()
    lines = []
    for r in rows:
        rep = None
        if r["ply"] is not None:
            rep = {
                "ply": r["ply"], "san": r["san"],
                "from_sq": r["from_sq"], "to_sq": r["to_sq"],
                "best_san": r["best_san"], "best_uci": r["best_uci"],
                "count": r["miss_count"],
                "avg_wc_loss": round(r["avg_loss"], 3),
            }
            if with_detail:
                detail = _repeat_detail(conn, me, pol, r["eco"], r["name"],
                                        r["ply"], r["san"], r["from_sq"],
                                        r["to_sq"])
                if detail:
                    rep.update(detail)
        lines.append({
            "eco": r["eco"], "name": r["name"], "games": r["games"],
            "wrong_games": r["wrong_games"],
            "wrong_pct": round(100.0 * r["wrong_games"] / r["games"], 1),
            "avg_first_error_ply": None if r["avg_first_ply"] is None
            else round(r["avg_first_ply"], 1),
            "repeat": rep,
        })
    return {"policy": policy, "min_games": min_games, "lines": lines}
