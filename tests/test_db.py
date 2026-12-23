"""Database bootstrap: schema creation/migration, location redirects,
session resolution and pragma setup."""
import sqlite3
import threading

import pytest

import chess
from chessstats import db as dbmod
from chessstats.db import (
    location_file,
    open_db,
    resolve_db_location,
    session_for,
)


def test_open_db_new_existing_and_pragmas(tmp_path):
    path = tmp_path / "new.db"
    conn = open_db(path)
    try:
        assert conn.row_factory is sqlite3.Row
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert conn.execute(
            "SELECT MAX(version) FROM schema_version").fetchone()[0] == 1
        conn.execute(
            "INSERT INTO game(source,source_game_id,start_utc,result)"
            " VALUES('chesscom','g1',1,'draw')")
        conn.commit()
        # foreign keys are enforced: a game_player with no game/player fails
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO game_player(game_id,player_id,color)"
                " VALUES(999,999,'white')")
    finally:
        conn.close()
    # reopening an existing database keeps its data
    conn2 = open_db(path)
    try:
        assert conn2.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 1
    finally:
        conn2.close()


def test_open_db_create_false_and_bad_version(tmp_path):
    with pytest.raises(RuntimeError, match="no schema"):
        open_db(tmp_path / "empty.db", create=False)
    q = tmp_path / "future.db"
    c = sqlite3.connect(q)
    c.execute("CREATE TABLE schema_version("
              "version INTEGER PRIMARY KEY, applied_utc INTEGER NOT NULL)")
    c.execute("INSERT INTO schema_version VALUES(2, 1)")
    c.commit()
    c.close()
    with pytest.raises(RuntimeError, match="unsupported schema_version 2"):
        open_db(q)


def test_open_db_missing_parent_dir(tmp_path):
    with pytest.raises(sqlite3.OperationalError):
        open_db(tmp_path / "nope" / "db.db")


def test_open_db_check_same_thread_false(tmp_path):
    conn = open_db(tmp_path / "thread.db", check_same_thread=False)
    try:
        out = []
        t = threading.Thread(
            target=lambda: out.append(conn.execute("SELECT 1").fetchone()[0]))
        t.start()
        t.join()
        assert out == [1]
    finally:
        conn.close()


def test_location_file_and_resolve_redirects(tmp_path):
    real = tmp_path / "real.db"
    real.write_bytes(b"")
    start = tmp_path / "start.db"
    assert location_file(start) == tmp_path / "start.db.location"
    location_file(start).write_text(str(real))
    assert resolve_db_location(start) == real.resolve()
    # hook: open_db follows the redirect and creates the target schema
    conn = open_db(start, create=True)
    try:
        assert conn.execute(
            "SELECT MAX(version) FROM schema_version").fetchone()[0] == 1
    finally:
        conn.close()
    assert real.stat().st_size > 0
    # blank redirect stops at the current path
    blank = tmp_path / "blank.db"
    blank.write_bytes(b"")
    location_file(blank).write_text("  \n")
    assert resolve_db_location(blank) == blank.resolve()
    # chain of redirects is followed
    mid = tmp_path / "mid.db"
    mid.write_bytes(b"")
    location_file(blank).write_text(str(mid))
    location_file(mid).write_text(str(real))
    assert resolve_db_location(blank) == real.resolve()


def test_resolve_db_location_cycle_and_too_long(tmp_path):
    a = tmp_path / "a.db"
    b = tmp_path / "b.db"
    a.write_bytes(b"")
    b.write_bytes(b"")
    location_file(a).write_text(str(b))
    location_file(b).write_text(str(a))
    with pytest.raises(RuntimeError, match="cycle"):
        resolve_db_location(a)
    for i in range(17):
        p = tmp_path / f"f{i}.db"
        p.write_bytes(b"")
        location_file(p).write_text(str(tmp_path / f"f{i + 1}.db"))
    with pytest.raises(RuntimeError, match="redirect chain too long"):
        resolve_db_location(tmp_path / "f0.db")


