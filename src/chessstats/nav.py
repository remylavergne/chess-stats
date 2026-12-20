"""Menu badges: "to acknowledge" counters.

Each badge is the number of *new* items since this session last opened that
tab — visiting the tab acknowledges them (POST /nav/seen). Fair-play uses a
count watermark (the flag level is computed live, no event timestamp);
drills and opponent accounts use an event timestamp stored at the last
visit: a drill is new when its due time passed after the visit, an account
when it turned closed/gone after the visit.

Table `nav_seen` (one row per session × badge) keeps both: seen_count (used
by fair-play; informational for the others) and seen_utc (used by drills and
opponents).
"""
from __future__ import annotations

import sqlite3
import time

from . import fairplay
from .stats import _policy

BADGES = ("drills", "opponents", "fairplay")
POLICY = "chesscom_like_v2"


def _seen(conn: sqlite3.Connection, self_player_id: int) -> dict[str, dict]:
    rows = conn.execute(
        "SELECT badge, seen_count, seen_utc FROM nav_seen WHERE self_player_id=?",
        (self_player_id,))
    return {r["badge"]: {"count": r["seen_count"], "utc": r["seen_utc"]}
            for r in rows}


def _drills_counts(conn: sqlite3.Connection, self_player_id: int,
                   since_utc: int) -> tuple[int, int]:
    now = int(time.time() * 1000)
    pol = _policy(conn, POLICY)
    row = conn.execute(
        """SELECT COALESCE(SUM(CASE WHEN ds.due_utc <= ? THEN 1 ELSE 0 END),0)
                    AS due,
                  COALESCE(SUM(CASE WHEN ds.due_utc <= ? AND ds.due_utc > ?
                                    THEN 1 ELSE 0 END),0) AS new
           FROM move_label ml
           JOIN move m ON m.id=ml.move_id
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
                AND (m.ply % 2 = 0) = (gp.color='white')
           JOIN drill_state ds ON ds.move_id=m.id
           WHERE ml.policy_id=? AND ml.label IN ('blunder','mistake')
             AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=g.id AND status='complete')
             AND json_extract(ml.reason,'$.engine_best_uci') IS NOT NULL""",
        (now, now, since_utc, self_player_id, pol)).fetchone()
    return int(row["due"]), int(row["new"])


def _opponents_counts(conn: sqlite3.Connection,
                      since_utc: int) -> tuple[int, int]:
    r = conn.execute(
        """SELECT COALESCE(SUM(status IN ('closed','gone')),0) AS bad,
                  COALESCE(SUM(status IN ('closed','gone')
                               AND last_status_utc > ?),0) AS new
           FROM opponent_watch""", (since_utc,)).fetchone()
    return int(r["bad"]), int(r["new"])


def _fairplay_counts(conn: sqlite3.Connection, self_player_id: int,
                     seen_count: int) -> tuple[int, int]:
    counts = fairplay.flagged_games(
        conn, self_player_id, policy=POLICY, summary=True)["counts"]
    count = int(counts.get("suspicious", 0)) + int(counts.get("highly_suspicious", 0))
    return count, max(0, count - seen_count)


def _counts(conn: sqlite3.Connection, self_player_id: int, badge: str,
            meta: dict) -> tuple[int, int]:
    if badge == "drills":
        return _drills_counts(conn, self_player_id, meta["utc"])
    if badge == "opponents":
        return _opponents_counts(conn, meta["utc"])
    return _fairplay_counts(conn, self_player_id, meta["count"])


def badges(conn: sqlite3.Connection, self_player_id: int) -> dict[str, dict]:
    """{badge: {count, new}} — count is the live total, new the number still
    to acknowledge (max(0, count - seen) for fair-play, events after the last
    visit for drills/opponents)."""
    seen = _seen(conn, self_player_id)
    out: dict[str, dict] = {}
    for b in BADGES:
        meta = seen.get(b, {"count": 0, "utc": 0})
        count, new = _counts(conn, self_player_id, b, meta)
        out[b] = {"count": count, "new": new}
    return out


def ack(conn: sqlite3.Connection, self_player_id: int, badge: str) -> dict:
    """Acknowledge one badge: everything currently counted is now seen."""
    if badge not in BADGES:
        raise ValueError(f"unknown badge {badge!r}")
    now = int(time.time() * 1000)
    meta = _seen(conn, self_player_id).get(badge, {"count": 0, "utc": 0})
    count, _ = _counts(conn, self_player_id, badge, meta)
    conn.execute(
        """INSERT INTO nav_seen (self_player_id, badge, seen_count, seen_utc)
           VALUES (?,?,?,?)
           ON CONFLICT(self_player_id, badge) DO UPDATE SET
             seen_count=excluded.seen_count, seen_utc=excluded.seen_utc""",
        (self_player_id, badge, count, now))
    conn.commit()
    return {"badge": badge, "count": count, "new": 0}
