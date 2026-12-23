"""Lichess adapter tests: offline fixture stream (real exported games),
pure parse_pgn_game unit checks, and ingest into a linked two-site session.
No network: the adapter's parser takes the fixture blocks directly."""
import datetime
import pathlib
import time

import httpx
import pytest

from chessstats.core.contracts import RawPayload, Rules, TimeClass, GameResult
from chessstats.db import open_db, session_for
from chessstats.ingest import Ingestor
import chessstats.sources.lichess as lich_mod
from chessstats.sources.lichess import (
    LichessAdapter,
    UnsupportedGame,
    _end_utc_ms,
    _header,
    _rated,
    _rating,
    _split_stream,
    _time_class,
)
from chessstats.core.contracts import CanonicalMove, Clock

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"


@pytest.fixture(scope="module")
def adapter():
    return LichessAdapter()


@pytest.fixture(scope="module")
def games(adapter):
    text = (FIXTURES / "lichess_stream.pgn").read_text()
    blocks = _split_stream(text)
    assert len(blocks) == 4               # header/movetext split stays whole
    return [adapter.parse_pgn_game(b) for b in blocks]


def by_id(games, gid):
    return next(g for g in games if g.source_game_id == gid)


def test_rated_blitz_game(games):
    g = by_id(games, "fR6uuB0q")
    assert g.rules is Rules.CHESS
    assert g.time_class is TimeClass.BLITZ        # 300 + 30*3 = 390 s
    assert g.time_control == "300+3"
    assert g.rated is True                        # RatingDiff headers present
    assert g.result is GameResult.WHITE
    assert g.termination == "Normal"
    start = datetime.datetime(2026, 12, 3, 21, 51, 30,
                              tzinfo=datetime.timezone.utc).timestamp() * 1000
    assert g.start_utc_ms == int(start)
    assert g.white.username == "thibault" and g.white.rating == 1742
    assert g.black.username == "Ludi_KZ" and g.black.rating == 1649
    assert g.moves and g.moves[0].san == "e4"
    assert g.moves[0].clock.remaining_ms == 300_000   # [%clk 0:05:00]
    # end = start + both clocks' consumed time (exact for base+inc live games)
    assert g.end_utc_ms is not None and g.end_utc_ms > g.start_utc_ms
    assert g.source_extra["url"] == "https://lichess.org/fR6uuB0q"


def test_from_position_and_ratings(games):
    g = by_id(games, "6gxJT6jm")
    assert g.rules is Rules.CHESS                 # From Position is chess
    assert g.start_fen.startswith("rnbqkb2/pppppp1P/")   # [FEN] header wins
    assert g.time_class is TimeClass.RAPID        # 600+0
    assert g.rated is False                       # Event: casual
    assert g.result is GameResult.BLACK
    assert g.black.rating is None                 # BlackElo "?" -> None
    assert g.end_utc_ms is None                   # no clocks in export


def test_correspondence_is_daily(games):
    g = by_id(games, "my1hdwB0")
    assert g.time_class is TimeClass.DAILY        # TimeControl "-" + Event
    assert g.time_control is None
    assert g.rated is False
    assert g.start_fen.startswith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/QQQQKQQQ")


def test_variant_flags_unsupported_or_unreplayable(adapter, games):
    g = by_id(games, "VwZJhurC")
    assert g.rules is Rules.THREE_CHECK           # mapped, ingest flags it
    with pytest.raises(UnsupportedGame):
        adapter.parse_pgn_game(
            '[GameId "abc12345"]\n[Variant "Crazyhouse"]\n'
            '[UTCDate "2026.01.01"]\n[UTCTime "00:00:00"]\n\n')
    with pytest.raises(UnsupportedGame):
        adapter.parse_pgn_game('[Variant "Standard"]\n\n1. e4 e5 *')


