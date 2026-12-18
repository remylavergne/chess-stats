"""DB-persisted LLM settings (Settings page) with env + code defaults.

Storage: single-row table app_config(id=1, settings TEXT JSON). One JSON
column so adding a settings field never needs a migration. Resolution order
per key: stored row > env (CHESSSTATS_LLM_URL / CHESSSTATS_LLM_MODEL /
CHESSSTATS_EMBED_URL) > DEFAULTS — so a saved value always wins at call time
(no restart), env remains the escape hatch, and a fresh DB behaves exactly as
before this module existed.
"""
from __future__ import annotations

import json
import os
import sqlite3

from . import llm_usage

DEFAULTS: dict = {
    "llm_url": "http://localhost:8080/v1",   # any OpenAI-compat endpoint; set in Settings
    "llm_model": "qwen3.8-flash-next-iq3_s",
    # per-model LLM prices (USD per 1M tokens): {model: {input, input_cached,
    # output, peak_multiplier}}. Used to estimate the coach cost from the
    # token counts recorded in llm_usage; computed at read time so editing
    # a price re-values past usage. Empty = built-in DeepSeek defaults only.
    "llm_prices": {},
    "api_key": "",                  # sent as Authorization: Bearer <key> when set
    "api_format": "openai",         # "openai" (chat/completions) | "ollama" (/api/chat)
    "temperature": 0.4,
    "max_tokens": 2600,             # default; per-call callers may pass more
    "timeout": 180,                 # seconds
    "embed_url": "http://localhost:8081/v1/embeddings",
    "embed_model": "Qwen3-Embedding-0.6B-Q8_0.gguf",  # llama.cpp: llama serve --embedding
    # background sync: fetch+analyze+auto-debrief on a timer (per SESSION:
    # each self player's effective settings decide whether its accounts
    # sync; the server thread polls every account, no restart needed)
    "auto_sync_enabled": False,
    "auto_sync_interval_hours": 24.0,
    # auto-coach scope: a refresh analyses EVERY new game with the local
    # engine (stats, journey and drills need it) but only pays the LLM for
    # the N most recent new games — a first bulk import of thousands must
    # not queue thousands of debriefs. 0 disables auto-coach entirely;
    # per-game Debrief in the viewer stays available either way.
    "auto_coach_last_n": 20,           # 0..10000
    # opponent account watch: every handle you faced gets a live status
    # check (chess.com/lichess public API) on a timer + manually from
    # Settings. Detects closed/deleted accounts; "flagged" is not public.
    # Off by default — ~1 polite request per opponent per cycle.
    "opponent_watch_enabled": False,
    "opponent_watch_interval_hours": 168.0,   # 1..720 (weekly default)
    # database backups: VACUUM INTO snapshot in <db-dir>/backups/ on a
    # timer (Settings → backups runs one now too). Keeps the newest
    # backup_keep files. Off by default — a snapshot is ~db-size on disk.
    "backup_enabled": False,
    "backup_interval_hours": 168.0,           # 1..720 (weekly default)
    "backup_keep": 10,                        # 1..100
    # storage: delete generated coach text (moment explanations, debrief,
    # chat thread) of games older than the window. Games + engine analysis
    # are never touched. Off by default — deleting is opt-in (see purge.py)
    "purge_enabled": False,
    "purge_older_than_days": 180,   # 30..3650
    # also drop the cached position embeddings of past-window positions
    # (the Patterns cache — by far the biggest table; a refresh re-embeds
    # anything inside the window again). Same window as the text sweep.
    "purge_embeddings_enabled": False,
    # one switch for both halves of the app: the web interface (i18n) and
    # the language every coach text is generated in (debrief, moments,
    # reports, chat). Cached texts are keyed by language, so switching
    # regenerates instead of serving stale prose.
    "language": "en",                  # "en" | "fr"
}
KEYS = frozenset(DEFAULTS)
_STR_KEYS = ("llm_url", "llm_model", "api_key", "api_format",
             "embed_url", "embed_model", "language")
INT_KEYS = ("max_tokens", "timeout")


