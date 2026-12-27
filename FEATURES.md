# FEATURES

Catalog of everything the app does today, with the use case each one serves.
Dates refer to when it shipped (see CHANGELOG.md).

## Navigation badges — to acknowledge (2026-12-20)
- **Badges count what is new since your last visit** — the numbers beside
  drills, opponents and fair-play in the menu are acknowledged by opening
  the tab: they stay cleared across reloads and only come back when
  something new happens (a drill becomes due, an opponent account turns
  closed/gone, a new fair-play flag). *Use: the menu tells you what
  changed since you last looked, not a permanent total.*

## Theme, width & header layout (2026-12-13)
- **Light / dark / system theme** — the header theme control is a dropdown:
  light, dark, or system (follows the OS `prefers-color-scheme`, tracking live
  OS changes). The choice persists per browser; first launch follows the OS,
  and an inline bootstrap script applies it before first paint so a dark choice
  never flashes the light palette. *Use: set the theme once; it sticks and can
  follow the OS.*
- **One width for menu and content** — every page and the header share
  `max-w-6xl mx-auto`, so the nav menu lines up with the page content at every
  viewport. *Use: a steady, aligned layout on every page.*
- **Two-row header** — the brand, account switcher and theme control sit on
  the first row; the full navigation gets a second row beneath it, so nothing
  spills onto a stray line at awkward widths. *Use: a header that stays tidy
  on every screen.*
- **Header menus anchor to their button** — the theme and account dropdowns
  open anchored right under their trigger. *Use: header menus that always open
  where you expect.*

## Sync status & completion toast (2026-12-11)
- **Refresh you can walk away from** — the manual ↻ refresh and the
  server's auto-sync share one global tracker. While a job runs, a small
  fixed chip ("syncing games…" / "auto-sync running…") stays visible across
  every page, so you can navigate freely mid-refresh; when it lands, a
  bottom-right toast announces ✓ "N new games" (or ✗ the error),
  auto-dismisses, and clicking it takes you straight to the games list.
  The games-page refresh button is disabled while a sync runs and its old
  inline note is gone. *Use: start a refresh, keep browsing, get notified
  and one click from the result.*

## Global activity dock (2026-12-27)
- **Every slow action shows a bottom-right chip** — coach moments generation
  (`POST /games/{id}/moments`, live `done/total` progress from
  `coach_request.progress`), habit fitting, opponent checks, country flag
  fetches and subject checks are listed by `GET /api/activity/active` and
  appear as spinner chips in the same bottom-right dock as the sync chip;
  they survive navigation and reload, carry a progress bar when known, and
  raise a ✓/✗ toast once finished. Clicking a moments chip reopens the game,
  a job chip opens Settings. Blocking long calls (game debrief generate/redo,
  coach report, patterns report, opening explanation, storage sweep, backup,
  database move/create, account wipe, reference purge) also surface there
  through `useActivity().run()`, even if you switch tab while they run.
  Game chat questions and the Settings model connection test use the same
  dock (and the reference-sample chip lights up at once when the build
  starts). A header bell lists running work and the recent event history (finished
  syncs, reference builds, coach moment requests, jobs and this session's
  local actions) with an unseen badge; each chip, toast and bell row links
  back to the game detail, tab or settings section it belongs to — e.g.
  « le coach écrit le commentaire de la partie 670 » brings you straight
  back to game 670 from anywhere.
  *Use: start a long action and leave the page without losing sight of it.*

## Profiles — create first, link handles later (2026-12-11)
- **Name-only profile creation** — the login screen creates a profile
  from a name alone (`POST /api/profiles`); a wizard then offers to link
  chess.com / lichess handles, skippable (link later in Settings → This
  account). The profile name is the identity: login picker, header
  switcher, `/accounts` `display_name` and the danger-zone confirmation
  all use it; Settings renames it (`PATCH /api/sessions/{id}`,
  case-insensitive uniqueness, never a linked handle). A handle-less
  profile shows a "no handle linked yet" banner with a Settings shortcut.
  *Use: start using the app before committing to a handle; several
  profiles can share one server.*

## Danger zone — delete one account (2026-12-11)
- **Per-account wipe** — Settings → Danger zone erases everything
  belonging to the displayed account: every game its session played, all
  derived rows (moves, labels, drills, coach texts, chats, visits,
  favourites, accuracy), its habit coach, reports and the rating history
  of all its handles (type the username to arm; refused while a sync
  runs). Other accounts are untouched and the login stays (↻ re-sync can
  rebuild it); the account's settings go only when ticked. *Use: delete
  one account's history without touching the others.*

## Auto-coach — bulk-import guard (2026-12-11)
- **LLM debriefs scoped to the N most recent new games** — every sync
  engine-analyzes all new games (free, local), but the AI coach (debrief +
  moment explanations) only pays for the `auto_coach_last_n` newest new
  games per sync (default 20, 0 = off; Settings → Automatic sync). A
  first import of thousands of games never queues thousands of debriefs;
  statistics, journey and drills cover everything regardless. The
  endpoint is probed once before the queue starts — unreachable means the
  sync stays complete and the queue is skipped (the ↻ note says why); a
  circuit breaker stops the queue after 3 consecutive failures. Older
  games keep the per-game Debrief button in the viewer. *Use: import your
  whole history without burning an evening of GPU time.*

## Look & feel — Claymorphism (2026-12-10)
- **App-wide visual language** — violet primary on a soft clay canvas,
  Plus Jakarta Sans (+ Roboto Mono for code/ECO tables), sharp 6 px
  corners, and a thick soft offset "clay" shadow on every card and button.
  Full spec lives in `DESIGN.md` at the repo root; the dark palette is live
  through the header theme switch (light / dark / system — 2026-12-13).
  *Use: a friendlier, more colourful app.*
- **Favicon + logo mark** (2026-12-23) — the kiwen-suwi knight (neverRare,
  CC BY 4.0) on a paper tile with a hairline ring, switching to an ink
  tile + white knight under `prefers-color-scheme: dark`: web favicon
  (SVG), apple-touch-icon (180 px PNG, full-bleed paper), in-app brand
  (header + login card) and landing brand/hero all share the single
  `favicon.svg` asset. *Use: recognisable identity at any size, tab bar
  to home screen.*

