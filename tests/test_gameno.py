"""Per-account game number: 1 = the account's first game (chronological by
start_utc, then id), independent of the global game.id that also counts the
reference sample and subject-check games."""
import sqlite3

from chessstats import gameno


def _db():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE game (id INTEGER PRIMARY KEY, start_utc INTEGER)")
    conn.execute("CREATE TABLE game_player (game_id INTEGER, player_id INTEGER,"
                 " color TEXT)")
    return conn


def test_numbering_chronological_ties_and_foreign_games():
    conn = _db()
    # (game_id, start_utc, player_id): 10/12 tie on start -> id breaks it;
    # 13 is someone else's game (invisible to player 1)
    for gid, st, pid in ((10, 2000, 1), (11, 1000, 1), (12, 2000, 1),
                         (13, 1500, 2)):
        conn.execute("INSERT INTO game VALUES (?,?)", (gid, st))
        conn.execute("INSERT INTO game_player VALUES (?,?,'white')", (gid, pid))
    assert gameno.numbering(conn, 1) == {11: 1, 10: 2, 12: 3}
    assert gameno.numbering(conn, 2) == {13: 1}
    assert gameno.numbering(conn, None) == {}
    assert gameno.number(conn, 1, 12) == 3
    assert gameno.number(conn, 1, 13) is None  # not player 1's game
    assert gameno.number(conn, None, 10) is None
    conn.close()


def test_numbering_puts_undated_games_first():
    conn = _db()
    for gid, st in ((1, 500), (2, None), (3, 100)):
        conn.execute("INSERT INTO game VALUES (?,?)", (gid, st))
        conn.execute("INSERT INTO game_player VALUES (?,1,'black')", (gid,))
    assert gameno.numbering(conn, 1) == {2: 1, 3: 2, 1: 3}
    conn.close()
