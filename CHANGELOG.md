# CHANGELOG

Newest first. History before 2026-12-01 predates this changelog (the MVP —
chess.com sync, Stockfish analysis pipeline, labels, dashboard, patterns,
coach reports — shipped silently); see FEATURES.md for what exists today.

## 2026-12-28
- **Animated engine-line player: hover auto-plays the line, click replays it
  in an overlay** (game #718 "après Nd2 Bxa1 Ba3 Rfe8 Qxa1" — no need to open
  Lichess to see the continuation):
  - `findEngineLines` hits are replayed into full move sequences
    (`lineSequences` in `moveRefs.ts`: before/after FEN, SAN, ply, from/to);
    `Md` gets `lineSteps` + `onLinePreview`/`onLinePlay`.
  - **Hover** over a quoted engine-line link opens `LineHoverPreview`
    (`web/src/components/viewer/LinePlayer.tsx`): a 360px chessground board
    that auto-plays the sequence (450 ms start, 900 ms per move, 1.4 s hold
    at the end and at the start, loops; reduced-motion shows the static first
    move), with the played-move arrow, `i/n` counter and highlighted move
    strip. Ctrl/Cmd/Shift+click and middle-click keep the native Lichess link.
  - **Plain click** opens `LinePeek`: modal replay with play/pause,
    previous/next/restart, clickable move strip, keyboard (←/→ step, Space
    play/pause, Home restart, Esc close), auto-play once then stop at the
    end, and the "Analyze on Lichess" /paste link. Wired in the debrief, the
    moment cards and the coach chat via `GamePage` (`previewLine`,
    `openLinePlay`).
  - tests: new `web/tests/line-player.test.tsx` (hover frames/loop/position,
    reduced motion, full player controls/keyboard/close/autoplay);
    `chessLines`/`moveRefs`/`components`/`moment-card`/`game-chat`/`game-page`
    updated for the steps + click behaviour.
- **Fix: quoted engine-line continuations become ONE Lichess link / hover
  sequence** (game #718 moment `Bg4` quoted "après Nd2 Bxa1 Ba3 Rfe8 Qxa1" —
  each SAN became a separate plan token instead of one sequence):
  - `findEngineLines` only matched prefixes of a move's stored `best_line`;
    when the coach names the best move in one sentence and its continuation in
    the next, the continuation did not match and `annotateSanMoves` turned
    every SAN into an independent token. `findEngineLines` now matches any
    contiguous slice (≥ 3 plies), replays the line to the slice's position and
    builds the `lichess.org/paste` PGN (FEN + numbering) from the slice start;
    each hit carries `beforeFen`, `ply` (first quoted move), `sourcePly`,
    `ucis` and `sans`.
  - hover previews for engine-line links now use a `MoveRef` of the line's
    first quoted move (`lineStartRefs`, `Md lineRefs` prop) instead of looking
    a game ply up — correct for a continuation (position after the unquoted
    prefix); `annotateSanMoves` replays line steps only up to the end of the
    quoted slice so later line moves no longer shadow played moves (e.g.
    "Votre Bg4" resolves to the played ply-29 move again, not step 12).
  - tests: `chessLines.test.ts` (continuation, middle slice, game-718
    4-field-FEN PGN), `moveRefs.test.ts` (one sequence, step positions, no
    shadowing), `moment-card.test.tsx` + `game-chat.test.tsx` + updated hover
    assertions in `components.test.tsx`.
- **Fix: truncated coach answers are no longer cached as complete explanations**
  (game #718 moment Qe7 stopped mid-sentence at "Avant chaque"):
  - `report.chat()` only escalated `max_tokens` when a `finish_reason="length"`
    reply was EMPTY; a non-empty tail cut mid-sentence was returned and cached
    forever in `moment_coach` / `game_coach`. It now retries on `length`
    regardless of content (budget doubling up to 32768, OpenAI + Ollama
    `done_reason`), and raises after the last attempt instead of returning a
    partial answer — no truncated text can be persisted again.
  - tests in `tests/test_report.py`: partial reply with `length` escalates
    and returns the complete retry; persistent `length` raises after 4
    attempts; Ollama `done_reason="length"` covered too.
  - 22 already-truncated cached rows (14 moments, 8 debriefs) deleted from
    `var/chessstats.db`; game #718 moments regenerated (Qe7 explanation now
    complete, ends "il fallait commencer par Rxf6.").
- **Fix: coach explanations inside moments now link engine lines and hover SAN moves**
  (regression — the debrief and chat had it, the moment cards did not):
  - `MomentCard` annotates `entry.body_md` with `linkEngineLines` +
    `annotateSanMoves` using the full game moves (new `moves`,
    `onMovePreview`, `onMoveClick` props passed from `GamePage`), and passes
    `linePlies` / `moveRefs` / hover callbacks to `Md`: quoted engine lines
    become `lichess.org/paste` links (hover previews the source position),
    SAN tokens become hoverable move buttons, `ply N` chips keep working.
  - tested in `web/tests/moment-card.test.tsx` (link + hover + click) and
    `web/tests/game-page.test.tsx` (preview wired through the page); verified
    in the browser on game #718 (moment 21 line link + board preview,
    moment 29 `Be5` token preview).
- **Privacy: no personal hostname hardcoded in the repo**:
  - `web/vite.config.ts` no longer lists the Tailscale hostname in
    `server.allowedHosts`; extra Host headers now come from the
    `VITE_ALLOWED_HOSTS` env var (comma separated, empty by default).
    Covered by `web/tests/vite-config.test.ts`.
  - `.gitignore` already ignores every `*.db` (plus `*.db-wal`, `*.db-shm`
    and `var/`), so `var/chessstats.db` can never be committed by accident.
- **Coach prose: standalone SAN moves are hoverable, like `ply N` chips**:
  - `web/src/lib/moveRefs.ts` (`annotateSanMoves`) links SAN tokens in chat
    replies and debrief prose (English and French notation `R/D/T/F/C`,
    French spelling resolved when unambiguous): a played move previews its
    actual ply; a move quoted inside an engine line previews the position
    replayed with chess.js from the move's `before_fen`; a hypothetical plan
    move (`Kc1`, `Kb1`, `Td1`…) previews the last resolved position in the
    message with its destination square highlighted and a « plan move »
    caption — never an invented board. Bare squares (« le roi sur b1 »), code
    spans, existing links and ambiguous spellings stay plain text.
  - `Md` renders `move:<n>` tokens as dotted inline buttons (hover preview +
    click → ply overlay for played moves); `Board` gains `planSquare` to
    highlight the plan destination; `PlyHoverPreview` gains the plan variant.
  - tested in `web/tests/moveRefs.test.ts`, `components.test.tsx`,
    `game-chat.test.tsx`, `game-page.test.tsx`; verified in the browser on
    #717 (`Nxd1` game, `Kxd1`/`f3` line, `Kc1`/`Kb1`/`Td1` plan anchored
    after `Kxd1`).
- **Coach prose interactivity: bold ply chips, chat Lichess links, moment shortcuts**:
  - hovering a quoted engine-line link (chat reply or debrief) now shows the
    same miniature position preview as a `ply N` chip (the position the line
    starts from); the link still opens Lichess on click. Tests in
    `components.test.tsx`, `game-chat.test.tsx`, `game-page.test.tsx`.
  - `markdown.inline()` recurses into `**…**` segments, so a bold-wrapped
    ply reference (`**ply 16: `Bb5+`**`, the usual coach format in chat
    replies) becomes a hoverable/clickable ply chip with proper code spans
    (no literal backticks) — fixes the missing hover preview in the coach
    chat (game #595), also applies to bold links.
  - `GameChat` runs `linkEngineLines` on coach replies (same as the
    debrief): quoted engine lines (e.g. « Ka7 Kf2 Rf6+ Kg1 Rd6 Ra3 » on
    game #711) become `lichess.org/paste` links; `findEngineLines` skips
    engine-line matches inside backtick code spans.
  - `MomentCard` shows the **Drill in Lichess** / **Continue game in
    Lichess** buttons on every moment, not only those with an explanation.
  - `splitPlyRefs` handles ranges like `ply 5–6` / `ply 5-6` (one chip per
    ply instead of a chip + stray « –6 »).
  - tests: `components.test.tsx`, `game-chat.test.tsx`, `moment-card.test.tsx`,
    `game-page.test.tsx`, `chessLines.test.ts`, `plies.test.ts`; browser
    checks on #595 (bold chip hover), #711 (Lichess link, `ply 5`/`ply 6`,
    moment buttons).
- **Chart fair-play legend: both sides compared at once**:
  - when both players have move evidence, the legend next to the
    evaluation chart shows each counter as `you · opponent`
    (parfait rapide, Maia n°1, top 3 moteur, parfait moteur, rafales),
    with the side whose markers are drawn on the curve emphasised; the
    you/opponent toggle still chooses the visible markers.
  - renamed the fair-play signal `fast_perfect_burst` to “Longest
    fast-perfect burst” / « Plus longue rafale de coups parfaits rapides »
    (longest run length) so it no longer shares the legend's burst wording
    (number of shaded runs) with a different number (game #697: 4 runs vs
    longest 3).
  - tests in `web/tests/eval-chart.test.tsx`; verified in browser on #697.
- **Coach debrief: quoted engine lines become Lichess links**:
  - when the debrief quotes a move's engine best line literally (e.g. « la
    ligne Bxb4 Na2 Rxe3 Nxb4 Rxa3 Rxa3 »), the frontend matches it against
    the analysis `best_line` + `before_fen` of every move and renders the
    sequence as a link to `lichess.org/paste?pgn=…` prefilled with that
    position and the quoted line (same route as the drill button; ≥ 3 SAN
    plies, move numbers tolerated, longest match wins; bare position URL
    fallback).
  - markdown renderer learns external `[text](https://…)` links (only
    http(s), `target=_blank` + `noopener`); `momentPuzzlePgn` gains optional
    `maxMoves` / `event` (default unchanged: drill, 4 plies).
  - `COACH_SYSTEM` now asks the model to copy `engine_line_san` verbatim
    (space-separated SAN, no move numbers) so future debriefs match reliably.
  - verified on game #716: the two quoted lines (ply 27 and ply 29) link to
    the correct prefilled positions; tests in `web/tests/chessLines.test.ts`,
    `pgn.test.ts`, `components.test.tsx`, `game-page.test.tsx` and
    `tests/test_api.py`.
- **Game-analysis endpoint 50x faster, called once**:
  - the three per-game `move_label` queries (`losses`, `phases` in
    `api.py`, `significant_moments` in `coach.py`) now pin `move`-first join
    order with `CROSS JOIN`: SQLite was driving from `move_label_lookup`
    (`eval_run_id, policy_id, label`) — matching the whole eval run (~700k
    rows) instead of the game's ~100 moves — ~0.23 s per query (~0.73 s per
    request, ~2 s under StrictMode's double call). Warm request measured
    **0.73 s → 0.015 s**; a new EXPLAIN-QUERY-PLAN test in
    `tests/test_query_budgets.py` pins the plan.
  - `api.analysis` joins the in-flight coalescing map: React StrictMode's
    double mount now shares one request (browser check: 1 call, 38 ms).
- **Page-load status calls no longer repeat or stall the app**:
  - `fairplay._band_ref` is memoized per reference epoch (sorted rating
    index + per `(rating, time_class)` band, dropped with `_REF_CACHE` on
    `invalidate_level_cache()`): `/nav/badges` and `/fair-play/flagged` no
    longer re-scan the ~20k-slot reference pool 1.1k times per request
    (measured 1.9 s → ~0.12 s warm), which had also starved the event loop
    and slowed every other concurrent request at page load
    (`/fairplay/reference/status` 27 ms alone → 2.2 s during the stall).
  - `api.navBadges` / `api.referenceStatus` coalesce identical in-flight
    fetches, so two components (and StrictMode double-mounts) share one
    request (1 call each at load, down from 2 and 4).
  - Nav-badge polling is split from tab acknowledgement: one GET on
    sign-in + a 60 s poll (paused while the document is hidden, refreshed
    on visibility), and entering a badge tab only sends `POST /nav/seen`
    and clears the badge locally — no refetch on tab switches.
  - `api.activityActive` joins the same in-flight coalescing map, so
    StrictMode's double mount fetches `/activity/active` once.
  - `ReferenceBuildIndicator` slows its idle poll from 10 s to **60 s**
    (2 s while a build runs, 15 s hidden; `POKE_EVENT` and visibility
    still refresh immediately).


 ## 2026-12-27
- **Global activity dock (bottom-right)**:
  - new `GET /activity/active`: queued/running coach moment generations
    (`coach_request` rows with live `done`/`total` progress stored in the new
    `coach_request.progress` column, filled by `generate_moments`' progress
    callback for manual and auto-coach runs) plus the tracked job kinds
    (`habit_fit`, `subject_check`, `opponent_sweep`, `country_sweep`); sync
    and the Lichess reference build keep their dedicated chips.
  - new `ActivityProvider` / `ActivityIndicator` docked beside the sync chip:
    polls `/activity/active` (2 s active, 10 s idle, paused when hidden),
    renders spinner chips with progress bar (`a/b`), survives navigation and
    reload, click a moment chip to open the game / a job chip to open
    Settings, raises one-shot ✓/✗ toasts (8 s) read back from
    `/games/{id}/moments` or `/jobs/{id}`.
  - `useActivity().run()` wraps blocking long calls in the same dock: game
    debrief generate/redo, coach report, patterns report, opening
    explanation, storage sweep, backup, DB move/create, account wipe,
    reference purge; coach moments, habit fit, subject check, opponent and
    country sweeps call `poke()` so their chip appears immediately. GamePage
    "Explain all moments" is now visible bottom-right while it runs, even
    after leaving the page.
  - debrief generation now reads « le coach écrit le commentaire de la partie
    {n} » (chip label + inline placeholder) and its chip/toast carries a game
    target: leaving the game page and clicking the chip or toast returns to
    the game detail. Every `run()` action carries a target too (game, coach /
    patterns / openings tab, settings section) so chips, toasts and bell rows
    bring you back to the page the action belongs to.
  - header activity bell (`ActivityBell`, main shell + game page): dropdown
    with « en cours » (local runs, active moments with progress, active jobs)
    and « récents » (server `recent` — finished jobs incl. sync + reference
    build, finished coach moment requests — merged with this session's
    `run()` events), unseen-count badge persisted in localStorage, rows
    navigate to game / tab / settings section, click-outside closes.
  - `GET /activity/active` gains `recent` (20 newest finished events, game
    numbers resolved in bulk: one owner lookup + `gameno.numbering` per
    owner).
  - remaining slow actions surfaced: game chat question (`le coach rédige sa
    réponse…` → `le coach a répondu`, target game), Settings « tester la
    connexion » (`test de la connexion au modèle…` → `test de connexion
    terminé`, target chat section); `activity.poke()` now also broadcasts a
    window event (`chessstats:poke-status`) that `ReferenceBuildIndicator`
    listens to, so building / updating the Lichess sample (Settings +
    first-launch prompt) lights its chip immediately; Habits re-fit already
    poked `habit_fit` (now pinned by a test).
  - tests: backend `/activity/active` + recent history + progress + query
    budget; frontend 25 ActivityProvider/Indicator + 7 ActivityBell tests,
    App chip/bell navigation tests, GamePage debrief chip test, target tests
    for Coach / Habits / Openings / Settings pages, chat-ask chip + toast,
    Settings connection-test chip + toast, reference build poke event and
    Habits re-fit poke/chip tests; i18n EN+FR.
- **Settings section menu: French label overflow fixed**: the desktop sidebar
  was 190 px wide with `whitespace-nowrap` links, so « Synchronisation
  automatique » spilled past the card edge. The column is now 240 px and
  labels wrap on desktop (`lg:whitespace-normal`) while the mobile strip
  keeps its horizontal scroll.
- **Reference sample rebuilt (additive)**: job #140 scanned the full ~600 MB
  dump window (1 834 814 games, 1 029 733 eligible → 4 764 selected with the
  new sampler) and analyzed 4 598 new games in 8 h 53 (16 workers; 166
  overlaps reused). Pool now 10 080 games — 9 372 reference games / 18 744
  reference sides (≈1 700–1 900 sides per band from 600 up, 1 235 in
  400–600); reference self-check 232 / 16 710 judgeable sides non-clear
  (1.4 %: 119 watch, 94 suspicious, 19 highly) vs 1.5 % before the rebuild.
- **Fair-play reference sample quality**:
  - sampler: uniform hash-ordered selection over the scanned dump window
    instead of first-come per band; at most 5 games per player; skips games
    under 30 plies and games with >400 Elo rating gap (cleaner slots, less
    wasted Stockfish work).
  - rating bands are now stratified by time class (blitz vs rapid/classical)
    when the ±300 Elo band has ≥40 judgeable slots of that cadence, falling
    back to the mixed band otherwise — clock/burst signals compare like with
    like.
  - reference self-check: `/fairplay/flagged` scores the reference sample
    itself with the strict profile and reports `reference_self_check`
    (non-clear share + level counts); the fair-play page shows the share in
    the reference pool details (2026-12-24 build: 1.5 % of 7 870 judgeable
    sides non-clear). `_pct_rank` now uses `bisect` (log-time ranks).
  - tests: sampler hash order / player cap / new filters, time-class
    stratification, self-check counts + caching, fair-play page display.

## 2026-12-24
- **Reference build progress chip + full-CPU workers**:
  - global bottom-right chip (`ReferenceBuildIndicator`, docked above the
    sync badge) shows the running Lichess reference build on every screen
    and after reload: percentage + mini bar from `batch x/y`, or the raw
    step (downloading MB / sampling) before batches; clicking opens
    Settings → Reference pool directly.
  - completion/failure toast once the job ends (8 s auto-dismiss).
  - reference-build workers now default to `CHESSSTATS_SF_WORKERS` or every
    logical CPU (16 on M4 Max: 12 P + 4 E; was hard-coded 12); the download
    stream and dump sampling report periodic progress messages; `progress_cursor`
    attaches structured `batch/batches/percent` to batch lines.
  - tests: backend default workers / sampling + download progress /
    progress cursor (3 new); frontend indicator (10) + App chip persistence
    + Settings deep link.
