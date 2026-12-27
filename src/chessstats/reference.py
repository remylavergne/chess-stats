"""Lichess open-database reference sample — a representative human baseline
for the fair-play reference pass.

The user's library is small and mostly low-Elo, so the fair-play percentile
gates (rating bands, expected-by-chance base rate, low-Elo ceiling) computed
from it alone cannot represent humans at large. This module samples the
public Lichess standard-games database (CC0, database.lichess.org): a
stratified sample of ~500 games per 200-Elo band from 400 up (top band
2400+ open), real-time rated games only, time-class balanced (half
rapid/classical, half blitz when available; bullet and daily excluded),
ingested as *reference* rows (game.is_reference=1) — never attached to the
session's self player, so they never appear in the player's own
lists/stats — and engine-analyzed with the same standard pass so the
fair-play reference pass sees a broad, real human pool.

CLI (run from the repo root, long-running Stockfish work):

    PYTHONPATH=src .venv/bin/python -m chessstats.reference \
        --db var/chessstats.db --per-band 500
"""
from __future__ import annotations

import argparse
import hashlib
import heapq
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, Iterable, Optional

import httpx

from .analysis import STANDARD_PARAMS, Analyzer
from .db import open_db
from .engine.stockfish import StockfishPool
from .ingest import Ingestor
from .labeling import ChessComLikeV2
from .sources.lichess import (
    LichessAdapter,
    UnsupportedGame,
    _header,
    _rating,
    _time_class,
)

# ---------------------------------------------------------------- constants

SOURCE = "lichess"
BAND_WIDTH = 200
# 200-Elo bands from 400 up; the top band (2400+) is open-ended
BANDS: list[tuple[int, Optional[int]]] = [
    (lo, lo + BAND_WIDTH) for lo in range(400, 2400, BAND_WIDTH)
] + [(2400, None)]
# the fair-play pool display also shows the under-400 bucket (library only:
# Lichess has very few sub-400 players)
DISPLAY_BANDS: list[tuple[int, Optional[int]]] = [(0, 400)] + BANDS

# the user's games are rapid/blitz real-time; bullet (very different clock
# dynamics) and daily/correspondence (no running clock) are excluded
SLOW_CLASSES = ("rapid", "classical")
FAST_CLASSES = ("blitz",)
ALLOWED_CLASSES = SLOW_CLASSES + FAST_CLASSES

PER_BAND = 500            # games per band
MAX_COMPRESSED_BYTES = 600_000_000   # ~1 GB PGN prefix of one monthly dump
# Sample-quality guards (applied in `game_meta` before any Stockfish work):
# short games rarely produce enough contested moves to judge a side, and a
# huge rating gap pairs a band's players with opponents far outside it.
MIN_PLIES = 30
MAX_RATING_GAP = 400
# A single prolific player must not dominate a band: at most this many of
# their games enter the final sample.
MAX_GAMES_PER_PLAYER = 5
# Reference metadata lives inside the shared app_config JSON under this key,
# leaving every unrelated setting untouched.
META_KEY = "fairplay_reference"
STALE_AFTER_DAYS = 45
# Per-position wall-clock cap for the reference analysis (seconds). On this
# machine Stockfish needs 10-60 s on complex tactical positions and a rare
# pathological FEN never returns (runaway search) — the pool kills it and
# records the position as None (that move is then left unlabeled in an
# otherwise usable game; `Analyzer`/`fairplay` tolerate missing evals).
POSITION_DEADLINE_S = 120.0
INDEX_URL = "https://database.lichess.org/"
UA = {"User-Agent": "chess-stats/0.1 (personal analysis, local tool)"}

_RANGE_RE = re.compile(r"standard/lichess_db_standard_rated_(\d{4}-\d{2})\.pgn\.zst")
_SETUP_RE = re.compile(r'\[SetUp "1"\]')     # custom start position (From Position)


# ---------------------------------------------------------------- sampling

def band_index(rating: Optional[int]) -> Optional[int]:
    """Index in BANDS for a rating, None below 400 / unknown."""
    if rating is None or rating < BANDS[0][0]:
        return None
    for i, (lo, hi) in enumerate(BANDS):
        if rating >= lo and (hi is None or rating < hi):
            return i
    return None


