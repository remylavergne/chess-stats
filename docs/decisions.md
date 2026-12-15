# Decision Log

Append-only. Each decision: status, date, choice, reasoning, revisit condition.
Purpose: survive aborted sessions; re-derive context without re-litigating.

Status: `accepted` (current) · `superseded by D-n` · `open` (needs evidence)

---

## D-1 — Purpose & positioning
**Accepted** 2026-11-30

Product is a **personal chess coach with full ownership of game history**, not a
chess.com analysis clone. Engine-grade classification of every move is the
foundation; the differentiator is longitudinal **behavioral analysis** (habits,
repertoire fit, weakness ranking) which neither chess.com nor lichess offers.

Revisit: if behavior features turn out uninteresting after MVP, product collapses
to the paywall-replacement — still useful, but lower value.

## D-2 — Source-agnostic core, adapters are plugins
**Accepted** 2026-11-30

Canonical domain model in the center. Adapters (chess.com first, lichess later,
PGN folder for OTB/ChessBase) map site JSON → canonical records + immutable raw
payload archive. No site-specific column ever. PGN is the ingestion lingua franca.

Evidence: adding lichess must touch one adapter file, not the core.

## D-3 — Stack: Python / FastAPI / SQLite / React+shadcn
**Accepted** 2026-11-30

| Layer | Choice | Reasoning |
|---|---|---|
| Backend | Python 3.12 + FastAPI | `python-chess` is the standard engine/PGN/FEN library; no contest |
| Engine | Stockfish CLI, UCI, worker pool, NNUE | free, strongest; parallel per-game processes |
| DB | SQLite (WAL) + window functions | single file, zero ops, enough for 50k games × 70 plies |
| UI | **React + Vite + TypeScript + Tailwind + shadcn/ui + Chessground** | user chose React/shadcn; shadcn gives charts + polished primitives; Chessground (MIT, lichess board) |
| Charts | shadcn charts (Recharts wrapper) | consistent with shadcn design system |
| LLM | Ollama (already local) | narration + embedding clustering only |

Rejected: Rust core (faster, but rewrites PGN plumbing at hobby scale); Tauri in
v1 (plain localhost app first, wrap later only if desktop binary is wanted);
DuckDB in v1 (SQLite views cover stats; revisit if stat queries get heavy).

## D-4 — Evaluation vs. labeling separation
**Accepted** 2026-11-30

`evaluation` (expensive: engine, cached per position per run) is stored
separately from `move_label` (cheap: pure function of adjacent evals +
versioned threshold policy). Re-tuning labels = config-hash bump + SQL
recompute, never re-analysis. Multiple engines/providers coexist; nothing
is overwritten.

## D-5 — The LLM never judges moves
**Accepted** 2026-11-30

Boundary: Stockfish produces all numbers (CP loss, win chance, depth, PV);
`LabelPolicy` (pure, tested) produces labels. The LLM only reads a
deterministic stats JSON and writes coach prose / names habit clusters.
LLMs hallucinate chess; keeping them on the language side keeps every
number auditable.

## D-6 — Position-keyed eval cache
**Accepted** 2026-11-30

Position identity = normalized FEN + hash64; moves link
position→position. Evals keyed `(position_id, eval_run_id)`. Repeated
openings cost nothing; refresh of new games only pays for new leaf
positions; re-analysis on new engine reuses shared line prefixes.

## D-7 — Move label vocabulary & thresholds
**Accepted** 2026-11-30

Adopt chess.com's tier names as user-facing vocabulary
(`blunder | mistake | inaccuracy | dubious | good | excellent | best | brilliant`)
stored as enum + `policy_id`. Metric = **win-chance delta** (not raw centipawns)
with move-number/eval-magnitude scaling, tuned so our distribution matches
chess.com's on the same games.

`brilliant` = engine-best move first appearing only at depth ≥ ~18–20
AND (only move holding/winning OR a sacrifice that holds/improves eval).

Open: exact thresholds — calibrate against a handful of paywalled chess.com
games once MVP labels exist.

## D-8 — Foreign (site-provided) evals are cached rows, not truth
**Accepted** 2026-11-30

chess.com game JSON ships per-move `evals`; lichess cloud evals exist too.
Imported as `evaluation` rows tagged with a foreign provider for instant MVP
labels and fast UI, but canonical behavior stats always use our uniform
engine+policy for cross-source comparability.