- **Lichess reference sample: 500/band, first-launch proposal, Settings
  build/update, evolution tracking**:
  - `PER_BAND` raised from 200 to **500** games per 200-Elo band (400+);
    existing samples stay and the next build adds the missing games.
  - first launch on a database without a reference sample now proposes a
    one-click background build (or **Later**, remembered in `app_config`);
    nothing downloads before the click.
  - Settings → **Reference pool** gains **Build / Update the Lichess
    sample**, shows month, games per band, incomplete/stale warnings
    (legacy <500/band or older than 45 days) and live job progress.
  - the ±300 Elo band is recomputed per game from stored ratings, so a
    player's rating evolution is followed without rebuilding; stale or
    incomplete samples propose an update at launch.
  - new `reference_build` job kind, `GET /fairplay/reference/status`,
    `POST /fairplay/reference/build`, `POST /fairplay/reference/dismiss`;
    `reference.py` stores build metadata in `app_config`.
  - tests: backend status/staleness/dismiss/build endpoint; frontend
    ReferencePrompt (App + component), Settings build/update/errors, API
    contract; coverage gates green.
- **Fair-play false positives reduced**: non-clear verdicts now need real
  quality evidence (`midgame_accuracy`, `perfect_rate`, `maia_agreement`,
  `rating_plausibility`; mild=1 / strong=2 points):
  - strict requires 2 quality points, loose 3; isolated timing-only outliers
    (`flat_clock`, `fast_perfect_burst`) stay `clear` even at p99. Timing
    signals now support quality evidence instead of creating a flag alone.
  - effect on the live library: opponent flags 70 → 4 (66 `watch` were
    almost all single-signal timing noise), own-side watch+ 84 → 8.
    Games 700, 677 and 353 (known players / son, all flat-clock or burst
    outliers) now read clear on both sides.
  - the game-detail breakdown explains a clear-with-outlier case literally
    ("No flag: N signal(s) sit above their individual threshold … but they
    do not meet the quality-evidence bar") instead of listing them as
    suspicious reasons; How text and FR/EN strings updated.
  - regression tests for the quality gate (strict + loose, cited game
    patterns) and the new frontend explanation.
- **Game detail fair-play breakdown**: below the eval chart, a two-sided
  comparison now explains both players' verdicts in plain language:
  - side-by-side value + percentile + verdict (`normal` / `mild` / `strong`)
    for every fair-play signal, with flagged rows tinted;
  - generated plain-language explanation of each verdict: `clear` says no
    signal is above threshold; `watch`/`suspicious` explains each firing
    signal literally in words (e.g. "Fast-perfect burst: 3 engine-perfect
    moves in a row, each in under 2.5 s — only the top 5% of similar-rated
    players do that") plus whether the other indicators stay normal;
  - strict + loose verdict and the ±300 Elo reference band with side count;
  - `How` glossary reused from the shared fair-play vocabulary. EN+FR tests
    in `game-page.test.tsx` + `i18n-completeness.test.ts`.
- **Self fair-play stats (false-positive calibration)**: the same reference
  pool, rating band and strict/loose thresholds now also score the account's
  own side:
  - `/games/{id}/analysis` ships `fair_play_self` / `fair_play_self_loose`
    for the owner color (same signals/tooltip payload as the opponent dot),
    plus `fair_play_self_evidence` (own move markers for the eval-chart
    overlay);
  - the GamePage shows the fair-play dot on the owner's player card too;
  - the eval-chart evidence overlay has a **you / opponent** side switch
    when both sides have evidence (default = side with the higher level);
  - `/fairplay/flagged` adds `self_counts` (distribution of own sides across
    analyzed games), rendered as a "Votre côté — même échelle fair-play"
    card with canonical StatTiles on the Fair-play page.
- **Eval chart → Lichess**: clicking any move point on the curve (transparent
  hit target r=7) or its zero-line quality tick opens
  `lichess.org/analysis/standard/<before_fen>` in a new tab from the position
  **before** the move, so the played move can be compared with engine lines;
  legend hint, tooltip line and `How` definition added (EN+FR), with no change
  to moment/evidence marker clicks. Tested in `eval-chart.test.tsx`.
- **Fair-play evidence overlay on the eval chart**:
  - `/games/{id}/analysis` now ships `fair_play_evidence` (side, per-move
    flags in the quality window, fast-perfect burst spans) computed by
    `fairplay.move_evidence` from the same labeled run, MultiPV 1–3 and
    Maia predictions; only one suspect side is projected.
  - `EvalChart` gains a shield-icon **fair-play evidence** toggle in the
    chart legend row (default on for watch/suspicious/highly_suspicious, off
    otherwise), with a hover/focus tooltip listing the full marker legend
    with per-kind move counts (engine-perfect, fast-perfect, Maia top-1,
    top-3, burst spans) and click action: markers on the eval
    curve for engine-perfect, fast-perfect, Maia top-1 and imperfect
    top-3 moves; priority colours; shaded fast-perfect burst spans; click
    seeks to the ply; tooltip shows the evidence flags,
    time spent, engine margin and Maia top-1; legend + how-to definition.
  - Backend: `test_move_evidence_flags_bursts_and_rating_pair` + analysis
    API shape assertion; frontend: EvalChart overlay/default-open tests;
    SQL budget for `/analysis` updated 29 → 34 queries (ceiling 36).
- **Fair-play bug fix pass (4 bugs)**:
  - `flat_clock`/`fast_perfect_burst`/`timing_vs_difficulty` clock spend:
    `fairplay._slot_stats` now reads the increment from `game.time_control`
    (`600+5` → 5 000 ms; fallback to the old max-jump heuristic only for
    rows without a parseable header) and applies the documented formula
    once (`prev_own_clock + inc - cur_own_clock`). The old code added the
    increment twice and inferred it from clock jumps; 460 non-daily games
    with positive increment in the live DB were affected. Regression tests
    cover zero-think increments, varied real spends with `300+5`, and the
    headerless fallback.
  - `reference.purge` deletes `maia_move` rows for dead positions before
    deleting `position`, fixing `FOREIGN KEY constraint failed` (the live
    DB has ~59.9k Maia predictions on reference-only positions).
  - `subject._qualifying_moves` aligns the 1-based `opening.deviation_ply`
    with 0-based `move.ply`: the first out-of-book move now counts as a
    decision instead of dropping it plus the following move.
  - `fairplay._suspicion_side` ranks `unknown` below `clear` so an
    ownerless game's verdict no longer depends on color order.
- **Coverage gates, SQL query budgets, i18n completeness** - local
  regression safety net, still no CI:
  - `make coverage` runs the backend suite with branch coverage and fails
    under 98 % (`pyproject.toml`, measured 98.22 %, 648 passed / 9 skipped,
    35 files); `npm run test:coverage` adds `@vitest/coverage-v8` and fails
  under 98 lines / 96 statements / 87 branches / 94 functions (557 tests,
  35 files; measured 98.18 / 96.15 / 87.98 / 94.79). `make check` chains
    backend coverage + frontend coverage + build + bundle-size budget; `make
    test` pins `CHESSSTATS_EMBED_URL=""`.
  - `tests/test_query_budgets.py` counts SQL statements via a connection
    trace callback on 33 read-endpoint cases / 31 paths (ceilings measured + small margin)
    and asserts flat query counts for `/games` from limit 5 to 100 and after
    inserting 60 more games — catches N+1 regressions (the `3439c71` class).
  - `web/tests/i18n-completeness.test.ts` statically verifies every literal
    `t("…")` key has a non-empty FR entry from the base dict or a
    `registerFr({…})` block and that every `{placeholder}` is supplied at the
    call site. Found and fixed 5 missing FR strings (`sections`, GamePage
    explanation help, Settings cache help, `Chat:`, `Embeddings:`) and the
    FR plural `{plural}` on superseded vector rows. Also rejects conflicting
    FR values for the same English key: fixed the 10 existing collisions
    (`err/partie`, formal `vos` wording, `il reste {clock}`, `la ligne`,
    `précédent`/`suivant`, `pseudo lichess…`, and removed the unused `opp` /
    base `clear` collisions).
- **Chart, evaluation-colour, fair-play and brilliant-move regression
  tests** - 31 new frontend tests (34 files / 552 total, ~4.3 s), no `src`
  change except one fix: the Board's inaccuracy arrow used the drifted
  yellow `#d8b91c` instead of the label palette `#e3c11c`; board brushes are
  now pinned to `LABELS` for all 8 labels. Pins added: exact `LABELS` table
  (`bg`/`fg`/`shape`/`glyph`/`icon`) + `LABEL_ORDER`; exact `KIND_COLOR` /
  `KIND_NAME` and consistency with `LABELS`; every Board brush colour /
  opacity / lineWidth; exact `LabelDot` / `LabelIcon` colours; `FairPlayDot`
  per-verdict CSS classes, loose dot and tooltip signal formatting
  (`value · pNN`, `—`, ceiling, verdict suffix, unknown key, FR names,
  reason precedence); SubjectCheck verdict chip tones + standout star;
  `EvalChart` tick colours per label, moment dots, area fills, phase-band
  opacities, legend dots; `ShareCard` canvas colours and brilliant legend;
  `MomentCard` brilliant (badge, colour, you vs opponent, FR); Dashboard
  score/delta colour thresholds and best-move % including brilliant;
  DeepAnalysis label bar/legend colours and trend tones.
- **Flag and filter regression tests** - 16 new frontend tests (34 files /
  521 total, ~4.5 s) and 6 new backend tests in `test_api.py` (76 passed
  with `test_countries.py`), no `src` changes:
  - flags: page-level assertions for `.fi-*` / special badges on GamesPage,
    GamePage, OpponentsPage and JourneyPage; `ShareCardPreview` now proves
    the country -> `flagImageSrc` -> canvas image wiring; FR `Galice` badge,
    `flagImageSrc("XW")` -> `gb-wls`;
  - frontend filters: every GamesPage chip (site, type/rated-unrated,
    opp/flagged-clean-closed-gone, engine, coach, seen, fav) sends its exact
    `api.games` + `gamesCount` params; clear-all and clear-search, offset
    reset after paging, `localStorage` persistence, row flag/UNRATED/watch
    badges, `x of y` header;
  - backend filters: exact `result` semantics from the account's POV (white
    and black), `debrief` language-scoped has/none, `q` on opponent/opening/
    ECO case-insensitively, `site` partition, `/games` vs `/games/count`
    parity for every chip and combinations, `closed`/`gone` + result/site
    combinations.
- **Backend regression suite** - 287 new pytest tests (639 passed /
  9 skipped, ~3m45 with coverage) raise statement coverage from 84 % to
  **99.0 % lines** (6 671 / 6 737; 66 lines left, mostly concurrency and
  defensive guards in `api.py`). Weak modules filled: `maia` 17 -> 99 %,
  `reference` 55 -> 98 %, `habit` 62 -> 99 %, `sources/lichess` 65 -> 99 %,
  `sources/chesscom` 85 -> 99 %, `llm_config` 75 -> 100 %, `gamechat`
  77 -> 100 %, `explain` 83 -> 100 %, `api` 81 -> 96 %, `opponents` /
  `db` / `backups` / `report` -> 100 %, `stats` / `book` / `opening` /
  `fairplay` / `drills` / `subject` / `wipe` / `ingest` / `journey` /
  `purge` / `deep_analysis` -> 100 %. New files: `test_maia.py`,
  `test_explain.py`, `test_llm_config.py`, `test_db.py`, `test_wipe.py`.
  All offline (HTTP/subprocess mocked, SQLite under `tmp_path`).
- **Fixes found by the new backend tests** - `_pgn_termination` no longer
  crashes (`AttributeError`) when a PGN lacks the `[Termination]` header
  (affected chess.com archive and lichess export parsing); `explain.line_to_san`
  now replays the PV with `board.push`, so multi-move engine lines render in
  full instead of stopping after move 1; `coach._move_facts` no longer joins
  the TEXT `evaluation.pv` with `" ".join()` (which inserted spaces between
  every character and made `engine_line_san` always empty). Each has a
  regression test.
- **Frontend regression suite (vitest + Testing Library)** - `npm test`
  (`vitest run`; `npm run test:watch`, `make test-web`) replaces the
  4-file `node --test` runner: 34 files / 505 tests in ~3.5 s covering the
  app shell, all 12 pages, every shared component + `ui/` primitives, viewer
  panels (moment card, ply peek, chat, subject check, share card, eval
  chart, board), stores/i18n and libs — including an endpoint-contract
  table for all 81 `api.*` methods. Coverage (v8): 98.1 % lines, 95.9 %
  statements, 87.1 % branches. Existing `engine`/`flags`/`pgn`/`plies` tests
  migrated unchanged (plus `gamePgn` coverage). Tests typechecked by
  `tsc -b`; AGENTS.md now requires tests with every code change and the
  agent run them after each edit without being asked.
- **Fixes found by the new tests** - Flag/country-name specials (Wales,
  Galicia, International) now resolve in the French UI (`useLocale` passes
  `fr-FR`, the specials map is keyed `fr`); the share card's white/black
  column no longer splits a two-digit move count ("10" → "1 · 0") thanks
  to an `Array.isArray` check.
- **Game page - action row on its own line, grouped, icon buttons** -
  "View on {site}" (was a text link in the title row), "Analyze on
  Lichess", "PGN", "copy PGN" and "Share card" moved into a second action
  line, grouped by purpose with a new `ButtonGroup` (`ui/button-group.tsx`):
  one joined pair open/analyze, one joined pair export/copy PGN, share card
  alone (shared hairline, outer corners only; `copy PGN` outline to join
  its pair). Unicode arrows replaced by lucide icons (same family as the
  rest of the app): ExternalLink (View / Analyze), Download (PGN),
  Copy/Check (copy PGN), ImageDown/X (Share card), RefreshCw (redo / redo
  all), ArrowLeft (games); the same pass on the player-profile link and
  PlyPeek's Lichess button, and across pages: games refresh + prev/next,
  coach "regenerate", habits "redo" / "open drills", openings "Analyze on
  Lichess" / "redo", Settings prose that referenced the ↻ glyph. i18n keys
  lose the arrows (FR updated). The header keeps the title,
  site/speed/date/opening/termination and the favourite star.
- **My game number (`#N`, 1 = first game)** - `game.id` is the global key
  (also counts the Lichess reference sample + subject-check games, so a
  700-game library shows ids above 2800). New `chessstats.gameno` derives
  the account's own chronological number (start_utc, then id; 1..N, read
  time). `/games` rows and `/games/{id}/analysis` now carry `my_game_no`
  (analysis falls back to the owner player when no account is passed);
  the opening-coach repeat (`example_game_no`), habit samples, drill
  items and fair-play flagged rows too. UI: `#617` next to the date on
  every card, `Game #617` in the game page title, `game #617` in the
  share-card PNG footer + download names, "Open game #617" (openings),
  habits/drills/fair-play fallbacks - internal id stays the URL key.
  Tests: `tests/test_gameno.py` (chronological order, ties, undated
  games, foreign games have no number) + `test_games_my_game_no_counts_
  only_my_games` (series, filter independence, analysis payload).
