"""Database backups: a snapshot is a complete verified copy; the verify
gate refuses to keep a bad one; pruning keeps the newest `keep` files;
names outside the snapshot pattern never reach the filesystem."""
import sqlite3

import pytest

from chessstats import backups
from chessstats.db import open_db


def _src_db(tmp_path):
    """A real little database (open_db schema + a few games)."""
    conn = open_db(tmp_path / "chessstats.db")
    for i in range(1, 4):
        conn.execute("INSERT INTO game(id,source,source_game_id,start_utc,result)"
                     "VALUES(?,'chesscom',?,?,?)", (i, str(i), i * 1000, "draw"))
    conn.commit()
    conn.close()
    return tmp_path / "chessstats.db"


def test_create_list_verify(tmp_path):
    db = _src_db(tmp_path)
    res = backups.create(db, now_s=1_000_000)
    assert res["name"].startswith("chessstats-") and res["games"] == 3
    assert res["pruned"] == [] and res["utc"] > 0
    (snap,) = backups.list_snapshots(db)
    assert snap == {"name": res["name"], "utc": res["utc"],
                    "bytes": res["bytes"], "games": 3}
    # the snapshot is a real database, not a stub
    sconn = sqlite3.connect(backups.snapshot_path(db, res["name"]))
    assert sconn.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    assert sconn.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 3
    sconn.close()


def test_same_minute_gets_suffix(tmp_path):
    db = _src_db(tmp_path)
    a = backups.create(db, now_s=1_000_020)
    b = backups.create(db, now_s=1_000_050)     # 30 s later: same minute
    assert a["name"] != b["name"] and b["name"].endswith("-2.db")


def test_prune_keeps_newest(tmp_path):
    db = _src_db(tmp_path)
    created = [backups.create(db, keep=2, now_s=1_000_000 + i * 120)["name"]
               for i in range(4)]
    names = [s["name"] for s in backups.list_snapshots(db)]
    assert names == [created[3], created[2]]


def test_stray_files_ignored(tmp_path):
    db = _src_db(tmp_path)
    backups.create(db, now_s=1_000_000)
    folder = backups.backups_dir(db)
    (folder / "evil.db").write_bytes(b"not a backup")
    (folder / "chessstats-notes.txt").write_text("keep me")
    names = [s["name"] for s in backups.list_snapshots(db)]
    assert all(n.startswith("chessstats-") and n.endswith(".db") for n in names)
    assert len(names) == 1


def test_verify_gate_rejects_mismatch(tmp_path, monkeypatch):
    """A snapshot whose contents disagree with the source never survives:
    the copy reports a different game count than the live database."""
    db = _src_db(tmp_path)
    counts = iter([9, 3])          # copy says 9, source says 3
    monkeypatch.setattr(backups, "_game_count", lambda conn: next(counts))
    with pytest.raises(RuntimeError, match="failed verification"):
        backups.create(db, now_s=1_000_000)
    assert backups.list_snapshots(db) == []


def test_names_are_validated():
    for bad in ("../evil.db", "evil.db", "chessstats-x.db", "",
                "chessstats-2026-12-07-1234.db/../../etc/passwd",
                "chessstats-2026-12-07-1234.db\nx"):
        with pytest.raises(ValueError):
            backups.safe_name(bad)
    with pytest.raises(ValueError):
        backups.snapshot_path("unused.db", "../evil.db")

def test_list_and_latest_without_backups_dir(tmp_path):
    db = tmp_path / "empty.db"
    assert backups.backups_dir(db) == tmp_path / "backups"
    assert backups.list_snapshots(db) == []
    assert backups.latest_utc(db) is None


def test_corrupt_snapshot_listed_with_games_none_and_latest(tmp_path):
    db = _src_db(tmp_path)
    folder = backups.backups_dir(db)
    folder.mkdir(parents=True, exist_ok=True)
    bad = folder / "chessstats-2026-01-01-1200.db"
    bad.write_bytes(b"not a sqlite database at all")
    snaps = backups.list_snapshots(db)
    assert len(snaps) == 1
    assert snaps[0]["name"] == bad.name
    assert snaps[0]["games"] is None
    assert snaps[0]["bytes"] == bad.stat().st_size
    assert backups.latest_utc(db) == snaps[0]["utc"]


def test_snapshot_path_delete_and_latest_utc(tmp_path):
    db = _src_db(tmp_path)
    with pytest.raises(FileNotFoundError):
        backups.snapshot_path(db, "chessstats-2026-01-01-1200.db")
    res = backups.create(db, now_s=1_000_000)
    path = backups.snapshot_path(db, res["name"])
    assert path == backups.backups_dir(db) / res["name"]
    assert backups.latest_utc(db) == res["utc"]
    backups.delete(db, res["name"])
    assert not path.exists()
    assert backups.latest_utc(db) is None
    with pytest.raises(FileNotFoundError):
        backups.delete(db, res["name"])
    with pytest.raises(ValueError):
        backups.delete(db, "../evil.db")


def test_create_sqlite_error_cleans_up_dest(tmp_path, monkeypatch):
    db = _src_db(tmp_path)

    def boom(conn):
        raise sqlite3.OperationalError("cannot read snapshot")

    monkeypatch.setattr(backups, "_game_count", boom)
    with pytest.raises(RuntimeError, match="failed verification"):
        backups.create(db, now_s=1_000_000)
    # the partial/bad snapshot must not survive the verification failure
    assert backups.list_snapshots(db) == []
    assert not backups.backups_dir(db).joinpath(
        "chessstats-2026-01-01-1200.db").exists()


def test_create_with_live_wal_connection(tmp_path):
    """VACUUM INTO takes a consistent snapshot while the live WAL database
    still has an open writer/reader connection."""
    db = tmp_path / "live.db"
    conn = open_db(db)
    conn.execute(
        "INSERT INTO game(source,source_game_id,start_utc,result)"
        " VALUES('chesscom','g1',1,'draw')")
    conn.commit()
    try:
        res = backups.create(db, now_s=1_000_000)
        assert res["games"] == 1
        vc = sqlite3.connect(backups.snapshot_path(db, res["name"]))
        try:
            assert vc.execute("PRAGMA quick_check").fetchone()[0] == "ok"
            assert vc.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 1
        finally:
            vc.close()
    finally:
        conn.close()
