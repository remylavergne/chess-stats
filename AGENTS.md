# AGENTS.md — instructions for AI agents working on chess-stats

## Standing wishes (user, 2026-12-02)

 - **Container deploy is no longer needed for the app.** User (2026-12-05):
   for upcoming developments use only the local dev server — the API on
   127.0.0.1:8000 + vite dev on :5173. Do NOT bring docker/compose into
   development flow. (The container was verified once 2026-12-01 and
   rebuilt with the layout fix; it stands as parked.)
- Keep the companion docs current: **CHANGELOG.md** (dated history of shipped
  features/fixes, newest first) and **FEATURES.md** (catalog of every feature
  available to the user, one short "what/why" entry each). Update both whenever
  something ships.

## Editing rules

- **Plan before touching code — plan mode, every task.** Before writing any
  code, state clearly what will be done (files, behavior changes, approach)
  and ask the user's approval; only then edit. Reading, investigating and
  running checks are fine without asking; CHANGING code is not. No work is
  authorized until the user signs off on the stated plan — an approved plan
  for feature X does not authorize drive-by "improvements" around it. (User,
  2026-12-07, after the opponent-watch agent added an unrequested "renamed"
  status across the whole UI; reconfirmed demand: "Dis moi ce que tu va faire
  avant de le faire comme avec le mode PLAN.")
- **Never touch code unrelated to the requested change.** Keep the diff
  scoped to the files/lines the task needs; incidental "improvements",
  reformatting or renames in unrelated code are off-limits. (User,
  2026-12-04, after a board-orientation regression found in code touched
  only for i18n.)
- **Tests ship with the code (user, 2026-12-23).** Every new feature, bug
  fix, endpoint, page, component or non-trivial behaviour change gets tests
  in the same change: backend in `tests/test_*.py`, frontend in
  `web/tests/*.test.ts(x)` (vitest + Testing Library). A bug fix gets a
  regression test that fails without the fix. No change is "done" without
  them; stale tests that pin the old behaviour are updated, never deleted to
  go green.
- **UI changes follow `docs/ui-guidelines.md`** — clay card shell, the
  canonical `StatTile` (`web/src/components/StatTile.tsx`: tinted icon circle
  + semantic color, no local stat-tile copies), `How`/`Def` explanations for
  every derived number, EN+FR strings in the same edit, `npx tsc -b`, and a
  real-browser check at desktop + mobile widths. (User, 2026-12-17.)

## Git rules

- **Never commit on your own.** Always ask the user first and show what would
  go in (files + what changed). The user commits to stay on top of every
  change. Staging/committing only on explicit approval.

## How the app runs (dev, canonical)

- API: `PYTHONPATH=src .venv/bin/python -m chessstats.api --db var/chessstats.db`
  (port 127.0.0.1:8000; `--host` exists for prod serving). Add
  `CHESSSTATS_MAIA_PYTHON=$PWD/.venv/bin/python` to enable the Maia-3
  fair-play predictions for newly analysed games (maia3 + torch are
  installed in `.venv` locally; without the env var the signal is absent).
  Backfill: `CHESSSTATS_MAIA_PYTHON=$PWD/.venv/bin/python PYTHONPATH=src
  .venv/bin/python -m chessstats.maia --db var/chessstats.db --workers 10`.
- Web: vite dev on :5173 proxying `/api` → API with the prefix stripped.
- The API can also serve `web/dist` same-origin (ApiPrefixMiddleware rewrites
  `/api/*`, StaticFiles mount when `web/dist` exists) — used by the container,
  but also handy for a single-port check after `npm run build`.
- DB: `var/chessstats.db` (SQLite, single source of truth; settings live in the
  `app_config` row and win over env).

## Verification conventions

- **Automatic test runs (agent — do not wait to be asked).** After any edit
  to `src/chessstats/**` or `tests/**`, run the touched tests yourself before
  yielding: `tests/test_<module>.py` for `src/chessstats/<module>.py`, PLUS
  the transversal files when shared code changes (`db.py`, `api.py`,
  `core/**`, `analysis.py`, `fairplay.py`, `ingest.py`): `test_api.py`,
  `test_dashboard.py`, `test_subject.py`, `test_subject_api.py`,
  `test_backlog.py`. Full suite (`make test`) only for cross-cutting changes
  or before a multi-file feature is declared done. After any edit to
  `web/**`: `cd web && npm test` (vitest run; `npm run test:watch` while
  iterating) and `npx tsc -b`. A failing check is never reported done: fix
  first, then state the exact command and result.
- Full suite: `make test` (or `CHESSSTATS_EMBED_URL="" .venv/bin/python -m
  pytest tests/ -q`, ~4 min; 678 tests: 669 passed / 9 conditional skips).
  Coverage gate: `make coverage` (branch coverage, configured in
  `pyproject.toml`, `fail_under = 98`; last run 98.07 % combined: 76 missed
  lines / 99 partial branches). Frontend gate: `cd web && npm run
  test:coverage` (v8 thresholds 98 lines / 96 statements / 87 branches /
  94 functions; last run 98.10 / 96.24 / 87.45 / 94.83). Full local gate:
  `make check` = backend coverage + frontend coverage + build + size budget.
- Frontend: `cd web && npx tsc --noEmit` must be clean; UI changes get checked
  in a real browser at http://localhost:5173 (login = `localStorage
  chessstats.user = "remylavergne"`).
- Never leave test rows in `var/chessstats.db` (drill_state, drill_day,
  game_visit smoke rows: clean up afterwards).
- **Never mutate the user's drill schedule from browser verification.** Every
  headless drill drag is a real graded `POST /drills/attempt` landing in
  `drill_state`/`drill_day`. Use practice attempts, or delete only the exact
  `move_id`s the run touched (match the `last_utc` window) and recompute
  `drill_day` from the surviving rows. NEVER `DELETE FROM drill_state` /
  `drill_day` wholesale — it wipes the user's own attempts too.

## Test infrastructure map (keep current)

- **Backend** — 35 `tests/test_*.py`, 679 tests (670 passed / 9 conditional
  skips). Full: `make test` (~4 min; ~3m55 under coverage). Coverage gate:
  `make coverage` runs `coverage run` with branch coverage + `coverage report`
  and fails under 98 % (`[tool.coverage.report] fail_under = 98` in
  `pyproject.toml`; measured 98.08 % combined, 7 116 stmts / 76 missed,
  2 240 branches / 98 partial). Offline by contract: `tests/conftest.py`
  stubs opponent profiles, `CHESSSTATS_EMBED_URL=""` disables embeddings,
  HTTP via `httpx.MockTransport`, subprocess mocked, SQLite only under
  `tmp_path` / memory — never `var/chessstats.db`. Dedicated files:
  `test_maia.py`, `test_explain.py`, `test_llm_config.py`, `test_db.py`,
  `test_wipe.py`, `test_query_budgets.py` (trace-callback SQL budgets on 34
  read-endpoint cases / 32 paths + flat query count for `/games` at limit 5
  vs 100 and after +60 rows — N+1 guard + EXPLAIN QUERY PLAN pin: per-game
  `move_label` queries must drive from `move`/`game`, never the whole-run
  `move_label_lookup` index); transversal set above. Remaining
  uncovered:
  concurrency / defensive lines in `api.py` (95 %) and a few branches in
  `reference.py` / `habit.py` / `stockfish.py` / `opening_library.py`.
- **Frontend** — vitest 5 + jsdom + RTL 16 + user-event + jest-dom;
  `web/vite.config.ts` (`tests/**/*.test.{ts,tsx}`, env `node`, setup
  `tests/setup.ts` cleanup + localStorage clear, restoreMocks /
  unstubGlobals). 40 files / 672 tests (~5-7 s): `cd web && npm test`
  (`vitest run`), `npm run test:coverage` (v8 + thresholds), `npm run
  test:watch`, `make test-web`; `npx tsc -b` typechecks tests. UI files start
  with `// @vitest-environment jsdom`; partial `@/lib/api` mocks use the
  typed `ApiModule` from `tests/helpers/api.ts`; `api.test.ts` is the
  endpoint contract table. Coverage gate: v8 thresholds 98 lines /
  96 statements / 87 branches / 94 functions (measured 98.11 / 96.29 /
  87.55 / 94.82).
  `tests/i18n-completeness.test.ts` statically scans `src/`
  for every literal `t("…")` key against the base FR dict + every
  `registerFr({…})` block, checks non-empty FR
  values, rejects conflicting FR values registered for the same English key
  (last-wins import-order hazard) and checks call-site `{placeholder}`
  coverage. jsdom limits: React 19 never
  delivers `animationend` (`BrandLogo` spin end untestable), Radix needs
  pointer-capture / scrollIntoView stubs; existing silent catches in Games /
  Openings / Dashboard / Coach / Habits pages are pinned as-is.
- **Regression pins** — frontend: EvalChart fair-play evidence overlay
  (toggle default by verdict, marker priority/colours, burst spans, click
  seeks to ply, FR/EN labels); EvalChart curve points / quality ticks open
  Lichess at the move's `before_fen` (new tab noopener), legend + How hint;
  i18n completeness (missing FR key /
  placeholder / conflicting duplicate key), FR special country names (`flags.ts`),
  ShareCard two-digit move count; page-level flags (GamesPage, GamePage,
  OpponentsPage, JourneyPage, ShareCardPreview country -> `flagImageSrc` ->
  canvas); every GamesPage filter chip -> exact API params, `closed`/`gone`
  chips, offset reset, localStorage persistence, clear-all/search, row
  badges; exact `LABELS` palette + `KIND_COLOR` / Board-brush consistency;
  GamePage fair-play breakdown (two-sided values/percentiles/verdicts,
  generated plain-language per-signal verdict explanations including
  clear-with-outlier, all-firing sides, loose pass, reference band,
  missing-signal dashes, formatters); fair-play quality gate (`_level`
  requires quality evidence: strict 2 / loose 3 points, timing-only
  outliers stay clear);
  FairPlayDot level classes + tooltip formatting; ActivityProvider/Indicator
  (`/activity/active` polling: coach moment chip with done/total progress
  bar, tracked job labels, click navigates game/tab/settings via `onNavigate`,
  one-shot ✓/✗ toasts + 8 s auto-dismiss, local `run()` chip/toast incl.
  rejection + target click, `poke()`, hidden-tab pause, default no-op
  outside the provider; App-shell chip persistence across tabs); ActivityBell
  (unseen badge + seen localStorage, active/recent sections, every job kind
  label + target, local run lifecycle in-progress → recent + failure, empty
  state, click-outside close; App-shell bell navigation to game/settings);
  GamePage debrief wording « le coach écrit le commentaire de la partie #N »
  + chip/toast target; Coach / Habits / Openings / Settings target pins
  (tab or settings section); game-chat ask chip + toast target; Settings
  connection-test chip + toast target; global poke event (`chessstats:poke-status`)
  pinned in ActivityIndicator, ReferenceBuildIndicator, ReferencePrompt and
  Settings build; Habits re-fit chip via poke; EvalChart tick/moment/area
  colours; ShareCard canvas colours; brilliant MomentCard; Dashboard and
  DeepAnalysis colour thresholds; backend `/activity/active` (active
  coach_request rows with game number + done/total progress, tracked job
  kinds included, `fetch` / `reference_build` excluded from active but in
  `recent`, done rows drop out and progress clears, recent history ordered
  newest first with fetch/reference rows); backend: `_pgn_termination` optional
  header, `explain.line_to_san`
  PV replay, `coach._move_facts` TEXT pv; exact POV `result` filter,
  language-scoped `debrief`, `q` opponent/opening/ECO, `site` partition,
  `/games` vs `/games/count` parity for every chip and combinations; SQL
  query budgets / flat `/games` query count (N+1); activity endpoint budget.
- **No automation outside the agent** — no git hooks, no GitHub test CI
  (web CI only typecheck / build / size). The agent runs the tests per the
  rules above.

## Backlog / ideas not taken (with reasons)
- Opponent scouting: rejected from data — 489 distinct opponents, only 3 with
  ≥5 games; you rarely meet the same human twice.
- Time-trouble coaching: rejected from data — error rate after <30 s moves is
  25.1 % vs 29.5 % overall; blunders are not clock pressure.
- Fixed 2026-12-02: chess.com adapter 404'd on uppercase usernames (httpx
  refused chess.com's 301 to the lowercase URL; jobs 10-11 in `job` table).
  The default client now uses `follow_redirects=True`.
- 2026-12-03: non-developer distribution — undecided (hosted multi-account
  instance vs packaged desktop app vs install script). Repo already
  multi-account; hosting is the cheapest route; parked by user ("keep it as
  todo"), no work to do now.
- Settled 2026-12-07 (drill), re-settled 2026-12-08 (sequence then drill
  link, do not re-open): the moment card's "Drill in Lichess" button
  imports position + engine best reply (up to 4 moves, SAN, game numbering)
  via lichess' native `/paste?pgn=` prefill — the only move-carrying route
  without the forbidden chess-to-lichess extension — with White/Black
  names and Elo headers (`momentPuzzlePgn`, web/src/lib/pgn.ts, tests
  web/tests/pgn.test.ts). User accepted the route's costs 2026-12-08:
  prefilled import page + one "Import game" click, lichess' public-access
  banner, White-at-bottom boards (space/⟲ flips when the account played
  Black). Bare position URL (`/analysis/standard/<FEN>`) is the fallback
  when no legal line parses. The engine line also lives on the card as SAN
  text (`engineLineSan`, web/src/lib/engine.ts, tests
  web/tests/engine.test.ts). The interim "Sequence in Lichess" button was
  built and removed the same day, before this re-settlement. Any proposal
  to change the route must re-probe lichess first.
- Added 2026-12-08: "Continue game in Lichess" button beside the drill —
  same route, real game continuation from the moment
  (`momentContinuationPgn`, tests web/tests/pgn.test.ts): drill = engine
  best line, continuation = what was really played.
- Rejected 2026-12-10: Kaladin-inspired fair-play signal ("perfection
  when behind"). A reversal_rate signal — engine-perfect rate on contested
  midgame moves played while win chance < 0.40 — correlates r = 0.905 with
  the existing perfect_rate (242 opponent slots with ≥8 "behind" moves);
  behind-moves are a subset-of-whole, so the correlation is partly
  mechanical, and as a scored signal it would double-count perfect_rate
  without flagging new cheaters. Kaladin's real edge — a CNN trained on
  lichess' labeled cheater dataset — isn't replicable here (no ground-truth
  labels), and the per-move signals it leans on are already covered
  (perfect_rate, midgame_accuracy, flat_clock, fast_perfect_burst). The
  "clutch differential" variant (reversal − perfect) was rejected too: an
  always-on engine cheater is perfect everywhere, so the differential ≈ 0
  and would select clutch humans, not cheaters. Fair-play detection stays
  as-is.
- Shipped 2026-12-10: **landing page** (was "user todo, not started") —
  `landing/index.html` + `.github/workflows/pages.yml` (official Pages
  Actions, uploads `landing/` as-is on pushes touching `landing/**`),
  target `https://remylavergne.github.io/chess-stats/` — live since
  2026-12-11; configure-pages `enablement: true` creates the Pages site
  on the first run, no manual toggle). Exact clay theme, bundled fonts,
  auto-dark. v2 (2026-12-11): hero = scattered
  postcard collage of live app crops (`landing/assets/frag-*.png`)
  replacing the browser-window mockups; the frame border lives on the
  img, not the overflow-hidden clipper (some rasterizers blank
  clipper-decorated img children — headless WebKit; real Chrome renders
  both). `portfolio/index.html` is a separate pre-clay dev showcase —
  untouched. v2 carries ~30 lines of progressive-enhancement JS (gate
  + IO reveal + parallax): content visible without JS, all motion
  reduced-motion-guarded.
- 2026-12-14: **Maia-3 fair-play signal — spiked, parked** (user asked
  "on garde comme ça, explore maia" then "lance le spike, on verra pour
  l'intégration après les résultats"). Model: CSSLab/maia3 (ICLR 2026,
  transformer, rating-conditioned `setoption SelfElo/OppoElo`), HF weights
  `UofTCSSLab/Maia3-{5M,23M,79M}`. **License**: code AGPL-3.0 — a public MIT
  repo does NOT satisfy the network clause; the clean route is running
  maia3 *unmodified as a UCI subprocess* (like Stockfish), NOT importing
  `maia3` in `src/chessstats`. **Weights are not explicitly licensed**
  (the HF card defers to the repo, which covers only code) → the real
  blocker for any distribution (packaged/hosted); local personal use is
  fine. Spike results (5M, CPU, venv `/tmp/maia-spike`, repo untouched):
  speed 0.015 s/move → 39 686 library moves ≈ **10 min** (not ~1 min),
  memoizable per position; Elo conditioning verified (italian game move 4:
  d2d3 0.246 @1500 → 0.678 @2600). **The wrong statistic fails**: mean
  played-move probability over all moves is identical in flagged vs normal
  games (0.218 vs 0.218; top-1 47.4 % vs 55.7 %) — Maia predicts *human*
  moves, a cheater's engine move is *not* human-plausible. **The right
  statistic discriminates**: engine-matching moves only,
  `gap = log P(move|player_elo) − log P(move|2400)` — flagged n=55 mean
  −1.24, median −0.81, 96.4 % negative; normal n=37 mean −0.95, median
  −0.55, 89.2 % negative (direction correct; weak separation because the
  library is ~all 400–599 Elo, where every engine move is already
  "unhuman"). **Bug found in maia3's UCI wrapper**: `cmd_position` needs
  7 FEN tokens (`len(tokens) < i + 7`), so every standard 6-field FEN is
  rejected and the board stays at the starting position — patch or fake
  7th field before use. Decision: **not integrating now**; revisit when
  the subject-check brings mixed-Elo opponents (where the rating gap has
  room), then worker subprocess + signal into `fairplay.py` (one-way,
  explainable) + tests. Not a label-free replacement for a classifier —
  one more signal, not a verdict layer.
  - **2026-12-23: integrated** as `maia_agreement` (not the gap signal):
    the ATLAS bench showed its "move at your rating" blue arrow (Maia top-1
    at the player's rating) was invisible to the Stockfish-only signals.
    The signal = share of contested midgame moves equal to Maia-3 5M's
    top-1 at the slot's rating pair (mover Elo self, opponent Elo oppo),
    ranked in the ±300 Elo band like perfect_rate (strict 95/99, loose
    90/95), ≥ 24 moves with a prediction. Per-position cache table
    `maia_move`; `chessstats.maia` spawns `scripts/maia_worker.py` in a
    separate process (AGPL route: maia3 never imported by chessstats;
    `CHESSSTATS_MAIA_PYTHON` names a Python with maia3 + torch — installed
    in the project `.venv` locally); `full_pipeline` hooks it for new
    games. Backfill 87 010 predictions in 129 s (10 workers); honest pool
    median 0.48 / p99 0.75 / max 0.86; ATLAS blue 58/60 strict flagged
    after the signal (was 10/60 vs 9/60 honest). The gap statistic remains
    a possible future second Maia signal. See docs/fairplay.md.
