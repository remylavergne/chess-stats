"""Retention sweep tests: a hand-built mini DB (no engine, no network) —
an old game with every satellite row (chat, coach, drill, labels, shared
+ orphan positions, archive payload) and a young game that must survive.
Plus the Settings endpoints via a TestClient over an empty fixture DB."""
import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

from chessstats import purge
from chessstats.api import create_app
from chessstats.db import open_db

from tests.test_api import StubAdapter

NOW = int(time.time() * 1000)   # endpoints use the real clock; keep parity
DAY = 86_400_000
OLD = NOW - 400 * DAY            # older than every offered window
YOUNG = NOW - 10 * DAY


def _seed(conn):
    """game 1 = old (everything hangs off it), game 2 = young.
    position 1 is SHARED (both games reach it), position 2 old-only."""
    ex = conn.execute
    ex("INSERT INTO player(id,name,kind,source,source_username)"
       " VALUES (1,'me','self','chesscom','remylavergne')")
    ex("INSERT INTO player(id,name,kind) VALUES (2,'opp','opponent')")
    ex("INSERT INTO account(id, source, username, added_utc, self_player_id)"
       " VALUES (1,'chesscom','remylavergne',?,1)", (OLD,))
    for gid, st in ((1, OLD), (2, YOUNG)):
        ex("INSERT INTO game(id,source,source_game_id,start_utc,end_utc,result)"
           " VALUES (?,'chesscom',?,?,?,'white')", (gid, f"g{gid}", st, st))
        ex("INSERT INTO game_player(game_id,player_id,color) VALUES (?,1,'white')", (gid,))
        ex("INSERT INTO game_player(game_id,player_id,color) VALUES (?,2,'black')", (gid,))
        ex("INSERT INTO opening(game_id,eco,name) VALUES (?,'B20','Sicilian')", (gid,))
    for pid, fen in ((1, "pos1"), (2, "pos2"), (3, "pos3"), (4, "pos4")):
        ex("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
           " VALUES (?,?,?,0,32)", (pid, fen, pid))
    # game 1: m1 p1->p2, m2 p2->p1 | game 2: m3 p1->p4, m4 p4->p1
    for mid, gid, ply, pp, np_ in ((1, 1, 0, 1, 2), (2, 1, 1, 2, 1),
                                   (3, 2, 0, 1, 4), (4, 2, 1, 4, 1)):
        ex("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,to_sq,"
           "played_position_id,next_position_id) "
           "VALUES (?,?,?,'e4','e2e4','p','e2','e4',?,?)", (mid, gid, ply, pp, np_))
    ex("INSERT INTO eval_run(id,provider,params,params_hash,started_utc,status)"
       " VALUES (1,'stockfish','{}','h1',?,'complete')", (OLD,))
    ex("INSERT INTO label_policy(id,name,definition,definition_hash,created_utc)"
       " VALUES (1,'chesscom_like_v2','{}','h2',?)", (OLD,))
    for mid in (1, 2, 3, 4):
        ex("INSERT INTO move_label(move_id,eval_run_id,policy_id,label,cp_loss,"
           "wc_before,wc_after,wc_loss) VALUES (?,?,1,'blunder',50,0.8,0.3,0.5)",
           (mid, 1))
        ex("INSERT OR IGNORE INTO evaluation(position_id,eval_run_id,multipv,cp,depth)"
           " VALUES (?,?,1,50,10)", ((1 if mid in (1, 3) else 2 if mid == 2 else 4), 1))
    for gid, chat in ((1, "old chat"), (2, "young chat")):
        ex("INSERT INTO game_chat(game_id,role,content,focus_ply,created_utc)"
           " VALUES (?,'user',?,5,?)", (gid, chat, OLD))
    ex("INSERT INTO game_coach(game_id,model,body_md,stats_payload,updated_utc)"
       " VALUES (1,'m','b','{}',?)", (OLD,))
    ex("INSERT INTO moment_coach(game_id,ply,model,body_md,stats_payload,updated_utc)"
       " VALUES (1,0,'m','b','{}',?)", (OLD,))
    ex("INSERT INTO coach_request(game_id,status,requested_utc,updated_utc)"
       " VALUES (1,'done',?,?)", (OLD, OLD))
    ex("INSERT INTO analysis_state(game_id,eval_run_id,updated_utc) VALUES (1,1,?)", (OLD,))
    ex("INSERT INTO game_lichess_accuracy(game_id,eval_run_id,white,black,computed_utc)"
       " VALUES (1,1,50,50,?)", (OLD,))
    ex("INSERT INTO game_visit(game_id,player_id,opened_utc) VALUES (1,1,?)", (OLD,))
    ex("INSERT INTO game_favorite(game_id,player_id,favorited_utc) VALUES (1,1,?)", (OLD,))
    ex("INSERT INTO raw_payload(id,source,fetched_utc,kind,content_sha,content)"
       " VALUES (1,'chesscom',?,'archive','s1',x'7b7d'),"
       "(2,'chesscom',?,'archive','s2',x'7b7d')", (OLD, YOUNG))
    ex("INSERT INTO game_payload(game_id,payload_id) VALUES (1,1),(2,2)")
    ex("INSERT INTO position_embedding(position_id,model,vector,dim)"
       " VALUES (1,'m',x'00000000',1),(2,'m',x'00000000',1)")
    ex("INSERT INTO habit_cluster(id,model,k,fit_utc,centroid,dim)"
       " VALUES (1,'m',2,?,x'00000000',1)", (OLD,))
    ex("INSERT INTO habit_membership(position_id,cluster_id,distance)"
       " VALUES (1,1,0.1),(2,1,0.2)")
    # drill queue on the old game's move + one hit on the young game
    ex("INSERT INTO drill_state(move_id,due_utc,last_utc,last_result)"
       " VALUES (1,?,?, 'miss'),(3,?,?, 'hit')", (OLD, OLD, NOW, YOUNG))
    ex("INSERT INTO drill_day(day,drills,hits) VALUES ('bogus',5,2)")
    conn.commit()