def latest_month(client: Optional[httpx.Client] = None) -> str:
    """Newest available `lichess_db_standard_rated_YYYY-MM.pgn.zst` month."""
    own = client is None
    c = client or httpx.Client(timeout=60.0, headers=UA)
    try:
        resp = c.get(INDEX_URL)
        resp.raise_for_status()
        months = sorted(set(_RANGE_RE.findall(resp.text)))
        if not months:
            raise RuntimeError("no standard games dump found on the index page")
        return months[-1]
    finally:
        if own:
            c.close()


def dump_url(month: str) -> str:
    return (f"https://database.lichess.org/standard/"
            f"lichess_db_standard_rated_{month}.pgn.zst")


def default_workers() -> int:
    """Stockfish worker count when none is passed: CHESSSTATS_SF_WORKERS,
    else one per logical CPU (Apple M4 Max: 12 performance + 4 efficiency
    cores). Every worker runs one single-threaded engine."""
    raw = os.environ.get("CHESSSTATS_SF_WORKERS", "").strip()
    if raw:
        return max(1, int(raw))
    return max(1, os.cpu_count() or 12)


_BATCH_RE = re.compile(r"batch (\d+)/(\d+)")


def progress_cursor(message: str, now_ms: int) -> dict:
    """Job cursor payload for one reference-build progress line. Batch lines
    ("batch 4/48: ...") also carry structured batch/batches/percent so the UI
    can render a stable percentage without parsing the free text."""
    cur: dict = {"message": message, "updated_utc": now_ms}
    m = _BATCH_RE.search(message)
    if m:
        done, total = int(m.group(1)), int(m.group(2))
        cur["batch"], cur["batches"] = done, total
        cur["percent"] = round(100 * done / total) if total else 0
    return cur


def download_slice(url: str, max_bytes: int, dest: Path,
                   progress: Optional[Callable[[int, int], None]] = None,
                   client: Optional[httpx.Client] = None) -> int:
    """Download the first `max_bytes` of the (.zst) dump to `dest`.
    Zstandard archives are partially decompressable, so a prefix of the file
    is a valid (truncated) stream — we never need the whole month. A server
    that ignores the Range header is still capped at max_bytes."""
    own = client is None
    c = client or httpx.Client(timeout=120.0, headers=UA, follow_redirects=True)
    try:
        headers = {"Range": f"bytes=0-{max_bytes - 1}"}
        got = 0
        with c.stream("GET", url, headers=headers) as r:
            r.raise_for_status()
            with open(dest, "wb") as f:
                for chunk in r.iter_bytes(1 << 20):
                    if not chunk:
                        continue
                    take = chunk[: max_bytes - got]
                    f.write(take)
                    got += len(take)
                    if progress:
                        progress(got, max_bytes)
                    if got >= max_bytes:
                        break
        return got
    finally:
        if own:
            c.close()


def _decompressed_lines(path: Path) -> Iterable[str]:
    """Stream-decompress a (possibly truncated) zstd file to text lines.
    Stops cleanly on truncated input: zstd emits what it decoded before the
    missing tail, then exits non-zero, which we ignore."""
    exe = shutil.which("zstdcat") or shutil.which("zstd")
    if not exe:
        raise RuntimeError(
            "zstd not found — install zstd (`brew install zstd`) or add "
            "`zstdcat` to PATH to read the Lichess dump")
    cmd = [exe, str(path)] if Path(exe).name == "zstdcat" else [exe, "-dc", str(path)]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    assert proc.stdout is not None
    text = io.TextIOWrapper(proc.stdout, encoding="utf-8", errors="replace")
    try:
        yield from text
    finally:
        try:
            text.detach()
        except Exception:
            pass
        try:
            proc.terminate()
        except Exception:
            pass
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def iter_blocks(lines: Iterable[str]) -> Iterable[str]:
    """Reassemble PGN game blocks from a text line stream, with the same rule
    as lichess._split_stream: a blank-line-delimited chunk starting with a
    tag line begins a new game; a chunk that does not is the previous game's
    movetext."""
    cur: list[str] = []
    chunk: list[str] = []
    for line in lines:
        if line.strip() == "":
            if chunk:
                if chunk[0].lstrip().startswith("["):
                    if cur:
                        yield "".join(cur)
                    cur = chunk
                elif cur:
                    cur.append("\n")
                    cur.extend(chunk)
                chunk = []
            continue
        chunk.append(line)
    if chunk:
        if chunk[0].lstrip().startswith("["):
            if cur:
                yield "".join(cur)
            cur = chunk
        elif cur:
            cur.append("\n")
            cur.extend(chunk)
    if cur:
        yield "".join(cur)