def test_ingest_into_linked_session(adapter, tmp_path):
    """chess.com self player is canonical; the lichess account row points at
    it (as /sessions linking does) -> lichess games attach to the SAME self
    player, one library, one self row."""
    db = open_db(tmp_path / "two-site.db")
    cc = adapter  # only used for lichess parsing; chesscom rows come raw
    # bootstrap: one chesscom game via a hand-made payload
    from chessstats.sources.chesscom import ChessComAdapter
    arc = sorted(FIXTURES.glob("archive_*.json"))[0]
    content = arc.read_bytes()
    parsed = ChessComAdapter().parse_archive(content)
    payloads = [RawPayload(kind="archive", url=f"file://{arc}", content=content,
                           source="chesscom", fetched_utc_ms=0,
                           source_game_ids=[g.source_game_id for g in parsed])]
    r1 = Ingestor(db, {"chesscom": "remylavergne",
                       "lichess": "thibault"}).ingest(payloads, parsed)
    assert r1.games_new > 0
    sess = session_for(db, "remylavergne")
    assert sess and sess["names"] == {"chesscom": "remylavergne"}
    # link a lichess handle the way POST /sessions does
    db.execute(
        """INSERT INTO account(source, username, self_player_id, added_utc)
           VALUES ('lichess','thibault',?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))""",
        (sess["self_player_id"],))
    db.commit()

    text = (FIXTURES / "lichess_stream.pgn").read_text()
    blocks = _split_stream(text)
    lgames = []
    for b in blocks:
        try:
            lgames.append(cc.parse_pgn_game(b))
        except UnsupportedGame:
            pytest.fail("fixture game rejected at parse time")
    lp = [RawPayload(kind="pgn", url="file://fixture", content=text.encode(),
                     source="lichess", fetched_utc_ms=int(time.time() * 1000),
                     source_game_ids=[g.source_game_id for g in lgames])]
    r2 = Ingestor(db, {"chesscom": "remylavergne",
                       "lichess": "thibault"}).ingest(lp, lgames)
    assert r2.games_new == 3          # blitz + rapid-from-pos + correspondence
    assert r2.games_invalid == 1      # three-check: flagged, not silent
    assert db.execute(
        "SELECT COUNT(*) c FROM game WHERE source='lichess'").fetchone()["c"] == 4

    # single canonical self player across BOTH sites
    assert db.execute(
        "SELECT COUNT(*) c FROM player WHERE kind='self'").fetchone()["c"] == 1
    rows = db.execute(
        """SELECT DISTINCT gp.player_id FROM game_player gp
           JOIN game g ON g.id=gp.game_id
           JOIN player p ON p.id=gp.player_id
           WHERE p.kind='self'""").fetchall()
    assert [r["player_id"] for r in rows] == [sess["self_player_id"]]
    sess2 = session_for(db, "thibault")
    assert sess2["self_player_id"] == sess["self_player_id"]
    assert sess2["names"] == {"chesscom": "remylavergne", "lichess": "thibault"}

    # opponent player from the fixture, source-tagged
    op = db.execute(
        "SELECT id, source FROM player WHERE source_username='Ludi_KZ'").fetchone()
    assert op and op["source"] == "lichess"

    # flagged variant game carries its reason
    bad = db.execute(
        """SELECT source_extra e FROM game
           WHERE source_extra LIKE '%ingest_error%' AND source='lichess'"""
    ).fetchone()
    assert "rules=3check not replayable" in bad["e"]

    # idempotent: re-ingesting the same stream writes nothing
    r3 = Ingestor(db, {"chesscom": "remylavergne",
                       "lichess": "thibault"}).ingest(lp, lgames)
    assert r3.games_new == 0 and r3.payloads_new == 0


def test_handle_case_mismatch_stays_self(adapter, tmp_path):
    """Regression (real bug): lichess signs a handle however it capitalizes it
    — linking "faakhy" but the PGN says "Faakhy" must NOT file the user's own
    games under an opponent row."""
    db = open_db(tmp_path / "case.db")
    text = (FIXTURES / "lichess_stream.pgn").read_text()   # PGN spells "thibault"
    games = []
    for b in _split_stream(text):
        try:
            games.append(adapter.parse_pgn_game(b))
        except UnsupportedGame:
            pass
    import dataclasses
    games[0] = dataclasses.replace(
        games[0], black=dataclasses.replace(games[0].black, username="Thibault"))
    lp = [RawPayload(kind="pgn", url="file://fixture", content=text.encode(),
                     source="lichess", fetched_utc_ms=0,
                     source_game_ids=[g.source_game_id for g in games])]
    r = Ingestor(db, {"lichess": "thibault"}).ingest(lp, games)
    assert r.games_new == 3
    selfs = db.execute(
        "SELECT id, source_username FROM player WHERE kind='self'").fetchall()
    assert len(selfs) == 1, [tuple(s) for s in selfs]
    assert selfs[0]["source_username"] == "thibault"
    # every self-side game_player row is the canonical one; "Thibault" is not
    # a second player
    assert db.execute(
        "SELECT COUNT(*) c FROM player WHERE source_username='Thibault'"
    ).fetchone()["c"] == 0
    mine = db.execute(
        """SELECT COUNT(DISTINCT gp.player_id) c FROM game_player gp
           JOIN game g ON g.id=gp.game_id JOIN player p ON p.id=gp.player_id
           WHERE g.source='lichess' AND p.kind='self'""").fetchone()
    assert mine["c"] == 1


