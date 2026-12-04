"""Coach-note retention tests: a hand-built mini DB (no engine, no
network) — an old game carrying every generated-text table (moment
explanations, debrief, coach_request, chat thread) plus engine data and
game rows that must SURVIVE, and a young game nothing may touch.
Plus the Settings endpoints via a TestClient over a seeded DB."""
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
    """game 1 = old (all coach text hangs off it), game 2 = young."""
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
    for pid, fen in ((1, "pos1"), (2, "pos2")):
        ex("INSERT INTO position(id,fen,hash64,piece_count) VALUES (?,?,?,32)",
           (pid, fen, pid))
    for mid, gid, ply, pp, np_ in ((1, 1, 0, 1, 2), (2, 1, 1, 2, 1),
                                   (3, 2, 0, 1, 2), (4, 2, 1, 2, 1)):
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
    ex("INSERT INTO analysis_state(game_id,eval_run_id,updated_utc) VALUES (1,1,?)", (OLD,))
    ex("INSERT INTO position_embedding(position_id,model,vector,dim)"
       " VALUES (1,'m',x'00000000',1)")
    ex("INSERT INTO drill_state(move_id,due_utc,last_utc,last_result)"
       " VALUES (1,?,?,'miss')", (OLD, OLD))
    # the generated text (this is what gets purged):
    for gid, chat in ((1, "old chat"), (2, "young chat")):
        ex("INSERT INTO game_chat(game_id,role,content,focus_ply,created_utc)"
           " VALUES (?,'user',?,5,?)", (gid, chat, OLD))
    ex("INSERT INTO game_coach(game_id,model,body_md,stats_payload,updated_utc)"
       " VALUES (1,'m','b','{}',?)", (OLD,))
    ex("INSERT INTO moment_coach(game_id,ply,model,body_md,stats_payload,updated_utc)"
       " VALUES (1,0,'m','b','{}',?), (1,1,'m','b','{}',?)", (OLD, OLD))
    ex("INSERT INTO coach_request(game_id,status,requested_utc,updated_utc)"
       " VALUES (1,'done',?,?)", (OLD, OLD))
    conn.commit()


def _db(tmp_path):
    conn = open_db(tmp_path / "p.db")
    _seed(conn)
    return conn


def _n(conn, t):
    return conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]


def test_sweep_clears_notes_keeps_everything_else(tmp_path):
    conn = _db(tmp_path)
    res = purge.purge(conn, 180, now_ms=NOW)
    assert res["games"] == 1                      # old game's NOTES purged
    assert res["cutoff"] == NOW - 180 * DAY
    # generated text gone
    assert _n(conn, "moment_coach") == 0
    assert _n(conn, "game_coach") == 0
    assert _n(conn, "coach_request") == 0
    assert conn.execute("SELECT COUNT(*) FROM game_chat WHERE game_id=1"
                        ).fetchone()[0] == 0
    # young game's chat untouched
    assert conn.execute("SELECT COUNT(*) FROM game_chat WHERE game_id=2"
                        ).fetchone()[0] == 1
    # the library itself is intact
    assert _n(conn, "game") == 2
    assert _n(conn, "move") == 4
    assert _n(conn, "move_label") == 4
    assert _n(conn, "position") == 2
    assert _n(conn, "position_embedding") == 1
    assert _n(conn, "analysis_state") == 1
    assert _n(conn, "drill_state") == 1
    # ledger row records the sweep
    run = conn.execute("SELECT days, games_purged FROM purge_run").fetchone()
    assert (run["days"], run["games_purged"]) == (180, 1)


def test_noop_when_no_notes_due(tmp_path):
    conn = _db(tmp_path)
    assert purge.count_with_notes(conn, 3650, now_ms=NOW) == 0
    assert purge.purge(conn, 3650, now_ms=NOW)["games"] == 0
    assert _n(conn, "game_chat") == 2
    assert _n(conn, "moment_coach") == 2
    assert purge.last_purge_utc(conn) == NOW       # no-op is still logged
    assert purge.purge(conn, 0, now_ms=NOW) == {"games": 0}
    assert _n(conn, "purge_run") == 1


def test_game_without_notes_is_not_due(tmp_path):
    """A game with no coach text at all never counts as due (its sweep
    would be a no-op) — count and sweep agree."""
    conn = _db(tmp_path)
    conn.execute("DELETE FROM game_chat WHERE game_id=1")
    conn.execute("DELETE FROM game_coach WHERE game_id=1")
    conn.execute("DELETE FROM moment_coach WHERE game_id=1")
    conn.execute("DELETE FROM coach_request WHERE game_id=1")
    conn.commit()
    assert purge.count_with_notes(conn, 180, now_ms=NOW) == 0
    assert purge.purge(conn, 180, now_ms=NOW)["games"] == 0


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
    # preview reads the stored window — pin it to 180 (old game → 1 due)
    conn.execute("UPDATE app_config SET settings=json_set(settings,"
                 "'$.purge_older_than_days',180) WHERE id=1")
    conn.commit()
    conn.close()
    app = create_app(db, adapter_factory=StubAdapter, auto_coach=False)
    c = TestClient(app)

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
    # the sweep cleared notes only — game + engine data intact
    conn = open_db(db)
    assert _n(conn, "game") == 2 and _n(conn, "move") == 4
    assert _n(conn, "moment_coach") == 0
    conn.close()

    # a live sync job blocks the sweep (VACUUM would stall the writer)
    conn = open_db(db)
    conn.execute("INSERT INTO job(kind,status,created_utc) "
                 "VALUES ('fetch','running',?)", (NOW,))
    conn.commit()
    conn.close()
    assert c.post("/api/settings/purge/run").status_code == 409
