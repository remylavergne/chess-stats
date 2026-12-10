"""Lichess adapter tests: offline fixture stream (real exported games),
pure parse_pgn_game unit checks, and ingest into a linked two-site session.
No network: the adapter's parser takes the fixture blocks directly."""
import datetime
import pathlib
import time

import pytest

from chessstats.core.contracts import RawPayload, Rules, TimeClass, GameResult
from chessstats.db import open_db, session_for
from chessstats.ingest import Ingestor
from chessstats.sources.lichess import LichessAdapter, UnsupportedGame, _split_stream
from chessstats.core.contracts import CanonicalMove, Clock
from chessstats.sources.lichess import _end_utc_ms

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
