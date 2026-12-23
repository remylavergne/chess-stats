"""Game chat: the context pack is grounded in the deterministic facts (no
FENs, focus move present), the thread persists per game, and the budget
trim keeps the pack under its cap. LLM call stubbed (urllib) — no server."""
import json
import pathlib
import urllib.request

import pytest

from chessstats import coach, gamechat, llm_config, stats
from chessstats.analysis import Analyzer
from chessstats.db import open_db
from chessstats.engine.stockfish import StockfishPool
from chessstats.ingest import Ingestor
from chessstats.labeling import ChessComLikeV2
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.core.contracts import RawPayload

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
USERNAME = "remylavergne"

FAST_STANDARD = {"depth": 10, "multipv": 3, "threads_per_worker": 1}
FAST_BRILLIANT = {"depth": 12, "multipv": 5, "threads_per_worker": 1}


@pytest.fixture(scope="module")
def analyzed(tmp_path_factory):
    """Same pipeline as tests/test_analysis but labeled with the chat's
    default policy chesscom_like_v2 (fixtures -> ingest -> Stockfish ->
    labels; no network)."""
    conn = open_db(tmp_path_factory.mktemp("gamechat") / "gc.db")
    adapter = ChessComAdapter()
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
    assert res.games_new >= 4

    pool = StockfishPool(2, hash_mb=32)
    an = Analyzer(conn, pool)
    game_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE rules='chess' ORDER BY id")]
    an.full_pipeline(game_ids, ChessComLikeV2(),
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT)
    pool.close()
    return conn, game_ids


@pytest.fixture(scope="module")
def moment_game(analyzed):
    """One analyzed game that actually has significant moments."""
    conn, game_ids = analyzed
    for gid in game_ids:
        pol_id, run_id = coach.resolve_run(conn, gid, "chesscom_like_v2")
        sig = coach.significant_moments(conn, gid, pol_id, run_id)
        if sig:
            return conn, gid, sig[0]["ply"]
    pytest.fail("fixture produced no game with significant moments")


