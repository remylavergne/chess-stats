"""lichess GameSource adapter — public export API (no auth, no paywall).

Verified against live responses (2026-12-04):
  * GET /api/games/user/{name}?clocks=true streams standard PGN, newest
    first; headers: GameId, UTCDate/UTCTime, Variant ("Standard"|
    "From Position"|...), TimeControl ("180+0" | "-" for correspondence),
    Termination, WhiteRatingDiff on rated games (absent on casual).
  * clocks=true is MANDATORY: the default export has no [%clk] comments
    even for rated live games; with it they are [%clk H:MM:SS] (and
    MM:SS), already understood by _clk_to_ms.
  * GET /api/user/{name}: 200 JSON with createdAt = epoch MILLISECONDS
    (account's first game, = earliest possible watermark) / 404 unknown.
  * Cloudflare requires a User-Agent: a bare client gets 404-HTML.

Since/updated watermarks are epoch-ms strings; the orchestrator re-fetches
an overlap window and idempotency rides on game_source_key + payload hash.
"""
from __future__ import annotations

import re
import time
from typing import Optional, Sequence

import httpx

from ..core.contracts import (
    CanonicalGame,
    CanonicalPlayerRef,
    GameInventoryEntry,
    GameResult,
    GameSource,
    RawPayload,
    Rules,
    TimeClass,
    UnsupportedGame,
)
from .chesscom import (
    _clk_to_ms,
    _parse_moves,
    _pgn_fen_header,
    _pgn_start_ms,
    _pgn_termination,
)

SOURCE_KEY = "lichess"
BASE = "https://lichess.org"
UA = {"User-Agent": "chess-stats/0.1 (personal analysis, local tool)"}
PGN_ACCEPT = {"Accept": "application/x-chess-pgn"}

_STD_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

_VARIANT_MAP = {
    "standard": Rules.CHESS,
    "from position": Rules.CHESS,        # arbitrary start, standard rules
    "atomic": Rules.ATOMIC,
    "three-check": Rules.THREE_CHECK,
    "horde": Rules.HORDE,
    "king of the hill": Rules.KING_OF_THE_HILL,
    "antichess": Rules.ANTICHESS,
}
_RESULT_MAP = {"1-0": GameResult.WHITE, "0-1": GameResult.BLACK,
               "1/2-1/2": GameResult.DRAW}
_TC_SIMPLE_RE = re.compile(r"^(\d+)(?:\+(\d+))?$")
_HEADER_RES = {
    "id": re.compile(r'\[GameId "(\w+)"\]'),
    "site": re.compile(r'\[Site "https?://lichess\.org/(?:game/)?(\w+)"\]'),
    "variant": re.compile(r'\[Variant "([^"]*)"\]'),
    "tc": re.compile(r'\[TimeControl "([^"]*)"\]'),
    "event": re.compile(r'\[Event "([^"]*)"\]'),
    "result": re.compile(r'\[Result "([^"]*)"\]'),
    "white": re.compile(r'\[White "([^"]*)"\]'),
    "black": re.compile(r'\[Black "([^"]*)"\]'),
    "wrating": re.compile(r'\[WhiteElo "?([^"\]]*)"?\]'),
    "brating": re.compile(r'\[BlackElo "?([^"\]]*)"?\]'),
    "wtitle": re.compile(r'\[WhiteTitle "([^"]*)"\]'),
    "btitle": re.compile(r'\[BlackTitle "([^"]*)"\]'),
    "setup": re.compile(r'\[SetUp "1"\]'),
}


def _header(pgn: str, key: str) -> Optional[str]:
    m = _HEADER_RES[key].search(pgn)
    return m.group(1) if m else None


def _rating(raw: Optional[str]) -> Optional[int]:
    # casual games carry BlackElo "?" (verified live)
    try:
        return int(raw) if raw not in (None, "", "?") else None
    except ValueError:
        return None


def _time_class(tc: Optional[str], event: str) -> TimeClass:
    """lichess speeds are numeric base+inc (seconds); correspondence is
    TimeControl "-" (D-16 buckets mirror chess.com's)."""
    if not tc or tc == "-":
        return TimeClass.DAILY if "correspondence" in event.lower() \
            else TimeClass.UNKNOWN
    m = _TC_SIMPLE_RE.match(tc)
    if not m:                                   # "40/5400" OTB style: pace
        return TimeClass.UNKNOWN                # unknowable from the header
    t = int(m.group(1)) + 30 * int(m.group(2) or 0)
    if t < 15:
        return TimeClass.ULTRASHOT
    if t < 180:
        return TimeClass.BULLET
    if t < 600:
        return TimeClass.BLITZ
    if t < 3000:
        return TimeClass.RAPID
    return TimeClass.CLASSICAL


