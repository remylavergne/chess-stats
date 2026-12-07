"""Database backups: VACUUM INTO snapshots of the live SQLite file.

A backup is one self-contained .db file under <db-dir>/backups/ named
chessstats-YYYY-MM-DD-HHMM.db. VACUUM INTO takes a consistent snapshot
even while the server writes (WAL), and the copy lands defragmented, so
the file is a ready-to-restore database, not a partial dump.

Every created file is verified before it counts: PRAGMA quick_check must
answer 'ok' and the game count must match the live database — a backup
that disagrees with its source is deleted and raises.

Retention keeps the newest backup_keep files (config, default 10); the
prune runs right after each create, so the folder can never grow past
keep + one transient file. Files older than the window are never touched
automatically beyond that (restoring stays a manual copy over --db).

No job row (same reasoning as purge_run): creating one snapshot is a
single fast statement, and the file list in the folder IS the status.
"""
from __future__ import annotations

import re
import sqlite3
import time
from pathlib import Path

NAME_RE = re.compile(r"chessstats-\d{4}-\d{2}-\d{2}-\d{4}(?:-\d+)?\.db$")


def backups_dir(db_path: str | Path) -> Path:
    """The folder next to the live database that holds its snapshots."""
    return Path(db_path).parent / "backups"


def _game_count(conn: sqlite3.Connection) -> int:
    return conn.execute("SELECT COUNT(*) AS n FROM game").fetchone()["n"]


def safe_name(name: str) -> str:
    """Reject anything that could escape the backups folder."""
    if not NAME_RE.fullmatch(name):
        raise ValueError(f"not a backup file name: {name!r}")
    return name


def create(db_path: str | Path, *, keep: int = 10,
           now_s: float | None = None) -> dict:
    """One verified snapshot; prunes to the newest `keep`. Returns
    {"name", "utc", "bytes", "games", "pruned": [names removed]}."""
    src = Path(db_path)
    folder = backups_dir(src)
    folder.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%d-%H%M", time.localtime(now_s or time.time()))
    name = f"chessstats-{stamp}.db"
    n = 1
    while (folder / name).exists():      # two backups in the same minute
        n += 1
        name = f"chessstats-{stamp}-{n}.db"
    dest = folder / name
    sc = sqlite3.connect(str(src))
    try:
        sc.execute("VACUUM INTO ?", (str(dest),))
    finally:
        sc.close()
    # verification gate: a snapshot that disagrees with its source is not
    # a backup
    try:
        vc = sqlite3.connect(str(dest))
        try:
            vc.row_factory = sqlite3.Row
            ok = [r[0] for r in vc.execute("PRAGMA quick_check")]
            games = _game_count(vc)
        finally:
            vc.close()
        with sqlite3.connect(str(src)) as lc:
            lc.row_factory = sqlite3.Row
            src_games = _game_count(lc)
    except sqlite3.Error as e:
        dest.unlink(missing_ok=True)
        raise RuntimeError(f"backup {name} failed verification: {e!r}") from e
    if ok != ["ok"] or games != src_games:
        dest.unlink(missing_ok=True)
        raise RuntimeError(
            f"backup {name} failed verification "
            f"(quick_check {ok}, {games} games vs {src_games})")
    pruned = [f["name"] for f in list_snapshots(db_path)[keep:]]
    for fname in pruned:
        (folder / fname).unlink(missing_ok=True)
    return {"name": name, "utc": int(dest.stat().st_mtime * 1000),
            "bytes": dest.stat().st_size, "games": games, "pruned": pruned}


def list_snapshots(db_path: str | Path) -> list[dict]:
    """Snapshots newest-first: {"name", "utc", "bytes", "games"} (games
    read from each snapshot — cheap, the table count is a constant)."""
    folder = backups_dir(db_path)
    out = []
    if not folder.is_dir():
        return out
    for p in sorted(folder.iterdir(), key=lambda p: p.stat().st_mtime,
                    reverse=True):
        if not NAME_RE.fullmatch(p.name):
            continue
        games = None
        try:
            vc = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
            try:
                vc.row_factory = sqlite3.Row
                games = _game_count(vc)
            finally:
                vc.close()
        except sqlite3.Error:
            pass                        # unreadable snapshot: list it anyway
        st = p.stat()
        out.append({"name": p.name, "utc": int(st.st_mtime * 1000),
                    "bytes": st.st_size, "games": games})
    return out


def snapshot_path(db_path: str | Path, name: str) -> Path:
    """Path of one named snapshot (must exist); the name is validated."""
    p = backups_dir(db_path) / safe_name(name)
    if not p.is_file():
        raise FileNotFoundError(name)
    return p


def delete(db_path: str | Path, name: str) -> None:
    (backups_dir(db_path) / safe_name(name)).unlink()


def latest_utc(db_path: str | Path) -> int | None:
    """When the newest snapshot was taken (ms), or None — the clock the
    periodic loop anchors on so restarts do not re-back-up immediately."""
    snaps = list_snapshots(db_path)
    return snaps[0]["utc"] if snaps else None