def game_meta(block: str, self_handles: Iterable[str] = ()) -> Optional[dict]:
    """Cheap header-only filter: returns {id, bands, cls, players} for an
    eligible reference game, None otherwise. Rejects bots, custom start
    positions, non-standard variants, daily/bullet/unknown time controls,
    games without clocks, out-of-range ratings, games shorter than MIN_PLIES,
    games whose two ratings differ by more than MAX_RATING_GAP, and games
    involving a session self handle."""
    if _header(block, "wtitle") == "BOT" or _header(block, "btitle") == "BOT":
        return None
    if _SETUP_RE.search(block) is not None:
        return None
    variant = (_header(block, "variant") or "Standard").lower()
    if variant != "standard":
        return None
    white = _header(block, "white") or ""
    black = _header(block, "black") or ""
    if not white or not black:
        return None
    mine = {h.lower() for h in self_handles if h}
    if white.lower() in mine or black.lower() in mine:
        return None
    wr = _rating(_header(block, "wrating"))
    br = _rating(_header(block, "brating"))
    event = _header(block, "event") or ""
    tc = _header(block, "tc")
    tc_class = _time_class(tc, event).value
    if tc_class not in ALLOWED_CLASSES:
        return None
    if "[%clk" not in block:
        return None
    if block.count("[%clk") < MIN_PLIES:
        return None
    if wr is not None and br is not None and abs(wr - br) > MAX_RATING_GAP:
        return None
    bands = sorted({b for b in (band_index(wr), band_index(br))
                    if b is not None})
    if not bands:
        return None
    gid = _header(block, "id") or _header(block, "site")
    if not gid:
        return None
    cls = "slow" if tc_class in SLOW_CLASSES else "fast"
    return {"id": gid, "bands": bands, "cls": cls,
            "players": (white.lower(), black.lower())}


def _priority(gid: str) -> int:
    """Stable pseudo-random ordering key for a game id: uniform across the
    scanned dump whatever the file order, no RNG state to reproduce."""
    return int.from_bytes(hashlib.sha1(gid.encode("utf-8")).digest()[:8], "big")