## Landing page — GitHub Pages (2026-12-10)
- **Public one-page showcase** — `landing/index.html`, deployed by
  `.github/workflows/pages.yml` to `https://remylavergne.github.io/chess-stats/`
  on every push touching `landing/**`: exact clay theme (tokens verbatim
  from the app), bundled Plus Jakarta Sans / Roboto Mono (no external
  requests; the claim is "your games stay local" — the coach can point at a
  remote LLM endpoint), auto-dark via `prefers-color-scheme`. Hero =
  scattered postcard collage — five tilted live crops of the app (board,
  eval chart, moment card, radar, streak; `landing/assets/frag-*.png`) —
  then feature cards with fresh, non-duplicated screenshots (game list,
  moment card with clock + coach explanation, drill position, mistake
  cluster, accuracy chart), a full-width subject-check strip (dialog +
  Lichess Elo-band pool copy), the animated mauve fair-play accent band,
  the local-first band and a "Run it locally" quickstart block
  (`make setup` / `make dev`); ~30 lines of progressive-enhancement JS
  (scroll-reveal + parallax — content fully visible without it), zero
  build step.
  The Pages site is created by the workflow itself (configure-pages
  `enablement: true`) — no manual Settings toggle needed.
  *Use: show the project without running it.*

## Language — français / English (2026-12-04)
- **One FR/EN switch, UI + coach** — Settings picks the interface language
  per account; every label, table, badge and "how to read this" panel
  follows it, as do all coach texts generated afterwards (debrief, moment
  explanations, coach and patterns reports). Coach texts are cached per
  language — each language keeps its own copy, nothing is lost when you
  switch. Dates and numbers use the matching locale; the coach chat answers
  in the language you write in. *Use: review your games entirely in French.*

## Install scripts — one-click for non-technical users (2026-12-05)
- **macOS/Linux script** (`scripts/one-click-install.sh`) — brew/apt install Python≥3.12, Node, Stockfish; uv install via `curl -L https://astral.sh/uv/install.sh|sh`; `.venv` + deps (`uv pip install -e ".[api,dev]`); npm install + build (`cd web && npm install && npm run build`); app on :8000 (`PYTHONPATH=src .venv/bin/python -m chessstats.api --db var/chessstats.db --port 8000 --host 127.0.0.1`); coach disabled (embed URL empty, no LLM endpoint). *Use: run the app without terminal knowledge.*
- **Windows script** (`scripts/one-click-install.ps1`) — winget install Python.Python.3.12, NodeJS.NodeJS.LTS, stockfish; uv via PowerShell script; same venv/deps/npm-build/app path as Linux/macOS. *Use: run the app on Windows.*

## Mobile portrait (2026-12-04)
- **Whole app on a phone** — burger menu beside the brand (2026-12-10 rework:
  the old 9-column bottom tab bar is gone): one clay dropdown, every section
  a lucide icon + full label, drill and opponent badges on the right, an
  emerald dot on the burger when either needs attention; closes on pick,
  backdrop tap or Escape. Filter labels stack above their options at phone
  width. Moment dots keep a finger-sized hit area on the eval chart, and the
  wide tables keep their swipe hints. *Use: the whole app on the go, no
  zooming.*

## Reading the data (2026-12-03)
- **"how to read this" panels** — every data surface (games list, game page:
  eval chart, accuracy cards, move-quality/phase tables, moments, debrief;
  dashboard charts and tables; drills; patterns; coach) has a collapsible
  panel spelling out where each number comes from, what it counts, and the
  thresholds behind it (label bands, clock buckets, phase piece counts, the
  SRS ladder…). Open/closed state is remembered per panel. *Use: never guess
  what a metric means — the definition is one click under it.*

## Accounts — several libraries, one app (2026-12-03)
- **Login picker** — the login screen lists every library that exists on the
  server (name + game count); tap one to enter it, or use "add another
  username…" to start a new one. *Use: open the app in any browser without
  retyping or risking someone else's data — nothing is overwritten.*
- **Header switcher** — the current account is a dropdown in the header:
  jump instantly to another library (games, dashboard, drills, coach all
  re-scope), or step to the login to add someone new. Each username's games,
  favorites, visits, drills, debriefs and reports stay fully separate.
  *Use: family members or second accounts share one server, one DB.*
  Note: auto-sync follows the single `sync_account` in Settings; a newly
  added library gets its games with a manual ↻ refresh first.
- **Linked sessions: chess.com + lichess, one library** (2026-12-04) — a
  session can hold a chess.com handle AND a lichess handle (link one from
  the header dropdown — the handle is validated against lichess first).
  The switcher and login picker show each handle with its site logo
  (green pawn = chess.com, knight = lichess) and that site's game count.
  Both open the same combined library; every stat, drill and report counts
  both sites. Settings' sync username accepts either handle — one name
  syncs the whole session. *Use: your games live on both sites; see one
  true picture instead of two half ones.*
- **Account switcher dropdown — tidy and aligned** (2026-12-13) — the header
  account button no longer pops a tooltip on hover (it duplicated the dropdown
  that opens on click). In the menu each account stacks its name over one row
  per linked platform — site icon, handle, game count — so the chess.com and
  lichess counts line up in one column, and the menu is roomier (288 px) so
  nothing feels cramped. *Use: switch accounts on a click; read each site's
  game count at a glance.*
- **Selected account highlighted, not ticked** (2026-12-13) — the account
  switcher no longer marks the active account with a checkmark; it keeps a soft
  neutral highlight on it (a grey wash in the light theme, a deeper grey in
  dark) so the signed-in account is obvious the moment the menu opens. The
  highlight never washes out the text — name, handles and counts stay in the
  foreground colour, readable in both themes. *Use: see which account you're
  in at a glance.*
- **Lichess import** (2026-12-04) — linked lichess games stream in on every
  ↻ refresh (incremental, dedup) and go through the full pipeline: labels,
  debriefs, drills, patterns, both accuracy scales. Variant games
  (3check/atomic/…) are flagged not-replayable like chess.com 960; fairy
  "From Position" games the engine can't touch are skipped, never wedged.

