"""End-to-end: fixtures -> ingest -> Stockfish runs -> labels (small depths).

Uses depth 10/12 + 8 positions to keep CI fast; the depth-16/22 budget is a
production config (D-11), the pipeline shape is identical.
"""
import json
import pathlib
import sqlite3

import pytest

from chessstats.analysis import Analyzer, ensure_run, is_sacrifice
from chessstats.db import open_db
from chessstats.engine.stockfish import StockfishPool
from chessstats.ingest import Ingestor
from chessstats.labeling import ChessComLikeV1
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.core.contracts import RawPayload

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
USERNAME = "remylavergne"

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


@pytest.fixture(scope="module")
def analyzed(tmp_path_factory):
    conn = open_db(tmp_path_factory.mktemp("analysis") / "a.db")
    adapter = ChessComAdapter()
    # one small-ish archive, first 6 games -> real moves, bounded runtime
    pgn_games, payloads = [], []
    for f in sorted(FIX.glob("archive_*.json")):
        games = adapter.parse_archive(f.read_bytes())
        if not games:
            continue
        take = games[:6]
        payloads.append(RawPayload(
            kind="archive", url=str(f), content=f.read_bytes(), source="chesscom",
            fetched_utc_ms=0, source_game_ids=[g.source_game_id for g in take]))
        pgn_games.extend(take)
        break
    res = Ingestor(conn, USERNAME).ingest(payloads, pgn_games)
    assert res.games_new + res.games_invalid == len(pgn_games) and res.games_new >= 4

    pool = StockfishPool(2, hash_mb=32)
    an = Analyzer(conn, pool)
    game_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE rules='chess' ORDER BY id")]
    out = an.full_pipeline(game_ids, ChessComLikeV1(),
                           standard_params=FAST_STANDARD,
                           brilliant_params=FAST_BRILLIANT)
    pool.close()
    return conn, out, game_ids


def test_evals_written_with_provenance(analyzed):
    conn, out, _ = analyzed
    assert out["standard"].positions_searched > 0
    rows = conn.execute(
        "SELECT e.*, er.provider, er.engine_version FROM evaluation e "
        "JOIN eval_run er ON er.id=e.eval_run_id").fetchall()
    assert len(rows) > 0
    assert all(r["provider"] == "stockfish" and r["engine_version"].startswith("Stockfish")
               for r in rows)
    # multipv lines: at least one position with 3 lines, ordered by score
    by_pos = {}
    for r in rows:
        by_pos.setdefault((r["position_id"], r["eval_run_id"]), []).append(r)
    multi = [v for v in by_pos.values() if len(v) >= 3]
    assert multi
    lines = sorted(multi[0], key=lambda r: r["multipv"])
    scores = [r["cp"] if r["mate_in"] is None else (10000 if r["mate_in"] > 0 else -10000)
              for r in lines]
    assert scores[0] >= scores[1] >= scores[2]


def test_every_labelable_move_labeled(analyzed):
    conn, out, game_ids = analyzed
    q = ",".join("?" * len(game_ids))
    labeled = conn.execute(
        f"SELECT COUNT(*) c FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q})", game_ids).fetchone()["c"]
    evaluable = conn.execute(
        f"SELECT COUNT(*) c FROM move m "
        f"WHERE m.game_id IN ({q}) "
        f"AND m.played_position_id IN (SELECT position_id FROM evaluation WHERE multipv=1) "
        f"AND m.next_position_id IN (SELECT position_id FROM evaluation WHERE multipv=1)",
        game_ids).fetchone()["c"]
    assert labeled == evaluable
    assert labeled > 100


