"""Account wipe: scoped deletion, drill-day cleanup, settings reset, cache
invalidation and rollback. Hand-built DB via open_db (tmp_path only)."""
import time

import pytest

from chessstats import deep_analysis, fairplay, stats, wipe
from chessstats.db import open_db

HAN = "me"
LINKED = "me-lichess"


def _seed(path, *, with_games=True):
    conn = open_db(path)
    ex = conn.execute
    # the session: one self player, two linked handles
    ex("INSERT INTO player(id,name,kind,source,source_username)"
       " VALUES (1,'me','self','chesscom',?)", (HAN,))
    ex("INSERT INTO account(id,source,username,added_utc,self_player_id)"
       " VALUES (1,'chesscom',?,0,1)", (HAN,))
    ex("INSERT INTO account(id,source,username,added_utc,self_player_id)"
       " VALUES (2,'lichess',?,0,1)", (LINKED,))
    # another account that must survive untouched
    ex("INSERT INTO player(id,name,kind,source,source_username)"
       " VALUES (10,'other','self','chesscom','other')")
    ex("INSERT INTO account(id,source,username,added_utc,self_player_id)"
       " VALUES (10,'chesscom','other',0,10)")
    ex("INSERT INTO player(id,name,kind)"
       " VALUES (2,'opp','opponent')")
    ex("INSERT INTO label_policy(id,name,definition,definition_hash,"
       "created_utc) VALUES (1,'chesscom_like_v2','{}','h',0)")
    ex("INSERT INTO eval_run(id,provider,params,params_hash,started_utc,"
       "status) VALUES (1,'stockfish','{}','h',0,'complete')")
    for pid in (1, 2):
        ex("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
           " VALUES (?,?,?,0,32)", (pid, f"fen{pid}", pid))
    # raw payloads: 1 only game 1 uses, 2 only game 2 uses
    for pid in (1, 2):
        ex("INSERT INTO raw_payload(id,source,fetched_utc,url,kind,"
           "content_sha,content) VALUES (?,'chesscom',0,?,'archive',?,?)",
           (pid, f"u{pid}", f"sha{pid}", b"x"))
    if with_games:
        now = int(time.time() * 1000)
        day_sole = time.strftime("%Y-%m-%d",
                                 time.localtime((now - 2 * 86400000) / 1000))
        day_shared = time.strftime("%Y-%m-%d",
                                   time.localtime((now - 86400000) / 1000))
        # game 1 = the wiped account; game 2 = the other account
        for gid, sid, player, color in ((1, "g1", 1, "white"),
                                        (2, "g2", 10, "white")):
            ex("INSERT INTO game(id,source,source_game_id,time_class,"
               "start_utc,result) VALUES (?,'chesscom',?,'rapid',?, 'white')",
               (gid, sid, now))
            ex("INSERT INTO game_player(game_id,player_id,color)"
               " VALUES (?,?,?)", (gid, player, color))
            ex("INSERT INTO game_player(game_id,player_id,color)"
               " VALUES (?,2,'black')", (gid,))
            ex("INSERT INTO game_payload(game_id,payload_id) VALUES (?,?)",
               (gid, gid))
            ex("INSERT INTO opening(game_id,eco,name) VALUES (?,'C20','KP')",
               (gid,))
            ex("INSERT INTO analysis_state(game_id,eval_run_id,status,"
               "plies_done,updated_utc) VALUES (?,1,'complete',1,?)",
               (gid, now))
            ex("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,to_sq,"
               "played_position_id,next_position_id) VALUES (?,?,0,'e4',"
               "'e2e4','p','e2','e4',1,2)", (gid, gid))
            ex("INSERT INTO move_label(move_id,eval_run_id,policy_id,label,"
               "cp_loss,wc_before,wc_after,wc_loss) VALUES (?,1,1,'blunder',"
               "0,0.5,0.2,0.3)", (gid,))
            ex("INSERT INTO drill_state(move_id,due_utc,last_utc,last_result)"
               " VALUES (?,0,?, 'miss')", (gid, now - 86400000))
            ex("INSERT INTO game_coach(game_id,model,body_md,stats_payload,"
               "updated_utc) VALUES (?,'m','b','{}',?)", (gid, now))
        ex("INSERT INTO moment_coach(game_id,ply,model,body_md,stats_payload,"
           "updated_utc) VALUES (1,0,'m','b','{}',?)", (now,))
        ex("INSERT INTO coach_request(game_id,status,requested_utc,"
           "updated_utc) VALUES (1,'done',?,?)", (now, now))
        ex("INSERT INTO game_chat(game_id,role,content,created_utc)"
           " VALUES (1,'user','hi',?)", (now,))
        ex("INSERT INTO game_visit(game_id,player_id,opened_utc)"
           " VALUES (1,1,?)", (now,))
        ex("INSERT INTO game_favorite(game_id,player_id,favorited_utc)"
           " VALUES (1,1,?)", (now,))
        ex("INSERT INTO game_lichess_accuracy(game_id,eval_run_id,white,"
           "black,computed_utc) VALUES (1,1,80.0,70.0,?)", (now,))
        # the wiped account practiced day_sole only; the other account
        # practiced day_shared (so that row must survive)
        ex("INSERT INTO drill_day(day,drills,hits) VALUES (?,1,0)",
           (day_sole,))
        ex("INSERT INTO drill_day(day,drills,hits) VALUES (?,1,0)",
           (day_shared,))
        ex("UPDATE drill_state SET last_utc=? WHERE move_id=1",
           (now - 2 * 86400000,))
        ex("UPDATE drill_state SET last_utc=? WHERE move_id=2",
           (now - 86400000,))
    # per-player rows for both sessions
    for pid in (1, 10):
        ex("INSERT INTO habit_coach(player_id,model,body_md,stats_payload,"
           "fit_utc,updated_utc) VALUES (?,'m','b','{}',0,0)", (pid,))
        ex("INSERT INTO coach_report(id,period_start_utc,period_end_utc,"
           "model,stats_payload,report_md,created_utc,player_id)"
           " VALUES (?,'0','0','m','{}','r',0,?)", (pid, pid))
        ex("INSERT INTO account_config(self_player_id,settings)"
           " VALUES (?,'{\"x\": 1}')", (pid,))
    for src, user in (("chesscom", HAN), ("lichess", LINKED),
                      ("chesscom", "other")):
        ex("INSERT INTO platform_rating(source,username,payload,"
           "fetched_utc) VALUES (?,?,'{}',0)", (src, user))
    conn.commit()
    return conn