## Games page — your library
- **Time-class icon badges** (2026-12-02) — every game badge (list + game
  header) AND every time-class filter chip leads with a colored icon:
  🔥 bullet, ⚡ blitz, ⏱ rapid, ⏳ classical, 📅 daily.
  *Use: sort the room by speed without reading text.*
- **Game list** — every imported game: result dot + label, opponent + rating
  as the hero line, opening ECO/name, clock, a big accuracy stat (with lich
  figure and tinted `??`/`?!` chips below it), 🧠 debrief / ✦ coached-moments
  chips. *Use: find a game, see at a glance how it went.*
- **My game number `#N`** — 1 = your first game ever, counted in
  chronological order over your own games (chess.com + lichess merged).
  Shown next to the date on every game card, as `Game #N` in the game
  page title, `game #N` in the share-card PNG footer (and download
  names), "Open game #N" in the opening coach, and the habit / drill /
  fair-play fallbacks. Unlike the internal `game.id` (which also counts
  the Lichess reference sample and subject-check games), it tells you
  how many games you have played. *Use: know your game count at a glance.*
- **NEW badge + unseen filter** (2026-12-02) — games imported but never opened
  by you get a green `new`; chips filter all/unseen/opened, the stats strip
  shows a clickable "N unseen". *Use: after the nightly auto-sync, see exactly
  what's fresh since your last visit.*
- **"Mark all as seen"** (2026-12-09) — a button beside the "N unseen" badge
  that marks every game the account owns as opened in one click — a clean
  unseen baseline when you want to start tracking fresh. Idempotent; keeps
  first-opened timestamps. *Use: reset the unseen counter in one click.*
- **★ favorites** (2026-12-03) — star any game from its list card or the game
  page header; amber star = faved. A `fav` chip filters the list to starred
  games and a clickable "N faved" counter sits in the stats strip. Per-account,
  stored in `game_favorite`; survives refresh and restart. *Use: keep your
  classic wins and the games your coach keeps mentioning one click away.*
- **Logo easter egg** — click the chess-stats knight 5 times in a row
  (app header, login card, or the landing page logo): it pops, spins twice
  and lands back in place. *Use: just for fun — the streak resets if you
  pause.*
- **Filtering** — by time class, result, type (all / rated / unrated),
  flagged-for-fair-play, analyzed vs pending, debriefed, seen, favorites,
  site (all / chess.com / lichess); search box; pagination; "✕ clear" resets
  all. All filters survive a page refresh; unrated games carry an UNRATED
  tag on their card (they are ingested + analyzed like any other game, a
  NULL rated flag counts as unrated). *Use: "show me my unanalyzed blitz
  losses" — tomorrow they're still set.*
- **Fair-play suspicion dot** (2026-12-07; Elo-banded + bot-aware 2026-12-09;
  daily-clock fix 2026-12-10; bot-shape signals, rating plausibility and a
  loose pass 2026-12-11) —
  each analyzed game's opponent is scored against comparable opponents — your
  own reference pool banded to ±300 Elo around them (a too-thin band skips
  the band-relative signals rather than falling back to the global pool,
  which is low-Elo-dominated and would inflate mid/high-rated opponents):
  accuracy tail, engine-perfect rate, Maia-3 agreement at rating (share of
  contested moves equal to Maia-3's top-1 move for the player's rating — a
  human-move model; catches "move at your rating" helpers like ATLAS's blue
  arrow — needs the Maia-3 prediction cache, see `docs/fairplay.md`),
  metronome clock
  (per-move TIME SPENT — chess.com only ships the remaining clock, so spend
  is derived; daily games have no running clock, so their spend is the raw
  elapsed time), fast perfect-move bursts and the two bot-shape signals gated
  on engine-level quality (p95+ of the reference): thinking time vs
  position difficulty — a humanized auto-bot's delays ignore how hard the
  position is, the one rating-neutral signal (kept on the whole pool) — and
  imperfections still inside the engine's top-3 lines (MultiPV-style
  « human-like » picks). Every rating-sensitive signal is banded: clock
  flatness, bursts and engine-line share drift with rating in real data
  (see `docs/fairplay.md`), so a 1000 is compared with 1000s and a 2200 with
  2200s (per-signal fallback to the whole pool when a band array is thinner
  than 40 slots) — plus an absolute rating-plausibility anchor: a sub-600
  opponent whose accuracy or perfect-rate tops the 99th percentile of the
  thick sub-500 pool plays beyond what that rating produces, even when their
  own band is too thin to judge. Every move signal
  counts only contested positions (win chance 0.1-0.9): in a dead ending —
  lost or won — any quiet move is "engine-perfect", so shuffles there are
  noise. Known bots (lichess AI) never trip the clock signal. Non-clear
  verdicts need real quality evidence (accuracy, perfect rate, Maia agreement
  or rating plausibility; strict 2 points, loose 3) — isolated clock or burst
  outliers stay clear. A strict pass drives the colored dot + tooltip ("no
  flags" … "highly suspicious"); a loose pass (lower percentiles, lower gate,
  higher quality bar) runs beside it on the same pool and adds a discreet
  secondary dot when its verdict differs, the tooltip detailing both. The game page lists every signal with its percentile, shows
  the same scale on your own side (false-positive calibration) and renders a
  side-by-side **fair-play breakdown** under the eval chart: both players'
  values, percentiles, verdicts, a generated plain-language verdict
  explanation, loose-pass difference, ±300 Elo reference band and glossary.
  It is a suspicion signal, never an accusation. *Use: spot which opponents'
  play deserved a second look and understand exactly why.*
- **Repeat suspects** (2026-12-09) — the games page aggregates the fair-play
  dot across games: opponents flagged (watch or worse) in at least two of
  your analyzed games surface in a "repeat suspects" strip, worst-level
  first (site, handle, level dot, flagged/total count); click one to filter
  the list to their games. Grouped on the site handle; platform bots and
  anonymous opponents are excluded. *Use: catch the player who keeps
  triggering, not just the single game.*