## D-9 — Clocks are first-class
**Accepted** 2026-11-30

Clock-pressure / tilt analysis is the flagship feature, so clock fidelity is an
ingestion concern: normalize every source's clock encoding to `clock_ms`
(remaining after move, epoch-independent) at the adapter edge; original PGN
comment kept verbatim. Nullable for clockless (OTB) sources; clock stats views
filter NULLs.

## D-10 — Habit analysis = deterministic features + embedding clusters
**Accepted** 2026-11-30

Habit layer is pure SQL/Python features (clock buckets, error taxonomy by
piece/board region, conversion failures, repertoire winrate + avg loss).
Recurring "position families we handle badly" via `nomic-embed-text`
embeddings of position descriptions → k-means in sklearn → cluster stats;
LLM only names/describes clusters. Deterministic parts are auditable;
LLM adds language, not judgment.

## D-11 — Analysis budget policy (eval_run params, not architecture)
**Accepted** 2026-11-30 (calibrated on real volume)

525 games / ~67 plies ≈ 35k plies, unique positions far fewer. Standard pass:
**depth 16** (lichess default); brilliants via a second pass at depth ~22 on
`sacrifice OR only-move` candidates only. Rating-scaling idea (user): a 400-ELO
player doesn't need GM-depth analysis — accepted in spirit: the analysis is
cheap enough at d16 that we don't degrade quality by rating, but REPORTING
focus scales: for our corpus the interesting signal is errors already decisive
at d16; deeper passes mostly answer questions a 400 will never face. Keep
depth as `eval_run.params` so a future rating-banded profile is config, not code.

## D-12 — Game volume
**Resolved** 2026-11-30 (measured live)

525 games on remylavergne (2025-11 → 2026-11): 491 rapid / 27 blitz / 7 daily
(+1 chess960), 485 rated. Monthly archives: 13. Full-corpus Stockfish d16 run
is hours, not days — incremental refresh is trivial at this size.
Time-class split (rapid/blitz/daily) is a first-class schema concept: D-16.

## D-13 — Local LLM choice
**Superseded by D-17** 2026-11-30

## D-16 — Canonical pace class `time_class`
**Accepted** 2026-11-30

User wants games split by type. chess.com sends `time_class` directly; lichess
derives it from time control; PGN/OTB may be unknown. `game.time_class` is a
CHECK-constrained canonical enum (ultrashot|bullet|blitz|rapid|classical|daily|
unknown), adapter-normalized at the edge; indexed for dashboards. Never parse
raw time_control strings for grouping in core code.

## D-17 — LLM via generic OpenAI-compatible API, deferred
**Accepted** 2026-11-30

User hosts a model on another PC exposed as an OpenAI-compatible API. Coach
synthesis must target the plain `/v1/chat/completions` interface (base_url +
model id + optional key from env) — Ollama is just one such server. The only
local-model dependency is embeddings (nomic-embed-text); if the remote API
offers embeddings, drop local entirely. LLM work is "cherry on top": phase 4,
after the stats layer exists.
*(amendment 2026-12-03 — the embedding model is a setting, not a dependency:
the running install uses `qwen3-embedding:0.6b` (15.6k stored vectors);
vectors are keyed by model, so switching re-embeds without breaking history.)*
*(amendment 2026-12-05 — Ollama uninstalled; the embeddings endpoint is now
llama.cpp (`llama serve --embedding`, OpenAI-compat /v1/embeddings, port 8081)
with `Qwen3-Embedding-0.6B-Q8_0.gguf`; embed_texts accepts both response
shapes, so an Ollama /api/embed endpoint still works if one comes back.)*

## D-8 (amendment 2026-11-30) — chess.com public API has no per-move evals

Verified live: public archive games carry PGN only; `accuracies` per side is
the sole engine signal (stored in `source_extra` for reference only). The
paywalled `chess.com/service/v1/game/{uuid}` endpoint 502s unauthenticated.
So MVP labels come exclusively from our own Stockfish run; D-8 stands for
lichess (its API does ship cloud evals).

## D-14 — MVP scope & phasing
**Accepted** 2026-11-30

1. MVP: fetch + ingest + Stockfish labels + viewer with move-list badges
   (already replaces the paywall)
