<img src="web/public/favicon.svg" alt="chess-stats logo" width="72" align="left">

# chess-stats

**Take control of your chess.com and lichess data.** A local personal chess
coach: it pulls your full archives from both sites, re-analyzes **every move**
with Stockfish, then goes where neither site does — *how you actually play*.
Habits, repertoire
fit, weakness ranking, a coach that talks to you in your own games.

Everything runs on your machine: your games, your engine, your LLM endpoint.
Nothing is uploaded anywhere.

<p align="center">
  <img src="docs/screenshots/games.png" alt="games list with filters" width="45%">
  <img src="docs/screenshots/dashboard.png" alt="stats dashboard" width="45%">
</p>

## Why

chess.com shows you one game at a time and paywalls the engine; lichess gives
you a board, not an archive-wide view. Your *whole archive* — 500+ games
across both sites, years of decisions — holds the answers that matter:
which time control you actually play, which opening structures you lose in,
whether you blunder in time trouble or in the opening, whether your play is
improving. chess-stats turns that archive into a training system.

## What you get

| | |
|---|---|
| **Full-archive engine analysis** | Stockfish on every move of every game, position-keyed cache so refreshes are incremental and re-analysis is cheap. Move labels follow a chess.com-like policy, calibrated against their own accuracy numbers (±4 pts). |
| **Game viewer** | eval chart with phase bands, every blunder/mistake/brilliant explained (what you played, what was strongest, what it cost in win %), coach's take per game, a coach chat about the exact position you're looking at, and a share card — a branded image of the game (logos, stats, eval curve) made for group chats. |
| **Dashboard** | published ratings per platform (chess.com + lichess), accuracy over time, skill-profile radar, error rate under clock pressure, big errors by game phase, repertoire performance, opening-book mastery, error cascades. |
| **Journey** | a lighthearted "how much chess have I actually played" tab: time on the board, record + streaks, peak rating, favourite openings, when you play, and a bento grid of your move counts. |
| **Patterns** | every blunder is embedded (local embeddings, no cloud) and clustered: "you sacrifice the exchange in open-ended middlegames and it costs you 21 % win chance" — not a guess, your N most repeated mistakes. |
| **Drills** | your own blunders come back as spaced-repetition training (10 min → 1 day → 3 days → 1 week → …), streaks, mastered tracking. Practice the exact moves you missed, forever. |
| **Coach reports** | weekly/monthly prose report from a local LLM (you supply the model), fed by *deterministic* stats — the model narrates the numbers, it never judges the moves. |
| **Multi-account** | GitHub-style switcher: every account gets its own library, favorites, drills and reports — each session carries your chess.com handle plus a linked lichess handle, so both sites feed one library. |

Every chart and table carries a collapsible **"how to read this"** — no
mystery numbers. The interface (and the coach) speaks **French or English** —
pick it in Settings.

<p align="center">
  <img src="docs/screenshots/game-viewer.png" alt="game viewer: eval chart with moment markers, move list and the coach's take" width="45%">
  <img src="docs/screenshots/patterns.png" alt="patterns: clustered blunder fingerprints" width="45%">
</p>
<p align="center">
  <img src="docs/screenshots/drills.png" alt="drills queue" width="45%">
  <img src="docs/screenshots/coach.png" alt="AI coach report" width="45%">
</p>

## How it works

```
chess.com + lichess archives ──▶ canonical game model ──▶ Stockfish (UCI pool)
                                                  │  position-keyed eval cache
                                                  ▼
                                 deterministic labeling (policy, re-runnable)
                                                  │
              ┌───────────────┬───────────────────┼────────────────┐
              ▼               ▼                   ▼                ▼
        dashboard       openings/repertoire   embeddings ──▶ pattern clusters
                                                  │                │
                                                  ▼                ▼
                                       stats snapshot ──▶ LLM coach report
```

Design rules that make it honest:

1. **Engine ≠ judgment.** Evaluation is cached and expensive; move labels are a
   pure policy function — change the policy, re-label everything for free.
