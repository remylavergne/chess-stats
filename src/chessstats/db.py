"""Database bootstrap: apply schema, pragmas, schema_version check."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import chess

SCHEMA_PATH = Path(__file__).resolve().parents[2] / "design" / "schema.sql"

PRAGMAS = (
    "PRAGMA journal_mode = WAL;",
    "PRAGMA foreign_keys = ON;",
    "PRAGMA synchronous = NORMAL;",
)


def open_db(path: str | Path, *, create: bool = True,
            check_same_thread: bool = True) -> sqlite3.Connection:
    """Open (and migrate if empty) the SQLite database. Follows any
    .location redirect first, so scripts and workers pointed at a location
    the library has left still reach the live file (see relocation in
    /settings/db)."""
    path = resolve_db_location(path)
    conn = sqlite3.connect(str(path), check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    for p in PRAGMAS:
        conn.execute(p)
    current = conn.execute(
        "SELECT MAX(version) FROM schema_version"
    ).fetchone()[0] if _has_schema(conn) else None
    if current is None:
        if not create:
            raise RuntimeError(f"no schema in {path}")
        conn.executescript(SCHEMA_PATH.read_text())
    elif current != 1:
        raise RuntimeError(f"unsupported schema_version {current}")
    _ensure_tables(conn)
    _ensure_columns(conn)
    _ensure_coach_pk(conn)
    _ensure_job_kinds(conn)
    return conn


def session_for(conn: sqlite3.Connection, username: str) -> "dict | None":
    """Resolve a handle OR a profile name to its canonical self player:
    {"self_player_id": int, "names": {source: username}}; None = unknown.
    Handle lookup wins (account rows); a profile created with no linked
    handle yet resolves through its player.name. Link direction:
    account.self_player_id points every row of the session at one self
    player; the legacy a.id=p.account_id edge keeps pre-backfill rows
    resolvable."""
    row = conn.execute(
        """SELECT p.id AS pid FROM player p
           JOIN account a ON (a.self_player_id = p.id OR a.id = p.account_id)
           WHERE a.username=? AND p.kind='self' LIMIT 1""",
        (username,)).fetchone()
    if row is None:
        row = conn.execute(
            """SELECT id AS pid FROM player
               WHERE kind='self' AND name=? COLLATE NOCASE LIMIT 1""",
            (username,)).fetchone()
    if row is None:
        return None
    pid = row["pid"]
    names = {r["source"]: r["username"] for r in conn.execute(
        """SELECT source, username FROM account
           WHERE self_player_id=? OR id=(SELECT account_id FROM player WHERE id=?)""",
        (pid, pid))}
    return {"self_player_id": pid, "names": names}


def location_file(path: str | Path) -> Path:
    """Sidecar that records where a database lives when it has been moved
    (the app keeps a redirect at every location it has occupied, so the
    startup --db default keeps finding the current file)."""
    return Path(str(path) + ".location")


def resolve_db_location(start: str | Path) -> Path:
    """Follow .location redirects from the startup path to the database the
    server should actually open."""
    p = Path(start)
    seen = set()
    for _ in range(16):
        rp = p.resolve()
        if rp in seen:
            raise RuntimeError(f"database location cycle at {rp}")
        seen.add(rp)
        loc = location_file(p)
        if loc.is_file():
            nxt = loc.read_text().strip()
            if nxt and Path(nxt) != p:
                p = Path(nxt)
                continue
        return rp
    raise RuntimeError(f"database location redirect chain too long from {start}")


ADDITIVE_V1 = {  # column -> table; safe in-place additions under schema v1
    "game": ["start_fen TEXT", "is_reference INTEGER NOT NULL DEFAULT 0"],
    # opponent country flags: ISO 3166-1 alpha-2 read from the public profile
    # (chess.com "country" URL / lichess profile.flag); checked_utc marks a
    # profile read so a no-country answer is not refetched every pass
    "player": ["country TEXT", "country_checked_utc INTEGER"],
    "coach_report": ["title TEXT", "lang TEXT NOT NULL DEFAULT 'en'",
                     "player_id INTEGER REFERENCES player(id)"],
    # generated coach text is keyed by language: a row written for one
    # language must never be served as if it were the other. Existing rows
    # were all generated in English.
    "game_coach": ["lang TEXT NOT NULL DEFAULT 'en'"],
    "moment_coach": ["lang TEXT NOT NULL DEFAULT 'en'"],
    "habit_coach": ["lang TEXT NOT NULL DEFAULT 'en'"],
    # vectors are keyed by (model, describe() version): a richer descriptor is a
    # different text, so old rows are stale and re-embed. Default 0 = pre-version
    "position_embedding": ["dver INTEGER NOT NULL DEFAULT 0"],
    # multi-source sessions: every account row of one session points at the
    # session's canonical self player (the handle created first)
    "account": ["self_player_id INTEGER REFERENCES player(id)"],
    # the storage sweep also counts the embedded positions it drops
    "purge_run": ["embed_positions_purged INTEGER NOT NULL DEFAULT 0",
                  "stale_vectors_purged INTEGER NOT NULL DEFAULT 0"],
    # drill solve speed: last graded solve time per position, and the daily
    # sums over solved (hit) drills for the average — 0 means "no time kept"
    "drill_state": ["last_solve_ms INTEGER",
                    # one-shot queue boost: "drill this pattern" (habits
                    # bridge) pulls positions to the front of the deck; the
                    # next graded attempt consumes it (priority=0)
                    "priority INTEGER NOT NULL DEFAULT 0"],
    "drill_day": ["solve_ms INTEGER NOT NULL DEFAULT 0",
                  "solve_n INTEGER NOT NULL DEFAULT 0"],
    # the closed-account report wants to know WHEN a handle flipped to
    # closed/gone, not just that it is; rows already bad at add time
    # (feature shipped same session) date to first detection below
    "opponent_watch": ["last_status_utc INTEGER",
                       # id anchor for rename-resistant tracking (see DDL)
                       "site_id TEXT"],
    # live moment-generation progress ({"done": n, "total": m}) for the
    # global activity indicator; NULL when idle
    "coach_request": ["progress TEXT"],
}

# tables added to v1 after first release: dev DBs keep their data, fresh
# DBs get them from schema.sql and this is a no-op
ADDITIVE_TABLES_V1 = {
    "game_coach": """