- **Fair-play page** (2026-12-11) — a dedicated tab (shield icon, badge =
  suspicious-or-worse opponent count) that makes the suspicion system
  legible to a non-expert: an always-visible honest intro ("heuristics,
  not proof — a player is only flagged when several signals combine"), a
  collapsible glossary explaining each of the eight signals in plain
  words, the analyzed-game level distribution, the flagged games (date,
  opponent, rating, the signals that fired as chips — click to open the
  game) and the repeat suspects, expandable to their games. One batch
  endpoint `/fairplay/flagged` computes it all in a single reference pass —
  memoized per policy, so it answers instantly after the first hit and stays
  instant as the library grows (the pass re-runs only when new games are
  analyzed or an account is wiped).
  *Use: understand in plain words why an opponent was flagged.*
- **Subject check — fetch & judge a player's last 20 games** (2026-12-14) —
  a shield button next to an opponent's name (game page player card, fair-play
  page flagged rows and repeat suspects) opens an overlay that fetches that
  player's most recent games from their public chess.com / lichess profile
  (lichess: one export request; chess.com: recent monthly archives), ingests
  them under the session in *subject mode* (nothing attaches to your self
  stats), engine-analyzes them with the same Stockfish pipeline, and reports
  the aggregation the public cheat detectors use: per-game fair-play verdicts
  scored against the subject's ±300 Elo rating band, the flag rate vs the
  library's own base rate with an honest "expected by chance" count, standout
  games beyond the band's top-5% quality tail (the burst signal the sample
  mean would dilute), per-game accuracy consistency (one-way signal: humans
  vary, assistance is steady), and a 120-counted-decisions guard — below it
  the report says "insufficient data" instead of concluding. Counted
  decisions are contested, non-forced, in-play moves past the opening book
  (the games' book-exit ply). One check runs at a time: the check keeps
  running when the dialog closes (a spinner replaces the shield on the
  player's row/card until it ends); reopening the same shield re-attaches
  to the running job, while starting another player cancels the previous
  check and launches the new one; a Stop button in the dialog aborts the
  running check (work already analyzed stays cached); when a background
  check finishes after the dialog was closed, a green dot on the shield
  marks the unseen report until opened. The report is a pure
  read over the DB, recomputed on demand. *Use: when one game flags an
  opponent, check whether their whole recent play does — without touching
  your own stats.*
- **Reference pool — Lichess sample per Elo band** (2026-12-14, 500/band
  and first-launch prompt 2026-12-24) — the fair-play percentiles are
  computed against a representative human baseline: alongside your own
  analyzed games, the database carries a sample of the public Lichess
  games dump (CC0) — 500 games per 200-Elo
  band from 400 up (top band 2400+), real-time rated only (blitz/rapid;
  bullet and daily excluded), time-class balanced (and rating bands prefer
  same-cadence peers when enough exist), bots / custom-start / short (<30
  plies) / large rating-gap (>400 Elo) games skipped, uniform hash-ordered
  pick with ≤5 games per player. Reference games are marked `is_reference` (never
  attached to your profile, never shown in your lists or stats) and
  engine-analyzed with the same standard pass; the fair-play page shows
  the pool per band and how much came from the sample. Proposed on first
  launch (one-click background build, or Later remembered in settings),
  and buildable/updateable any time from Settings → Reference pool; a
  sample older than 45 days or built below 500/band is flagged and prompts
  for an update. Built on demand with `python -m chessstats.reference`
  (a few hundred MB of one monthly dump, then Stockfish), cached and
  resumable; a band that cannot be filled is topped up from the other time
  class. After the additive 2026-12-27 rebuild the pool holds 10 080
  analyzed games — 9 372 reference games / 18 744 reference sides,
  ≈1 700–1 900 sides per band from 600 up — and the fair-play page's
  self-check shows 1.4 % of reference sides would be flagged. While the
  build runs, a global bottom-right chip shows its
  percentage (or the current step before batches) on every screen,
  survives reload/navigation and clicks through to Settings → Reference
  pool; completion or failure raises a toast. Workers default to every
  logical CPU (`CHESSSTATS_SF_WORKERS` overrides).
  The ±300 Elo rating band is recomputed per game, so a player's
  rating evolution is followed without rebuilding. Removing the sample again:
  `python -m chessstats.reference --purge` (or the Settings card, which
  shows the split and a two-step Remove button) drops only
  `is_reference=1` games/moves/labels/payloads and the positions/evals no
  remaining move uses — self games untouched. Lichess ratings start at
  400, so the 0–399 band is always library-only. *Use: rating bands above
  your own Elo range now have real peer data — fair-play verdicts and
  subject checks compare an opponent with real humans at their rating.*
- **Opponent account watch** (2026-12-07) — the accounts of everyone you
  have played are checked on their site (polite: one request per handle)
  and recorded: open, closed (banned or hand-closed — chess.com labels
  it), gone (deleted — the handle 404s), unknown (a network failure,
  never counted as closed). Tracking anchors on the site's account id,
  not the handle, so a rename never judges or flips the wrong account:
  on lichess the lookup itself goes by id (rename-proof); on chess.com a
  handle that now resolves to a different account leaves the original's
  last known status standing. Off by default: Settings turns the
  periodic sweep on (interval 1–720 h, weekly by default) and can run it
  on demand; the games page badges closed/gone opponents and filters by
  them, and the game page header carries the badge. The **Opponents tab**
  (2026-12-07) reports every closed or gone account you actually played:
  when it turned bad, your score against it, every game you played —
  opening the game in-app and a ↗ link to the original on
  chess.com/lichess. Neither site publishes a "flagged as cheater" state
  — this is the detectable part. *Use: see whether a suspicious
  opponent's account later closed, and find the games against them.*
- **Opponent country flags** (2026-12-17; auto-refresh 2026-12-23) — every
  opponent's flag (ISO-2 country read from the site profile: chess.com
  country URL, lichess profile.flag) shows next to their name on game
  cards, the game page player card, the Opponents report and the game
  **share card PNG**. Bundled SVG flags (flag-icons) so Windows sees real
  flags, not emoji letters; codes with no flag (XG Galicia, XX
  International) get a tiny text badge. A sync now reads the country of
  every new opponent in the background (polite, one request per handle);
  Settings → Opponent accounts → **Fetch flags** still backfills anything
  missed, and the account sweep stores it for free. *Use: see where your
  opponents play from at a glance.*
- **Countries met** (2026-12-17) — a Journey card listing the countries
  you played most (flag + localized name + games, top 12, sorted by games
  played), with the count of games against opponents whose profile has no
  country. *Use: see which chess nations you actually face.*
- **Site logo** (2026-12-04) — every game card and the game page header show
  where the game came from: green pawn = chess.com, knight = lichess. The
  site filter chips carry the same logos (2026-12-06). *Use: know a game's
  platform without opening it.*
- **Sync status strip** (2026-12-02) — under the stats: when the last sync ran
  (manual or automatic), how many games it added, or a red "sync failed"
  (hover = the error). *Use: see the nightly pull happened without digging
  through Settings.*
- **"lich" badge + avg lich** (2026-12-02) — lichess-scale accuracy per game
  and on average. *Use: numbers comparable with lichess' own study page.*
- **Shared UI language** (2026-12-03) — one look on every screen: segmented
  pill pickers for all filter groups (speed, window, class), tinted soft chips
  for statuses/errors, rounded cards with hover lift everywhere (game cards,
  turning points, pattern samples). *Use: filters feel the same wherever you
  are.*

## Game viewer — deep review of one game
- **Game date in the header** (2026-12-10) — the detail header shows when
  the game was played (short locale date; full date + time on hover).
  PGN imports without a date show nothing. *Use: tell games apart by
  when you played them without opening the list.*
- **Move-by-move analysis** — every ply labeled (brilliant → blunder) with
  win-chance bar, engine best-move arrows, clock per move. *Use: replay the
  game and see where and why it was decided.*
- **Move-quality summary** (2026-12-03) — per-class rows with badge icons,
  a White-vs-Black split bar, and counts you click to mark that side's
  first move of the class on the eval chart. *Use: see who out-played whom
  per class, then jump straight to where it started.*
- **Problem badges** — "problem" letters pinned on the board squares where
  your errors happened, jumping between moments.
- **Eval chart, share-card style** (2026-12-06) — the game-page chart matches
  the share card: light surface, horizontal grid only, and the bottom axis
  counts moves, not plies. The round badge icons now follow chess.com too:
  brilliant = `!!`, best = star. *Use: one look, same chart everywhere.*
- **AI debrief + coached moments** — per-game narrative and per-moment
  explanations from the local LLM. Clicking a moment dot on the eval chart
  scrolls to that moment's card and flashes it pale green so you see
  exactly which explanation was targeted. The list holds your own moments
  plus your opponent's brilliants — the opponent's errors stay only as
  dots on the chart (ask the coach about one in the chat). Only the 12
  costliest errors get a card (brilliants always do); two of your own
  errors within 2 plies collapse
  into one episode — one card, one explanation for the sequence, the
  absorbed plies shown as `+N` in the header. *Use: prose "what was the
  idea here".*
- **Clickable ply references in the coach prose** (2026-12-20) — every
  "ply N" / "plies 41, 63 and 83" in the debrief, moment explanations
  and coach chat is a small chip: click it and a position overlay shows
  the board before that move (your side at the bottom), the played move
  in its label colour with the engine's best move as a green arrow, the
  label, win chance before → after, remaining clock and the engine line
  in SAN. Two shortcuts inside: "Analyze on Lichess ↗" (opens the exact
  position in lichess analysis) and "Show on chart" (jumps to the eval
  chart with that ply highlighted). References to plies not in the game
  stay plain text. Hovering a chip with the mouse briefly shows a
  miniature board (position + arrow + SAN + loss %) so you can scan
  the game's turning points without leaving the text; click still opens
  the full overlay. *Use: a beginner can finally see where "ply 19, d4"
  happened instead of guessing.*
- **Ask the coach (chat)** (2026-12-04) — a conversation about the game on
  its page, scoped to whatever move you're looking at (the moment dot /
  table jump you last clicked rides along with every question). The model
  only sees the app's final facts — labels, win chances, engine lines —
  plus your global file: profile stats, error profile, your record in this
  opening, habit clusters and past costliest decisions, so answers can
  cite the pattern you repeat across games. One thread per game, persisted
  server-side (each turn remembers its ply); reload keeps it, "clear
  thread" resets. Quick chips offer the obvious questions about the
  focused move. Every moment card also carries an "Ask the coach" button
  (next to the "Drill in Lichess" button, or next to "Coach this game's
  moments" when no explanation exists yet): it focuses that ply, jumps to
  the chat with "why was this move a {label}?" prefilled. *Use: "why was
  this a blunder — and is it the same mistake I always make?"*
- **Drill in Lichess** (2026-12-02; engine line restored 2026-12-08) —
  every moment card's "Drill in Lichess" button imports the exact position
  (before the mistake) plus the engine's best reply — up to 4 moves,
  readable SAN, the game's own numbering — through lichess' native
  prefilled import page (one click on "Import game"; no browser
  extension), with both players' names and ratings in the headers. Imports
  render White-at-bottom: flip with space/⟲ when the account played Black.
  The bare position URL (side to move at the bottom, zero clicks) stays as
  the fallback when no legal line parses; the engine line is also shown as
  text on the card. *Use: replay the whole line you missed, move by move,
  against the lichess engine.*
- **Remaining clock on every moment** (2026-12-15) — each significant
  moment shows the mover's remaining clock next to the win-chance numbers
  (`⏱ 8:36 left`; a warning badge under 30 s), so time pressure is
  visible when judging a mistake. A floating ↑ button (back to top)
  appears once the page is scrolled past 600 px. *Use: see whether a
  drop in play happened on the clock, and get back to the header fast.*
- **Continue game in Lichess** (2026-12-08) — second button on the moment
  cards: lichess imports the position at the moment plus the moves
  actually played from there to the end of the game (real SAN, game
  numbering, real result, names and ratings). The drill carries the
  engine's best line; this carries the real game, so a mistake can be
  analyzed in its real context. *Use: replay what really happened after
  the error, then compare with the drill's best line.*
- **Both accuracy scales** (2026-12-02) — chess.com-style and lichess-style
  for each side on the same game. *Use: settle the "why does lichess say 91"
  question with one glance.*
- **Opponent profile links** — jump to chess.com/lichess profile.
- **PGN export** (2026-12-07) — "PGN ↓" saves the game as a standard PGN
  file (`chessstats-game-<id>.pgn`) with the full header block (site, date,
  time control, rated/casual, ECO/opening, result), and "copy PGN" puts the
  same text on the clipboard. Importable on chess.com and lichess.
  *Use: keep or share the raw game, not just the picture.*
- **Analyze on Lichess** (2026-12-08) — the game header's "Analyze on
  Lichess ↗" opens lichess.org/paste prefilled with the whole game
  (native `?pgn=`; the old `#cc2l=` fragment needed the chess-to-lichess
  browser extension and is gone): one click on "Import game" for the full
  replay with engine analysis. *Use: one click from the game page to
  lichess' board.*
- **Share card** (2026-12-05) — a "Share card" button in the game header
  draws a light 1080×724 social image of the game (@2× → 2160×1448 px):
  site (logo + name), date, time class (with the app's time-class icon),
  both players with their site logo, ratings and the score, the
  opening (full name, wrapped), moves, both accuracy scales, the six
  move-quality counts (best → blunder) per side, the per-phase grades,
  and the full eval graph — the same smooth curve, phase bands and
  per-move quality ticks as the chart on the game page. Download as PNG
  or JPG. The card follows the app language (FR labels when the app
  speaks French). *Use: post the game to a group chat.*

## Dashboard — the numbers
- **Overview stats** — games, score, accuracy (both scales), errors/game.
- **Rating per platform** (2026-12-10) — the rating chess.com and lichess
  each publish for you today: the most-played time class per platform,
  live-fetched from their public APIs and cached 6 h (a failed fetch shows
  the last known value). *Use: your real current Elo per platform, side by
  side with the app's own Elo model below.*
- **This week vs last** (2026-12-02) — colored deltas for accuracy, lichess
  accuracy, errors/game, one-ply misses/game, score, games, with the exact
  windows compared.
  *Use: "am I actually improving?" without squinting at trend lines.*
- **Error cascades — my errors cluster** (2026-12-02) — % of your errors followed
  by another of your errors within your next 2 moves, vs the same rate after a
  clean move (45 % vs 22 % → ×2). Descriptive: partly tilt, partly the position
  getting sharper — either way, the move after an error is where to slow down.
- **Rating leakage** (2026-12-02) — score vs standard Elo expectation per
  opponent band (rating *gap*, so a rating climb doesn't smear history).
  *Use: see whether points leak to games you should convert.*
- **Rating** — posted rating vs the app's own Elo model ("real elo" trend).
- **Accuracy — chess.com posted vs our accuracy** (2026-12-22) — monthly
  mean of the accuracy chess.com itself published (`source_extra.accuracies`,
  present on ~half the games) against our chess.com-style formula on the
  same matched games; header shows `posted − ours` and the matched count.
  *Use: check our scorer against the site's own — it hugs it (≈ −1.9 pts
  on average). Only chess.com publishes per-game accuracy; lichess' API
  gives none, so the lichess-style number stays our local lila recompute.*
- **Accuracy by platform** (2026-12-22) — monthly mean accuracy split by
  the site each game was played on (chess.com vs lichess), same formula
  on both sides. *Use: see whether you play better on one platform.*
- **Skill profile + monthly skill trend** — per-axis (openings, tactics-ish
  error types…) radar/axes and month-over-month movement.
- **Accuracy over time** + **move-quality distribution** + **error rate under
  clock pressure** + **big errors by game phase** + **avg win-chance loss
  across the game**. *Use: diagnose WHEN errors happen (time trouble,
  endgame…).*
- **Turning points** — your costliest single moves across games.
- **Repertoire** — as played: white/black openings, counts, both accuracies.
- **Opening coach** (2026-12-02, visual 2026-12-20) — for lines you've
  played ≥5 times: % of games you err in, the move you *repeat* getting
  wrong, the engine's instead-move, avg cost. Hover the repeated move
  to see the position before it (played move + engine arrow); click it
  for the full board, the moves leading there and the engine line, with
  a shortcut to the example game. The opening name opens its page in
  the opening book. *Use: fix the one recurring mistake per opening.*
- **Opening book / library** (2026-12-20) — a dedicated "openings" tab
  listing every opening you've played (games, score, go-wrong %, your
  repeated move with a board thumbnail). Open one to step through the
  line on a board — book theory (lichess openings) and your own game up
  to the mistake — see the repeated error with its position, ask the
  coach to explain the opening (ideas + why your move is wrong, cached),
  and write your own documentation note that stays with the opening.
  Recent games in the line are one click away. *Use: understand an
  opening visually instead of decoding notation; build your own
  documented repertoire.*
- **Opening book — what I actually play** (2026-12-02) — your first 8 moves
  rebuilt per line from your own games (modal move per position), lines with
  a fix first, then worst compliance. Where a position you reached at least
  twice — counted across ALL your openings, transpositions share one cell —
  is played the same way in over half those games and that move is a
  blunder/mistake, the entry flips to the engine's move (amber
  `played→instead`). *Use: memorize the moves you already own — and repair
  the holes before studying new lines.*