def test_label_distribution_sane(analyzed):
    conn, _, game_ids = analyzed
    q = ",".join("?" * len(game_ids))
    counts = {r["label"]: r["c"] for r in conn.execute(
        f"SELECT ml.label, COUNT(*) c FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q}) GROUP BY ml.label", game_ids)}
    assert counts, "no labels"
    assert sum(counts.values()) > 100
    assert set(counts) <= {"blunder", "mistake", "inaccuracy", "dubious",
                           "good", "excellent", "best", "brilliant"}
    # at 400 ELO most moves are not brilliant, but plenty are best-ish
    assert counts.get("best", 0) > 0
    # reason JSON present with engine facts on non-best moves
    row = conn.execute(
        f"SELECT ml.reason FROM move_label ml JOIN move m ON m.id=ml.move_id "
        f"WHERE m.game_id IN ({q}) AND ml.label='blunder' LIMIT 1",
        game_ids).fetchone()
    if row and row["reason"]:
        assert "wc_loss" in json.loads(row["reason"])


def test_rerun_hits_cache_zero_new_evals(analyzed):
    conn, out, game_ids = analyzed
    pool = StockfishPool(1, hash_mb=32)
    try:
        run_id = ensure_run(conn, pool, FAST_STANDARD)
        before = conn.execute(
            "SELECT COUNT(*) c FROM evaluation WHERE eval_run_id=?", (run_id,)).fetchone()["c"]
        again = Analyzer(conn, pool).analyze(FAST_STANDARD, game_ids=game_ids)
        after = conn.execute(
            "SELECT COUNT(*) c FROM evaluation WHERE eval_run_id=?", (run_id,)).fetchone()["c"]
        assert again.positions_searched == 0      # cache-first (MVP DoD #2)
        assert after == before
        assert again.eval_run_id == out["standard"].eval_run_id  # same run identity
    finally:
        pool.close()


def test_labels_recompute_idempotent(analyzed):
    conn, _, game_ids = analyzed
    pool = StockfishPool(1, hash_mb=32)
    try:
        an = Analyzer(conn, pool)
        run_id = ensure_run(conn, pool, FAST_STANDARD)
        first = conn.execute(
            "SELECT COUNT(*) c FROM move_label").fetchone()["c"]
        n = an.label_games(game_ids, run_id, ChessComLikeV1())
        second = conn.execute("SELECT COUNT(*) c FROM move_label").fetchone()["c"]
        assert n > 0 and second == first          # INSERT OR REPLACE, no dupes
    finally:
        pool.close()


def test_analysis_state_marks_done(analyzed):
    conn, _, game_ids = analyzed
    run_id = conn.execute("SELECT MIN(id) id FROM eval_run").fetchone()["id"]
    rows = conn.execute(
        "SELECT status, plies_done FROM analysis_state WHERE eval_run_id=?",
        (run_id,)).fetchall()
    assert rows
    assert all(r["status"] == "complete" and r["plies_done"] > 0 for r in rows)


def test_campaign_runs_marked_complete(analyzed):
    conn, out, _ = analyzed
    runs = {r["status"] for r in conn.execute("SELECT status FROM eval_run")}
    assert runs == {"complete"}          # both passes finished cleanly
    assert all(r["finished_utc"] is not None for r in
               conn.execute("SELECT finished_utc FROM eval_run"))


def test_zero_move_game_marked_skipped(tmp_path):
    """An aborted game with no move has nothing to analyse: it must be
    skipped, not marked complete (it would count as analyzed in aggregates)."""
    conn = open_db(tmp_path / "empty.db")
    pool = StockfishPool(1, hash_mb=16)
    try:
        conn.execute(
            "INSERT INTO game(source, source_game_id, start_utc, result, "
            "time_class) VALUES ('chesscom','empty-1', 1700000000000, "
            "'white', 'rapid')")
        conn.commit()
        gid = conn.execute("SELECT id FROM game WHERE source_game_id='empty-1'"
                           ).fetchone()["id"]
        an = Analyzer(conn, pool)
        out = an.full_pipeline([gid], ChessComLikeV1(),
                               standard_params=FAST_STANDARD,
                               brilliant_params=FAST_BRILLIANT)
        st = conn.execute("SELECT status FROM analysis_state WHERE game_id=?",
                          (gid,)).fetchone()
        assert st["status"] == "skipped_variant"
        assert out["games_skipped"] == 1
    finally:
        pool.close()


