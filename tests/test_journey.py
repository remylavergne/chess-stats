"""Journey aggregation tests: wall-clock time on the board (excluding daily
games and real-time games left open > 24 h), the W/D/L record, streaks, peak
rating, favourite openings, when-you-play, and move flavour. Hand-built schema
DB — deterministic, no engine, no network.

Fixture games (chronological by start_utc drives the streak walk):
  gid 8  Sun 10:00  30 h span   draw    -> excluded from time (> 24 h)
  gid 1  Sun 20:00  10 min      win  (white)
  gid 2  Sun 20:20   8 min      win  (black)   -> win streak 2
  gid 3  Sun 20:40  12 min      loss (white)
  gid 4  Mon 19:00   9 min      loss (black)   -> loss streak 2
  gid 5  Mon 19:30   6 min      win  (white)
  gid 6  Tue 18:00  11 min      draw
  gid 7  Wed 17:00   7 min      unknown
  gid 9  Sun 12:00   daily      excluded everywhere (rating 2000 must not peak)
"""
import itertools
import pathlib
import sqlite3
from datetime import datetime, timezone, timedelta

import pytest

from chessstats.journey import _outcome, journey

SCHEMA = pathlib.Path(__file__).resolve().parents[1] / "design" / "schema.sql"

# 2026-01-01 rolled forward to the next Sunday (Mon=0 .. Sun=6); every fixture
# timestamp is a day_offset after this Sunday so weekday/hour asserts are stable.
_SUNDAY = datetime(2026, 1, 1, tzinfo=timezone.utc)
_SUNDAY += timedelta(days=(6 - _SUNDAY.weekday()) % 7)
_MIN = 60_000


def _ms(day_offset, hour, minute=0):
    dt = _SUNDAY + timedelta(days=day_offset, hours=hour, minutes=minute)
    return int(dt.timestamp() * 1000)


def _db():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA.read_text())
    # self player first (account_id NULL), then the account pointing at it via
    # self_player_id — avoids the circular account <-> player foreign key.
    conn.execute("INSERT INTO player (id, name, kind) VALUES (1, 'tester', 'self')")
    conn.execute("INSERT INTO player (id, name, kind) VALUES (2, 'opp', 'opponent')")
    conn.execute("""INSERT INTO account (id, source, username, added_utc,
                    self_player_id) VALUES (1, 'chesscom', 'tester', 0, 1)""")
    # small position pool so moves satisfy their played/next position FKs
    for i in itertools.count(1):
        conn.execute("""INSERT INTO position (id, fen, hash64, is_start,
                        piece_count) VALUES (?, ?, ?, 0, 32)""",
                     (i, f"test-fen-{i}", i))
        if i >= 8:
            break
    return conn


def _game(conn, gid, day, hour, minute, span_ms, result, my_color, rating,
          time_class="rapid"):
    start = _ms(day, hour, minute)
    conn.execute("""INSERT INTO game (id, source, source_game_id, time_class,
                      start_utc, end_utc, result, moves_ply)
                    VALUES (?, 'chesscom', ?, ?, ?, ?, ?, 0)""",
                 (gid, f"g{gid}", time_class, start, start + span_ms, result))
    opp = "black" if my_color == "white" else "white"
    conn.execute("""INSERT INTO game_player (game_id, player_id, color, rating)
                    VALUES (?, 1, ?, ?)""", (gid, my_color, rating))
    conn.execute("""INSERT INTO game_player (game_id, player_id, color, rating)
                    VALUES (?, 2, ?, 1200)""", (gid, opp))


def _move(conn, gid, ply, pos, capture=0, check=0, castle=0, promo=None):
    conn.execute("""INSERT INTO move (game_id, ply, san, uci, piece, from_sq,
                      to_sq, played_position_id, next_position_id, gave_check,
                      is_capture, is_castle, promotion)
                    VALUES (?, ?, 'x', 'x', 'p', 'e2', 'e4', ?, ?, ?, ?, ?, ?)""",
                 (gid, ply, pos, pos + 1, check, capture, castle, promo))


