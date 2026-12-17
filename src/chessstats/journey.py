"""Journey — fun all-time stats over a player's real-time (non-daily) games.

A lighthearted "how much chess have I actually played" summary: total time on
the board (wall-clock game spans), the W/D/L record, streaks, peak rating,
favourite openings, when you play, and move flavour (captures / checks /
castles / promotions).

Scope decisions (user, 2026-12-10):
  * Daily / correspondence games are excluded everywhere — they span weeks and
    would distort every number here.
  * "Time on the board" sums each game's start->end wall-clock span, but a
    real-time game that spans more than ``_MAX_SPAN_MS`` is a game left open /
    paused for days, not a play session, so it is dropped from the sum (and
    counted in ``excluded_long`` so the page can say so).
  * Peak rating is the max ``game_player.rating`` across the games; note the
    chess.com import stores a non-Elo scale, so this is dominated by lichess.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from .stats import _self_player

# A real-time game whose start->end span exceeds this is left open for days,
# not played in one sitting — excluded from the time-on-the-board sum.
_MAX_SPAN_MS = 24 * 3600 * 1000


def _outcome(result: str, color: str) -> str:
    """Result from my side: 'win' | 'loss' | 'draw' | 'unknown'."""
    if result == "draw":
        return "draw"
    if result not in ("white", "black"):
        return "unknown"
    return "win" if result == color else "loss"


def journey(conn: sqlite3.Connection, account: str,
            policy: str = "chesscom_like_v2") -> dict:
    """The whole-journey summary. ``policy`` is accepted for ``_stats_call``
    parity but unused: every number here reads the game/move tables directly,
    never engine labels."""
    me = _self_player(conn, account)
    daily_games = conn.execute(
        """SELECT COUNT(*) AS n
           FROM game g JOIN game_player gp ON gp.game_id = g.id
           WHERE gp.player_id = ? AND g.time_class = 'daily'""",
        (me,)).fetchone()["n"]
    games = conn.execute(
        """SELECT g.id, g.start_utc, g.end_utc, g.result, gp.color, gp.rating
           FROM game g JOIN game_player gp ON gp.game_id = g.id
           WHERE gp.player_id = ? AND g.time_class != 'daily'
           ORDER BY g.start_utc""", (me,)).fetchall()

    # --- time on the board: wall-clock spans, excluding open-for-days games --
    total_ms = timed = excluded_long = 0
    for g in games:
        if g["end_utc"] is None or g["end_utc"] < g["start_utc"]:
            continue
        span = g["end_utc"] - g["start_utc"]
        if span > _MAX_SPAN_MS:
            excluded_long += 1
            continue
        total_ms += span
        timed += 1

    # --- record + streaks (chronological; draws/unknowns don't break a run) --
    wins = losses = draws = unknown = 0
    cur_w = cur_l = best_w = best_l = 0
    for g in games:
        outcome = _outcome(g["result"], g["color"])
        if outcome == "win":
            wins += 1
            cur_w += 1
            cur_l = 0
            best_w = max(best_w, cur_w)
        elif outcome == "loss":
            losses += 1
            cur_l += 1
            cur_w = 0
            best_l = max(best_l, cur_l)
        elif outcome == "draw":
            draws += 1
        else:
            unknown += 1
    decided = wins + losses + draws

    # --- journey span ---
    first_ms = games[0]["start_utc"] if games else None
    last_ms = (max(g["end_utc"] or g["start_utc"] for g in games)
               if games else None)
    months = None
    if first_ms is not None and last_ms is not None:
        d0 = datetime.fromtimestamp(first_ms / 1000, tz=timezone.utc)
        d1 = datetime.fromtimestamp(last_ms / 1000, tz=timezone.utc)
        months = round((d1 - d0).days / 30.44, 1)

    # --- peak rating ---
    ratings = [g["rating"] for g in games if g["rating"] is not None]
    peak_rating = max(ratings) if ratings else None

    # --- favourite openings (top 5 by games played) ---
    openings = conn.execute(
        """SELECT o.eco AS eco, o.name AS name, COUNT(*) AS games
           FROM opening o
           JOIN game g ON g.id = o.game_id
           JOIN game_player gp ON gp.game_id = g.id AND gp.player_id = ?
           WHERE g.time_class != 'daily' AND o.name IS NOT NULL
           GROUP BY o.eco, o.name
           ORDER BY games DESC, name ASC
           LIMIT 5""", (me,)).fetchall()

    # --- when you play (UTC) ---
    weekday: dict[str, int] = {}
    hour: dict[int, int] = {}
    for g in games:
        dt = datetime.fromtimestamp(g["start_utc"] / 1000, tz=timezone.utc)
        wd = dt.strftime("%A")
        weekday[wd] = weekday.get(wd, 0) + 1
        hour[dt.hour] = hour.get(dt.hour, 0) + 1
    top_weekday = max(weekday, key=weekday.get) if weekday else None
    top_hour = max(hour, key=hour.get) if hour else None

    # --- move flavour: my moves only, non-daily games ---
    flavor = conn.execute(
        """SELECT COUNT(*) AS moves,
                  COALESCE(SUM(m.is_capture), 0) AS captures,
                  COALESCE(SUM(m.gave_check), 0) AS checks,
                  COALESCE(SUM(m.is_castle), 0) AS castles,
                  COALESCE(SUM(m.promotion IS NOT NULL), 0) AS promotions
           FROM move m
           JOIN game g ON g.id = m.game_id
           JOIN game_player gp ON gp.game_id = g.id AND gp.player_id = ?
           WHERE g.time_class != 'daily'
             AND ((m.ply % 2 = 0 AND gp.color = 'white')
                  OR (m.ply % 2 = 1 AND gp.color = 'black'))""",
        (me,)).fetchone()

    return {
        "games": len(games),
        "daily_games": daily_games,
        "time": {
            "total_ms": total_ms,
            "games_timed": timed,
            "excluded_long": excluded_long,
            "max_span_hours": _MAX_SPAN_MS // 3600000,
        },
        "record": {
            "wins": wins, "draws": draws, "losses": losses, "unknown": unknown,
            "win_rate": round(100 * wins / decided) if decided else None,
        },
        "streaks": {"best_win": best_w, "worst_loss": best_l},
        "journey": {"first_utc": first_ms, "last_utc": last_ms,
                    "months": months},
        "peak_rating": peak_rating,
        "openings": [{"eco": o["eco"], "name": o["name"], "games": o["games"]}
                     for o in openings],
        "active": {"weekday": top_weekday, "hour_utc": top_hour},
        "flavor": {"moves": flavor["moves"], "captures": flavor["captures"],
                   "checks": flavor["checks"], "castles": flavor["castles"],
                   "promotions": flavor["promotions"]},
    }