class Sampler:
    """Uniform hash-ordered quota selector: every eligible game gets a
    deterministic pseudo-random priority (sha1 of its id) and each band pool
    keeps the lowest-priority candidates up to its quota — so the final
    sample is a uniform subset of the *scanned* dump window, not simply the
    first games in file order. Per 200-Elo band: up to `per_band` games,
    preferring up to half from the slow classes (rapid/classical), topped up
    with blitz when the slow quota cannot be filled. A player can contribute
    at most MAX_GAMES_PER_PLAYER selected games. Pools keep twice their quota
    so the cap can skip a prolific player without leaving a band short."""

    def __init__(self, per_band: int = PER_BAND,
                 self_handles: Iterable[str] = ()) -> None:
        self.per_band = per_band
        self.slow_quota = per_band // 2
        self._slow_cap = max(self.slow_quota, 0) * 2
        self._fast_cap = max(per_band, 0) * 2
        self._self = tuple(self_handles or ())
        # max-heaps by priority (`-priority` first): heap[0] is the worst
        # candidate kept, the one a better offer replaces
        self._slow: list[list[tuple]] = [[] for _ in BANDS]
        self._fast: list[list[tuple]] = [[] for _ in BANDS]
        self._seen: set[str] = set()
        self.scanned = 0
        self.eligible = 0

    def _keep(self, heap: list[tuple], cap: int, entry: tuple) -> None:
        if cap <= 0:
            return
        if len(heap) < cap:
            heapq.heappush(heap, entry)
        elif entry[0] > heap[0][0]:      # smaller priority than the worst kept
            heapq.heapreplace(heap, entry)

    def offer(self, block: str) -> bool:
        """Consider one PGN block; returns True when every band has enough
        candidates to fill its quota (the caller keeps scanning anyway to
        keep the hash selection uniform over the whole window)."""
        self.scanned += 1
        meta = game_meta(block, self._self)
        if meta is None:
            return self.done()
        gid = meta["id"]
        if gid in self._seen:
            return self.done()
        self._seen.add(gid)
        self.eligible += 1
        prio = _priority(gid)
        entry = (-prio, gid, block, meta["players"])
        slow = meta["cls"] == "slow"
        store = self._slow if slow else self._fast
        cap = self._slow_cap if slow else self._fast_cap
        for b in meta["bands"]:
            self._keep(store[b], cap, entry)
        return self.done()

    def done(self) -> bool:
        """Every band has its slow quota and enough blitz to complete it."""
        need_fast = self.per_band - self.slow_quota
        return all(len(self._slow[i]) >= self.slow_quota
                   and len(self._fast[i]) >= need_fast
                   for i in range(len(BANDS)))

    @staticmethod
    def _best_first(heap: list[tuple]) -> list[tuple]:
        # entry[0] is -priority: best (lowest priority) = largest -priority
        return sorted(heap, key=lambda e: (-e[0], e[1]))

    def selected(self) -> list[str]:
        """Final deduplicated PGN blocks: per band slow first, topped up with
        blitz to per_band, each player capped at MAX_GAMES_PER_PLAYER."""
        picked: dict[str, str] = {}
        per_player: dict[str, int] = {}

        def admit(entry: tuple) -> bool:
            _, gid, block, players = entry
            if gid in picked:
                return True
            for name in players:
                if per_player.get(name, 0) >= MAX_GAMES_PER_PLAYER:
                    return False
            picked[gid] = block
            for name in players:
                per_player[name] = per_player.get(name, 0) + 1
            return True

        for i in range(len(BANDS)):
            chosen = 0
            for entry in self._best_first(self._slow[i]):
                if chosen >= self.slow_quota:
                    break
                if admit(entry):
                    chosen += 1
            for entry in self._best_first(self._fast[i]):
                if chosen >= self.per_band:
                    break
                if admit(entry):
                    chosen += 1
        return list(picked.values())

    def band_counts(self) -> list[dict]:
        """Chosen-game counts per band (after selection), for reporting."""
        chosen = self.selected()
        counts = [0] * len(BANDS)
        for block in chosen:
            meta = game_meta(block, self._self)
            if meta:
                for b in meta["bands"]:
                    counts[b] += 1
        return [{"lo": lo, "hi": hi, "selected": counts[i]}
                for i, (lo, hi) in enumerate(BANDS)]


def sample_from_dump(*, per_band: int = PER_BAND, month: Optional[str] = None,
                     max_bytes: int = MAX_COMPRESSED_BYTES,
                     self_handles: Iterable[str] = (),
                     progress: Optional[Callable[[str], None]] = None,
                     ) -> tuple[str, list[str], dict]:
    """Download a prefix of the Lichess monthly dump, select the sample, and
    return (month, selected PGN blocks, stats). The downloaded prefix is
    removed before returning."""
    say = progress or (lambda _m: None)
    month = month or latest_month()
    url = dump_url(month)
    tmp = Path(tempfile.mkstemp(suffix=".pgn.zst", prefix="lichess-ref-")[1])
    try:
        last_report = [0.0]

        def on_download(got: int, total: int) -> None:
            now = time.monotonic()
            if now - last_report[0] >= 2.0 or got >= total:
                last_report[0] = now
                say(f"downloading {got / 1e6:.0f} / {total / 1e6:.0f} MB "
                    f"of {month} dump")

        got = download_slice(url, max_bytes, tmp, progress=on_download)
        say(f"downloaded {got / 1e6:.0f} MB of {month} dump (prefix)")
        sampler = Sampler(per_band=per_band, self_handles=self_handles)
        # scan the whole downloaded window: the hash-ordered selection must
        # see every candidate to stay uniform (no early stop on quotas)
        for scanned, block in enumerate(iter_blocks(_decompressed_lines(tmp)), 1):
            sampler.offer(block)
            if scanned % 5000 == 0:
                say(f"sampling: scanned={sampler.scanned} "
                    f"selected={len(sampler.selected())}")
        selected = sampler.selected()
        stats = {"month": month, "scanned": sampler.scanned,
                 "eligible": sampler.eligible, "selected": len(selected),
                 "bands": sampler.band_counts(), "complete": sampler.done()}
        return month, selected, stats
    finally:
        tmp.unlink(missing_ok=True)


