"""Adapter contracts — design-as-code v1 (no implementation, types + ABCs only).

The extensibility spine: chess.com / lichess / PGN-folder are plugins.
The core (ingest, analysis, stats, coach) speaks only canonical domain types.

Layer boundaries
================
    GameSource adapter      fetches + normalizes one site's game records
    EvalProvider            evaluates positions (Stockfish UCI, foreign cloud evals)
    LabelPolicy             pure function: (evals around a move) -> label
    CoachSynthesizer        LLM: deterministic stats JSON -> report prose

Invariants (see docs/data-model.md):
  * Adapters NEVER write to the DB; they return canonical records + raw
    payloads; the ingestor owns all writes/upserts.
  * EvalProvider results carry full provenance; nothing is overwritten.
  * The LLM never touches move judgments; only the LabelPolicy (pure, tested)
    turns engine numbers into labels.
  * All contracts are versioned: bump the version field on breaking change.
"""
from __future__ import annotations

import abc
from dataclasses import dataclass, field
from enum import Enum
from typing import Iterable, Iterator, Optional, Sequence


# ------------------------------------------------------------ canonical types


class Rules(str, Enum):
    CHESS = "chess"
    CHESS960 = "chess960"          # seen in real remylavergne data
    # variants must be enumerated before any adapter may return them
    ATOMIC = "atomic"
    THREE_CHECK = "3check"
    HORDE = "horde"
    KING_OF_THE_HILL = "king_of_the_hill"
    ANTICHESS = "antichess"


class TimeClass(str, Enum):
    """Canonical pace class; adapters normalize their own time-control
    vocabulary to this (D-16). User-facing 'games by type' hangs here."""
    ULTRASHOT = "ultrashot"
    BULLET = "bullet"
    BLITZ = "blitz"
    RAPID = "rapid"
    CLASSICAL = "classical"
    DAILY = "daily"
    UNKNOWN = "unknown"


class GameResult(str, Enum):
    WHITE = "white"
    BLACK = "black"
    DRAW = "draw"
    UNKNOWN = "unknown"


class AnalysisPhase(str, Enum):
    """Which engine budget a position gets (policy lives in eval_run params)."""
    STANDARD = "standard"      # e.g. depth 15, all moves
    BRILLIANT_PASS = "brilliant"  # deep re-check of sac / only-move candidates


@dataclass(frozen=True)
class Clock:
    """Clock remaining AFTER the move, milliseconds. Source clock encodings
    are normalized at the adapter edge — never stored raw (PGN comment stays)."""
    remaining_ms: int


@dataclass(frozen=True)
class CanonicalMove:
    """A move in canonical chess semantics (source-independent). Geometry is
    adapter-provided because the adapter already walks the board; the ingestor
    must not replay just to recompute it (D-19: explanations need geometry)."""
    ply: int                    # 0-based
    san: str
    uci: str
    from_sq: str
    to_sq: str
    piece: str                  # p n b r q k -- piece that moved
    clock: Optional[Clock] = None       # None for OTB / clockless sources
    is_capture: bool = False
    gave_check: bool = False
    is_castle: bool = False
    promotion: Optional[str] = None     # piece letter, None otherwise


@dataclass(frozen=True)
class CanonicalPlayerRef:
    source: str                 # account source, e.g. 'chesscom'
    username: str
    rating: Optional[int] = None
    title: Optional[str] = None


@dataclass(frozen=True)
class CanonicalGame:
    """One complete game in source-agnostic form. THE adapter output type."""
    source: str                 # 'chesscom' | 'lichess' | 'pgn'
    source_game_id: str         # opaque site id
    pgn: str                    # canonical PGN (ingestor parses with python-chess)
    rules: Rules
    start_fen: str              # authoritative start position (variants, 960, OTB)
    time_class: TimeClass       # canonical pace class (D-16)
    time_control: Optional[str] # raw-ish canonical form '600' | '300+3' | None
    rated: Optional[bool]
    start_utc_ms: int
    end_utc_ms: Optional[int]
    result: GameResult
    termination: Optional[str]
    white: CanonicalPlayerRef
    black: CanonicalPlayerRef
    moves: Sequence[CanonicalMove]
    # site-provided per-move evals. NOTE (D-8 amendment, 2026-11-30): chess.com
    # PUBLIC archives contain NO evals — the paywalled service endpoint does,
    # but it 502s unauthenticated. So for chess.com this stays empty; only
    # lichess provides free evals (cloud evals in its own API export).
    foreign_evals: Sequence[Optional[int]] = ()   # centipawns, white-POV, per ply
    source_extra: dict = field(default_factory=dict)


@dataclass(frozen=True)
class GameInventoryEntry:
    """Cheap diffable list entry: what exists upstream and when it changed."""
    source_game_id: str
    last_modified_utc_ms: int


@dataclass(frozen=True)
class RawPayload:
    kind: str                   # 'archive_index' | 'archive' | 'game_json' | 'pgn'
    url: Optional[str]
    content: bytes
    source: str                 # adapter's source_key (stored in raw_payload.source)
    fetched_utc_ms: int = 0     # set by the fetcher; the ingestor stores it
    # source_game_ids contained in this payload -> the ingestor can link
    # game_payload to the payload(s) that actually carry each game.
    source_game_ids: Sequence[str] = ()


@dataclass(frozen=True)
class Evaluation:
    """One engine evaluation of one position. Sign = side-to-move POV."""
    fen: str
    cp: Optional[int]
    mate_in: Optional[int]
    depth: int
    nps: Optional[int]
    pv_uci: Sequence[str]
    first_found_depth: Optional[int] = None   # depth at which pv's best move
    # first became the engine's top line -> brilliant evidence (D-11)


