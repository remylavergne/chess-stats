"""chess.com adapter tests — run against REAL captured payloads
(design/fixtures/, remylavergne, 2026-11-30). Offline; no network."""
import json
import pathlib

import httpx
import pytest

from chessstats.core.contracts import GameResult, Rules, TimeClass  # noqa: E402
from chessstats.sources.chesscom import (  # noqa: E402
    ChessComAdapter,
    UnsupportedGame,
    _clk_to_ms,
    _parse_moves,
    _pgn_start_ms,
    _retry_delay_s,
)

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"


@pytest.fixture(scope="module")
def adapter():
    return ChessComAdapter()


@pytest.fixture(scope="module")
def june(adapter):
    return adapter.parse_archive((FIXTURES / "archive_2026_06.json").read_bytes())


# ---------------------------------------------------------------- clock units

@pytest.mark.parametrize("raw,ms", [
    ("0:09:59.8", 599800),
    ("0:01:59", 119000),
    ("2:00:00", 7200000),
    ("0:00:00", 0),
    ("garbage", None),
    ("12.3", None),          # bare seconds don't occur; refuse to guess
])
def test_clk_to_ms(raw, ms):
    assert _clk_to_ms(raw) == ms


# ------------------------------------------------------- real-payload parsing

def test_archive_all_games_parse(adapter, june):
    assert len(june) == 58  # exact count from the captured month


def test_rapid_game_shape(june):
    g = next(x for x in june if x.time_control == "600")
    assert g.rules is Rules.CHESS
    assert g.time_class is TimeClass.RAPID
    assert g.start_utc_ms % 1000 == 0          # seconds -> ms, no drift
    assert g.end_utc_ms > g.start_utc_ms
    assert g.result is GameResult.WHITE        # 'win' for white in fixture
    assert g.white.username == "remylavergne"
    assert g.white.rating == 288
    assert len(g.moves) == 77                  # matches python-chess plies
    assert g.moves[0].san == "e4" and g.moves[0].uci == "e2e4"
    assert g.moves[0].clock.remaining_ms == 599800
    assert all(m.clock is not None for m in g.moves)


def test_daily_game_clocks(june):
    g = next(x for x in june if x.time_class is TimeClass.DAILY)
    assert len(g.moves) == 25
    assert any(m.clock and m.clock.remaining_ms > 3_600_000 for m in g.moves)  # hours left


def test_time_class_split(june):
    counts = {}
    for g in june:
        counts[g.time_class] = counts.get(g.time_class, 0) + 1
    assert counts[TimeClass.RAPID] == 55
    assert counts[TimeClass.DAILY] == 3


def test_rated_flag(june):
    assert any(g.rated is True and g.rated is not None for g in june)
    assert any(g.rated is False for g in june)


def test_variant_game_no_moves(adapter):
    # chess960: python-chess cannot replay 960 castling -> adapter returns the
    # game with NO moves; analysis layer must see it and skip explicitly.
    games = adapter.parse_archive((FIXTURES / "archive_2025_11.json").read_bytes())
    g960 = next(g for g in games if g.rules is Rules.CHESS960)
    assert g960.moves == []
    assert g960.pgn                          # PGN still archived/normalizable


def test_unknown_rules_rejected(adapter):
    payload = {
        "games": [{
            "uuid": "x", "pgn": "", "rules": "crazyhouse",
            "white": {"username": "a"}, "black": {"username": "b"},
            "start_time": 0, "end_time": 1,
        }]
    }
    with pytest.raises(UnsupportedGame):
        adapter.parse_archive(__import__("json").dumps(payload).encode())


def test_inventory_ids_are_months(adapter, monkeypatch):
    class Resp:
        status_code = 200
        content = (FIXTURES / "archives_index.json").read_bytes()
        def json(self):
            import json
            return json.loads(self.content)
        def raise_for_status(self):
            pass

    class FakeClient:
        def get(self, url, headers=None):
            return Resp()

    a = ChessComAdapter(client=FakeClient())
    inv = a.list_inventory("remylavergne", None)
    assert len(inv) == 13
    assert inv[0].source_game_id == "2025/11"


