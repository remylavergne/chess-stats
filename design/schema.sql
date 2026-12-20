-- chess-stats canonical schema — design-as-code v1 (schema_version 1)
--
-- Source-of-truth data model. SOURCE-AGNOSTIC: chess.com / lichess / PGN
-- specifics never appear as columns, only as `source` tags and JSON sidecars.
-- Provenance (who produced an eval, under which policy) is on every derived
-- row so results stay comparable and recomputable for years.
--
-- Conventions (rationale: docs/data-model.md):
--   * Times: Unix epoch ms (integer). PGN keeps its own start_utc text too.
--   * Source ids: TEXT (chess.com uuid / lichess base36).
--   * Enums: TEXT with CHECK, lowercase snake_case.
--   * Derived rows carry (eval_run_id, policy_id) so recompute = new run.
--   * Raw payloads are archived immutably: reparse later, never refetch.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE schema_version (
    version    INTEGER PRIMARY KEY,
    applied_utc INTEGER NOT NULL
);

-- ---------------------------------------------------------------- identities

-- One row per site account (chess.com user, lichess user, local PGN owner...).
CREATE TABLE account (
    id          INTEGER PRIMARY KEY,
    source      TEXT NOT NULL,               -- 'chesscom' | 'lichess' | 'pgn'
    username    TEXT NOT NULL,
    source_url  TEXT,
    added_utc   INTEGER NOT NULL,
    self_player_id INTEGER REFERENCES player(id),
                          -- session canonical self player: every account row
                          -- of one multi-source session points at the SAME
                          -- self player, so stats keyed by player id cover
                          -- all handles in the session
    UNIQUE (source, username)
);

-- Global human identity across sources ("myself"). v1 uses exactly one
-- PERSON row per owned account, but opponents also get player rows so
-- cross-source head-to-head stats work later without migration.
CREATE TABLE player (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,               -- display; may repeat across players
    kind            TEXT NOT NULL DEFAULT 'opponent'
                    CHECK (kind IN ('self','opponent')),
    account_id      INTEGER REFERENCES account(id),  -- NULL for pure opponents
    source          TEXT,                        -- provenance of the *name*
    source_username TEXT,                        -- site login of any player (incl. opponents)
    country         TEXT,                        -- ISO 3166-1 alpha-2 from the site profile (NULL = unknown)
    country_checked_utc INTEGER,                 -- epoch ms of the last profile read for country
    UNIQUE (source, source_username)             -- same human across sources merges later
);

CREATE TABLE game_player (
    game_id     INTEGER NOT NULL REFERENCES game(id),
    player_id   INTEGER NOT NULL REFERENCES player(id),
    color       TEXT NOT NULL CHECK (color IN ('white','black')),
    rating      INTEGER,                     -- rating at game time (source-supplied)
    PRIMARY KEY (game_id, color)
);

-- ---------------------------------------------------------------------- games

CREATE TABLE game (
    id              INTEGER PRIMARY KEY,
    source          TEXT NOT NULL,           -- provenance of the GAME RECORD
    source_game_id  TEXT NOT NULL,           -- chess.com uuid / lichess id
    rules           TEXT NOT NULL DEFAULT 'chess',  -- chess|chess960|atomic|... (variant-aware day 1)
    time_control    TEXT,                    -- canonical form '600' | '300+3' | '1/259200' | NULL
    time_class      TEXT NOT NULL DEFAULT 'unknown'
                    CHECK (time_class IN ('ultrashot','bullet','blitz','rapid','classical','daily','unknown')),
                                               -- canonical pace class, adapter-normalized (D-16);
                                               -- user-facing "split games by type" hangs here
    rated           INTEGER,                 -- NULL unknown, 1 rated, 0 casual
    start_utc       INTEGER NOT NULL,        -- epoch ms
    end_utc         INTEGER,
    result          TEXT NOT NULL
                    CHECK (result IN ('white','black','draw','unknown')),
    termination     TEXT,                    -- 'time'|'resign'|'checkmate'|'agreement'|...
    start_fen       TEXT,                    -- actual start position (odds/FEN games); NULL = standard
    moves_ply       INTEGER,                 -- NULL until parsed
    is_reference    INTEGER NOT NULL DEFAULT 0,
                                             -- 1 = Lichess reference sample (fair-play pool), not a user game
    source_extra    TEXT                     -- JSON: source-specific sidecar, never queried by core
);
CREATE UNIQUE INDEX game_source_key ON game(source, source_game_id);
CREATE INDEX game_start ON game(start_utc);
CREATE INDEX game_class ON game(time_class, start_utc);