def _mv(ply: int, rem_ms):
    """Minimal move for _end_utc_ms unit checks (clock None => no clock)."""
    return CanonicalMove(ply=ply, san="e4", uci="e2e4", from_sq="e2",
                         to_sq="e4", piece="p",
                         clock=None if rem_ms is None
                         else Clock(remaining_ms=rem_ms))


def test_end_utc_uses_final_clock_per_side():
    """Regression: per-ply cumulative used-time was summed instead of each
    side's final used-time (real lichess spans inflated up to 56x)."""
    moves = [_mv(0, 590_000), _mv(1, 600_000), _mv(2, 580_000),
             _mv(3, 550_000)]
    # white's last ply ends 20s used, black's 50s (not 30s+50s cumulative)
    assert _end_utc_ms(1_000_000, "600+0", moves) == 1_000_000 + 70_000


def test_end_utc_uses_real_increment():
    """Regression: the increment was multiplied by 30 (a pace-classification
    convention that belongs in _time_class) leaking into clock math."""
    moves = [_mv(4, 605_000), _mv(5, 600_000)]
    # both on their 3rd move (k=2): available 600s + 2*5s = 610s
    assert _end_utc_ms(0, "600+5", moves) == 15_000


def test_end_utc_black_first_move_index():
    """Regression: black's move index was off by one (ply 1 -> k=0)."""
    assert _end_utc_ms(0, "600+5", [_mv(1, 595_000)]) == 5_000


def test_end_utc_none_when_clocks_missing():
    assert _end_utc_ms(0, "600+0", [_mv(0, 600_000), _mv(1, None)]) is None
    assert _end_utc_ms(0, "600+0", []) is None
    assert _end_utc_ms(0, "-", [_mv(0, 600_000)]) is None
    assert _end_utc_ms(0, None, [_mv(0, 600_000)]) is None


def test_end_utc_none_for_non_base_inc_time_control():
    assert _end_utc_ms(0, "40/5400", [_mv(0, 600_000)]) is None


# ------------------------------------------------------- pure header helpers

@pytest.mark.parametrize("raw,expected", [
    (None, None),
    ("", None),
    ("?", None),
    ("1742", 1742),
    ("not-a-number", None),
])
def test_rating(raw, expected):
    assert _rating(raw) == expected


@pytest.mark.parametrize("tc,event,expected", [
    ("5+0", "", TimeClass.ULTRASHOT),
    ("3+0", "", TimeClass.ULTRASHOT),
    ("120+0", "", TimeClass.BULLET),
    ("300+0", "", TimeClass.BLITZ),
    ("300+3", "", TimeClass.BLITZ),
    ("600+0", "", TimeClass.RAPID),
    ("3200+0", "", TimeClass.CLASSICAL),
    ("180+0", "", TimeClass.BLITZ),        # < 600
    ("40/5400", "", TimeClass.UNKNOWN),
    (None, "", TimeClass.UNKNOWN),
    ("-", "Correspondence game", TimeClass.DAILY),
    ("-", "rated blitz game", TimeClass.UNKNOWN),
])
def test_time_class_buckets(tc, event, expected):
    assert _time_class(tc, event) is expected


def test_rated_falls_back_to_event_and_unknown():
    assert _rated("", "rated blitz game") is True
    assert _rated("", "casual blitz game") is False
    assert _rated("", "") is None
    # an explicit rating diff always wins over a "casual" event label
    assert _rated('[WhiteRatingDiff "+3"]', "casual game") is True


def test_header_missing_returns_none():
    assert _header("", "id") is None
    assert _header('[WhiteTitle "GM"]', "wtitle") == "GM"


def test_split_stream_skips_blank_chunks_and_orphan_movetext():
    assert _split_stream("") == []
    assert _split_stream("\n\n  \t\n") == []
    assert _split_stream("1. e4 e5 *") == []
    assert _split_stream("  [GameId \"a\"]\n\n1. e4 *  \n\n\n") == [
        '[GameId "a"]\n\n1. e4 *']