def env_overrides() -> dict:
    """The env layer: CHESSSTATS_* only override when actually set (an empty
    CHESSSTATS_EMBED_URL="" is a real override — embeddings disabled)."""
    out = {}
    if os.environ.get("CHESSSTATS_LLM_URL") is not None:
        out["llm_url"] = os.environ["CHESSSTATS_LLM_URL"]
    if os.environ.get("CHESSSTATS_LLM_MODEL") is not None:
        out["llm_model"] = os.environ["CHESSSTATS_LLM_MODEL"]
    if os.environ.get("CHESSSTATS_EMBED_URL") is not None:
        out["embed_url"] = os.environ["CHESSSTATS_EMBED_URL"]
    return out


def env_defaults() -> dict:
    """DEFAULTS with the env layer applied (the conn-less resolution used by
    scripts and tests; == what the pre-settings code resolved at import)."""
    return {**DEFAULTS, **env_overrides()}


def _loads(row) -> dict:
    if not row:
        return {}
    try:
        v = json.loads(row["settings"])
    except (ValueError, TypeError):
        return {}
    return v if isinstance(v, dict) else {}


# keys the Settings page stores per SESSION (account_config): everything
# that generates per-account text or syncs that account's games. Embeddings
# stay global: position_embedding/cluster caches key the shared vector space
# by ONE embed model. Storage (purge_*) and the database location stay
# global too — they act on the whole server's disk, not one player's data.
ACCOUNT_KEYS = frozenset({
    "llm_url", "llm_model", "api_key", "api_format", "temperature",
    "max_tokens", "timeout", "language", "llm_prices",
    "auto_sync_enabled", "auto_sync_interval_hours", "auto_coach_last_n",
})


def get_settings(conn: sqlite3.Connection) -> dict:
    """Stored JSON only, unknown keys preserved; {} when no row."""
    return _loads(conn.execute(
        "SELECT settings FROM app_config WHERE id=1").fetchone())


def get_account_settings(conn: sqlite3.Connection, self_player_id: int) -> dict:
    """Per-session overrides (account_config); {} when no row."""
    return _loads(conn.execute(
        "SELECT settings FROM account_config WHERE self_player_id=?",
        (self_player_id,)).fetchone())


def resolve(conn: sqlite3.Connection | None = None,
            self_player_id: int | None = None) -> dict:
    """Effective settings: DEFAULTS < env < global row < session row (per
    key). conn=None skips the stored layers (== env_defaults);
    self_player_id=None skips the session layer. Keys retired from DEFAULTS
    but still sitting in a stored JSON blob are dropped from the answer."""
    base = env_defaults()
    if conn is not None:
        base.update(get_settings(conn))
        if self_player_id is not None:
            base.update(get_account_settings(conn, self_player_id))
    return {k: v for k, v in base.items() if k in KEYS}


# appended to the end of every system prompt whose output is shown to the
# user; English prompts are already English, so they need nothing. The rule
# is explicit because reasoning models otherwise drift back to English
# mid-answer. Section headings move with the language: the UI renders the
# stored markdown verbatim, it never parses them.
FR_INSTRUCTION = (
    "Écris toute ta réponse en français — titre, corps et titres des "
    "sections `## ` (même ordre, même nombre) — avec le vocabulaire "
    "échiquéen français : pion, cavalier, fou, tour, dame, petit roque, "
    "grand roque, noms des ouvertures en français. Garde les notations SAN "
    "(Nxe5, O-O), les codes ECO et les FEN telles quelles. Si le reste du "
    "prompt demande de copier les titres `## ` tels quels, cette consigne "
    "l'emporte : traduis-les en français.")


def language_instruction(language: str) -> str:
    """The language tail for a system prompt ('' for English)."""
    return "" if language == "en" else "\n\n" + FR_INSTRUCTION


def current_language(conn: sqlite3.Connection | None = None,
                     self_player_id: int | None = None) -> str:
    """Coach-text language: the effective "language" setting for a session
    (falling back to the global row), coerced to "en"/"fr". conn=None
    (scripts/tests without a DB row) falls back to the env+defaults layer."""
    lang = (resolve(conn, self_player_id) if conn is not None
            else env_defaults())["language"]
    return lang if lang in ("en", "fr") else "en"


