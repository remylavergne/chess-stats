"""chess.com GameSource adapter — public archives only (no auth, no paywall).

Verified against real payloads for 'remylavergne' (design/fixtures/, captured
2026-11-30). Key facts the implementation encodes:
  * Public archive games carry NO per-move evals and NO move list — only PGN
    (D-8 amendment: the paywalled /service/v1 endpoint 502s unauthenticated).
  * time_class ('rapid'|'blitz'|'daily'|...) is a first-class field -> stored
    verbatim into the canonical TimeClass enum (D-16).
  * Clocks live in PGN comments as {[%clk H:MM:SS.s]} -> normalized here to
    CanonicalMove.clock (remaining ms after the move, D-9).
  * Archive granularity is MONTHLY: inventory ids are 'YYYY/MM'. Idempotent
    refresh relies on raw_payload content-hash dedup, not upstream diffing.
"""
from __future__ import annotations

import io
import json
import re
import time
from typing import Optional, Sequence

import chess.pgn
import httpx

from ..core.contracts import (
    CanonicalGame,
    CanonicalMove,
    CanonicalPlayerRef,
    Clock,
    GameInventoryEntry,
    GameResult,
    GameSource,
    RawPayload,
    Rules,
    TimeClass,
    UnsupportedGame,
)

SOURCE_KEY = "chesscom"
BASE = "https://api.chess.com"
UA = {"User-Agent": "chess-stats/0.1 (personal analysis, local tool)"}

_CLK_RE = re.compile(r"\[%clk\s+([\d:.]+)\]")

# Throttling + transient origin failures: 429, server errors, and the
# Cloudflare 52x family chess.com's origin throws during overload (a real
# 2026-12-15 browser hit showed "Server cooldown in 44s" + 520). Retried
# twice with a pause; Retry-After wins when chess.com sends one.
_RETRYABLE = frozenset({429, 500, 502, 503, 504,
                        520, 521, 522, 523, 524})
_RETRY_ATTEMPTS = 3          # first try + 2 retries
_SERVER_ERROR_BACKOFF_S = 5.0
_MAX_RETRY_AFTER_S = 60.0


def _retry_delay_s(resp: httpx.Response, fallback: float) -> float:
    raw = resp.headers.get("Retry-After")
    if raw is not None:
        try:
            return min(max(float(raw), 0.0), _MAX_RETRY_AFTER_S)
        except ValueError:
            pass
    return fallback

_DRAW_RESULTS = {"stalemated", "agreed", "repetition", "insufficient"}
_RULES_MAP = {"chess": Rules.CHESS, "chess960": Rules.CHESS960}
_TIME_CLASS_MAP = {
    "ultrashot": TimeClass.ULTRASHOT,
    "bullet": TimeClass.BULLET,
    "blitz": TimeClass.BLITZ,
    "rapid": TimeClass.RAPID,
    "classical": TimeClass.CLASSICAL,
    "daily": TimeClass.DAILY,
}


def _clk_to_ms(raw: str) -> Optional[int]:
    """'0:09:59.8' / '0:01:59' / '12.3' -> ms remaining (after move)."""
    parts = raw.strip().split(":")
    try:
        if len(parts) == 3:
            h, m, s = parts
        elif len(parts) == 2:
            h, m, s = "0", parts[0], parts[1]
        else:
            return None
        return int((int(h) * 3600 + int(m) * 60 + float(s)) * 1000)
    except ValueError:
        return None


def _pgn_start_ms(pgn: str) -> Optional[int]:
    """chess.com archive games often LACK start_time (518/525 in real data);
    UTCDate/UTCTime headers are present on every game -> authoritative."""
    d = re.search(r'\[UTCDate "(\d{4})\.(\d{2})\.(\d{2})"\]', pgn)
    t = re.search(r'\[UTCTime "(\d{2}):(\d{2}):(\d{2})"\]', pgn)
    if not (d and t):
        return None
    import datetime
    dt = datetime.datetime(*map(int, d.groups()), *map(int, t.groups()),
                           tzinfo=datetime.timezone.utc)
    return int(dt.timestamp() * 1000)


def _pgn_fen_header(pgn: str) -> Optional[str]:
    m = re.search(r'\[FEN "([^"]+)"\]', pgn)
    return m.group(1) if m else None


def _pgn_termination(pgn: str) -> Optional[str]:
    m = re.search(r'\[Termination "([^"]*)"\]', pgn)
    return (m.group(1) or None) if m else None