-- Immutable archive of fetched payloads (per-game or per-batch). Lets us fix
-- adapter bugs and re-ingest without network. Content-addressed by sha256.
CREATE TABLE raw_payload (
    id            INTEGER PRIMARY KEY,
    source        TEXT NOT NULL,
    fetched_utc   INTEGER NOT NULL,
    url           TEXT,
    kind          TEXT NOT NULL CHECK (kind IN ('archive_index','archive','game_json','pgn','other')),
    content_sha   TEXT NOT NULL,             -- dedup: identical payloads stored once
    content       BLOB NOT NULL
);
CREATE UNIQUE INDEX raw_sha ON raw_payload(content_sha);

-- Links a game to the raw payload it was ingested from.
CREATE TABLE game_payload (
    game_id     INTEGER NOT NULL REFERENCES game(id),
    payload_id  INTEGER NOT NULL REFERENCES raw_payload(id),
    PRIMARY KEY (game_id, payload_id)
);

-- ------------------------------------------------------------ positions/moves

-- Position = a unique chess position across the whole corpus. Identity:
-- normalized FEN; hash64 kept for fast joins/dedup probes (BLAKE2b-8 of the
-- normalized FEN — python-chess exposes no Zobrist; same accelerator role).
CREATE TABLE position (
    id          INTEGER PRIMARY KEY,
    fen         TEXT NOT NULL UNIQUE,        -- normalized: only side-to-move castling/ep kept
    hash64      INTEGER NOT NULL,            -- signed 64-bit; collisions ignored (fen unique wins)
    is_start    INTEGER NOT NULL DEFAULT 0,
    piece_count INTEGER NOT NULL             -- for endgame/middlegame bucketing
);
CREATE INDEX position_hash64 ON position(hash64);

CREATE TABLE move (
    id              INTEGER PRIMARY KEY,
    game_id         INTEGER NOT NULL REFERENCES game(id),
    ply             INTEGER NOT NULL,        -- 0-based; ply 0 = first white move
    san             TEXT NOT NULL,
    uci             TEXT NOT NULL,           -- e2e4
    piece           TEXT NOT NULL,           -- p n b r q k (piece that moved)
    from_sq         TEXT NOT NULL,
    to_sq           TEXT NOT NULL,
    played_position_id  INTEGER NOT NULL REFERENCES position(id),
    next_position_id    INTEGER NOT NULL REFERENCES position(id),
    clock_ms        INTEGER,                 -- clock remaining AFTER the move (epoch-independent);
                                             -- NULL for sources without clocks (OTB)
    halfmove_clock  INTEGER,
    fullmove_number INTEGER,
    gave_check      INTEGER NOT NULL DEFAULT 0,
    is_capture      INTEGER NOT NULL DEFAULT 0,
    is_castle       INTEGER NOT NULL DEFAULT 0,
    promotion       TEXT                     -- piece letter promoted to, NULL otherwise
                                             -- (D-19: move explanations need full geometry)
    comment         TEXT                     -- original PGN comment verbatim (source clock format etc.)
);
CREATE UNIQUE INDEX move_game_ply ON move(game_id, ply);
CREATE INDEX move_position ON move(played_position_id);

-- ---------------------------------------------------------------- evals/labels

-- Engine/provider evaluation runs. Everything expensive hangs off a run:
-- one row per (analysis campaign, engine, parameters). Multiple runs coexist
-- (Stockfish 17 vs 18, provider cloud evals); never overwritten.
CREATE TABLE eval_run (
    id            INTEGER PRIMARY KEY,
    provider      TEXT NOT NULL,             -- 'stockfish' | 'chesscom_eval' | 'lichess_cloud' | ...
    engine_name   TEXT,                      -- 'Stockfish 17.1'
    engine_version TEXT,
    params        TEXT NOT NULL,             -- JSON: {depth, movetime, multi_pv, threads, nnue...}
    params_hash   TEXT NOT NULL,             -- for cache/run reuse identity
    started_utc   INTEGER NOT NULL,
    finished_utc  INTEGER,
    status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','running','complete','failed')),
    notes         TEXT
);
CREATE UNIQUE INDEX eval_run_identity ON eval_run(provider, params_hash, engine_version);