def test_session_for_handle_profile_legacy_and_missing(tmp_path):
    conn = open_db(tmp_path / "s.db")
    try:
        conn.execute(
            "INSERT INTO player(id,name,kind,source,source_username)"
            " VALUES(1,'My Profile','self','chesscom','mehandle')")
        conn.execute(
            "INSERT INTO account(id,source,username,self_player_id,"
            "added_utc) VALUES(1,'chesscom','mehandle',1,0)")
        conn.execute(
            "INSERT INTO account(id,source,username,self_player_id,"
            "added_utc) VALUES(2,'lichess','me_li',1,0)")
        conn.execute("UPDATE player SET account_id=1 WHERE id=1")
        # legacy edge: account linked only through player.account_id
        conn.execute(
            "INSERT INTO player(id,name,kind,source,source_username)"
            " VALUES(2,'Legacy','self','pgn','legacy')")
        conn.execute(
            "INSERT INTO account(id,source,username,added_utc)"
            " VALUES(3,'pgn','legacy',0)")
        conn.execute("UPDATE player SET account_id=3 WHERE id=2")
        conn.commit()

        assert session_for(conn, "mehandle") == {
            "self_player_id": 1,
            "names": {"chesscom": "mehandle", "lichess": "me_li"}}
        # handleless profile name, case-insensitive
        assert session_for(conn, "my profile") == {
            "self_player_id": 1,
            "names": {"chesscom": "mehandle", "lichess": "me_li"}}
        # legacy account edge resolves through account_id
        assert session_for(conn, "legacy") == {
            "self_player_id": 2, "names": {"pgn": "legacy"}}
        assert session_for(conn, "nobody") is None
    finally:
        conn.close()


def _old_schema_db(path):
    """A pre-upgrade v1 database: old PK on game_coach, old columns missing,
    bad opponent_watch row, and no `job` table."""
    c = sqlite3.connect(path)
    c.executescript(
        """
        CREATE TABLE schema_version(
            version INTEGER PRIMARY KEY, applied_utc INTEGER NOT NULL);
        INSERT INTO schema_version VALUES(1, 1);
        CREATE TABLE player(
            id INTEGER PRIMARY KEY, name TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'opponent', account_id INTEGER,
            source TEXT, source_username TEXT);
        CREATE TABLE account(
            id INTEGER PRIMARY KEY, source TEXT NOT NULL,
            username TEXT NOT NULL, added_utc INTEGER NOT NULL);
        CREATE TABLE position(id INTEGER PRIMARY KEY, fen TEXT);
        CREATE TABLE game(
            id INTEGER PRIMARY KEY, source TEXT NOT NULL,
            source_game_id TEXT NOT NULL, start_utc INTEGER, result TEXT);
        CREATE TABLE move(
            id INTEGER PRIMARY KEY, game_id INTEGER, ply INTEGER,
            played_position_id INTEGER);
        CREATE TABLE opponent_watch(
            source TEXT NOT NULL, username TEXT NOT NULL,
            status TEXT NOT NULL, status_detail TEXT, last_online INTEGER,
            first_seen_utc INTEGER NOT NULL,
            last_checked_utc INTEGER NOT NULL,
            PRIMARY KEY (source, username));
        CREATE TABLE game_coach(
            game_id INTEGER NOT NULL, model TEXT NOT NULL, title TEXT,
            body_md TEXT NOT NULL, stats_payload TEXT NOT NULL,
            updated_utc INTEGER NOT NULL, PRIMARY KEY (game_id));
        """
    )
    c.execute("INSERT INTO player(id,name,kind,account_id,source,source_username)"
              " VALUES(1,'Me','self',1,'chesscom','me')")
    c.execute("INSERT INTO account(id,source,username,added_utc)"
              " VALUES(1,'chesscom','me',0)")
    c.execute("INSERT INTO position(id,fen) VALUES(1,'fen-other')")
    c.execute("INSERT INTO position(id,fen) VALUES(2,?)", (chess.STARTING_FEN,))
    c.execute("INSERT INTO game(id,source,source_game_id,start_utc,result)"
              " VALUES(1,'chesscom','g1',1,'draw')")
    c.execute("INSERT INTO game(id,source,source_game_id,start_utc,result)"
              " VALUES(2,'lichess','g2',2,'draw')")
    c.execute("INSERT INTO move(id,game_id,ply,played_position_id)"
              " VALUES(1,1,0,1)")
    c.execute("INSERT INTO move(id,game_id,ply,played_position_id)"
              " VALUES(2,2,0,2)")
    c.execute(
        "INSERT INTO opponent_watch(source,username,status,status_detail,"
        "first_seen_utc,last_checked_utc)"
        " VALUES('chesscom','bad','closed','x',5,42)")
    c.execute(
        "INSERT INTO game_coach(game_id,model,title,body_md,stats_payload,"
        "updated_utc) VALUES(1,'m','t','body','{}',7)")
    c.commit()
    c.close()