class _Resp:
    """context-managed urlopen result json.load can parse"""
    def __init__(self, payload):
        self._raw = json.dumps(payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self._raw


def _capture_openai(monkeypatch, content="test reply"):
    """stub report's urlopen; records the request body and answers with
    `content` (same fake as tests/test_settings.py). Rejects chat roles the
    real servers (llama.cpp/Ollama/OpenAI-compat) would reject: the stored
    'coach' role must reach the wire as 'assistant'."""
    seen = {}

    def fake_urlopen(req, timeout=None):
        seen["url"] = req.full_url
        seen["body"] = json.loads(req.data)
        bad = [m["role"] for m in seen["body"]["messages"]
               if m["role"] not in ("system", "user", "assistant")]
        assert not bad, f"invalid chat roles: {bad}"
        return _Resp({"choices": [{"message": {"content": content}}]})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    return seen


def test_ask_builds_grounded_pack_and_persists(moment_game, monkeypatch):
    conn, gid, mply = moment_game
    seen = _capture_openai(monkeypatch)
    out = gamechat.ask(conn, gid, USERNAME, "why is this a blunder?",
                       focus_ply=mply)
    msgs = seen["body"]["messages"]
    assert "never dispute" in msgs[0]["content"]
    pack = json.loads(msgs[1]["content"])
    assert pack["game"]["moments"], "debrief moments must reach the chat"
    assert pack["game"]["focus"]["ply"] == mply
    assert "profile" in pack["player"]
    # the chat never sees raw FENs (the model cannot read a board)
    assert "before_fen" not in msgs[1]["content"]
    assert "after_fen" not in msgs[1]["content"]

    assert out["reply"] == "test reply"
    assert out["focus_ply"] == mply
    rows = conn.execute(
        "SELECT role, focus_ply, facts_pack FROM game_chat WHERE game_id=? "
        "ORDER BY id", (gid,)).fetchall()
    assert [(r["role"], r["focus_ply"]) for r in rows] == [
        ("user", mply), ("coach", mply)]
    digest = json.loads(rows[1]["facts_pack"])
    assert digest["focus_ply"] == mply and "profile" in digest["player_keys"]
    turns = gamechat.thread(conn, gid)
    assert [t["role"] for t in turns] == ["user", "coach"]
    assert turns[1]["content"] == "test reply"


def test_history_is_carried(moment_game, monkeypatch):
    conn, gid, mply = moment_game
    _capture_openai(monkeypatch)
    gamechat.ask(conn, gid, USERNAME, "what went wrong in the opening?",
                 focus_ply=None)
    seen = _capture_openai(monkeypatch)
    gamechat.ask(conn, gid, USERNAME, "and how did that decide the game?")
    bodies = [m["content"] for m in seen["body"]["messages"]][2:]
    assert "what went wrong in the opening?" in bodies
    assert "test reply" in bodies  # the coach turn is replayed too


def test_lookup_error_on_unanalyzed(analyzed, monkeypatch):
    conn, _ = analyzed
    _capture_openai(monkeypatch)
    with pytest.raises(LookupError):
        gamechat.ask(conn, 999999, USERNAME, "hi")


def test_budget_trim(moment_game, monkeypatch):
    conn, gid, mply = moment_game
    seen = _capture_openai(monkeypatch)
    monkeypatch.setattr(gamechat, "player_context",
                        lambda *a, **k: {"pad": "y" * 40_000})
    gamechat.ask(conn, gid, USERNAME, "budget check", focus_ply=mply)
    pack = [m for m in seen["body"]["messages"] if m["role"] == "user"][0]
    assert len(pack["content"]) <= gamechat.PACK_CHAR_BUDGET
    assert "pad" not in pack["content"]
    # the game itself is never trimmed
    assert "moments" in pack["content"]
 
 
def test_moment_cap_keeps_costliest_in_ply_order(moment_game, monkeypatch):
    conn, gid, _ = moment_game
    raw = [{"ply": ply, "color": "white", "san": f"m{ply}", "label": "blunder",
            "kind": "blunder", "wc_loss_pct": (ply * 1.0 if ply != 3 else None),
            "engine_best_san": None, "engine_line_san": None, "phase": "mid",
            "clock_ms": None, "move_time_ms": None, "time_trouble": False,
            "is_sacrifice": False, "before_fen": "x", "after_fen": "y"}
           for ply in range(1, 16)]
    monkeypatch.setattr(coach, "debrief_payload",
                        lambda *a, **k: {"game": {"id": gid}, "moments": raw})
    pack = gamechat.game_facts(conn, gid)
    moments = pack["moments"]
    assert len(moments) == gamechat.MOMENT_CAP == 12
    assert [m["ply"] for m in moments] == sorted(m["ply"] for m in moments)
    # the dropped ones are the cheapest (ply 1, the None-loss ply 3, ply 2)
    assert {m["ply"] for m in moments} == set(range(4, 16))
    assert all("before_fen" not in m and "after_fen" not in m for m in moments)
    assert "focus" not in pack


def test_focus_lookup_error_is_ignored(moment_game):
    conn, gid, _ = moment_game
    pack = gamechat.game_facts(conn, gid, focus_ply=99999)
    assert "focus" not in pack
    assert pack["pattern"] is None
    assert pack["moves_timeline"]


def test_player_context_unknown_account_is_empty(analyzed):
    conn, _ = analyzed
    assert gamechat.player_context(conn, "ghost-nobody") == {}


def test_player_context_assembles_all_sections(analyzed, monkeypatch):
    conn, _ = analyzed
    monkeypatch.setattr(stats, "overview",
                        lambda *a, **k: {"games": 10})
    monkeypatch.setattr(stats, "error_profile",
                        lambda *a, **k: {"big_rate": 0.1})
    rows = [
        {"eco": "C20", "name": "King's Pawn Game", "games": 3, "score_pct": 40.0},
        {"eco": "D06", "name": "Queen's Gambit", "games": 1, "score_pct": 10.0},
        {"eco": "B01", "name": "Scandinavian", "games": 4, "score_pct": 30.0},
        {"eco": "C50", "name": "Italian Game", "games": 2, "score_pct": 50.0},
        {"eco": "B20", "name": "Sicilian", "games": 2, "score_pct": 20.0},
        {"eco": "A00", "name": "Polish", "games": 5, "score_pct": 25.0},
        {"eco": "A40", "name": "Englund", "games": 2, "score_pct": 15.0},
    ]
    monkeypatch.setattr(stats, "repertoire", lambda *a, **k: rows)
    cluster = {"name": "c", "positions": 2, "moves": 3, "accuracy": 0.8,
               "big_rate": 0.1, "avg_wc_loss_pct": 5.0,
               "examples": [{"ply": 1}, {"ply": 2}, {"ply": 3}], "extra": 1}
    monkeypatch.setattr(
        "chessstats.habit.pattern_payload",
        lambda *a, **k: {"clusters": [cluster, cluster, cluster, cluster]})
    monkeypatch.setattr(
        "chessstats.habit.cached_habit_report",
        lambda *a, **k: {"title": "Report", "body_md": "b" * 2000})
    monkeypatch.setattr(
        stats, "turning_points",
        lambda *a, **k: [{"game_id": 1, "ply": 4, "san": "Qh5",
                          "label": "blunder", "wc_loss_pct": 20.0,
                          "extra_field": "ignored"}])

    ctx = gamechat.player_context(
        conn, "any", opening={"eco": "C20", "name": "irrelevant"})
    assert ctx["profile"] == {"games": 10}
    assert ctx["error_profile"] == {"big_rate": 0.1}
    assert ctx["repertoire_in_this_opening"]["eco"] == "C20"
    worst = ctx["repertoire_worst_5"]
    assert [r["score_pct"] for r in worst] == [15.0, 20.0, 25.0, 30.0, 40.0]
    assert len(ctx["habit_clusters_top3"]) == 3
    top = ctx["habit_clusters_top3"][0]
    assert "extra" not in top and len(top["examples"]) == 2
    assert len(ctx["pattern_report"]["body_md"]) == 1200
    assert ctx["pattern_report"]["title"] == "Report"
    assert ctx["costliest_history"] == [
        {"game_id": 1, "ply": 4, "san": "Qh5", "label": "blunder",
         "wc_loss_pct": 20.0}]

    # opening matched case-insensitively by name
    ctx = gamechat.player_context(
        conn, "any", opening={"name": "QUEEN'S GAMBIT"})
    assert ctx["repertoire_in_this_opening"]["eco"] == "D06"
    # no match -> None
    ctx = gamechat.player_context(
        conn, "any", opening={"eco": "Z99", "name": "none"})
    assert ctx["repertoire_in_this_opening"] is None

    # no cached report -> section omitted
    monkeypatch.setattr("chessstats.habit.cached_habit_report",
                        lambda *a, **k: None)
    ctx = gamechat.player_context(conn, "any")
    assert "pattern_report" not in ctx


def test_trim_returns_once_known_player_keys_fit():
    pack = {"game": {"moments": []},
            "player": {"profile": "x" * 15000, "error_profile": "y" * 1000}}
    s = gamechat._trim(pack)
    assert len(s) <= gamechat.PACK_CHAR_BUDGET
    assert pack["player"] == {}
    assert '"moments"' in s


def test_trim_caps_game_moments_by_cost():
    moments = [{"ply": i, "wc_loss_pct": (None if i == 1 else float(i)),
                "pad": "z" * 3000} for i in range(1, 10)]
    pack = {"game": {"moments": moments}, "player": {}}
    s = gamechat._trim(pack)
    assert len(s) <= gamechat.PACK_CHAR_BUDGET
    assert [m["ply"] for m in pack["game"]["moments"]] == [6, 7, 8, 9]

    # even 4 leftover moments can exceed the budget: loop stops at 4
    moments = [{"ply": i, "wc_loss_pct": float(i), "pad": "z" * 5000}
               for i in range(1, 10)]
    pack = {"game": {"moments": moments}, "player": {}}
    s = gamechat._trim(pack)
    assert [m["ply"] for m in pack["game"]["moments"]] == [6, 7, 8, 9]
    assert len(s) > gamechat.PACK_CHAR_BUDGET


def test_ask_failure_keeps_question_but_no_coach_reply(moment_game, monkeypatch):
    conn, gid, _ = moment_game

    def boom(*a, **k):
        raise RuntimeError("llm exploded")

    monkeypatch.setattr(gamechat, "chat", boom)
    with pytest.raises(RuntimeError, match="llm exploded"):
        gamechat.ask(conn, gid, USERNAME, "will this fail?")
    rows = conn.execute(
        "SELECT role FROM game_chat WHERE game_id=? AND content=?",
        (gid, "will this fail?")).fetchall()
    assert [r["role"] for r in rows] == ["user"]


def test_ask_uses_session_language_rule(moment_game, monkeypatch):
    conn, gid, mply = moment_game
    me = stats._self_player(conn, USERNAME)
    llm_config.save_account_settings(conn, me, {"language": "fr"})
    try:
        seen = _capture_openai(monkeypatch)
        gamechat.ask(conn, gid, USERNAME, "pourquoi ?", focus_ply=mply)
        system = seen["body"]["messages"][0]["content"]
        assert gamechat.CHAT_LANGUAGE_RULE["fr"] in system
    finally:
        llm_config.save_account_settings(conn, me, {"language": "en"})


def test_clear_removes_game_thread(moment_game):
    conn, gid, _ = moment_game
    assert gamechat.thread(conn, gid)
    gamechat.clear(conn, gid)
    assert gamechat.thread(conn, gid) == []
    # clearing a game with no thread is a no-op
    gamechat.clear(conn, gid)
