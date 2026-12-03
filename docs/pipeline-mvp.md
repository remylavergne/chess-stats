# MVP Pipeline Spec (phase 1)

Goal: refresh → games in SQLite → Stockfish labels → viewer with badges.
Acceptance: a chess.com username, one click, and within budget every new
game gets a playable board with colored move badges + eval bar.

## Components (each independently testable)

### P1. Fetch (`job:fetch`)
- Input: `account(source='chesscom', username)`.
- `GET /pub/player/{u}/games/archives` → list of archive URLs.
- Diff vs. `game(source, source_game_id)` + `raw_payload` per archive URL
  (chess.com appends to monthly archives; re-fetch an archive only if its
  game count last_modified changed — store last-seen count in `source_extra`
  of a marker row).
- Fetch changed archives (≤ ~1 req/s, polite sleep, backoff on 429),
  archive payload verbatim into `raw_payload` BEFORE parsing.
- Lichess later = same job kind, different adapter. MVP ships the
  `GameSource` interface with only `chesscom` registered.
- Resume: cursor = {archive_url, byte_offset/game_index}.

### P2. Ingest (`job:ingest`)
- Parse `games[]` JSON → `CanonicalGame` (adapter) — clocks normalized to
  `clock_ms`, `evals[]` (chess.com per-move evals) kept as foreign-eval candidates.
- python-chess replays PGN → position/move graph:
  - upsert `position` by normalized FEN (hash64 computed on insert);
  - insert `move` rows with geometry flags (capture/check/piece);
  - `game_player`: upsert `player` rows for self + opponents by
    (source, username);
  - store chess.com `evals[]` as `evaluation` rows under
    `provider='chesscom_eval'` run (D-8) — instant labels for the UI while
    Stockfish works through the queue.
- Idempotent upsert on `(source, source_game_id)`; re-ingest same payload
  is a no-op. Queue every new game into `analysis_state`.
- Failure policy: one malformed game → `job.error` note + skip, never abort
  the batch; game marked for review in `source_extra`.

### P3. Analyze (`job:analyze`)
- Worker pool: N = physical cores − 1, one Stockfish process each
  (UCI, `SetOption` for threads=1/multi_pv=1, NNUE default).
- Per game, forward walk of `move.played_position`:
  1. if `(fen, eval_run)` cached → skip engine call (huge win: shared openings);
  2. else `go depth 15` (blitz/rapid) — budget per D-11, revisit with volume;
  3. write `evaluation` immediately (crash-resilient, resumable via
     `analysis_state.plies_done`).
- Brilliant pass (same run, second phase): only plies where
  `is_sac OR is_only_move` (from standard pass) → `go depth 20+` with
  multi_pv; record `found_at_depth`.
- Label pass per game: `LabelPolicy('chesscom_like_v1')` over adjacent evals
  → `move_label`. Import-label pass first from chesscom_eval rows so games
  are viewable before Stockfish reaches them.
- Variant games: `status='skipped_variant'`, shown in UI without badges.
- Throughput expectation (M-series): ~5–15 positions/s/process at d15.
  Measure on 100 games before first full run; that number sizes the backlog
  ETA and whether depth 15 survives (D-11/D-12 open).

### P4. Viewer (UI slice of MVP)
- React + Vite + TS + Tailwind + shadcn/ui; Chessground board;
  move list with badge colors (blunder red, mistake orange, inaccuracy
  yellow, good/excellent green, brilliant cyan — chess.com language).
- Eval bar from `evaluation.cp` (logistic curve), PV shown on hover/click.
- Endpoints: `GET /games`, `GET /games/{id}/analysis?run=&policy=`,
  `POST /refresh` (queues P1→P3), `GET /jobs/{id}` for progress.

## Explicit MVP non-goals
Dashboards, habit/embedding layer, coach reports, lichess, Tauri,
opening-book table population (book assignment can be a phase-1.5 add —
`opening` table exists, stays empty in MVP).

## Definition of done (MVP)
1. Refresh twice: second run fetches nothing, writes nothing (idempotency).
2. Kill -9 the analyzer mid-backlog; restart resumes, zero lost/dup evals.
3. Spot-check ~10 analyzed games against chess.com's own analysis:
   label distribution within tolerance → threshold tuning pass (D-7).
4. Clock values in DB match the PGN comments (clock fidelity, D-9).
5. Viewer: any game renders, badges + eval bar, scrub moves forward/back.

## Build order (dependency-honest)
schema apply → chesscom adapter (inventory+fetch+normalize, unit-tested
against one archived real payload) → ingest (python-chess replay,
idempotency test) → stockfish provider (cache + worker pool) →
LabelPolicy v1 (pure unit tests, golden moves) → API → viewer → coach
stats later.