def _n(conn, sql, *args):
    return conn.execute(sql, args).fetchone()[0]


def test_wipe_unknown_account_raises(tmp_path):
    conn = open_db(tmp_path / "w.db")
    try:
        with pytest.raises(LookupError):
            wipe.wipe_account(conn, "nobody")
    finally:
        conn.close()


def test_wipe_full_scope_drill_days_and_settings(tmp_path, monkeypatch):
    conn = _seed(tmp_path / "full.db")
    calls = {"level": 0, "trend": 0, "deep": 0}
    monkeypatch.setattr(fairplay, "invalidate_level_cache",
                        lambda: calls.__setitem__("level", calls["level"] + 1))
    monkeypatch.setattr(stats, "invalidate_trend_cache",
                        lambda: calls.__setitem__("trend", calls["trend"] + 1))
    monkeypatch.setattr(deep_analysis, "invalidate_deep_cache",
                        lambda: calls.__setitem__("deep", calls["deep"] + 1))
    try:
        res = wipe.wipe_account(conn, HAN, also_settings=True)
        assert res["games"] == 1
        assert set(res["handles"]) == {HAN, LINKED}
        assert res["settings_reset"] is True
        assert calls == {"level": 1, "trend": 1, "deep": 1}

        # game 1 and everything hanging off it is gone
        for table, key, gid in (
                ("game_player", "game_id", 1), ("move", "game_id", 1),
                ("move_label", "move_id", 1), ("opening", "game_id", 1),
                ("analysis_state", "game_id", 1), ("game_payload", "game_id", 1),
                ("game_coach", "game_id", 1), ("moment_coach", "game_id", 1),
                ("coach_request", "game_id", 1), ("game_chat", "game_id", 1),
                ("game_visit", "game_id", 1), ("game_favorite", "game_id", 1),
                ("game_lichess_accuracy", "game_id", 1),
                ("drill_state", "move_id", 1)):
            assert _n(conn, f"SELECT COUNT(*) FROM {table} WHERE {key}=?",
                      gid) == 0, table
        assert _n(conn, "SELECT COUNT(*) FROM game WHERE id=1") == 0
        # other account's game + payload survive
        assert _n(conn, "SELECT COUNT(*) FROM game WHERE id=2") == 1
        assert _n(conn, "SELECT COUNT(*) FROM move WHERE game_id=2") == 1
        assert _n(conn, "SELECT COUNT(*) FROM raw_payload WHERE id=2") == 1
        assert _n(conn, "SELECT COUNT(*) FROM raw_payload WHERE id=1") == 0
        # sole-practitioner drill day dropped; shared day kept
        days = {r[0] for r in conn.execute("SELECT day FROM drill_day")}
        assert len(days) == 1
        assert _n(conn, "SELECT COUNT(*) FROM drill_day") == 1
        # per-player rows for the wiped session gone; other account intact
        assert _n(conn, "SELECT COUNT(*) FROM habit_coach WHERE player_id=1"
                  ) == 0
        assert _n(conn, "SELECT COUNT(*) FROM coach_report WHERE player_id=1"
                  ) == 0
        assert _n(conn, "SELECT COUNT(*) FROM account_config"
                  " WHERE self_player_id=1") == 0
        assert _n(conn, "SELECT COUNT(*) FROM account_config"
                  " WHERE self_player_id=10") == 1
        assert _n(conn, "SELECT COUNT(*) FROM habit_coach WHERE player_id=10"
                  ) == 1
        # ratings for both linked handles gone, other survives
        assert _n(conn, "SELECT COUNT(*) FROM platform_rating"
                  " WHERE source='chesscom' AND username=?", HAN) == 0
        assert _n(conn, "SELECT COUNT(*) FROM platform_rating"
                  " WHERE source='lichess' AND username=?", LINKED) == 0
        assert _n(conn, "SELECT COUNT(*) FROM platform_rating"
                  " WHERE username='other'") == 1
        # identity stays; foreign_keys restored
        assert _n(conn, "SELECT COUNT(*) FROM account WHERE username=?", HAN
                  ) == 1
        assert _n(conn, "SELECT COUNT(*) FROM player WHERE id=1") == 1
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        # account_config survives without also_settings
        conn2 = _seed(tmp_path / "no_settings.db")
        try:
            res2 = wipe.wipe_account(conn2, HAN)
            assert res2["settings_reset"] is False
            assert _n(conn2, "SELECT COUNT(*) FROM account_config"
                      " WHERE self_player_id=1") == 1
        finally:
            conn2.close()
    finally:
        conn.close()