# ---------------------------------------------------------------- pool views

def _band_label(lo: int, hi: Optional[int]) -> str:
    return f"{lo}-{hi - 1}" if hi is not None else f"{lo}+"


def pool_bands(conn: sqlite3.Connection,
               policy: str = "chesscom_like_v2") -> dict:
    """Reference-pool summary for the fair-play page: analyzed games/slots
    (games carrying labels for `policy`) split into the 200-Elo display
    bands, with the share that came from the Lichess reference sample."""
    empty = {"games": 0, "reference_games": 0, "slots": 0,
             "reference_slots": 0, "bands": []}
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (policy,)).fetchone()
    if not pol:
        return empty
    from .fairplay import POOL_GAME_COND
    rows = conn.execute(
        f"""SELECT g.id AS gid, g.is_reference AS is_ref,
                   MAX(CASE WHEN gp.color='white' THEN gp.rating END) AS wr,
                   MAX(CASE WHEN gp.color='black' THEN gp.rating END) AS br
            FROM game g
            JOIN game_player gp ON gp.game_id = g.id
            WHERE g.rules='chess'
              AND {POOL_GAME_COND}
              AND EXISTS (SELECT 1 FROM move m
                          JOIN move_label ml ON ml.move_id = m.id
                          WHERE m.game_id = g.id AND ml.policy_id = ?)
            GROUP BY g.id""",
        (pol["id"],)).fetchall()
    bands = [{"lo": lo, "hi": hi, "slots": 0, "reference_slots": 0}
             for lo, hi in DISPLAY_BANDS]

    def add(rating: Optional[int], is_ref: bool) -> None:
        if rating is None:
            return
        for i, (lo, hi) in enumerate(DISPLAY_BANDS):
            if rating >= lo and (hi is None or rating < hi):
                bands[i]["slots"] += 1
                if is_ref:
                    bands[i]["reference_slots"] += 1
                return

    games = ref_games = slots = ref_slots = 0
    for r in rows:
        is_ref = bool(r["is_ref"])
        games += 1
        ref_games += int(is_ref)
        for rating in (r["wr"], r["br"]):
            if rating is None:
                continue
            slots += 1
            ref_slots += int(is_ref)
            add(rating, is_ref)
    return {"games": games, "reference_games": ref_games,
            "slots": slots, "reference_slots": ref_slots, "bands": bands}


def _app_settings(conn: sqlite3.Connection) -> dict:
    row = conn.execute(
        "SELECT settings FROM app_config WHERE id=1").fetchone()
    if not row:
        return {}
    try:
        data = json.loads(row["settings"])
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def get_meta(conn: sqlite3.Connection) -> dict:
    """Stored reference metadata (month, per_band, built_utc, prompt flags)."""
    meta = _app_settings(conn).get(META_KEY)
    return dict(meta) if isinstance(meta, dict) else {}


def update_meta(conn: sqlite3.Connection, patch: dict) -> dict:
    """Merge `patch` into the fair-play reference metadata in app_config;
    unrelated settings in the shared JSON row are preserved."""
    data = _app_settings(conn)
    meta = dict(data.get(META_KEY)) if isinstance(data.get(META_KEY), dict) else {}
    meta.update(patch)
    data[META_KEY] = meta
    conn.execute(
        "INSERT INTO app_config (id, settings) VALUES (1,?) "
        "ON CONFLICT(id) DO UPDATE SET settings=excluded.settings",
        (json.dumps(data),))
    conn.commit()
    return meta


