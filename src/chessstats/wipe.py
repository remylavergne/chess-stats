"""Danger zone: wipe every piece of user data from the database.

The Settings → Danger zone button ("delete all data") runs this: every
game-derived row goes — games, moves, labels, analysis, engine runs,
payloads, openings, coach texts, chats, drills, visits, favourites,
ratings, opponent watch, habit vectors, embeddings and job history — for
every account. Identity (account/player rows) always stays so the login
survives; the settings rows (app_config global + account_config per
account) stay unless `also_settings`; the snapshots on disk stay unless
`also_backups` — deleting them makes the wipe undoable through a
restore, which matches the local-first promise.

Deletion runs with foreign_keys OFF (one logical wipe, ordering never
matters) in a single transaction. The busy-job guard lives in api.py.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

from . import backups

# Every data table. Never listed: account + player (identity — the login
# survives), app_config + account_config (settings, opt-in via
# also_settings), schema_version. label_policy is a definition cache
# (rebuilt on demand by analysis.py), so it goes with the data.
DATA_TABLES = (
    "move_label", "game_chat", "game_coach", "moment_coach",
    "coach_request", "coach_report", "habit_coach", "habit_membership",
    "habit_cluster", "game_visit", "game_favorite", "game_lichess_accuracy",
    "platform_rating", "opponent_watch", "drill_state", "drill_day",
    "purge_run", "job", "label_policy", "position_embedding", "position",
    "analysis_state", "evaluation", "eval_run", "raw_payload",
    "game_payload", "opening", "move", "game",
)
SETTING_TABLES = ("app_config", "account_config")


def wipe_all(conn: sqlite3.Connection, *, also_settings: bool = False) -> dict:
    """Delete every data table (and optionally the settings rows). Returns
    {"tables": {name: rows_deleted}, "settings_reset": bool}."""
    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        counts: dict[str, int] = {}
        for t in DATA_TABLES:
            counts[t] = max(conn.execute(f"DELETE FROM {t}").rowcount, 0)
        if also_settings:
            for t in SETTING_TABLES:
                conn.execute(f"DELETE FROM {t}")
        conn.commit()
    finally:
        conn.execute("PRAGMA foreign_keys=ON")
    return {"tables": counts, "settings_reset": bool(also_settings)}


def remove_backup_files(db_path: str | Path) -> list[str]:
    """Delete every snapshot on disk (also_backups). Returns the removed
    names; files outside the snapshot name pattern are never touched."""
    folder = backups.backups_dir(db_path)
    removed: list[str] = []
    if folder.is_dir():
        for p in sorted(folder.iterdir()):
            if backups.NAME_RE.fullmatch(p.name):
                p.unlink()
                removed.append(p.name)
    return removed