- **Time-class filter** (bullet/blitz/rapid/all) across the page, plus
  months-window and elo-class selectors — all persist across refreshes, with
  a "✕ reset view" button back to defaults. (2026-12-02)

## Journey — your chess life in numbers (2026-12-10)
A lighthearted "how much chess have I actually played" tab over your
real-time games. Daily (correspondence) games span weeks and would distort
every number, so they're excluded everywhere.
- **Time on the board** — total wall-clock game spans (start→end). A real-time
  game left open for more than 24 h isn't a play session, so it's dropped from
  the sum and counted on the page ("2 games spanning days are excluded") — the
  difference between 218.6 h and the misleading 391.5 h. *Use: know your real
  board time.*
- **Record + streaks** — wins / draws / losses (plus games with no result),
  win rate, and your longest win and loss streaks.
- **Peak rating · favourite openings · when you play** — top rating across
  your games, your top-5 openings by games played, and your most active
  weekday + hour (UTC).
- **By the numbers** — a bento grid over your moves: a hero tile with your
  total moves played (≈ per game), then captures, checks, castles and
  promotions — each tile carries its own "1 every N moves" rate and a
   share bar. *Use: a fun snapshot of your chess journey.*
- **Countries met** (2026-12-17) — top countries you faced by games played
  (flag + name + games, sorted by games; unknown-country games counted
  separately). *Use: see the map of your opponents.*