# ------------------------------------------------------------- eval provenance


@dataclass(frozen=True)
class EvalRunSpec:
    """Provenance header for an analysis campaign; maps to eval_run table.
    provider='stockfish' for our engine; 'chesscom_eval'/'lichess_cloud' for
    foreign per-move evals imported as cached rows (MVP short-circuit)."""
    provider: str
    engine_name: Optional[str]
    engine_version: Optional[str]
    params: dict                # {depth, movetime_ms, multi_pv, threads, ...}
    phases: Sequence[AnalysisPhase] = (AnalysisPhase.STANDARD,)


# ------------------------------------------------------------ source adapters


class GameSource(abc.ABC):
    """Plugin surface for a game source (chess.com, lichess, PGN folder).

    Contract:
      * Return canonical records + raw payloads; NEVER write to the DB.
      * Honor rate_policy; the orchestrator enforces it.
      * fetch() payloads must be archived verbatim by the ingestor.
      * Unknown variants/rule sets: raise UnsupportedGame, never guess.
    """

    version: int = 1
    source_key: str = ""        # 'chesscom' | 'lichess' | 'pgn'

    @abc.abstractmethod
    def capabilities(self) -> dict:
        """{incremental: bool, foreign_evals: bool, rules: [Rules...],
        needs_clocks: bool, auth_required: bool}."""

    @abc.abstractmethod
    def list_inventory(self, account: str,
                       since_utc_ms: Optional[int]) -> Iterator[GameInventoryEntry]:
        """Cheap listing for diffing (chess.com: archives index;
        lichess: crosstable+games with since)."""

    @abc.abstractmethod
    def fetch(self, account: str,
              source_game_ids: Sequence[str]) -> tuple[Sequence[RawPayload], Sequence[CanonicalGame]]:
        """Download + normalize the requested games."""

    @abc.abstractmethod
    def rate_policy(self) -> dict:
        """{requests_per_min: int, backoff_on_429_s: int, polite_sleep_s: float}."""


class UnsupportedGame(Exception):
    """Adapter refuses: rules/variant/time-control it must not guess about."""


# ---------------------------------------------------------- eval providers


class EvalProvider(abc.ABC):
    """Evaluates positions. Implementations: StockfishUciPool (v1),
    ChessComEvalImport / LichessCloudImport (foreign cached rows)."""

    version: int = 1

    @abc.abstractmethod
    def spec(self) -> EvalRunSpec:
        """Provenance for results produced by this provider instance."""

    @abc.abstractmethod
    def evaluate(self, fens: Iterable[str]) -> Iterator[Evaluation]:
        """Batch evaluate; implementations MUST consult the position cache
        (evaluation table) before computing and MUST NOT persist results —
        the orchestrator writes them with provenance."""

    @abc.abstractmethod
    def supports(self, rules: Rules) -> bool:
        """False -> game enters analysis_state.skipped_variant, never silently."""


# ----------------------------------------------------------- label policies


@dataclass(frozen=True)
class AlternativeEval:
    """One multipv line at the move's position: what happens if the player
    plays `uci` instead (engine continuation, mover POV via the score line)."""
    uci: str
    evaluation: Evaluation      # pv of that line; cp/mate are MOVER POV


@dataclass(frozen=True)
class MoveEvalContext:
    """Inputs to the labeling decision: engine view around the played move.
    Evaluation.cp is side-to-move POV (engine convention):
      - `evaluation`  : position before the move -> STMe == mover
      - `played_eval` : position after the move  -> STMe == opponent (flip!)
    """
    fen: str
    san: str
    uci: str
    evaluation: Evaluation          # eval of position before the move
    played_eval: Evaluation         # eval of position after the move (opponent POV)
    best_move_uci: Optional[str]
    best_move_san: Optional[str]
    alternatives: Sequence[AlternativeEval]  # multipv 2..N at the position
    found_at_depth: Optional[int]   # depth where best first appeared (deep pass)
    is_sac: bool
    is_capture: bool
    gave_check: bool
    piece: str


@dataclass(frozen=True)
class Label:
    label: str        # blunder|mistake|inaccuracy|dubious|good|excellent|best|brilliant
    cp_loss: float
    wc_before: float
    wc_after: float
    wc_loss: float
    is_only_move: bool = False
    is_sac: bool = False
    found_at_depth: Optional[int] = None
    reason: Optional[dict] = None


class LabelPolicy(abc.ABC):
    """Pure, deterministic, versioned (definition_hash). Tuning thresholds =
    new policy id + SQL recompute. NO LLM in here — engine numbers only."""

    version: int = 1
    policy_name: str = ""

    @abc.abstractmethod
    def definition(self) -> dict:
        """Human-readable thresholds (JSON). Stored as label_policy.definition."""

    @abc.abstractmethod
    def classify(self, ctx: MoveEvalContext) -> Label:
        """Deterministic. Same input -> same label, forever."""


# ---------------------------------------------------------- coach synthesis


class CoachSynthesizer(abc.ABC):
    """LLM boundary. Input is ONLY the deterministic stats JSON; output is
    prose. The synthesizer must never receive raw moves to judge."""

    version: int = 1

    @abc.abstractmethod
    def model_id(self) -> str: ...

    @abc.abstractmethod
    def synthesize(self, stats_payload: dict, period: tuple[int, int]) -> str:
        """Returns Markdown. Persisted with stats_payload in coach_report."""