def test_every_fixture_month_normalizes(adapter):
    """Whole corpus regression: 525 games, no exceptions."""
    total, with_moves = 0, 0
    zero_move: list = []
    for f in sorted(FIXTURES.glob("archive_*.json")):
        games = adapter.parse_archive(f.read_bytes())
        total += len(games)
        for g in games:
            if g.moves:
                with_moves += 1
            else:
                zero_move.append(g)
    assert total == 525
    # 3 zero-move games expected: 1 chess960 (unreplayable) + 2 real PGNs
    # where the opponent resigned seconds in, BEFORE the first move.
    assert len(zero_move) == 3
    assert sum(1 for g in zero_move if g.rules is Rules.CHESS960) == 1
    assert all(g.result is not GameResult.UNKNOWN for g in zero_move)
    assert with_moves == 522

# ------------------------------------------------------------ redirect fix

def test_uppercase_username_follows_301():
    """chess.com 301s /pub/player/Mei → /pub/player/mei; the default client
    must follow, not raise_for_status on the redirect (job 10/11 regression)."""
    import httpx

    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path.endswith("/Mei/games/archives"):
            return httpx.Response(
                301, headers={"location": str(request.url).replace("/Mei/", "/mei/")})
        return httpx.Response(200, json={"archives": [
            "https://api.chess.com/pub/player/mei/games/2026/11"]})

    a = ChessComAdapter(client=httpx.Client(
        transport=httpx.MockTransport(handler), timeout=5.0,
        follow_redirects=True))
    inv = a.list_inventory("Mei", None)
    assert [e.source_game_id for e in inv] == ["2026/11"]
    assert seen == ["https://api.chess.com/pub/player/Mei/games/archives",
                    "https://api.chess.com/pub/player/mei/games/archives"]


def test_default_client_follows_redirects():
    """Pins the fix itself: the client the adapter builds on its own must
    follow chess.com's 301 (jobs 10/11 failed exactly here)."""
    assert ChessComAdapter()._client.follow_redirects is True


def test_fetch_recent_returns_newest_games(adapter):
    """chess.com archives list games OLDEST-FIRST; fetch_recent must return
    the `limit` MOST RECENT games (newest first), not the month's oldest.
    Two fixture months (2026-10: 46 games, 2026-11: 58, both ascending):
    limit 20 must land inside 2026-11 and match its true newest 20."""
    import json
    import httpx

    files = {f.stem.replace("archive_", "").replace("_", "/"): f
             for f in sorted(FIXTURES.glob("archive_*.json"))}

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/games/archives"):
            return httpx.Response(200, json={"archives": [
                f"https://api.chess.com/pub/player/x/games/{ym}"
                for ym in ("2026/10", "2026/11")]})
        ym = path.rsplit("/games/", 1)[1]
        return httpx.Response(200, content=files[ym].read_bytes())

    a = ChessComAdapter(client=httpx.Client(transport=httpx.MockTransport(handler),
                                           timeout=5.0))
    payloads, games = a.fetch_recent("x", limit=20)
    assert len(games) == 20
    # newest-first order
    starts = [g.start_utc_ms for g in games]
    assert starts == sorted(starts, reverse=True)
    # exactly the 2026-11 archive's newest 20 (its end_time order is the
    # archive's own chronological order)
    nov = json.loads(files["2026/11"].read_bytes())["games"]
    newest_ids = [g["uuid"] for g in sorted(nov, key=lambda g: g["end_time"],
                                            reverse=True)[:20]]
    assert [g.source_game_id for g in games] == newest_ids
    # payloads stay the verbatim month archives (only 2026-11 was needed)
    assert len(payloads) == 1
    assert payloads[0].url.endswith("/games/2026/11")


# ------------------------------------------------- throttle / transient retry