def test_open_db_migrates_old_v1_schema(tmp_path):
    path = tmp_path / "old.db"
    _old_schema_db(path)
    conn = open_db(path)
    try:
        # additive columns exist
        cols = {r["name"] for r in conn.execute(
            "PRAGMA table_info(player)")}
        assert {"country", "country_checked_utc"} <= cols
        # account.self_player_id backfilled to its own self player
        assert conn.execute(
            "SELECT self_player_id FROM account WHERE id=1"
        ).fetchone()[0] == 1
        # game.start_fen backfilled from ply 0, STARTING_FEN cleared
        fens = {r["id"]: r["start_fen"] for r in conn.execute(
            "SELECT id, start_fen FROM game ORDER BY id")}
        assert fens == {1: "fen-other", 2: None}
        # old bad opponent_watch row gets its status date backfilled
        assert conn.execute(
            "SELECT last_status_utc, site_id FROM opponent_watch"
            " WHERE username='bad'").fetchone()[:] == (42, None)
        # coach PK rebuilt to include lang, row preserved
        pk = {r["name"] for r in conn.execute(
            "PRAGMA table_info(game_coach)") if r["pk"]}
        assert pk == {"game_id", "lang"}
        row = conn.execute(
            "SELECT game_id, model, title, body_md, lang FROM game_coach"
        ).fetchone()
        assert tuple(row) == (1, "m", "t", "body", "en")
        # additive tables were created even though absent before
        tables = {r["name"] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"moment_coach", "habit_coach", "opponent_watch"} <= tables
    finally:
        conn.close()


def test_open_db_migrates_old_job_kinds(tmp_path):
    path = tmp_path / "oldjob.db"
    c = sqlite3.connect(path)
    c.executescript(
        """
        CREATE TABLE schema_version(
            version INTEGER PRIMARY KEY, applied_utc INTEGER NOT NULL);
        INSERT INTO schema_version VALUES(1, 1);
        CREATE TABLE job(
            id INTEGER PRIMARY KEY,
            kind TEXT NOT NULL CHECK (kind IN ('fetch','report')),
            status TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
            params TEXT, cursor TEXT, error TEXT,
            created_utc INTEGER NOT NULL, started_utc INTEGER,
            finished_utc INTEGER);
        CREATE INDEX job_status ON job(kind, status);
        """
    )
    c.execute(
        "INSERT INTO job(id,kind,status,params,created_utc,finished_utc)"
        " VALUES(1,'report','complete','{}',10,20)")
    c.commit()
    c.close()
    conn = open_db(path)
    try:
        row = conn.execute(
            "SELECT id, kind, status, params, created_utc, finished_utc"
            " FROM job WHERE id=1").fetchone()
        assert tuple(row) == (1, "report", "complete", "{}", 10, 20)
        # rebuilt CHECK accepts the newer job kinds
        conn.execute(
            "INSERT INTO job(kind,status,created_utc)"
            " VALUES('habit_fit','queued',30)")
        conn.commit()
        assert conn.execute("SELECT COUNT(*) FROM job").fetchone()[0] == 2
        idx = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='index'"
            " AND name='job_status'").fetchone()
        assert idx is not None
    finally:
        conn.close()