def _rated(pgn: str, event: str) -> Optional[bool]:
    if "[WhiteRatingDiff" in pgn or "[BlackRatingDiff" in pgn:
        return True
    e = event.lower()
    if "casual" in e:
        return False
    if "rated" in e:
        return True
    return None


def _split_stream(text: str) -> list[str]:
    """Export separates games by blank lines, but a single game ALSO has a
    blank line between its tag section and its movetext. A block that starts
    with a tag line begins a game; one that doesn't is the previous game's
    movetext, so re-merge it (movetext never starts with '[')."""
    out: list[str] = []
    for blk in re.split(r"\n[ \t]*\n", text):
        if not blk.strip():
            continue
        if blk.lstrip().startswith("["):
            out.append(blk.strip())
        elif out:
            out[-1] += "\n\n" + blk.strip()
    return out


def _end_utc_ms(start: int, tc: Optional[str],
                moves: Sequence) -> Optional[int]:
    """Live-game wall duration: each side used base + inc*k - remaining on
    its last clocked ply (k = that side's 0-based move index), clocks
    running alternately, so the game ended start + sum(both sides).
    Exact for base+inc live games; None if any ply lacks a clock (guessing
    a correspondence gap from clock math would be wrong anyway)."""
    if not moves or not tc:
        return None
    m = _TC_SIMPLE_RE.match(tc)
    if not m:
        return None
    base, inc = int(m.group(1)) * 1000, int(m.group(2) or 0) * 1000
    last: dict[int, tuple[int, int]] = {}
    for mv in moves:
        if mv.clock is None:
            return None
        last[mv.ply % 2] = (mv.ply // 2, mv.clock.remaining_ms)
    return start + sum(base + inc * k - rem for k, rem in last.values())


class LichessAdapter(GameSource):
    source_key = SOURCE_KEY

    def __init__(self, client: Optional[httpx.Client] = None) -> None:
        # no follow_redirects: lichess API URLs are canonical; Cloudflare
        # needs our UA (verified: bare client -> 404 HTML)
        self._client = client or httpx.Client(timeout=60.0)

    # ------------------------------------------------------------- capability

    def capabilities(self) -> dict:
        return {
            "incremental": True,          # since/until window export
            "foreign_evals": False,       # cloud evals not requested
            "rules": [Rules.CHESS],
            "needs_clocks": False,
            "auth_required": False,
        }

    def rate_policy(self) -> dict:
        return {"requests_per_min": 60, "backoff_on_429_s": 30,
                "polite_sleep_s": 1.0}

    # -------------------------------------------------------------- inventory

    def validate_account(self, account: str) -> None:
        """Raise LookupError if lichess has no such handle (404); propagate
        other HTTP failures as httpx errors so callers can tell offline from
        unknown."""
        r = self._client.get(f"{BASE}/api/user/{account}", headers=UA)
        if r.status_code == 404:
            raise LookupError(f"no such lichess account: {account}")
        r.raise_for_status()

    def list_inventory(self, account: str,
                       since_utc_ms: Optional[int]) -> list[GameInventoryEntry]:
        """One entry: the account's first-game ms (earliest exportable
        watermark). The orchestrator diffs against MAX(game.start_utc)."""
        r = self._client.get(f"{BASE}/api/user/{account}", headers=UA)
        r.raise_for_status()
        return [GameInventoryEntry(source_game_id=str(r.json()["createdAt"]),
                                   last_modified_utc_ms=0)]

    def fetch_perfs(self, account: str) -> dict:
        """What lichess publishes for the account today: perfs normalized to
        {time_class: {"rating", "best", "games"}}. Puzzle ratings are not a
        game class and are dropped; lichess publishes no per-class best
        (None). 0-game provisional perfs are kept with games=0 so the
        caller's most-played selection skips them."""
        r = self._client.get(f"{BASE}/api/user/{account}", headers=UA)
        r.raise_for_status()
        out: dict[str, dict] = {}
        for tc, p in (r.json().get("perfs") or {}).items():
            if tc == "puzzle" or not isinstance(p, dict):
                continue
            out[tc] = {"rating": p.get("rating"), "best": None,
                       "games": p.get("games") or 0}
        return out

    # ------------------------------------------------------------------ fetch

    def fetch_recent(self, account: str, limit: int = 20) -> tuple[list[RawPayload], list[CanonicalGame]]:
        """The account's `limit` most recent games, ONE export request
        (the API serves them newest-first; `max` caps the stream). Same
        clocks=true/opening=false params as the sync export, so the parser
        is identical. Used by the fair-play subject check."""
        url = f"{BASE}/api/games/user/{account}"
        params = {"clocks": "true", "opening": "false", "max": str(limit)}
        text = self._get_text(url, params)
        gs = []
        for block in _split_stream(text):
            try:
                gs.append(self.parse_pgn_game(block))
            except UnsupportedGame:
                continue          # skipped, never guessed; payload kept
        payloads = [RawPayload(
            kind="pgn", url=f"{url}?max={limit}", content=text.encode("utf-8"),
            source=SOURCE_KEY, fetched_utc_ms=int(time.time() * 1000),
            source_game_ids=[g.source_game_id for g in gs],
        )]
        return payloads, gs

    def fetch(self, account: str,
              source_game_ids: Sequence[str]) -> tuple[list[RawPayload], list[CanonicalGame]]:
        """source_game_ids here are watermark ms strings (from
        list_inventory or the refresh cursor): one export stream each."""
        payloads: list[RawPayload] = []
        games: list[CanonicalGame] = []
        for i, wm in enumerate(source_game_ids):
            if i:
                time.sleep(self.rate_policy()["polite_sleep_s"])
            url = f"{BASE}/api/games/user/{account}"
            # tags=false would strip the whole header block (verified): keep
            # default tags; opening=false skips the ECO-name computation only
            params = {"clocks": "true", "opening": "false", "since": wm}
            text = self._get_text(url, params)
            gs = []
            for block in _split_stream(text):
                try:
                    gs.append(self.parse_pgn_game(block))
                except UnsupportedGame:
                    continue          # skipped, never guessed; payload kept
            payloads.append(RawPayload(
                kind="pgn", url=f"{url}?since={wm}", content=text.encode("utf-8"),
                source=SOURCE_KEY, fetched_utc_ms=int(time.time() * 1000),
                source_game_ids=[g.source_game_id for g in gs],
            ))
            games.extend(gs)
        return payloads, games

    def _get_text(self, url: str, params: dict) -> str:
        """One retry on 429 after the backoff (anonymous budget is ~60
        req/min; refresh issues a handful)."""
        headers = {**UA, **PGN_ACCEPT}
        for attempt in (0, 1):
            with self._client.stream("GET", url, params=params,
                                     headers=headers) as r:
                if r.status_code == 429 and attempt == 0:
                    r.close()
                    time.sleep(self.rate_policy()["backoff_on_429_s"])
                    continue
                r.raise_for_status()
                return r.read().decode("utf-8", errors="replace")
        raise RuntimeError("unreachable")

    # -------------------------------------------------------- normalization

    def parse_pgn_game(self, pgn: str) -> CanonicalGame:
        """Pure: one exported game block -> CanonicalGame (unit-testable
        offline; fetch streams real ones)."""
        gid = _header(pgn, "id") or _header(pgn, "site")
        if not gid:
            raise UnsupportedGame("lichess game without GameId/Site id")
        variant = (_header(pgn, "variant") or "Standard").lower()
        rules = _VARIANT_MAP.get(variant)
        if rules is None:
            raise UnsupportedGame(f"lichess variant={variant!r}")
        event = _header(pgn, "event") or ""
        tc = _header(pgn, "tc")
        fen = _pgn_fen_header(pgn) if _HEADER_RES["setup"].search(pgn) else None
        start_fen = fen or _STD_START
        start = _pgn_start_ms(pgn)
        if start is None:
            raise UnsupportedGame(f"lichess game {gid} lacks UTCDate/UTCTime")
        moves = _parse_moves(pgn) if rules is Rules.CHESS else []
        return CanonicalGame(
            source=SOURCE_KEY,
            source_game_id=gid,
            pgn=pgn,
            rules=rules,
            start_fen=start_fen,
            time_class=_time_class(tc, event),
            time_control=tc if tc != "-" else None,
            rated=_rated(pgn, event),
            start_utc_ms=start,
            end_utc_ms=_end_utc_ms(start, tc, moves),
            result=_RESULT_MAP.get(_header(pgn, "result") or "", GameResult.UNKNOWN),
            termination=_pgn_termination(pgn),
            white=CanonicalPlayerRef(SOURCE_KEY, _header(pgn, "white") or "?",
                                     _rating(_header(pgn, "wrating")),
                                     _header(pgn, "wtitle")),
            black=CanonicalPlayerRef(SOURCE_KEY, _header(pgn, "black") or "?",
                                     _rating(_header(pgn, "brating")),
                                     _header(pgn, "btitle")),
            moves=moves,
            source_extra={"url": f"https://lichess.org/{gid}", "event": event},
        )
