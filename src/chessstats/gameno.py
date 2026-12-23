"""Per-account game number: 1 = the account's first game ever.

`game.id` is the global primary key of the canonical table - it also counts
the Lichess reference sample and the subject-check games (a player with 700
games sees ids above 2800). The number here is the one a player actually
counts: the account's own games in chronological order (start_utc, then id),
1..N. Derived at read time, so it always covers the current library.
"""
from __future__ import annotations

import sqlite3

_ORDER = "ORDER BY COALESCE(g.start_utc, 0), g.id"


def numbering(conn: sqlite3.Connection,
              self_player_id: int | None) -> dict[int, int]:
    """{game_id: n} for every game of this account, n = 1..N in
    chronological order. Empty when the account is unknown (None)."""
    if self_player_id is None:
        return {}
    rows = conn.execute(
        f"""SELECT g.id AS id,
                   ROW_NUMBER() OVER ({_ORDER}) AS n
            FROM game g
            JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?""",
        (self_player_id,)).fetchall()
    return {r["id"]: r["n"] for r in rows}


def number(conn: sqlite3.Connection, self_player_id: int | None,
           game_id: int) -> int | None:
    """The account's number of one game; None when the game is not one of
    its games (subject-check / reference game) or the account is unknown."""
    if self_player_id is None:
        return None
    row = conn.execute(
        f"""SELECT n FROM (
                SELECT g.id AS id,
                       ROW_NUMBER() OVER ({_ORDER}) AS n
                FROM game g
                JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?)
            WHERE id=?""",
        (self_player_id, game_id)).fetchone()
    return row["n"] if row else None