def _prompt_state(conn: sqlite3.Connection, *, now_ms: Optional[int] = None,
                  policy: str = "chesscom_like_v2") -> dict:
    pool = pool_bands(conn, policy)
    meta = get_meta(conn)
    ref_games = int(pool.get("reference_games") or 0)
    per_band = meta.get("per_band")
    per_band = int(per_band) if isinstance(per_band, (int, float)) else None
    built_utc = meta.get("built_utc")
    built_utc = int(built_utc) if isinstance(built_utc, (int, float)) else None
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    age_days = ((now - built_utc) / 86_400_000) if built_utc else None
    stale = bool(ref_games > 0 and (
        built_utc is None or (age_days is not None and age_days > STALE_AFTER_DAYS)))
    incomplete = bool(ref_games > 0 and (per_band is None or per_band < PER_BAND))
    prompt_dismissed = bool(meta.get("prompt_dismissed"))
    update_key = f"{built_utc or 0}:{per_band or 0}:{PER_BAND}"
    update_dismissed = meta.get("update_prompt_dismissed") == update_key
    return {
        "pool": pool,
        "target_per_band": PER_BAND,
        "per_band": per_band,
        "month": meta.get("month"),
        "built_utc": built_utc,
        "age_days": round(age_days, 1) if age_days is not None else None,
        "stale": stale,
        "incomplete": incomplete,
        "should_prompt": ref_games == 0 and not prompt_dismissed,
        "should_update": ref_games > 0 and (incomplete or stale) and not update_dismissed,
        "prompt_dismissed": prompt_dismissed,
        "update_prompt_key": update_key,
    }


def sample_status(conn: sqlite3.Connection, *, now_ms: Optional[int] = None,
                  policy: str = "chesscom_like_v2") -> dict:
    """Pool summary + sample freshness/prompt state for the UI."""
    return _prompt_state(conn, now_ms=now_ms, policy=policy)


def dismiss_prompt(conn: sqlite3.Connection, kind: str = "first") -> dict:
    """Stop proposing the sample at launch (kind='first') or the current
    refresh (kind='update'). Settings remains available either way."""
    if kind == "update":
        state = _prompt_state(conn)
        update_meta(conn, {"update_prompt_dismissed": state["update_prompt_key"]})
    else:
        update_meta(conn, {"prompt_dismissed": True})
    return sample_status(conn)


def purge(conn: sqlite3.Connection) -> dict:
    """Remove the Lichess reference sample (game.is_reference=1) and
    everything that hangs off those games: moves + labels, per-game rows
    (players, payload links, openings, analysis state, coach/chat text,
    visits/favorites/accuracy), and the raw payloads only the sample linked.
    Positions, evaluations and embeddings still used by any remaining move
    stay; those only the sample used are dropped (freeing their rows — the
    CLI `--purge` runs VACUUM afterwards to give the space back to the OS).
    Self games, their payloads/positions and the self player are never
    touched. Idempotent. Returns counts of what was deleted."""
    ref_games = "SELECT id FROM game WHERE is_reference=1"
    n_games = conn.execute(f"SELECT COUNT(*) c FROM game WHERE is_reference=1"
                           ).fetchone()["c"]
    if not n_games:
        return {"games": 0, "moves": 0, "positions": 0, "evaluations": 0,
                "payloads": 0}
    ref_moves = f"SELECT id FROM move WHERE game_id IN ({ref_games})"
    n_moves = conn.execute(f"SELECT COUNT(*) c FROM move WHERE game_id IN ({ref_games})"
                           ).fetchone()["c"]
    n_evals = 0
    # payloads referenced by reference games (a temp table survives until we
    # drop it — the game_payload links are deleted right below)
    conn.execute("DROP TABLE IF EXISTS temp._ref_payloads")
    conn.execute(f"""CREATE TEMP TABLE _ref_payloads AS
                     SELECT DISTINCT payload_id FROM game_payload
                     WHERE game_id IN ({ref_games})""")
    conn.execute(f"DELETE FROM move_label WHERE move_id IN ({ref_moves})")
    conn.execute(f"DELETE FROM drill_state WHERE move_id IN ({ref_moves})")
    conn.execute(f"DELETE FROM move WHERE game_id IN ({ref_games})")
    for table in ("moment_coach", "game_coach", "game_chat", "coach_request",
                  "game_lichess_accuracy", "game_visit", "game_favorite",
                  "analysis_state", "opening", "game_payload", "game_player"):
        conn.execute(f"DELETE FROM {table} WHERE game_id IN ({ref_games})")
    conn.execute("DELETE FROM game WHERE is_reference=1")
    n_payloads = conn.execute(
        """DELETE FROM raw_payload
           WHERE id IN (SELECT payload_id FROM temp._ref_payloads)
             AND id NOT IN (SELECT payload_id FROM game_payload)"""
    ).rowcount
    conn.execute("DROP TABLE temp._ref_payloads")
    # positions no remaining move plays (or reaches) are dead weight
    conn.execute("DROP TABLE IF EXISTS temp._used_positions")
    conn.execute("""CREATE TEMP TABLE _used_positions AS
                    SELECT played_position_id AS id FROM move
                    UNION SELECT next_position_id FROM move""")
    conn.execute("DROP TABLE IF EXISTS temp._dead_positions")
    conn.execute("""CREATE TEMP TABLE _dead_positions AS
                    SELECT p.id FROM position p
                    WHERE p.id NOT IN (SELECT id FROM temp._used_positions)""")
    n_evals = conn.execute(
        """DELETE FROM evaluation
           WHERE position_id IN (SELECT id FROM temp._dead_positions)"""
    ).rowcount
    conn.execute(
        """DELETE FROM position_embedding
           WHERE position_id IN (SELECT id FROM temp._dead_positions)""")
    conn.execute(
        """DELETE FROM maia_move
           WHERE position_id IN (SELECT id FROM temp._dead_positions)""")
    n_pos = conn.execute(
        """DELETE FROM position
           WHERE id IN (SELECT id FROM temp._dead_positions)"""
    ).rowcount
    conn.execute("DROP TABLE temp._dead_positions")
    conn.execute("DROP TABLE temp._used_positions")
    conn.commit()
    from . import fairplay
    fairplay.invalidate_level_cache()
    return {"games": n_games, "moves": n_moves, "positions": n_pos,
            "evaluations": n_evals, "payloads": n_payloads}