def test_is_sacrifice_offered_rule():
    """D-11 redefinition (2026-12-09): the opponent's best reply must
    capture the very piece the mover just moved; the deficit must be
    piece-level (>= 2) and real (>= 4, or a king take)."""
    # Bxh7+ pattern (real move, game 628): bishop offered on h7, KING
    # recaptures, deficit 2 -> sacrifice
    assert is_sacrifice(
        "r4rk1/p1pp2pp/1p6/6Q1/P3B1NN/6PP/1q2b3/6K1 w - -",
        "r4rk1/p1pp2pB/1p6/6Q1/P5NN/6PP/1q2b3/6K1 b - -",
        "e4h7", "g8h7") is True
    # minor trade, pawn recapture, deficit 2 -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pp2pppp/3p4/4p3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pp2pppp/3p4/4N3/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "f3e5", "d6e5") is False
    # queen offered for a pawn (deficit 8) -> sacrifice, any recapture
    assert is_sacrifice(
        "rnbqkbnr/pppp1ppp/4p3/3p4/8/3Q4/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pppp1ppp/4p3/3Q4/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "d3d5", "e6d5") is True
    # pawn grab (deficit 1) -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pppppppp/8/8/1p6/8/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pppppppp/8/8/1p6/P7/PPPP1PPP/RNBQKB1R b KQkq - 0 1",
        "a2a3", "b4a3") is False
    # quiet move, reply captures elsewhere -> NOT a sacrifice
    assert is_sacrifice(
        "rnbqkbnr/pp2pppp/3p4/4p3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1",
        "rnbqkbnr/pp2pppp/3p4/4N3/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1",
        "f3e5", "a7a6") is False


def test_fen_searchable_rejects_fairy_and_malformed():
    from chessstats.analysis import fen_searchable
    assert fen_searchable(None) is True
    assert fen_searchable(chess_board_start()) is True
    assert fen_searchable("not a fen") is False
    assert fen_searchable("8/8/8/8/8/8/PPPPPPPP/4K3 w - - 0 1") is False
    assert fen_searchable("4k3/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1") is False
    assert fen_searchable("QQQQQQQQ/8/8/8/8/8/PPPPPPPP/4KQ1k w - - 0 1") is False


def chess_board_start():
    return "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


def test_is_sacrifice_invalid_and_non_mover_capture():
    f0 = "rnbqkbnr/pppp1ppp/8/4p3/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 0 1"
    f1 = "rnbqkbnr/pppp1ppp/8/4N3/8/8/PPPPPPPP/RNBQKB1R b KQkq - 0 1"
    assert is_sacrifice("bogus", f1, "f3e5", "d6e5") is False
    assert is_sacrifice(f0, f1, "zzzz", "d6e5") is False
    # reply square differs from the moved piece's square
    assert is_sacrifice(f0, f1, "f3e5", "e8e7") is False


def test_write_evals_skips_unknown_none_and_handles_mate(tmp_path):
    from chessstats.analysis import Analyzer
    conn = open_db(tmp_path / "we.db")
    try:
        conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,"
                     "started_utc,status) VALUES (1,'stockfish','{}','h',0,"
                     "'complete')")
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (1,'start','1',1,32)")
        mate = "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1"
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (2,?, '2', 0, 3)", (mate,))
        conn.commit()
        an = Analyzer(conn, None)
        n = an._write_evals({("missing", 1): [], ("start", 1): None,
                             (mate, 1): []}, 1, 1)
        assert n == 1
        row = conn.execute("SELECT mate_in, cp FROM evaluation"
                           " WHERE position_id=2").fetchone()
        assert row["mate_in"] == -1 and row["cp"] == 0
    finally:
        conn.close()


def test_uci_to_san_and_checkmate_guards():
    from chessstats.analysis import Analyzer, _is_checkmate
    start = chess_board_start()
    assert Analyzer._uci_to_san(start, "e2e4") == "e4"
    assert Analyzer._uci_to_san(start, "e2e5") is None
    assert Analyzer._uci_to_san("bad fen", "e2e4") is None
    assert _is_checkmate("bad fen") is False


