"""Coach-note + embedding retention tests: a hand-built mini DB (no
engine, no network) — an old game carrying every generated-text table
(moment explanations, debrief, coach_request, chat thread) plus an
embedding ONLY it played, and a young game sharing the other positions;
the sweep may only shed the regeneratable halves. Plus the Settings
endpoints via a TestClient over a seeded DB."""
import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

from chessstats import llm_config, purge
from chessstats.api import create_app
from chessstats.db import open_db

from tests.test_api import StubAdapter

NOW = int(time.time() * 1000)   # endpoints use the real clock; keep parity
DAY = 86_400_000
OLD = NOW - 400 * DAY            # older than every offered window
YOUNG = NOW - 10 * DAY


def _seed(conn):
    """game 1 = old (coach text + a solo position to drop), game 2 = young.
    position 3 is PLAYED only in game 1; positions 1/2 in both games."""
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
    for pid, fen in ((1, "pos1"), (2, "pos2"), (3, "pos3")):
        ex("INSERT INTO position(id,fen,hash64,piece_count) VALUES (?,?,?,32)",
           (pid, fen, pid))
    for mid, gid, ply, pp, np_ in ((1, 1, 0, 1, 2), (2, 1, 1, 3, 2),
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
    for pid in (1, 2, 3):
        ex("INSERT INTO position_embedding(position_id,model,vector,dim)"
           " VALUES (?,'m',x'00000000',1)", (pid,))
    ex("INSERT INTO drill_state(move_id,due_utc,last_utc,last_result)"
       " VALUES (1,?,?,'miss')", (OLD, OLD))
    # vectors: current model 'm' on all 3 positions + a superseded model
    # ('gone') on positions 1 and 3 — only 'm' is ever read by the app
    llm_config.save_settings(conn, {"embed_model": "m"})
    for pid in (1, 3):
        ex("INSERT INTO position_embedding(position_id,model,vector,dim)"
           " VALUES (?, 'gone', x'00000000', 1)", (pid,))
    # the generated text (regeneratable):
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


def _has_emb(conn, pid):
    return conn.execute("SELECT 1 FROM position_embedding WHERE position_id=?",
                        (pid,)).fetchone() is not None


def test_text_sweep_keeps_everything_else(tmp_path):
    conn = _db(tmp_path)
    res = purge.purge(conn, 180, now_ms=NOW)          # notes only (default)
    assert res["games"] == 1                          # old game's NOTES purged
    assert res["positions"] == 0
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
    # the library itself is intact — including every embedding (stale
    # model rows too: with embeddings off they wait for that half)
    assert _n(conn, "game") == 2
    assert _n(conn, "move") == 4
    assert _n(conn, "move_label") == 4
    assert _n(conn, "position") == 3
    assert _n(conn, "position_embedding") == 5
    assert _n(conn, "analysis_state") == 1
    assert _n(conn, "drill_state") == 1
    # ledger row records the sweep
    run = conn.execute("SELECT days, games_purged, embed_positions_purged,"
                       " stale_vectors_purged FROM purge_run").fetchone()
    assert (run["days"], run["games_purged"], run["embed_positions_purged"],
            run["stale_vectors_purged"]) == (180, 1, 0, 0)


def test_embedding_sweep_drops_only_past_window_positions(tmp_path):
    conn = _db(tmp_path)
    # position 3 belongs only to the old game → due; 1/2 are shared with
    # the young game → must keep their vectors
    assert purge.count_embeddings_due(conn, 180, now_ms=NOW) == 1
    assert purge.count_stale_vectors(conn) == 2      # 'gone' model rows 1,3
    res = purge.purge(conn, 180, notes=False, embeddings=True, now_ms=NOW)
    assert res["games"] == 0 and res["positions"] == 1
    assert res["stale_vectors"] == 1                 # pid 3's rows went with
    assert not _has_emb(conn, 3)                     # the position itself
    assert _has_emb(conn, 1) and _has_emb(conn, 2)   # shared: kept
    # the superseded model's leftovers go too, window independent
    assert conn.execute("SELECT COUNT(*) FROM position_embedding"
                        " WHERE model='gone'").fetchone()[0] == 0
    # notes=False must NOT touch the text (it stays until its toggle runs)
    assert _n(conn, "moment_coach") == 2
    assert _n(conn, "game_coach") == 1
    assert conn.execute("SELECT COUNT(*) FROM game_chat WHERE game_id=1"
                        ).fetchone()[0] == 1
    # positions, moves, evals all stay
    assert _n(conn, "position") == 3
    assert _n(conn, "move_label") == 4
    run = conn.execute("SELECT games_purged, embed_positions_purged,"
                       " stale_vectors_purged FROM purge_run").fetchone()
    assert (run["games_purged"], run["embed_positions_purged"],
            run["stale_vectors_purged"]) == (0, 1, 1)


def test_noop_when_nothing_due(tmp_path):
    conn = _db(tmp_path)
    assert purge.count_with_notes(conn, 3650, now_ms=NOW) == 0
    assert purge.count_embeddings_due(conn, 3650, now_ms=NOW) == 0
    r = purge.purge(conn, 3650, embeddings=True, now_ms=NOW)
    assert r["games"] == 0 and r["positions"] == 0
    assert r["stale_vectors"] == 2     # the only thing due: 'gone' rows
    assert _n(conn, "game_chat") == 2
    assert _n(conn, "moment_coach") == 2
    assert _n(conn, "position_embedding") == 3   # current model kept
    assert purge.last_purge_utc(conn) == NOW       # no-op is still logged
    assert purge.purge(conn, 0, now_ms=NOW) == {"games": 0, "positions": 0,
                                                "stale_vectors": 0}
    assert _n(conn, "purge_run") == 1


def test_game_without_notes_is_not_due(tmp_path):
    """A game with no coach text at all never counts as due (its text
    sweep would be a no-op) — count and sweep agree. Its embeddings are
    still due when they are old-only, independently."""
    conn = _db(tmp_path)
    conn.execute("DELETE FROM game_chat WHERE game_id=1")
    conn.execute("DELETE FROM game_coach WHERE game_id=1")
    conn.execute("DELETE FROM moment_coach WHERE game_id=1")
    conn.execute("DELETE FROM coach_request WHERE game_id=1")
    conn.commit()
    assert purge.count_with_notes(conn, 180, now_ms=NOW) == 0
    r = purge.purge(conn, 180, embeddings=True, now_ms=NOW)
    assert r["games"] == 0 and r["positions"] == 1


def test_last_purge_utc_empty_db(tmp_path):
    conn = open_db(tmp_path / "empty.db")
    assert purge.last_purge_utc(conn) is None


def test_retention_cut_tracks_the_toggle(tmp_path):
    """fit_account (habit.py) skips past-window positions using exactly
    this cutoff — None (embed everything) unless the toggle is on."""
    conn = _db(tmp_path)
    assert purge.retention_cut(conn) is None           # default off
    llm_config.save_settings(conn, {"purge_embeddings_enabled": True,
                                    "purge_older_than_days": 180})
    cut = purge.retention_cut(conn)
    assert cut is not None
    assert abs(cut - (int(time.time() * 1000) - 180 * DAY)) < 60_000
    past = purge.positions_past_window(conn, cut, embedded_only=False)
    assert set(past) == {3}


def test_settings_persist_purge_keys(tmp_path):
    """The Settings keys ride the app_config row; the API round-trips
    them and the window validates 30..3650."""
    app = create_app(tmp_path / "s.db", adapter_factory=StubAdapter,
                     auto_coach=False)
    c = TestClient(app)
    st = c.get("/api/settings").json()["settings"]
    assert st["purge_enabled"] is False and st["purge_older_than_days"] == 180
    assert st["purge_embeddings_enabled"] is False
    r = c.post("/api/settings", json={"settings": {
        "purge_enabled": True, "purge_older_than_days": 90,
        "purge_embeddings_enabled": True}})
    assert r.status_code == 200
    got = r.json()["settings"]
    assert got["purge_older_than_days"] == 90
    assert got["purge_embeddings_enabled"] is True
    assert c.post("/api/settings", json={"settings": {
        "purge_older_than_days": 7}}).status_code == 422


def test_purge_endpoints(tmp_path):
    db = tmp_path / "e.db"
    conn = open_db(db)
    _seed(conn)
    # preview reads the stored window — pin it to 180 and ENABLE both halves
    llm_config.save_settings(conn, {"purge_older_than_days": 180,
                                    "purge_enabled": True,
                                    "purge_embeddings_enabled": True})
    conn.close()
    app = create_app(db, adapter_factory=StubAdapter, auto_coach=False)
    c = TestClient(app)

    st = c.get("/api/settings/purge").json()
    assert st["days"] == 180 and st["enabled"] is True
    assert st["embeddings_enabled"] is True
    assert st["last_run_utc"] is None
    assert st["games_due"] == 1 and st["embed_positions_due"] == 1
    assert st["stale_vectors_due"] == 2

    r = c.post("/api/settings/purge/run")
    assert r.status_code == 200
    body = r.json()
    assert body["games"] == 1 and body["positions"] == 1
    assert body["stale_vectors"] == 1              # pid 1's 'gone' row (pid
    assert "freed_bytes" in body                   # 3's went with its pid)
    assert c.get("/api/settings/purge").json()["last_run_utc"] is not None
    assert c.get("/api/settings/purge").json()["games_due"] == 0
    # the sweep cleared only regeneratable halves
    conn = open_db(db)
    assert _n(conn, "game") == 2 and _n(conn, "move") == 4
    assert _n(conn, "moment_coach") == 0
    assert not _has_emb(conn, 3) and _has_emb(conn, 1) and _has_emb(conn, 2)
    conn.close()

    # a live sync job blocks the sweep (VACUUM would stall the writer)
    conn = open_db(db)
    conn.execute("INSERT INTO job(kind,status,created_utc) "
                 "VALUES ('fetch','running',?)", (NOW,))
    conn.commit()
    conn.close()
    assert c.post("/api/settings/purge/run").status_code == 409


def test_manual_run_respects_the_toggles(tmp_path):
    """Run-now does exactly the enabled halves: with both off it changes
    nothing (the daily loop is gated the same way — one rule)."""
    db = tmp_path / "o.db"
    conn = open_db(db)
    _seed(conn)
    llm_config.save_settings(conn, {"purge_older_than_days": 180})  # both off
    conn.close()
    app = create_app(db, adapter_factory=StubAdapter, auto_coach=False)
    c = TestClient(app)
    body = c.post("/api/settings/purge/run").json()
    assert body["games"] == 0 and body["positions"] == 0
    conn = open_db(db)
    assert _n(conn, "moment_coach") == 2
    assert _n(conn, "position_embedding") == 5     # even stale rows kept:
    conn.close()                                   # embeddings half is off


def test_count_stale_vectors_without_current_model(tmp_path):
    conn = open_db(tmp_path / "nomodel.db")
    assert purge.count_stale_vectors(conn) == 0
    llm_config.save_settings(conn, {"embed_model": ""})
    assert purge.count_stale_vectors(conn) == 0
