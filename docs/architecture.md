# Architecture

Design-as-code v1. Decisions with reasoning: `decisions.md`.
Data model: `data-model.md` (DDL: `../design/schema.sql`).
Contracts (ABCs, no impl): `../design/contracts.py`.

## One-sentence purpose

Local personal chess coach: own your full game history, classify every move
with an engine, then analyze *how you play* — habits, repertoire fit, weakness
ranking — with a deterministic stats layer and an LLM narrator.

## Layers

```
adapters/            GameSource plugins: chesscom (v1), lichess, pgn-folder
ingest/              payload archive + PGN parse + canonical upsert + dedup
analysis/            Stockfish UCI worker pool + eval providers + LabelPolicy
stats/               SQL views & feature queries over canonical tables
coach/               stats JSON -> LLM endpoint -> Markdown report
api/                 FastAPI, read-only over SQLite + job trigger endpoints
ui/                  React + Vite + TS + Tailwind + shadcn/ui + Chessground
```

One process (FastAPI) owns everything; the analysis worker is a library-internal
pool, not a separate service. SQLite (WAL) is the spine: UI reads SQLite,
adapters only feed the ingestor, analysis only reads/writes eval+queue tables.

## Refresh = one resumable job chain

`GET /refresh` →
`job(fetch)`: list_inventory diff vs. ingested ids → fetch changed archives
→ archive payloads verbatim → `job(ingest)`: parse PGN, upsert
game/position/move (+clocks), queue in `analysis_state` →
`job(analyze)`: worker pool per game, forward walk, consult `(fen, run)` eval
cache first → write evaluations + labels → UI.

Every job row has a cursor; crashed jobs resume mid-archive.

## Data flow invariants

1. Adapters never write the DB; the ingestor owns writes.
2. Positions dedup globally (normalized FEN + hash64 (BLAKE2b-8 of FEN)); moves link
   position→position; evals are cached per position per eval_run.
3. `evaluation` (expensive) and `move_label` (cheap pure fn of evals +
   policy) are separate tables; re-tuning thresholds never re-analyzes.
4. Every derived row carries provenance (provider, engine version, params
   hash, policy id). Cross-site comparability requires one engine+policy
   for canonical stats; site-provided evals enter as foreign provider rows.
5. The LLM sits strictly after the stats layer: numbers in, prose out.

## UI surface (v1)

- Game viewer: Chessground + move list with colored badges (blunder→brilliant,
  chess.com color language), eval bar, PV line.
- Dashboard: accuracy over time, repertoire table (ECO, winrate, avg loss),
  error taxonomy charts (shadcn charts / Recharts).
- Refresh button top-level; analysis progress visible.
- Coach report view (phase 4) renders `coach_report.report_md`.

## Deliberate non-goals (v1)

Auth/multi-user, cloud sync, desktop packaging, variant engine analysis
(variants are stored + displayed, skipped by engine with explicit status),
opening-explorer beyond a local book.