def test_wipe_account_without_games_or_handles(tmp_path):
    # account with no games still clears its per-player rows
    conn = open_db(tmp_path / "empty.db")
    try:
        conn.execute("INSERT INTO player(id,name,kind,source,source_username)"
                     " VALUES (1,'me','self','chesscom','me')")
        conn.execute("INSERT INTO account(id,source,username,added_utc,"
                     "self_player_id) VALUES (1,'chesscom','me',0,1)")
        conn.execute("INSERT INTO platform_rating(source,username,payload,"
                     "fetched_utc) VALUES ('chesscom','me','{}',0)")
        conn.commit()
        res = wipe.wipe_account(conn, "me")
        assert res == {"games": 0, "handles": ["me"], "settings_reset": False}
        assert _n(conn, "SELECT COUNT(*) FROM platform_rating") == 0

        # profile whose account row carries an empty handle -> no handles
        conn.execute("INSERT INTO player(id,name,kind,source,source_username)"
                     " VALUES (2,'profile','self',NULL,NULL)")
        conn.execute("INSERT INTO account(id,source,username,added_utc,"
                     "self_player_id) VALUES (2,'chesscom','',0,2)")
        conn.commit()
        res2 = wipe.wipe_account(conn, "profile")
        assert res2["handles"] == []
    finally:
        conn.close()


def test_wipe_rolls_back_on_mid_transaction_error(tmp_path):
    conn = _seed(tmp_path / "rb.db")

    class FailingConn:
        def __init__(self, real):
            self._real = real

        def execute(self, sql, *args):
            if "DELETE FROM habit_coach" in sql:
                raise RuntimeError("boom")
            return self._real.execute(sql, *args)

        def __getattr__(self, name):
            return getattr(self._real, name)

    try:
        with pytest.raises(RuntimeError, match="boom"):
            wipe.wipe_account(FailingConn(conn), HAN)
        assert _n(conn, "SELECT COUNT(*) FROM game WHERE id=1") == 1
        assert _n(conn, "SELECT COUNT(*) FROM move WHERE game_id=1") == 1
        assert _n(conn, "SELECT COUNT(*) FROM game_coach WHERE game_id=1") == 1
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    finally:
        conn.close()
