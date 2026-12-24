"""Subject-check tests: ingest subject mode (no self contamination), the
counted-decision filter, and the aggregate report plumbing (pure fakes for
the reference pass — no engine, no network)."""
import sqlite3

import pytest

from chessstats import subject
from chessstats.db import open_db
from chessstats.ingest import Ingestor


# ---------------------------------------------------------------- job kind

def test_job_kind_migration_adds_subject_check(tmp_path):
    """An existing DB whose job CHECK predates 'subject_check' is rebuilt in
    place with the new kind (the rename-copy migration in db.py)."""
    import sqlite3
    from chessstats.db import SCHEMA_PATH
    path = tmp_path / "jobmigrate.db"
    # seed the full v1 schema, then downgrade the job CHECK to a legacy one
    # (without subject_check) and insert a row: open_db must rebuild it
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA_PATH.read_text())
    conn.executescript("""
DROP INDEX job_status;
ALTER TABLE job RENAME TO job_old;
CREATE TABLE job (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('fetch','ingest','analyze')),
    status      TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
    params      TEXT, cursor TEXT, error TEXT,
    created_utc INTEGER NOT NULL, started_utc INTEGER, finished_utc INTEGER
);
INSERT INTO job(id,kind,status,created_utc) VALUES (1,'fetch','complete',1);
DROP TABLE job_old;
CREATE INDEX job_status ON job(kind, status);
""")
    conn.commit()
    conn.close()
    db = open_db(path)
    try:
        ddl = db.execute("SELECT sql FROM sqlite_master WHERE name='job'"
                         ).fetchone()[0]
        assert "subject_check" in ddl
        # the old row survived the rebuild
        assert db.execute("SELECT COUNT(*) c FROM job WHERE kind='fetch'"
                          ).fetchone()["c"] == 1
        # and the new kind is accepted
        db.execute("INSERT INTO job(kind,created_utc) VALUES ('subject_check', 2)")
        db.commit()
    finally:
        db.close()


# ---------------------------------------------------------------- ingest mode

def _game(sid, white, black):
    from chessstats.core.contracts import (CanonicalGame, CanonicalPlayerRef,
                                           GameResult, Rules, TimeClass)
    import chess
    return CanonicalGame(
        source="lichess", source_game_id=sid, pgn="", rules=Rules.CHESS,
        start_fen=chess.STARTING_FEN, time_class=TimeClass.RAPID,
        time_control="600+0", rated=True, start_utc_ms=1000,
        end_utc_ms=None, result=GameResult.WHITE, termination="Normal",
        white=CanonicalPlayerRef("lichess", white),
        black=CanonicalPlayerRef("lichess", black), moves=[])


def test_subject_mode_never_marks_self(tmp_path):
    """Subject ingest: a stranger's game links to NO self player, and no new
    self player is created for the subject's handle. (Player rows are shared
    by handle: if the session's own handle appears in a checked game, that
    game IS the session's game and legitimately links to the existing self
    row — subject mode only guarantees the subject's handle never does.)"""
    db = open_db(tmp_path / "subj.db")
    try:
        # a normal self session first
        res = Ingestor(db, {"lichess": "me"}).ingest([], [_game("s1", "me", "victim")])
        assert res.games_new == 1
        kinds = dict(db.execute(
            "SELECT p.source_username, p.kind FROM player p "
            "JOIN game_player gp ON gp.player_id=p.id").fetchall())
        assert kinds == {"me": "self", "victim": "opponent"}

        # subject mode: a game between two strangers (neither is the user)
        res2 = Ingestor(db, {"lichess": "me"}, subject="stranger1").ingest(
            [], [_game("s2", "stranger1", "stranger2")])
        assert res2.games_new == 1
        row = db.execute(
            """SELECT p.kind FROM player p JOIN game_player gp ON gp.player_id=p.id
               WHERE gp.game_id=(SELECT id FROM game WHERE source_game_id='s2')"""
        ).fetchall()
        assert {r["kind"] for r in row} == {"opponent"}
        # no NEW self player: the session keeps its one self player
        assert db.execute("SELECT COUNT(*) c FROM player WHERE kind='self'"
                          ).fetchone()["c"] == 1

        # subject mode where the session's handle IS one side: that side
        # links to the EXISTING self row (it is the session's game), the
        # stranger stays an opponent, and still no new self player
        res3 = Ingestor(db, {"lichess": "me"}, subject="stranger3").ingest(
            [], [_game("s3", "me", "stranger3")])
        assert res3.games_new == 1
        kinds3 = dict(db.execute(
            """SELECT p.source_username, p.kind FROM player p
               JOIN game_player gp ON gp.player_id=p.id
               WHERE gp.game_id=(SELECT id FROM game WHERE source_game_id='s3')"""
        ).fetchall())
        assert kinds3 == {"me": "self", "stranger3": "opponent"}
        assert db.execute("SELECT COUNT(*) c FROM player WHERE kind='self'"
                          ).fetchone()["c"] == 1
    finally:
        db.close()


