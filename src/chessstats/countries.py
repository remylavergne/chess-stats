"""Countries met — flag stats over the opponents of your own games.

Each opponent player carries the ISO 3166-1 alpha-2 code read from the site
profile (chess.com country URL / lichess profile.flag, see opponents.py).
Games against a player with no country land in the unknown bucket; reference
games and subject-check samples never have your self player, so the join on
the self seat leaves them out on its own.
"""
from __future__ import annotations

import sqlite3

from .stats import _self_player


def summary(conn: sqlite3.Connection, account: str,
            policy: str = "chesscom_like_v2") -> dict:
    """Games per opponent country, sorted by games played (then code).
    Wins/losses/draws are from YOUR seat. ``policy`` is accepted for
    ``_stats_call`` parity; nothing here reads engine labels."""
    me = _self_player(conn, account)
    rows = conn.execute(
        """SELECT COALESCE(p.country, '') AS code,
                  COUNT(*) AS games,
                  COUNT(DISTINCT p.id) AS opponents,
                  SUM(CASE WHEN g.result IN ('white','black')
                            AND g.result = sp.color THEN 1 ELSE 0 END) AS wins,
                  SUM(CASE WHEN g.result IN ('white','black')
                            AND g.result != sp.color THEN 1 ELSE 0 END) AS losses,
                  SUM(CASE WHEN g.result = 'draw' THEN 1 ELSE 0 END) AS draws
           FROM game_player sp
           JOIN game g ON g.id = sp.game_id
           JOIN game_player gp ON gp.game_id = g.id AND gp.color != sp.color
           JOIN player p ON p.id = gp.player_id
           WHERE sp.player_id = ? AND p.account_id IS NULL
           GROUP BY code
           ORDER BY games DESC, code""", (me,)).fetchall()
    out = []
    unknown_games = unknown_opponents = 0
    for r in rows:
        if not r["code"]:
            unknown_games += r["games"]
            unknown_opponents += r["opponents"]
            continue
        out.append({"code": r["code"], "games": r["games"],
                    "opponents": r["opponents"], "wins": r["wins"],
                    "losses": r["losses"], "draws": r["draws"]})
    return {"countries": out, "total_countries": len(out),
            "known_games": sum(c["games"] for c in out),
            "unknown_games": unknown_games,
            "unknown_opponents": unknown_opponents}
