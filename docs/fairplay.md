# Fair-play — how chess-stats detects assistance (and what it cannot)

> Heuristics, never accusations. There is **no input telemetry** (nothing read
> from the browser, the mouse or the OBS overlay) and no client-side scanner:
> everything here is computed **after the game** from the moves, the clock and
> the engine analysis already in your database.

This document is the reference for the fair-play subsystem: what is computed,
against what, how it is scored, which cheats it catches, which it does not, and
the technical choices behind it.

## TL;DR — what is in place

| Surface | What it does |
|---|---|
| **Game page** | Fair-play dot + tooltip on the opponent's player card; every signal listed with its percentile; eval-chart evidence overlay (per-move markers + burst spans, default on when flagged). |
| **Fair-play page** | Level distribution, flagged games with the signals that fired, repeat suspects, the reference pool per Elo band, glossary of the signals. |
| **Subject check** (shield next to any username) | Fetches the player's last 20 games from their public profile, analyses them with the same pipeline, scores the sample against their ±300 Elo band. |
| **Opponent account watch** | Periodic account status sweep (open / closed / gone), rename-aware; closed & gone accounts reported with the games you played. |
| **Games list** | Filters: fair-play flagged, opponent closed / gone; badges on the cards. |

## Pipeline at a glance

```
games (yours + Lichess reference sample)
   │  Stockfish 19 UCI pool, position-keyed eval cache
   ▼
evaluations: depth 16, multipv 3 per position
   │  deterministic label policy (chesscom_like_v2): wc_before / wc_after / wc_loss / is_only_move
   ▼
per color-slot stats (fairplay._slot_stats)
   │  reference class = every judgeable slot in the DB
   ▼
signals → percentiles → points → level (strict pass + loose pass)
```

### Move labels — the shared vocabulary

- **Contested move** (every move signal counts only these): win chance before
  the move in `0.10..0.90`. In dead material — lost or won — any quiet move is
  "engine-perfect", so those moves are noise.