CREATE TABLE IF NOT EXISTS game_coach (
    game_id       INTEGER NOT NULL REFERENCES game(id),
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,
    stats_payload TEXT NOT NULL,
    lang          TEXT NOT NULL DEFAULT 'en',
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (game_id, lang)
);""",
    "moment_coach": """
CREATE TABLE IF NOT EXISTS moment_coach (
    game_id       INTEGER NOT NULL REFERENCES game(id),
    ply           INTEGER NOT NULL,
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,
    stats_payload TEXT NOT NULL,
    lang          TEXT NOT NULL DEFAULT 'en',
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (game_id, ply, lang)
);""",
    "coach_request": """
CREATE TABLE IF NOT EXISTS coach_request (
    game_id       INTEGER PRIMARY KEY REFERENCES game(id),
    status        TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
    error         TEXT,
    progress      TEXT,
    requested_utc INTEGER NOT NULL,
    updated_utc   INTEGER NOT NULL
);""",
    "habit_coach": """
CREATE TABLE IF NOT EXISTS habit_coach (
    player_id     INTEGER NOT NULL REFERENCES player(id),
    model         TEXT NOT NULL,
    title         TEXT,
    body_md       TEXT NOT NULL,
    stats_payload TEXT NOT NULL,
    lang          TEXT NOT NULL DEFAULT 'en',
    fit_utc       INTEGER NOT NULL,
    updated_utc   INTEGER NOT NULL,
    PRIMARY KEY (player_id, lang)
);""",
    "account_config": """