- **Logo easter egg** - five quick clicks on the chess-stats knight (header,
  login card or the landing page logo/header brand) make it pop (scale
  ~3.6x), spin twice and settle back in place in ~0.95 s: transform-only so
  the layout never moves, lifted above the header while it spins,
  `pointer-events: none` during the animation; a pause of more than 1.4 s
  resets the streak; `prefers-reduced-motion` skips it. New `BrandLogo`
  component (used in the header at 22 px and the login card at 26 px - the
  login Card is now overflow-visible so the growth isn't clipped); the
  landing has the same keyframes + a small vanilla-JS click counter on
  `.logo` / `.brand img`. Keys: `web/src/index.css` + `landing/index.html`
  (`@keyframes logo-spin`).
- **New logo / app icon** - replaced the violet gradient tile + hand-drawn
  rook-bars with the K9 proposal: the kiwen-suwi knight (neverRare,
  CC BY 4.0 - credited in the landing footer) on a paper tile
  (#f4efe4, hairline ring), switching to an ink tile (#1b1f27) + white
  knight under `prefers-color-scheme: dark`. `web/public/favicon.svg` +
  `landing/assets/favicon.svg` (same SVG), `web/public/apple-touch-icon.png`
  regenerated 180x180 (full-bleed paper), app header/login pick the new
  favicon automatically; landing logo alt text + credit updated.
  Proposals board kept in `var/logo-proposals/` (untracked).
- **Fair-play signals banded to the player's rating** (`_band_ref`) - qa
  on the pool showed the shape signals drift with rating while still being
  scored against the WHOLE pool (low-Elo-leaning): `clock_cv` p5/p50
  0.576/0.844 at 400±300 -> 0.549/0.874 at 1000±300 -> 0.657/1.135 at
  2200±300; `burst` p95 2 / 3 / 6; `top3_share` p95 0.474 / 0.545 / 0.667
  (global p95 4 / 0.583 and p5 cv 0.584). So a normal 2200 slot with burst
  4-5 or top-3 share 0.58-0.66 was flagged while its flat_clock was nearly
  dead. `_band_ref` now builds banded `cv`/`burst`/`top3` arrays (per-signal
  global fallback when the band array has < MIN_BAND_SLOTS values);
  `timing_vs_difficulty` (rho, p5 ~ -0.40 in every band) stays global;
  accuracy/perfect/maia + the bot-shape gate unchanged. Pool effect
  (strict): watch+ 552 -> 541 of 5186; 1800+ bands watch 178 -> 147,
  suspicious 15 -> 8; <600 band watch 97 -> 143 (low-Elo bursts of 3 now
  judged against low-Elo peers). Benches re-run with the banded references:
  chesscheat 87 % flagged / 37 % susp+ at 100 % usage (was 88 % / 27 %),
  Chess Vision 100 % flagged at every fraction (susp+ 98-100 %),
  ATLAS green 98 % flagged / 92 % susp+, blue 58/60 (97 %) / 25 % susp+
  strict (97 % loose) - detection at the library's 400-500 Elo intact.
  Tests: banded cv/burst/top3 arrays, per-signal thin fallback, burst at
  2200 no longer flagged by the global tail. Docs + caveats updated.
- **Unrated games: fetched + TYPE filter** - unrated games (chess.com
  `rated=false`, e.g. the 3 rapid games vs L_R13469 played after the last
  auto-sync) are ingested and analyzed like any other game; the sync job
  fetched the 3 missing ones (ids 2894-2896). The games page got a TYPE
  chip (all / rated / unrated): `/games` and `/games/count` accept
  `rated=rated|unrated` (unrated = `rated=0` OR NULL - the feed did not
  mark it rated - and it composes with the OPP flagged/clear path); unrated
  cards carry an UNRATED tag next to the speed badge; the filter persists
  (`chessstats.games.rated`) and is cleared by "✕ clear all". Test
  `test_games_rated_unrated_filter` (partition + counts sum to the total).
- **Opponent flags back after syncs + on the share card PNG** - flags had
  vanished before the names of every opponent met after the one-off country
  backfill (new players are inserted with country NULL and nothing fetched
  them): `_run_refresh` now kicks `_kick_country_backfill` (background
  thread running `opponents.refresh_countries`, same polite sweep as the
  Settings button, shared lock, skipped while another sweep runs). Live DB
  backfilled: 33 opponents checked (2 chess.com handles still 404, lichess
  AI bots excluded by design) -> flags back on the games list and player
  cards. The game share card PNG now draws the player flags next to the
  names (flag SVG data URL read from the bundled flag-icons CSS via
  `flagImageSrc`); flag code logic moved to pure `web/src/lib/flags.ts`.
  Tests: `test_refresh_fills_opponent_country_flags` (sync -> opp_country +
  analysis players.country), `test_refresh_countries_picks_up_new_opponents`,
  `web/tests/flags.test.ts`, `tests/conftest.py` offline stub for country
  profile lookups; plus `test_games_daily_visible_unfiltered_and_counted`
  (daily games in the default list - guarded now).
- **Maia-3 agreement signal** (`maia_agreement`) - the ATLAS bench showed
  the extension's "move at your rating" (Maia) blue arrow slipping through
  the Stockfish-only signals, so fair-play now scores a new rating-band
  signal: share of contested non-forced midgame moves that equal Maia-3 5M's
  top-1 move for the player's rating (rated pair: mover Elo self, opponent
  Elo oppo, fallback to the other). New `maia_move` cache table (position +
  model + rating pair -> top1/top3/prob) + `chessstats.maia` (spawns
  `scripts/maia_worker.py` in a separate process - maia3 never imported by
  chessstats; `CHESSSTATS_MAIA_PYTHON` names a Python with maia3 + torch,
  no-op without it) + `Analyzer.full_pipeline` predicts new games'
  positions automatically; `fairplay._attach_maia` feeds `_slot_stats`
  (`maia_top1_rate`, >= 24 moves with a prediction) and `_score` ranks it in
  the rating band at the standard strict (95/99) + loose (90/95) tails.
  Backfill 87 010 predictions in 129 s (10 workers); honest pool median
  0.48, p95 0.67, p99 0.75, max 0.86. ATLAS bench re-run on the 60 self
  slots: blue now 58/60 flagged strict (97 %), 58/60 strong `maia_agreement`,
  loose suspicious+ 58/60 (97 %) - was 10/60 vs 9/60 honest before. Honest
  pool side effect: strict watch+ 509 -> 552 of 5186 slots (+0.8 pp, the new
  p95 tail). UI: signal name + glossary entry (EN/FR). Docs: `docs/fairplay.md`
  signal row + Maia predictions section + bench table.
- **Fair-play detection reference** (`docs/fairplay.md`) - a dedicated README
  for the anti-cheat subsystem: what is computed after games (signals,
  contested-move windows, rating bands, reference pool, strict/loose
  profiles), the app surfaces (game dot, fair-play page, subject check,
  opponent watch), the three cheat-sim benches and their results, what
  evades detection (Maia "move at your rating" arrows — ATLAS blue), the
  technical choices (deterministic, percentile gates, no ML, read-only
  benches) and how to re-run the benches. Linked from the README docs table.
- **Games list — closed/gone OPP chips restored** — commit 5a0a39e moved
  the games filters server-side and only ported `flagged`/`clear`; the
  client-side `closed`/`gone` predicates were dropped, so both chips
  returned the whole list. `_game_list_where` now adds an
  `opponent_watch` EXISTS clause (same join as the card badge:
  opponent row `account_id IS NULL`, `source` + `source_username`,
  `status = closed|gone`); `/games` and `/games/count` both apply it.
  Live: `closed` → 2 games (blinow #631, AUSTRIAN_PAINTER0 #558),
  `gone` → 0; regression test `test_games_flag_closed_and_gone`.
- **Cheat-simulator bench** (`scripts/cheat_sim_bench.py`) — replays the
  public `Eugenenoble2005/chesscheat` browser-extension policy on positions
  from the fair-play reference pool and scores the simulated player through
  the real pipeline (`_slot_stats`/`_score`, strict + loose, cheat fractions
  25/50/75/100 %). The extension builds a FEN without castling/en-passant
  rights and sends `go wtime 300000 btime 300000 winc 2000 binc 2000` on
  every move (its `go depth` line is single-quoted and ignored). Bench on
  60 reference slots (2 213 contested midgame moves): the tool move loses
  ≤ 0.02 win chance on 91.9 % of moves (median perfect_rate 0.92, median
  midgame accuracy 94.1). At 100 % tool use strict flags 88 % of slots
  (watch+, vs 12 % on the same 60 honest slots) and 27 % reach suspicious+
  (vs 0 %); loose 95 % / 90 %. At 50 % tool use strict is back at the
  honest baseline (22 %), so ≥ ~75 % of moves must be tool-driven for
  strict. Castling-stripped FENs change ~2 % of moves (top-1 was a castle
  in 8 / 2 213); no bot-shape signal fires (engine think time 10–71 s →
  CV ≈ pool median; timing rho ≈ 0 = pool median; burst 0; top3_share
  undefined with 92 % perfect moves). Read-only DB (`mode=ro`).
- **Cheat-simulator bench — Chess Vision extension** (`scripts/cheat_vision_bench.py`) —
  CRX of the Chrome Web Store extension `endcogcpeccopgncncncmkcpjdbdpmlh`
  ("Chess Vision - Stockfish Engine & Move Assistant", v2.0.2) downloaded and
  unpacked read-only in `/tmp` (never installed). Its policy from `content.js`:
  reads the **full** FEN (`game.getFEN()`, castling + ep kept); default engine
  "cloud" = chess-api.com/v1 (SF18) at depth 18 (min(depth,18)), local fallback =
  bundled Stockfish asm.js `go depth 18` (Hash 16, Skill 20); `autoMove` is
  **true** by default — it plays the best move itself via `game.move()`, with
  `minDelay`/`maxDelay` 0 (randomized delay is an option). Bench replayed that
  policy on the user's 60 most recent judgeable self rapid/blitz slots
  (ratings 184..809, 2 085 contested midgame moves): tool move = engine top-1
  in 73–75 % of moves (in top-3 95–96 %), wc_loss ≤ 0.02 on 95.3–95.5 %.
  Default timing (engine 0.5 s + 0.2–1.2 s latency): strict flags 60/60 at
  every cheat fraction (25–100 %), suspicious+ 75 %→100 %; loose 100 %
  suspicious+ everywhere. With the extension's Randomized Delay 2–8 s
  (anti-detection knob): strict flagged 60/60, suspicious+ 22 %→98 %; the
  clock signals (flat_clock still ~0.29 CV vs honest 0.82, burst gone) and
  quality signals (midgame accuracy, perfect rate, rating plausibility) still
  carry it. Honest baseline on the same 60 slots: strict clear 51 / watch 7 /
  suspicious 1 / highly 1. Read-only DB (`mode=ro`).
- **Cheat-simulator bench — ATLAS extension** (`scripts/atlas_bench.py`,
  `scripts/atlas_maia_predict.py`) — CRX of the Chrome Web Store extension
  `lkpgbodgmenojoncfccckiicmonijchf` ("Chess Bot & Chess Helper · Best Move
  Assistant with Stockfish | ATLAS", v0.9.18, chesscheats.com) downloaded and
  unpacked read-only in `/tmp` (never installed). From `content.js`/`lib.js`:
  cloud engine `engine.chesscheats.com/v1/analyze` (multipv 10 + `maia_uci`
  Maia-3 "move at your rating" + book + premove + accuracy); arrows only, no
  auto-move; its own instructions: blue dotted Maia "play this one. Use it for
  most of your moves", green Stockfish best "click it only a few times a
  game", amber alternatives 2–4; `fpScan`/`fpMerge` chess.com extension
  fingerprints + self-`halt`. Bench on the user's 60 most recent judgeable
  self rapid/blitz slots (2 085 contested midgame moves), real clocks kept:
  `green` (SF d18 top-1 every move) is caught — strict flagged 59/60 (93 %
  suspicious+), loose 100 % (median acc 95.1, perfect 0.96; midgame_accuracy
  55++, perfect_rate 40++, rating_plausibility 38++). `blue` (Maia-3 5M top-1
  at the player's rating) is invisible — strict flagged 10/60 (17 %) vs
  honest 9/60, suspicious+ 1/60 vs 2/60 (median acc 57.8, perfect 0.55).
  Recommended mixes mostly blue + a few green: `mix10` suspicious+ 2/60
  strict (27 % loose) and `mix25` 2/60 (30 % loose) — also inside the honest
  band on strict. ATLAS's own anti-detection (premove/blue Maia/hint-only)
  makes the recommended usage undetectable by the current fair-play scoring;
  only the green-heavy usage is flagged. Read-only DB (`mode=ro`).
- **Subject check — the standout star explained** —
  a legend under "Per-game verdicts" now says what the ☆ means
  (a game beyond the top 5% of the rating band, by midgame accuracy or
  perfect rate — not a suspicion signal), and hovering the star shows
  the number that crossed the threshold, e.g. "outstanding: midgame
  accuracy 87.3% ≥ 85.2% (top 5% of the ±300 Elo band)".

## 2026-12-22
- **Daily games show time spent on the move, not a fake clock** —
  chess.com daily games have no running clock: `[%clk]` there is the
  per-move elapsed time (store as `clock_ms`). It was displayed as
  "X left" everywhere, so daily moments always showed a few seconds left.
  Now daily moments/PlyPeek show "⏱ X on the move" (FR "sur ce coup"), no
  low-clock warning; game-page player cards hide the clock for daily;
  the coach facts (`_move_facts`) set `time_trouble=false` and expose the
  elapsed time as `move_time_ms` (not `clock_ms`); the clock-pressure
  buckets in `stats.error_profile`, the time-management skill axis and
  `deep_analysis._error_shape` exclude daily games.
- **Two accuracy charts on the dashboard**
  - **accuracy — chess.com posted vs our accuracy** (after the Elo chart):
    one point per game — chess.com's own published accuracy
    (`game.source_extra.accuracies`, present on ~half the games) against
    our chess.com-style formula recomputed on the same matched games; the
    header shows `posted − ours` (e.g. −1.9 pts on 263 rapid games).
    `/dashboard/accuracy` rows now carry `source` and `posted_accuracy`.
  - **accuracy by platform** (before "accuracy over time"): monthly mean
    accuracy split by the site the games were played on (chess.com vs
    lichess), same formula on both sides.
  - Note: only chess.com publishes a per-game accuracy; lichess' public
    API/PGN gives none, so `lichess_accuracy` stays our local recompute of
    the lila formula from our Stockfish evals.
  - UI wording: the second accuracy is now labelled **"accuracy (lichess
    formula)"** (FR "précision (formule lichess)") everywhere — dashboard
    tile + chart legend + repertoire header, games list chip, game-page
    accuracy card, share card — with a tooltip saying it is the lila
    formula recomputed locally, not a number published by lichess.
- **Games list ordered by when the game finished** — the list sorted by
  `start_utc`, so a daily game started days earlier but finished today was
  buried on page 2 of the "all" speed list (and under its start date);
  it now sorts by `COALESCE(end_utc, start_utc)` and the card shows the end
  date, so a just-finished daily game appears at the top of "all".

## 2026-12-20
- **Menu badges are now "to acknowledge"** — the numbers on the nav
  (drills, opponents, fair-play) used to be live counters that came back
  after every reload. They now count only what is NEW since that session
  last opened the tab (`nav_seen` table, `src/chessstats/nav.py`,
  `GET /nav/badges`, `POST /nav/seen`): opening the tab acknowledges it,
  and the badge reappears only when something new arrives — a drill whose
  due time passed after the visit, an opponent account that turned
  closed/gone after the visit (event timestamps), or a fair-play flag
  count above the acknowledged watermark. The badge is per account and
  survives reloads; the burger dot follows the same counters.
- **Ply-chip hover preview uses the full 360 px board** — the small 180 px
  miniature felt unreadable on coach prose; every `ply N` hover now shows
  the same large preview as the opening-coach repeat-error hover
  (380×420 popover, 360 px board, placed above or below the chip to fit the
  viewport).
- **Clickable "ply N" references in the coach prose** — the game page
  debrief, moment explanations and coach chat render every `ply N` /
  `ply24` / `plies 41, 63 and 83` mention as a small chip
  (`web/src/lib/plies.ts` tokenizer, tested). Clicking it opens a
  position overlay (`web/src/components/viewer/PlyPeek.tsx`) with the
  board before that move (account side at the bottom), the played move
  in its label colour + green arrow for the engine's best, the label,
  win-chance before → after, remaining clock and the engine line in SAN;
  buttons "Analyze on Lichess ↗" (direct FEN analysis page) and "Show on
  chart" (closes, scrolls the eval chart and highlights the ply).
  References to plies outside the game stay plain text; no LLM call, no
  schema change — works on already-cached prose. `Md` gains optional
  `onPly` / `canLinkPly` props.
- **Hover preview on the ply chips** — holding the mouse over a chip
  now shows a miniature board next to it (180 px, same side at the
  bottom, played move + engine arrow, SAN + ply number, win-chance
  loss, mover name, "click for details") after a 120 ms delay;
  positioned below the chip or above when there is no room, clamped to
  the viewport and non-interactive (`pointer-events: none`). Touch
  pointers are ignored; scrolling or leaving hides it; clicking still
  opens the full overlay (`PlyHoverPreview` in `PlyPeek.tsx`, fed by
  `Md`'s optional `onPlyPreview` / `onPlyPreviewEnd` props).
- **Opening coach is visual** — `stats.opening_coach`'s `repeat` now
  carries the position (`before_fen`), label, win-chance before/after
  and loss, clock, the engine's PV (`best_line`), the example game
  (`example_game_id`, most recent game where that move was the first
  blunder/mistake) and the SAN moves leading there (`sequence`, with the
  FEN after each move). On the dashboard the table stays compact: the
  repeat cell shows `Be7 ×2 → Bxd1`; **hovering** it shows the shared
  180 px mini-board (played move in its label colour + green engine
  arrow), **clicking** opens the position overlay with the board, the
  sequence ("moves to here"), the engine line and `Open game` (jumps to
  the example game at that ply). The opening name is a link into the
  opening book below.
- **Opening library (new "openings" tab)** —
  `src/chessstats/opening_library.py` + `web/src/pages/OpeningsPage.tsx`
  + DB table `opening_doc` (additive): every opening the account has
  played gets a documentation row (created on first view). List: all
  played openings (ECO, name, games, score, go-wrong %, repeated move
  `Be7 ×2 → Bxd1`) with a readable 96 px board thumbnail and search.
  Detail: stat tiles, a **steppable line** — the lichess book PGN from
  `data/openings.tsv` (preferring the line matching your own game) and
  **your game up to the mistake** (moves with FENs), move chips / prev /
  next, `Analyze on Lichess` on the current position; the repeated
  mistake card (board + `Open game #id` + overlay); `Explain this
  opening` (LLM, cached per language in `opening_doc.explanation_md`,
  purpose `opening`, same reasoning-model retry pipeline as the coach);
  `your documentation` free-text note saved per opening; recent games in
  the line (click → game). API: `GET /openings`, `GET /openings/detail`,
  `PUT /openings/note`, `POST /openings/explain`. `Board` gained
  `hideCoords` for thumbnails; `PlyPeek` gained optional `sequence`,
  `onOpenGame` and optional `onShowOnChart` (hidden when absent).

## 2026-12-18
- **Coach moments: one failed moment no longer starves the rest** —
  `coach.generate_moments` is sequential and raised on the first failure, so
  when a reasoning model exhausted its token budget on one prompt (game 2783,
  ply 46 `Qh2`: `finish_reason=length`, empty content after escalating to
  16384) the remaining moments (plies 50, 70) were never attempted and the
  whole game went `failed`. Per-moment try/except now continues the loop and
  raises one compact error listing every failed ply at the end. `report.chat`
  escalation ceiling raised 16384 → 32768 tokens (DeepSeek `deepseek-flash`
  spent >16k reasoning tokens on that prompt; Settings `max_tokens` already
  allows up to 32000). Tests: partial-failure loop + 2600-token escalation
  sequence in `tests/test_report.py`.
- **LLM usage & cost estimate (USD)** — new `llm_usage` table (additive
  migration) + `llm_usage.py`: `report.chat` logs every billed attempt's
  token counts (`usage` block from OpenAI-compatible servers incl. cache
  hit/miss + reasoning tokens, `prompt_eval_count`/`eval_count` from Ollama)
  under a purpose (`moment`, `debrief`, `report`, `chat`, `patterns`,
  `probe`). Costs are computed at **read time** from the recorded counts and
  the price table — editing a price re-values all past usage. Built-in
  defaults: DeepSeek current prices for `deepseek-flash` and
  `deepseek-v4-pro` (off-peak base, `peak_multiplier` 2 for 01:00–04:00 and
  06:00–10:00 UTC Mon–Fri); the account setting `llm_prices` overrides per
  model. New `GET /llm/usage?account=` returns today/week/month/all windows
  + by-purpose totals. Settings → Chat model gets an "LLM usage" tile row
  (cadence + per-purpose lines) and a "Pricing (per 1M tokens, USD)" field
  grid with a "reset to defaults" link; saving re-fetches the usage.
  Tests: `tests/test_llm_usage.py` (parsing, peak window + cost math, price
  validation/override, runtime repricing, per-attempt logging, endpoint).

## 2026-12-17
- **Patterns page: consistent baseline, coverage, sort, KPIs** —
  `/dashboard/patterns` returns the clusters plus a summary computed
  against the account's **own** labeled moves (15.3 % blunder+mistake
  baseline, same number the LLM report receives — previously three
  disagreeing definitions: clustered-only 12.6 %, whole label table 10.4 %,
  report 15.7 %). New summary fields: `fit_utc`, `latest_game_utc`,
  `missing_games` (analyzed games played since the last fit),
  `clustered_moves`, `embed_error` (from the latest fetch job's habit note).
  Clusters gain `accuracy` and `damage` (Σ win-chance loss; payload now
  sorts by damage like the coach's weakness order). Page gets a four-tile
  `StatTile` row (situation types, positions clustered, error rate, last
  grouping), an amber coverage banner when games post-date the fit or the
  embeddings endpoint is down, with a **Re-fit now** button backed by the
  new `POST /dashboard/habits/fit` background job (job kind `habit_fit`,
  reuses a running fit) and error feedback; sort `Segmented` (by damage /
  by error rate / by volume, persisted); per-card accuracy + damage chips;
  boards open the game at the move (`focusPly`); "Drill this pattern"
  success now offers an "open drills →" button. The cached report is now
  flagged stale by comparing its stored payload signature (moves, baseline,
  per-cluster counts/rates) with the current payload, so a refresh re-fit on
  identical data no longer invalidates it.
- **One stat tile everywhere** — new canonical `web/src/components/StatTile.tsx`
  (micro-label row, 32 px tinted icon circle, bold tabular value, optional
  sub-line) replaces the four duplicated tile implementations on Dashboard,
  Journey, Fair Play and Deep analysis; the Subject-check dialog uses its
  compact `size="sm"` variant. Deep analysis' 14 icon-less tiles now have
  icons + semantic colors (Gauge/Scale/Target/trend arrows, Lock,
  ArrowLeftRight, Flame, CircleCheck/Equal/Activity, HeartCrack/HeartPulse,
  Zap; success/error/warning tokens). New `docs/ui-guidelines.md` charter
  (tokens, tile + icon/color mapping, page layout, controls, How/Def,
  charts, flags, i18n, states, landing rules, checklist) referenced from
  `AGENTS.md`.
- **Landing page: three new feature cards** — *An Elo estimate from your
  results* (posted vs Elo replay chart + ML estimate with 95 % interval and
  all-time peaks), *Opponent accounts under watch* (closed/banned/renamed
  accounts report) and *Flags, countries and the world you play* (Journey
  countries-met leaderboard, full-width card). Numbers card text adds
  clock-pressure error rate, chokes vs comebacks and material by phase; the
  ribbon gains flags/countries and opponent-watch chips; meta/og
  descriptions mention them. New assets: `frag-rating.png`,
  `frag-opponents.png`, `frag-countries.png` (captured live, 22 images all
  resolve).
- **Skill profile ignores tiny games** — `stats.skill_axes` now skips games
  with fewer than 8 of your moves (`MIN_GAME_MOVES`): a 1-move "best" game
  used to anchor the engine-vision best at 100 %, squashing the radar
  score to 29/100 for a normal 29 % best-move rate. Live: 635 games,
  vision best 63.6 %, radar 45/100 (other axes 74–85); subtitle notes the
  exclusion.
- **Rating trend and real-Elo card: rated games of the main platform only** —
  `stats.rating_trend` (posted vs Elo replay chart, estimates, all-time
  peaks) now filters on `rated=1` and on the account's main rated platform.
  The merged chess.com+lichess account used to mix the chess.com pool
  (100→476) with lichess provisional ratings and casual/bot placeholder
  ratings (1500), which blew the chart's axis to 25–1525, reported fake
  peaks (rapid 1500 Dec 2025, blitz 1500 Dec 2026) and skewed the Elo
  replay. Live now: 464 rapid points, 100→476, peaks rapid 476 (Dec 17,
  2026) / blitz 289 (Dec 4, 2026), ML 311.2 (280–344), replay 484.9.
  The accuracy→rating field fit excludes the Lichess reference pool and
  unrated games (it used to include 1,903 reference games → slope 25.8 →
  "accuracy-implied 1098"); when the fit's r² < 0.05 (here 0.036) the
  accuracy-implied chip is hidden instead of showing a misleading number.
  Zero-move aborted games are marked `skipped_variant` instead of
  `complete`, so every "analyzed" count agrees (660, was 662 in fair-play
  vs 660 in skill profile).
- **Opponent country flags + countries met stats** — opponents now carry
  the ISO 3166-1 alpha-2 country from their public site profile (chess.com
  `country` URL, lichess `profile.flag`), stored on `player.country` with
  `country_checked_utc` so a no-country profile is not refetched.
  `opponents.refresh_countries` (job `country_sweep`, polite per-source
  delays, Settings → Opponent accounts → **Fetch flags**) backfills the
  never-checked opponents in the background; the existing account sweep
  also stores the country for free from the profile it already fetches.
  Flags (bundled flag-icons SVGs, so Windows shows real flags too) render
  next to the opponent name on game cards, the game page player card, the
  Opponents report, and a new **Countries met** card on Journey lists the
  top countries by games played (90 countries / 592 games over 662, 70
  games against opponents without a country). Non-ISO chess.com codes
  handled: XW→Wales flag, XG (Galicia) and XX (International) get a text
  badge.
  Live backfill: 589 opponents, 555 flags, 32 profiles without a country,
  2 unresolved retried later.
- **App tour round 2 — subject-check contamination, copy and Journey** —
  (1) Coach and Patterns help text said "Qwen Flash" regardless of the
  configured model: now "the configured chat model". (2) Subject-check
  games (third-party samples with no self player) leaked into the
  fair-play reference pool and the opponent watch: the pool showed 2,682
  analyzed games instead of 2,561 (658 library + 1,903 Lichess), and the
  watch tracked 126 strangers from those games. Pool queries
  (`fairplay._slots`, `reference.pool_bands`) now keep only self games or
  `is_reference=1`; `opponents.opponents()` / `closed_report()` keep only
  games with a self player. 122 stale watch rows removed (now 585).
  (3) Settings title was still "Settings — LLM" with a model-only intro:
  now "Settings" with a generic intro (model note moved to the Chat model
  card). (4) Journey excludes the 40 daily games silently: the hero now
  says "40 daily games are excluded". (5) Removed an orphan game row
  (id 2, zero players, zero moves, `analysis_state=skipped_variant`).
- **App tour — four data bugs fixed** —
  (1) Dashboard *errors / game* averaged big errors only over games that
  HAD an error (5.36 instead of 4.87/4.9): now total big errors over all
  analyzed games, matching the games strip. (2) Drills header showed
  "drilled all-time 15 · hits/misses 10/5" — those were the last result
  per card in `drill_state`; all-time now sums `drill_day` (49 attempts,
  24 hits / 25 misses). (3) Deep analysis *worst material drops* labelled
  the user's move while the balance delta spans the opponent's reply
  ("Best −13" when the opponent promoted): drops now only kept when the
  user's own move was inaccuracy/mistake/blunder, and the played SAN is
  shown. (4) Coach *past reports* stacked regenerated duplicates for the
  same period (3× 01/12/2026): history now keeps the newest report per
  period.
- **Opponent account watch — chess.com renames detected before `gone`** —
  a renamed chess.com handle 404s under its old name, so the sweep marked
  a rename as `gone`. On a 404 the sweep now re-reads the archive month of
  your latest game against that handle: the fresh archive carries the new
  username; if it answers under the same `player_id`, the row records the
  real status (`open` / `closed`) with `status_detail = "renamed:<new>"`
  instead of `gone`. Unchanged name, game missing from the archive, HTTP
  failure or a different `player_id` still mean `gone` (no false rename).
  Terrifyy → tashfixx and ikii800 → fikrim90 re-checked live: both `open`,
  out of the closed/gone report.
- **Opponent account watch — reference games excluded, fair-play bans
  detected** — the Lichess reference sample (1,903 games, 3,259 handles)
  leaked into `opponents.opponents()`: a sweep would have polled every
  sample player (~1 h of requests) instead of your 705 real opponents;
  `is_reference = 0` now filters both the sweep queue and the
  closed-account report's game lookup. Separately, chess.com reports
  fair-play bans as `status: "closed:fair_play_violations"` with **no**
  `isClosed` key — the probe only read `isClosed`, so a banned player
  (blinow, game 631) was recorded as `open`; the probe now reads both.
  A manual sweep (705 handles) found blinow plus 2 `gone` accounts.
- **chess.com adapter — polite retry on throttling / transient errors** —
  after chess.com's origin threw a Cloudflare 520 + "Server cooldown in 44s"
  page on a browser hit (api.chess.com was fine: the refresh job completed),
  every chess.com GET (`validate_account`, `list_inventory`, `fetch_stats`,
  `fetch`, `fetch_recent`) now retries twice on `429` and `5xx`/Cloudflare
  `52x`, honoring `Retry-After` when sent (clamped at 60 s; 30 s default on
  429, 5 s on 5xx). `404` and other statuses return immediately, unchanged.
- **Landing page refresh — new screenshots, subject-check card, quickstart,
  honest local claim** — the bento no longer reuses the hero postcard crops:
  fresh live captures (game list, moment card with the clock + coach text,
  drill position, recurring mistake cluster; `landing/assets/frag-
  games/coach/drills/patterns/subject.png`). New full-width subject-check
  strip (dialog screenshot + "Check any opponent's last 20 games" copy
  referencing the Elo-band Lichess reference pool); the mauve fair-play
  accent band with the pulsing rings stays after the bento.
  "100 % local — nothing uploaded" became "your games stay local / stay on
  disk" so the claim no longer contradicts the optional remote LLM endpoint
  (the local band says it explicitly). New "Run it locally" block with the
  `make setup` / `make dev` commands and a README link. Hero copy tightened
  ("Your whole chess history, coached."), ribbon gained the subject-check
  chip.
- **Settings page — sticky section menu** — the page was one long scroll of
  12 cards; it now has a sticky navigation: a vertical menu on desktop
  (Account, Language, Explanations, Chat model, Embeddings, Automatic sync,
  Storage, Reference pool, Opponent accounts, Database backups, Database,
  Danger zone) and a horizontal scrollable chip bar on narrow screens. A
  click scrolls smoothly to the card (anchor with scroll margin), and a
  scroll-spy highlights the section currently in view. Save/Test stay at
  the bottom of the content column.
- **Game page — remaining clock on every significant moment + back-to-top
  button** — the moment card only showed the clock when under 30 seconds
  (warning badge); it now always shows the mover's remaining time next to
  the win-chance numbers (`⏱ 8:36 left`, muted), keeping the warning badge
  below 30 s — clock pressure explains bad decisions at a glance (the
  engine payload already carried `clock_ms`/`time_trouble`). A floating ↑
  button appears bottom-right once the page is scrolled past 600 px and
  smooth-scrolls back to the top (hidden at the top, clears the sync chip).
- **Significant-moment explanations went blank with a reasoning model
  (DeepSeek `deepseek-flash`)** — `generate_moment` passed a hardcoded
  `max_tokens=1600`; the reasoning model spent all 1600 tokens on
  `reasoning_content` (`finish_reason: "length"`, `content: ""`) and the
  empty text was cached as 14 blank `moment_coach` rows across 6 games
  (cards showed no title/body, only the timestamp + model). Debriefs
  survived only because they asked for 3400. (1) `report.chat()` now
  inspects `finish_reason`/content: an empty reply caused by `length`
  escalates the budget (up to three doublings, capped 16384 — two hard
  moments needed ~13k reasoning tokens), and a still-empty reply raises a
  clear error naming the finish reason and advising a higher
  `max_tokens` — an empty reply is never returned/cached. Ollama's
  `done_reason` is handled too. (2) `coach.py` no longer undercuts the
  configured `max_tokens`: moment and debrief calls use
  `max(settings max_tokens, 1600/3400)` so a higher Settings value wins
  (local-Qwen behaviour unchanged). (3) Cleanup: the 14 blank rows were
  deleted and the 6 affected games regenerated (deepseek produced real
  titles/bodies, e.g. "a5 misses the Ne4 fork"). Tests: stubbed-HTTP
  retry test (1600 → 3200, content returned) and raise test (length and
  non-length empty replies), `test_report.py` 5 passed + 1 live skipped.
- **Fair-play polish — plural wording, reference-pool removal, 404-safe
  polling, "report ready" dot** — (1) the subject report banner read
  "1 flagged games" / "1 decisions"; singular forms now ("1 flagged game",
  "1 decision", FR included). (2) The Lichess reference sample can be
  removed again: `python -m chessstats.reference --purge` (deletes
  `is_reference=1` games, their moves/labels/payloads and positions/evals
  no remaining move uses, then VACUUMs; self games, their positions/evals
  and payloads untouched — verified on a copy of the live DB: 1,903 games
  / 114,024 positions / 336,104 evals removed, 654 self games intact) and a
  Settings card ("Reference pool — fair-play baseline") showing the split
  analyzed games / from the Lichess sample with a two-step Remove button
  (`GET /fairplay/reference`, `POST /fairplay/reference/purge`). (3) The API
  client now throws `ApiError` carrying the HTTP status; the subject-check
  poll stops (→ `failed`) on a 404 instead of retrying forever. (4) A
  background check that finishes after the dialog closed puts a green dot
  on the player's shield (fair-play rows + game page card) until the
  report is opened. Probed Lichess data for the sub-400 band: the dump has
  zero ratings below 400 (245,821 games, min 400) → the 0–399 band stays
  library-only by construction, every band 400+ has the 200-game sample.
  Tests: purge unit test (shared positions/evals/payloads survive,
  reference-only ones go, idempotent), API endpoint test; tsc clean.
- **Stuck "syncing games…" after a server restart** — a `fetch` job
  (here #62) killed by an API restart stayed `running` in the `job` table
  forever: startup only reconciled `subject_check` rows, so `/sync/status`
  kept answering `running` (chip spinning, and every sync / backup / wipe
  / opponent sweep answering 409 "a sync/analysis job is running").
  Startup now marks ALL queued/running jobs (fetch, opponent_sweep,
  subject_check — every kind runs in a thread of the API process) failed
  with "interrupted by restart". Regression test: stale fetch +
  opponent_sweep + subject_check rows all fail on boot and `/refresh`
  starts again.
- **Subject check UX — no more 409 JSON dead-end; stop / replace / progress
  feedback** — clicking a shield, closing the dialog and clicking another
  shield showed a raw `409 {"detail":"a subject check … is already running"}`
  inside the dialog (the job kept running in the background with no visible
  trace). Now: `POST /fairplay/subject/check` never 409s — the same player
  returns the running job (`reused`), another player cancels the running
  one and starts the new one (`replaced`); `POST /fairplay/subject/cancel`
  stops a queued/running check (worker reads the flag after the fetch and
  between 4-game analysis chunks; work done stays cached); the select-active
  → cancel → create sequence is serialized by a mutex so concurrent clicks
  (React StrictMode double-fires the mount effect in dev) create one job,
  and stale queued/running `subject_check` rows are failed at startup
  ("interrupted by restart"). Frontend: a shared `subjectCheck` store keeps
  polling the job after the dialog closes, the row's shield (fair-play
  page) and the player card's shield (game page) turn into a spinner while
  that player's check runs; the dialog attaches to a running/finished check
  for the same player instead of re-fetching, has a **Stop** button, shows
  "Check cancelled." + Retry, and the API client now surfaces FastAPI's
  `detail` sentence instead of raw JSON (every endpoint benefits).
  Tests: concurrent double-POST → one job; same player → reused; another
  player → replaced + old cancelled; explicit cancel; 404. Verified in the
  browser: guxtapix check → close dialog (spinner on row) → Haroldinio07
  shield → clean dialog, guxtapix job `cancelled`, Haroldinio07 report
  renders; enazlian → Stop → "Check cancelled." + Retry.
- **Fair-play reference pool — Lichess open-database sample per Elo band** —
  the percentiles and "expected by chance" rate used to be computed from
  your own ~650 games (almost all below 400 Elo: bands above ~900 had next
  to no reference and fell back to clock/burst only). The pool now also
  holds a sample of the public Lichess standard-games dump
  (database.lichess.org, CC0): **1,903 games, 200 per 200-Elo band from
  400 up (2400+ open)**, real-time rated only (bullet and daily excluded),
  time-class balanced (rapid up to half, topped up with blitz), bots /
  custom start positions / clockless games / session-self handles skipped.
  Ingested as *reference* rows (`game.is_reference=1`, both players
  opponent rows, never attached to self, invisible in your lists/stats)
  and engine-analyzed with the standard pass (depth 16, multipv 3).
  Pool now 2,610 analyzed games (654 user + 1,903 reference), 5,196 rating
  slots (3,806 from the sample); the fair-play page shows the pool per
  band, and caveats say "your library + a Lichess sample". Built with
  `python -m chessstats.reference` (streams a prefix of one monthly dump,
  caches the selected PGNs in `var/reference_sample_200.json`, idempotent
  and resumable; purge by `is_reference=1` without touching user games).
  The Stockfish pool got an opt-in per-position wall-clock deadline
  (`deadline_s`: kill + respawn the engine, record the position as None,
  log the FEN) — some tactical positions need 10-60 s here and one
  pathological FEN never returns; 114,068 positions / 185.7 min, 1 skipped.
  Verdicts shift as the baseline gets representative (flagged 58 → 33 on
  the user's 650 games; subject check guxtapix: ±300 Elo around 408 now has
  1,694 rated slots, 0 flagged vs 3.1 expected; Seaflack: 1,423 slots,
  watch → clear). `reference.py`, `test_reference.py`; tests + tsc green.
- **Subject check — fetch & judge a player's last 20 games** — a shield
  button next to an opponent (game page player card; fair-play page flagged
  rows and repeat suspects) runs the whole public-detector pipeline in the
  background: fetch their recent games from the public chess.com / lichess
  profile (lichess: one `max=20` export request; chess.com: recent monthly
  archives), ingest under the session in **subject mode** (a checked
  stranger's games never attach to your self stats — `Ingestor(subject=…)`),
  engine-analyze with the standard pipeline, then aggregate: per-game
  fair-play verdicts against the subject's ±300 Elo band, flag rate vs the
  library base rate ("expected by chance"), standout games beyond the
  band's top-5% quality tail, per-game accuracy consistency (one-way
  signal), and the **120-counted-decisions guard** — below it the report
  says "insufficient data" instead of concluding (Regan practice, as the
  public detectors apply it). Counted decisions = contested, non-forced,
  in-play moves past the opening book (`opening.deviation_ply`). New module
  `subject.py`, endpoints `POST /fairplay/subject/check` (one job at a
  time, 409) + `GET /fairplay/subject/report` (pure read, 404 when the
  player has no games yet), job kind `subject_check` (additive migration
  widens the job CHECK), overlay UI with job polling + re-check, EN/FR.
  Verified live: Seaflack (603, 20 games, 211 decisions → watch, 1 flagged
  vs 2.4 expected) and the insufficient-data path (32 decisions → refuses
  to conclude). chess.com's archives list games oldest-first, so the
  chess.com fetch re-sorts by start time before slicing — the subject check
  always samples the truly newest games (regression test on the fixture
  archives). *Use: when one game flags an opponent, check whether their
  whole recent play does — without touching your own stats.*
- **Fix: the game-page fair-play dot's halo is no longer cropped** — the
  header line beside the opponent name clipped its content (`truncate` =
  `overflow: hidden`), and the fair-play dot — with its 2 px ring halo drawn
  *outside* the dot's box — sat flush against that edge, so the right side of
  the halo was sliced off. The name keeps its own truncate span; the dot moved
  out as a non-shrinking sibling of the row (the pattern the games list
  already uses), so its ring renders complete. *Use: the fair-play indicator
  beside the opponent name reads fully on the game page.*

## 2026-12-13
- **Account menu — wider, selected account readable** — the dropdown widens
  (196 px → 288 px) and the grey highlight on the active account no longer
  turns its text mauve — the selected account's name, handles and game counts
  stay in the foreground colour, readable in both themes. *Use: see and read
  the signed-in account at a glance in a roomier menu.*
- **Account menu — the selected account is highlighted, not ticked** — the
  checkmark beside the active account is replaced by a soft neutral highlight
  that stays on it (a grey wash in the light theme, a deeper grey in dark), so
  the account you're signed in as reads at a glance. *Use: see which account
  is active the moment the menu opens.*
- **Account switcher — no hover tooltip, aligned game counts** — the account
  button no longer shows a tooltip on hover (it only duplicated the dropdown
  that already opens on click). Inside the menu each account stacks its name
  over one row per linked platform — site icon, handle, game count — so the
  chess.com and lichess counts line up in a single column. *Use: click to
  switch accounts; compare each site's game count at a glance.*
- **Account menu anchors to its trigger** — the account switcher dropdown now
  opens anchored under its button with popper positioning, matching the theme
  menu, instead of the default item-aligned placement. *Use: both header
  dropdowns open the same predictable way.*
- **Header reorganised into two balanced rows** — brand, navigation and
  controls used to share one wrapping line, so at common widths the
  account/theme controls could spill onto a line of their own. The header is
  now two deliberate rows: brand + account + theme switch up top, the full
  navigation on a second row beneath. Mobile is unchanged (burger menu).
  *Use: a header that reads cleanly at every width — controls on top,
  navigation below.*
- **Theme switch — light / dark / system** — the header theme control is now a
  dropdown: light, dark, or system (follows the OS `prefers-color-scheme` and
  tracks live OS changes). The choice persists per browser (`chessstats.theme`);
  first launch follows the OS. An inline `<head>` script applies the saved theme
  before first paint, so a dark choice never flashes the light palette.
  *Use: set the theme once; it sticks and can follow the OS.*
- **One width for menu and content** — every page's root container and the
  header now share `max-w-6xl mx-auto`, so the nav menu lines up with the page
  content at every viewport (games, dashboard, journey, game view, drills,
  coach…). *Use: a steady, aligned layout whether browsing or inside a game.*

## 2026-12-12
- **Coach report: the window's worst moves are now actionable** — the report
  only described the window's blunders in prose; each now gets a row under a
  "Worst moves in this window" card showing the move, its label and
  win-chance loss, and the engine's alternative. *view game* opens that
  game; *analyze moment* opens it with the blunder's move preselected on the
  chart. The list travels in the stored report payload (`top_blunders` on
  `GET /report/latest` and `/report/history`), so past reports show it too.
  *Use: from any report, jump straight to the worst move and study it.*
- **Coach page: past-report history and a progress sparkline** — the coach
  page only ever showed the latest report. A new `GET /api/report/history`
  returns every stored report (newest first) with its window metrics (win
  rate, blunders, accuracy, games) and its training-focus line; the page
  gains a chip list to open any past report (the latest stays the default
  view) and a progress strip charts win rate and blunder count across
  reports as inline sparklines. *Use: scroll your report history and watch
  win rate and blunders trend period over period.*
- **Coach report now grades focus follow-through** — the report prompt
  receives the previous report's training focus and adds a "Focus
  follow-through" section right after the TL;DR: 1–2 sentences, grounded in
  the current window's numbers, grading whether the player acted on that
  focus (omitted when there is no previous focus). *Use: each report tells
  you whether you did last period's homework.*
- **Numeric dates render day-first (DD/MM/YYYY) in every language** — date
  displays used to follow the interface locale, so the English UI showed
  5/29/2026 where the French one shows 29/05/2026. New `formatDate` /
  `formatDateTime` helpers (web/src/lib/date.ts) pin day-first order across
  the fair-play, opponents, coach, game, dashboard, habits, moment-card and
  settings pages; month-name formats ("May 29, 2026", chart axes) still
  follow the UI language. *Use: the same date reads the same way whatever
  the app language is.*
- **Journey hero « Time on the board » becomes a gradient headline card** —
  the page's main stat was a bare number on a plain card; it's now a
  primary→accent gradient hero with a clock badge, an animated count-up on
  the hours (ease-out cubic, ~700 ms; the final value shows instantly under
  prefers-reduced-motion), pill chips for « ≈ N days » and « N games », and a
  soft blurred glow. *Use: the journey page opens on a headline, not a
  figure.*
- **Fix: the web CI typecheck step was a no-op** — it ran `npx tsc
  --noEmit`, but the app tsconfig is solution-style (`files: []` + project
  references), which plain `tsc` does not follow outside build mode: it
  checked zero files and always exited 0, so a type error would have sailed
  through CI. The step now runs `tsc -b`, which actually typechecks the
  referenced projects (the same check `npm run build` performs).
- **Fix: deep-analysis report no longer stale after a sync** — the memoized
  report was dropped only when analysis moved labels or an account was
  wiped, so a refresh that imported new games left the Analysis page
  reporting the old game count and ratings. `_run_refresh` now invalidates
  the cache whenever the ingest added games.
- **Code splitting: initial JS download 431 KB → 140 KB gzip** — every tab
  except Games is now a React.lazy chunk: chessground/chess.js and recharts
  only download when you open the board, the dashboard or the deep
  analysis. Tab switches show a fixed-height skeleton (no layout shift).
  New `npm run check:size` guard fails the build if the entry chunk grows
  past 160 KB gzip, wired into a new web CI workflow (typecheck + build +
  budget on every web/** push and PR).
- **Deep Analysis memoized (~0.3 s → ~0 s on hit)** — the unified report is
  deterministic and DB-derived; identical (account, policy, months,
  time_class) calls return the cached report. Invalidated alongside the
  fair-play and rating-trend caches when analysis moves labels or an
  account is wiped.
- **Deep Analysis: time_class filter no longer 500s** — selecting bullet,
  blitz or rapid crashed the report: the SQL fragment for the filter was
  built with a broken tuple unpacking (`tc_sql, tc_params = " AND
  g.time_class=?"`), raising `ValueError: too many values to unpack` on
  every non-"all" time class. Now uses the same pattern as the stats
  endpoints; regression test added.
- **Habits: N+1 → 3 queries (0.26 s → 0.05 s)** — the habits dashboard ran
  3 queries per cluster (~42 round trips). Now batched: membership counts,
  label counts and top samples (row_number window) in three grouped
  queries. Output verified byte-identical to the old loop.
- **Fair-play stat tiles: numbers aligned across the row** — labels that
  wrapped to two lines (e.g. "données insuffisantes") pushed their number
  row lower than single-line tiles, so the six counts sat at different
  heights. Tiles now fill the grid row (`h-full`) and the value row anchors
  to the bottom (`mt-auto`), so all six numbers share one baseline.
- **Rating chart instant on dashboard open — startup pre-warm + skeleton
  loader** — the dashboard's two `rating_trend` queries (3-month Elo card and
  all-time main chart) paid ~0.6 s cold on every page load, and the card
  showed "no games in window" while waiting (misleading). The startup cache
  pre-warm thread now also fills both `_TREND_CACHE` keys, so the first
  dashboard open is instant. While the query is in flight, the card shows an
  animated skeleton (pulse bars) instead of the empty-state message. *Use:
  open the dashboard and the rating chart is ready immediately; if it's ever
  cold, you see a loader instead of a false "no games" message.*
- **Fair-play page + rating chart memoized — cold 7 s → 2 s → ~0** — two
  dashboard endpoints re-ran their whole-library work on EVERY request.
  `/fairplay/flagged` called `_ref_stats` (loads all analyzed moves + games,
  re-scores ~40k slots) per call — ~7 s once the library grew; the per-game
  verdict cache never helped it. `/dashboard/rating` re-ran `_bootstrap_ci`
  per call — ~2 s. The reference pass is now memoized per policy in
  `fairplay._REF_CACHE` and the rating result per query in `stats._TREND_CACHE`;
  both are dropped when labels move (`full_pipeline`) or an account is wiped
  (`wipe_account`). Startup pre-warming now fills the reference cache too, so
  the first fair-play page load is served from cache. *Use: the fair-play page
  and rating chart answer instantly after the first hit, however big the
  library.*
- **Games-list fair-play verdicts pre-warmed at startup and after every
  sync** — the per-game verdict cache (2026-12-11) only warmed on the first
  `/games` request, so the very first list load paid the whole-library
  reference pass in the request path (~0.6 s). `fairplay.prewarm_levels` now
  runs that pass in the background instead: a startup thread warms the whole
  verdict cache right after the DB opens, and `full_pipeline` re-warms it
  after each refresh re-analyzes games (which invalidates the cache). It
  resolves each account's real self color per analyzed game (the cache is
  keyed on it, so a `self_color=None` prewarm would never hit) and scores
  every analyzed game, so the first games-list view is served from cache like
  every reload after it. *Use: open the games list after launch or a sync and
  the cold pass is already paid, in the background.*
- **Fix: schema migration order — additive columns land on the creating
  pass** — `open_db` backfilled additive columns (`_ensure_columns`) before it
  created tables missing from the frozen `design/schema.sql` (`_ensure_tables`),
  so an on-the-fly table (e.g. `drill_state`, `opponent_watch`) received its
  additive columns on the *next* open instead of the pass that created it — and
  a concurrent opener could race that backfill into `duplicate column name`
  (the new pre-warm thread, opening at startup beside the request threads,
  made the window easy to hit). The two calls are swapped: tables are created
  first, then columns backfilled on the same pass. *Use: first-open schema
  migrations are race-free.*
- **Games list is server-paginated — every filter runs in SQL** — the list
  used to fetch up to 2 000 games in one shot and filter/paginate in the
  browser, so a library past the cap silently hid games and every filter only
  ever saw the loaded window. `/games` now takes the filters as query
  parameters (site, result, fair-play flag, analysis, debrief, seen, favourite,
  search, time class) and answers one `LIMIT/OFFSET` page at a time; the
  fair-play flag is matched against the pre-warmed verdict cache, and a new
  `/games/count` endpoint reports the filtered total so the pager and the
  unseen/favourite chips stay exact. The page fetches only its 12 rows, so the
  browser never loads the whole library; a search term does scan it server-side,
  so the search box is debounced 300 ms — one scan per typing pause, not one per
  keystroke. *Use: filter and page through a 10 000-game library without
  loading it into the browser.*

## 2026-12-11
- **Games-list fair-play verdicts are cached** — the strict + loose
  opponent-suspicion levels behind the games-list badge (`fairplay.levels_dual`)
  now memoize each game's verdict pair per policy, so a fully-warm page skips
  the global reference pass (`_ref_stats`, the costly percentile pool) entirely:
  repeated `/games` loads fell from ~0.62 s to ~0.008 s on the 637-game library
  (~77×). The cache is invalidated whenever a refresh re-analyzes games
  (`full_pipeline`), because new labels shift the reference percentiles for
  every game. *Use: the games list reloads instantly after its first load; the
  fair-play badge stays honest after each sync.*
- **Dedicated fair-play page** — a new nav tab (shield icon; badge =
  suspicious-or-worse opponent count) that explains fair-play in plain
  language: a collapsible glossary of the seven suspicion signals (no
  jargon, honest "heuristics not proof" framing), the analyzed-game level
  distribution, the flagged games (date, opponent, rating, the signals that
  fired as chips — click to open the game), and repeat suspects
  (expandable to their games). Backed by one batch endpoint
  `/fairplay/flagged` — a single reference pass; `summary=1` feeds the nav
  badge without building the list. *Use: see at a glance why an opponent is
  flagged, in words a non-expert follows.*
- **Fair-play: rating plausibility + a loose secondary pass** — two
  additions to the bot-shape scorer. (1) `rating_plausibility`: an opponent
  rated under 600 whose accuracy or engine-perfect rate tops the 99th
  percentile ceiling of the thick sub-500 pool plays beyond what that rating
  produces — an absolute, band-independent anchor that fires even when the
  peer band is too thin to judge. (2) A **loose pass** (p90/p95 thresholds,
  gate 80, levels 4/2/1) runs beside strict on the same pool: the games list
  and game page keep the strict dot and add a discreet secondary dot when the
  loose verdict differs, the tooltip detailing both passes. A thin peer band
  now skips the band-relative quality signals and the bot-shape gate instead
  of silently falling back to the low-Elo-dominated global pool (which
  inflated mid/high-rated opponents into false positives). *Use: catch
  sub-600 players over-performing their rating, and surface borderline cases
  at lower certainty without touching the strict verdict.*
- **Global sync status chip + completion toast** — the manual ↻ refresh
  and the server's auto-sync are tracked by one app-wide `SyncProvider`
  that polls `/api/sync/status`: a small fixed chip ("syncing games…" /
  "auto-sync running…") stays visible while the job runs *and while you
  navigate anywhere*, then a bottom-right completion toast (✓ "N new
  games" / ✗ "sync failed: …") pops, auto-dismisses, and clicking it jumps
  to the games list. Polling is adaptive (~2 s active, ~10 s idle, ~15 s
  hidden tab); the refresh button lights the chip up instantly via
  `notifyStarted`. The games-page inline "fetching…" label/note is gone —
  the chip owns status. *Use: kick off a refresh, keep browsing, get
  notified and land on the result.*
- **Fair-play: two bot-shape signals for Checkmate-style auto-bots** —
  humanized tools (random delays, MultiPV « human-like » picks) slip past
  the flat-clock/perfect-rate pair, so two gated signals join the scorer:
  `timing_vs_difficulty` (Spearman rho between per-move time spent and the
  engine margin cp(top1)−cp(top2) — a humanized bot's delay ignores
  difficulty, rho ≈ 0; scored on the LOW rho tail) and
  `engine_line_deviation` (share of non-perfect contested moves that are
  still engine top-3 choices — MultiPV picks stay inside engine lines,
  human blunders leave them; scored on the HIGH tail). Both only count on
  top of engine-level quality (accuracy or perfect-rate p95+ of the
  reference), so a lone timing oddity on an ordinary human never scores;
  thresholds and levels are unchanged. New caveat: a tuned low-depth bot
  with strong humanization can still blend in. *Use: catch auto-bots at
  their parameter extremes — depth, delay and MultiPV turned up or down.*
- **Dashboard tiles restacked: label gets its own full-width row** —
  the `max-w-6xl` container caps the seven columns at ≈74 px whatever
  the window width, so side-by-side labels overflowed (« BLUNDERS+
  MISTAKES » ≈ 135 px unbreakable, « (CHESS.COM) » ≈ 80 px) or pushed
  values out of alignment. Each tile now stacks: label on its own
  ≈118 px row (fixed two-line reservation keeps values aligned), then
  icon + value, then the sub-line; labels shortened — « errors / game »
  (FR « erreurs / partie », wording the games page already uses) and
  « chess.com rating » / « lichess rating » (FR « Elo chess.com » /
  « Elo lichess »), help-panel terms in sync; labels wrap through an
  inner span (`min-w-0 break-words` — `break-words` alone on the flex
  container is inert: the anonymous flex item never shrinks below
  min-content). *Use: one tile row, values aligned, at every window
  width.*
- **Fix: dashboard 404s when the login is a profile name** — every
  `/dashboard/*` route resolved the account through `stats._self_player`,
  a handle-only lookup, so a session signed in under its profile name (the
  norm since profiles) got « no self player » 404s across the whole
  dashboard. Resolution now delegates to `db.session_for` (handle OR
  profile name) like every other data route; regression test added.
- **Settings: "unsaved changes" indicator** — an amber dot + label next to
  the save button appears whenever the form differs from the last server
  state (loaded or saved). The immediate language switch doesn't trip it;
  the button stays clickable when clean (re-save normalizes). *Use: never
  walk away from an edit without knowing it is pending.*
- **Settings → Explanations: one switch for the "how to read this" panels** —
  the collapsible notes under cards and charts (~19 of them across the app)
  can now be hidden everywhere at once. The checkbox in Settings is checked
  by default (panels shown); unchecking hides every block. Device-level
  preference (localStorage `chessstats.how.shown`), like the per-card
  open/closed state. *Use: a quieter UI once you know how the numbers are
  produced.*
- **Header switcher stays on the nav line** — the account trigger showed
  the profile name twice (profile + linked handle) plus both site tags,
  so at 1440 px it weighed 385 px and wrapped under the nav, breaking the
  header. The trigger is now just the profile name + chevron (~80–135 px,
  line 1); the rich look (name + chess.com / lichess handle and game
  count per site, or "no handle linked yet") moved into a hover tooltip
  on the trigger. The dropdown items and Settings → This account rows
  keep the full detail. *Use: a one-line header that still tells you at
  a glance which profiles exist and where they play.*
- **Profiles come first — create a profile, link handles later** — The
  login screen no longer requires a site handle: a profile name +
  `POST /api/profiles` creates the identity, and a wizard offers to link
  chess.com / lichess handles right away (skippable — link later in
  Settings → This account). The profile name is the identity everywhere:
  login picker and header switcher show it, `/accounts` exposes
  `display_name` (`username: null` until a handle is linked), and
  `PATCH /api/sessions/{id}` renames it. Names validate
  case-insensitively (unique among profiles, never a linked handle —
  handles keep their namespace); `session_for` resolves profile names too,
  so the danger-zone wipe works on a handle-less profile as well (its
  rating-history delete is guarded on an empty handle list). Settings
  gains a "Profile name" field, the danger zone asks for the profile
  name, and a banner with a Settings shortcut warns when the signed-in
  profile has no handle yet.
- **Danger zone — delete ONE account's data** — Settings → Danger zone:
  type the displayed username to arm the button (refused with a 409 while
  a sync runs) and `DELETE /api/accounts/data` erases everything belonging
  to that account's session — every game it played, all rows derived from
  those games (moves, labels, drills, coach texts, chats, visits,
  favourites, accuracy), its habit coach, reports and the rating history
  of every handle of the session — then VACUUMs. Other accounts are
  untouched; the login stays (↻ re-sync can rebuild); the session's
  settings row goes only when ticked (`src/chessstats/wipe.py`).
- **Auto-coach scoped to the N most recent new games (bulk-import guard)**
  — a first import of thousands of games used to queue an LLM debrief for
  every one. A refresh now engine-analyzes all new games as before (stats,
  journey and drills need it) but the auto-coach worker only covers the
  `auto_coach_last_n` most recent new games (new per-account setting,
  default 20, 0 = off, Settings → Automatic sync, with a full FR/EN
  explanation of the mechanics). The LLM endpoint is probed once before
  the queue starts — unreachable means the job stays complete, the queue
  is skipped, and the ↻ refresh note says why (queued / skipped / scope 0,
  FR included); a circuit breaker stops the worker after 3 consecutive
  failures instead of marking the whole queue failed. 3 new API tests
  (scope, skip, breaker) + `report.chat` patches in the two existing
  auto-coach tests.
- **Landing mobile: parallax clamped, bento shots uncropped** — the
  scroll parallax slid postcards down without limit; on a phone the moment
  card ended up parked over the highlights ribbon. Each card now stops
  30 px above the collage floor (re-measured on resize), so the float
  stays but the ribbon stays visible. ≤680 px, bento shots render at
  their natural aspect instead of a 172 px cover box — the board and
  radar fragments were losing ~half their image to the crop.
- **Favicon + app logo, clay edition** — the Dec-2 favicon (dark
  `#262626` tile, pre-clay) is replaced by the brand mark: a violet
  gradient tile (`#7d81f7`→`#585ce6`, rx 11) with the white rook whose
  crenellations are rising stat bars, rounded. The same asset now sits
  next to the in-app brand (header + login card) and on the landing
  (brand + hero); `apple-touch-icon.png` (180 px, rasterized) added;
  theme-color metas follow the canvas tokens (light `#e0e0e0` / dark
  `#1e1a16`) instead of the stale `#262626`. *Use: one identity across
  tab, home screen and landing.*
- **README captures re-shot** — all six docs screenshots (dashboard,
  games, game-viewer, patterns, drills, coach) re-captured at 1440×900
  EN after the nav-icon and stat-tile changes; the landing og:image
  shares the new dashboard capture.
- **Landing page v2 — postcard-collage hero** — the hero drops the
  browser-window mockups for a scattered postcard collage: five tilted
  cards, each a live crop of the app (`landing/assets/frag-*.png` —
  board, eval chart, moment card, skill radar, streak); the bento cells
  use fragment crops too. The frame border moved onto `.pc img` instead
  of the clipper `.pc` — some rasterizers blank an `overflow: hidden`
  img child when the clipper itself carries border/shadow (headless
  WebKit reproduces it; real Chrome renders both). Verified with Chrome
  headless screenshots, desktop + mobile. It also carries ~30 lines of
  progressive-enhancement JS (a `.js` class gate, IntersectionObserver
  scroll-reveal, postcard parallax): content is fully visible without
  it and every animation honours prefers-reduced-motion. *Use: a
  landing page that shows the app's actual pixels instead of fake
  chrome.*
- **Dashboard stat tiles re-aligned, title-first** — the seven headline
  tiles (games, both ratings, both accuracies, errors per game, best-move
  %) move from "value beside the icon, tiny label underneath" to
  icon-left + one text column: uppercase micro-label on top, bold
  tabular-nums value, sub-line last — a single left edge for all three,
  icon centered on the column. Labels reserve two lines of height, so
  every tile's value and sub sit at the same Y even when a label wraps
  ("rating (chess.com)"). *Use: read the headline numbers in order —
  title, value, detail — with the row aligned.*

## 2026-12-10
- **Landing page on GitHub Pages** — `landing/index.html`: one static
  clay-themed page presenting the app (hero + 6 feature cards + 4 fresh
  screenshots framed as browser windows — traffic-light dots + URL pill —
  + local-first band), zero JS and zero build step; fonts bundled locally
  (Plus Jakarta Sans / Roboto Mono woff2 — no external requests),
  auto-dark via `prefers-color-scheme`. Deployed by
  `.github/workflows/pages.yml` (official Pages Actions, `landing/`
  uploaded as-is) on every push touching `landing/**`. *Use: a clean
  public face for the project at remylavergne.github.io/chess-stats.*
- **Mobile filter labels stack above their options** — every labelled
  segmented picker (games toolbar, dashboard/analysis/coach windows,
  settings) puts its micro-label on its own line under `sm`, the option row
  below; desktop keeps the inline label. *Use: phone-width filter rows read
  as title-over-values instead of one cramped inline line.*
- **Navigation: burger menu with icons on mobile, icons in the desktop
  nav** — the cramped 9-column bottom tab bar is gone; under `sm` a burger
  button beside the brand opens a clay dropdown with all nine sections —
  lucide icon + full label per row (Library / LayoutDashboard / Footprints /
  Microscope / Repeat / Dumbbell / MessageSquareText / Users / Settings),
  drill and opponent badges on the right, an emerald dot on the burger when
  either needs attention. Closes on pick, backdrop tap or Escape. The
  desktop header pill nav carries the same icon set at pill size. *Use:
  one thumb-reachable menu on the phone; one recognizable icon per section
  everywhere.*
- **Dashboard stat tiles — journey "by the numbers" look** — the seven
  headline cards (games, both ratings, both accuracies, errors/game, best
  move %) are now journey-style tiles: a chart-tinted icon circle (swords /
  trophy / crown / target / gauge / triangle-alert / sparkles over
  `--chart-1…5`) beside the bold value, the clay shell (rounded-xl, ring,
  shadow-clay), the uppercase micro-label and the existing sub-line below.
  The flat 7-across row is kept. *Use: the dashboard headline row reads
  like the journey page's numbers grid.*
- **Moment cards show the ply beside the move** — the header now reads
  `17.e4 · ply 32`: the half-move number the coach cites in its
  explanations ("ply 34" format, literal in both languages), so coach
  text and cards cross-reference at a glance instead of the move number
  being mistaken for the ply. *Use: when the coach says "ply 32", find
  the moment card carrying the ply 32 chip.*
- **Filter pills slide instead of jumping** — the segmented control's active
  background is now a single pill that glides between options (~200 ms
  ease-out on transform/size) instead of each button swapping its own
  background instantly. It re-measures on wrapping, language switch, font
  load and badge counts, never flies in on first paint, and honours
  prefers-reduced-motion. Applies everywhere the control is used: games
  toolbar filters, nav tabs, dashboard/analysis windows. *Use: the selected
  filter slides to where you clicked.*
- **Dashboard rating cards — what each platform publishes today** — the old
  "rating" card read `game_player.rating` off the two most recent games and
  drifted (it showed 273 from December blitz games while chess.com rapid
  stood at 404 and lichess rapid at 804). It is now two cards —
  "rating (chess.com)" and "rating (lichess)" — each live-fetched from the
  platform's public API (chess.com `/pub/player/<handle>/stats`, lichess
  `/api/user/<handle>` perfs), showing the most-played time class
  (0-game provisional perfs excluded; lichess puzzle is not a game class).
  New `platform_rating` table caches each payload for 6 h; a failed fetch
  serves the stale cache (flagged `stale`) instead of erroring. The dead
  `overview.ratings` key is gone; FR glossary updated. *Use: your real
  current Elo per platform at a glance, not the last game's posted number.*
- **Claymorphism retheme + "by the numbers" bento** — the whole app adopts
  the Claymorphism visual language (spec: `DESIGN.md` at the repo root):
  violet primary `#6468f0` (dark `#818cf9`) on a soft clay canvas `#e0e0e0`
  (dark warm charcoal `#1e1a16`), Plus Jakarta Sans + Roboto Mono, sharp
  6 px corners (0.375rem base) and a thick offset colored shadow on every
  card and button. The
  dark palette ships as tokens; the app stays light until a theme toggle
  exists. Journey's "by the numbers" sentence becomes a bento grid: a
  violet hero tile (total moves played, ≈ per game) plus one tile per
  flavour — captures, checks, castles, promotions — each with a "1 every
  N moves" rate pill and a share bar; FR glossary updated. *Use: a
  friendlier, more colourful app; journey stats read at a glance.*
- **Lichess game durations fixed — spans inflated up to 264×** —
  `_end_utc_ms` summed each ply's *cumulative* clock consumption instead of
  each side's final used-time, and multiplied the increment by 30 (the
  pace-classification convention) inside the clock math. The 32 realtime
  lichess games stored 288.6 h of play where the clocks show 5.1 h (avg
  9.6 min/game — plausible for 600+0 rapid); the two "multi-day marathons"
  behind the Journey exclusion note were really 21.5- and 19.3-minute
  games. Fix: final used-time per side (`base + inc×plies − last
  remaining`, real increment, black's move index corrected); one-off
  repair recomputed `end_utc` for all 32 games from stored move clocks
  (DB backed up first). Journey now totals **108.0 h** (102.9 chess.com +
  5.1 lichess), 588 games timed, 0 exclusions. *Use: time-on-the-board
  numbers you can trust; future lichess syncs store correct durations.*
- **Journey tab — fun all-time stats** — a new "journey" nav tab over your
  real-time (non-daily) games: total time on the board (wall-clock spans, minus
  games left open for days — 2 excluded, so 218.6 h not a misleading 391.5 h),
  W/D/L + win rate, best win / worst loss streaks, peak rating, top-5 openings,
  your most active weekday/hour, and move flavour (captures, checks, castles,
  promotions). *Use: see how much chess you've really played, at a glance.*
- **Game date on the game-detail header** — the detail page now shows when
  the game was played: short locale date ("8 déc. 2026" / "Dec 8, 2026"),
  full date + time on hover; PGN imports without a date show nothing.
  *Use: tell games apart by when you played them, from the detail view.*
- **Readable daily time controls** — daily (correspondence) games showed
  chess.com's raw "moves/seconds" period as a fraction ("daily 1/259200");
  the time-class badge and share card now render it as a human duration
  ("daily 3 days"). *Use: read a daily game's pace at a glance.*
- **Fair-play: daily games no longer trip the metronome-clock flag** —
  the spend-per-move formula assumed a running clock, but daily
  (correspondence) games have none — chess.com ships per-move elapsed
  time — so a steady daily pace read as a flat CV and flagged honest
  correspondents (j_h_1988: 5 daily games watch→clear; the rapid game
  and the too-short daily game untouched). `_slot_stats` now branches
  on time class: daily spends are the raw clock values, rapid/blitz
  keep the byte-identical countdown formula. The shared clock-CV pool
  loses its fake-flat daily floor, nudging rapid/blitz flat-clock
  percentiles up ~1 pt: 6 borderline opponents gained a watch dot,
  4 already-flagged slots only saw their clock signal strengthen.

## 2026-12-09
- **Brilliant redefined — offered-sacrifice rule** — the old signal (any
  material giveaway + found at depth ≥ 15) labeled ordinary piece trades
  and even quiet moves brilliant (5 of the library's 7 brilliants were
  fake sacs like a3/e5/h6, while game 628's real Bxh7+ stayed `best`).
  New V2 rule: the opponent's best reply must capture the piece the
  mover just moved, the deficit is piece-level (≥ 2) and real (≥ 4
  points, or a king take — the Bxh7+ pattern), and the position still
  holds after (wc gates unchanged). The depth gate is gone from V2
  (V1 legacy keeps it).
- **found_at_depth fix** — it recorded the brilliant run's multipv-1
  line depth instead of the played move's own multipv entry.
- **Game 628 relabeled** — Bxh7+ (ply 48) is now brilliant; 6 stale
  sac flags cleared; no other label changed. The rest of the library
  keeps old labels until a full relabel (user decision, 2026-12-09).
- **Fair-play detection — Elo-banded reference + bot clock suppression** —
  suspicion is now scored against opponents in the same Elo band (±300
  around the opponent) rather than the whole reference pool, with the
  global pool as fallback when the band is thin (< 40 slots) or the
  rating is unknown. Known bots (`lichess AI level N`) no longer trip the
  metronome-clock signal — their fixed clock was noise, not cheating.
  Filter-row wording clarified ("vs opponents of similar Elo" /
  "vs des adversaires d'Elo proche"). Library effect: g253 (the one true
  positive) stays suspicious; 3 bot games moved watch→clear; no human
  level changed.
- **"Mark all as seen" on the games page** — a bulk seen-reset beside the
  "N unseen" stats badge: one click marks every game the account owns as
  opened (same scope as the games list), giving a clean unseen baseline.
  Idempotent, keeps existing first-opened timestamps, and reports how many
  games were newly marked.
- **Repeat suspects — cross-game fair-play aggregation** — the games page
  now lists opponents your games flagged (watch or worse) in at least two
  analyzed games: a "repeat suspects" strip, worst-level first (site,
  handle, level dot, flagged/total count); click one to filter the list to
  their games. Backed by `GET /fairplay/repeat-offenders`
  (`fairplay.repeat_offenders`), grouping on the schema's human key
  (source, username) in one reference pass; platform bots and anonymous
  handles are excluded. *Use: catch the player who keeps triggering, not
  just the one game.*
- **Deep-analysis page — the engine's full verdict on your library** (new
  "Analyse" tab) — one pre-computed aggregate over every analyzed game that
  loads in under a second (no per-request engine work): material balance by
  phase, move-quality mix and what a blunder costs, win-probability clarity
  (clear / balanced / chokes / comebacks), recent form, where errors
  concentrate, the decisive swings (click any to open its eval curve), and
  your top openings — all scoped by a window and time-class filter. Backed
  by `GET /dashboard/deep-analysis` (`deep_analysis.deep_analysis`). *Use:
  the weekly "how am I really playing" read in one scroll.*

## 2026-12-08
- **"Analyze on Lichess" cut over to the native prefill** — the game
  header's lichess button now sends the full game PGN through
  `/paste?pgn=` instead of the `#cc2l=` fragment the chess-to-lichess
  extension listened for; no extension, one click on "Import game".
- **"Sequence in Lichess" on the moment cards — built and removed the
  same day** — the button prefilled lichess' `/paste?pgn=` with the
  position plus the engine's reply, but the user rejected the route:
  lichess' only move-carrying import is a public page ("This PGN can be
  accessed by the public" — no private import URL exists) and it lands
  on an import form, not a board. The engine's reply stays as SAN text
  on the card; "Drill in Lichess" (bare position URL — direct, private)
  is unchanged.
- **Drill in Lichess carries the engine line again** — the moment card's
  button imports the position plus the engine's best reply (up to 4 moves,
  the game's own numbering) through lichess' native `/paste?pgn=` prefill —
  the only move-carrying route left without the forbidden extension — with
  both players' names and ratings in the headers so lichess shows them on
  the board. Accepted costs (user call 2026-12-08): the prefilled import
  page plus one click on "Import game", lichess' "can be accessed by the
  public" banner, and White-at-bottom boards (flip with space when the
  account played Black). The bare position URL stays as the fallback when
  no legal line parses; the engine line remains as text on the card.
- **"Continue game in Lichess" on the moment cards** — a second button
  beside the drill: imports the position at the moment plus the moves
  actually played from there to the end of the game (real SAN, game
  numbering, the game's real result) through the same `/paste?pgn=`
  prefill, with names and ratings. The drill keeps the engine's best
  line; this one replays what really happened, so the mistake can be
  analyzed in its real context.
- **"Entraîner ce motif" — habits clusters feed the drill deck** — the
  button on a pattern card pulls its worst positions to the front of the
  drill queue (one-shot `priority` boost, consumed by the next graded
  attempt). The bridge between "where your mistakes live" and the reps.
- **Adaptive SRS in drills** — the graded solve time modulates the climb:
  ≤5 s skips a rung, ≥30 s holds it (floor 10 min), unknown/normal time
  climbs one. Misses still restart at 10 min. The verdict shows whether a
  rung was skipped or held.
- **Periodic report speaks drills** — the stats snapshot fed to the coach
  model now carries the window's drill aggregates (volume, hit rate,
  average solve time, streak) plus the previous window for the delta, and
  the prompt invites citing the worst pattern taglines in the training
  focus.

## 2026-12-07
- **Moments list trims opponent errors** — the game page's moment list
  shows only your moments and opponent brilliants; the opponent's blunders
  and mistakes no longer sit there as thin one-line rows (they stay as
  free dots on the eval chart, and the coach chat can still be asked about
  them). Header count follows the displayed list.
- **Drill in Lichess: opens on the analysis board, side to move at the bottom**
  — the moment card's button now opens the exact position (before the
  mistake) straight on lichess' analysis board, via a position URL. lichess
  puts the side to move at the bottom — your side on your own moments, the
  opponent's on their brilliants. The old flow imported the position as a
  game (/paste), and lichess always draws imports White-at-bottom: when you
  played Black it looked like a left-right mirror — the earlier "press
  space to flip" patch is gone, no pressing needed anymore.
- **Moment cards show the engine's full reply (up to 4 moves)** — the green
  "engine:" line next to the mini-board now spells out the whole best
  continuation in readable chess notation (`Qxf6 Qd2 Nc6 h4`), not just the
  first move. The lichess drill opens a bare position (imports would carry
  the line but always sit White-at-bottom — the old mirror), so the sequence
  lives on the card: see the 3–4 move line, then replay the position on
  lichess. Locked decision + tests: web/tests/engine.test.ts.
- **PGN export on the game page** — two buttons next to Share card:
  "PGN ↓" saves the game as `chessstats-game-<id>.pgn`, "copy PGN" puts it
  on the clipboard (flashes "copied!"). The PGN now carries the proper
  headers — Site (the original game link), UTCDate/UTCTime, TimeControl
  (`blitz+5+0`), rated/casual, ECO/Opening, and the always-required Result
  tag — so chess.com and lichess import it cleanly.
- **Coached moments: costlier errors only, sequences merged** — a game no
  longer gets a card per labeled mistake. The 12 costliest errors (by win-
  chance loss) get cards; brilliants always do; cheap mistakes ride on the
  chart's label dots only. Two of your own errors within 2 plies of each
  other collapse into ONE episode — one card anchored on the costlier move,
  the absorbed plies listed as `+N` in its header — and the LLM is told
  they are one bad sequence (it sees each absorbed move's SAN and cost), so
  a 4-error scramble gets one focused explanation instead of four
  near-identical ones (game 518: 22 markers → 11 cards).
- **Database backups** — Settings gets a Backups card: one verified
  snapshot of the whole database (games, analysis, settings) per period in
  a `backups/` folder next to the database. Every snapshot passes
  quick_check + a game-count match before it counts; a copy that
  disagrees with its source is deleted and the run reports the failure.
  "Back up now" runs one immediately; the automatic weekly backup is
  opt-in (Settings → Database backups, interval 1–720 h, default 168; the
  timer restarts on every snapshot, manual included) and keeps the newest
  1–100 snapshots (default 10), pruning the rest. Each listed snapshot can
  be downloaded or deleted; restoring = stop the app, copy a snapshot over
  the live database file (path shown on the Database card), start again.
- **Account watch tracks by account id, not handle** — players rename, and a
  bare handle check then quietly judges the wrong account. Each watched
  handle stores the site's account id from the first good sighting
  (`opponent_watch.site_id`, added in place, backfilled on the next check).
  lichess lookups go by the stored id (rename-proof): the account stays
  tracked even when its username changes. chess.com publishes no id lookup,
  so when a watched handle resolves to a *different* account id (renamed
  away or name recycled), the original account's last known status simply
  stands — the stranger behind the handle never flips it. Visible statuses
  stay open / closed / gone / unknown; the report lists only closed or gone
  accounts you actually played.
- **Opponents tab** — the closed-account report moved out of the Settings
  card into its own tab: every closed/gone opponent, the date the watch
  noticed, your score, and every game against them (in-app button + ↗ link
  to the original). The nav tab carries a badge counting closed/gone
  accounts; the Settings card keeps the configuration and points to the
  tab. (The report itself shipped earlier the same day.)
- **Closed-account report** — every closed/gone opponent with the date the
  account turned bad and every game you played against them: score
  (win–loss–draw), a button that opens the game in-app, and a ↗ link to
  the original game on chess.com/lichess.
  Status changes are timestamped (`opponent_watch.last_status_utc`, added
  in place) so the report sorts the most recent bans first. A sweep lock
  prevents a manual run and the periodic timer from ever racing each other
  (a second sweep would double the polite request rate).
- **Opponent account watch** — the app now checks the chess.com/lichess
  accounts of every opponent you have played (polite paced: one request per
  handle, same delays as a sync) and records open / closed (banned or
  hand-closed — chess.com says so) / gone (deleted or renamed — the handle
  404s) / unknown (network failure, never counted as closed). A Settings
  card turns the periodic sweep on (default off, interval 1–720 h, default
  weekly) with a "Check accounts now" button and counters; the games page
  badges closed/gone opponents, gains two integrity filter chips, and the
  game page shows the badge in the player header. Sites publish no
  "flagged as cheater" state — this is the detectable part. Existing DBs
  migrate in place (job.kind CHECK widened for the sweep job).
- **Fair-play clock: spend per move, not the remaining clock** — deep-diving
  the two "suspicious" opponents (games 200/253) showed the "metronome
  clock" flag was an artifact: chess.com ships the REMAINING clock per move,
  and its CV shrinks just because a long rapid game runs at even pace —
  every slow game looked robotic. Spend is now derived
  (prev_own_clock + inc − cur_own_clock; the increment is recovered from the
  clock jumps) and the pool re-scored: "suspicious" drops from 7 slots to 2,
  and game 200 (tanmay8280) is clear — its blunders at move 6/16/20 had been
  ignored because opening moves fell outside the midgame sample.
- **Fair-play signals all gated on contested positions + pool-tail bursts** —
  accuracy/perfect-rate/burst now share the contested window (win chance
  0.1-0.9 before the move), and burst tiers are pool percentiles (p95 +1,
  p99 +2) instead of fixed 2/3-move counts (the old fixed tier-2 fired on
  ~8% of slots — noise). Net pool effect: clear 1021 → 1110, "watch" 206 →
  120, "suspicious" 4 → 2, game 617 → "watch" again (its 3-move shuffle run
  is now only a mild +1, percentile-honest).

## 2026-12-06
- **Coach explanations: your moments, not the opponent's mistakes** —
  moment explanations used to cover every flagged moment, and roughly half
  of them (47%) narrated the opponent's blunders and mistakes at your own
  LLM cost. Now explanations are generated only for your moments and your
  opponent's brilliants; opponent errors keep their chart marker but show
  as one thin line (move, win%, clock, label) instead of a full board card.
  "Ask the coach" still answers about any move on demand. Note: the moment
  list itself is uncapped — every blunder, brilliant and missed win always
  makes it (only the mistakes filler stops at 12), so long games keep all
  their turning points, just mostly as thin lines now.
- **Fix — drills from one game no longer stack** — three blunders in a row
  from the same game (adjacent plies, near-identical positions) came back to
  back in the deck and read as the same drill repeated. The deck now caps
  each game at 3 reps per session and never shows the same game twice in a
  row, while keeping the priority order within every game.
- **Game-page eval chart, share-card style** — the chart now reads like the
  share card: lighter surface, horizontal grid only, and move numbers on the
  bottom axis instead of raw ply counts.
- **Chess.com badge icons on move labels** — the round badges follow chess.com:
  Brilliant is `!!` and Best is a star (they were swapped before); the list
  chips already matched.
- **Drill solve clock** — a ⏱ ticks on every drill card from open to verdict;
  the first graded try sends its time, hits log it per day (average in the
  streak strip's tooltips, "resolved in Xs" under the verdict). Speed now
  tracks alongside the SRS schedule: same position, faster next time = progress.
- **Fix — "Drill in Lichess" board orientation** — when you played Black, the
  imported puzzle showed White at the bottom again (the old color-swap was
  only a rank mirror); the position is now truly mirrored, so your pieces are
  always at the bottom.
- **Site logos in the games filter** — the chess.com / lichess filter buttons
  carry the same logos as the game cards.
- **Fix — game page no longer scrolls on its own** — opening a game whose
  coach chat already had saved messages jumped the page down to the chat as
  soon as they loaded. The chat now only auto-scrolls to the latest message
  after you have actually used it in this visit (asked, seeded a question,
  or sent one); opening a game always starts at the top.

## 2026-12-05
- **Share card — site logos** — the card now shows the chess.com/lichess
  logo before both player names and the app's colored time-class icon
  next to the time control (same icons as the game list).
- **Share card — light, denser, same curve as the app** — the card was
  reworked after first use: white paper background (reads in any chat
  thread), taller (1080×724 @2×), opening now wraps to two lines instead
  of truncating, and three stat bands replace the old strip: both
  accuracy scales, all six quality-label counts per side (best/excellent/
  good/inaccuracy/mistake/blunder, in the label's color), and the
  per-phase grades. The eval graph now replicates the React chart
  exactly: monotone (Fritsch–Carlson) curve, lichess-style white/black
  fill, phase bands, dashed ±6 grid, per-move quality ticks on the zero
  line, moment dots, move-number axis.
- **Share card on the game page** — a "Share card" button in the game
  header renders a 1080×607 (@2× → 2160×1214 px) social image of the game
  on a canvas: site wordmark, date, rated/casual, time class, both players
  with ratings + score glyph (1/0/½), opening (ECO + name), moves, both
  accuracies, blunder/mistake counts, the eval graph (white above the zero
  line, black below, cp clamped ±15) with key-moment dots, CHESS-STATS
  footer. Download as PNG (crisp) or JPG (lighter for messaging apps).
  Labels follow the app language (FR when the app speaks French).
  New file `web/src/components/viewer/ShareCard.tsx` (`drawCard` +
  `ShareCardPreview`); `/games/{id}/analysis` now also returns
  `start_utc`, `rated`, `moves_ply` (api.py:652-653) so the card needs no
  second round-trip.
- **Embeddings on llama.cpp (`llama serve`), Ollama dropped** — the
  embeddings client now speaks OpenAI-compat `/v1/embeddings` as well as
  Ollama-native `/api/embed` (response shape detected, both still work).
  Defaults moved to a llama.cpp server: `http://localhost:8081/v1/embeddings`
  + `Qwen3-Embedding-0.6B-Q8_0.gguf` (downloaded via
  `llama download -hf Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0`; serve with
  `llama serve -m <file>.gguf --embedding --port 8081`). The install already
  keyed vectors by model name, so the switch re-embedded every position
  (8,118 rows) and re-fit the habit clusters under the new model; old
  Ollama-era vectors stay in the DB, unused. Settings embed-URL hint and
  tests updated to probe whichever endpoint is configured.
- **One-click install scripts** — two new scripts for non-technical users:
  `scripts/one-click-install.sh` (macOS/Linux) and `scripts/one-click-install.ps1` (Windows).
  They install uv, Python deps (numpy≥1.24, scikit-learn≥1.3, python-chess≥1.11, httpx≥0.29, fastapi≥0.115, uvicorn≥0.30), Node, Stockfish, build the SPA (`npm run build`), and run the app on single port :8000 (SPA+API same-origin) with coach disabled (embed URL empty, no LLM endpoint).
  README.md updated to mention one-click installers; pyproject.toml deps now include numpy/scikit-learn (habit.py imports them directly).
- **Fix — login picker stacked its badges** — on a linked session, the
  chess.com and lichess badges sat on separate lines inside the account
  card (the card stacked children vertically). The handles now sit side by
  side on one row, with the total game count right-aligned.

## 2026-12-04
- **Settings — per account, with both usernames** — the Settings page now
  opens with a card for the signed-in session: its chess.com and lichess
  handles, each with game counts, plus link (a lichess or chess.com
  username) and unlink right there — no more separate place to manage the
  lichess handle. Model, language and auto-sync settings are stored **per
  account**: each session gets its own coach model and its own sync
  schedule (no more single global "sync account" — every session on the
  server syncs on its own timer), and the interface + coach language
  follows the signed-in account (the login screen and a never-synced handle
  fall back to the server-wide default). Embeddings and storage retention
  stay server-wide on purpose — one shared position-vector space and one
  database file. *Use: each account keeps its own setup; add a lichess
  handle from Settings and it feeds the same library.*
- **Fix — "Drill in Lichess" mirrored the board** — importing a moment as a
  lichess drill color-swapped the whole position when you played Black, so
  pieces sat on mirrored squares with the wrong colors. The position now
  imports exactly as played (lichess puzzle mode already flips the board to
  the side to move).
- **Language — interface & coach in French** — one switch in Settings
  ("Interface & coach: English / Français") moves the whole app to French:
  every page, table, badge and "how to read this" panel, and every coach
  text generated from now on (debrief, moment explanations, coach report,
  patterns report, coach chat). Dates and numbers follow the language
  (fr-FR formatting). Coach texts are cached per language, so switching
  back to English keeps the old English debriefs and switching to French
  regenerates only the pages you open. The coach chat answers in whatever
  language you write to it in. *Use: review your games entirely in French.*
- **Mobile portrait** — the app now fits a phone in portrait (~390 px): a
  fixed bottom tab bar (games · stats · habits · drills · coach · ⚙) replaces
  the header pill nav under small screens, filter buttons are thumb-sized and
  wrap instead of being clipped by their card, the eval chart's moment dots
  got a 26 px touch hit area, wide dashboard tables say "swipe sideways",
  the login card and the lichess-link row no longer overflow, and charts
  shorten on small screens. *Use: review games, drill, and read the
  dashboard comfortably on the phone.*
- **Storage — retention** — Settings can now shed what the server regenerates
  itself from games older than a chosen window (1 month…3 years, both halves
  off by default): the generated coach text (per-moment explanations, the
  debrief, each game's coach chat) and/or the cached position embeddings (the
  Patterns page cache — by far the heaviest table, ~77 % of the database).
  Once a day the server sweeps what's enabled past the window, then VACUUMs
  the database so the space actually returns to disk. Games, moves, labels
  and engine analysis stay forever; the game page regenerates deleted text on
  demand, and the next refresh re-embeds every position back inside the
  window (older ones stay un-embedded while the toggle is on, so Patterns
  describes recent history); vectors left over from an old embedding
  model (dead weight after a settings switch) are swept too.
  "Run sweep now" does the same on the spot
  (confirm dialog counts what's due for each enabled half; blocked while a
  sync job runs).
- **Ask the coach — chat about a game** — a conversation thread on every
  game page. Click a moment dot (or a move in the quality table) and ask
  about exactly that move: the question carries the focused ply, and the
  answer is grounded only in the app's deterministic facts — labels, win
  chances, engine lines — plus your whole history (profile, error profile,
  repertoire in the opening, habit clusters, costliest past decisions), so
  the coach can connect the blunder to the pattern family you keep falling
  into. The thread is saved per game (with the ply each turn was about)
  and survives reloads; "clear thread" starts over. The model never
  re-grades a move and never invents a number. Every moment card has an
  "Ask the coach" button that jumps to the chat with the move in focus
  and the question prefilled — works even before any moment explanation
  was generated.
- **Drill piece stops bouncing** — dropping a piece used to snap it back to
  its home square for the ~1 s the grading POST takes, then jump to where
  you dropped it (React re-applied the pre-move FEN while waiting for the
  server). The move is now applied optimistically and rolled back only if
  the server rejects it; legal-move dots also pause while grading so the
  opponent's turn can't be dragged into.
- **Drill card stops jumping when the verdict lands** — the header's skip
  button grew `sm`→`lg` the moment a verdict appeared (and gained a letter),
  shoving the board ~8 px down. Header buttons now keep a pinned size and a
  min-width that fits the widest label; the big verdict buttons stay only in
  the board-center overlay, which floats and costs no layout.
- **Drill verdict buttons made unmissable** — the redo / next-drill / skip
  pair that appears over the board center after a move was tiny `sm` outline
  buttons on a near-transparent card; they're now `lg` (44 px tall, 16 px
  semibold text), filled with warning/success color washes, in a stronger
  card with bigger padding and shadow.
- **Lichess import — a second game source** — link a lichess username to
  your session and ↻ refresh pulls its games into the same library, fully
  analyzed (labels, debriefs, drills, patterns, both accuracy scales) like
  chess.com games. The adapter streams the official PGN export incrementally
  (newest-game watermark − 6 h overlap; dedup makes the overlap free).
  From Position games with fairy start positions are detected and skipped
  instead of wedging the engine (Stockfish refuses them mid-search); variant
  games (3check, atomic, …) are flagged not-replayable as chess.com 960 is.
- **Linked sessions** — one login can now hold a chess.com handle AND a
  lichess handle; both open the same combined library, and every stat counts
  both sites. The header switcher (and the login picker) show each handle
  with its site logo and that site's game count — green pawn = chess.com,
  knight = lichess. "link a lichess username…" validates the handle against
  lichess before linking. Settings' sync username is now "either handle" —
  one name syncs every linked account.
- **Site logo + site filter** — every game card and the game page header
  carry the platform logo (green pawn = chess.com, knight = lichess), and a
  `site` segmented control (all / chess.com / lichess) filters the library.
  The stats strip counts games per site inside the current filter.
- **"view on chess.com/lichess ↗"** — the game page header now links to the
  original game on the site it came from (the old profile links stayed).
- **"Analyze on Lichess ↗" wording** — the import button was "Open in
  Lichess", which sounded like spectating; it's a puzzle handoff.

## 2026-12-03
- **Move-quality table gets lichess-style rows** — each class row now shows
  the chess.com badge icon, a split bar sized by White vs Black counts
  (solid = White, faded = Black), and counts in the badge colour that jump
  to that side's first move of the class on the eval chart (a matching
  marker appears on the zero line; moment markers grow instead).
- **Drill-in-Lichess always puts you at the bottom** — lichess's /paste puts
  the PGN's White side at the bottom, so moments where you played Black
  imported with your pieces on top and needed a manual flip. The exported
  puzzle is now color-swapped (board rank-mirrored, piece colors and castle
  rights flipped — same game from the other side) exactly when you're Black;
  verified legality-preserving over the real archive (92/92 positions and
  engine lines replay identically after the swap).
- **Moment-dot target flash** — clicking a moment dot on the eval chart now
  flashes the explanation card it scrolled to in pale green (~2 s fade).
  With several moments on one page it was easy to lose which card the dot
  actually targeted.
- **Default embed model is now `qwen3-embedding:0.6b`** — the fresh-install
  default now matches the model actually in use (saved Settings win; stored
  vectors are keyed by model, so switching re-embeds cleanly).
  README, portfolio page and helper docs now name it consistently.
- **Database location in Settings** — new card shows where the SQLite file
  lives (path + size) and lets you move it without a restart: pick a new
  absolute path, then either **move data here** (consistent `VACUUM INTO`
  snapshot, game count verified, all endpoints switch over immediately) or
  **start a new database** (empty file; the old one untouched). The old path
  gets a `.location` sidecar, so the usual startup `--db` keeps following the
  data wherever it went — `open_db` resolves it for every consumer (server,
  Makefile scripts, workers); the previous file is never deleted (your backup).
  Relocation is blocked while a sync/analysis job is running, and refuses to
  overwrite an existing file. *Use: relocate the library to a bigger disk, or
  start a second empty library.*
- **Account switcher (GitHub-style)** — the backend was already multi-account
  (every table keyed by `account`/`player.kind='self'`), but the UI never let
  you see it. New `GET /api/accounts` (library owners + game counts,
  read-only). The login screen now lists the libraries that exist on the
  server (tap one instead of typing blind — nothing to overwrite), with the
  text field demoted to "add another username…". The header shows the current
  account as a dropdown: switch instantly (all pages re-scope), or step to the
  login to add someone new. Switching is pure view state — browsing another
  account writes nothing. Note: auto-sync still follows Settings →
  `sync_account`; each added library needs a manual ↻ refresh or a
  `sync_account` change.
- **"how to read this" everywhere** — every data surface now carries a
  collapsible explanation panel written from the actual code semantics: games
  list (accuracy scale + filters), game page (eval chart axes/dots, both
  accuracy figures, the move-quality taxonomy with its expected-points bands,
  phases, the debrief's inputs, what makes a "significant moment"), dashboard
  (page-level filter note, rating chart, radar, accuracy over time, taxonomy,
  clock buckets, repertoire columns, opening-coach columns, error-over-time
  stretch chart), drills (what's drilled, the Leitner ladder, mastered, streak
  rule), patterns (fingerprint strip, cluster rate vs baseline), coach (what
  the snapshot contains). New `web/src/components/How.tsx` (`How` collapsible +
  `Def` term/paragraph); open/closed state persists per panel
  (`chessstats.how.*` localStorage). Fixed the phase caption on the dashboard
  (piece-count rule, not "~8 moves").
- **One UI language across every screen** — the segmented-pill filter control
  and the card style from the games page are now shared components used
  everywhere. New `web/src/components/Segmented.tsx`: `Segmented` (exclusive
  picker pill-group) + `ToggleSet` (multi-select tinted chips). Re-skinned:
  top nav (six outline Buttons → one segmented group; drill-count badge moved
  inside the drills segment), Dashboard (elo-class picker, the three window +
  speed chip clusters, the skill-axes multi-toggle, and the turning-point
  mini-cards), Coach (7/30/90d window chips), Patterns (cluster sample
  mini-cards). Mini-cards now match the game cards: rounded-xl, hover lift +
  shadow, `bg-card`. No behavior or state-key changes anywhere.
- **Game cards redesigned** — the cards felt dated; now they read like stats
  cards, not text walls: opponent name is the hero line (15px semibold, your
  color as a round piece pip), accuracy became a 22px right-aligned stat with
  a tiny `ACCURACY` caption (dim `—` + `pending` when unanalyzed), the 4px
  result stripe dropped for a colored dot + bold uppercase word, blunders /
  mistakes / "no errors" are soft tinted chips (`color-mix` on theme colors),
  🧠/✦ coach badges became quiet ghost chips, and cards lift + shadow on
  hover. `GameCard` in `web/src/pages/GamesPage.tsx`.
- **★ favorites** — star any game from its card in the games list or from the
  game-page header (amber filled star = faved; click again to un-star). New
  `fav` filter chips + a clickable "N faved" counter in the stats strip
  (mirrors the unseen pattern). Stored per-account in the new `game_favorite`
  table (`src/chessstats/db.py` ADDITIVE_TABLES_V1 — auto-created on open, no
  migration). API: `POST/DELETE /api/games/{id}/favorite?account=…`
  (idempotent, 404 on unknown account/game), `favorited` flag on `/api/games`
  rows and on `/api/games/{id}/analysis?account=…`. Client: shared
  `web/src/components/StarToggle.tsx` (`StarIcon`), optimistic toggles with
  revert on error in GamesPage + GamePage (GamePage now takes a `user` prop).
- **Games-list filter bar redesign** — the filter toolbar was a loose pile of
  seven labelled button rows plus a floating search box. Now one two-row
  panel: row 1 = search field (embedded 🔍 icon + inline ✕ clear) + "✕ clear
  all" + live "X of Y games" count; row 2 = segmented pill controls
  (`Segmented` in `web/src/pages/GamesPage.tsx` — one bordered pill per group,
  active option raised) with the time-class row merged in as "speed", a
  vertical separator between speed and the rest, and colored dots on win /
  loss / draw / flagged / clean. Same localStorage-persisted filter state; no
  behavior change.
## 2026-12-02
- **Drill-in-Lichess PGN carries player names** — the puzzle export from a
  moment card was missing `White`/`Black` headers, so lichess showed "?"
  for both; now the game's players (fallback: "White"/"Black").
- **Time-class badges get colored icons** — every game badge now leads with
  a two-tone IconPark glyph so the time control reads at a glance: fire
  red = bullet, bolt amber = blitz, stopwatch blue = rapid, hourglass
  violet = classical, calendar green = daily. New
  `web/src/components/TimeClassBadge.tsx` (shared; `tcLabel` moved from
  GamesPage) used by the games list AND the game-page header
  (`/api/games/{id}/analysis` now returns `time_class`+`time_control`)
  AND on every time-class filter chip (Dashboard x3 + elo card, Games
  page) via `TimeClassIcon`.
  Dep: `@icon-park/react@1.4.2` (Apache-2.0, tree-shakeable, sideEffects:
  styles only).
- **App icon + title** — `web/public/favicon.svg` is a rook whose
  crenellations are rising stat bars (dark `#262626` rounded tile, white
  mark; pure rects so it stays crisp at 16px). Replaces the Vite
  lightning-bolt boilerplate; `index.html` title `web` → `chess-stats` +
  `theme-color` meta.
- **Drill board tints the opponent's last move** — the two squares of the
  move that produced the drill position are highlighted (chessground's
  `lastMove` highlight, yellow tint) so the threat you must answer is
  visible at a glance. Server: queue SQL adds
  `LEFT JOIN move pm ON pm.game_id=m.game_id AND pm.ply=m.ply-1` →
  `prev_uci` on every item (a bare FEN carries no move history — chess.js
  can't reconstruct it). Client: `Board` gained an optional `lastMove`
  prop (set only when provided — chessground's merge clears the key when
  present-but-false); DrillCard shows it only while armed (not
  result/busy) so after your drag the tint follows YOUR move, and redo
  brings the opponent highlight back. Verified end-to-end in WebKit
  (armed = prev squares, verdict = your squares, redo = prev squares) and
  `tests/test_drills.py` asserts `prev_uci` on every queue item. Follow-up:
  the library's yellow tint (rgba(155,199,0,.41)) washes out on dark
  squares, so the armed state is red instead — `.cg-wrap.opp-move` class
  (only present while the prop drives the highlight) + an index.css rule
  `rgba(217,68,53,.55)` (3-class specificity beats the library regardless
  of import order). Your own post-drag highlight stays yellow, so red =
  "what the opponent just did", yellow = "what you did".
- **Centered verdict buttons on the board** — after a grade, a small pill
  (redo + next drill/skip) floats at the board's centre: the cursor is
  already there after the drag, so no trip up to the card header. The
  header buttons stay too ("in case of"). Absolute overlay over the board
  wrapper (`pointer-events-none` layer, `auto` pill — the board itself
  stays clickable for a redo); disappears on redo/next. Verified in
  WebKit: overlay centred within ±4px of the board on both axes for miss
  ([redo|skip]) and hit ([redo|next drill]), overlay redo re-arms the
  board, overlay "next drill" advances the card). Follow-up: `z-20` on
  the overlay layer (chessground pieces sit at z-index 3–9 and were
  painting over the pill) and coloured buttons — amber redo
  (`var(--warning)`), green next-drill, `shadow-lg` on the pill.
- **Drill drop knock removed** — ordinary piece drops are now silent (user
  request). Kept: the game-end song (soft descending triad when your move
  ends the position) and the verdict chimes (rising = found it, falling =
  missed it). `sound.ts` splits them: `playGameOver()` + `playVerdict()`;
  toggle relabelled "🔊 sounds on/off".
- **Verdict chime + louder success cue** — the drop knock only said "a piece
  moved", so grading now fires its own sound (still `sound.ts`, still gated
  by the same toggle): rising major triad 523/659/784 Hz on a hit, one
  falling 330→233 Hz tone on a miss. And after a hit the "next drill" button
  grows (size lg) and turns solid green (`var(--success)`, applied inline —
  the default variant's `bg-clip-padding`+border out-specified Tailwind
  classes, and the dev-server CSS scan dropped the arbitrary-`!` utility).
  Verified by instrumenting `AudioContext.createOscillator` (both chimes'
  f0 values observed) and reading computed styles on the graded card.
- **Drills no longer flash the answer** — after a wrong move the engine's
  arrow and SAN stay hidden; the redo prompt asks you to find it yourself.
  An explicit "show answer" button (in the verdict row) reveals the
  translucent suggestion arrow + `engine: <SAN>` text on demand — and the
  prompt then says so ("Answer shown — redo it from memory…"). A redo
  resets the reveal: it is always a fresh hidden attempt. A hit still
  shows the arrow right away. `revealed` state in DrillCard gates
  `MarkedMove.bestFrom/bestTo` and the SAN span in `DrillsPage.tsx`.
- **Drill page layout: board-first** — the 7 stat cards up top became a slim
  left sidebar (`max-w-7xl`, `lg:grid-cols-[minmax(12rem,15rem)_1fr]`): streak
  + 14-day bars in one card, deck totals (due / never-drilled / one-ply /
  mastered / session / all-time / hits-misses) as tiny label:value rows in
  another. The drill board now owns the right column and fills its width,
  `min(100%, max(34rem, calc(100vh - 19rem)))`: never smaller than the old
  36rem card, and 544→776px on tall windows (measured at vh 768/1000/1080).
  On mobile the board renders first, stats below (`order-1/-2`),
  and the nav header wraps — verified no horizontal overflow at 320/390px.
- **Move sounds on the drill board** — `web/src/lib/sound.ts` synthesizes a
  soft two-tone knock on every drop (a heavier one on captures, a small
  descending triad when your move ends the game) — no audio files in the
  repo. Fires the instant the piece drops, not after grading; the
  AudioContext is primed on page mount so the first drag never stutters.
  "move sounds on/off" button at the page bottom; choice persists in
  localStorage (`chessstats.drills.sound`). The first take (bandpassed
  white-noise bursts, instant full gain) sounded like crackling and made
  the card jump — replaced with ramped sine tones + fixed-height status
  slot so verdict text never reflows the card mid-drill.
- **Drill card says your colour** — header chip "♟ you play black/white", and
  the board's `movable.color` is set to yours: opponent pieces no longer
  respond to drags at all (before: any piece lifted, verdict was guesswork).
  `MarkedMove.color` now typed as the registered brush-name union, so
  passing a hex is a compile error (advisor m02735).
- **Drill board crash fixed** — after grading a drill, the verdict arrow
  passed a hex colour where chessground expects a registered brush name;
  `syncDefs` threw mid-redraw and the NEXT drill's board was dead (pieces
  picked up but stuck on drop). Verdict value now used as the brush name.
- **Opening book** — `src/chessstats/book.py`: for every opening line with
  ≥5 of my games, the first 8 moves are rebuilt from what I ACTUALLY play
  (modal move per position; the majority branch keeps the line contiguous).
  If my modal move in a position is a labeled blunder/mistake in ≥50 % of
  my games there — visits counted ACROSS openings, transpositions share one
  cell (position reached ≥2 times) — and the engine's first choice differed,
  the entry becomes
  a FIX and recommends the engine's move instead. At a ply, the majority
  branch wins; a FIX only takes the slot on a visit tie (never displacing a
  bigger majority). Lines with a fix sort first, then worst compliance.
  `GET /dashboard/book`
  (account, months, min_games, time_class); card under opening-coach on the
  Dashboard: move chips, amber `played→instead` for fixes, compliance bar.
  No new tables — derived per request. `test_opening_book_shape`,
  `test_book_ply_tie_prefers_fix_but_not_over_majority`.
- **Depth-1 blindness, first** — the drill queue now puts one-ply-visible
  misses at the front of the never-drilled tier (57 % of this deck's best
  moves were `found_at_depth=1`: pure recognition gaps, not calculation):
  amber "one-ply miss" badge on the card, "one-ply misses" counter in the
  header, and a `one-ply misses/game` delta in the week-over-week card
  (`stats.week_over_week` + `drills.stats.depth1`, `GET /drills/stats`).
- **Error cascades card** — Dashboard: how often one of your errors is followed by
  another of YOUR errors within the next 2 of your moves (45 %) vs the same
  rate after a clean move (22 %) → ×2.05. Descriptive, not causal: blends
  tilt with positions genuinely getting sharper after a blunder.
  `stats.cascades`, `GET /dashboard/cascades?account&months&time_class`.
- **Complete-run filter everywhere** — every label-consuming metric
  (overview, trend, repertoire, error profile, turning points, skill axes,
  rating trend, week-over-week, cascades, opening coach, drill counts) now
  joins move_label only from each game's COMPLETE eval_run, so the planned
  SF-19.1 re-analysis (old labels stay by design) can't double-count
  anything. Guard test: `test_stale_eval_run_labels_do_not_double_counts`.
- **Rating leakage card** — Dashboard table: score vs standard Elo
  expectation per opponent band (rating-difference bands, so a rating climb
  doesn't smear history). Where points leak: you over-score "vs weaker"
  (+23.5) and under-score "vs much weaker" (−2.4). `stats.rating_leakage`,
  `GET /dashboard/rating-leakage` (label-free, no policy param).
- **Uppercase usernames fixed** — `ChessComAdapter` now builds its httpx
  client with `follow_redirects=True` (chess.com 301s `Mei` → `mei`; the
  sync jobs for such accounts died on `raise_for_status` at the 301).
- **Drill due-badge on the nav tab** — green count of scheduled-now
  positions (`/drills/stats.due`, 60 s poll, clears on tab entry).
- **Sync status strip on the games page** — new `GET /sync/status` reports
  the latest fetch job (auto or manual, when, `new_games` from the ingest
  cursor — 0 when no new archive months); red "sync failed" carries the
  job error on hover.
- **Filters survive a refresh** — games-page filters (time class, result,
  flag, analysis, debrief, seen, search) and dashboard view filters (time
  class, months window, elo class, skill axes) persist in localStorage
  (`usePersistentState`, `web/src/lib/store.ts`). Games "✕ clear" now also
  resets the time class; the Dashboard got a "✕ reset view" button, shown
  only when something differs from the defaults.
- **Drill streak** — `drill_day` per-day tally (graded attempts only, practice
  replays never count), consecutive-days counter with today-grace in
  `drills.streak()`, 🔥 card + 14-day bar chart on the Drills page.
- **Drill mode UX fixes** — board no longer resizes mid-verdict (fixed-width
  card); only legal moves possible (chessground `movable.dests` fed from
  chess.js, editor `free:true` removed); button flow skip → redo/next (hit) or
  redo/skip (miss); **redo = practice replay**: graded, shows verdict, but
  never moves the SRS schedule (`practice` flag drills.py/api/frontend).
- **Scheduled auto-sync** — daemon thread fetches your chess.com games while
  the server runs (Settings → Automatic sync: on/off, interval hours,
  account); now ENABLED for remylavergne, every 24 h.
- **Unseen-games view** — games you have not opened since import get a green
  NEW badge; unseen/opened filter chips + "N unseen" shortcut; opening a game
  records the visit (`game_visit`, `POST /games/{id}/visit`).
- **Week-over-week progress** — Dashboard card comparing this 7 days vs the
  previous 7: accuracy (both scales), errors/game, score %, games; colored
  deltas (`stats.week_over_week`, `GET /dashboard/progress`).
- **Opening-line coach** — Dashboard table: for your ≥5-game lines, how often
  you get wrong there, the move you *repeat* getting wrong, and the engine's
  instead-move (`stats.opening_coach`, `GET /dashboard/opening-coach`).
- **Drill mode** — spaced-repetition practice on your own blunders/mistakes:
  position from the game, you find the engine's move, Stockfish grades the
  verdict, Leitner SRS schedules the return (10 min → 1 d → 3 d → 7 d → 14 d →
  30 d = mastered); misses go back to 10 min. Drills tab, engine arrows,
  due/fresh/upcoming queue.
- **Lichess accuracy everywhere** — lila's exact accuracy formula
  (logistic win%, windowed stddev weighting, mean-of-means+harmonic) stored
  per game (`game_lichess_accuracy`, backfilled for all 525 games), shown in
  the viewer ("lichess: X%"), games list ("lich" badge + avg), dashboard
  overview/trend, repertoire; validated against lila's own test goldens.
  (Motivation: lichess said 91.9 vs our 70.8 on the same game — different
  yardstick, not a bug; chess.com's own 68.2 confirmed ours.)
- **Problem-badge alignment** — board coordinates moved onto the squares
  (`coordinatesOnSquares`), so "problem" letters sit inside their square on
  every board size.
- **Same-origin production serving** — FastAPI rewrites `/api/*` like vite's
  proxy and serves `web/dist` when built; `--host` flag on the API.
  (`StockfishPool` size + stockfish path now env-configurable:
  `CHESSSTATS_SF_WORKERS`, `CHESSSTATS_STOCKFISH`.)

## 2026-12-01
- **Docker image (parked)** — multi-stage Dockerfile (node build → python:3.12-
  slim + apt stockfish 17.1), docker-compose.yml with `./var` bind mount,
  .dockerignore, Makefile `docker`/`docker-up` targets. Built and end-to-end
  verified once; per user, docker is deferred to the end of the project.
- **Portfolio** — `portfolio/index.html` showcase page + 6-page PDF export.
