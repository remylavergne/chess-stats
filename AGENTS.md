# AGENTS.md — instructions for AI agents working on chess-stats

## Standing wishes (user, 2026-12-02)

- **Docker is deferred to the very end of the project.** The container work
  (Dockerfile/compose, verified once 2026-12-01) stands as done-but-parked:
  finish it later (compose up + embed_url → host.docker.internal). Do NOT
  propose, ask about, or touch docker-related things before then — the user
  runs the app through the Makefile dev flow.
- Keep the companion docs current: **CHANGELOG.md** (dated history of shipped
  features/fixes, newest first) and **FEATURES.md** (catalog of every feature
  available to the user, one short "what/why" entry each). Update both whenever
  something ships.

## Editing rules

- **Never touch code unrelated to the requested change.** Keep the diff
  scoped to the files/lines the task needs; incidental "improvements",
  reformatting or renames in unrelated code are off-limits. (User,
  2026-12-04, after a board-orientation regression found in code touched
  only for i18n.)

## Git rules

- **Never commit on your own.** Always ask the user first and show what would
  go in (files + what changed). The user commits to stay on top of every
  change. Staging/committing only on explicit approval.

## How the app runs (dev, canonical)

- API: `PYTHONPATH=src .venv/bin/python -m chessstats.api --db var/chessstats.db`
  (port 127.0.0.1:8000; `--host` exists for prod serving).
- Web: vite dev on :5173 proxying `/api` → API with the prefix stripped.
- The API can also serve `web/dist` same-origin (ApiPrefixMiddleware rewrites
  `/api/*`, StaticFiles mount when `web/dist` exists) — used by the container,
  but also handy for a single-port check after `npm run build`.
- DB: `var/chessstats.db` (SQLite, single source of truth; settings live in the
  `app_config` row and win over env).

## Verification conventions

- Full suite: `CHESSSTATS_EMBED_URL="" .venv/bin/python -m pytest tests/ -q`
  (~3-4 min). Targeted: the touched test file.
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