def test_parse_site_id_draw_and_classical_class(adapter):
    pgn = ('[Event "rated blitz game"]\n'
           '[Site "https://lichess.org/Ab12Cd34"]\n'
           '[Result "1/2-1/2"]\n'
           '[White "a"]\n[Black "b"]\n'
           '[UTCDate "2026.01.02"]\n[UTCTime "03:04:05"]\n'
           '[TimeControl "3200+0"]\n'
           '[Termination "Normal"]\n'
           '\n1. e4 e5 1/2-1/2')
    g = adapter.parse_pgn_game(pgn)
    assert g.source_game_id == "Ab12Cd34"
    assert g.rules is Rules.CHESS
    assert g.result is GameResult.DRAW
    assert g.time_class is TimeClass.CLASSICAL
    assert g.rated is True
    assert g.white.rating is None and g.black.rating is None
    assert g.start_fen.startswith("rnbqkbnr/pppppppp")


def test_parse_rejects_missing_timestamps(adapter):
    with pytest.raises(UnsupportedGame):
        adapter.parse_pgn_game(
            '[GameId "abc12345"]\n[Variant "Standard"]\n\n1. e4 *')


def test_parse_without_termination_header_yields_none(adapter):
    # a minimal export game has no [Termination] header: must not crash
    pgn = ('[Site "https://lichess.org/Ab12Cd34"]\n'
           '[Result "*"]\n[White "a"]\n[Black "b"]\n'
           '[UTCDate "2026.01.02"]\n[UTCTime "03:04:05"]\n'
           '[TimeControl "600+0"]\n'
           '\n1. e4 *')
    g = adapter.parse_pgn_game(pgn)
    assert g.source_game_id == "Ab12Cd34"
    assert g.termination is None


# --------------------------------------------------- mocked HTTP adapter API

_STREAM = (FIXTURES / "lichess_stream.pgn").read_text()
_UNSUPPORTED_BLOCK = (
    '[Event "rated crazyhouse game"]\n'
    '[Site "https://lichess.org/game/crazy123"]\n'
    '[Result "1-0"]\n'
    '[GameId "crazy123"]\n'
    '[UTCDate "2026.01.02"]\n[UTCTime "03:04:05"]\n'
    '[Variant "Crazyhouse"]\n[TimeControl "60+0"]\n'
    '\n1. e4 e5 *'
)
_STREAM_WITH_UNSUPPORTED = _STREAM.rstrip() + "\n\n" + _UNSUPPORTED_BLOCK


def _mock_adapter(handler):
    return LichessAdapter(client=httpx.Client(
        transport=httpx.MockTransport(handler), timeout=5.0))


def _freeze_sleep(monkeypatch):
    sleeps = []
    monkeypatch.setattr(lich_mod, "time", type("T", (), {
        "sleep": staticmethod(sleeps.append),
        "time": staticmethod(time.time),
    }))
    return sleeps


def test_capabilities_and_rate_policy():
    a = LichessAdapter()
    caps = a.capabilities()
    assert caps["incremental"] is True
    assert caps["rules"] == [Rules.CHESS]
    assert caps["foreign_evals"] is False
    assert caps["needs_clocks"] is False
    assert caps["auth_required"] is False
    assert a.rate_policy() == {"requests_per_min": 60,
                               "backoff_on_429_s": 30,
                               "polite_sleep_s": 1.0}


def test_validate_account_success_404_and_500():
    seen = []

    def handler(request):
        seen.append(request)
        if request.url.path.endswith("/nobody"):
            return httpx.Response(404, text="absent")
        if request.url.path.endswith("/broken"):
            return httpx.Response(503, text="down")
        return httpx.Response(200, json={"username": "thibault"})

    a = _mock_adapter(handler)
    assert a.validate_account("thibault") is None
    assert seen[0].headers["user-agent"].startswith("chess-stats/")
    with pytest.raises(LookupError):
        a.validate_account("nobody")
    with pytest.raises(httpx.HTTPStatusError):
        a.validate_account("broken")


def test_list_inventory_created_at_watermark():
    a = _mock_adapter(
        lambda req: httpx.Response(200, json={"createdAt": 1700000000000}))
    inv = a.list_inventory("thibault", None)
    assert len(inv) == 1
    assert inv[0].source_game_id == "1700000000000"
    assert inv[0].last_modified_utc_ms == 0
    with pytest.raises(httpx.HTTPStatusError):
        _mock_adapter(
            lambda req: httpx.Response(500)).list_inventory("x", None)