-- One engine evaluation per (position, run, multipv-line). THE cache:
-- repeated openings cost nothing; re-analysis on new engine = new run, old
-- rows stay. multipv 1 = the canonical best line; 2..N = alternatives from
-- the same search (only-move detection, explanations, D-19).
CREATE TABLE evaluation (
    position_id  INTEGER NOT NULL REFERENCES position(id),
    eval_run_id  INTEGER NOT NULL REFERENCES eval_run(id),
    multipv      INTEGER NOT NULL DEFAULT 1,
    cp           INTEGER NOT NULL,          -- centipawns, side-to-move POV (engine sign)
    mate_in      INTEGER,                   -- NULL unless mate score; + for STMe, - for opponent
    depth        INTEGER NOT NULL,
    first_found_depth INTEGER,              -- depth where this line became mpv-1 (brilliant)
    nps          INTEGER,
    pv           TEXT,                      -- principal variation, UCI moves, space-separated
    PRIMARY KEY (position_id, eval_run_id, multipv)
);

-- Labeling policy = pure function (eval_before, eval_after, candidate_set,
-- move metadata) -> label. Versioned like code. Re-tuning thresholds = new
-- policy row + cheap SQL recompute, NOT re-analysis.
CREATE TABLE label_policy (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,             -- 'chesscom_like_v1'
    definition    TEXT NOT NULL,             -- JSON threshold/sac rules (human-readable)
    definition_hash TEXT NOT NULL UNIQUE,
    created_utc   INTEGER NOT NULL
);

-- Per-move labels per (eval run, policy). cp_loss/win_chance deltas computed
-- from adjacent evaluations; is_sac/brilliant_reason from engine + metadata.
CREATE TABLE move_label (
    move_id        INTEGER NOT NULL REFERENCES move(id),
    eval_run_id    INTEGER NOT NULL REFERENCES eval_run(id),
    policy_id      INTEGER NOT NULL REFERENCES label_policy(id),
    label          TEXT NOT NULL CHECK (label IN
        ('blunder','mistake','inaccuracy','dubious','good','excellent','best','brilliant')),
    cp_loss        REAL NOT NULL,             -- symmetric win-chance based loss, not raw cp
    wc_before      REAL NOT NULL,             -- win chance [0..1] before (mover POV)
    wc_after       REAL NOT NULL,
    wc_loss        REAL NOT NULL,             -- wc_before - wc_after(clamped)
    is_only_move   INTEGER NOT NULL DEFAULT 0,-- only move holding eval
    is_sac         INTEGER NOT NULL DEFAULT 0,
    found_at_depth INTEGER,                   -- depth at which engine-first move appeared
    reason         TEXT,                      -- JSON: brilliant_reason, blunder_pattern...
    PRIMARY KEY (move_id, eval_run_id, policy_id)
);
CREATE INDEX move_label_lookup ON move_label(eval_run_id, policy_id, label);

-- -------------------------------------------------------------- opening book