def validate(patch: dict) -> dict:
    """Coerce/validate a patch; ValueError messages become HTTP 422. Empty
    embed_url is legal (embeddings disabled, like CHESSSTATS_EMBED_URL="");
    empty llm_url is not — every chat call would fail."""
    out = {}
    for key, val in patch.items():
        if key not in KEYS:
            raise ValueError(f"unknown key: {key}")
        if key in _STR_KEYS:
            if not isinstance(val, str):
                raise ValueError(f"{key} must be a string")
            val = val.strip()
            if key == "llm_url" and not val:
                raise ValueError("llm_url must not be empty")
            if key == "api_format" and val not in ("openai", "ollama"):
                raise ValueError('api_format must be "openai" or "ollama"')
            if key == "language" and val not in ("en", "fr"):
                raise ValueError('language must be "en" or "fr"')
        elif key == "llm_prices":
            val = llm_usage.validate_prices(val)
        elif key == "temperature":
            try:
                val = float(val)
            except (TypeError, ValueError):
                raise ValueError("temperature must be a number")
            if not 0.0 <= val <= 2.0:
                raise ValueError("temperature must be between 0 and 2")
        elif key in ("auto_sync_enabled", "purge_enabled",
                     "purge_embeddings_enabled", "opponent_watch_enabled",
                     "backup_enabled"):
            if not isinstance(val, bool):
                raise ValueError(f"{key} must be a boolean")
        elif key == "purge_older_than_days":
            try:
                val = int(val)
            except (TypeError, ValueError):
                raise ValueError("purge_older_than_days must be an integer")
            if not 30 <= val <= 3650:
                raise ValueError("purge_older_than_days must be between 30 and 3650")
        elif key == "auto_coach_last_n":
            try:
                val = int(val)
            except (TypeError, ValueError):
                raise ValueError("auto_coach_last_n must be an integer")
            if not 0 <= val <= 10000:
                raise ValueError("auto_coach_last_n must be between 0 and 10000")
        elif key == "auto_sync_interval_hours":
            try:
                val = float(val)
            except (TypeError, ValueError):
                raise ValueError("auto_sync_interval_hours must be a number")
            if not 1.0 <= val <= 168.0:
                raise ValueError("auto_sync_interval_hours must be between 1 and 168")
        elif key == "opponent_watch_interval_hours":
            try:
                val = float(val)
            except (TypeError, ValueError):
                raise ValueError("opponent_watch_interval_hours must be a number")
            if not 1.0 <= val <= 720.0:
                raise ValueError("opponent_watch_interval_hours must be between 1 and 720")
        elif key == "backup_interval_hours":
            try:
                val = float(val)
            except (TypeError, ValueError):
                raise ValueError("backup_interval_hours must be a number")
            if not 1.0 <= val <= 720.0:
                raise ValueError("backup_interval_hours must be between 1 and 720")
        elif key == "backup_keep":
            try:
                val = int(val)
            except (TypeError, ValueError):
                raise ValueError("backup_keep must be an integer")
            if not 1 <= val <= 100:
                raise ValueError("backup_keep must be between 1 and 100")
        elif key in INT_KEYS:
            try:
                val = int(val)
            except (TypeError, ValueError):
                raise ValueError(f"{key} must be an integer")
            lo, hi = ((64, 32000) if key == "max_tokens" else (5, 600))
            if not lo <= val <= hi:
                raise ValueError(f"{key} must be between {lo} and {hi}")
        out[key] = val
    return out


def save_settings(conn: sqlite3.Connection, patch: dict) -> dict:
    """Validate, merge over the stored JSON, commit; returns the merged
    stored row (not the resolved view)."""
    clean = validate(patch)
    merged = {**get_settings(conn), **clean}
    conn.execute(
        "INSERT INTO app_config (id, settings) VALUES (1,?)"
        " ON CONFLICT(id) DO UPDATE SET settings=excluded.settings",
        (json.dumps(merged),))
    conn.commit()
    return merged


def save_account_settings(conn: sqlite3.Connection, self_player_id: int,
                          patch: dict) -> dict:
    """Per-session overrides: validate (and reject keys that are not
    account-scoped — storage and the db location act on the whole server),
    merge over the session's stored JSON, commit; returns the merged row."""
    for key in patch:
        if key not in ACCOUNT_KEYS:
            raise ValueError(f"{key} is not an account-scoped setting")
    clean = validate(patch)
    merged = {**get_account_settings(conn, self_player_id), **clean}
    conn.execute(
        "INSERT INTO account_config (self_player_id, settings) VALUES (?,?)"
        " ON CONFLICT(self_player_id)"
        " DO UPDATE SET settings=excluded.settings",
        (self_player_id, json.dumps(merged)))
    conn.commit()
    return merged
