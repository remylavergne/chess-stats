"""Game chat: the context pack is grounded in the deterministic facts (no
FENs, focus move present), the thread persists per game, and the budget
trim keeps the pack under its cap. LLM call stubbed (urllib) — no server."""
import json
import pathlib
import urllib.request

import pytest

from chessstats import coach, gamechat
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
