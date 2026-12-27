"""Reference-sample tests: header filter, sampler quotas, reference ingest
mode (is_reference + self-handle exclusion), and the per-band pool summary."""
import io
import json
from types import SimpleNamespace

import httpx
import pytest

from chessstats import fairplay, reference
from chessstats.core.contracts import RawPayload
from chessstats.db import open_db
from chessstats.ingest import Ingestor
from chessstats.sources.lichess import LichessAdapter


def _block(gid="g1", wr=450, br=470, tc="600+0",
           event="Rated Rapid tournament", *, white="alice", black="bob",
           title=None, setup=False, variant=None, clock=True, plies=32):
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
    if plies == 4:
        movetext = ("1. e4 { [%clk 0:10:00] } e5 { [%clk 0:10:00] } "
                    "2. Nf3 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] } 1-0"
                    if clock else "1. e4 e5 2. Nf3 Nc6 1-0")
    else:
        # 32 plies so the game clears MIN_PLIES (30); long enough for
        # judgeable contested-move stats in the fair-play tests using it
        sans = ["e4", "e5", "Nf3", "Nc6"] + ["e4", "e5"] * 14
        chunks = []
        for i, san in enumerate(sans):
            n = i // 2 + 1
            prefix = f"{n}." if i % 2 == 0 else f"{n}..."
            clk = " { [%clk 0:09:55] }" if clock else ""
            chunks.append(f"{prefix} {san}{clk}")
        movetext = " ".join(chunks) + " 1-0"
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
    # too short or too lopsided a game is skipped (no useful fair-play slot)
    assert reference.MIN_PLIES == 30
    short = _block().replace(" { [%clk 0:09:55] }", "", reference.MIN_PLIES - 1)
    assert reference.game_meta(short) is None
    assert reference.game_meta(_block(wr=450, br=900)) is None
    assert reference.game_meta(_block(wr=450, br=850)) is not None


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

    # one game with players straddling a band boundary counts for both
    s3 = reference.Sampler(per_band=2)
    s3.offer(_block("x", 599, 610, "600+0"))
    assert len(s3.selected()) == 1
    counts = {b["lo"]: b["selected"] for b in s3.band_counts()}
    assert counts[400] == 1 and counts[600] == 1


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
        lib_block = _block("l1", 450, 1250, plies=4)
        # same opening as the library game, different 2nd move -> two
        # positions only the reference game reaches
        ref_block = _block("l2", 1400, 2400, white="carol", black="dave",
                           plies=4).replace(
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

# ---------------------------------------------------------- sampling/network


def _index_html(*months):
    rows = "".join(
        f'<a href="standard/lichess_db_standard_rated_{m}.pgn.zst">'
        f"lichess_db_standard_rated_{m}.pgn.zst</a>"
        for m in months)
    return f"<html><body>{rows}</body></html>"


def test_latest_month_mocked_index_and_errors():
    def handler(request):
        assert str(request.url) == reference.INDEX_URL
        return httpx.Response(200, text=_index_html(
            "2026-09", "2026-11", "2026-10", "2026-11"))

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        assert reference.latest_month(client) == "2026-11"
        assert not client.is_closed            # caller-owned client is kept

    with httpx.Client(transport=httpx.MockTransport(
            lambda r: httpx.Response(200, text="<html>no dumps</html>"))) as c:
        with pytest.raises(RuntimeError, match="no standard games dump"):
            reference.latest_month(c)

    with httpx.Client(transport=httpx.MockTransport(
            lambda r: httpx.Response(503, text="down"))) as c:
        with pytest.raises(httpx.HTTPStatusError):
            reference.latest_month(c)


def test_latest_month_owned_client_is_closed(monkeypatch):
    created = []

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.closed = False
            created.append(self)

        def get(self, url):
            assert url == reference.INDEX_URL
            req = httpx.Request("GET", url)
            return httpx.Response(
                200, text=_index_html("2025-01", "2026-12"), request=req)

        def close(self):
            self.closed = True

    monkeypatch.setattr(reference.httpx, "Client", FakeClient)
    assert reference.latest_month() == "2026-12"
    assert len(created) == 1
    assert created[0].closed is True
    assert created[0].kwargs["headers"] == reference.UA
    assert created[0].kwargs["timeout"] == 60.0


def test_dump_url_builds_standard_month_path():
    assert reference.dump_url("2026-11") == (
        "https://database.lichess.org/standard/"
        "lichess_db_standard_rated_2026-11.pgn.zst")


def test_download_slice_caps_streams_and_reports_progress(tmp_path):
    seen = {}

    def handler(request):
        seen["range"] = request.headers.get("range")
        assert request.url == reference.dump_url("2026-11")
        return httpx.Response(200, content=b"abcdefghij")   # ignores Range

    dest = tmp_path / "slice.zst"
    progress = []
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        got = reference.download_slice(
            reference.dump_url("2026-11"), 5, dest,
            progress=lambda n, total: progress.append((n, total)),
            client=client)
        assert not client.is_closed
    assert got == 5
    assert dest.read_bytes() == b"abcde"
    assert seen["range"] == "bytes=0-4"
    assert progress == [(5, 5)]

    # short server response: whole body kept, no cap hit, dest overwritten
    with httpx.Client(transport=httpx.MockTransport(
            lambda r: httpx.Response(200, content=b"abc"))) as client:
        got = reference.download_slice("https://x/y.zst", 10, dest, client=client)
    assert got == 3 and dest.read_bytes() == b"abc"


def test_download_slice_owned_client_streams_and_closes(tmp_path, monkeypatch):
    created = []
    real_client = httpx.Client
    inner_transport = httpx.MockTransport(
        lambda r: httpx.Response(200, content=b"hello world"))

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.inner = real_client(transport=inner_transport)
            self.closed = False
            created.append(self)

        def stream(self, *a, **kw):
            return self.inner.stream(*a, **kw)

        def close(self):
            self.closed = True
            self.inner.close()

    monkeypatch.setattr(reference.httpx, "Client", FakeClient)
    dest = tmp_path / "owned.zst"
    got = reference.download_slice("https://x/y.zst", 100, dest)
    assert got == 11 and dest.read_bytes() == b"hello world"
    assert len(created) == 1 and created[0].closed is True
    assert created[0].kwargs["follow_redirects"] is True
    assert created[0].kwargs["timeout"] == 120.0


def test_download_slice_skips_empty_chunks_and_raises_http_errors(tmp_path):
    class Resp:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def raise_for_status(self):
            pass

        def iter_bytes(self, n):
            yield b""
            yield b"ab"
            yield b""
            yield b"cd"
            yield b"ef"

    class StreamClient:
        def stream(self, method, url, headers=None):
            return Resp()

    dest = tmp_path / "empty-chunks.zst"
    got = reference.download_slice("https://x/y.zst", 4, dest,
                                   client=StreamClient())
    assert got == 4 and dest.read_bytes() == b"abcd"

    with httpx.Client(transport=httpx.MockTransport(
            lambda r: httpx.Response(500, text="boom"))) as client:
        dest2 = tmp_path / "err.zst"
        with pytest.raises(httpx.HTTPStatusError):
            reference.download_slice("https://x/y.zst", 4, dest2, client=client)
        assert not dest2.exists()


# ---------------------------------------------------------- zstd line stream


class _FakeProc:
    def __init__(self, data, *, wait_raises=False, terminate_raises=False):
        self.stdout = io.BytesIO(data)
        self.wait_raises = wait_raises
        self.terminate_raises = terminate_raises
        self.terminated = False
        self.killed = False
        self.wait_timeout = None
        self.cmd = None

    def terminate(self):
        self.terminated = True
        if self.terminate_raises:
            raise OSError("already gone")

    def wait(self, timeout=None):
        self.wait_timeout = timeout
        if self.wait_raises:
            raise reference.subprocess.TimeoutExpired("zstd", timeout)
        return 0

    def kill(self):
        self.killed = True


def test_decompressed_lines_streams_via_zstd(tmp_path, monkeypatch):
    procs = []

    def fake_popen(cmd, stdout=None, stderr=None):
        p = _FakeProc(b"[Event \"Rapid\"]\n[Site \"x\"]\n\n1. e4 1-0\n")
        p.cmd = cmd
        procs.append(p)
        return p

    monkeypatch.setattr(reference.shutil, "which",
                        lambda name: "/usr/bin/zstd" if name == "zstd" else None)
    monkeypatch.setattr(reference.subprocess, "Popen", fake_popen)
    path = tmp_path / "dump.zst"
    lines = list(reference._decompressed_lines(path))
    assert lines[0].strip() == '[Event "Rapid"]'
    assert "1. e4 1-0" in lines[-1]
    assert procs[0].cmd == ["/usr/bin/zstd", "-dc", str(path)]
    assert procs[0].terminated is True
    assert procs[0].wait_timeout == 5


def test_decompressed_lines_zstdcat_and_kill_on_stuck_wait(tmp_path, monkeypatch):
    procs = []

    def fake_popen(cmd, stdout=None, stderr=None):
        p = _FakeProc(b"[Site \"x\"]\n", wait_raises=True,
                      terminate_raises=True)
        p.cmd = cmd
        procs.append(p)
        return p

    monkeypatch.setattr(reference.shutil, "which",
                        lambda name: "/usr/bin/zstdcat" if name == "zstdcat"
                        else None)
    monkeypatch.setattr(reference.subprocess, "Popen", fake_popen)
    path = tmp_path / "dump.zst"
    assert list(reference._decompressed_lines(path)) == ['[Site "x"]\n']
    assert procs[0].cmd == ["/usr/bin/zstdcat", str(path)]
    assert procs[0].terminated is True
    assert procs[0].killed is True


def test_decompressed_lines_requires_zstd(monkeypatch, tmp_path):
    monkeypatch.setattr(reference.shutil, "which", lambda name: None)
    with pytest.raises(RuntimeError, match="zstd not found"):
        list(reference._decompressed_lines(tmp_path / "x.zst"))


# ---------------------------------------------------------- blocks and meta


def test_iter_blocks_last_block_without_trailing_blank():
    txt = _block("g1") + "\n" + _block("g2", wr=1500, br=1520).rstrip("\n")
    blocks = list(reference.iter_blocks(txt.splitlines(keepends=True)))
    assert len(blocks) == 2
    assert '[Site "https://lichess.org/g2"]' in blocks[1]
    assert "Nf3" in blocks[1]
    # a trailing movetext chunk without a blank line stays with its game
    lines = [
        '[Site "https://lichess.org/g1"]\n',
        "\n",
        "1. e4 e5\n",
        "1-0\n",
    ]
    out = list(reference.iter_blocks(lines))
    assert len(out) == 1 and out[0].endswith("1. e4 e5\n1-0\n")
    # a stream truncated: the last chunk is a tag block with no trailing blank
    truncated = ['[Site "a"]\n', "\n", '[Site "b"]\n']
    out2 = list(reference.iter_blocks(truncated))
    assert out2 == ['[Site "a"]\n', '[Site "b"]\n']


def test_game_meta_missing_headers_and_partial_bands():
    base = _block("g1")

    def drop(prefix):
        return "\n".join(line for line in base.splitlines()
                         if not line.startswith(prefix)) + "\n"

    assert reference.game_meta(drop('[White "')) is None
    assert reference.game_meta(drop('[Black "')) is None
    # no Site and no GameId -> no identity to dedupe on
    assert reference.game_meta(drop("[Site ")) is None
    # black BOT title is rejected too
    black_bot = base.replace('[Date "2026.11.01"]',
                             '[BlackTitle "BOT"]\n[Date "2026.11.01"]')
    assert reference.game_meta(black_bot) is None
    # one player below the sampled range still samples the other player's band
    one = reference.game_meta(_block("g1", wr=300, br=450))
    assert one is not None and one["bands"] == [0]
    # the top band is open-ended
    top = reference.game_meta(_block("g1", wr=2400, br=2500))
    assert top is not None and top["bands"] == [len(reference.BANDS) - 1]
    # both players below 400 -> no band at all
    assert reference.game_meta(_block("g1", wr=300, br=350)) is None
    # a lower-case "bot" title is a normal player
    assert reference.game_meta(_block("g1", title="bot")) is not None


def test_sampler_keeps_uniform_hash_order_not_first_come():
    s = reference.Sampler(per_band=2)      # slow quota 1, fast need 1
    blocks = {f"g{i}": _block(f"g{i}", 450, 470, "600+0") for i in range(12)}
    for b in blocks.values():
        s.offer(b)
    best = min(blocks, key=reference._priority)
    picked = s.selected()
    assert len(picked) == 1 and picked[0] == blocks[best]
    # deterministic and independent of offer order
    s2 = reference.Sampler(per_band=2)
    for gid in reversed(list(blocks)):
        s2.offer(blocks[gid])
    assert s2.selected() == picked


def test_sampler_caps_one_player_and_backfills():
    s = reference.Sampler(per_band=10)     # slow quota 5, fast need 5
    for i in range(8):
        s.offer(_block(f"pslow{i}", 450, 470, "600+0",
                       white="prolific", black=f"bslow{i}"))
    for i in range(8):
        s.offer(_block(f"pfast{i}", 450, 470, "300+0",
                       event="Rated Blitz", white="prolific",
                       black=f"bfast{i}"))
    for i in range(8):
        s.offer(_block(f"ofast{i}", 450, 470, "300+0",
                       event="Rated Blitz", white=f"other{i}",
                       black=f"bother{i}"))
    picked = s.selected()
    assert len(picked) == 10               # quota filled despite the cap
    assert sum(1 for b in picked if '[White "prolific"]' in b) == 5


def test_sampler_invalid_duplicate_and_full_completion():
    s = reference.Sampler(per_band=2)       # slow quota 1, fast need 1
    assert s.offer(_block("b0", tc="60+0", event="Rated Bullet")) is False
    assert (s.scanned, s.eligible) == (1, 0)
    assert s.offer(_block("slow1", 450, 470, "600+0")) is False
    assert s.eligible == 1
    assert s.offer(_block("slow1", 450, 470, "600+0")) is False
    assert (s.scanned, s.eligible) == (3, 1)   # duplicate gid not counted
    # per-band cap: extra fast games in the same band are not stored
    for i in range(4):
        s.offer(_block(f"fast{i}", 450, 470, "300+0", event="Rated Blitz"))
    assert len(s.selected()) == 2

    # fill every band: last offer reports completion via the return value
    s2 = reference.Sampler(per_band=2)
    done_flags = []
    for i, (lo, hi) in enumerate(reference.BANDS):
        rating = lo + 10
        done_flags.append(s2.offer(
            _block(f"s{i}", rating, rating, "600+0",
                   white=f"sw{i}", black=f"sb{i}")))
        done_flags.append(s2.offer(
            _block(f"f{i}", rating, rating, "300+0", event="Rated Blitz",
                   white=f"fw{i}", black=f"fb{i}")))
    assert done_flags[-1] is True
    assert s2.done() is True
    assert all(c["selected"] == 2 for c in s2.band_counts())


def test_band_label_formats_ranges():
    assert reference._band_label(400, 600) == "400-599"
    assert reference._band_label(0, 400) == "0-399"
    assert reference._band_label(2400, None) == "2400+"


def test_sample_from_dump_uses_mocks_and_removes_prefix(monkeypatch):
    text = (_block("g1", 450, 470) + "\n"
            + _block("g2", 1500, 1520))
    calls = {}
    tmp_paths = []

    def fake_latest():
        calls["latest"] = True
        return "2026-10"

    def fake_download(url, max_bytes, dest, progress=None):
        calls["download"] = (url, max_bytes, dest)
        tmp_paths.append(dest)
        dest.write_bytes(b"fake")
        if progress:
            progress(1234, 1234)
        return 1234

    def fake_lines(path):
        assert path == tmp_paths[0]
        yield from text.splitlines(keepends=True)

    monkeypatch.setattr(reference, "latest_month", fake_latest)
    monkeypatch.setattr(reference, "download_slice", fake_download)
    monkeypatch.setattr(reference, "_decompressed_lines", fake_lines)
    progress = []
    month, selected, stats = reference.sample_from_dump(
        per_band=2, progress=progress.append)
    assert month == "2026-10"
    assert calls["download"] == (
        reference.dump_url("2026-10"), reference.MAX_COMPRESSED_BYTES,
        tmp_paths[0])
    assert len(selected) == 2
    assert stats["month"] == "2026-10"
    assert stats["selected"] == 2
    assert stats["complete"] is False
    assert len(stats["bands"]) == len(reference.BANDS)
    assert any("downloading" in m for m in progress)
    assert any("downloaded" in m for m in progress)
    assert not tmp_paths[0].exists()       # prefix unlinked


def test_sample_from_dump_reports_sampling_progress(monkeypatch):
    monkeypatch.setattr(reference, "latest_month", lambda: "2026-10")
    monkeypatch.setattr(reference, "download_slice",
                        lambda url, max_bytes, dest, progress=None: 1)
    monkeypatch.setattr(reference, "_decompressed_lines", lambda p: iter([]))
    monkeypatch.setattr(reference, "iter_blocks",
                        lambda lines: ("[Event x]\n\n" for _ in range(5001)))
    progress: list[str] = []
    reference.sample_from_dump(per_band=1, progress=progress.append)
    assert any(m.startswith("sampling:") for m in progress)


def test_default_workers_env_and_cpu_fallback(monkeypatch):
    monkeypatch.setenv("CHESSSTATS_SF_WORKERS", "16")
    assert reference.default_workers() == 16
    monkeypatch.setenv("CHESSSTATS_SF_WORKERS", "   ")
    monkeypatch.setattr(reference.os, "cpu_count", lambda: 20)
    assert reference.default_workers() == 20
    monkeypatch.delenv("CHESSSTATS_SF_WORKERS", raising=False)
    assert reference.default_workers() == 20
    monkeypatch.setattr(reference.os, "cpu_count", lambda: None)
    assert reference.default_workers() == 12
    monkeypatch.setenv("CHESSSTATS_SF_WORKERS", "0")
    assert reference.default_workers() == 1


def test_progress_cursor_parses_batches():
    cur = reference.progress_cursor("batch 3/48: new=50 analyzed+=50", 123)
    assert cur == {"message": "batch 3/48: new=50 analyzed+=50",
                   "updated_utc": 123, "batch": 3, "batches": 48, "percent": 6}
    plain = reference.progress_cursor(
        "downloading 250 / 600 MB of 2026-12 dump", 5)
    assert plain == {"message": "downloading 250 / 600 MB of 2026-12 dump",
                     "updated_utc": 5}
    zero = reference.progress_cursor("batch 1/0: weird", 1)
    assert zero["percent"] == 0 and zero["batches"] == 0


# ---------------------------------------------------------- pool and purge


def _label_all_games(db, policy="chesscom_like_v2"):
    db.execute("INSERT OR IGNORE INTO label_policy(name,definition,"
               "definition_hash,created_utc) VALUES (?,'{}',?,0)",
               (policy, "h-" + policy))
    pol = db.execute("SELECT id FROM label_policy WHERE name=?",
                     (policy,)).fetchone()["id"]
    db.execute("INSERT OR IGNORE INTO eval_run(provider,engine_name,"
               "engine_version,params,params_hash,started_utc,status) VALUES "
               "('stockfish','sf','sf','{}','ph',0,'complete')")
    run = db.execute("SELECT id FROM eval_run").fetchone()["id"]
    for m in db.execute("SELECT id FROM move"):
        db.execute("INSERT OR IGNORE INTO move_label(move_id,eval_run_id,"
                   "policy_id,label,cp_loss,wc_before,wc_after,wc_loss) "
                   "VALUES (?,?,?,?,?,?,?,?)",
                   (m["id"], run, pol, "good", 0.0, 0.5, 0.5, 0.0))
    db.commit()


def test_pool_bands_empty_policy_and_unrated_slots(tmp_path):
    db = open_db(tmp_path / "pool2.db")
    try:
        assert reference.pool_bands(db) == {
            "games": 0, "reference_games": 0, "slots": 0,
            "reference_slots": 0, "bands": []}
        assert reference.pool_bands(db, policy="missing")["bands"] == []

        # policy exists, no labeled games yet -> empty counts but band rows
        db.execute("INSERT INTO label_policy(name,definition,definition_hash,"
                   "created_utc) VALUES ('other','{}','h-other',0)")
        db.commit()
        empty = reference.pool_bands(db, policy="other")
        assert empty["games"] == 0 and empty["slots"] == 0
        assert len(empty["bands"]) == len(reference.DISPLAY_BANDS)

        # unrated white ("?") is skipped as a slot; rated black still counts
        a = LichessAdapter()
        g = a.parse_pgn_game(_block("u1", 450, 470, white="alice",
                                    black="bob").replace(
            '[WhiteElo "450"]', '[WhiteElo "?"]'))
        Ingestor(db, {"lichess": "alice"}).ingest([], [g])
        _label_all_games(db)
        pool = reference.pool_bands(db)
        assert pool["games"] == 1
        assert pool["slots"] == 1
        assert pool["reference_slots"] == 0
        bands = {b["lo"]: b["slots"] for b in pool["bands"]}
        assert bands[400] == 1 and bands[0] == 0
    finally:
        db.close()


def test_purge_keeps_shared_payload_and_drops_dead_embeddings(tmp_path):
    db = open_db(tmp_path / "purge2.db")
    try:
        a = LichessAdapter()
        lib_block = _block("l1", 450, 1250)
        ref_block = _block("l2", 1400, 2400, white="carol", black="dave").replace(
            "2. Nf3 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] }",
            "2. Bc4 { [%clk 0:09:58] } 2... Nc6 { [%clk 0:09:55] }")
        lib = a.parse_pgn_game(lib_block)
        ref = a.parse_pgn_game(ref_block)
        payload = RawPayload(kind="pgn", url="https://lichess.org/shared",
                             content=lib_block.encode(), source="lichess",
                             fetched_utc_ms=0, source_game_ids=["l1"])
        Ingestor(db, {"lichess": "nobody"}).ingest([payload], [lib])
        Ingestor(db, {}, reference=True).ingest([], [ref])
        # link the same raw payload to the reference game too
        pid = db.execute("SELECT id FROM raw_payload").fetchone()["id"]
        ref_id = db.execute("SELECT id FROM game WHERE source_game_id='l2'"
                            ).fetchone()["id"]
        db.execute("INSERT INTO game_payload(game_id,payload_id) VALUES (?,?)",
                   (ref_id, pid))
        for p in db.execute("SELECT id FROM position"):
            db.execute("INSERT INTO position_embedding(position_id,model,"
                       "vector,dim) VALUES (?,'m',?,4)", (p["id"], b"\0" * 16))
            # regression: maia_move also references position(id); purge must
            # delete the dead positions' predictions before deleting them
            db.execute("INSERT INTO maia_move(position_id,model,self_elo,"
                       "oppo_elo,top1_uci,created_utc) VALUES "
                       "(?,'maia3-5m',1500,1500,'e2e4',0)", (p["id"],))
        db.commit()
        res = reference.purge(db)
        assert res["games"] == 1
        assert res["payloads"] == 0          # payload still used by library
        assert db.execute("SELECT COUNT(*) c FROM raw_payload"
                          ).fetchone()["c"] == 1
        # 5 positions remain (two reference-only positions were dropped) and
        # their embeddings survive; dead embeddings were deleted
        assert db.execute("SELECT COUNT(*) c FROM position"
                          ).fetchone()["c"] == 5
        assert db.execute("SELECT COUNT(*) c FROM position_embedding"
                          ).fetchone()["c"] == 5
        assert db.execute("SELECT COUNT(*) c FROM position_embedding "
                          "WHERE position_id NOT IN "
                          "(SELECT id FROM position)").fetchone()["c"] == 0
        assert db.execute("SELECT COUNT(*) c FROM maia_move "
                          "WHERE position_id NOT IN "
                          "(SELECT id FROM position)").fetchone()["c"] == 0
        assert db.execute("SELECT COUNT(*) c FROM maia_move"
                          ).fetchone()["c"] == 5
    finally:
        db.close()


# ---------------------------------------------------------- self handles/build


def test_self_handles_collects_self_and_linked_accounts(tmp_path):
    db = open_db(tmp_path / "handles.db")
    try:
        db.execute("INSERT INTO player(name,kind,source,source_username) "
                   "VALUES ('Me','self','lichess','Alice')")
        db.execute("INSERT INTO player(name,kind,source,source_username) "
                   "VALUES ('Me2','self','chesscom','')")
        db.execute("INSERT INTO player(name,kind,source_username) "
                   "VALUES ('NoHandle','self',NULL)")
        db.execute("INSERT INTO account(source,username,added_utc) "
                   "VALUES ('chesscom','Bob',0)")
        db.execute("INSERT INTO account(source,username,added_utc) "
                   "VALUES ('pgn','',0)")
        db.execute("INSERT INTO player(name,kind,source,source_username) "
                   "VALUES ('Opp','opponent','chesscom','Carol')")
        db.commit()
        handles = reference._self_handles(db)
        assert sorted(handles) == ["Alice", "Bob"]
        assert "Carol" not in handles and "" not in handles
    finally:
        db.close()


class _FakePool:
    instances = []

    def __init__(self, n_workers, path=None, hash_mb=128):
        self.n_workers = n_workers
        self.hash_mb = hash_mb
        self.closed = False
        _FakePool.instances.append(self)

    def close(self):
        self.closed = True


class _FakeAnalyzer:
    def __init__(self, conn, pool):
        self.conn = conn
        self.pool = pool
        self.analyzed = []
        self.labeled = []
        self.marked = []

    def analyze(self, run_params, game_ids=None, deadline_s=None):
        self.analyzed.append((list(game_ids or []), deadline_s))
        row = self.conn.execute("SELECT id FROM eval_run LIMIT 1").fetchone()
        if row:
            run_id = row["id"]
        else:
            cur = self.conn.execute(
                "INSERT INTO eval_run(provider,engine_name,engine_version,"
                "params,params_hash,started_utc,status) VALUES "
                "('stockfish','sf','sf','{}','ph',0,'complete')")
            run_id = cur.lastrowid
        return SimpleNamespace(eval_run_id=run_id,
                               positions_searched=len(game_ids or []) * 2)

    def label_games(self, game_ids, run_id, policy):
        self.labeled.append((list(game_ids), run_id))

    def mark_done(self, game_ids, run_id):
        self.marked.append(list(game_ids))
        for gid in game_ids:
            self.conn.execute(
                "INSERT OR REPLACE INTO analysis_state(game_id,eval_run_id,"
                "status,plies_done,updated_utc) VALUES (?,?,'complete',4,0)",
                (gid, run_id))


def test_build_uses_cached_sample_batches_and_is_idempotent(tmp_path,
                                                           monkeypatch):
    db_path = tmp_path / "build.db"
    cache = tmp_path / "sample.json"
    blocks = [
        _block("r1", 450, 470),
        _block("r2", 700, 720, "300+0", event="Rated Blitz",
               white="carol", black="dave"),
        _block("bad", variant="Racing Kings", white="eve", black="frank"),
    ]
    cache.write_text(json.dumps(blocks))
    _FakePool.instances.clear()
    monkeypatch.setattr(reference, "StockfishPool", _FakePool)
    monkeypatch.setattr(reference, "Analyzer", _FakeAnalyzer)
    msgs = []
    res = reference.build(db_path, per_band=2, cache=cache, workers=3,
                          batch=1, progress=msgs.append)
    assert res["sample"] == {"cached": True, "selected": 3}
    assert res["parsed"] == 2          # Racing Kings -> UnsupportedGame skipped
    assert res["ingested"] == 2
    assert res["analyzed"] == 2
    assert res["positions_searched"] == 4
    assert res["db"] == str(db_path)
    assert any("reusing cached sample" in m for m in msgs)
    assert any("parsed 2/3 games" in m for m in msgs)
    assert any("batch 2/2" in m for m in msgs)
    assert any("sample:" in m for m in msgs)
    assert _FakePool.instances[-1].closed is True
    assert _FakePool.instances[-1].n_workers == 3
    check = open_db(db_path)
    try:
        meta = reference.get_meta(check)
        assert meta["per_band"] == 2
        assert meta["built_utc"] > 0
    finally:
        check.close()

    # second run: games already ingested and analyzed -> no new work
    res2 = reference.build(db_path, per_band=2, cache=cache, workers=1,
                           batch=100, progress=lambda _m: None)
    assert res2["ingested"] == 0
    assert res2["analyzed"] == 0
    assert res2["positions_searched"] == 0


def test_build_invalid_cache_samples_and_engine_failure(tmp_path, monkeypatch):
    db_path = tmp_path / "build2.db"
    cache = tmp_path / "bad.json"
    cache.write_text("not json")
    blocks = [_block("s1", 450, 470, white="carol", black="dave")]
    sampled = {}

    def fake_sample(**kwargs):
        sampled.update(kwargs)
        return "2026-11", blocks, {"selected": 1}

    monkeypatch.setattr(reference, "sample_from_dump", fake_sample)
    monkeypatch.setattr(reference, "StockfishPool", _FakePool)
    monkeypatch.setattr(reference, "Analyzer", _FakeAnalyzer)
    msgs = []
    res = reference.build(db_path, per_band=2, month="2026-11",
                          max_bytes=1234, cache=cache, workers=1,
                          batch=10, progress=msgs.append)
    assert sampled == {"per_band": 2, "month": "2026-11",
                       "max_bytes": 1234, "self_handles": [],
                       "progress": msgs.append}
    assert res["sample"] == {"selected": 1}
    assert res["parsed"] == 1 and res["ingested"] == 1 and res["analyzed"] == 1
    assert json.loads(cache.read_text()) == blocks
    assert any("sample cached to" in m for m in msgs)

    # engine unavailable: build propagates and the DB connection is closed
    class NoEngine:
        def __init__(self, **kwargs):
            raise RuntimeError("stockfish binary unavailable")

    monkeypatch.setattr(reference, "StockfishPool", NoEngine)
    cache.write_text(json.dumps(blocks))
    with pytest.raises(RuntimeError, match="stockfish binary unavailable"):
        reference.build(db_path, cache=cache, workers=1)


def test_per_band_default_is_500():
    assert reference.PER_BAND == 500


def test_sample_status_prompts_update_and_dismiss(tmp_path, monkeypatch):
    db = open_db(tmp_path / "meta.db")
    try:
        # unrelated settings in the shared app_config row survive our writes
        db.execute(
            "INSERT INTO app_config(id, settings) VALUES (1, ?)",
            (json.dumps({"language": "fr"}),))
        db.commit()
        fake_pool = {"games": 0, "reference_games": 0, "slots": 0,
                     "reference_slots": 0, "bands": []}
        monkeypatch.setattr(reference, "pool_bands",
                            lambda conn, policy="chesscom_like_v2": dict(fake_pool))

        st = reference.sample_status(db, now_ms=1_700_000_000_000)
        assert st["target_per_band"] == 500
        assert st["should_prompt"] is True
        assert st["should_update"] is False
        assert st["prompt_dismissed"] is False

        st = reference.dismiss_prompt(db, "first")
        assert st["prompt_dismissed"] is True
        assert st["should_prompt"] is False
        assert json.loads(db.execute(
            "SELECT settings FROM app_config WHERE id=1").fetchone()["settings"]
        )["language"] == "fr"

        # a legacy 200-per-band sample is incomplete and proposes an update
        fake_pool.update({"games": 21, "reference_games": 20})
        reference.update_meta(db, {"per_band": 200, "built_utc": 1_700_000_000_000,
                                   "month": "2026-11"})
        st = reference.sample_status(db, now_ms=1_700_000_000_000)
        assert st["incomplete"] is True
        assert st["stale"] is False
        assert st["should_update"] is True
        st = reference.dismiss_prompt(db, "update")
        assert st["should_update"] is False

        # a 500-per-band sample older than 45 days is stale and prompts again
        fake_pool.update({"games": 1001, "reference_games": 1000})
        reference.update_meta(db, {"per_band": 500,
                                   "built_utc": 1_700_000_000_000 - 50 * 86_400_000,
                                   "month": "2026-10"})
        st = reference.sample_status(db, now_ms=1_700_000_000_000)
        assert st["incomplete"] is False
        assert st["stale"] is True
        assert st["age_days"] == 50.0
        assert st["should_update"] is True
        # recent build: no update (new key)
        recent = 1_700_000_000_000 - 10 * 86_400_000
        reference.update_meta(db, {"built_utc": recent})
        st = reference.sample_status(db, now_ms=1_700_000_000_000)
        assert st["stale"] is False and st["should_update"] is False
    finally:
        db.close()


def test_main_purge_and_build_argv(tmp_path, capsys, monkeypatch):
    db_path = tmp_path / "cli.db"
    assert reference.main(["--db", str(db_path), "--purge"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out == {"games": 0, "moves": 0, "positions": 0,
                   "evaluations": 0, "payloads": 0}
    assert db_path.exists()

    calls = []

    def fake_build(*args, **kwargs):
        calls.append((args, kwargs))
        return {"ok": True}

    monkeypatch.setattr(reference, "build", fake_build)
    assert reference.main([
        "--db", str(db_path), "--per-band", "2", "--month", "2026-11",
        "--max-mb", "3", "--workers", "1", "--batch", "5"]) == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed == {"ok": True}
    args, kwargs = calls[-1]
    assert args == (db_path,)
    assert kwargs == {
        "per_band": 2, "month": "2026-11", "max_bytes": 3_000_000,
        "workers": 1, "batch": 5,
        "cache": db_path.parent / "reference_sample_2.json"}

    custom = tmp_path / "custom.json"
    assert reference.main(["--db", str(db_path), "--cache", str(custom),
                           "--per-band", "5"]) == 0
    capsys.readouterr()
    assert calls[-1][1]["cache"] == str(custom)
    assert calls[-1][1]["per_band"] == 5
