"""Coach-note retention: delete the LLM-generated analysis — per-moment
coach explanations (moment_coach), the game debrief (game_coach + its
coach_request status), and each game's coach chat thread (game_chat) —
for games older than the retention window, to keep the SQLite file small.

The library itself is never touched: games, moves, labels, engine evals,
positions and embeddings stay forever. Only regeneratable text goes — the
game page can produce a fresh debrief, moment explanations and an empty
chat on demand (the coach_request row goes too, so the game reads as
"needs debrief" again and the coach button just works).

Recurring half: the autosync daemon loop in api.py runs purge() once a
day when Settings → storage enables it (the loop polls the settings every
minute, so toggles take effect without a restart). A manual run is POST
/settings/purge/run. Every run is logged in purge_run (one row per run,
including the daily no-op — the `job` kind CHECK has no 'purge' and
widening it is not worth it for a once-a-day sweep). games_purged counts
games whose NOTES were purged; no game is ever deleted.
"""
from __future__ import annotations

import sqlite3
import time

DAY_MS = 86_400_000
DAY_LOOP_MS = DAY_MS          # the daily sweep interval
_CHUNK = 500                  # sqlite variable limit (>= 999 on old builds)

# a game "has coach notes" when any generated text hangs off it; games
# without any are not due (their sweep would be a no-op)
_HAS_NOTES = """
    EXISTS (SELECT 1 FROM game_coach gc WHERE gc.game_id = g.id)
 OR EXISTS (SELECT 1 FROM moment_coach mc WHERE mc.game_id = g.id)
 OR EXISTS (SELECT 1 FROM game_chat c   WHERE c.game_id = g.id)"""


def purge(conn: sqlite3.Connection, days: int, *,
          now_ms: int | None = None) -> dict:
    """Delete debrief + moment explanations + chat thread of every game
    older than `days`; returns {games, cutoff}. days<=0 = no-op (no row).
    Games, moves, labels and engine data are never deleted."""
    if days <= 0:
        return {"games": 0}
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    cutoff = now - days * DAY_MS
    gids = [r["id"] for r in conn.execute(
        f"""SELECT g.id FROM game g
            WHERE COALESCE(g.end_utc, g.start_utc) < ? AND ({_HAS_NOTES})""",
        (cutoff,))]
    if gids:
        def _in(sql: str) -> None:
            for i in range(0, len(gids), _CHUNK):
                chunk = gids[i:i + _CHUNK]
                conn.execute(sql.format(",".join("?" * len(chunk))), chunk)

        for t in ("game_chat", "moment_coach", "game_coach", "coach_request"):
            _in(f"DELETE FROM {t} WHERE game_id IN ({{}})")
    conn.execute("INSERT INTO purge_run(run_utc, days, games_purged) "
                 "VALUES (?,?,?)", (now, days, len(gids)))
    conn.commit()
    return {"games": len(gids), "cutoff": cutoff}


def vacuum(conn: sqlite3.Connection) -> None:
    """Hand freed pages back to the filesystem. Blocking and exclusive:
    the loop runs it inside its own poll, the manual endpoint right after
    deleting (never under a request conn shared with analysis work)."""
    conn.isolation_level = None
    try:
        conn.execute("VACUUM")
    finally:
        conn.isolation_level = ""


def last_purge_utc(conn: sqlite3.Connection) -> "int | None":
    r = conn.execute(
        "SELECT run_utc FROM purge_run ORDER BY id DESC LIMIT 1").fetchone()
    return r["run_utc"] if r else None


def count_with_notes(conn: sqlite3.Connection, days: int,
                     now_ms: "int | None" = None) -> int:
    """Preview for the Settings page: games past the window that actually
    have coach notes / a chat thread to purge."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    return conn.execute(
        f"""SELECT COUNT(*) FROM game g
            WHERE COALESCE(g.end_utc, g.start_utc) < ? AND ({_HAS_NOTES})""",
        (now - days * DAY_MS,)).fetchone()[0]