2. Dashboard: repertoire table, accuracy over time, error taxonomy
3. Habit layer: clock/piece/conversion stats + embedding clusters
4. LLM coach report (needs 3's features first)
5. Lichess adapter (value = unified cross-site history, not evals)

MVP pipeline spec: `docs/pipeline-mvp.md` (to be written next).

## D-15 — Single-user local tool
**Accepted** 2026-11-30

One user, localhost, no auth, no server deployment. Packaging (Tauri/dmg)
explicitly out of scope until the tool proves itself.

## D-18 — Onboarding: username first
**Accepted** 2026-11-30

First UI interaction = ask for the chess.com username, then auto-fetch
(validated live against remylavergne: username is the only input needed for
public archives). No auth/keys in MVP. Stored in `account` row; later sources
get their own onboarding step.

## D-19 — Move explanations: engine-grounded, template-first, LLM-polished
**Accepted** 2026-11-30

User wants lichess/chess.com-style "why is this move good". Rule: the
explanation must come ONLY from engine artifacts already stored (D-5):
`evaluation.pv` (what the engine would have played), `found_at_depth`,
`is_sac/is_only_move`, geometry (`move.piece/from_sq/to_sq/is_capture/
is_castle/promotion`, added to `move` + `CanonicalMove` for this), adjacent
`wc_*`, plus board threat analysis (is the target piece attacked/defended,
is it hanging, did the move open/close lines) computed by a small
python-chess feature extractor — NEVER from the LLM "understanding" chess.

Rendering layers:
1. `move_label.reason` (JSON) holds machine facts:
   {missed: "Qh5 mate-in-4", left_hanging: "Nf3", saved: "...", pattern}.
2. Deterministic sentence templates (tested, zero-cost, always available).
3. Optional LLM pass rephrases a batch of rendered explanations into coach
   prose (phase 4). Templates must stand alone without any LLM.

## D-6 addendum — hash64 not Zobrist
python-chess 1.11 exposes no Zobrist hash; `position.hash64` = BLAKE2b-8 of
the normalized FEN (same accelerator role, UNIQUE fen still wins). Update
applied in schema + docs 2026-11-30.

## D-11 addendum — depth budget measured on real games
20 random rapid games (1,414 plies) through the full pipeline, Stockfish 19,
12 workers x Threads=1 x 256 MB, standard d16 MultiPV3 + brilliant d22
MultiPV5 on 83 candidates: **231s** (std pass 132s / 1,363 positions;
brilliant 99s). ~0.16s per ply wall time. The full 524-game backlog (~33k
plies) projects to ~90 min on this machine. Confirms the two-pass budget;
d22 candidates = ~6% of positions as predicted.

## D-7 addendum — label policy v2 adopts chess.com Classification V2 bands
**Accepted** 2026-11-30

chess.com published its Classification V2 (support article, 2026-02-09):
expected-points delta bands — Excellent ≤0.02, Good ≤0.05, Inaccuracy
≤0.10, Mistake <0.20, Blunder ≥0.20; Brilliant = good piece sacrifice
(not in a bad position after, not completely winning without it); the
rating-conditioned expected-points curve is proprietary.

`ChessComLikeV2` (labeling.py) = published bands + **flat logistic win-chance
curve k=1200** (V1 used the lichess k=400 heuristic) + V2's sac-only brilliant
gates (V1's only-move branch matched the site's separate `Great` badge, which
our vocabulary has no slot for). Only-move flag kept for display.

Calibration (548 paired samples = public per-game `accuracies` in archive
payloads vs our labels, run1+run2 evals; month-holdout stable):
- accuracy model `acc = 100*(1 - mean(min(1.5, 10*wc_loss)))`:
  **mad 3.98 pts, r=0.941, 94% within ±10**, mean ours 62.3 vs site 61.0
  (v1 curve on the same model: mad ~31 — the k=400 curve inflates losses).
- label distribution 522 games: best 9419, excellent 9707, good 5386,
  inaccuracy 3706, mistake 2722, blunder 2426, brilliant 11 (v1: 29–60 —
  v2 gates prune the "sacrifice into a lost position" rows).
- brilliant-candidate trigger cost unchanged by the flatter curve when
  measured against the d22 cache: 1528 v2-curve candidates ⊆ 2335 cached
  (sac branch dominates).

API default policy is now `chesscom_like_v2`; v1 rows stay queryable via
`?policy=chesscom_like_v1`. Relabeling an existing DB is pure recompute:
`scripts/relabel_v2.py` (5.3 s on the full 33k-move corpus, zero engine work
thanks to the eval cache).

Revisit: if the site ever exposes per-move evals/labels (paywall export),
re-fit band edges directly instead of via the per-game accuracy proxy.

## D-7 addendum 2 — brilliant redefined: offered-sacrifice rule
**Accepted** 2026-12-09

User flagged Bxh7+ (game 628, ply 48) labeled `best` while quiet pawn
moves were `brilliant`. Audit: the old `is_sacrifice` flagged any move
whose opponent-best reply captures something and drops the mover's
material balance ≥ 1 (O-O, Kg2, a3 included — 220 such moves in the
user's library), and V2 gated brilliance on `found_at_depth >= 15` (a
V1 leftover), so Bxh7+'s depth-1 find never qualified. 5 of the 7
brilliants that existed were fake sacs.

New rule (user chose the strict variant): **offered sacrifice** — the
opponent's best reply must capture the very piece the mover just moved,
the mover's deficit is piece-level (≥ 2; pawn trades do not count) and
real (≥ 4 points, or a king take — the Bxh7+ pattern, king dragged into
the open). Position-holds gates unchanged (wc_after ≥ 0.40, wc_before
< 0.90). Depth gate removed from V2 (V1 legacy keeps it; the constant
stays in `definition()` for policy-hash stability — no new policy row).
`found_at_depth` now records the played move's own multipv entry in the
brilliant run (was blindly multipv-1).

Measured on the user's 600 games: the offered rule hits 45 moves (all
his own — aggressive style); the strict variant (≥ 4 or king take) ≈ 12:
10 big pieces (Q×p −8…−4, Rf3/Rd1/Rfe8/Rac8 −5, Rxg8 −4) + Bxh7+ (−2,
king recapture). Game 628 relabeled (pure recompute, zero engine work):
Bxh7+ → brilliant, 6 stale sac flags cleared, no other label changed.
Rest of the library keeps old labels until a full relabel (user
deferred, 2026-12-09).