def test_label_game_and_brilliant_candidates_with_no_moves(tmp_path):
    from chessstats.analysis import Analyzer
    from chessstats.labeling import ChessComLikeV1
    conn = open_db(tmp_path / "nomoves.db")
    try:
        conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                     "start_utc,result) VALUES (1,'t','g1','rapid',0,'white')")
        conn.commit()
        an = Analyzer(conn, None)
        assert an._label_game(1, 1, 1, ChessComLikeV1(), None) == 0
        assert an.brilliant_candidates([1], 1, ChessComLikeV1()) == []
    finally:
        conn.close()


def test_full_pipeline_variant_unsearchable_empty_and_prewarm_failure(
        tmp_path, monkeypatch):
    from types import SimpleNamespace
    from chessstats import analysis as analysis_mod, fairplay, maia
    from chessstats.analysis import AnalysisResult, Analyzer
    from chessstats.labeling import ChessComLikeV1
    conn = open_db(tmp_path / "pipe.db")
    try:
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (1,'start','1',1,32)")
        conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,"
                     "started_utc,status) VALUES (1,'stockfish','{}','h',0,"
                     "'complete')")
        rows = [(1, "chess", chess_board_start(), 1),
                (2, "chess", "4k3/8/8/8/8/8/8/4K3 w - - 0 1", 0),
                (3, "chess", "4k3/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1", 1),
                (4, "chess960", chess_board_start(), 0)]
        for gid, rules, start_fen, plies in rows:
            conn.execute("INSERT INTO game(id,source,source_game_id,rules,"
                         "time_class,start_utc,result,start_fen,moves_ply)"
                         " VALUES (?,'t',?,?,'rapid',0,'white',?,?)",
                         (gid, f"g{gid}", rules, start_fen, plies))
        conn.execute("INSERT INTO move(game_id,ply,san,uci,piece,from_sq,to_sq,"
                     "played_position_id,next_position_id)"
                     " VALUES (1,0,'e4','e2e4','p','e2','e4',1,1)")
        conn.commit()
        monkeypatch.setattr(Analyzer, "analyze",
                            lambda self, *a, **k: AnalysisResult(eval_run_id=1))
        monkeypatch.setattr(analysis_mod, "ensure_run",
                            lambda *a, **k: SimpleNamespace(eval_run_id=1))
        monkeypatch.setattr(Analyzer, "brilliant_candidates",
                            lambda self, *a, **k: [])
        monkeypatch.setattr(Analyzer, "label_games",
                            lambda self, *a, **k: 0)
        monkeypatch.setattr(maia, "ensure_predictions",
                            lambda conn, ids: None)
        monkeypatch.setattr(fairplay, "prewarm_levels",
                            lambda *a, **k: (_ for _ in ()).throw(RuntimeError))
        out = Analyzer(conn, None).full_pipeline(
            [1, 2, 3, 4], ChessComLikeV1())
        assert out["games_skipped"] == 3
        states = {r["game_id"]: r["status"] for r in conn.execute(
            "SELECT game_id, status FROM analysis_state")}
        assert states[1] == "complete"
        assert states[2] == states[3] == states[4] == "skipped_variant"
    finally:
        conn.close()


# ------------------------------------------------------------- coach helpers

