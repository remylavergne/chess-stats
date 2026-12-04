"""Storage retention: two regeneratable caches can be shed for games
older than one retention window (Settings → storage), to keep the SQLite
file small:

- coach text: per-moment explanations (moment_coach), the game debrief
  (game_coach + its coach_request status), and each game's coach chat
  thread (game_chat) — gated by purge_enabled;
- position embeddings (position_embedding): the biggest table by far, the
  Patterns page cache — gated by purge_embeddings_enabled. Only positions
  whose every referencing game is past the window go, so young games keep
  every vector they share with old ones. Vectors left over from a
  SUPERSEDED embedding model (a settings switch; habit filters every read
  on the current model) are dead weight under any window — the embeddings
  half also drops them; switching back re-embeds on the next refresh.

The library itself is never touched: games, moves, labels, engine evals
and positions stay forever. Both caches come back on their own:
the game page regenerates text on demand, and a refresh re-embeds
positions that are inside the window again (fit_account skips the
past-window ones while the toggle is on — Patterns then describes the
recent corpus; raising the window restores the rest at the next refresh).

Recurring half: the autosync daemon loop in api.py runs purge() once a
day when either toggle is on (the loop polls the settings every minute,
so toggles take effect without a restart). A manual run is POST
/settings/purge/run. Every run is logged in purge_run (one row per run,
including the daily no-op — the `job` kind CHECK has no 'purge' and
widening it is not worth it for a once-a-day sweep). games_purged counts
games whose NOTES were purged, embed_positions_purged the positions whose
vectors were dropped, stale_vectors_purged the leftover rows of superseded
embedding models; no game is ever deleted.
"""
from __future__ import annotations

import sqlite3
import time

from . import llm_config

DAY_MS = 86_400_000
DAY_LOOP_MS = DAY_MS          # the daily sweep interval
_CHUNK = 500                  # sqlite variable limit (>= 999 on old builds)

# a game "has coach notes" when any generated text hangs off it; games
# without any are not due (their sweep would be a no-op)
_HAS_NOTES = """
    EXISTS (SELECT 1 FROM game_coach gc WHERE gc.game_id = g.id)
 OR EXISTS (SELECT 1 FROM moment_coach mc WHERE mc.game_id = g.id)
 OR EXISTS (SELECT 1 FROM game_chat c   WHERE c.game_id = g.id)"""


def positions_past_window(conn: sqlite3.Connection, cutoff: int,
                          *, embedded_only: bool = True) -> list[int]:
    """Positions whose LATEST referencing game ends before `cutoff` — i.e.
    seen only in past-window games. Positions a young game also played
    keep their vectors. embedded_only restricts to positions that actually
    have embedding rows (nothing to drop otherwise)."""
    extra = (" AND EXISTS (SELECT 1 FROM position_embedding pe"
             " WHERE pe.position_id = pid)") if embedded_only else ""
    rows = conn.execute(
        f"""SELECT m.played_position_id AS pid
            FROM move m JOIN game g ON g.id = m.game_id
            GROUP BY pid
            HAVING MAX(COALESCE(g.end_utc, g.start_utc)) < ?{extra}""",
        (cutoff,))
    return [r["pid"] for r in rows]


def retention_cut(conn: sqlite3.Connection) -> "int | None":
    """The embedding retention cutoff (ms) when purge_embeddings_enabled,
    else None — shared by the sweep and habit.fit_account so what gets
    deleted and what stays un-embedded follow the exact same rule."""
    cfg = llm_config.resolve(conn)
    if not cfg["purge_embeddings_enabled"]:
        return None
    return int(time.time() * 1000) - cfg["purge_older_than_days"] * DAY_MS


def count_stale_vectors(conn: sqlite3.Connection) -> int:
    """Embedding rows keyed to a model the app no longer uses — never read
    again (every cache lookup filters on the current embed_model), dead
    weight until a sweep drops them."""
    cur = llm_config.resolve(conn)["embed_model"]
    if not cur:
        return 0
    return conn.execute("SELECT COUNT(*) FROM position_embedding"
                        " WHERE model<>?", (cur,)).fetchone()[0]


def purge(conn: sqlite3.Connection, days: int, *, notes: bool = True,
          embeddings: bool = False,
          now_ms: int | None = None) -> dict:
    """With `notes`: delete coach text (debrief + moment explanations +
    chat thread) of every game older than `days`. With `embeddings`: also
    drop the cached vectors of positions seen only in past-window games.
    Vectors of a superseded embedding model are also dropped with the
    embeddings half (window independent — no code path reads them once
    embed_model moved on). Returns {games, positions, stale_vectors,
    cutoff}. days<=0 = no-op (no row). Games, moves, labels and engine
    data are never deleted."""
    if days <= 0:
        return {"games": 0, "positions": 0, "stale_vectors": 0}
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    cutoff = now - days * DAY_MS
    gids: list[int] = []
    if notes:
        gids = [r["id"] for r in conn.execute(
            f"""SELECT g.id FROM game g
                WHERE COALESCE(g.end_utc, g.start_utc) < ?
                  AND ({_HAS_NOTES})""",
            (cutoff,))]
    n_pos = 0
    n_stale = 0
    if gids:
        def _in(sql: str, ids: list[int]) -> None:
            for i in range(0, len(ids), _CHUNK):
                chunk = ids[i:i + _CHUNK]
                conn.execute(sql.format(",".join("?" * len(chunk))), chunk)

        for t in ("game_chat", "moment_coach", "game_coach", "coach_request"):
            _in(f"DELETE FROM {t} WHERE game_id IN ({{}})", gids)
    if embeddings:
        pids = positions_past_window(conn, cutoff)
        for i in range(0, len(pids), _CHUNK):
            chunk = pids[i:i + _CHUNK]
            marks = ",".join("?" * len(chunk))
            n_pos += conn.execute(
                f"SELECT COUNT(DISTINCT position_id) FROM position_embedding"
                f" WHERE position_id IN ({marks})", chunk).fetchone()[0]
            conn.execute(
                f"DELETE FROM position_embedding WHERE position_id IN ({marks})",
                chunk)
        cur_model = llm_config.resolve(conn)["embed_model"]
        if cur_model:
            n_stale = conn.execute("DELETE FROM position_embedding"
                                   " WHERE model<>?", (cur_model,)).rowcount
    conn.execute("INSERT INTO purge_run(run_utc, days, games_purged,"
                 " embed_positions_purged, stale_vectors_purged)"
                 " VALUES (?,?,?,?,?)",
                 (now, days, len(gids), n_pos, n_stale))
    conn.commit()
    return {"games": len(gids), "positions": n_pos,
            "stale_vectors": n_stale, "cutoff": cutoff}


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


def count_embeddings_due(conn: sqlite3.Connection, days: int,
                         now_ms: "int | None" = None) -> int:
    """Preview for the Settings page: embedded positions seen only in
    past-window games — what the embedding sweep would drop."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    return len(positions_past_window(conn, now - days * DAY_MS))