2. **The LLM never touches a board.** It receives numbers computed by
   deterministic code and writes prose. Reproducible, no hallucinated advice.
3. **Provenance on every derived row** (engine, depth, policy), so reports can
   be re-derived and compared across versions.
4. **Sources are plugins.** Source-agnostic model: the chess.com and lichess
   adapters both sit behind the same GameSource contract — adding a site is
   an adapter, not a rewrite.

## Quickstart

Prereqs: Python ≥ 3.12, Node, [Stockfish](https://stockfish.online/) on your
PATH (`brew install stockfish`).

chess-stats **ships no AI model** and makes no AI cloud calls (the only
outbound traffic is your chess.com / lichess archives) — you bring your own endpoint.
Without any LLM the app is fully functional except the coach
features (game debriefs, coach reports, pattern naming): engine analysis,
dashboard, drills and pattern clustering all work. To enable the coach
features, serve a model yourself — any OpenAI-compatible chat endpoint works;
the defaults expect a local llama.cpp/Ollama-class server on `:8080`, and the
URL and model name are editable in **Settings** (remote endpoints with an API
key also work). Patterns additionally embed each blunder via an embeddings
endpoint — Ollama-native `/api/embed` or OpenAI-compat `/v1/embeddings`
(llama.cpp: `llama serve --embedding -m Qwen3-Embedding-0.6B-Q8_0.gguf
--port 8081`; default `localhost:8081`, `Qwen3-Embedding-0.6B-Q8_0.gguf`);
set the embed URL empty in Settings to turn
embeddings off — nothing else breaks.

```bash
make setup   # venv + python deps + web deps
make dev     # API on :8000, web on :5173
```


One-click installers for non-technical users:

```bash
scripts/one-click-install.sh   # macOS/Linux: uv + deps + Node + Stockfish + SPA build → app on :8000
scripts/one-click-install.ps1   # Windows: winget/uv/npm same path
```

They install uv, Python deps (numpy, scikit-learn, python-chess, httpx, fastapi, uvicorn), Node, Stockfish, build the SPA (`npm run build`), and run the app on :8000 with coach disabled (embed URL empty, no LLM endpoint).


Open http://localhost:8000, enter your chess.com username — and link your
lichess handle in **Settings** if you play there — both archives are fetched
and engine-analyzed in the background (first sync of a few hundred games
takes a while; every later sync is incremental). For upcoming
developments, use only the local dev server (API on :8000, vite dev on :5173).
Set your LLM endpoint in **Settings** and click *generate* anywhere you see a
debrief.

- `make test` — the whole suite (backend fully tested against fixtures)
- `make refresh` / `make report` — scripted refresh & report
- **Settings → Database location** moves or resets your library to any path.

Screenshots above show a real account (the fixtures shipped with tests are
anonymized).

## Docs

| Doc | Content |
|---|---|
| `docs/decisions.md` | decision log — why each design choice was made |
| `docs/architecture.md` | layers, refresh job chain, invariants |
| `docs/data-model.md` | SQLite schema rationale, extensibility tests |
| `docs/fairplay.md` | fair-play / cheat detection: signals, reference pool, scoring, benches, limits |
| `src/chessstats/core/contracts.py` | GameSource / EvalProvider / LabelPolicy / CoachSynthesizer ABCs |

## Stack

Python 3.12+ · FastAPI · SQLite (WAL) · python-chess + Stockfish UCI pool ·
React + Vite + TS + Tailwind + shadcn/ui + Chessground · any OpenAI-compatible
LLM endpoint + embeddings endpoint (OpenAI-compat `/v1/embeddings` or
Ollama-native; qwen3-embedding GGUF via llama.cpp) for habit
clustering — both supplied by you, both optional.

Logo: knight from the [kiwen-suwi](https://github.com/neverRare/kiwen-suwi)
chess piece set by neverRare (CC BY 4.0).
