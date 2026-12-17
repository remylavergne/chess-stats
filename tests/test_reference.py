"""Reference-sample tests: header filter, sampler quotas, reference ingest
mode (is_reference + self-handle exclusion), and the per-band pool summary."""
import pytest

from chessstats import fairplay, reference
from chessstats.core.contracts import RawPayload
from chessstats.db import open_db
from chessstats.ingest import Ingestor
from chessstats.sources.lichess import LichessAdapter


def _block(gid="g1", wr=450, br=470, tc="600+0",
           event="Rated Rapid tournament", *, white="alice", black="bob",
           title=None, setup=False, variant=None, clock=True):
    headers = [
        f'[Event "{event}"]',
        f'[Site "https://lichess.org/{gid}"]',
        '[Date "2026.11.01"]',
        '[Round "-"]',
        f'[White "{white}"]',
        f'[Black "{black}"]',
        '[Result "1-0"]',
        '[UTCDate "2026.11.01"]',
        '[UTCTime "00:00:05"]',
        f'[WhiteElo "{wr}"]',
        f'[BlackElo "{br}"]',
        f'[TimeControl "{tc}"]',
        '[Termination "Normal"]',
    ]
    if title:
        headers.append(f'[WhiteTitle "{title}"]')
    if setup:
        headers.append('[SetUp "1"]')
    if variant:
        headers.append(f'[Variant "{variant}"]')
    movetext = ("1. e4 { [%clk 0:10:00] } e5 { [%clk 0:10:00] } "
                "2. Nf3 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] } 1-0"
                if clock else "1. e4 e5 2. Nf3 Nc6 1-0")
    return "\n".join(headers) + "\n\n" + movetext + "\n"


def test_band_index_boundaries():
    assert reference.band_index(399) is None
    assert reference.band_index(None) is None
    assert reference.band_index(400) == 0
    assert reference.band_index(599) == 0
    assert reference.band_index(600) == 1
    assert reference.band_index(2399) == len(reference.BANDS) - 2
    assert reference.band_index(2400) == len(reference.BANDS) - 1
    assert reference.band_index(3200) == len(reference.BANDS) - 1


def test_iter_blocks_reassembles_stream():
    txt = _block("g1") + "\n" + _block("g2", wr=1500, br=1520)
    blocks = list(reference.iter_blocks(txt.splitlines(keepends=True)))
    assert len(blocks) == 2
    assert "[Site \"https://lichess.org/g1\"]" in blocks[0]
    assert "Nf3" in blocks[0]
    assert "[Site \"https://lichess.org/g2\"]" in blocks[1]


def test_game_meta_filters_ineligible_games():
    ok = reference.game_meta(_block())
    assert ok is not None
    assert ok["cls"] == "slow" and 0 in ok["bands"]
    # bots, custom start, non-standard variants, clockless games, self handles
    assert reference.game_meta(_block(title="BOT")) is None
    assert reference.game_meta(_block(setup=True)) is None
    assert reference.game_meta(_block(variant="Chess960")) is None
    assert reference.game_meta(_block(clock=False)) is None
    # a session self handle is excluded (case-insensitively); a stranger
    # with that name is not (no handles given -> nothing to match)
    assert reference.game_meta(_block(white="Me")) is not None
    assert reference.game_meta(_block(white="Me"), {"me"}) is None
    # bullet and daily are excluded (different clock dynamics)
    assert reference.game_meta(_block(tc="60+0", event="Rated Bullet")) is None
    assert reference.game_meta(_block(tc="-", event="Rated Correspondence")) is None
    # out-of-range ratings are not sampled
    assert reference.game_meta(_block(wr=300, br=320)) is None
    # blitz is the fast stratum
    assert reference.game_meta(_block(tc="300+0", event="Rated Blitz"))["cls"] == "fast"


def test_sampler_quotas_and_stratification():
    s = reference.Sampler(per_band=4)       # slow quota 2, fast top-up 2
    # band 400-599: 3 rapid (2 kept) + 3 blitz
    for i in range(3):
        s.offer(_block(f"r{i}", 450, 470, "600+0"))
    for i in range(3):
        s.offer(_block(f"b{i}", 450, 470, "300+0", event="Rated Blitz"))
    picked = s.selected()
    assert len(picked) == 4                 # 2 slow + 2 fast for the band
    slow = [p for p in picked if '[TimeControl "600+0"]' in p]
    fast = [p for p in picked if '[TimeControl "300+0"]' in p]
    assert len(slow) == 2 and len(fast) == 2

    # a band that cannot fill its slow quota is topped up with blitz
    s2 = reference.Sampler(per_band=4)
    for i in range(4):
        s2.offer(_block(f"f{i}", 650, 660, "300+0", event="Rated Blitz"))
    assert len(s2.selected()) == 4

    # one game with players in two bands counts for both, deduped
    s3 = reference.Sampler(per_band=2)
    s3.offer(_block("x", 450, 1250, "600+0"))
    assert len(s3.selected()) == 1
    counts = {b["lo"]: b["selected"] for b in s3.band_counts()}
    assert counts[400] == 1 and counts[1200] == 1