def _coach_db(tmp_path):
    from chessstats.db import open_db
    conn = open_db(tmp_path / "coach.db")
    conn.execute("INSERT INTO account(id,source,username,added_utc)"
                 " VALUES (1,'chesscom','me',0)")
    conn.execute("INSERT INTO player(id,name,kind,account_id,source,"
                 "source_username) VALUES (1,'me','self',1,'chesscom','me')")
    for pid, name in ((2, "opp"), (3, "oa"), (4, "ob")):
        conn.execute("INSERT INTO player(id,name,kind,source,source_username)"
                     " VALUES (?,?, 'opponent','chesscom',?)", (pid, name, name))
    conn.execute("UPDATE account SET self_player_id=1 WHERE id=1")
    conn.execute("INSERT INTO label_policy(id,name,definition,definition_hash,"
                 "created_utc) VALUES (1,'chesscom_like_v2','{}','h',0)")
    conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,"
                 "started_utc,status) VALUES (1,'stockfish','{}','h',0,"
                 "'complete')")
    pos = {"n": 0}

    def add_pos(piece_count):
        pos["n"] += 1
        pid = pos["n"]
        fen = ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - "
               f"{pid} 1")
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (?,?,?,0,?)", (pid, fen, pid, piece_count))
        return pid

    def add_game(gid, white, black, tclass, has_open=True):
        conn.execute("INSERT INTO game(id,source,source_game_id,time_class,"
                     "start_utc,result,termination) VALUES (?,'t',?,?,?,"
                     "'white','Normal')", (gid, f"g{gid}", tclass, 1000 + gid))
        conn.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
                     " VALUES (?,?,?,1500)", (gid, white, "white"))
        conn.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
                     " VALUES (?,?,?,1400)", (gid, black, "black"))
        conn.execute("INSERT INTO analysis_state(game_id,eval_run_id,status,"
                     "updated_utc) VALUES (?,1,'complete',0)", (gid,))
        if has_open:
            conn.execute("INSERT INTO opening(game_id,eco,name)"
                         " VALUES (?,'C20','King Pawn')", (gid,))

    mv_id = {"n": 0}

    def add_move(gid, ply, label, wc_loss, wc_before=0.5, clock=None,
                 piece_count=20, reason=None, eval_pv="e2e4 e7e5"):
        mv_id["n"] += 1
        mid = mv_id["n"]
        p1, p2 = add_pos(piece_count), add_pos(piece_count)
        conn.execute("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,"
                     "to_sq,played_position_id,next_position_id,clock_ms)"
                     " VALUES (?,?,?,'e2e4','e2e4','p','e2','e4',?,?,?)",
                     (mid, gid, ply, p1, p2, clock))
        conn.execute("INSERT INTO move_label(move_id,eval_run_id,policy_id,"
                     "label,cp_loss,wc_before,wc_after,wc_loss,is_only_move,"
                     "is_sac,found_at_depth,reason) VALUES (?,1,1,?,0,?,?,?,"
                     "0,0,10,?)",
                     (mid, label, wc_before, wc_before - wc_loss, wc_loss,
                      json.dumps(reason) if reason is not None else None))
        if eval_pv is not None:
            conn.execute("INSERT INTO evaluation(position_id,eval_run_id,"
                         "multipv,cp,depth,pv) VALUES (?,1,1,20,16,?)",
                         (p1, eval_pv))
        return mid, p1

    add_game(1, 1, 2, "rapid")
    add_move(1, 0, "brilliant", 0.0, 0.5, clock=5000, piece_count=30,
             reason={"engine_best_uci": "e2e4", "engine_best_san": "e4"})
    add_move(1, 1, "mistake", 0.15, 0.5, clock=60000, piece_count=30)
    _, p_ply2 = add_move(1, 2, "blunder", 0.5, 0.7, clock=5000,
                         piece_count=20,
                         reason={"engine_best_uci": "d2d4",
                                 "engine_best_san": "d4",
                                 "engine_line": "d2d4 d7d5"})
    add_move(1, 3, "mistake", 0.05, 0.5, piece_count=20)
    add_move(1, 4, "excellent", 0.1, 0.8, piece_count=20, reason=None)
    add_move(1, 5, "blunder", 0.3, 0.5, piece_count=20)
    add_move(1, 6, "good", 0.01, 0.5, piece_count=10, eval_pv=None)
    add_move(1, 7, "blunder", 0.25, 0.5, piece_count=10)
    add_move(1, 8, "mistake", 0.12, 0.5, piece_count=10)
    add_move(1, 10, "mistake", 0.2, 0.5, piece_count=10)
    add_move(1, 11, "mistake", 0.18, 0.5, piece_count=10)
    add_move(1, 12, "mistake", 0.22, 0.5, piece_count=10)
    add_move(1, 14, "mistake", 0.2, 0.5, piece_count=10)
    # habit clusters: one with a hint, one with a NULL hint
    conn.execute("INSERT INTO habit_cluster(id,model,k,fit_utc,label_hint,"
                 "centroid,dim) VALUES (1,'m',1,0,'hangs pieces',x'00',1)")
    conn.execute("INSERT INTO habit_cluster(id,model,k,fit_utc,label_hint,"
                 "centroid,dim) VALUES (2,'m',1,0,NULL,x'00',1)")
    conn.execute("INSERT INTO habit_membership(position_id,cluster_id,distance)"
                 " VALUES (?,1,0.1)", (p_ply2,))
    conn.execute("INSERT INTO habit_membership(position_id,cluster_id,distance)"
                 " VALUES (2,2,0.1)")
    # game 2: daily, only white labeled moves, no opening
    add_game(2, 1, 2, "daily", has_open=False)
    add_move(2, 0, "blunder", 0.3, 0.6, clock=5000, piece_count=32,
             reason=None, eval_pv=None)
    # game 3: no self side (both players are opponents)
    add_game(3, 3, 4, "rapid", has_open=False)
    add_move(3, 0, "blunder", 0.3, 0.6, piece_count=20, reason=None,
             eval_pv=None)
    conn.commit()
    return conn