@pytest.fixture(scope="module")
def conn():
    c = _db()
    _game(c, 8, 0, 10, 0,  30 * 60 * _MIN, "draw",    "white", 1200)  # > 24 h
    _game(c, 1, 0, 20, 0,  10 * _MIN,      "white",   "white", 1500)
    _game(c, 2, 0, 20, 20,  8 * _MIN,      "black",   "black", 1400)
    _game(c, 3, 0, 20, 40, 12 * _MIN,      "black",   "white", 1450)
    _game(c, 4, 1, 19, 0,   9 * _MIN,      "white",   "black", 1400)
    _game(c, 5, 1, 19, 30,  6 * _MIN,      "white",   "white", 1300)
    _game(c, 6, 2, 18, 0,  11 * _MIN,      "draw",    "white", 1250)
    _game(c, 7, 3, 17, 0,   7 * _MIN,      "unknown", "white", 1100)
    _game(c, 9, 0, 12, 0, 5 * 24 * 60 * _MIN, "white", "white", 2000,
          time_class="daily")
    for gid, eco, name in [(1, "A00", "Tennison Gambit"),
                           (2, "A00", "Tennison Gambit"),
                           (5, "A00", "Tennison Gambit"),
                           (3, "B20", "Sicilian Defense"),
                           (4, "D00", "Queen's Gambit"),
                           (9, "A00", "Tennison Gambit")]:   # daily -> excluded
        c.execute("INSERT INTO opening (game_id, eco, name) VALUES (?, ?, ?)",
                  (gid, eco, name))
    # game 1 (me white): my moves sit on even plies; odd plies are the opponent
    _move(c, 1, 0, 1, capture=1)            # mine: capture
    _move(c, 1, 1, 2, capture=1, castle=1)  # opponent — must not count
    _move(c, 1, 2, 3, check=1)              # mine: check
    _move(c, 1, 4, 5, promo="q")            # mine: promotion
    # game 4 (me black): my moves sit on odd plies
    _move(c, 4, 0, 1, capture=1)            # opponent (white) — must not count
    _move(c, 4, 1, 2, castle=1)             # mine: castle
    _move(c, 4, 5, 3, capture=1)            # mine: capture
    return c


def test_outcome_maps_result_to_my_side():
    assert _outcome("white", "white") == "win"
    assert _outcome("black", "black") == "win"
    assert _outcome("white", "black") == "loss"
    assert _outcome("black", "white") == "loss"
    assert _outcome("draw", "white") == "draw"
    assert _outcome("unknown", "white") == "unknown"
    assert _outcome("nonsense", "white") == "unknown"


def test_daily_and_overlong_games_excluded_from_time(conn):
    j = journey(conn, "tester")
    assert j["games"] == 8                       # daily gid 9 dropped entirely
    assert j["daily_games"] == 1                 # and reported as such
    assert j["time"]["excluded_long"] == 1       # the 30 h game
    assert j["time"]["games_timed"] == 7
    # 10+8+12+9+6+11+7 minutes; the 30 h game contributes nothing
    assert j["time"]["total_ms"] == (10 + 8 + 12 + 9 + 6 + 11 + 7) * _MIN


def test_record_and_win_rate(conn):
    rec = journey(conn, "tester")["record"]
    assert (rec["wins"], rec["draws"], rec["losses"], rec["unknown"]) == (3, 2, 2, 1)
    assert rec["win_rate"] == round(100 * 3 / 7)   # 43; decided = w+d+l = 7


def test_streaks_ignore_draws_and_unknowns(conn):
    s = journey(conn, "tester")["streaks"]
    assert s["best_win"] == 2        # gid 1 then 2; the draw/unknown never break it
    assert s["worst_loss"] == 2      # gid 3 then 4


def test_peak_rating_excludes_daily(conn):
    assert journey(conn, "tester")["peak_rating"] == 1500   # not the daily 2000


def test_top_opening_excludes_daily_games(conn):
    top = journey(conn, "tester")["openings"][0]
    assert top["name"] == "Tennison Gambit"
    assert top["games"] == 3         # gid 9 (daily) sharing the name is ignored


def test_active_weekday_and_hour(conn):
    a = journey(conn, "tester")["active"]
    assert a["weekday"] == "Sunday"  # 4 non-daily games vs Mon 2 / Tue 1 / Wed 1
    assert a["hour_utc"] == 20       # 3 games at 20:xx vs 2 at 19:xx


def test_flavor_counts_only_my_moves(conn):
    f = journey(conn, "tester")["flavor"]
    assert f["moves"] == 5           # 3 in gid 1 (white) + 2 in gid 4 (black)
    assert f["captures"] == 2        # opponent captures on wrong-parity plies ignored
    assert f["checks"] == 1
    assert f["castles"] == 1
    assert f["promotions"] == 1

def test_game_finished_without_end_utc_is_skipped_from_time():
    c = _db()
    start = _ms(0, 12, 0)
    c.execute("INSERT INTO game (id, source, source_game_id, time_class,"
              " start_utc, end_utc, result, moves_ply)"
              " VALUES (99,'chesscom','g99','rapid',?,NULL,'white',0)",
              (start,))
    c.execute("INSERT INTO game_player (game_id, player_id, color, rating)"
              " VALUES (99,1,'white',1500)")
    c.execute("INSERT INTO game_player (game_id, player_id, color, rating)"
              " VALUES (99,2,'black',1500)")
    c.commit()
    j = journey(c, "tester")
    assert j["time"]["games_timed"] == 0
    assert j["time"]["total_ms"] == 0