- **`wc_loss`** = win chance lost by the played move vs the engine's top move.
- **`perfect`** = `wc_loss <= 0.02` (matches the engine's top line at depth 16).
- **Forced move** (`is_only_move`): the second-best move is far below the top
  move — no choice, so excluded from the quality stats.
- **Midgame**: `piece_count < 28`.

## Signals

| Signal | What it measures | Compared against | Notes |
|---|---|---|---|
| `midgame_accuracy` | accuracy over contested non-forced midgame moves | **rating band** (±300 Elo) | the accuracy tail = engine-level play at that rating |
| `perfect_rate` | share of contested moves within 0.02 win chance of the top move | **rating band** | top tail p95 / p99 |
| `maia_agreement` | share of contested moves that are **Maia-3's top-1 move for the player's rating** (a human-move model) | **rating band** | catches "move at your rating" helpers; honest players ~2 in 5, a cheater following the arrow nearly 100 %; ≥24 moves with a prediction |
| `flat_clock` | per-move **time spent** CV (stdev / mean) | **rating band** (fallback: whole pool) | robotic, position-independent timing; needs ≥16 moves; known platform bots skipped. CV drifts with rating (median 0.84 at 400 → 1.14 at 2200), so the band is the honest comparator. |
| `fast_perfect_burst` | longest run of consecutive <2.5 s perfect contested moves | **rating band** (fallback: whole pool) | 3+ / 4+ in a row; prep looks like this too. Bursts are rarer at low rating (p95 = 2 at 400 → 6 at 2200). |
| `timing_vs_difficulty` (bot-shape, **gated**) | Spearman ρ between time spent and position difficulty (top1–top2 margin in cp) | whole pool (rating-neutral) | humans slow down when the top choices are close; an auto-bot's delay ignores difficulty (ρ≈0). Only scored when engine-level quality is already shown (p95+). |
| `engine_line_deviation` (bot-shape, **gated**) | share of non-perfect moves that are still in the engine's top-3 | **rating band** (fallback: whole pool) | MultiPV-style "human-like" picks stay inside engine lines; human blunders leave them. Same quality gate; the share drifts with rating (p95 0.47 at 400 → 0.67 at 2200). |
| `rating_plausibility` (absolute) | sub-600 opponent whose accuracy or perfect rate tops the 99th percentile of the thick sub-500 pool | absolute ceiling | doesn't need a peer band; a low-rated player playing past what that rating produces |

**Maia-3 predictions (`maia_move` table).** `maia_agreement` needs, per
contested midgame position, Maia-3's top-1 move conditioned on the rating pair
(mover's rating, opponent's rating; fallback to the other when one is
missing). Predictions are cached in `maia_move` (keyed by position + model +
rating pair) and computed by `src/chessstats/maia.py`: it spawns
`scripts/maia_worker.py` in a **separate process** (one per worker) with a
Python that has `maia3` + `torch` installed and talks JSON-lines over
stdin/stdout — `maia3` is never imported by `chessstats` (AGPL-3.0 code, kept
out of the app's code and dependencies; the HF weights are not explicitly
licensed, fine for local personal use). Set `CHESSSTATS_MAIA_PYTHON` to that
Python (the project `.venv` works once `maia3` + `torch` are installed there);
without it the module no-ops and the signal is simply absent. Backfill (also
called automatically from `Analyzer.full_pipeline` for newly analysed games
when the env var is set):

```bash
CHESSSTATS_MAIA_PYTHON=$PWD/.venv/bin/python PYTHONPATH=src \
  .venv/bin/python -m chessstats.maia --db var/chessstats.db --workers 10
```

Live distribution (1249 judgeable slots, 87 010 predictions): honest
`maia_top1_rate` median 0.48, p95 0.67, p99 0.75, max 0.86.

`flat_clock` details: real-time games (rapid/blitz/classical) store the
**remaining** clock (`[%clk]`), so spend is derived per move
(`prev_own_clock + inc - cur_own_clock`), with `inc` read from the
canonical `time_control` (`600+5`) — the max-positive-jump estimate is
only a headerless fallback. Daily games have **no running
clock** — chess.com reports the elapsed time per move there, so `clock_ms` is
the spend itself; daily games are excluded from the clock-pressure stats and
the time-management axis.

## Scoring — strict vs loose

Percentile gates come from the **reference class** (all judgeable slots in the
database: your own games + the Lichess sample). A signal contributes `+1`
(mild) or `+2` (strong) points; a "normal" verdict adds nothing.

| Profile | Gate for bot-shape signals | Quality / clock / burst p95 | p99 | levels: watch / suspicious / highly | Quality evidence min |
|---|---|---|---|---|---|
| **strict** | quality ≥ p95 | mild 95 / strong 99 (clock: 95 / 98) | — | 1 / 3 / 5 points | 2 points |
| **loose** | quality ≥ p80 | mild 90 / strong 95 | — | 1 / 2 / 4 points | 3 points |

- **Quality edge** — `midgame_accuracy`, `perfect_rate`, `maia_agreement`
  and `rating_plausibility` contribute `+1` (mild) / `+2` (strong) to the
  quality-evidence bar (mild=1, strong=2). A non-clear verdict is returned
  only when that bar is met. Isolated timing outliers (`flat_clock`,
  `fast_perfect_burst`) stay **clear** even at p99; timing signals support
  quality evidence, they cannot create a flag alone. The loose pass has a
  higher quality bar (3) because its lower percentiles fire more often.
  This removed the bulk of false positives (the library's 70 strict
  watch-or-worse games fell to 4; own-side watch+ 84 → 8).
- The **strict** pass drives the colored dot (`clear` / `watch` / `suspicious`
  / `highly_suspicious`). The **loose** pass runs beside it on the same pool
  and adds a discreet secondary dot when its verdict differs.
- Signals are **one-way**: they only raise suspicion. Nothing can lower it.

### Reference pool & rating bands

- **Pool** = your own analyzed games (`kind='self'`) **plus** a public
  **Lichess open-database sample** (CC0): 500 games per 200-Elo band from
  400 up, real-time rated only (blitz/rapid), marked `is_reference = 1`,
  analysed with the same pipeline. The sample covers every band in one build,
  so a player whose rating changes is scored dynamically against the ±300
  window around each game's stored rating with no re-download. After the
  additive rebuild of 2026-12-27 the pool holds **10 080 analyzed games**:
  9 372 reference games (18 744 reference sides) plus the account's own
  games — ≈1 700–1 900 reference sides per band from 600 up and 1 235 in
  400–600 (the 200/band build of 2026-12-23 had ~5.2k judgeable slots).
- **Building and keeping it fresh**: the first launch of a database without a
  sample offers a one-click build (or **Later**, remembered in
  `app_config`); Settings → Reference pool can build or update it any time.
  A legacy (<500/band) or older-than-45-day sample is flagged incomplete/stale
  and proposes an update, again dismissible. Builds run as a background job
  (`reference_build`) with progress; nothing is downloaded before the click.
  The default CLI is `python -m chessstats.reference` (`--per-band 500`); the
  sample is additive and idempotent, and `--purge` / Settings removes only
  `is_reference=1` rows.
- **Sampling quality** (2026-12-27): the sampler downloads a bounded prefix
  (~600 MB, ~1.8M games — a full monthly dump is tens of GB and does not fit
  a laptop flow) but no longer takes the *first* eligible games per band:
  every eligible game gets a deterministic pseudo-random priority (sha1 of
  its game id) and each band/class pool keeps the lowest-priority candidates
  up to its quota, scanned over the whole downloaded window — a uniform
  subset of the window, not a file-order slice. Guards before Stockfish:
  games shorter than 30 plies, games whose ratings differ by more than 400
  Elo, and at most 5 games per player in the final sample. The 2026-12-27
  build (`#140`, additive) scanned the full ~600 MB window (1 834 814 games,
  1 029 733 eligible → 4 764 selected), analyzed 4 598 new games in 8 h 53
  with 16 workers (166 games already in the pool were reused without
  re-analysis), and the union with the earlier build gives the 9 372
  reference games above. Residual limits: the window is still a dump prefix
  (early-month bias), and `per_band` stays 500 (p95 is well anchored by
  ±300 Elo bands; p99 remains noisy by design, though ~1 700–1 900 sides
  per band now put ~20 samples in a local p99).
- **Rating band** = slots within ±300 Elo of the player. Every rating-sensitive
  signal is banded: accuracy, perfect rate, Maia agreement, clock flatness
  (CV), fast-perfect bursts and engine-line share. When the band holds at
  least 40 judgeable slots of the **same time class** (blitz vs
  rapid/classical — different clock dynamics), the band is restricted to
  that cadence; otherwise the mixed-cadence band is used. If the band has
  fewer than 40 judgeable slots (or the rating is unknown) the band-relative quality
  signals and the bot-shape gate are **skipped** rather than falling back to
  the global pool (which is low-Elo-dominated and would inflate a stronger
  player's percentiles); clock/burst/top-3 keep the global reference for
  that slot (and `rating_plausibility` still applies). Per-signal: a band
  array thinner than 40 (e.g. few slots with clocks or MultiPV deviations)
  falls back to the global array for that signal only. `timing_vs_difficulty`
  (ρ) shows no rating drift (p5 ≈ −0.40 in every band) and stays global.
- **Measured drift that motivated the banding** (pool of 2026-12-23):
  `clock_cv` p5 / p50: 0.576 / 0.844 (400±300) → 0.549 / 0.874 (1000±300) →
  0.657 / 1.135 (2200±300); `burst` p95: 2 / 3 / 6; `top3_share` p95: 0.474 /
  0.545 / 0.667. With a global reference, a normal 2200 slot with burst 4–5
  or top-3 share 0.58–0.66 was flagged (global p95 4 / 0.583) and its
  `flat_clock` was nearly dead (needed CV < 0.584 vs local p5 0.657).
  After banding (strict): watch+ 552 → 541 of 5186 slots; in the 1800+ bands
  watch 178 → 147 and suspicious 15 → 8; in the <600 band watch 97 → 143
  (low-Elo bursts of 3 are now judged against low-Elo peers, whose p95 is 2).
 - **Lichess ratings start at 400**, so the 0–399 band is always library-only.
- **Self-check guardrail**: `/fairplay/flagged` also scores every
  reference-sample side with the strict profile against its own band and
  reports `reference_self_check` (slots, clear, non-clear, per level, share
  among judgeable sides); the fair-play page shows the share in the reference
  pool details. Measured on the 2026-12-27 pool (9 372 reference games):
  232 / 16 710 judgeable reference sides non-clear (1.4 % — 119 watch,
  94 suspicious, 19 highly suspicious); the 2026-12-24 build measured 1.5 %
  (121 / 7 870) — stable as the pool doubled, a baseline to watch as
  thresholds evolve.
- Subject-check games are third-party samples: they never enter the pool
  (`POOL_GAME_COND` keeps them out).

## Surfaces in the app

- **Game page** — fair-play dot per player card, the full signal list with
  percentiles, and a side-by-side **fair-play breakdown** under the eval
  chart: both players' values, percentiles, verdicts, a generated literal
  plain-language explanation of each verdict/firing signal, loose-pass
  difference,
  reference band ±300 Elo and the shared signal glossary. The dot's tooltip
  shows both passes; the owner's card also
  shows the same strict/loose score for the account's own side (calibration
  against false positives). The eval chart has a
  fair-play evidence overlay (default on when either side is watch-or-worse)
  with a you/opponent switch when both sides have evidence:
  markers on the curve for engine-perfect, fast-perfect, Maia top-1 and
  imperfect top-3 moves, shaded fast-perfect bursts, click-to-seek and a
  tooltip with spent time / engine margin / Maia top-1.
- **Fair-play page** (`/fairplay/flagged`) — one batch endpoint computed in a
  single reference pass (memoized per policy, invalidated when labels change
  or an account is wiped): level distribution (opponent `counts` + own-side
  `self_counts`), flagged games with signal
  chips, repeat suspects (opponents flagged in ≥2 games), reference-pool
  summary per band, glossary.
- **Subject check** — a shield next to any username (game-page player card,
  fair-play rows, repeat suspects) runs `fetch the player's last 20 games →
  ingest in subject mode → analyse → report`:
  - per-game verdicts against the subject's ±300 Elo band;
  - flag rate vs the library's base flag rate + "expected by chance";
  - **standout games** beyond the band's top-5% quality tail;
  - accuracy **consistency** (one-way: a steady game-to-game accuracy is an
    assistance signal; humans vary) — never lowers suspicion;
  - **120-counted-decisions guard**: below it the report says *insufficient
    data* instead of concluding.
  - one check at a time (re-attach to a running check, replace+cancel when
    starting another, Stop button; the check keeps running when the dialog
    closes, a green dot marks an unseen report).
- **Opponent account watch** — `closed` (banned or hand-closed — chess.com
  labels fair-play bans as `closed:fair_play_violations`), `gone` (deleted) and
  rename resolution before concluding `gone`; unknown = network failure, never
  counted as closed.

## What the cheat-sim benches showed

Each public cheat tool was downloaded (CRX unpacked **read-only**, never
installed), its policy read from the source and replayed on real positions
through the actual scoring functions (`fairplay._slot_stats` / `_score` /
`_level`). Benches open the DB `mode=ro`.

| Tool | Policy (from source) | Result (strict pass) |
|---|---|---|
| **chesscheat** (GitHub, `scripts/cheat_sim_bench.py`) | DOM FEN stripped of castling/ep; `go wtime 300000 btime 300000 winc 2000 binc 2000`; best move shown, human clicks | 60 reference slots: 100 % usage flags **88 %** (27 % suspicious+) vs 12 % honest; 50 % usage ≈ honest baseline; ≥ ~75 % usage needed |
| **Chess Vision** (`scripts/cheat_vision_bench.py`) | full FEN; SF18 cloud depth 18 (or bundled asm.js `go depth 18`, Hash 16); **auto-move** default with 0 delay; optional randomized delay | 60 of your slots: default timing **60/60 flagged** at every cheat fraction (25–100 %), suspicious+ 75→100 %; with Randomized Delay 2–8 s still 60/60 flagged, suspicious+ 22→98 % (flat_clock + quality + plausibility) |
| **ATLAS / chesscheats.com** (`scripts/atlas_bench.py`) | arrows only (no auto-move): cloud `engine.chesscheats.com/v1/analyze` multipv 10 + `maia_uci`; its own instructions: **blue dotted** = Maia "move at your rating" for most moves, **green** = Stockfish best only a few times a game; `fpScan`/`fpMerge` chess.com extension fingerprints + self-`halt` | 60 of your slots: **green** (SF d18 best) 59/60 flagged (93 % suspicious+); **blue** (Maia-3 5M top-1 at the player's rating) was invisible before the `maia_agreement` signal (strict 10/60 vs honest 9/60); **with `maia_agreement` it is caught: strict flagged 58/60 (97 %), 58/60 strong `maia_agreement`, loose suspicious+ 58/60 (97 %)**; recommended mixes (10–25 % green) likewise 58/60 flagged, loose suspicious+ 97 %, strict suspicious+ 20–25 % |

### Reading of the benches

- **Auto-bot policies are caught** — several independent signals fire together
  (accuracy, perfect rate, flat clock, bursts, rating plausibility).
- **Delay randomization** (Chess Vision) removes the burst but leaves flat
  clock + quality.
- **"Move at your rating" (Maia) was the one hole** — after its bench
  showed ATLAS blue slipping through the Stockfish-only signals, the
  `maia_agreement` signal closed it: the blue policy is now flagged 58/60
  (97 %) strict, with the agreement percentile at 100 on every simulated slot.
- **Humanising knobs still help a cheater**: a player who follows the
  arrow only sometimes or mixes in worse moves lands nearer the honest
  distribution — the benches measure the pure policies, not mixed behaviour.
- Input telemetry would be needed to see the client-side tool; it is not
  collected (privacy choice), so these benches are the honest measure of what
  the after-the-fact signals can do.

## Known limits — what evades this

- **"Move at your rating" arrows** (Maia-based, ATLAS blue): caught by
  `maia_agreement` when the player follows the arrow consistently; a player
  who follows it only some of the time stays within the honest distribution.
- **No prediction yet**: a slot with fewer than 24 contested moves carrying a
  `maia_move` row skips `maia_agreement` (the signal is absent, not zero).
- **Preparation and opening books**: a well-prepared player looks like an
  engine in the opening — the contested window + midgame filter mitigate, not
  eliminate.
- **Sandbagging** (a strong player on a low-rated account): indistinguishable
  from a very fast improver; `rating_plausibility` is the only anchor.
- **One game = one sample**. Use the subject check (20 games) or the
  repeat-suspects strip before drawing conclusions.
- **Engine depth 16**: "perfect" means "matches the top line", not "inhuman".
- **Small samples**: midgame accuracy needs ≥16 qualifying moves, perfect rate
  ≥24; the subject check needs 120 counted decisions.
- **Daily games**: no running clock → clock-based signals don't apply.
- **No labels**: nothing here is trained on labelled cheaters; there is no ML
  classifier (deliberately — see `AGENTS.md` backlog).

## Technical choices

1. **Deterministic numbers, no LLM** (D-19): verdicts are computed by pure
   functions; the coach LLM may narrate them, never judge them.
2. **Percentile gates against the same library**: thresholds adapt to the
   pool's own distribution instead of magic absolute cut-offs.
3. **Rating-conditioned comparison** (±300 Elo band, min 40 slots) instead of
   a global pool — avoids inflating mid/high-rated players.
4. **Absolute low-Elo anchor** (`rating_plausibility`): works even when the
   peer band is too thin.
5. **Two passes, one pool**: strict (the dot) + loose (a quieter secondary
   verdict) share signals and reference; strict is the default surface.
6. **Subject isolation**: third-party games never touch the reference pool,
   your stats or your self slot.
7. **Cheap to re-derive**: position-keyed eval cache, memoized reference pass
   (`_REF_CACHE`), invalidated on relabel/wipe.
8. **Benches are read-only** (`mode=ro`) and replay the *actual* source policy
   of a tool — no installed extension, no fake policy invented for the test.

## Code map

| Path | Role |
|---|---|
| `src/chessstats/fairplay.py` | signals, profiles, scoring, pool condition, reference pass |
| `src/chessstats/maia.py` + `scripts/maia_worker.py` | Maia-3 predictions (subprocess worker, `maia_move` cache, backfill CLI) |
| `src/chessstats/subject.py` | subject check: fetch/ingest/analyse last 20 games, report |
| `src/chessstats/opponents.py` | opponent account watch (closed / gone / renamed) |
| `src/chessstats/reference.py` | Lichess reference sample builder + pool summary |
| `src/chessstats/api.py` | `/fairplay/*`, `/subject/*`, `/opponents/*`, `/nav/*` endpoints |
| `web/src/pages/FairPlayPage.tsx`, `GamePage.tsx`, `SubjectCheckPanel.tsx`, `OpponentWatchBadge.tsx` | the surfaces |
| `scripts/cheat_sim_bench.py` | bench: chesscheat policy on the reference pool |
| `scripts/cheat_vision_bench.py` | bench: Chess Vision policy on your slots |
| `scripts/atlas_bench.py` + `scripts/atlas_maia_predict.py` | bench: ATLAS green/blue/mix policies (Maia-3 5M helper) |
| `tests/test_fairplay.py`, `test_subject.py`, `test_subject_api.py`, `test_opponents.py`, `test_reference.py` | regression coverage |

## Running the benches

```bash
# chesscheat (reference pool, 60 slots)
PYTHONPATH=src .venv/bin/python scripts/cheat_sim_bench.py --slots 60

# Chess Vision (your 60 most recent self slots) — default timing
PYTHONPATH=src .venv/bin/python scripts/cheat_vision_bench.py --slots 60
# ... with the extension's Randomized Delay 2-8 s
PYTHONPATH=src .venv/bin/python scripts/cheat_vision_bench.py --slots 60 \
    --delay-min 2 --delay-max 8

# ATLAS (green / blue / mix) — needs a Maia-3 runtime for the blue arrow:
#   the project .venv works once maia3 + torch are installed there
#   (uv pip install --python .venv/bin/python torch maia3@git+https://github.com/CSSLab/maia3)
PYTHONPATH=src .venv/bin/python scripts/atlas_bench.py --slots 60 \
    --maia-python .venv/bin/python

# Fair-play Maia predictions (maia_move backfill; also runs from
# Analyzer.full_pipeline for new games when CHESSSTATS_MAIA_PYTHON is set)
CHESSSTATS_MAIA_PYTHON=$PWD/.venv/bin/python PYTHONPATH=src \
    .venv/bin/python -m chessstats.maia --db var/chessstats.db --workers 10
```

All three write nothing to the database. A `--json` path dumps the raw
results; `--seed` replays the same sampled slots / mixes.

## Backlog / ideas not taken

- **Maia gap signal** (`log P(move | player Elo) − log P(move | 2400)` on
  engine-matching moves): separated flagged vs normal games weakly (mean
  −1.24 vs −0.95) but not needed now — the `maia_agreement` signal covers
  the "move at your rating" case directly. Could be revisited as a second
  Maia-based signal on a mixed-Elo pool.
- **Maia-3 top-3 / full-distribution signals**: `maia_move` also stores the
  top-3; only the top-1 agreement is scored today.
- **ML classifier**: no labelled cheater dataset available; the signals are
  already the features a classifier would learn.
- **Input telemetry**: rejected on privacy grounds (see the subject-check
  disclaimer in the UI).