def _scripted(monkeypatch, responses):
    """MockTransport returning scripted (status, headers) in order; records
    request count and the sleeps _get asked for (no real waiting)."""
    import httpx
    import chessstats.sources.chesscom as cc

    calls = []
    sleeps = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        status, headers = responses[min(len(calls) - 1, len(responses) - 1)]
        if status == 200:
            return httpx.Response(200, json={"archives": [
                "https://api.chess.com/pub/player/x/games/2026/12"]},
                headers=headers or {})
        return httpx.Response(status, headers=headers or {}, text="err")

    a = ChessComAdapter(client=httpx.Client(
        transport=httpx.MockTransport(handler), timeout=5.0))
    import time as _time
    monkeypatch.setattr(cc, "time", type("T", (), {
        "sleep": staticmethod(sleeps.append),
        "time": staticmethod(_time.time),
    }))
    return a, calls, sleeps


def test_retries_cloudflare_520_then_succeeds(monkeypatch):
    """A 520 (chess.com origin hiccup, seen live 2026-12-15) is retried; the
    second attempt succeeds and the caller sees a normal inventory."""
    a, calls, sleeps = _scripted(monkeypatch, [(520, None), (200, None)])
    inv = a.list_inventory("x", None)
    assert [e.source_game_id for e in inv] == ["2026/12"]
    assert len(calls) == 2
    assert sleeps == [5.0]


def test_retry_after_header_wins_on_429(monkeypatch):
    """429 with Retry-After: 7 waits 7 s (clamped at 60), not the default 30."""
    a, calls, sleeps = _scripted(
        monkeypatch, [(429, {"Retry-After": "7"}), (200, None)])
    inv = a.list_inventory("x", None)
    assert [e.source_game_id for e in inv] == ["2026/12"]
    assert sleeps == [7.0]


def test_gives_up_after_two_retries(monkeypatch):
    """Persistent 502: 3 attempts total (2 sleeps), then the caller's
    raise_for_status surfaces the real httpx error."""
    import httpx

    a, calls, sleeps = _scripted(monkeypatch, [(502, None)])
    with pytest.raises(httpx.HTTPStatusError):
        a.list_inventory("x", None)
    assert len(calls) == 3
    assert sleeps == [5.0, 5.0]


def test_404_is_not_retried(monkeypatch):
    """404 (unknown handle) returns immediately — no retry, no sleep."""
    a, calls, sleeps = _scripted(monkeypatch, [(404, None)])
    with pytest.raises(LookupError):
        a.validate_account("nobody")
    assert len(calls) == 1
    assert sleeps == []


# ------------------------------------------- pure helper edge cases / mapping

def test_clk_to_ms_two_part_and_invalid():
    assert _clk_to_ms("1:59") == 119000
    assert _clk_to_ms("10:00") == 600000
    assert _clk_to_ms(" 2:00 ") == 120000
    assert _clk_to_ms("a:b:c") is None
    assert _clk_to_ms("0:xx:00") is None


def test_retry_delay_s_parses_clamps_and_falls_back():
    assert _retry_delay_s(
        httpx.Response(429, headers={"Retry-After": "7"}), 5.0) == 7.0
    assert _retry_delay_s(
        httpx.Response(429, headers={"Retry-After": "120"}), 5.0) == 60.0
    assert _retry_delay_s(
        httpx.Response(429, headers={"Retry-After": "-5"}), 5.0) == 0.0
    assert _retry_delay_s(
        httpx.Response(429, headers={"Retry-After": "soon"}), 5.0) == 5.0
    assert _retry_delay_s(httpx.Response(429), 5.0) == 5.0


def test_pgn_start_ms_missing_headers_returns_none():
    assert _pgn_start_ms("") is None
    assert _pgn_start_ms('[UTCDate "2026.01.02"]') is None
    assert _pgn_start_ms('[UTCTime "03:04:05"]') is None


def test_parse_moves_empty_pgn_returns_empty():
    assert _parse_moves("") == []


def test_capabilities_and_rate_policy():
    a = ChessComAdapter()
    caps = a.capabilities()
    assert caps == {
        "incremental": False,
        "foreign_evals": False,
        "rules": [Rules.CHESS, Rules.CHESS960],
        "needs_clocks": False,
        "auth_required": False,
    }
    assert a.rate_policy() == {"requests_per_min": 60,
                               "backoff_on_429_s": 30,
                               "polite_sleep_s": 0.75}