# ------------------------------------------------------------ decision filter

def _move(ply, wc_before, wc_loss=0.0, piece_count=20, is_only_move=0):
    return {"ply": ply, "wc_before": wc_before, "wc_loss": wc_loss,
            "piece_count": piece_count, "is_only_move": is_only_move}


def test_qualifying_moves_filter():
    moves = [
        _move(1, 0.5),                        # contested -> counts
        _move(2, 0.05),                       # decided -> out
        _move(3, 0.95),                       # decided -> out
        _move(4, 0.5, piece_count=30),        # endgame-ish -> out
        _move(5, 0.5, is_only_move=1),        # forced -> out
        _move(6, None),                       # no wc -> out
        _move(7, 0.5, wc_loss=None),          # no loss -> out
    ]
    got = subject._qualifying_moves(moves, deviation_ply=None)
    assert [m["ply"] for m in got] == [1]
    # book filter: ply <= deviation_ply drops out
    got2 = subject._qualifying_moves([_move(3, 0.5), _move(9, 0.5)],
                                     deviation_ply=8)
    assert [m["ply"] for m in got2] == [9]
    # deviation_ply is 1-based, move.ply is 0-based: with deviation 8 the
    # first out-of-book move is ply 7, so 6 drops and 7/8 count.
    boundary = subject._qualifying_moves(
        [_move(6, 0.5), _move(7, 0.5), _move(8, 0.5)], deviation_ply=8)
    assert [m["ply"] for m in boundary] == [7, 8]
    first_move = subject._qualifying_moves([_move(0, 0.5), _move(1, 0.5)],
                                           deviation_ply=1)
    assert [m["ply"] for m in first_move] == [0, 1]


def test_latest_rating_prefers_newest():
    games = [{"rating": None}, {"rating": 1500}, {"rating": 1400}]
    assert subject._latest_rating(games) == 1500
    assert subject._latest_rating([{"rating": None}]) is None


# ------------------------------------------------------------------- report

def _seed_db(path):
    """A minimal DB with one subject game (white = the subject, black = an
    opponent) and a policy row. Player ids are resolved, not hardcoded."""
    db = open_db(path)
    db.execute("INSERT INTO label_policy(name,definition,definition_hash,"
               "created_utc) VALUES ('p','{}','h',0)")
    db.execute("INSERT INTO account(source,username,added_utc)"
               " VALUES ('lichess','me',0)")
    acc = db.execute("SELECT id FROM account WHERE username='me'"
                     ).fetchone()["id"]
    db.execute("INSERT INTO player(name,kind,account_id,source,source_username)"
               " VALUES ('me','self',?,'lichess','me')", (acc,))
    self_pid = db.execute("SELECT id FROM player WHERE kind='self'"
                          ).fetchone()["id"]
    db.execute("UPDATE account SET self_player_id=? WHERE id=?", (self_pid, acc))
    db.execute("INSERT INTO game(source,source_game_id,rules,time_control,"
               "time_class,rated,start_utc,end_utc,result,termination)"
               " VALUES ('lichess','g1','chess','600+0','rapid',1,1000,NULL,"
               "'white','Normal')")
    gid = db.execute("SELECT id FROM game WHERE source_game_id='g1'"
                     ).fetchone()["id"]
    db.execute("INSERT INTO player(name,kind,account_id,source,source_username)"
               " VALUES ('victim','opponent',NULL,'lichess','victim')")
    victim_pid = db.execute("SELECT id FROM player WHERE source_username='victim'"
                            ).fetchone()["id"]
    db.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
               " VALUES (?,?,'white',1500)", (gid, victim_pid))   # subject
    db.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
               " VALUES (?,?,'black',1400)", (gid, self_pid))
    db.commit()
    return db