CREATE TABLE IF NOT EXISTS account_config (
    self_player_id INTEGER PRIMARY KEY REFERENCES player(id),
    settings       TEXT NOT NULL
);""",
    "game_lichess_accuracy": """
CREATE TABLE IF NOT EXISTS game_lichess_accuracy (
    game_id      INTEGER PRIMARY KEY REFERENCES game(id),
    eval_run_id  INTEGER NOT NULL REFERENCES eval_run(id),
    white        REAL,
    black        REAL,
    computed_utc INTEGER NOT NULL
);""",
    "app_config": """
CREATE TABLE IF NOT EXISTS app_config (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    settings TEXT NOT NULL
);""",
    "drill_state": """
CREATE TABLE IF NOT EXISTS drill_state (
    move_id      INTEGER PRIMARY KEY REFERENCES move(id),
    due_utc      INTEGER NOT NULL,
    lapses       INTEGER NOT NULL DEFAULT 0,
    successes    INTEGER NOT NULL DEFAULT 0,
    interval_min INTEGER NOT NULL DEFAULT 0,
    last_utc     INTEGER,
    last_result  TEXT
);""",
    "drill_day": """
CREATE TABLE IF NOT EXISTS drill_day (
    day   TEXT NOT NULL PRIMARY KEY,          -- local YYYY-MM-DD
    drills INTEGER NOT NULL DEFAULT 0,        -- graded attempts (practice excluded)
    hits   INTEGER NOT NULL DEFAULT 0
);""",
    "game_visit": """
CREATE TABLE IF NOT EXISTS game_visit (
    game_id    INTEGER NOT NULL REFERENCES game(id),
    player_id  INTEGER NOT NULL REFERENCES player(id),
    opened_utc INTEGER NOT NULL,
    PRIMARY KEY (game_id, player_id)
);""",
    "game_chat": """