@pytest.mark.parametrize("wr,br,expected", [
    ("win", "resigned", GameResult.WHITE),
    ("resigned", "win", GameResult.BLACK),
    ("agreed", "agreed", GameResult.DRAW),
    ("insufficient", "insufficient", GameResult.DRAW),
    ("timeout", "timeout", GameResult.UNKNOWN),
])
def test_archive_result_mapping(adapter, wr, br, expected):
    payload = {"games": [{
        "uuid": "r1", "pgn": '[Termination "Normal"]\n',
        "rules": "chess", "time_class": "blitz",
        "white": {"username": "w", "result": wr},
        "black": {"username": "b", "result": br},
    }]}
    g = adapter.parse_archive(json.dumps(payload).encode())[0]
    assert g.result is expected


@pytest.mark.parametrize("raw,expected", [
    ("ultrashot", TimeClass.ULTRASHOT),
    ("bullet", TimeClass.BULLET),
    ("blitz", TimeClass.BLITZ),
    ("rapid", TimeClass.RAPID),
    ("classical", TimeClass.CLASSICAL),
    ("daily", TimeClass.DAILY),
    ("weird", TimeClass.UNKNOWN),
])
def test_archive_time_class_mapping(adapter, raw, expected):
    payload = {"games": [{
        "uuid": "t1", "pgn": '[Termination "Normal"]\n',
        "rules": "chess", "time_class": raw,
        "white": {"username": "w", "result": "win"},
        "black": {"username": "b", "result": "resigned"},
    }]}
    g = adapter.parse_archive(json.dumps(payload).encode())[0]
    assert g.time_class is expected


def test_archive_pgn_without_termination_header(adapter):
    # chess.com PGNs may omit [Termination]: termination stays None
    payload = {"games": [{
        "uuid": "noterm", "pgn": "",
        "rules": "chess", "time_class": "rapid",
        "white": {"username": "w", "result": "win"},
        "black": {"username": "b", "result": "resigned"},
    }]}
    g = adapter.parse_archive(json.dumps(payload).encode())[0]
    assert g.termination is None


def test_archive_start_and_fen_fallbacks(adapter):
    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    payload = {"games": [{
        "uuid": "f1", "pgn": '[Termination "Normal"]\n',
        "rules": "chess", "time_class": "weird",
        "white": {"username": "w", "result": "resigned"},
        "black": {"username": "b", "result": "win"},
        "start_time": 1700000000, "initial_setup": fen,
    }]}
    g = adapter.parse_archive(json.dumps(payload).encode())[0]
    assert g.rules is Rules.CHESS
    assert g.moves == []
    assert g.time_class is TimeClass.UNKNOWN
    assert g.start_fen == fen
    assert g.start_utc_ms == 1700000000 * 1000
    assert g.end_utc_ms is None
    assert g.result is GameResult.BLACK


def test_archive_custom_start_rules_rejected(adapter):
    payload = {"games": [{
        "uuid": "c1", "pgn": "", "rules": "custom",
        "white": {"username": "a"}, "black": {"username": "b"},
        "start_time": 0, "end_time": 1,
    }]}
    with pytest.raises(UnsupportedGame):
        adapter.parse_archive(json.dumps(payload).encode())


# ---------------------------------------------------- mocked HTTP adapter API

def _fixture_files():
    return {f.stem.replace("archive_", "").replace("_", "/"): f
            for f in sorted(FIXTURES.glob("archive_*.json"))}


def _mock_chesscom(handler):
    return ChessComAdapter(client=httpx.Client(
        transport=httpx.MockTransport(handler), timeout=5.0))


def _patch_sleep(monkeypatch):
    import chessstats.sources.chesscom as cc

    sleeps = []
    monkeypatch.setattr(cc, "time", type("T", (), {
        "sleep": staticmethod(sleeps.append),
        "time": staticmethod(__import__("time").time),
    }))
    return sleeps