def _result_of(white: dict, black: dict) -> GameResult:
    wr, br = white.get("result", ""), black.get("result", "")
    if wr == "win":
        return GameResult.WHITE
    if br == "win":
        return GameResult.BLACK
    if wr in _DRAW_RESULTS or br in _DRAW_RESULTS:
        return GameResult.DRAW
    return GameResult.UNKNOWN


def _parse_moves(pgn: str) -> list[CanonicalMove]:
    """Walk the PGN mainline with python-chess; full geometry (D-19) and
    clock per node comment ({[%clk ...]}). Only called for rules==CHESS
    (python-chess cannot legally replay chess960 castling)."""
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None:
        return []
    moves: list[CanonicalMove] = []
    for ply, node in enumerate(game.mainline()):
        mv = node.move
        pre = node.parent.board()
        m = _CLK_RE.search(node.comment or "")
        ms = _clk_to_ms(m.group(1)) if m else None
        pawn = pre.piece_at(mv.from_square)
        piece_sym = pawn.symbol().lower() if pawn else "p"
        is_castle = (pawn is not None and pawn.piece_type == chess.KING
                     and abs(chess.square_file(mv.from_square)
                             - chess.square_file(mv.to_square)) >= 2)
        moves.append(
            CanonicalMove(
                ply=ply,
                san=node.san(),
                uci=mv.uci(),
                from_sq=chess.square_name(mv.from_square),
                to_sq=chess.square_name(mv.to_square),
                piece=piece_sym,
                clock=Clock(ms) if ms is not None else None,
                is_capture=pre.is_capture(mv),
                gave_check=node.board().is_check(),
                is_castle=is_castle,
                promotion=chess.piece_symbol(mv.promotion).lower() if mv.promotion else None,
            )
        )
    return moves