## Deep analysis — the engine's full verdict (2026-12-09)
A dedicated "Analyse" tab: one pre-computed aggregate over your whole
analyzed library (loads in under a second — no per-request engine work). A
month window (all / 1 / 3 / 6 months) and time-class filter at the top
scope the analysis.
- **Summary strip** — average win chance, material at close (pawns ahead /
  behind), engine agreement, and recent form at a glance.
- **Material by phase** — average material balance in pawns for opening ·
  middlegame · endgame, and your worst drops.
- **Move quality** — your moves labeled by the engine, the share that played
  its top choice, the gap to the second-best, and what a blunder costs.
- **Eval profile** — win-probability clarity: clear positions, balanced
  scrambles, chokes, comebacks, and volatility.
- **Where errors concentrate** — blunders, mistakes, inaccuracies by phase.
- **Decisive moments** — the swings that decided your games; click one to
  open it and watch its move-by-move eval curve.
- **Top openings** — the lines you play most and how often you reach them.
- **Recent form** — your trend line and direction over the last 30 / 90 /
  180 days.

## Drills — spaced repetition on YOUR mistakes (2026-12-02)
- **Deck** — your own blunders/mistakes whose engine-best move is known
  (2500+ positions): the exact position from the game, you play the best
  move, Stockfish grades the attempt, and a Leitner schedule returns each
  position after 10 min → 1 d → 3 d → 7 d → 14 d → 30 d (mastered); misses
  restart at 10 min. Queue shows due / never-drilled / upcoming — and
  **one-ply misses first** (2026-12-02): spots where the engine's move was a
  one-ply sight you simply didn't see (57 % of the deck, amber "one-ply
  miss" badge + header counter) go to the front of the never-drilled tier —
  highest-ROI reps. *Use: fix blindness before depth.* The deck also
  **never shows one game twice in a row** and caps each game at 3 reps per
  session (2026-12-06): adjacent blunders of one game differ only by the
  piece you just dropped, so back-to-back they read as the same drill
  repeated.
