"""Game retention: delete old games (and everything hanging off them) to keep
the SQLite file small. Recurring half: the autosync daemon loop in api.py
runs purge() once a day when Settings → storage enables it (the loop polls
the settings every minute, so toggles take effect without a restart). A
manual run is POST /settings/purge/run. Every run is logged in purge_run
(one row per run, including the daily no-op — the `job` kind CHECK has no
'purge' and widening it is not worth it for a once-a-day sweep).

What goes: every game whose COALESCE(end_utc, start_utc) is older than the
retention window — moves, labels, the game's coach debrief, moment
explanations, its chat thread, openings, visits, favorites, drill queue
rows. Positions/evals/embeddings/habit memberships are shared across games
(fen UNIQUE dedup), so they drop only when no surviving game reaches them
anymore; raw_payload archive blobs drop only when every game of their
month is gone (chess.com month archives stay refetchable, so old games can
come back from the source on the next sync — the Settings hint says this).

drill_day (the streak tally) accumulates per-day totals from every graded
attempt ever and is the only surviving aggregate that would overstate the
post-purge truth; it is rebuilt from the surviving drill_state rows.

Untouched on purpose: account/player rows (opponents recur across games),
eval_run / label_policy / habit_cluster metadata, coach_report and
habit_coach (whole-history prose, not per-game).
"""
from __future__ import annotations

import sqlite3
import time

DAY_MS = 86_400_000
DAY_LOOP_MS = DAY_MS          # the daily sweep interval
_CHUNK = 500                  # sqlite variable limit (>= 999 on old builds)


def purge(conn: sqlite3.Connection, days: int, *,
          now_ms: int | None = None) -> dict:
    """Delete every game older than `days` plus the derived rows that go
    with it; returns {games, cutoff}. days<=0 = no-op (no ledger row)."""
    if days <= 0:
        return {"games": 0}
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    cutoff = now - days * DAY_MS
    res = {"games": 0, "cutoff": cutoff}
    gids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE COALESCE(end_utc, start_utc) < ?",
        (cutoff,))]
    if gids:
        def _in(sql: str) -> None:
            for i in range(0, len(gids), _CHUNK):
                chunk = gids[i:i + _CHUNK]
                conn.execute(sql.format(",".join("?" * len(chunk))), chunk)

        # game-scoped children first (every FK stays satisfied)
        _in("DELETE FROM drill_state WHERE move_id IN "
            "(SELECT id FROM move WHERE game_id IN ({}))")
        for t in ("game_chat", "moment_coach", "coach_request", "game_coach",
                  "game_lichess_accuracy", "game_visit", "game_favorite",
                  "opening", "analysis_state", "game_payload", "game_player"):
            _in(f"DELETE FROM {t} WHERE game_id IN ({{}})")
        _in("DELETE FROM move_label WHERE move_id IN "
            "(SELECT id FROM move WHERE game_id IN ({}))")
        _in("DELETE FROM move WHERE game_id IN ({})")

        # positions no surviving game reaches anymore (edges of surviving
        # moves define reachability; shared positions stay until last use)
        orphans = [r["id"] for r in conn.execute(
            """SELECT p.id FROM position p WHERE NOT EXISTS (
                   SELECT 1 FROM move m
                   WHERE m.played_position_id = p.id
                      OR m.next_position_id = p.id)""")]
        for i in range(0, len(orphans), _CHUNK):
            chunk = orphans[i:i + _CHUNK]
            ph = ",".join("?" * len(chunk))
            for t in ("habit_membership", "position_embedding",
                      "evaluation", "position"):
                col = "id" if t == "position" else "position_id"
                conn.execute(f"DELETE FROM {t} WHERE {col} IN ({ph})", chunk)

        # archive payloads whose month lost every game (and any other blob
        # nothing links to anymore)
        conn.execute("DELETE FROM raw_payload WHERE id NOT IN "
                     "(SELECT payload_id FROM game_payload)")

        _in("DELETE FROM game WHERE id IN ({})")

        # streak tally: recompute from the surviving queue (days whose
        # graded attempts were all purged go back to zero rows)
        conn.execute("DELETE FROM drill_day")
        conn.execute(
            """INSERT INTO drill_day(day, drills, hits)
               SELECT strftime('%Y-%m-%d', last_utc/1000, 'unixepoch',
                               'localtime'),
                      COUNT(*),
                      SUM(CASE WHEN last_result='hit' THEN 1 ELSE 0 END)
               FROM drill_state WHERE last_utc IS NOT NULL
               GROUP BY 1""")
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


def count_older(conn: sqlite3.Connection, days: int,
                now_ms: "int | None" = None) -> int:
    """Preview for the Settings page: how many games the window would drop."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    return conn.execute(
        "SELECT COUNT(*) FROM game WHERE COALESCE(end_utc, start_utc) < ?",
        (now - days * DAY_MS,)).fetchone()[0]