class ChessComAdapter(GameSource):
    source_key = SOURCE_KEY

    def __init__(self, client: Optional[httpx.Client] = None) -> None:
        # follow_redirects: chess.com 301s uppercase usernames to the
        # lowercase profile URL; without it every "Mei"-style lookup dies
        # with raise_for_status on the 301.
        self._client = client or httpx.Client(timeout=30.0, follow_redirects=True)

    def _get(self, url: str) -> httpx.Response:
        """GET with polite retry on throttling / transient errors. 429 and
        5xx (Cloudflare 52x included) are retried twice, honoring
        Retry-After when sent; anything else (404 included) returns at once.
        Callers keep raise_for_status as before."""
        for attempt in range(_RETRY_ATTEMPTS):
            r = self._client.get(url, headers=UA)
            if r.status_code not in _RETRYABLE or attempt == _RETRY_ATTEMPTS - 1:
                return r
            fallback = (self.rate_policy()["backoff_on_429_s"]
                        if r.status_code == 429 else _SERVER_ERROR_BACKOFF_S)
            time.sleep(_retry_delay_s(r, fallback))
        raise RuntimeError("unreachable")

    # ------------------------------------------------------------- capability

    def capabilities(self) -> dict:
        return {
            "incremental": False,          # monthly archives; dedupe by payload hash
            "foreign_evals": False,        # public API: no evals (D-8 amendment)
            "rules": [Rules.CHESS, Rules.CHESS960],
            "needs_clocks": False,
            "auth_required": False,
        }

    def rate_policy(self) -> dict:
        return {"requests_per_min": 60, "backoff_on_429_s": 30, "polite_sleep_s": 0.75}

    # -------------------------------------------------------------- inventory

    def validate_account(self, account: str) -> None:
        """Raise LookupError if chess.com has no such handle (404)."""
        r = self._get(f"{BASE}/pub/player/{account}")
        if r.status_code == 404:
            raise LookupError(f"no such chess.com account: {account}")
        r.raise_for_status()

    def list_inventory(self, account: str,
                       since_utc_ms: Optional[int]) -> list[GameInventoryEntry]:
        r = self._get(f"{BASE}/pub/player/{account}/games/archives")
        r.raise_for_status()
        entries = []
        for url in r.json()["archives"]:
            ym = url.rsplit("/games/", 1)[1]          # 'YYYY/MM'
            entries.append(GameInventoryEntry(source_game_id=ym,
                                              last_modified_utc_ms=0))  # upstream unknown
        return entries

    def fetch_stats(self, account: str) -> dict:
        """What chess.com publishes for the account today: per-time-class
        rating/best/games, normalized to {time_class: {"rating", "best",
        "games"}} (API keys carry a "chess_" prefix; games = win+loss+draw).
        Raises httpx errors on failure — callers decide what stale means."""
        r = self._get(f"{BASE}/pub/player/{account}/stats")
        r.raise_for_status()
        out: dict[str, dict] = {}
        for key, v in r.json().items():
            if not isinstance(v, dict) or "last" not in v:
                continue
            rec = v.get("record") or {}
            out[key.removeprefix("chess_")] = {
                "rating": v["last"].get("rating"),
                "best": (v.get("best") or {}).get("rating"),
                "games": sum(rec.get(x, 0) for x in ("win", "loss", "draw")),
            }
        return out

    # ------------------------------------------------------------------ fetch

    def fetch_recent(self, account: str, limit: int = 20) -> tuple[list[RawPayload], list[CanonicalGame]]:
        """The account's `limit` MOST RECENT games. chess.com exposes only
        monthly archives, and archives list games OLDEST-FIRST (verified on
        the fixtures), so the recent months are walked newest-first, games
        are collected until `limit` is reached, and the result is re-sorted
        by start time newest-first before slicing — a plain truncate would
        keep the month's OLDEST games instead. Payloads stay the verbatim
        month archives. Used by the fair-play subject check."""
        payloads: list[RawPayload] = []
        games: list[CanonicalGame] = []
        inv = self.list_inventory(account, None)
        months = [e.source_game_id for e in inv]      # YYYY/MM, oldest-first
        for ym in reversed(months):
            if len(games) >= limit:
                break
            if payloads:
                time.sleep(self.rate_policy()["polite_sleep_s"])
            url = f"{BASE}/pub/player/{account}/games/{ym}"
            r = self._get(url)
            r.raise_for_status()
            parsed = self.parse_archive(r.content)
            payloads.append(RawPayload(
                kind="archive", url=url, content=r.content,
                source=SOURCE_KEY, fetched_utc_ms=int(time.time() * 1000),
                source_game_ids=[g.source_game_id for g in parsed]))
            games.extend(parsed)
        games.sort(key=lambda g: g.start_utc_ms, reverse=True)
        return payloads, games[:limit]

    def fetch(self, account: str,
              source_game_ids: Sequence[str]) -> tuple[list[RawPayload], list[CanonicalGame]]:
        payloads: list[RawPayload] = []
        games: list[CanonicalGame] = []
        for i, ym in enumerate(source_game_ids):
            if i:
                # courtesy: stay well under chess.com's public-API tolerance
                # (rate_policy.polite_sleep_s); month-diff in the API layer
                # already keeps request counts to one per new month.
                time.sleep(self.rate_policy()["polite_sleep_s"])
            url = f"{BASE}/pub/player/{account}/games/{ym}"
            r = self._get(url)
            r.raise_for_status()
            parsed = self.parse_archive(r.content)
            payloads.append(RawPayload(
                kind="archive", url=url, content=r.content,
                source=SOURCE_KEY, fetched_utc_ms=int(time.time() * 1000),
                source_game_ids=[g.source_game_id for g in parsed],
            ))
            games.extend(parsed)
        return payloads, games

    # -------------------------------------------------------- normalization

    def parse_archive(self, content: bytes) -> list[CanonicalGame]:
        """Pure: archive JSON bytes -> CanonicalGames (unit-testable offline)."""
        out: list[CanonicalGame] = []
        for g in json.loads(content)["games"]:
            rules = _RULES_MAP.get(g.get("rules", "chess"))
            if rules is None:
                raise UnsupportedGame(f"chess.com rules={g.get('rules')!r}")
            white, black = g["white"], g["black"]
            pgn = g["pgn"]
            moves = _parse_moves(pgn) if rules is Rules.CHESS else []
            out.append(
                CanonicalGame(
                    source=SOURCE_KEY,
                    source_game_id=g["uuid"],
                    pgn=pgn,
                    rules=rules,
                    start_fen=g.get("initial_setup")
                    or _pgn_fen_header(pgn)
                    or "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    time_class=_TIME_CLASS_MAP.get(g.get("time_class", ""), TimeClass.UNKNOWN),
                    time_control=g.get("time_control"),
                    rated=g.get("rated"),
                    start_utc_ms=_pgn_start_ms(pgn) or int(g.get("start_time", 0)) * 1000,
                    end_utc_ms=int(g["end_time"]) * 1000 if g.get("end_time") else None,
                    result=_result_of(white, black),
                    termination=_pgn_termination(pgn),
                    white=CanonicalPlayerRef(SOURCE_KEY, white["username"], white.get("rating")),
                    black=CanonicalPlayerRef(SOURCE_KEY, black["username"], black.get("rating")),
                    moves=moves,
                    source_extra={
                        "url": g.get("url"),
                        "eco_url": g.get("eco"),
                        "accuracies": g.get("accuracies"),   # site's own: reference only, D-8
                        "site_result": {"white": white.get("result"), "black": black.get("result")},
                    },
                )
            )
        return out
