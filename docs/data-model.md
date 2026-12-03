# Data Model

DDL source of truth: `../design/schema.sql` (apply it; this doc explains *why*).

## Table map

| Group | Tables | Notes |
|---|---|---|
| Identity | `account`, `player`, `game_player` | account = site login; player = global human; opponents get player rows from day 1 → cross-site head-to-head later, no migration |
| Games | `game`, `raw_payload`, `game_payload` | `game` has `(source, source_game_id)` unique; `raw_payload` is immutable content-addressed archive — reparse forever without refetching |
| Board graph | `position`, `move` | position = global dedup hub (normalized FEN, hash64, piece_count); move carries clocks, geometry, check/capture flags, original comment |
| Engine | `eval_run`, `evaluation` | eval_run = campaign provenance (provider, engine, params_hash); evaluation keyed `(position_id, eval_run_id, multipv)` — multipv 1 = best line, 2..N = alternatives from the same search; the cache that makes refresh cheap |
| Labels | `label_policy`, `move_label` | policy = versioned pure function; label keyed `(move_id, eval_run_id, policy_id)`; brilliant/only-move/sac flags + reason JSON |
| Openings | `opening` | source-independent book; eco + deviation ply |
| Habits | `position_embedding`, `habit_cluster`, `habit_membership` | vectors stored, k-means runs in sklearn; clusters = recurring position families |
| Coach | `coach_report` | stores BOTH stats payload and prose → reproducible, auditable reports |
| Pipeline | `job`, `analysis_state` | resumable jobs; per-game queue state per eval run |
| Stats | views `v_move_analysis`, `v_game_accuracy` | window-function queries over canonical tables; materialize only when needed |

## Conventions (and why)

- **Epoch ms integers for all times.** SQLite date math is friendlier; PGN
  start-date text lives in the PGN payload itself (`raw_payload`), game row
  keeps `start_utc` as int for indexing.
- **Source ids are TEXT** (chess.com uuid, lichess base36) — never assume numeric.
- **Enums are TEXT + CHECK** with lowercase snake_case — readable queries,
  no silent integer drift; adding a value is a migration.
- **`source_extra` / reason JSON sidecars** for site-specific fields. Core
  code may NEVER read them; if a query needs one, it graduates to a column.
- **`(eval_run_id, policy_id)` on derived rows instead of overwrite.** Multiple
  engine/policy combinations coexist → A/B threshold tuning, provider
  comparison, and "the report you got in June" reproducibility.
- **Normalized FEN for position identity.** Keeping only side-to-move castling
  rights + ep square means symmetries dedup and the eval cache hits across
  games. hash64 (BLAKE2b-8 of the normalized FEN; python-chess 1.11 exposes no Zobrist) is a join accelerator; FEN uniqueness wins collisions.
- **`clock_ms` = remaining after the move, epoch-independent.** Normalized at
  the adapter edge; PGN comment kept verbatim as audit trail. Nullable (OTB).
- **`evals` sign convention:** `evaluation.cp` is side-to-move POV (engine
  convention); win chance (`wc_*` columns) is mover POV, [0..1], derived via
  logistic mapping `wc = 1/(1+10^(-cp/400))`-style curve (policy-tunable).

## Extensibility tests (the design must pass with no core changes)

| Scenario | Only changes |
|---|---|
| Lichess player joins | new adapter + one enum-ish tag value; their cloud evals optional foreign rows |
| Stockfish 17→18 or NNUE change | new `eval_run` rows; UI provider/policy selector; stats pinned by policy |
| OTB / ChessBase / FIDE games | PGN folder adapter; clocks NULL; clock views filter them |
| Variants | `rules` column day 1; capability matrix → `skipped_variant` status, never silent |
| Deep re-analysis of history | new `eval_run`; cache reuses shared opening prefixes |

## Volume sanity

50k games × ~70 plies ≈ 3.5M moves, but **unique** positions far fewer (openings
shared). Even 5M `evaluation` rows × a few runs fits SQLite comfortably
(hundreds of MB). Embedding layer only embeds positions where the player
diverged from the engine — bounded, not the whole corpus.
