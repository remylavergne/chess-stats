"""Danger zone: wipe one account's data — the displayed account only.

The Settings → Danger zone button runs this: every game the account's
session played, all rows derived from those games, and the account's
own per-player rows (habit coach, reports, rating history for ALL
handles of the session — chess.com + lichess share one self_player_id).
Identity (account + player rows) always stays so the login survives
and ↻ re-sync can rebuild; other accounts and their data are never
touched; shared regenerable caches (positions, embeddings, evaluations,
label policy, habit clusters) stay because other accounts' games may
reference them. The session's settings row (account_config) goes only
with also_settings; app_config (global) is never touched.

drill_day rows are account-less daily tallies (drills.py writes
LOCAL-day keys, one row per day for every account combined) that
cannot be decomposed per account: a touched day's row goes only when
no surviving drill_state maps to that local day anymore. drill_day
carries no game content, so a retained row leaks nothing.

Deletion runs with foreign_keys OFF (one logical wipe; ordering never
matters) in a single transaction. The busy-job guard lives in api.py.
"""
from __future__ import annotations

import sqlite3
import time
from . import deep_analysis
from . import fairplay
from . import stats
from .db import session_for


def wipe_account(conn: sqlite3.Connection, username: str, *,
                 also_settings: bool = False) -> dict:
    """Delete everything belonging to the session that owns `username`.

    Raises LookupError for an unknown handle or profile name. Returns
    {"games": n, "handles": [username, ...], "settings_reset": bool}.
    """
    sess = session_for(conn, username)
    if sess is None:
        raise LookupError(f"no account linked to {username!r}")
    pid = sess["self_player_id"]
    handles = [(src, u) for src, u in sess["names"].items() if u]

    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        game_ids = [r[0] for r in conn.execute(
            "SELECT game_id FROM game_player WHERE player_id = ?", (pid,))]

        if game_ids:
            q = ",".join("?" * len(game_ids))
            # Days (LOCAL — the key drills.py writes) the wiped drills
            # touched; read before drill_state goes.
            touched = {time.strftime("%Y-%m-%d",
                                     time.localtime(lu / 1000))
                       for (lu,) in conn.execute(
                           "SELECT last_utc FROM drill_state WHERE move_id IN"
                           f" (SELECT id FROM move WHERE game_id IN ({q}))"
                           " AND last_utc IS NOT NULL", game_ids)}

            # move_label first: keyed by move id, goes before the moves.
            conn.execute(
                f"DELETE FROM move_label WHERE move_id IN"
                f" (SELECT id FROM move WHERE game_id IN ({q}))", game_ids)
            conn.execute(
                f"DELETE FROM drill_state WHERE move_id IN"
                f" (SELECT id FROM move WHERE game_id IN ({q}))", game_ids)
            for tbl in ("coach_request", "moment_coach", "game_coach",
                        "game_chat", "game_visit", "game_favorite",
                        "game_lichess_accuracy", "opening",
                        "analysis_state", "game_payload", "game_player",
                        "move", "game"):
                key = "id" if tbl == "game" else "game_id"
                conn.execute(f"DELETE FROM {tbl} WHERE {key} IN ({q})",
                             game_ids)

            # Touched drill_day rows: a day's tally goes only when no
            # surviving drill_state maps to that local day anymore (the
            # wiped account was the sole practitioner). A day another
            # account also practiced keeps its row — it carries real
            # practice, not phantoms.
            if touched:
                live = {time.strftime("%Y-%m-%d",
                                      time.localtime(lu / 1000))
                        for (lu,) in conn.execute(
                            "SELECT last_utc FROM drill_state"
                            " WHERE last_utc IS NOT NULL")}
                gone = sorted(d for d in touched if d not in live)
                if gone:
                    conn.execute(
                        "DELETE FROM drill_day WHERE day IN (%s)"
                        % ",".join("?" * len(gone)), gone)

        # Raw payloads no surviving game references anymore go too; the
        # ones other accounts still reference stay.
        conn.execute(
            "DELETE FROM raw_payload"
            " WHERE id NOT IN (SELECT payload_id FROM game_payload)")

        # --- per-player rows (identity itself stays) ----------------------
        conn.execute("DELETE FROM habit_coach WHERE player_id = ?", (pid,))
        conn.execute("DELETE FROM coach_report WHERE player_id = ?", (pid,))

        # Rating history of EVERY handle of the session (the linked
        # chess.com + lichess handles share one self_player_id). A
        # profile with no handle linked yet has none.
        if handles:
            pairs = ",".join("(?,?)" for _ in handles)
            conn.execute(
                f"DELETE FROM platform_rating WHERE (source, username) IN ({pairs})",
                [v for pair in handles for v in pair])

        # The session's settings row goes only when explicitly asked.
        if also_settings:
            conn.execute(
                "DELETE FROM account_config WHERE self_player_id = ?", (pid,))

        conn.commit()
        # The wiped account's games/labels are gone: the fair-play reference
        # pass, cached rating-trend results and deep-analysis reports are
        # stale. Drop them all.
        fairplay.invalidate_level_cache()
        stats.invalidate_trend_cache()
        deep_analysis.invalidate_deep_cache()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.execute("PRAGMA foreign_keys=ON")

    return {"games": len(game_ids),
            "handles": [u for _, u in handles],
            "settings_reset": also_settings}