# ---------------------------------------------------------------- build

def _self_handles(conn: sqlite3.Connection) -> list[str]:
    """Every handle the session owns: the self player's and each linked
    account's (a second source's handle lives only on its account row)."""
    rows = conn.execute(
        """SELECT source_username AS h FROM player
           WHERE kind='self' AND source_username IS NOT NULL
           UNION SELECT username AS h FROM account""")
    return [r["h"] for r in rows if r["h"]]


def build(db_path: str | Path, *, per_band: int = PER_BAND,
          month: Optional[str] = None,
          max_bytes: int = MAX_COMPRESSED_BYTES,
          workers: Optional[int] = None, batch: int = 100,
          cache: Optional[str | Path] = None,
          progress: Optional[Callable[[str], None]] = None) -> dict:
    """Sample, ingest and engine-analyze the Lichess reference games into the
    database. Additive only: existing games are untouched; reference games
    carry is_reference=1 and never attach to the self player. Idempotent:
    re-running skips already-ingested games and reuses cached evaluations."""
    say = progress or print
    conn = open_db(db_path)
    conn.execute("PRAGMA busy_timeout = 15000;")
    pool: Optional[StockfishPool] = None
    try:
        handles = _self_handles(conn)
        cached: Optional[list[str]] = None
        if cache:
            cp = Path(cache)
            if cp.is_file():
                try:
                    cached = json.loads(cp.read_text())
                    say(f"reusing cached sample ({len(cached)} games) from {cp}")
                except Exception:
                    cached = None
        if cached is not None:
            blocks = cached
            stats = {"cached": True, "selected": len(blocks)}
        else:
            month, blocks, stats = sample_from_dump(
                per_band=per_band, month=month, max_bytes=max_bytes,
                self_handles=handles, progress=say)
            if cache:
                Path(cache).write_text(json.dumps(blocks))
                say(f"sample cached to {cache} ({len(blocks)} games)")
        say(f"sample: {stats}")

        adapter = LichessAdapter()
        games = []
        for block in blocks:
            try:
                games.append(adapter.parse_pgn_game(block))
            except UnsupportedGame:
                continue
        say(f"parsed {len(games)}/{len(blocks)} games")

        n_workers = workers or default_workers()
        pool = StockfishPool(n_workers=n_workers, hash_mb=384)
        analyzer = Analyzer(conn, pool)
        ingestor = Ingestor(conn, {h: h for h in handles}, reference=True)
        policy = ChessComLikeV2()

        ingested = analyzed = positions_total = 0
        t0 = time.time()
        n_batches = (len(games) + batch - 1) // batch
        for bi in range(n_batches):
            chunk = games[bi * batch:(bi + 1) * batch]
            res = ingestor.ingest([], chunk)
            ingested += res.games_new
            q = ",".join("?" * len(chunk))
            ids = [r["id"] for r in conn.execute(
                f"""SELECT g.id FROM game g
                    WHERE g.source=? AND g.is_reference=1 AND NOT EXISTS (
                        SELECT 1 FROM analysis_state s
                        WHERE s.game_id = g.id AND s.status='complete')
                      AND g.source_game_id IN ({q})""",
                [SOURCE, *(g.source_game_id for g in chunk)])]
            if ids:
                std = analyzer.analyze(STANDARD_PARAMS, game_ids=ids,
                                       deadline_s=POSITION_DEADLINE_S)
                analyzer.label_games(ids, std.eval_run_id, policy)
                analyzer.mark_done(ids, std.eval_run_id)
                analyzed += len(ids)
                positions_total += std.positions_searched
            elapsed = time.time() - t0
            done = bi + 1
            eta = (elapsed / done) * (n_batches - done) if done else 0.0
            say(f"batch {done}/{n_batches}: new={res.games_new} analyzed+="
                f"{len(ids)} positions={positions_total} "
                f"elapsed={elapsed / 60:.1f}m eta={eta / 60:.1f}m")
            conn.commit()
        prior_month = get_meta(conn).get("month")
        update_meta(conn, {
            "built_utc": int(time.time() * 1000),
            "per_band": int(per_band),
            "month": stats.get("month") or prior_month,
            "selected": stats.get("selected"),
            "complete": stats.get("complete"),
        })
        # make sure the in-process caches drop the old reference
        from . import fairplay
        fairplay.invalidate_level_cache()
        return {"db": str(db_path), "sample": stats, "parsed": len(games),
                "ingested": ingested, "analyzed": analyzed,
                "positions_searched": positions_total,
                "elapsed_s": round(time.time() - t0, 1),
                "pool": pool_bands(conn)}
    finally:
        if pool is not None:
            pool.close()
        conn.close()


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(
        prog="python -m chessstats.reference",
        description="Build the Lichess reference sample for fair-play.")
    ap.add_argument("--db", default="var/chessstats.db")
    ap.add_argument("--per-band", type=int, default=PER_BAND)
    ap.add_argument("--month", default=None,
                    help="YYYY-MM of the dump (default: latest)")
    ap.add_argument("--max-mb", type=int, default=MAX_COMPRESSED_BYTES // 1_000_000,
                    help="max MB of the (compressed) monthly dump to stream")
    ap.add_argument("--workers", type=int, default=None,
                    help="Stockfish workers (default: CHESSSTATS_SF_WORKERS or CPU count)")
    ap.add_argument("--batch", type=int, default=100,
                    help="games analyzed per batch (progress/commit unit)")
    ap.add_argument("--cache", default=None,
                    help="JSON file holding the selected PGN blocks "
                         "(default: <db-dir>/reference_sample_<per_band>.json)")
    ap.add_argument("--purge", action="store_true",
                    help="delete the reference sample from the DB (self "
                         "games, their positions/evaluations and payloads "
                         "are untouched) and exit")
    args = ap.parse_args(argv)
    db_path = Path(args.db)
    if args.purge:
        conn = open_db(db_path)
        try:
            res = purge(conn)
            conn.execute("VACUUM")
        finally:
            conn.close()
        print(json.dumps(res, indent=1))
        return 0
    cache = args.cache
    if cache is None:
        cache = db_path.parent / f"reference_sample_{args.per_band}.json"
    res = build(db_path, per_band=args.per_band, month=args.month,
                max_bytes=args.max_mb * 1_000_000, workers=args.workers,
                batch=args.batch, cache=cache)
    print(json.dumps(res, indent=1, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