-- Opening assignment per game (from source-independent book; deviation ply
-- relative to player's own repertoire is a stats-layer view).
CREATE TABLE opening (
    game_id       INTEGER PRIMARY KEY REFERENCES game(id),
    eco           TEXT,
    name          TEXT,
    eco_start_ply INTEGER,
    deviation_ply INTEGER                    -- ply where game left book/most-played line
);

-- ------------------------------------------------------- habit / embedding layer

-- Embeddings of situation descriptions (Lichess-style sparse V5 feature vector
-- or FEN text, embedded via the configured embed model). Feeds position-similarity
-- clusters: recurring families of positions where the player diverges from
-- the engine. Vector search is done in pandas/sklearn (v1), DB only stores.
CREATE TABLE position_embedding (
    position_id  INTEGER NOT NULL REFERENCES position(id),
    model        TEXT NOT NULL,              -- embedding model id from Settings
    vector       BLOB NOT NULL,              -- float32 little-endian
    dim          INTEGER NOT NULL,
    dver         INTEGER NOT NULL DEFAULT 0, -- describe() version that produced
                                             -- the text; mismatch = stale vector,
                                             -- re-embed (chessstats.habit.DESCRIBE_V)
    PRIMARY KEY (position_id, model)
);

CREATE TABLE habit_cluster (
    id            INTEGER PRIMARY KEY,
    model         TEXT NOT NULL,
    k             INTEGER NOT NULL,          -- cluster count of the fit
    fit_utc       INTEGER NOT NULL,
    label_hint    TEXT,                      -- LLM/human name ("knight hanging on c7")
    centroid      BLOB NOT NULL,
    dim           INTEGER NOT NULL
);

CREATE TABLE habit_membership (
    position_id   INTEGER NOT NULL REFERENCES position(id),
    cluster_id    INTEGER NOT NULL REFERENCES habit_cluster(id),
    distance      REAL NOT NULL,
    PRIMARY KEY (position_id, cluster_id)
);

-- ------------------------------------------------------------ coach artifacts

-- Pre-computed numeric feature payload the LLM coach reads. Stored so reports
-- are reproducible and auditable (numbers in, prose out).
CREATE TABLE coach_report (
    id            INTEGER PRIMARY KEY,
    period_start_utc INTEGER NOT NULL,
    period_end_utc  INTEGER NOT NULL,
    model         TEXT NOT NULL,             -- LLM model id
    title         TEXT,                      -- verdict line, first output line
    stats_payload TEXT NOT NULL,             -- JSON: the deterministic stats fed in
    report_md     TEXT NOT NULL,             -- LLM prose (Markdown)
    lang          TEXT NOT NULL DEFAULT 'en',-- language the prose was written in
    player_id     INTEGER REFERENCES player(id),
                                -- session the report was generated FOR;
                                -- NULL on pre-scoping rows (visible to all)
    created_utc   INTEGER NOT NULL
);

-- Game-level coach debrief (LLM narrates; labels/facts come from the
-- deterministic pipeline — D-19). One row per (game, language): what went
-- right, what went wrong, the turning point, one thing to drill.
CREATE TABLE IF NOT EXISTS game_coach (
    game_id       INTEGER NOT NULL REFERENCES game(id),
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,             -- sections: right / wrong / ...
    stats_payload TEXT NOT NULL,             -- JSON facts fed to the model
    lang          TEXT NOT NULL DEFAULT 'en',-- language the prose was written in
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (game_id, lang)
);

-- Per-moment coach explanations (LLM narrates; labels/facts come from the
-- deterministic pipeline — D-19). One row per (game, key-moment ply): title +
-- educational explanation with concept / what was missed / what to drill.
CREATE TABLE IF NOT EXISTS moment_coach (
    game_id       INTEGER NOT NULL REFERENCES game(id),
    ply           INTEGER NOT NULL,
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,
    stats_payload TEXT NOT NULL,             -- JSON facts fed to the model
    lang          TEXT NOT NULL DEFAULT 'en',-- language the prose was written in
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (game_id, ply, lang)
);

-- Per-game coach chat thread (conversational GM coach; every fact the model
-- sees comes from the deterministic pipeline — D-19). One row per turn;
-- focus_ply records the move the turn was about (NULL = whole game),
-- facts_pack a JSON audit digest of the context the coach turn used.
CREATE TABLE IF NOT EXISTS game_chat (
    id          INTEGER PRIMARY KEY,
    game_id     INTEGER NOT NULL REFERENCES game(id),
    role        TEXT NOT NULL CHECK (role IN ('user','coach')),
    content     TEXT NOT NULL,
    focus_ply   INTEGER,
    facts_pack  TEXT,
    created_utc INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS game_chat_game ON game_chat(game_id, id);

-- Coach-note retention ledger: one row per sweep (including the daily
-- no-ops), so the autosync loop's day clock survives restarts and Settings
-- can show the last sweep. See src/chessstats/purge.py.
CREATE TABLE IF NOT EXISTS purge_run (
    id           INTEGER PRIMARY KEY,
    run_utc      INTEGER NOT NULL,
    days         INTEGER NOT NULL,
    games_purged INTEGER NOT NULL,           -- games whose coach notes were cleared
    embed_positions_purged INTEGER NOT NULL DEFAULT 0,
    stale_vectors_purged INTEGER NOT NULL DEFAULT 0
);

-- Latest debrief-job per game: the GET /games/{id}/moments fast path reads
-- status from here instead of scanning the job table.
CREATE TABLE IF NOT EXISTS coach_request (
    game_id       INTEGER PRIMARY KEY REFERENCES game(id),
    status        TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
    error         TEXT,
    requested_utc INTEGER NOT NULL,
    updated_utc   INTEGER NOT NULL
);

-- Qwen-Flash pattern diagnosis per account (LLM narrates; clustering and
-- every number stay deterministic — D-19). fit_utc records which cluster fit
-- the report describes: newer fit => report is stale.
CREATE TABLE IF NOT EXISTS habit_coach (
    player_id     INTEGER NOT NULL REFERENCES player(id),
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,
    stats_payload TEXT NOT NULL,             -- JSON facts fed to the model
    lang          TEXT NOT NULL DEFAULT 'en',-- language the prose was written in
    fit_utc       INTEGER NOT NULL,
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (player_id, lang)
);

-- LLM/app settings, single row (id pinned to 1): JSON in one TEXT column so
-- adding a field never needs a migration. Resolution per key: stored row >
-- env (CHESSSTATS_LLM_URL / _LLM_MODEL / _EMBED_URL) > code defaults
-- (chessstats.llm_config). Edited from the Settings page; no restart needed.
CREATE TABLE IF NOT EXISTS app_config (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    settings TEXT NOT NULL
);

-- Per-session settings overrides (Settings page, account-scoped cards):
-- same JSON shape as app_config, but only the fields the player changed
-- for this session. Resolution per key: session row > global row > env >
-- DEFAULTS (chessstats.llm_config). The app_config row stays the fallback
-- for the login screen (language) and for sessions that override nothing.
CREATE TABLE IF NOT EXISTS account_config (
    self_player_id INTEGER PRIMARY KEY REFERENCES player(id),
    settings       TEXT NOT NULL
);

-- ------------------------------------------------------------------- pipeline

-- Resumable jobs: fetch / ingest / analyze / cluster / report /
-- opponent_sweep / subject_check.
-- cursor is job-kind-specific JSON (e.g. archive URL for fetch).
-- (coach/debrief jobs live in coach_request, not here. Widening kind again
-- needs the rename-copy migration in db.py._ensure_job_kinds.)
CREATE TABLE job (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('fetch','ingest','analyze','embed','cluster','report','opponent_sweep','subject_check','country_sweep')),
    status      TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
    params      TEXT,                        -- JSON
    cursor      TEXT,                        -- JSON resume point
    error       TEXT,
    created_utc INTEGER NOT NULL,
    started_utc INTEGER,
    finished_utc INTEGER
);
CREATE INDEX job_status ON job(kind, status);

-- Per-game analysis queue state (avoid scanning all games for work).
CREATE TABLE analysis_state (
    game_id       INTEGER PRIMARY KEY REFERENCES game(id),
    eval_run_id   INTEGER NOT NULL REFERENCES eval_run(id),
    status        TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','complete','failed','skipped_variant')),
    plies_done    INTEGER NOT NULL DEFAULT 0,
    updated_utc   INTEGER NOT NULL
);

-- ------------------------------------------------------------ reporting views
-- Stats layer = SQL views over canonical tables (v1; materialize only if LLM
-- report or chart queries demand it). Every view pins run+policy by param.

CREATE VIEW v_move_analysis AS
SELECT m.id AS move_id, m.game_id, m.ply, m.san, m.piece, m.clock_ms,
       g.source, g.rules, g.time_control, g.start_utc, g.result,
       ml.label, ml.cp_loss, ml.wc_before, ml.wc_after, ml.wc_loss,
       ml.is_sac, ml.is_only_move, ml.found_at_depth, ml.eval_run_id, ml.policy_id,
       p.id AS player_id
FROM move m
JOIN game g        ON g.id = m.game_id
JOIN move_label ml ON ml.move_id = m.id
JOIN game_player gp ON gp.game_id = g.id AND gp.color =
     (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
JOIN player p      ON p.id = gp.player_id
JOIN position pos  ON pos.id = m.played_position_id;

-- Lichess-style per-game accuracy (mirrors lila AccuracyPercent.gameAccuracy),
-- derived from cached multipv-1 evals of the standard run — pure recompute
-- (D-4), no engine work. One row per game; eval_run_id records provenance.
CREATE TABLE IF NOT EXISTS game_lichess_accuracy (
    game_id      INTEGER PRIMARY KEY REFERENCES game(id),
    eval_run_id  INTEGER NOT NULL REFERENCES eval_run(id),
    white        REAL,                        -- NULL when too few moves
    black        REAL,
    computed_utc INTEGER NOT NULL
);

CREATE VIEW v_game_accuracy AS
SELECT va.game_id, va.player_id, va.eval_run_id, va.policy_id,
       COUNT(*) AS plies,
       SUM(CASE WHEN label = 'blunder'   THEN 1 ELSE 0 END) AS blunders,
       SUM(CASE WHEN label = 'mistake'   THEN 1 ELSE 0 END) AS mistakes,
       SUM(CASE WHEN label = 'inaccuracy' THEN 1 ELSE 0 END) AS inaccuracies,
       SUM(CASE WHEN label IN ('best','excellent','brilliant','good') THEN 1 ELSE 0 END) AS good_plus,
       AVG(wc_loss) AS avg_wc_loss,
       AVG(clock_ms) AS avg_move_clock_ms
FROM v_move_analysis va
GROUP BY va.game_id, va.player_id, va.eval_run_id, va.policy_id;

-- What each linked platform publishes for its user today: live fetch from
-- the source API (per-time-class rating/best/games), cached here. The old
-- dashboard "rating" card read game_player.rating off the two most recent
-- games instead, which drifted to stale blitz numbers; see the
-- /dashboard/platform-ratings endpoint for the selection rule.
CREATE TABLE IF NOT EXISTS platform_rating (
    source      TEXT NOT NULL,           -- 'chesscom' | 'lichess'
    username    TEXT NOT NULL,
    payload     TEXT NOT NULL,           -- JSON: {time_class: {rating, best, games}}
    fetched_utc INTEGER NOT NULL,        -- epoch ms of the live fetch
    PRIMARY KEY (source, username)
);

-- One row per billed LLM completion (attempt): token counts from the
-- provider's `usage` block (OpenAI-compat) or prompt_eval/eval counts
-- (Ollama). No cost column: the money is computed at read time from these
-- counts and the price table, so editing a price re-values past usage.
CREATE TABLE IF NOT EXISTS llm_usage (
    id                INTEGER PRIMARY KEY,
    ts_utc            INTEGER NOT NULL,              -- epoch ms of the call
    self_player_id    INTEGER REFERENCES player(id), -- session the call was for (NULL: unscoped)
    purpose           TEXT NOT NULL,                 -- moment | debrief | report | chat | patterns | probe
    model             TEXT NOT NULL,
    prompt_tokens     INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,    -- includes reasoning tokens (OpenAI-compat)
    reasoning_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_hit_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_miss_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS llm_usage_ts ON llm_usage(ts_utc);

-- Per-opening documentation: one row per (eco, name) the account has played
-- (created on first view). Holds the user's own note and the cached LLM
-- explanation of that opening (keyed by language; force regenerates).
CREATE TABLE IF NOT EXISTS opening_doc (
    eco               TEXT NOT NULL,
    name              TEXT NOT NULL,
    note_md           TEXT,
    note_updated_utc  INTEGER,
    explanation_md    TEXT,
    explanation_model TEXT,
    explanation_lang  TEXT,
    explanation_utc   INTEGER,
    PRIMARY KEY (eco, name)
);

-- Nav badge acknowledgement (per session): the badge count the user has
-- already seen; the menu shows max(0, current - seen_count).
CREATE TABLE IF NOT EXISTS nav_seen (
    self_player_id INTEGER NOT NULL REFERENCES player(id),
    badge          TEXT NOT NULL CHECK (badge IN ('drills','opponents','fairplay')),
    seen_count     INTEGER NOT NULL DEFAULT 0,
    seen_utc       INTEGER NOT NULL,
    PRIMARY KEY (self_player_id, badge)
);

INSERT INTO schema_version (version, applied_utc)
VALUES (1, strftime('%s','now') * 1000);