def _db(tmp_path):
    conn = open_db(tmp_path / "p.db")
    _seed(conn)
    return conn


def _rows(conn, sql):
    return conn.execute(sql).fetchall()


def test_purge_sweeps_old_game_and_satellites(tmp_path):
    conn = _db(tmp_path)
    res = purge.purge(conn, 180, now_ms=NOW)
    assert res["games"] == 1
    assert res["cutoff"] == NOW - 180 * DAY
    # old game and everything keyed to it is gone
    assert conn.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 1
    for t, n in (("game_chat", 1), ("game_coach", 0), ("moment_coach", 0),
                 ("coach_request", 0), ("analysis_state", 0),
                 ("game_lichess_accuracy", 0), ("game_visit", 0),
                 ("game_favorite", 0), ("opening", 1), ("game_player", 2),
                 ("move", 2), ("move_label", 2), ("drill_state", 1),
                 ("game_payload", 1)):
        left = conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
        assert left == n, f"{t}: {left} rows left, expected {n}"
    # young game untouched
    assert conn.execute("SELECT COUNT(*) FROM game_chat WHERE game_id=2"
                        ).fetchone()[0] == 1
    # positions: shared + young-only stay; old-only (2) and the never-used
    # orphan (3) are reclaimed
    assert [r[0] for r in _rows(conn, "SELECT id FROM position ORDER BY id")] \
        == [1, 4]
    # embeddings/memberships/evals follow the positions they key
    assert [r[0] for r in _rows(conn, "SELECT position_id FROM position_embedding")] == [1]
    assert [r[0] for r in _rows(conn, "SELECT position_id FROM habit_membership")] == [1]
    assert conn.execute("SELECT COUNT(*) FROM evaluation WHERE position_id=2"
                        ).fetchone()[0] == 0
    # the old game's month archive goes, the young one's stays
    assert [r[0] for r in _rows(conn, "SELECT id FROM raw_payload")] == [2]
    # players survive (opponents recur across games)
    assert conn.execute("SELECT COUNT(*) FROM player").fetchone()[0] == 2
    # ledger row records the sweep
    run = conn.execute("SELECT days, games_purged FROM purge_run").fetchone()
    assert (run["days"], run["games_purged"]) == (180, 1)