def test_fetch_perfs_normalizes_and_drops_non_game_perfs():
    payload = {"perfs": {
        "blitz": {"rating": 1800, "games": 42},
        "bullet": {"rating": 1700},
        "classical": {"games": 0},
        "puzzle": {"rating": 2000, "games": 9},
        "weird": "not-a-dict",
    }}
    a = _mock_adapter(lambda req: httpx.Response(200, json=payload))
    perfs = a.fetch_perfs("thibault")
    assert perfs == {
        "blitz": {"rating": 1800, "best": None, "games": 42},
        "bullet": {"rating": 1700, "best": None, "games": 0},
        "classical": {"rating": None, "best": None, "games": 0},
    }
    assert "puzzle" not in perfs and "weird" not in perfs
    assert _mock_adapter(
        lambda req: httpx.Response(200, json={"perfs": None})
    ).fetch_perfs("x") == {}
    with pytest.raises(httpx.HTTPStatusError):
        _mock_adapter(
            lambda req: httpx.Response(404)).fetch_perfs("x")


def test_fetch_streams_pgn_with_since_and_polite_sleep(monkeypatch):
    seen = []
    sleeps = _freeze_sleep(monkeypatch)

    def handler(request):
        seen.append(request)
        return httpx.Response(200, content=_STREAM_WITH_UNSUPPORTED.encode())

    a = _mock_adapter(handler)
    payloads, games = a.fetch("thibault", ["1000", "2000"])
    assert sleeps == [1.0]
    assert [r.url.params["since"] for r in seen] == ["1000", "2000"]
    assert all(r.url.params["clocks"] == "true" and
               r.url.params["opening"] == "false" for r in seen)
    assert all(r.headers["accept"] == "application/x-chess-pgn" for r in seen)
    expected_ids = ["fR6uuB0q", "6gxJT6jm", "my1hdwB0", "VwZJhurC"]
    assert [g.source_game_id for g in games] == expected_ids * 2
    assert len(payloads) == 2
    assert payloads[0].kind == "pgn" and payloads[0].source == "lichess"
    assert payloads[0].url == (
        "https://lichess.org/api/games/user/thibault?since=1000")
    assert payloads[1].url == (
        "https://lichess.org/api/games/user/thibault?since=2000")
    assert payloads[0].source_game_ids == expected_ids
    assert payloads[0].content == _STREAM_WITH_UNSUPPORTED.encode()
    # no watermarks -> no requests at all
    assert a.fetch("thibault", []) == ([], [])


def test_fetch_recent_uses_max_param_and_skips_unsupported():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, content=_STREAM_WITH_UNSUPPORTED.encode())

    a = _mock_adapter(handler)
    payloads, games = a.fetch_recent("thibault", limit=5)
    assert len(seen) == 1
    assert seen[0].url.params["max"] == "5"
    assert seen[0].url.params["clocks"] == "true"
    assert seen[0].url.params["opening"] == "false"
    assert [g.source_game_id for g in games] == [
        "fR6uuB0q", "6gxJT6jm", "my1hdwB0", "VwZJhurC"]
    assert len(payloads) == 1
    assert payloads[0].url == (
        "https://lichess.org/api/games/user/thibault?max=5")
    assert payloads[0].source_game_ids == [
        "fR6uuB0q", "6gxJT6jm", "my1hdwB0", "VwZJhurC"]
    assert payloads[0].content == _STREAM_WITH_UNSUPPORTED.encode()


def test_get_text_retries_once_on_429_then_succeeds(monkeypatch):
    calls = {"n": 0}
    sleeps = _freeze_sleep(monkeypatch)

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, text="slow down")
        return httpx.Response(200, content=_STREAM.encode())

    a = _mock_adapter(handler)
    payloads, games = a.fetch_recent("thibault", limit=2)
    assert calls["n"] == 2
    assert sleeps == [30]
    assert len(games) == 4
    assert len(payloads) == 1


def test_get_text_raises_after_second_429(monkeypatch):
    calls = {"n": 0}
    sleeps = _freeze_sleep(monkeypatch)

    def handler(request):
        calls["n"] += 1
        return httpx.Response(429, text="still throttled")

    with pytest.raises(httpx.HTTPStatusError):
        _mock_adapter(handler).fetch_recent("thibault")
    assert calls["n"] == 2
    assert sleeps == [30]


@pytest.mark.parametrize("status", [404, 500])
def test_get_text_does_not_retry_other_errors(monkeypatch, status):
    calls = {"n": 0}
    sleeps = _freeze_sleep(monkeypatch)

    def handler(request):
        calls["n"] += 1
        return httpx.Response(status, text="err")

    with pytest.raises(httpx.HTTPStatusError):
        _mock_adapter(handler).fetch_recent("thibault")
    assert calls["n"] == 1
    assert sleeps == []