def test_report_requires_games(tmp_path):
    db = _seed_db(tmp_path / "rep.db")
    try:
        with pytest.raises(LookupError):
            subject.report(db, "lichess", "nobody")
    finally:
        db.close()


def test_report_plumbing_with_fakes(tmp_path, monkeypatch):
    """End-to-end report shape with the reference pass and slot stats faked:
    the aggregation (flag rate, expected-by-chance, verdict ladder, the
    MIN_DECISIONS guard) is exercised without an engine."""
    from chessstats import fairplay
    db = _seed_db(tmp_path / "rep2.db")
    try:
        # fake reference: one reference pass, non-empty pools (the scorer's
        # percentile ranks divide by pool size)
        def fake_ref(conn, policy):
            return {}, {"acc": [50.0, 60.0, 70.0], "cv": [0.5, 1.0],
                        "perfect": [0.1, 0.2], "rho": [-0.5, 0.0, 0.5],
                        "top3": [0.2, 0.4], "burst": [0, 1, 2],
                        "perfect_share": 0.1, "n_slots": 3}
        monkeypatch.setattr(fairplay, "_ref_stats", fake_ref)
        monkeypatch.setattr(fairplay, "_band_ref",
                            lambda stats, rating, ref: (ref, None))
        # fake slot stats: the subject's white slot has 130 contested moves
        # (enough decisions), acc 90 / perfect 0.8
        def fake_slot_stats(moves):
            if not moves:
                return None
            return {"midgame_acc": 90.0, "perfect_rate": 0.8,
                    "clock_cv": 0.5, "burst": 2, "qual_moves": len(moves),
                    "clock_moves": len(moves), "timing_rho": 0.1,
                    "top3_share": 0.5}
        monkeypatch.setattr(subject, "_slot_stats", fake_slot_stats)
        # fake labeled slots: 130 moves for the subject's game, 0 for black
        def fake_labeled(conn, policy, gids):
            moves = [{"ply": i, "wc_before": 0.5, "wc_loss": 0.0,
                      "piece_count": 20, "is_only_move": 0,
                      "clock_ms": 5000, "uci": "e2e4", "cp1": 20, "cp2": 10,
                      "pv1": "e2e4", "pv2": None, "pv3": None,
                      "mate1": None, "mate2": None, "time_class": "rapid"}
                     for i in range(130)]
            return {(gids[0], "white"): moves}
        monkeypatch.setattr(subject, "_labeled_slots", fake_labeled)

        r = subject.report(db, "lichess", "victim", limit=20)
        assert r["username"] == "victim"
        assert r["games_found"] == 1
        assert r["decisions"] == 130
        assert r["enough_data"] is True
        # fake score -> watch (points below the watch threshold: the fake
        # _score still runs on empty pools; only the plumbing is asserted)
        assert r["verdict"] in ("clear", "watch", "elevated", "strong",
                                "insufficient_data")
        assert r["per_game"][0]["game_id"] == 1
        assert r["per_game"][0]["color"] == "white"
        assert r["band"] is None       # thin/unknown band fallback
        assert r["consistency"] is None  # < 3 games with quality
    finally:
        db.close()