- **Session UX** — skip; after a verdict: redo (free practice replay that
  doesn't touch the schedule) or next, offered as buttons at the *centre of
  the board* so you don't have to move the mouse after the drag. The same
  buttons also sit in the card header. The squares of the opponent's move
  that set up the position are tinted **red** while you decide (yours go
  yellow after the drag) — the last move is what the answer has to
  respond to. A wrong move does NOT reveal the
  answer — no arrow, no SAN — so redo is a real recall attempt; "show
  answer" reveals the green arrow + engine SAN when you give up. A hit
  shows the arrow right away.
- **Sounds** (2026-12-02) — ordinary piece drops are silent (user request);
  a move that ends the position still gets the soft game-end song. When the
  grade lands, a chime: rising triad = you found it, one falling tone =
  miss. "🔊 sounds on/off" button at the page bottom, remembered across
  visits. After a hit the "next drill" button turns solid green and
  grows — hard to miss. *Use: instant feedback while drilling.*
- **"you play white/black" chip** (2026-12-02) — the card header names your
  colour, and on the board only your own pieces can be lifted (opponent
  pieces never respond to drags). *Use: no more clicking around to find
  your side.*
- **Solve clock** (2026-12-06) — a ⏱ ticks on the card header from the moment
  the position opens until the verdict; the first graded try stores its time
  (chess.com-puzzle style). The verdict line shows "resolved in Xs" on a hit,
  the 14-day streak strip's tooltips and the "today" line carry the day's
  average solve time. *Use: watch the same positions get faster as the pattern
  sticks.*
- **Adaptive SRS** (2026-12-08) — the graded solve time modulates the climb
  up the Leitner ladder: solved in ≤5 s → skip a rung; ≥30 s → hold the
  current rung (floor 10 min — a solved card never goes due immediately);
  normal or unknown time → climb one. Misses still restart at 10 min. The
  verdict shows "⚡ skipped a rung" or "rung held". *Use: internalized
  patterns advance faster, shaky ones repeat sooner.*
- **🔥 Streak + 14-day chart** — consecutive days with ≥1 graded drill (today
  stays open until you drill, so it never guilt-trips mid-day), "N today
  (M hits)", best streak. *Use: one visible habit to keep alive.*
- **Due badge on the nav tab** (2026-12-02) — the drills tab shows a green
  count of positions scheduled right now (60 s poll, clears when you enter
  the tab). *Use: know when a session is waiting without opening it.*

## Patterns — timeless weaknesses
- **Habit clusters** — k-means over your error positions: recurring
  situation types (pawn structure / piece config) with accuracy, win-chance
  damage and error rate vs **your own moves' baseline** (15.3 % today —
  same figure the LLM report is given), sortable by damage / error rate /
  volume, with example boards that open the game at the move. A KPI row
  shows types, clustered positions vs your moves, error rate and last
  grouping date; an amber banner flags games played since the fit or an
  unreachable embeddings endpoint, with **Re-fit now** (background job).
- **Pattern report** — LLM narrative of your timeless problem themes,
  regenerate on demand. *Use: "what kind of position always hurts me".*
- **"Drill this pattern"** (2026-12-08) — each cluster card carries a button
  that pulls its worst positions (the example boards) to the front of the
  drill queue: a one-shot priority boost, consumed by the next graded
  attempt; boosted cards wear a "pattern focus" chip; after queueing it
  offers "open drills →". *Use: go straight from "where your mistakes
  live" to targeted reps.*

## Coach — the time axis
- **Periodic report** (7/30/90 days; chosen window persists across refreshes)
  — results, rating, accuracy, worst moves in the window, narrated by the LLM
  from the stored stats snapshot. Since 2026-12-08 the snapshot also carries
  the window's drill practice (volume, hit rate, average solve time, streak)
  and the previous window for period-over-period deltas; the prompt invites
  citing the worst pattern taglines in the training focus. *Use: monthly
  review, what changed lately (Patterns covers the timeless).*