def test_drill_day_rebuilt_from_surviving_rows(tmp_path):
    conn = _db(tmp_path)
    purge.purge(conn, 180, now_ms=NOW)
    days = _rows(conn, "SELECT day, drills, hits FROM drill_day")
    # the hand-inserted 'bogus' totals are gone; only the young game's hit
    # survives, bucketed on its own day
    assert [(d["day"], d["drills"], d["hits"]) for d in days] == \
        [(time.strftime("%Y-%m-%d", time.localtime(YOUNG / 1000)), 1, 1)]


def test_noop_when_nothing_due(tmp_path):
    conn = _db(tmp_path)
    assert purge.count_older(conn, 3650, now_ms=NOW) == 0
    assert purge.purge(conn, 3650, now_ms=NOW)["games"] == 0
    assert conn.execute("SELECT COUNT(*) FROM game").fetchone()[0] == 2
    assert conn.execute("SELECT COUNT(*) FROM game_chat").fetchone()[0] == 2
    assert purge.last_purge_utc(conn) == NOW       # no-op is still logged
    assert purge.purge(conn, 0, now_ms=NOW) == {"games": 0}
    assert conn.execute("SELECT COUNT(*) FROM purge_run").fetchone()[0] == 1


def test_last_purge_utc_empty_db(tmp_path):
    conn = open_db(tmp_path / "empty.db")
    assert purge.last_purge_utc(conn) is None


def test_settings_persist_purge_keys(tmp_path):
    """The two Settings keys ride the app_config row; the API round-trips
    them and the window validates 30..3650."""
    app = create_app(tmp_path / "s.db", adapter_factory=StubAdapter,
                     auto_coach=False)
    c = TestClient(app)
    st = c.get("/api/settings").json()["settings"]
    assert st["purge_enabled"] is False and st["purge_older_than_days"] == 180
    r = c.post("/api/settings", json={"settings": {
        "purge_enabled": True, "purge_older_than_days": 90}})
    assert r.status_code == 200
    assert r.json()["settings"]["purge_older_than_days"] == 90
    assert c.post("/api/settings", json={"settings": {
        "purge_older_than_days": 7}}).status_code == 422


def test_purge_endpoints(tmp_path):
    db = tmp_path / "e.db"
    conn = open_db(db)
    _seed(conn)
    conn.close()
    app = create_app(db, adapter_factory=StubAdapter, auto_coach=False)
    c = TestClient(app)

    # preview reflects the stored window; purge_run keys are read from the
    # app_config row, so seed it (400d ago old game → 1 due at 180d)
    conn = open_db(db)
    conn.execute("UPDATE app_config SET settings=json_set(settings,"
                 "'$.purge_older_than_days',180) WHERE id=1")
    conn.commit()
    conn.close()

    st = c.get("/api/settings/purge").json()
    assert st["days"] == 180 and st["enabled"] is False
    assert st["last_run_utc"] is None
    assert st["games_due"] == 1

    r = c.post("/api/settings/purge/run")
    assert r.status_code == 200
    body = r.json()
    assert body["games"] == 1 and "freed_bytes" in body
    assert c.get("/api/settings/purge").json()["last_run_utc"] is not None
    assert c.get("/api/settings/purge").json()["games_due"] == 0

    # a live sync job blocks the sweep (VACUUM would stall the writer)
    conn = open_db(db)
    conn.execute("INSERT INTO job(kind,status,created_utc) "
                 "VALUES ('fetch','running',?)", (NOW,))
    conn.commit()
    conn.close()
    assert c.post("/api/settings/purge/run").status_code == 409