def test_reference_mode_ingest_sets_flag_and_skips_self(tmp_path):
    db = open_db(tmp_path / "ref.db")
    try:
        a = LichessAdapter()
        g = a.parse_pgn_game(_block("g1", 450, 1250))
        res = Ingestor(db, {"chesscom": "me"}, reference=True).ingest([], [g])
        assert res.games_new == 1
        row = db.execute("SELECT id, is_reference FROM game WHERE source_game_id='g1'"
                         ).fetchone()
        assert row["is_reference"] == 1
        # both players are opponent rows; no self player was created
        kinds = {r["kind"] for r in db.execute(
            """SELECT p.kind FROM game_player gp JOIN player p ON p.id=gp.player_id
               WHERE gp.game_id=?""", (row["id"],))}
        assert kinds == {"opponent"}
        assert db.execute("SELECT COUNT(*) c FROM player WHERE kind='self'"
                          ).fetchone()["c"] == 0

        # a game involving the session handle is skipped, never stored
        g2 = a.parse_pgn_game(_block("g2", 450, 470, white="me"))
        res2 = Ingestor(db, {"chesscom": "me"}, reference=True).ingest([], [g2])
        assert res2.games_new == 0 and res2.games_skipped == 1
        assert db.execute("SELECT 1 FROM game WHERE source_game_id='g2'"
                          ).fetchone() is None
    finally:
        db.close()


def test_pool_bands_counts_library_and_reference(tmp_path):
    db = open_db(tmp_path / "pool.db")
    try:
        a = LichessAdapter()
        # one library game (450 / 1250) + one reference game (1400 / 2400)
        # + one third-party subject-check game (700 / 900) that must NOT
        # enter the pool
        lib = a.parse_pgn_game(_block("l1", 450, 1250))
        ref = a.parse_pgn_game(_block("l2", 1400, 2400))
        sub = a.parse_pgn_game(_block("s1", 700, 900,
                                      white="carol", black="dave"))
        Ingestor(db, {"lichess": "alice"}).ingest([], [lib])
        Ingestor(db, {}, reference=True).ingest([], [ref])
        Ingestor(db, {}, subject="carol").ingest([], [sub])
        # label policy + eval run + a move_label on every move of the games
        db.execute("INSERT INTO label_policy(name,definition,definition_hash,"
                   "created_utc) VALUES ('chesscom_like_v2','{}','h1',0)")
        pol = db.execute("SELECT id FROM label_policy").fetchone()["id"]
        db.execute("INSERT INTO eval_run(provider,engine_name,engine_version,params,"
                   "params_hash,started_utc,status) VALUES "
                   "('stockfish','sf','sf','{}','ph',0,'complete')")
        run = db.execute("SELECT id FROM eval_run").fetchone()["id"]
        for m in db.execute("SELECT id FROM move"):
            db.execute("INSERT INTO move_label(move_id,eval_run_id,policy_id,label,"
                       "cp_loss,wc_before,wc_after,wc_loss) VALUES (?,?,?,?,?,?,?,?)",
                       (m["id"], run, pol, "good", 0.0, 0.5, 0.5, 0.0))
        db.commit()
        pool = reference.pool_bands(db)
        assert pool["games"] == 2
        assert pool["reference_games"] == 1
        assert pool["slots"] == 4
        assert pool["reference_slots"] == 2
        bands = {b["lo"]: (b["slots"], b["reference_slots"]) for b in pool["bands"]}
        assert bands[400] == (1, 0)         # library 450
        assert bands[600] == (0, 0)         # subject game 700 excluded
        assert bands[1200] == (1, 0)        # library 1250
        assert bands[1400] == (1, 1)        # reference 1400
        assert bands[2400] == (1, 1)        # reference 2400 -> top band
    finally:
        db.close()