Note: no material-only rule separates Bxh7+ from sound minor trades
(both minor-for-pawn, recaptured); offered + king/deficit-4 is the
deterministic proxy for "sacrifice with real compensation". Engine
soundness judgment remains the wc gates.

## D-20 — Fair-play reference pool: Lichess open-database sample
**Accepted** 2026-12-14

User: "mes parties ne sont pas representatives" — the fair-play percentiles
(±300 Elo band, expected-by-chance base rate, low-Elo ceiling) were computed
from the user's own ~650 games, almost all below 400 Elo: bands above ~900
had next to no reference (band 900-1500 = 80 slots, 1500-2100 = 51,
2100-2700 = 0 vs MIN_BAND_SLOTS = 40), so quality signals fell back to
clock/burst for any higher-rated player and the "expected by chance" figure
only reflected the user's own opponent pool.

Choice (user picked 200 games/band, additive only — user games untouched):
sample the public Lichess standard-games dump (database.lichess.org, CC0):
200 games per 200-Elo band from 400 up (top band 2400+ open), real-time
rated games only (blitz/rapid/classical; bullet and daily excluded — different
clock dynamics), time-class balanced (up to half rapid/classical, topped up
with blitz), bots / custom start positions / non-standard variants /
clockless games / session-self handles skipped. Ingested as *reference* rows
(`game.is_reference=1`, both players opponent rows, never attached to self)
and analyzed with the same standard pass (depth 16, multipv 3; labels written
without the brilliant run — fair-play scoring does not read brilliant labels).
Sampling streams a prefix of one monthly zstd dump (~400-600 MB compressed,
partial decompression works) and caches the selected PGN blocks in
`var/reference_sample_200.json`; idempotent, resumable, reference rows are
purgable/regenerable by `is_reference=1` without touching user games.

Why Lichess: the only public chess database with clocks + ratings per game
and a CC0 license (no chess.com equivalent). Caveats: Lichess population is
not chess.com (percentiles are relative, acceptable); the global clock
signals (cv/rho/burst/top3) are still not stratified by time class; the
existing verdicts shift once the bigger pool lands (the point — more
representative baseline); reference gates display the real pool per band
on the fair-play page.

Revisit: if a labelled cheater dataset (ground truth) becomes available, or
if clock signals need time-class stratification like the rating bands.