def test_coach_resolve_owner_and_move_facts(tmp_path):
    from chessstats import coach
    conn = _coach_db(tmp_path)
    try:
        assert coach.resolve_run(conn, 1, "chesscom_like_v2") == (1, 1)
        with pytest.raises(LookupError, match="policy"):
            coach.resolve_run(conn, 1, "nope")
        with pytest.raises(LookupError, match="not analyzed"):
            coach.resolve_run(conn, 999, "chesscom_like_v2")
        assert coach.owner_color(conn, 1) == "white"
        assert coach.owner_color(conn, 3) is None
        assert coach.owner_player_id(conn, 1) == 1
        assert coach.owner_player_id(conn, 3) is None

        fast = coach._move_facts(conn, 1, 1, 1, 0)
        assert fast["clock_ms"] == 5000 and fast["time_trouble"] is True
        # evaluation.pv is a space-separated TEXT column: replay it as a PV
        assert fast["engine_line_san"] == "e4 e5"
        assert fast["engine_facts"] and fast["engine_best_san"]
        assert fast["phase"] == "opening"
        daily = coach._move_facts(conn, 2, 1, 1, 0)
        assert daily["clock_ms"] is None and daily["move_time_ms"] == 5000
        assert daily["time_trouble"] is False
        nopv = coach._move_facts(conn, 1, 1, 1, 6)
        assert nopv["engine_line_san"] is None and nopv["phase"] == "endgame"
        with pytest.raises(LookupError, match="no labeled move"):
            coach._move_facts(conn, 1, 1, 1, 99)
        assert coach.is_missed_win("excellent", 0.8, 0.1) is True
        assert coach.is_missed_win("excellent", 0.2, 0.1) is False
    finally:
        conn.close()


def test_coach_significant_moments_and_payloads(tmp_path, monkeypatch):
    from chessstats import coach
    conn = _coach_db(tmp_path)
    try:
        monkeypatch.setattr(coach, "embed_model", lambda conn: "m")
        sig = coach.significant_moments(conn, 1, 1, 1)
        assert sig[0] == {"ply": 0, "kind": "brilliant"}
        by_ply = {m["ply"]: m for m in sig}
        assert by_ply[2]["merged"] == [4]
        assert by_ply[5]["merged"] == [1, 3, 7]
        assert by_ply[12]["merged"] == [8, 10, 14]
        assert 10 not in by_ply and 14 not in by_ply
        assert by_ply[2]["kind"] == "blunder"

        pid2 = conn.execute("SELECT played_position_id FROM move"
                            " WHERE game_id=1 AND ply=2").fetchone()[0]
        assert coach._pattern_hint(conn, pid2) == "hangs pieces"
        assert coach._pattern_hint(conn, 2) == "general positions"
        assert coach._pattern_hint(conn, 99999) is None

        payload = coach.moment_payload(conn, 1, 2, "blunder", merged=[4])
        assert payload["opening"]["eco"] == "C20"
        assert payload["pattern"] == "hangs pieces"
        assert [n["ply"] for n in payload["neighbours"]] == [4]
        assert payload["owner_color"] == "white"
        no_open = coach.moment_payload(conn, 2, 0, "blunder")
        assert no_open["opening"] is None

        own = coach.moments_to_narrate(conn, 1, 1, 1)
        assert all(m["kind"] == "brilliant" or m["ply"] % 2 == 0 for m in own)
        all_m = coach.moments_to_narrate(conn, 3, 1, 1)
        assert all_m == sig[:0] + coach.significant_moments(conn, 3, 1, 1)
        assert all_m
    finally:
        conn.close()