def test_validate_account_success_404_and_error(monkeypatch):
    sleeps = _patch_sleep(monkeypatch)
    calls = []

    def handler(request):
        calls.append(str(request.url))
        if request.url.path.endswith("/nobody"):
            return httpx.Response(404, text="absent")
        if request.url.path.endswith("/broken"):
            return httpx.Response(503, text="down")
        return httpx.Response(200, json={"username": "someone"})

    a = _mock_chesscom(handler)
    assert a.validate_account("someone") is None
    assert calls == ["https://api.chess.com/pub/player/someone"]
    with pytest.raises(LookupError):
        a.validate_account("nobody")
    with pytest.raises(httpx.HTTPStatusError):
        a.validate_account("broken")
    assert sleeps == [5.0, 5.0]      # 503 retried twice; 404 did not retry


def test_fetch_stats_normalizes_and_skips_non_stats(monkeypatch):
    _patch_sleep(monkeypatch)
    payload = {
        "chess_blitz": {"last": {"rating": 1200}, "best": {"rating": 1300},
                        "record": {"win": 3, "loss": 2, "draw": 1}},
        "chess_rapid": {"last": {"rating": 900}},
        "chess960_daily": {"last": {"rating": 1000}, "record": {"win": 1}},
        "tactics": {"rating": 1500},   # no 'last' -> skipped
        "lessons": True,               # not a dict -> skipped
    }
    a = _mock_chesscom(lambda req: httpx.Response(200, json=payload))
    assert a.fetch_stats("x") == {
        "blitz": {"rating": 1200, "best": 1300, "games": 6},
        "rapid": {"rating": 900, "best": None, "games": 0},
        "chess960_daily": {"rating": 1000, "best": None, "games": 1},
    }


def test_fetch_stats_propagates_http_errors(monkeypatch):
    sleeps = _patch_sleep(monkeypatch)
    a = _mock_chesscom(lambda req: httpx.Response(500, text="err"))
    with pytest.raises(httpx.HTTPStatusError):
        a.fetch_stats("x")
    assert sleeps == [5.0, 5.0]


def test_fetch_archives_multiple_months_with_polite_sleep(monkeypatch):
    files = _fixture_files()
    sleeps = _patch_sleep(monkeypatch)
    seen = []

    def handler(request):
        seen.append(str(request.url))
        ym = request.url.path.rsplit("/games/", 1)[1]
        return httpx.Response(200, content=files[ym].read_bytes())

    a = _mock_chesscom(handler)
    payloads, games = a.fetch("x", ["2026/11", "2026/10"])
    assert seen == [
        "https://api.chess.com/pub/player/x/games/2026/11",
        "https://api.chess.com/pub/player/x/games/2026/10",
    ]
    assert sleeps == [0.75]
    assert [p.url for p in payloads] == seen
    assert all(p.kind == "archive" and p.source == "chesscom"
               for p in payloads)
    assert len(payloads[0].source_game_ids) == 58
    assert len(payloads[1].source_game_ids) == 46
    assert len(games) == 104
    assert [g.source_game_id for g in games[:58]] == \
        payloads[0].source_game_ids
    assert payloads[0].content == files["2026/11"].read_bytes()
    # no months -> no requests
    assert a.fetch("x", []) == ([], [])


def test_fetch_raises_on_missing_archive(monkeypatch):
    sleeps = _patch_sleep(monkeypatch)
    a = _mock_chesscom(lambda req: httpx.Response(404, text="absent"))
    with pytest.raises(httpx.HTTPStatusError):
        a.fetch("x", ["2026/01"])
    assert sleeps == []              # 404 is not retried


def test_fetch_recent_walks_multiple_months_with_polite_sleep(monkeypatch):
    files = _fixture_files()
    sleeps = _patch_sleep(monkeypatch)

    def handler(request):
        path = request.url.path
        if path.endswith("/games/archives"):
            return httpx.Response(200, json={"archives": [
                f"https://api.chess.com/pub/player/x/games/{ym}"
                for ym in ("2026/10", "2026/11")]})
        ym = path.rsplit("/games/", 1)[1]
        return httpx.Response(200, content=files[ym].read_bytes())

    a = _mock_chesscom(handler)
    payloads, games = a.fetch_recent("x", limit=60)
    assert len(payloads) == 2
    assert sleeps == [0.75]
    assert len(games) == 60
    starts = [g.start_utc_ms for g in games]
    assert starts == sorted(starts, reverse=True)