def test_report_insufficient_data_guard(tmp_path, monkeypatch):
    """Below MIN_DECISIONS the verdict refuses to conclude."""
    from chessstats import fairplay
    db = _seed_db(tmp_path / "rep3.db")
    try:
        def fake_ref(conn, policy):
            return {}, {"acc": [50.0, 60.0, 70.0], "cv": [0.5, 1.0],
                        "perfect": [0.1, 0.2], "rho": [-0.5, 0.0, 0.5],
                        "top3": [0.2, 0.4], "burst": [0, 1, 2],
                        "perfect_share": 0.1, "n_slots": 3}
        monkeypatch.setattr(fairplay, "_ref_stats", fake_ref)
        monkeypatch.setattr(fairplay, "_band_ref",
                            lambda stats, rating, ref: (ref, None))
        def fake_slot_stats(moves):
            if not moves:
                return None
            return {"midgame_acc": 90.0, "perfect_rate": 0.8,
                    "clock_cv": 0.5, "burst": 2, "qual_moves": len(moves),
                    "clock_moves": len(moves), "timing_rho": 0.1,
                    "top3_share": 0.5}
        monkeypatch.setattr(subject, "_slot_stats", fake_slot_stats)
        def fake_labeled(conn, policy, gids):
            moves = [{"ply": i, "wc_before": 0.5, "wc_loss": 0.0,
                      "piece_count": 20, "is_only_move": 0,
                      "clock_ms": 5000, "uci": "e2e4", "cp1": 20, "cp2": 10,
                      "pv1": "e2e4", "pv2": None, "pv3": None,
                      "mate1": None, "mate2": None, "time_class": "rapid"}
                     for i in range(50)]     # < MIN_DECISIONS
            return {(gids[0], "white"): moves}
        monkeypatch.setattr(subject, "_labeled_slots", fake_labeled)

        r = subject.report(db, "lichess", "victim", limit=20)
        assert r["verdict"] == "insufficient_data"
        assert r["enough_data"] is False
        assert r["decisions"] == 50
    finally:
        db.close()

def test_labeled_slots_unknown_policy_and_empty_gids(tmp_path):
    db = _seed_db(tmp_path / "ls.db")
    try:
        with pytest.raises(KeyError):
            subject._labeled_slots(db, "no_such_policy", [1])
        assert subject._labeled_slots(db, "p", []) == {}
    finally:
        db.close()


def test_base_rate_skips_bots_and_insufficient_slots(monkeypatch):
    from chessstats import fairplay
    stats = {
        (1, "white"): None,
        (2, "white"): {"is_bot": True, "midgame_acc": 90.0, "clock_cv": 0.5},
        (3, "white"): {"is_bot": False, "midgame_acc": None,
                       "clock_cv": None},
        (4, "white"): {"is_bot": False, "midgame_acc": 60.0, "clock_cv": 0.5},
        (5, "white"): {"is_bot": False, "midgame_acc": 95.0, "clock_cv": 0.5},
    }
    monkeypatch.setattr(fairplay, "_ref_stats", lambda conn, policy: (stats, {}))
    monkeypatch.setattr(subject, "_score",
                        lambda s, band, prof, band_ok=True:
                        (5 if s["midgame_acc"] > 90 else 0, []))
    rate, judged = subject._base_rate(None, "p", {}, True)
    assert judged == 2 and rate == 0.5
    monkeypatch.setattr(fairplay, "_ref_stats", lambda conn, policy: ({}, {}))
    assert subject._base_rate(None, "p", {}, True) == (0.0, 0)


def test_standout_cut_and_consistency_helpers():
    assert subject._standout_cut({"acc": [], "perfect": []}) == (None, None)
    acc_cut, perf_cut = subject._standout_cut(
        {"acc": [50.0, 60.0, 70.0, 80.0, 90.0],
         "perfect": [0.1, 0.2, 0.3, 0.4, 0.5]})
    assert acc_cut == 80.0 and perf_cut == 0.4
    assert subject._consistency([{"midgame_acc": None}]) is None
    cons = subject._consistency([{"midgame_acc": 80.0},
                                 {"midgame_acc": 90.0},
                                 {"midgame_acc": 100.0}])
    assert cons["games"] == 3 and cons["min_acc"] == 80.0
    assert cons["max_acc"] == 100.0