def test_fairplay_slots_exclude_subject_games(tmp_path):
    db = open_db(tmp_path / "slots.db")
    try:
        a = LichessAdapter()
        lib = a.parse_pgn_game(_block("l1", 450, 1250))
        ref = a.parse_pgn_game(_block("l2", 1400, 2400))
        sub = a.parse_pgn_game(_block("s1", 700, 900,
                                      white="carol", black="dave"))
        Ingestor(db, {"lichess": "alice"}).ingest([], [lib])
        Ingestor(db, {}, reference=True).ingest([], [ref])
        Ingestor(db, {}, subject="carol").ingest([], [sub])
        db.execute("INSERT INTO label_policy(name,definition,definition_hash,"
                   "created_utc) VALUES ('chesscom_like_v2','{}','h1',0)")
        pol = db.execute("SELECT id FROM label_policy").fetchone()["id"]
        db.execute("INSERT INTO eval_run(provider,engine_name,engine_version,params,"
                   "params_hash,started_utc,status) VALUES "
                   "('stockfish','sf','sf','{}','ph',0,'complete')")
        run = db.execute("SELECT id FROM eval_run").fetchone()["id"]
        for m in db.execute("SELECT id FROM move"):
            db.execute("INSERT INTO move_label(move_id,eval_run_id,policy_id,label,"
                       "cp_loss,wc_before,wc_after,wc_loss) VALUES (?,?,?,?,?,?,?,?)",
                       (m["id"], run, pol, "good", 0.0, 0.5, 0.5, 0.0))
        db.commit()
        slots = fairplay._slots(db, "chesscom_like_v2")
        gids = {gid for gid, _ in slots}
        sub_id = db.execute("SELECT id FROM game WHERE source_game_id='s1'"
                            ).fetchone()["id"]
        assert len(gids) == 2 and sub_id not in gids
    finally:
        db.close()


def test_purge_removes_reference_sample_only(tmp_path):
    db = open_db(tmp_path / "purge.db")
    try:
        a = LichessAdapter()
        lib_block = _block("l1", 450, 1250)
        # same opening as the library game, different 2nd move -> two
        # positions only the reference game reaches
        ref_block = _block("l2", 1400, 2400, white="carol", black="dave").replace(
            "2. Nf3 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] }",
            "2. Bc4 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] }")
        lib = a.parse_pgn_game(lib_block)
        ref = a.parse_pgn_game(ref_block)
        lib_p = RawPayload(kind="pgn", url="https://lichess.org/lib",
                           content=lib_block.encode(), source="lichess",
                           fetched_utc_ms=0, source_game_ids=["l1"])
        ref_p = RawPayload(kind="pgn", url="https://lichess.org/ref",
                           content=ref_block.encode(), source="lichess",
                           fetched_utc_ms=0, source_game_ids=["l2"])
        Ingestor(db, {"lichess": "nobody"}).ingest([lib_p], [lib])
        Ingestor(db, {}, reference=True).ingest([ref_p], [ref])
        db.execute("INSERT INTO eval_run(provider,engine_name,engine_version,params,"
                   "params_hash,started_utc,status) VALUES "
                   "('stockfish','sf','sf','{}','ph',0,'complete')")
        run = db.execute("SELECT id FROM eval_run").fetchone()["id"]
        for p in db.execute("SELECT id FROM position").fetchall():
            db.execute("INSERT INTO evaluation(position_id,eval_run_id,multipv,cp,depth)"
                       " VALUES (?,?,1,10,10)", (p["id"], run))
        db.commit()
        assert db.execute("SELECT COUNT(*) c FROM game").fetchone()["c"] == 2
        assert db.execute("SELECT COUNT(*) c FROM move").fetchone()["c"] == 8
        assert db.execute("SELECT COUNT(*) c FROM position").fetchone()["c"] == 7
        assert db.execute("SELECT COUNT(*) c FROM evaluation").fetchone()["c"] == 7

        res = reference.purge(db)
        assert res == {"games": 1, "moves": 4, "positions": 2,
                       "evaluations": 2, "payloads": 1}
        # the library game + its shared positions/evals + its payload stay
        assert db.execute("SELECT COUNT(*) c FROM game").fetchone()["c"] == 1
        assert db.execute("SELECT COUNT(*) c FROM game WHERE is_reference=1"
                          ).fetchone()["c"] == 0
        assert db.execute("SELECT COUNT(*) c FROM game WHERE source_game_id='l1'"
                          ).fetchone()["c"] == 1
        assert db.execute("SELECT COUNT(*) c FROM move").fetchone()["c"] == 4
        assert db.execute("SELECT COUNT(*) c FROM position").fetchone()["c"] == 5
        assert db.execute("SELECT COUNT(*) c FROM evaluation").fetchone()["c"] == 5
        assert db.execute("SELECT COUNT(*) c FROM raw_payload").fetchone()["c"] == 1
        assert db.execute("SELECT url FROM raw_payload").fetchone()["url"] == \
            "https://lichess.org/lib"
        assert db.execute("SELECT COUNT(*) c FROM game_player").fetchone()["c"] == 2
        # idempotent: nothing left to remove
        assert reference.purge(db)["games"] == 0
    finally:
        db.close()
