"""Ingestor tests: schema apply, position graph, clocks, idempotency,
invalid-game flagging. Uses real fixtures (remylavergne archives)."""
import json
import pathlib

import pytest

from chessstats.core.contracts import RawPayload
from chessstats.db import open_db
from chessstats.ingest import Ingestor
from chessstats.sources.chesscom import ChessComAdapter

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
USERNAME = "remylavergne"


def load_corpus(adapter):
    payloads, games = [], []
    for f in sorted(FIXTURES.glob("archive_*.json")):
        content = f.read_bytes()
        parsed = adapter.parse_archive(content)
        payloads.append(RawPayload(
            kind="archive", url=f"file://{f}", content=content,
            source="chesscom", fetched_utc_ms=0,
            source_game_ids=[g.source_game_id for g in parsed]))
        games.extend(parsed)
    return payloads, games


@pytest.fixture(scope="module")
def db(tmp_path_factory):
    return open_db(tmp_path_factory.mktemp("ingest") / "t.db")


@pytest.fixture(scope="module")
def adapter():
    return ChessComAdapter()


@pytest.fixture(scope="module")
def ingested(db, adapter):
    payloads, games = load_corpus(adapter)
    res = Ingestor(db, USERNAME).ingest(payloads, games)
    return db, res


def test_schema_apply_creates_v1(db):
    assert db.execute("SELECT MAX(version) FROM schema_version").fetchone()[0] == 1


def test_full_corpus_counts(ingested):
    db, res = ingested
    assert res.payloads_new == 13
    assert res.games_new == 524            # everything except the chess960 game
    assert res.games_invalid == 1          # chess960: not replayable -> flagged
    assert db.execute("SELECT COUNT(*) c FROM game").fetchone()["c"] == 525
    assert db.execute(
        "SELECT COUNT(*) c FROM player WHERE kind='self'").fetchone()["c"] == 1
    assert db.execute(
        "SELECT COUNT(*) c FROM player WHERE kind='opponent'").fetchone()["c"] > 100


def test_position_graph_dedups(ingested):
    db, res = ingested
    n_moves = db.execute("SELECT COUNT(*) c FROM move").fetchone()["c"]
    n_pos = db.execute("SELECT COUNT(*) c FROM position").fetchone()["c"]
    assert n_moves > 30_000
    start = db.execute(
        "SELECT COUNT(*) n FROM move m JOIN position p ON m.played_position_id=p.id "
        "WHERE m.ply=0 GROUP BY p.id ORDER BY n DESC LIMIT 1").fetchone()
    assert start["n"] > 400                # shared start collapses to one row
    assert n_pos < n_moves                 # opening dedup bites
    bad = db.execute(
        "SELECT COUNT(*) c FROM move m LEFT JOIN position p "
        "ON p.id=m.played_position_id WHERE p.id IS NULL").fetchone()["c"]
    assert bad == 0
    assert res.positions_new < n_moves     # dedup happened during ingest


def test_move_geometry_and_clocks(ingested):
    db, _ = ingested
    first_uuid = next(g["uuid"] for g in
                      json.load(open(FIXTURES / "archive_2026_06.json"))["games"]
                      if g["time_control"] == "600")
    m = db.execute(
        "SELECT m.* FROM move m JOIN game g ON g.id=m.game_id "
        "WHERE g.source_game_id=? AND m.ply=0", (first_uuid,)).fetchone()
    assert m["san"] == "e4" and m["uci"] == "e2e4"
    assert m["from_sq"] == "e2" and m["to_sq"] == "e4" and m["piece"] == "p"
    assert m["clock_ms"] == 599800         # D-9 clock fidelity, ms after move
    for field, lo in (("is_castle", 50), ("is_capture", 500), ("gave_check", 100)):
        n = db.execute(f"SELECT COUNT(*) c FROM move WHERE {field}=1").fetchone()["c"]
        assert n > lo, field


def test_idempotent_second_ingest(ingested, adapter):
    """MVP DoD #1: re-ingesting identical payloads writes nothing."""
    db, _ = ingested
    before = db.execute(
        "SELECT (SELECT COUNT(*) FROM game) g,"
        "(SELECT COUNT(*) FROM move) m,"
        "(SELECT COUNT(*) FROM position) p,"
        "(SELECT COUNT(*) FROM raw_payload) r").fetchone()
    payloads, games = load_corpus(adapter)
    res2 = Ingestor(db, USERNAME).ingest(payloads, games)
    after = db.execute(
        "SELECT (SELECT COUNT(*) FROM game) g,"
        "(SELECT COUNT(*) FROM move) m,"
        "(SELECT COUNT(*) FROM position) p,"
        "(SELECT COUNT(*) FROM raw_payload) r").fetchone()
    assert dict(before) == dict(after)
    assert res2.payloads_new == 0
    assert res2.games_new == 0
    assert res2.games_skipped == 525
    assert res2.moves_new == 0


def test_game_payload_link(ingested):
    db, _ = ingested
    linked = db.execute("SELECT COUNT(DISTINCT game_id) c FROM game_payload").fetchone()["c"]
    assert linked == 524                   # flagged 960 game not linked


def test_invalid_game_flagged(ingested):
    db, res = ingested
    assert res.games_invalid == 1
    row = db.execute(
        "SELECT source, source_extra e FROM game WHERE source_extra LIKE '%ingest_error%'"
    ).fetchone()
    assert row["source"] == "chesscom"
    assert "rules=chess960" in row["e"]    # explicit, never silent


def test_zero_move_games_stored(ingested):
    """The 2 pre-first-move resignations: valid games with moves_ply=0."""
    db, _ = ingested
    rows = db.execute(
        "SELECT moves_ply, result FROM game WHERE moves_ply=0").fetchall()
    assert len(rows) == 2
    assert all(r["result"] in ("white", "black") for r in rows)


def test_time_class_distribution(ingested):
    db, _ = ingested
    dist = {r["time_class"]: r["c"] for r in db.execute(
        "SELECT time_class, COUNT(*) c FROM game GROUP BY time_class")}
    assert dist["rapid"] + dist["blitz"] + dist["daily"] == 525
    assert dist["blitz"] >= 1              # the 960 game is blitz