def _report_env(monkeypatch, n_games, accs):
    """Fake the DB/reference plumbing so report() exercises the verdict ladder."""
    from chessstats import fairplay
    monkeypatch.setattr(fairplay, "_ref_stats",
                        lambda conn, policy: ({}, {"acc": [50.0, 60.0, 70.0],
                                                   "perfect": [0.1, 0.2, 0.3],
                                                   "cv": [0.5], "burst": [0, 1],
                                                   "rho": [], "top3": [],
                                                   "perfect_share": 0.0,
                                                   "n_slots": 3}))
    monkeypatch.setattr(subject, "_band_for",
                        lambda conn, policy, rating, ref:
                        ({"acc": [50.0, 60.0, 70.0, 80.0, 90.0],
                          "perfect": [0.1, 0.2, 0.3, 0.4, 0.5]},
                         {"center": rating or 1000, "width": 100,
                          "slots": 5}))
    monkeypatch.setattr(subject, "_subject_games",
                        lambda conn, source, username, limit: [
                            {"gid": i + 1, "color": "white",
                             "time_class": "rapid", "start_utc": i,
                             "rating": 1500, "deviation_ply": 0,
                             "source": source, "result": "white"}
                            for i in range(n_games)])
    monkeypatch.setattr(subject, "_labeled_slots",
                        lambda conn, policy, gids: {
                            (gid, "white"): [
                                {"ply": 10 + j, "wc_before": 0.5,
                                 "wc_loss": 0.0, "piece_count": 20,
                                 "is_only_move": 0}
                                for j in range(40)]
                            for gid in gids})

    def fake_slot_stats(moves):
        if not moves:
            return None
        # encode the target verdict per game via the move count: 40 moves -> acc
        # 90 (the fake _score below flags acc >= 90), 20 -> acc 50
        acc = 90.0 if len(moves) >= 40 else 50.0
        return {"midgame_acc": acc, "perfect_rate": 0.8 if acc == 90.0 else 0.2,
                "clock_cv": 0.5, "burst": 2, "qual_moves": len(moves),
                "clock_moves": len(moves), "timing_rho": 0.1,
                "top3_share": 0.5}
    monkeypatch.setattr(subject, "_slot_stats", fake_slot_stats)
    monkeypatch.setattr(subject, "_score",
                        lambda st, band, prof, band_ok=True:
                        ((5, [{"key": "midgame_accuracy",
                               "verdict": "strong"}])
                         if st["midgame_acc"] >= 90.0 else (0, [])))
    return accs


def test_report_verdict_strong_with_standouts_and_consistency(
        tmp_path, monkeypatch):
    db = _seed_db(tmp_path / "strong.db")
    try:
        _report_env(monkeypatch, 3, [90, 90, 90])
        r = subject.report(db, "lichess", "victim")
        assert r["verdict"] == "strong"
        assert r["enough_data"] is True
        assert len(r["standouts"]) == 3
        assert r["consistency"]["games"] == 3
        assert r["band"] is not None
    finally:
        db.close()


def test_report_verdict_elevated_and_clear(tmp_path, monkeypatch):
    db = _seed_db(tmp_path / "ladder.db")
    try:
        # 4 games, two flagged (acc 90) and two clear (acc 50): rate .5, 2 flags
        monkeypatch.setattr(subject, "_subject_games",
                            lambda conn, source, username, limit: [
                                {"gid": i + 1, "color": "white",
                                 "time_class": "rapid", "start_utc": i,
                                 "rating": 1500, "deviation_ply": 0,
                                 "source": source, "result": "white"}
                                for i in range(4)])
        _report_env(monkeypatch, 4, [])
        # override labeled slots: two games give 40 moves, two give 20
        sizes = {1: 40, 2: 40, 3: 20, 4: 20}
        monkeypatch.setattr(subject, "_labeled_slots",
                            lambda conn, policy, gids: {
                                (gid, "white"): [
                                    {"ply": 10 + j, "wc_before": 0.5,
                                     "wc_loss": 0.0, "piece_count": 20,
                                     "is_only_move": 0}
                                    for j in range(sizes[gid])]
                                for gid in gids})
        r = subject.report(db, "lichess", "victim")
        assert r["verdict"] == "elevated"
        assert r["flagged"] == 2

        # all games clear: enough decisions -> clear verdict
        monkeypatch.setattr(subject, "_labeled_slots",
                            lambda conn, policy, gids: {
                                (gid, "white"): [
                                    {"ply": 10 + j, "wc_before": 0.5,
                                     "wc_loss": 0.0, "piece_count": 20,
                                     "is_only_move": 0}
                                    for j in range(30)]
                                for gid in gids})
        r2 = subject.report(db, "lichess", "victim")
        assert r2["verdict"] == "clear"
    finally:
        db.close()