def test_coach_generate_moment_cache_force_and_failures(tmp_path, monkeypatch):
    from chessstats import coach
    conn = _coach_db(tmp_path)
    replies = iter(["Moment title.\nMoment body.", "Single line body",
                    "```\nFenced title\nFenced body\n```"])
    monkeypatch.setattr(coach, "chat", lambda *a, **k: next(replies))
    try:
        out = coach.generate_moment(conn, 1, 2, "blunder", merged=[4])
        assert out["cached"] is False and out["title"] == "Moment title."
        again = coach.generate_moment(conn, 1, 2, "blunder")
        assert again["cached"] is True and again["body_md"] == "Moment body."
        forced = coach.generate_moment(conn, 1, 2, "blunder", force=True)
        assert forced["title"] is None and forced["body_md"] == "Single line body"
        fenced = coach.generate_moment(conn, 1, 0, "brilliant", force=True)
        assert fenced["title"] == "Fenced title"
        assert fenced["body_md"] == "Fenced body"
        cached = coach.cached_moments(conn, 1)
        assert {2, 0} <= set(cached)

        coach.set_request_status(conn, 1, "running")
        assert coach.get_request_status(conn, 1)["status"] == "running"
        assert coach.get_request_status(conn, 2) is None

        # failure aggregation: one moment fails, the rest still run
        monkeypatch.setattr(coach, "moments_to_narrate",
                            lambda *a, **k: [{"ply": 0, "kind": "brilliant"},
                                             {"ply": 2, "kind": "blunder"}])
        seen = []
        def fake_gen(conn_, gid, ply, kind, *a, **k):
            if ply == 2:
                raise RuntimeError("llm timeout")
            return {"ply": 0}
        monkeypatch.setattr(coach, "generate_moment", fake_gen)
        with pytest.raises(RuntimeError, match="1 of 2 moments failed"):
            coach.generate_moments(conn, 1, progress_cb=lambda *a: seen.append(a))
        assert len(seen) == 2
        monkeypatch.setattr(coach, "moments_to_narrate",
                            lambda *a, **k: [{"ply": 0, "kind": "brilliant"}])
        assert coach.generate_moments(conn, 1, force=True) == [{"ply": 0}]
    finally:
        conn.close()


def test_coach_debrief_cache_single_line_and_missing_game(tmp_path, monkeypatch):
    from chessstats import coach
    conn = _coach_db(tmp_path)
    replies = iter(["Debrief title.\nDebrief body.", "Only one line"])
    monkeypatch.setattr(coach, "chat", lambda *a, **k: next(replies))
    try:
        out = coach.generate_debrief(conn, 1)
        assert out["cached"] is False and out["title"] == "Debrief title."
        again = coach.generate_debrief(conn, 1)
        assert again["cached"] is True and again["body_md"] == "Debrief body."
        forced = coach.generate_debrief(conn, 1, force=True)
        assert forced["title"] is None and forced["body_md"] == "Only one line"
        assert coach.cached_debrief(conn, 1)["body_md"] == "Only one line"
        assert coach.cached_debrief(conn, 3) is None
        assert coach._strip_fences("  ```md\nx\n```  ") == "x"

        daily = coach.debrief_payload(conn, 2)
        assert daily["opening"] is None
        assert daily["accuracy"]["black"] == 0.0
        assert daily["phases"]["black"] == {}
        monkeypatch.setattr(coach, "resolve_run", lambda *a, **k: (1, 1))
        with pytest.raises(LookupError, match="game not found"):
            coach.debrief_payload(conn, 999)
    finally:
        conn.close()