CREATE TABLE IF NOT EXISTS game_chat (
    id          INTEGER PRIMARY KEY,
    game_id     INTEGER NOT NULL REFERENCES game(id),
    role        TEXT NOT NULL CHECK (role IN ('user','coach')),
    content     TEXT NOT NULL,
    focus_ply   INTEGER,                    -- move the turn was about (NULL = whole game)
    facts_pack  TEXT,                       -- JSON: audit digest of the context the coach turn used
    created_utc INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS game_chat_game ON game_chat(game_id, id);""",
    "purge_run": """
CREATE TABLE IF NOT EXISTS purge_run (
    id           INTEGER PRIMARY KEY,
    run_utc      INTEGER NOT NULL,
    days         INTEGER NOT NULL,           -- retention window the run used
    games_purged INTEGER NOT NULL,           -- games whose coach notes were cleared
    embed_positions_purged INTEGER NOT NULL DEFAULT 0,
    stale_vectors_purged INTEGER NOT NULL DEFAULT 0
);""",
    "game_favorite": """
CREATE TABLE IF NOT EXISTS game_favorite (
    game_id       INTEGER NOT NULL REFERENCES game(id),
    player_id     INTEGER NOT NULL REFERENCES player(id),
    favorited_utc INTEGER NOT NULL,
    PRIMARY KEY (game_id, player_id)
);""",
    "opponent_watch": """
CREATE TABLE IF NOT EXISTS opponent_watch (
    source           TEXT NOT NULL,          -- 'chesscom' | 'lichess'
    username         TEXT NOT NULL,          -- same handle on both sites = 2 rows
    status           TEXT NOT NULL,          -- open | closed | gone | unknown
    status_detail    TEXT,                   -- chess.com status / lichess 'disabled'
    site_id          TEXT,                   -- account id at the first good sighting:
                                             -- chess.com player_id / lichess id. Never
                                             -- overwritten: it anchors the tracked
                                             -- account across renames (lichess lookups
                                             -- go by id; a chess.com handle answering
                                             -- with a different id is a recycled/
                                             -- renamed-away shell, not the tracked
                                             -- account)
    last_online      INTEGER,                -- ms, when the site reports it
    first_seen_utc   INTEGER NOT NULL,       -- first sweep that recorded it
    last_checked_utc INTEGER NOT NULL,       -- last sweep that resolved it
    last_status_utc  INTEGER,                -- when the status last CHANGED;
                                             -- first-seen as closed/gone counts
    PRIMARY KEY (source, username)
);""",
    "llm_usage": """
CREATE TABLE IF NOT EXISTS llm_usage (
    id                INTEGER PRIMARY KEY,
    ts_utc            INTEGER NOT NULL,
    self_player_id    INTEGER REFERENCES player(id),
    purpose           TEXT NOT NULL,
    model             TEXT NOT NULL,
    prompt_tokens     INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_hit_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_miss_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS llm_usage_ts ON llm_usage(ts_utc);""",
    "platform_rating": """
CREATE TABLE IF NOT EXISTS platform_rating (
    source      TEXT NOT NULL,           -- 'chesscom' | 'lichess'
    username    TEXT NOT NULL,
    payload     TEXT NOT NULL,           -- JSON: {time_class: {rating, best, games}}
    fetched_utc INTEGER NOT NULL,        -- epoch ms of the live fetch
    PRIMARY KEY (source, username)
);""",
    "opening_doc": """
CREATE TABLE IF NOT EXISTS opening_doc (
    eco               TEXT NOT NULL,
    name              TEXT NOT NULL,
    note_md           TEXT,              -- user's own documentation
    note_updated_utc  INTEGER,
    explanation_md    TEXT,              -- cached LLM explanation
    explanation_model TEXT,
    explanation_lang  TEXT,
    explanation_utc   INTEGER,
    PRIMARY KEY (eco, name)
);""",
    "nav_seen": """
CREATE TABLE IF NOT EXISTS nav_seen (
    self_player_id INTEGER NOT NULL REFERENCES player(id),
    badge          TEXT NOT NULL CHECK (badge IN ('drills','opponents','fairplay')),
    seen_count     INTEGER NOT NULL DEFAULT 0,
    seen_utc       INTEGER NOT NULL,
    PRIMARY KEY (self_player_id, badge)
);""",
    "maia_move": """
CREATE TABLE IF NOT EXISTS maia_move (
    position_id INTEGER NOT NULL REFERENCES position(id),
    model       TEXT NOT NULL,           -- 'maia3-5m' (CSSLab/maia3 5M)
    self_elo    INTEGER NOT NULL,        -- rating the mover was conditioned on
    oppo_elo    INTEGER NOT NULL,        -- rating the opponent was conditioned on
    top1_uci    TEXT NOT NULL,           -- Maia's single most likely move
    top1_prob   REAL,
    top3_uci    TEXT,                    -- space-separated, up to 3 uci
    created_utc INTEGER NOT NULL,
    PRIMARY KEY (position_id, model, self_elo, oppo_elo)
);""",
}


def _ensure_columns(conn: sqlite3.Connection) -> None:
    """Backfill columns added to v1 after first release (dev DBs keep their
    data; fresh DBs get them from schema.sql and this is a no-op)."""
    for table, cols in ADDITIVE_V1.items():
        have = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
        if not have:
            continue
        added = False
        for col in cols:
            if col.split()[0] not in have:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col}")
                added = True
        if added and table == "game":
            conn.execute(
                """UPDATE game SET start_fen = (
                       SELECT p.fen FROM move m JOIN position p
                         ON p.id = m.played_position_id
                       WHERE m.game_id = game.id AND m.ply = 0)
                   WHERE start_fen IS NULL""")
            conn.execute(
                "UPDATE game SET start_fen = NULL WHERE start_fen = ?",
                (chess.STARTING_FEN,))
        if added and table == "account":
            # pre-link sessions: every existing account already owns its own
            # self player, so it IS the session's canonical one
            conn.execute(
                """UPDATE account SET self_player_id = (
                       SELECT id FROM player
                       WHERE account_id = account.id AND kind='self')""")
        if added and table == "opponent_watch":
            # rows already bad when the column was added: the check that
            # found them bad is the only honest date we have
            conn.execute(
                """UPDATE opponent_watch
                   SET last_status_utc = last_checked_utc
                   WHERE status IN ('closed','gone') AND last_status_utc IS NULL""")
        conn.commit()


def _ensure_tables(conn: sqlite3.Connection) -> None:
    """Create tables added to v1 after first release (idempotent)."""
    for ddl in ADDITIVE_TABLES_V1.values():
        conn.executescript(ddl)
    conn.commit()


# the coach-text cache is keyed by language, so the primary key must include
# lang: with the old PK (game_id / (game_id, ply) / player_id) generating the
# same text in the other language silently overwrote the existing row.
# SQLite has no ALTER PRIMARY KEY — rebuild in place (rename, recreate with
# the target DDL, copy, drop). Nothing references these tables, so the
# rename rewrites no FK clauses.
_COACH_PK_V1 = {
    "game_coach": {"game_id", "lang"},
    "moment_coach": {"game_id", "ply", "lang"},
    "habit_coach": {"player_id", "lang"},
}


def _ensure_coach_pk(conn: sqlite3.Connection) -> None:
    for table, target in _COACH_PK_V1.items():
        info = conn.execute(f"PRAGMA table_info({table})").fetchall()
        if not info or {r["name"] for r in info if r["pk"]} == target:
            continue
        cols = ", ".join(r["name"] for r in info)
        conn.execute(f"ALTER TABLE {table} RENAME TO {table}_old")
        conn.executescript(ADDITIVE_TABLES_V1[table])
        conn.execute(
            f"INSERT INTO {table} ({cols}) SELECT {cols} FROM {table}_old")
        conn.execute(f"DROP TABLE {table}_old")
    conn.commit()


# job.kind grew over time ('opponent_sweep', 'subject_check',
# 'country_sweep'). SQLite cannot edit a CHECK, so existing DBs rebuild job
# in place (same rename/copy pattern as _ensure_coach_pk; nothing references
# job, so no FK clauses get rewritten). _JOB_KINDS is the single source of
# truth: the rebuild fires whenever the live CHECK is missing any known kind.
_JOB_KINDS = ("fetch", "ingest", "analyze", "embed", "cluster", "report",
              "opponent_sweep", "subject_check", "country_sweep", "habit_fit",
              "reference_build")


def _job_ddl() -> str:
    kinds = ",".join(f"'{k}'" for k in _JOB_KINDS)
    return f"""
CREATE TABLE job (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ({kinds})),
    status      TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
    params      TEXT,
    cursor      TEXT,
    error       TEXT,
    created_utc INTEGER NOT NULL,
    started_utc INTEGER,
    finished_utc INTEGER
);"""


def _ensure_job_kinds(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='job'"
    ).fetchone()
    if row is None:
        return
    sql = row["sql"] or ""
    if all(f"'{k}'" in sql for k in _JOB_KINDS):
        return
    conn.execute("DROP INDEX IF EXISTS job_status")
    cols = ("id, kind, status, params, cursor, error,"
            " created_utc, started_utc, finished_utc")
    conn.execute("ALTER TABLE job RENAME TO job_old")
    conn.executescript(_job_ddl())
    conn.execute(f"INSERT INTO job ({cols}) SELECT {cols} FROM job_old")
    conn.execute("DROP TABLE job_old")
    conn.execute("CREATE INDEX IF NOT EXISTS job_status ON job(kind, status)")
    conn.commit()


def _has_schema(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'"
    ).fetchone()
    return row is not None