- **Report history + progress sparkline** (2026-12-12) — the coach page
  keeps your past reports: a chip list opens any previous report, and
  win-rate / blunder sparklines trace how your form trended period over
  period. *Use: watch your progress across reports, not just the latest.*
- **Actionable worst moves** (2026-12-12) — the window's named blunders are
  now rows under a "Worst moves in this window" card: the move, its label
  and win-chance loss, and the engine's alternative, each with *view game* /
  *analyze moment* buttons that jump to that game with the blunder's move
  preselected on the chart. The list travels in the stored report payload,
  so past reports show it too. *Use: from any report, jump straight to the
  worst move and study it.*

## Settings
- **Section menu** (2026-12-15) — a sticky menu lists every card
  (Account, Language, Explanations, Chat model, Embeddings, Automatic
  sync, Storage, Reference pool, Opponent accounts, Database backups,
  Database, Danger zone): vertical on desktop, a horizontal scrollable
  chip bar on narrow screens. Click scrolls to the card; the current
  section stays highlighted while scrolling. *Use: jump straight to a
  setting instead of scrolling through twelve cards.*
- **This account** (2026-12-04) — the signed-in session's card: both linked
  handles (chess.com / lichess) with their game counts, plus link and unlink
  without leaving the page. Unlinking only removes the login handle; the
  imported games stay with the session. *Use: manage which usernames open
  this library.*
- **Per-account settings** (2026-12-04) — chat model (URL, model, format,
  key, temperature, max tokens, timeout), the FR/EN language switch and
  automatic sync are stored per account: each session can run a different
  coach model and syncs on its own timer. Embedding URL/model and storage
  retention stay server-wide (one shared vector space, one database).
- **LLM config** — model, endpoint, embedding URL, test button.
- **LLM usage & pricing** (2026-12-18) — every completion attempt writes its
  token counts (prompt, completion, reasoning, cache hit/miss as reported
  by the provider) to the `llm_usage` table; the Settings chat-model card
  shows cost estimates for today / 7 days / 30 days / all time plus a
  per-purpose breakdown (moment, debrief, report, chat, patterns, probe).
  Prices are **not** stored: cost is computed at read time from the token
  counts and the current price table, so editing a price re-values every
  past call immediately. Built-in defaults carry DeepSeek's current prices
  (`deepseek-flash`, `deepseek-v4-pro`, peak/off-peak UTC); four fields on
  the card let you enter your own model's prices (input cache-miss, input
  cache-hit, output, peak multiplier) and a "reset to defaults" link drops
  the override. A model with no price counts tokens but costs $0 (local
  servers). *Use: know what the AI coach costs, in USD, and re-price it
  for whatever model you point the app at.*
- **Storage — retention** (2026-12-04) — optional window (1 month…3 years)
  over the two caches the server regenerates itself: the AI coach text of
  older games (moment explanations, the debrief, the coach chat) and/or the
  position embeddings behind Patterns (by far the heaviest table). Swept once
  a day, then the database is compacted so the disk space comes back. Games,
  moves and engine analysis are never touched; text regenerates on demand
  from the game page and embeddings re-embed on the next refresh for
  positions inside the window (and vectors of superseded embedding models
  are swept too). "Run sweep now" + a due-count for each half.
  Off by default. *Use: keep every game and engine fact while shedding the
  bulky generated prose and, optionally, the embedding cache you can rebuild.*
- **Database backups** (2026-12-07) — one verified snapshot of the whole
  database per period in `backups/` next to the database (quick_check +
  game-count must match, or the copy is discarded); "Back up now" runs one
  immediately, the automatic backup is opt-in (interval 1–720 h, default
  weekly; keeps the newest 1–100, default 10). Each snapshot can be
  downloaded or deleted. *Use: an undo button for the whole library —
  restoring = stop the app, copy a snapshot over the live database file
  (path shown on the Database card), start again.*
- **Database location** (2026-12-03) — shows the live SQLite path + size; move
  the whole library to a new path (verified copy, instant switch, startup
  follows via a `.location` redirect) or start an empty database there. The
  old file is kept as a backup; blocked mid-job. *Use: move data to another
  disk without touching the command line.*
- **Automatic sync** (2026-12-02, per-account since 2026-12-04) — on/off +
  interval hours per account: while the server runs, each session's new
  games get imported, analyzed, and labeled in the background on its own
  schedule. *Use: wake up to a fresh library; NEW badges show additions.*
- **Explanations** (2026-12-11) — one checkbox in Settings hides or shows
  every "how to read this" panel in the app (the collapsible notes under
  cards and charts); shown by default, remembered per device. *Use: a
  quieter UI once you know how the numbers are produced.*
- **"Unsaved changes" indicator** (2026-12-11) — an amber dot next to the
  Save button appears whenever the settings form differs from the last
  server-known state; the immediate language switch never trips it.
  *Use: never leave the page with a pending edit without seeing it.*

## Background pipeline (no UI, feeds everything)
- **Sync + import** — chess.com archive fetch, PGN import, dedup; `/refresh`
  button; every fetch job records its new-game count (feeds the games-page
  strip). Uppercase-username 301s are followed (fixed 2026-12-02).
- **Stockfish analysis** — depth-16 multipv-3 eval runs, keyed by engine
  version (SF19 locally, 17.1 in the parked image); brilliant candidates
  (offered sacrifices, or a collapsing 2nd line) get a deeper multipv pass.
- **Labeling** — chess.com-style accuracy bands per move (`chesscom_like_v2`
  policy); **lichess accuracy** (lila formula, exact) in parallel.
  **Brilliant** (redefined 2026-12-09) = an offered piece sacrifice that
  holds: the opponent's best reply takes the piece just moved, the
  deficit is piece-level and real (≥ 4 points, or a king take like
  Bxh7+), the position still holds after. Trades and quiet moves no
  longer qualify.
- **Fair-play flag** — marks games with source fair-play signals.
- **Same-origin serving** — the API can serve the built SPA itself
  (`web/dist` + `/api` rewrite); dev flow uses vite on :5173.
