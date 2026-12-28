"""FastAPI app (P4 backend of pipeline-mvp).

Reads are plain SQL. Writes go through background jobs (kind in job table):
  POST /refresh  -> fetch changed archives + ingest + (optionally) analyze
Endpoints mirror docs/pipeline-mvp.md. The DB is the single source of truth;
the engine cache makes refresh cheap (D-11).
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import urllib.request
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel
import chess

from .analysis import STANDARD_PARAMS, BRILLIANT_PARAMS, Analyzer
from .db import location_file, open_db, resolve_db_location, session_for
from .engine.stockfish import StockfishPool
from .explain import MoveFacts, render
from .ingest import Ingestor
from .labeling import ChessComLikeV2, accuracy_from_losses
from .opening import assign_openings
from . import coach
from . import countries
from . import backups
from . import drills
from . import book as bookmod
from . import fairplay
from . import gamechat
from . import gameno
from . import habit
from . import lichess_acc
from . import llm_config
from . import llm_usage
from . import nav
from . import opponents
from . import opening_library
from . import purge
from . import reference
from . import report
from . import stats
from . import deep_analysis
from . import journey
from . import subject
from . import wipe
from .sources.chesscom import ChessComAdapter
from .sources.lichess import LichessAdapter

DEFAULT_DB = Path("var/chessstats.db")
UA = {"User-Agent": "chess-stats/0.1 (personal coach)"}


_PLATFORM_RATING_TTL_MS = 6 * 3600 * 1000


def _platform_rating_row(source: str, username: str, payload: dict,
                         fetched_utc: int, stale: bool) -> Optional[dict]:
    """Selection rule: the time class with most games (tie → higher rating);
    0-game provisional perfs and missing ratings are skipped. None when the
    platform publishes nothing usable."""
    cands = [(tc, v) for tc, v in payload.items()
             if isinstance(v, dict) and (v.get("games") or 0) > 0
             and v.get("rating") is not None]
    if not cands:
        return None
    tc, v = max(cands, key=lambda kv: (kv[1]["games"], kv[1]["rating"] or 0))
    return {"source": source, "username": username, "time_class": tc,
            "rating": v["rating"], "best": v.get("best"), "games": v["games"],
            "fetched_utc": fetched_utc, "stale": stale}


class RefreshBody(BaseModel):
    username: str
    analyze: bool = True


class OpponentSweepBody(BaseModel):
    # handles checked per run: never-checked ones first, then oldest-known
    # (549 opponents today => one weekly run refreshes everyone; raising it
    # only re-verified faster, never in bursts)
    max_new: int = 600


class AccountWipeBody(BaseModel):
    # danger zone: whose data goes, and whether the session's settings row
    # goes with it
    username: str
    also_settings: bool = False


class SubjectCheckBody(BaseModel):
    # fair-play subject check: which third-party handle to fetch + analyze,
    # and how many recent games to sample
    source: str                # 'chesscom' | 'lichess'
    username: str
    limit: int = 20


class SubjectCancelBody(BaseModel):
    # stop a queued/running subject check job
    job_id: int


class SessionLinkBody(BaseModel):
    username: str                 # any handle of an existing session
    add_source: str = "lichess"   # site of the new handle
    add_username: str


class ProfileCreateBody(BaseModel):
    name: str  # profile display name — the entity identity, not a site handle


class SessionRenameBody(BaseModel):
    display_name: str  # new profile display name


class NavSeenBody(BaseModel):
    account: str
    badge: str  # 'drills' | 'opponents' | 'fairplay'


def _check_profile_name(conn: sqlite3.Connection, name: str,
                        exclude_pid: int | None = None) -> str:
    """Validate a profile display name: 1-64 chars stripped, unique among
    self profiles (case-insensitive — the login screen types free text),
    and never a linked handle (handles keep their own namespace —
    session_for resolves handles first). Returns stripped."""
    name = name.strip()
    if not name or len(name) > 64:
        raise HTTPException(422, "profile name must be 1-64 characters")
    q = "SELECT 1 FROM player WHERE kind='self' AND name=? COLLATE NOCASE"
    args = [name]
    if exclude_pid is not None:
        q += " AND id != ?"
        args.append(exclude_pid)
    if conn.execute(q, args).fetchone():
        raise HTTPException(422, f"another profile already uses {name!r}")
    if conn.execute("SELECT 1 FROM account WHERE username=? COLLATE NOCASE"
                    " LIMIT 1", (name,)).fetchone():
        raise HTTPException(422,
                            f"{name!r} is already a linked handle — "
                            "profile names stay clear of handles")
    return name


class ReportBody(BaseModel):
    account: str
    days: int = 30
    policy: str = "chesscom_like_v2"


class CoachBody(BaseModel):
    regenerate: bool = False


class HabitFitBody(BaseModel):
    k: int = 14


class ChatBody(BaseModel):
    account: str
    question: str
    focus_ply: int | None = None


class OpeningNoteBody(BaseModel):
    account: str
    eco: str
    name: str
    note_md: str = ""


class OpeningExplainBody(BaseModel):
    account: str
    eco: str
    name: str
    policy: str = "chesscom_like_v2"
    regenerate: bool = False


class DrillAttempt(BaseModel):
    account: str
    move_id: int
    uci: str
    practice: bool = False
    solve_ms: int | None = None


class DrillFocusMove(BaseModel):
    game_id: int
    ply: int


class DrillFocus(BaseModel):
    account: str
    moves: list[DrillFocusMove]


class SettingsBody(BaseModel):
    settings: dict


class DbLocationBody(BaseModel):
    path: str
    mode: str = "move"           # "move" = copy current data | "new" = empty db


# --------------------------------------------------------------------- jobs

class JobStore:
    """Job rows read/written on short-lived connections: the refresh worker
    thread and request threads never share a sqlite connection. db_path may
    be a callable so a relocated database is picked up without a restart."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = db_path

    def _conn(self) -> sqlite3.Connection:
        path = self.db_path() if callable(self.db_path) else self.db_path
        conn = open_db(path)
        conn.execute("PRAGMA busy_timeout = 15000;")
        return conn

    def create(self, kind: str, params: dict) -> int:
        conn = self._conn()
        try:
            cur = conn.execute(
                "INSERT INTO job(kind,status,params,created_utc) VALUES (?,?,?,?)",
                (kind, "queued", json.dumps(params), int(time.time() * 1000)))
            conn.commit()
            return cur.lastrowid
        finally:
            conn.close()

    def start(self, job_id: int) -> None:
        conn = self._conn()
        try:
            conn.execute(
                "UPDATE job SET status='running', started_utc=? WHERE id=?",
                (int(time.time() * 1000), job_id))
            conn.commit()
        finally:
            conn.close()

    def update_cursor(self, job_id: int, cursor: dict) -> None:
        """Best-effort live progress for a long-running job."""
        conn = self._conn()
        try:
            conn.execute("UPDATE job SET cursor=? WHERE id=?",
                         (json.dumps(cursor), job_id))
            conn.commit()
        finally:
            conn.close()

    def finish(self, job_id: int, status: str, error: Optional[str] = None,
               cursor: Optional[dict] = None) -> None:
        conn = self._conn()
        try:
            conn.execute(
                "UPDATE job SET status=?, finished_utc=?, error=?, cursor=? WHERE id=?",
                (status, int(time.time() * 1000), error,
                 json.dumps(cursor) if cursor else None, job_id))
            conn.commit()
        finally:
            conn.close()

    def get(self, job_id: int) -> Optional[dict]:
        conn = self._conn()
        try:
            r = conn.execute("SELECT * FROM job WHERE id=?", (job_id,)).fetchone()
            return dict(r) if r else None
        finally:
            conn.close()


# ------------------------------------------------------------------- server

class ApiPrefixMiddleware:
    """The web app fetches /api/*; vite dev proxies that with the prefix
    stripped. When FastAPI also serves the built SPA it must do the same
    rewrite itself so both dev and prod use identical fetch paths."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            p = scope["path"]
            if p == "/api" or p.startswith("/api/"):
                scope["path"] = p[4:] or "/"
        await self.app(scope, receive, send)


def create_app(db_path: str | Path = DEFAULT_DB,
               adapter_factory=ChessComAdapter,
               lichess_adapter_factory=LichessAdapter,
               standard_params: dict = STANDARD_PARAMS,
               brilliant_params: dict = BRILLIANT_PARAMS,
               fit_habits: bool = True,
               auto_coach: bool = True,
               start_auto_sync: bool = True,
               sync_poll_seconds: float = 60.0) -> FastAPI:
    app = FastAPI(title="chess-stats", version="0.1")
    app.add_middleware(
        CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["*"], allow_headers=["*"])
    app.add_middleware(ApiPrefixMiddleware)

    # every db access goes through current_db(): a relocation (Settings →
    # Database) re-points it live, and a .location redirect at the old path
    # makes the startup --db default follow the file on the next boot
    db_home = resolve_db_location(db_path)
    if db_home != Path(db_path).resolve() and not db_home.exists():
        raise RuntimeError(
            f"database redirect at {db_path} points to {db_home}, "
            "which no longer exists — fix or delete the .location file")
    _db = {"path": db_home}

    def current_db() -> Path:
        return _db["path"]

    conn = open_db(db_home)                      # startup/schema bootstrap
    # a server restart kills any in-flight coach thread: its queued/running
    # rows would otherwise hang the UI poll forever
    conn.execute(
        "UPDATE coach_request SET status='failed', "
        "error='interrupted by restart', updated_utc=? "
        "WHERE status IN ('queued','running')", (int(time.time() * 1000),))
    # every job kind (fetch, opponent_sweep, subject_check) runs in a thread
    # of this process and dies with it: a stale queued/running row would
    # otherwise pin /sync/status to "running" forever (UI chip stuck,
    # every sync/backup/wipe answering 409) or be "reused" by a subject
    # check click. None can survive a restart.
    conn.execute(
        "UPDATE job SET status='failed', error='interrupted by restart', "
        "finished_utc=? "
        "WHERE status IN ('queued','running')",
        (int(time.time() * 1000),))
    conn.commit()
    conn.close()
    jobs = JobStore(current_db)
    _job_lock = threading.Lock()
    _pool_lock = threading.Lock()
    _REFERENCE_BUILD_LOCK = threading.Lock()
    _OPPONENT_SWEEP_LOCK = threading.Lock()
    _COUNTRY_SWEEP_LOCK = threading.Lock()
    _pool: Optional[StockfishPool] = None

    def pool() -> StockfishPool:
        nonlocal _pool
        with _pool_lock:
            if _pool is None:
                _pool = StockfishPool(
                    reference.default_workers(), hash_mb=384)
            return _pool

    def get_conn():
        # sync endpoints run in a threadpool: one short-lived conn per call.
        # setup/teardown may land on different pool threads, so thread
        # affinity is relaxed; the conn is never shared across requests.
        c = open_db(current_db(), check_same_thread=False)
        c.execute("PRAGMA busy_timeout = 15000;")
        try:
            yield c
        finally:
            c.close()

    # ------------------------------------------------------------- queries

    @app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @app.get("/accounts")
    def accounts_list(conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        """Known library owners (one row per SESSION, whichever handle was
        created first), for the login screen and the header switcher.
        Read-only: browsing under a name never writes until a game is opened."""
        return [dict(r) for r in conn.execute(
            """SELECT p.id AS self_player_id,
                      p.source_username AS username,
                      p.name AS display_name,
                      (SELECT a.username FROM account a
                        WHERE a.self_player_id=p.id AND a.source='chesscom')
                          AS chesscom_username,
                      (SELECT a.username FROM account a
                        WHERE a.self_player_id=p.id AND a.source='lichess')
                          AS lichess_username,
                      COUNT(DISTINCT gp.game_id) AS games,
                      COUNT(DISTINCT CASE WHEN g.source='chesscom'
                                          THEN gp.game_id END) AS chesscom_games,
                      COUNT(DISTINCT CASE WHEN g.source='lichess'
                                          THEN gp.game_id END) AS lichess_games,
                      MAX(g.start_utc) AS last_utc
               FROM player p
               LEFT JOIN game_player gp ON gp.player_id = p.id
               LEFT JOIN game g ON g.id = gp.game_id
               WHERE p.kind='self'
               GROUP BY p.id
               ORDER BY last_utc DESC, p.id ASC""")]

    @app.post("/profiles")
    def profile_create(body: ProfileCreateBody,
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Create a profile: the entity's identity (display name) exists
        first; site handles are linked afterwards (POST /sessions or
        Settings → This account). A profile with no handle yet is valid —
        it simply has nothing to import until a handle is linked."""
        name = _check_profile_name(conn, body.name)
        with _job_lock:
            cur = conn.execute(
                "INSERT INTO player(name, kind) VALUES(?, 'self')", (name,))
            pid = cur.lastrowid
            conn.commit()
        return {"self_player_id": pid, "display_name": name, "names": {}}

    @app.patch("/sessions/{self_player_id}")
    def session_rename(self_player_id: int, body: SessionRenameBody,
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Rename a profile (its display name). Linked handles keep
        resolving to the same session; the old name stops resolving."""
        row = conn.execute("SELECT name FROM player"
                           " WHERE id=? AND kind='self'",
                           (self_player_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "no such profile")
        name = _check_profile_name(conn, body.display_name,
                                   exclude_pid=self_player_id)
        with _job_lock:
            conn.execute("UPDATE player SET name=? WHERE id=?",
                         (name, self_player_id))
            conn.commit()
        return {"self_player_id": self_player_id, "display_name": name,
                "names": session_for(conn, name)["names"]}

    @app.post("/sessions")
    def session_link(
        body: SessionLinkBody,
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> dict:
        """Link a second-site handle to an existing session. Validates the new
        handle against its site's public API before touching the DB."""
        if body.add_source not in ("chesscom", "lichess"):
            raise HTTPException(422, f"unknown source {body.add_source!r}")
        sess = session_for(conn, body.username)
        if sess is None:
            raise HTTPException(404, "no such session (unknown username)")
        for r in conn.execute("SELECT username FROM account WHERE source=?",
                              (body.add_source,)):
            if r["username"] == body.add_username:
                raise HTTPException(422, "that username is already linked")
        if body.add_source == "lichess":
            try:
                lichess_adapter_factory().validate_account(body.add_username)
            except LookupError:
                raise HTTPException(422, "no such lichess account") from None
            except httpx.HTTPError as exc:
                raise HTTPException(502, f"lichess unreachable: {exc}") from None
        else:
            try:
                adapter_factory().validate_account(body.add_username)
            except LookupError:
                raise HTTPException(422, "no such chess.com account") from None
            except httpx.HTTPError as exc:
                raise HTTPException(502, f"chess.com unreachable: {exc}") from None
        with _job_lock:
            conn.execute(
                """INSERT INTO account(source, username, self_player_id, added_utc)
                   VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))""",
                (body.add_source, body.add_username, sess["self_player_id"]))
            conn.commit()
        return {"self_player_id": sess["self_player_id"],
                "names": session_for(conn, body.username)["names"]}

    @app.delete("/sessions/{self_player_id}/source")
    def session_unlink(
        self_player_id: int,
        source: str,
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> dict:
        """Unlink one handle from a session: the account row goes, imported
        games and players stay (they belong to the session, not the handle).
        Refuses to remove the session's last handle."""
        rows = conn.execute(
            "SELECT source FROM account WHERE self_player_id=?",
            (self_player_id,)).fetchall()
        if not any(r["source"] == source for r in rows):
            raise HTTPException(404, f"session has no {source} handle")
        if len(rows) <= 1:
            raise HTTPException(422, "session must keep at least one handle")
        with _job_lock:
            acc = conn.execute("SELECT id FROM account WHERE self_player_id=?"
                               " AND source=?", (self_player_id, source)).fetchone()
            # the canonical self player's account_id may point at the row
            # going away: detach it, the player (and every game row hanging
            # off it) stays
            conn.execute("UPDATE player SET account_id=NULL WHERE account_id=?",
                         (acc["id"],))
            conn.execute("DELETE FROM account WHERE id=?", (acc["id"],))
            conn.commit()
        return {"ok": True, "kept_sources": [r["source"] for r in rows
                                             if r["source"] != source]}

    @app.get("/games")
    def list_games(
        account: Optional[str] = None,
        time_class: Optional[str] = None,
        limit: int = Query(50, le=2000),
        offset: int = 0,
        policy: str = "chesscom_like_v2",
        site: str = "all",
        result: str = "all",
        flag: str = "all",
        analysis: str = "all",
        debrief: str = "all",
        seen: str = "all",
        fav: str = "all",
        rated: str = "all",
        q: Optional[str] = None,
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> list[dict]:
        where, params, me = _game_list_where(conn, account, time_class, site,
                                             result, analysis, debrief, seen,
                                             fav, q, flag, rated)
        clause = ("WHERE " + " AND ".join(where)) if where else ""
        if flag in ("flagged", "clear"):
            # the fair-play verdict is an engine judgment computed in Python:
            # resolve the matching ids first, then page over them (the list is
            # already in end_utc DESC order)
            page_ids = _game_flagged_clear_ids(conn, account, time_class, site,
                                               result, analysis, debrief, seen,
                                               fav, q, policy, flag, rated)
            page_ids = page_ids[offset:offset + limit]
            if not page_ids:
                return []
            pm = ",".join("?" * len(page_ids))
            rows = conn.execute(
                f"SELECT {_GN_COLS} {_GN_LIST_FROM}"
                f" WHERE g.id IN ({pm})"
                f" ORDER BY COALESCE(g.end_utc, g.start_utc) DESC, g.id DESC",
                page_ids).fetchall()
        else:
            rows = conn.execute(
                f"SELECT {_GN_COLS} {_GN_LIST_FROM} {clause}"
                f" ORDER BY COALESCE(g.end_utc, g.start_utc) DESC, g.id DESC"
                f" LIMIT ? OFFSET ?", [*params, limit, offset]).fetchall()
        games = [dict(r) for r in rows]
        if not games:
            return games
        # my game number: 1 = my first game (chronological), independent of
        # the filters - the internal id also counts reference/subject games
        nums = gameno.numbering(conn, me)
        for g in games:
            g["my_game_no"] = nums.get(g["id"])
        ids = [g["id"] for g in games]
        marks = ",".join("?" * len(ids))

        # my side + coach cache state per game (page-scoped, cheap)
        extra: dict[int, dict] = {i: {} for i in ids}
        if account:
            for i in ids:
                extra[i]["last_opened_utc"] = None
                extra[i]["favorited"] = 0
            if me is not None:
                # session-scoped: every "mine" predicate keys on the one
                # canonical self player, not the clicked handle
                for r in conn.execute(
                    f"""SELECT gp.game_id AS gid, gp.color AS my_color
                        FROM game_player gp
                        WHERE gp.player_id=? AND gp.game_id IN ({marks})""",
                    [me, *ids]):
                    extra[r["gid"]]["my_color"] = r["my_color"]
                # when I last opened this game (unseen-games view)
                for r in conn.execute(
                    f"""SELECT v.game_id AS gid, v.opened_utc
                        FROM game_visit v
                        WHERE v.player_id=? AND v.game_id IN ({marks})""",
                    [me, *ids]):
                    extra[r["gid"]]["last_opened_utc"] = r["opened_utc"]
                # games I starred (fav filter)
                for r in conn.execute(
                    f"""SELECT f.game_id AS gid, 1 AS favorited
                        FROM game_favorite f
                        WHERE f.player_id=? AND f.game_id IN ({marks})""",
                    [me, *ids]):
                    extra[r["gid"]]["favorited"] = r["favorited"]
            pol = conn.execute(
                "SELECT id FROM label_policy WHERE name=?", (policy,)).fetchone()
            if pol and me is not None:
                # per-game accuracy / errors for MY moves only (stats.ACC_SQL model)
                for r in conn.execute(
                    f"""SELECT m.game_id AS gid,
                               {stats.ACC_SQL} AS accuracy,
                               SUM(ml.label='blunder') AS blunders,
                               SUM(ml.label='mistake') AS mistakes
                        FROM move m
                        JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
                        JOIN game_player gp ON gp.game_id=m.game_id
                             AND gp.color = (CASE WHEN m.ply % 2 = 0
                                                  THEN 'white' ELSE 'black' END)
                        WHERE gp.player_id=? AND m.game_id IN ({marks})
                        GROUP BY m.game_id""",
                    [pol["id"], me, *ids]):
                    extra[r["gid"]].update(accuracy=r["accuracy"],
                                           blunders=r["blunders"], mistakes=r["mistakes"])
                # lichess-scale accuracy for MY color in each game
                for r in conn.execute(
                    f"""SELECT gla.game_id AS gid,
                               CASE WHEN gp.color='white' THEN gla.white
                                    ELSE gla.black END AS lichess_accuracy
                        FROM game_lichess_accuracy gla
                        JOIN game_player gp ON gp.game_id=gla.game_id
                        WHERE gp.player_id=? AND gla.game_id IN ({marks})""",
                    [me, *ids]):
                    extra[r["gid"]]["lichess_accuracy"] = r["lichess_accuracy"]
        # debrief/moments state is language-scoped, and the language is the
        # SESSION's (each account may sit on a different language)
        coach_lang = llm_config.current_language(
            conn, session_for(conn, account)["self_player_id"]
            if account and session_for(conn, account) else None)
        for r in conn.execute(
            f"""SELECT g.id AS gid,
                       EXISTS(SELECT 1 FROM game_coach gc
                              WHERE gc.game_id=g.id
                                AND gc.lang=?) AS debriefed,
                       (SELECT COUNT(*) FROM moment_coach mc
                        WHERE mc.game_id=g.id AND mc.lang=?) AS moments
                FROM game g WHERE g.id IN ({marks})""",
            [coach_lang, coach_lang, *ids]):
            extra[r["gid"]].update(debriefed=r["debriefed"], moments=r["moments"])
        # opponent suspicion levels for analyzed games (ONE reference pass,
        # strict + loose verdicts — the loose pass is the discreet secondary)
        analyzed_ids = [g["id"] for g in games if g["analyzed"]]
        if analyzed_ids:
            lv = fairplay.levels_dual(conn, analyzed_ids,
                                      {i: extra[i].get("my_color")
                                       for i in analyzed_ids},
                                      policy)
            for gid, pair in lv.items():
                extra[gid]["fair_play_level"] = pair["strict"]
                extra[gid]["fair_play_level_loose"] = pair["loose"]
        # opponent account-watch status for the card badge (opponent side =
        # the player row with no account attached, same-site handle)
        for r in conn.execute(
            f"""SELECT g.id AS gid, ow.status
                FROM game g
                JOIN game_player gp ON gp.game_id=g.id
                JOIN player p ON p.id=gp.player_id
                JOIN opponent_watch ow ON ow.source=g.source
                     AND ow.username=p.source_username
                WHERE p.account_id IS NULL AND g.id IN ({marks})""", ids):
            extra[r["gid"]]["opponent_watch_status"] = r["status"]
        for g in games:
            g.update(extra.get(g["id"], {}))
            # opponent side flag: the side opposite my_color
            mc = g.get("my_color")
            g["opp_country"] = (g.get("black_country") if mc == "white"
                                else g.get("white_country") if mc == "black"
                                else None)
            g.pop("white_country", None)
            g.pop("black_country", None)
        return games

    @app.get("/games/count")
    def count_games(
        account: Optional[str] = None,
        time_class: Optional[str] = None,
        site: str = "all",
        result: str = "all",
        flag: str = "all",
        analysis: str = "all",
        debrief: str = "all",
        seen: str = "all",
        fav: str = "all",
        rated: str = "all",
        q: Optional[str] = None,
        policy: str = "chesscom_like_v2",
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> dict:
        """Totals for the games-page chips. `count` keeps its original meaning
        (account + time-class scope) so existing callers stay green;
        `filtered` drives pagination, `unseen`/`faved` are the two badges."""
        where, params, me = _game_list_where(conn, account, time_class, site,
                                             result, analysis, debrief, seen,
                                             fav, q, flag, rated)
        if flag in ("flagged", "clear"):
            filtered = len(_game_flagged_clear_ids(conn, account, time_class,
                                                   site, result, analysis,
                                                   debrief, seen, fav, q,
                                                   policy, flag, rated))
        else:
            clause = ("WHERE " + " AND ".join(where)) if where else ""
            filtered = conn.execute(
                f"SELECT COUNT(*) AS n {_GN_LIST_FROM} {clause}",
                params).fetchone()["n"]
        # scoped baseline (account + time class only): the "({n} total)" figure
        # and, for the badges, the unseen / faved counts
        bw, bp, _bme = _game_list_where(conn, account, time_class, "all", "all",
                                        "all", "all", "all", "all", None)
        bclause = ("WHERE " + " AND ".join(bw)) if bw else ""
        base = conn.execute(
            f"SELECT COUNT(*) AS n {_GN_LIST_FROM} {bclause}",
            bp).fetchone()["n"]
        unseen = faved = 0
        if me is not None:
            conj = "AND" if bclause else "WHERE"
            unseen = conn.execute(
                f"""SELECT COUNT(*) AS n {_GN_LIST_FROM} {bclause}
                    {conj} NOT EXISTS(SELECT 1 FROM game_visit v
                                       WHERE v.player_id=? AND v.game_id=g.id)""",
                [*bp, me]).fetchone()["n"]
            faved = conn.execute(
                f"""SELECT COUNT(*) AS n {_GN_LIST_FROM} {bclause}
                    {conj} EXISTS(SELECT 1 FROM game_favorite f
                                   WHERE f.player_id=? AND f.game_id=g.id)""",
                [*bp, me]).fetchone()["n"]
        return {"count": base, "filtered": filtered,
                "unseen": unseen, "faved": faved}

    @app.get("/games/stats")
    def games_stats(
        account: str,
        time_class: Optional[str] = None,
        policy: str = "chesscom_like_v2",
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> dict:
        """Filter-aware record strip: W/D/L (my POV), avg accuracy, error rate."""
        sess = session_for(conn, account)
        me = sess["self_player_id"] if sess else None
        if me is None:
            # handle owns no library: empty record (was zero rows before)
            return {"games": 0, "wins": 0, "draws": 0, "losses": 0,
                    "chesscom_games": 0, "lichess_games": 0,
                    "score_pct": None, "avg_accuracy": None,
                    "avg_lichess_accuracy": None, "errors_per_game": None}
        where = ["gp.player_id=?"]; params: list = [me]
        if time_class:
            where.append("g.time_class=?"); params.append(time_class)
        clause = "WHERE " + " AND ".join(where)
        rec = conn.execute(
            f"""SELECT COUNT(*) AS n,
                       SUM(g.source='chesscom') AS cc,
                       SUM(g.source='lichess') AS li,
                       SUM(CASE WHEN (g.result='white' AND gp.color='white')
                                  OR (g.result='black' AND gp.color='black')
                             THEN 1 ELSE 0 END) AS wins,
                       SUM(g.result='draw') AS draws
                FROM game g
                JOIN game_player gp ON gp.game_id=g.id
                {clause}""", params).fetchone()
        pol = conn.execute(
            "SELECT id FROM label_policy WHERE name=?", (policy,)).fetchone()
        acc = errs = None
        if pol:
            r = conn.execute(
                f"""SELECT {stats.ACC_SQL} AS accuracy,
                           SUM(ml.label='blunder') AS blunders,
                           SUM(ml.label='mistake') AS mistakes
                    FROM move m
                    JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
                    JOIN game g ON g.id=m.game_id
                    JOIN game_player gp ON gp.game_id=g.id
                         AND gp.color = (CASE WHEN m.ply % 2 = 0
                                              THEN 'white' ELSE 'black' END)
                    WHERE gp.player_id=?""" +
                (" AND g.time_class=?" if time_class else ""),
                [pol["id"], me] + ([time_class] if time_class else [])).fetchone()
            acc = r["accuracy"]
            errs = r["blunders"] + r["mistakes"]
        lacc = conn.execute(
            """SELECT AVG(CASE WHEN gp.color='white' THEN gla.white
                           ELSE gla.black END) AS acc
               FROM game g
               JOIN game_player gp ON gp.game_id=g.id
               JOIN game_lichess_accuracy gla ON gla.game_id=g.id
               WHERE gp.player_id=?""" +
            (" AND g.time_class=?" if time_class else ""),
            [me] + ([time_class] if time_class else [])).fetchone()["acc"]
        n = rec["n"] or 0
        return {
            "games": n, "wins": rec["wins"] or 0, "draws": rec["draws"] or 0,
            "losses": n - (rec["wins"] or 0) - (rec["draws"] or 0),
            "chesscom_games": rec["cc"] or 0, "lichess_games": rec["li"] or 0,
            "score_pct": round(100 * ((rec["wins"] or 0) + 0.5 * (rec["draws"] or 0)) / n, 1) if n else None,
            "avg_accuracy": round(acc, 1) if acc is not None else None,
            "avg_lichess_accuracy": round(lacc, 1) if lacc is not None else None,
            "errors_per_game": round(errs / n, 1) if errs is not None and n else None,
        }

    def _self_player_id(conn: sqlite3.Connection, account: str) -> int | None:
        sess = session_for(conn, account)
        return sess["self_player_id"] if sess else None

    @app.post("/games/{game_id}/visit")
    def record_visit(game_id: int, account: str,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Mark a game as opened by this account (unseen-games tracking).
        Idempotent upsert; keeps the FIRST opened_utc so "seen since" stays
        meaningful if the game gets opened again."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        conn.execute(
            """INSERT INTO game_visit (game_id, player_id, opened_utc)
               VALUES (?,?,?) ON CONFLICT(game_id, player_id) DO NOTHING""",
            (game_id, pid, int(time.time() * 1000)))
        conn.commit()
        return {"ok": True}

    @app.post("/games/visit-all")
    def mark_all_seen(account: str,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Mark every game this account owns as opened — a bulk "seen" reset
        that gives a clean unseen baseline. Same scope as the games list (the
        self player is white or black); keeps existing first-opened timestamps
        and is idempotent. Returns how many games were newly marked."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        before = conn.total_changes
        conn.execute(
            """INSERT INTO game_visit (game_id, player_id, opened_utc)
               SELECT gp.game_id, ?, ? FROM game_player gp
               WHERE gp.player_id = ?
               ON CONFLICT(game_id, player_id) DO NOTHING""",
            (pid, int(time.time() * 1000), pid))
        conn.commit()
        return {"ok": True, "marked": conn.total_changes - before}

    @app.get("/nav/badges")
    def nav_badges(account: str,
                   conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Menu badge state for one session: per badge, the live count and
        the number of NEW items since that tab was last opened (to
        acknowledge). Entering the tab POSTs /nav/seen."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        return {"badges": nav.badges(conn, pid)}

    @app.post("/nav/seen")
    def nav_seen_ack(body: NavSeenBody,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Acknowledge one badge up to what is currently counted — called when
        the session opens the matching tab."""
        pid = _self_player_id(conn, body.account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {body.account!r}")
        try:
            return nav.ack(conn, pid, body.badge)
        except ValueError as e:
            raise HTTPException(404, str(e))

    @app.get("/fairplay/repeat-offenders")
    def fairplay_repeat_offenders(account: str, min_games: int = 2,
                                  conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Opponents flagged (watch or worse) in at least min_games of this
        account's analyzed games — the cross-game repeat-suspect view behind
        the per-game fair-play dot. Worst level first; platform bots and
        anonymous handles are excluded."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        mg = max(1, min_games)
        return {"offenders": fairplay.repeat_offenders(conn, pid, min_games=mg),
                "min_games": mg}

    @app.get("/fairplay/flagged")
    def fairplay_flagged(account: str, summary: bool = False,
                         conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Fair-play page overview: level distribution + full payload for every
        watch-or-worse game (signals included). `summary=1` returns only the
        distribution — the nav badge uses it."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        return fairplay.flagged_games(conn, pid, summary=summary)

    @app.get("/fairplay/reference")
    def fairplay_reference(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Reference-pool summary: analyzed games/slots split by 200-Elo
        band, with the share that came from the Lichess sample. Settings
        card + fair-play page."""
        return reference.pool_bands(conn)

    @app.get("/fairplay/reference/status")
    def fairplay_reference_status(
            conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Pool summary + freshness/prompt state + active build job, used by
        the first-launch proposal and the Settings card."""
        st = reference.sample_status(conn)
        active = conn.execute(
            "SELECT id, status, cursor FROM job "
            "WHERE kind='reference_build' AND status IN ('queued','running') "
            "ORDER BY id DESC LIMIT 1").fetchone()
        st["active_job"] = ({"job_id": active["id"], "status": active["status"],
                             "cursor": active["cursor"]} if active else None)
        return st

    @app.post("/fairplay/reference/build")
    def fairplay_reference_build(
            conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Start the Lichess reference sample build (500 games/band) in the
        background. One build at a time; returns the running job instead of
        starting a duplicate."""
        with _REFERENCE_BUILD_LOCK:
            running = conn.execute(
                "SELECT id, status FROM job WHERE kind='reference_build' "
                "AND status IN ('queued','running') ORDER BY id DESC LIMIT 1"
            ).fetchone()
            if running:
                return {"job_id": running["id"], "status": running["status"],
                        "reused": True}
            other = conn.execute(
                "SELECT id, kind FROM job WHERE status IN ('queued','running') "
                "ORDER BY id DESC LIMIT 1").fetchone()
            if other:
                raise HTTPException(
                    409, f"a {other['kind']} job (#{other['id']}) is running — "
                         "wait for it before building the reference sample")
            job_id = jobs.create("reference_build",
                                 {"per_band": reference.PER_BAND})
            jobs.update_cursor(job_id, {"message": "starting reference sample"})
            threading.Thread(target=_run_reference_build,
                             args=(job_id, current_db()), daemon=True).start()
            return {"job_id": job_id, "status": "queued", "reused": False}

    def _run_reference_build(job_id: int, db_path: Path) -> None:
        try:
            jobs.start(job_id)
            def progress(msg: str) -> None:
                try:
                    jobs.update_cursor(
                        job_id,
                        reference.progress_cursor(msg, int(time.time() * 1000)))
                except Exception:
                    pass    # progress is best-effort; never fail the build
            res = reference.build(
                db_path, per_band=reference.PER_BAND, cache=None,
                progress=progress)
            summary = {k: res.get(k) for k in (
                "sample", "parsed", "ingested", "analyzed", "elapsed_s", "pool")}
            jobs.finish(job_id, "complete",
                        cursor={"message": "complete", "result": summary})
        except Exception as e:
            try:
                jobs.finish(job_id, "failed", error=repr(e))
            except Exception:
                pass

    @app.post("/fairplay/reference/dismiss")
    def fairplay_reference_dismiss(kind: str = "first",
                                   conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Stop proposing the sample at launch (kind='first') or the current
        update (kind='update'); Settings keeps the manual build button."""
        if kind not in ("first", "update"):
            raise HTTPException(422, "kind must be 'first' or 'update'")
        return reference.dismiss_prompt(conn, kind)

    @app.post("/fairplay/reference/purge")
    def fairplay_reference_purge(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Delete the Lichess reference sample (game.is_reference=1) and its
        moves/evaluations/payloads. Self games are untouched."""
        return reference.purge(conn)

    @app.post("/games/{game_id}/favorite")
    def add_favorite(game_id: int, account: str,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Star a game for this account. Idempotent."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        conn.execute(
            """INSERT INTO game_favorite (game_id, player_id, favorited_utc)
               VALUES (?,?,?) ON CONFLICT(game_id, player_id) DO NOTHING""",
            (game_id, pid, int(time.time() * 1000)))
        conn.commit()
        return {"ok": True}

    @app.delete("/games/{game_id}/favorite")
    def del_favorite(game_id: int, account: str,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Un-star a game for this account. Idempotent (no error if not faved)."""
        pid = _self_player_id(conn, account)
        if pid is None:
            raise HTTPException(404, f"no self player for account {account!r}")
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        conn.execute(
            "DELETE FROM game_favorite WHERE game_id=? AND player_id=?",
            (game_id, pid))
        conn.commit()
        return {"ok": True}

    @app.get("/games/{game_id}/analysis")
    def game_analysis(
        game_id: int,
        policy: str = "chesscom_like_v2",
        account: Optional[str] = Query(None),
        conn: sqlite3.Connection = Depends(get_conn),
    ) -> dict:
        g = conn.execute("SELECT * FROM game WHERE id=?", (game_id,)).fetchone()
        if not g:
            raise HTTPException(404, "game not found")
        players = _game_players(conn, game_id)
        owner = conn.execute(
            """SELECT gp.color, gp.player_id FROM game_player gp
               JOIN player p ON p.id=gp.player_id
               WHERE gp.game_id=? AND p.account_id IS NOT NULL LIMIT 1""",
            (game_id,)).fetchone()
        op = conn.execute(
            "SELECT eco, name FROM opening WHERE game_id=?", (game_id,)).fetchone()
        fav = _self_player_id(conn, account) if account else None
        try:
            game_url = json.loads(g["source_extra"] or "{}").get("url")
        except (ValueError, TypeError):
            game_url = None
        # owner's number when the caller is not an account (the app always
        # passes one: fav); a foreign/subject game has no number
        owner_pid = fav if fav is not None else (owner["player_id"] if owner else None)
        base = {"game_id": game_id, "policy": policy,
                "my_game_no": gameno.number(conn, owner_pid, game_id),
                "start_fen": _start_fen(conn, game_id),
                "source": g["source"],
                "url": game_url,
                "time_class": g["time_class"], "time_control": g["time_control"],
                "players": players, "result": g["result"],
                "termination": g["termination"],
                "owner_color": owner["color"] if owner else None,
                "start_utc": g["start_utc"], "rated": g["rated"],
                "moves_ply": g["moves_ply"],
                "favorited": fav is not None and conn.execute(
                    "SELECT 1 FROM game_favorite WHERE game_id=? AND player_id=?",
                    (game_id, fav)).fetchone() is not None,
                "opening": {"eco": op["eco"], "name": op["name"]} if op else None}
        pol = conn.execute(
            "SELECT id FROM label_policy WHERE name=?", (policy,)).fetchone()
        nplies = conn.execute(
            "SELECT COUNT(*) c FROM move WHERE game_id=?", (game_id,)).fetchone()["c"]
        if nplies == 0:
            # resigned/abandoned before the first move: nothing to label
            return {**base, "eval_run_id": None, "moves": [],
                    "accuracy": None, "site_accuracy": None,
                    "label_counts": {"white": {}, "black": {}},
                    "phases": {"white": {}, "black": {}},
                    "debrief": None,
                    "moments": [], "moment_coach": {},
                    "moment_status": None, "fair_play": None,
                    "fair_play_self": None, "fair_play_self_loose": None,
                    "fair_play_self_evidence": None}
        if not pol:
            raise HTTPException(404, f"policy {policy} not found")
        run = conn.execute(
            "SELECT ml.eval_run_id e FROM move_label ml JOIN move m ON m.id=ml.move_id "
            "WHERE m.game_id=? AND ml.policy_id=? LIMIT 1",
            (game_id, pol["id"])).fetchone()
        if not run:
            raise HTTPException(404, "game not analyzed")
        run_id = run["e"]

        rows = conn.execute(
            """SELECT m.ply, m.san, m.uci, m.piece, m.from_sq, m.to_sq,
                      m.clock_ms, m.is_capture, m.gave_check, m.is_castle, m.promotion,
                      ml.label, ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_sac,
                      ml.is_only_move, ml.found_at_depth, ml.reason,
                      pp.fen AS before_fen, pn.fen AS after_fen,
                      pp.id AS played_position_id, pp.piece_count AS piece_count,
                      ev.pv AS best_line, ev.cp AS cp_before, ev.mate_in AS mate_before
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=? AND ml.eval_run_id=?
               JOIN position pp ON pp.id=m.played_position_id
               JOIN position pn ON pn.id=m.next_position_id
               LEFT JOIN evaluation ev ON ev.position_id=m.played_position_id
                    AND ev.eval_run_id=? AND ev.multipv=1
               WHERE m.game_id=? ORDER BY m.ply""",
            (pol["id"], run_id, run_id, game_id)).fetchall()

        moves = []
        # closest habit cluster per played position (one batched query)
        pids = [r["played_position_id"] for r in rows]
        cluster_hint: dict[int, tuple[int, str]] = {}
        if pids:
            marks = ",".join("?" * len(pids))
            for cr in conn.execute(
                    f"""SELECT hm.position_id pid, hm.cluster_id cid,
                               hc.label_hint hint, MIN(hm.distance) d
                        FROM habit_membership hm
                        JOIN habit_cluster hc ON hc.id=hm.cluster_id AND hc.model=?
                        WHERE hm.position_id IN ({marks})
                        GROUP BY hm.position_id""",
                    (habit.embed_model(conn), *pids)):
                cluster_hint[cr["pid"]] = (cr["cid"], cr["hint"] or "general positions")
        for r in rows:
            reason = json.loads(r["reason"]) if r["reason"] else {}
            facts = MoveFacts(
                san=r["san"], piece=r["piece"], from_sq=r["from_sq"], to_sq=r["to_sq"],
                label=r["label"], wc_loss=r["wc_loss"], is_only_move=bool(r["is_only_move"]),
                is_sac=bool(r["is_sac"]), found_at_depth=r["found_at_depth"],
                engine_best_san=reason.get("engine_best_san"),
                engine_line_uci=reason.get("engine_line"),
                before_fen=r["before_fen"], after_fen=r["after_fen"],
                gave_check=bool(r["gave_check"]))
            moves.append({
                "ply": r["ply"], "san": r["san"], "uci": r["uci"],
                "from": r["from_sq"], "to": r["to_sq"], "piece": r["piece"],
                "clock_ms": r["clock_ms"], "is_capture": bool(r["is_capture"]),
                "is_castle": bool(r["is_castle"]), "promotion": r["promotion"],
                "label": r["label"],
                "eval": {"cp": r["cp_before"], "mate_in": r["mate_before"],
                         "before_fen": r["before_fen"]},
                "wc": {"before": r["wc_before"], "after": r["wc_after"],
                       "loss": r["wc_loss"]},
                "flags": {"sac": bool(r["is_sac"]), "only": bool(r["is_only_move"]),
                          "found_at_depth": r["found_at_depth"]},
                "position_id": r["played_position_id"],
                "phase": ("opening" if r["piece_count"] >= 28
                          else "middlegame" if r["piece_count"] >= 16 else "endgame"),
                "best_line": r["best_line"],
                "explanation": render(facts),
                "pattern": cluster_hint.get(r["played_position_id"]),
            })
        # per-color accuracy (chess.com-scale model, D-7 addendum) from the
        # same label rows; site's own accuracies kept as reference (D-8)
        losses: dict[str, list[float]] = {"white": [], "black": []}
        label_counts: dict[str, dict[str, int]] = {"white": {}, "black": {}}
        # CROSS JOIN pins the join order: the planner otherwise drives from
        # move_label_lookup (eval_run_id, policy_id, label), which matches the
        # whole eval run (~700k rows) and probes move by rowid — ~0.23s per
        # query instead of ~0.
        for r2 in conn.execute(
                """SELECT m.ply, ml.wc_loss, ml.label
                   FROM move m CROSS JOIN move_label ml ON ml.move_id=m.id
                   WHERE m.game_id=? AND ml.policy_id=? AND ml.eval_run_id=?""",
                (game_id, pol["id"], run_id)):
            color = "white" if r2["ply"] % 2 == 0 else "black"
            losses[color].append(r2["wc_loss"])
            lc = label_counts[color]
            lc[r2["label"]] = lc.get(r2["label"], 0) + 1
        # per-phase quality (piece_count buckets mirror stats._PHASE_CASE)
        phase_rows: dict[str, dict[str, list]] = {
            c: {p: [] for p in ("opening", "middlegame", "endgame")}
            for c in ("white", "black")}
        for r3 in conn.execute(
                """SELECT m.ply, ml.wc_loss, ml.label, pp.piece_count
                   FROM move m CROSS JOIN move_label ml ON ml.move_id=m.id
                   JOIN position pp ON pp.id=m.played_position_id
                   WHERE m.game_id=? AND ml.policy_id=? AND ml.eval_run_id=?""",
                (game_id, pol["id"], run_id)):
            color = "white" if r3["ply"] % 2 == 0 else "black"
            pc = r3["piece_count"]
            ph = "opening" if pc >= 28 else "middlegame" if pc >= 16 else "endgame"
            phase_rows[color][ph].append((r3["label"], r3["wc_loss"]))
        phases = {}
        for color, by_phase in phase_rows.items():
            phases[color] = {}
            for ph, items in by_phase.items():
                if not items:
                    continue
                tally: dict[str, int] = {}
                for lab, loss in items:
                    tally[lab] = tally.get(lab, 0) + 1
                grade = max(tally, key=lambda l: (tally[l], l == "blunder"))
                phases[color][ph] = {
                    "plies": len(items),
                    "avg_wc_loss": round(sum(l or 0.0 for _, l in items)
                                         / len(items), 4),
                    "grade": grade}
        site_acc = None
        extra = json.loads(g["source_extra"]) if g["source_extra"] else {}
        if isinstance(extra.get("accuracies"), dict):
            site_acc = extra["accuracies"]
        gla = conn.execute(
            "SELECT white, black FROM game_lichess_accuracy WHERE game_id=?",
            (game_id,)).fetchone()
        sig = coach.significant_moments(conn, game_id, pol["id"], run_id)
        req = coach.get_request_status(conn, game_id)
        owner_color = owner["color"] if owner else None
        fp = fairplay.suspicion_dual(conn, game_id,
                                     self_color=owner_color,
                                     policy=policy)
        self_fp = (fairplay.self_suspicion_dual(conn, game_id, owner_color,
                                                policy)
                   if owner_color else None)
        evidence_side = fp["strict"].get("side") or fp["loose"].get("side")
        evidence = (fairplay.move_evidence(conn, game_id, evidence_side, policy)
                    if evidence_side else None)
        self_evidence = (fairplay.move_evidence(conn, game_id, owner_color,
                                                policy)
                         if owner_color else None)
        return {**base, "eval_run_id": run_id, "moves": moves,
                "accuracy": {c: round(accuracy_from_losses(v), 1)
                             for c, v in losses.items()},
                "lichess_accuracy": (
                    {"white": None if gla["white"] is None
                     else round(gla["white"], 1),
                     "black": None if gla["black"] is None
                     else round(gla["black"], 1)} if gla else None),
                "site_accuracy": site_acc,
                "label_counts": label_counts, "phases": phases,
                "debrief": coach.cached_debrief(conn, game_id),
                "moments": sig,
                "moment_coach": coach.cached_moments(conn, game_id),
                "moment_status": req["status"] if req else None,
                "fair_play": fp["strict"], "fair_play_loose": fp["loose"],
                "fair_play_self": self_fp["strict"] if self_fp else None,
                "fair_play_self_loose": self_fp["loose"] if self_fp else None,
                "fair_play_evidence": evidence,
                "fair_play_self_evidence": self_evidence}

    # ---------------------------------------------------------------- coach

    @app.get("/games/{game_id}/coach")
    def coach_cached(game_id: int,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict | None:
        return coach.cached_debrief(conn, game_id)

    @app.post("/games/{game_id}/coach")
    def coach_generate(game_id: int, body: CoachBody = CoachBody(),
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        try:
            return coach.generate_debrief(conn, game_id, force=body.regenerate)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except Exception as e:  # LLM server down etc.
            raise HTTPException(502, f"coach generation failed: {e!r}")

    # ------------------------------------------------------- moment coach

    @app.get("/games/{game_id}/moments")
    def moments_cached(game_id: int,
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Cached per-moment explanations + latest request status (poll this)."""
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        req = coach.get_request_status(conn, game_id)
        return {"game_id": game_id,
                "moments": coach.cached_moments(conn, game_id),
                "status": req["status"] if req else None,
                "error": req["error"] if req else None}

    @app.post("/games/{game_id}/moments")
    def moments_generate(game_id: int, body: CoachBody = CoachBody(),
                         conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Background job: generate every significant moment's explanation.
        Dedup: a queued/running request is returned as-is. Progress via
        GET /games/{id}/moments (moment rows + status)."""
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        req = coach.get_request_status(conn, game_id)
        if req and req["status"] in ("queued", "running"):
            return {"game_id": game_id, "status": req["status"]}
        try:
            pol_id, run_id = coach.resolve_run(conn, game_id, "chesscom_like_v2")
        except LookupError as e:
            raise HTTPException(404, str(e))
        if not coach.moments_to_narrate(conn, game_id, pol_id, run_id):
            coach.set_request_status(conn, game_id, "done")
            return {"game_id": game_id, "status": "done"}
        coach.set_request_status(conn, game_id, "queued")
        force = body.regenerate

        def _run() -> None:
            w = open_db(str(current_db()))
            try:
                coach.set_request_status(w, game_id, "running")

                def progress(done: int, total: int, _ply: int) -> None:
                    coach.set_request_progress(w, game_id, done, total)

                coach.generate_moments(w, game_id, force=force,
                                       progress_cb=progress)
                coach.set_request_status(w, game_id, "done")
            except Exception as e:
                try:
                    coach.set_request_status(w, game_id, "failed", repr(e))
                except Exception:
                    pass
            finally:
                w.close()

        threading.Thread(target=_run, daemon=True).start()
        return {"game_id": game_id, "status": "queued"}

    # ---------------------------------------------------- game chat (coach)

    @app.get("/games/{game_id}/chat")
    def chat_thread(game_id: int, account: str,
                    conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        return {"game_id": game_id, "messages": gamechat.thread(conn, game_id)}

    @app.post("/games/{game_id}/chat")
    def chat_ask(game_id: int, body: ChatBody,
                 conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """One conversational turn; the pack (game facts + the player's
        global profile) is rebuilt fresh every call (no cache, no streaming —
        one LLM call per message)."""
        if not conn.execute("SELECT 1 FROM game WHERE id=?", (game_id,)).fetchone():
            raise HTTPException(404, "game not found")
        if not body.question.strip():
            raise HTTPException(422, "empty question")
        try:
            return gamechat.ask(conn, game_id, body.account,
                                body.question.strip(), focus_ply=body.focus_ply)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except Exception as e:                   # LLM server down etc.
            raise HTTPException(502, f"chat failed: {e!r}")

    @app.delete("/games/{game_id}/chat")
    def chat_clear(game_id: int, account: str,
                   conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        gamechat.clear(conn, game_id)
        return {"ok": True}

    # --------------------------------------------------------------- dashboard

    def _stats_call(fn, conn, account, policy, **kw):
        try:
            return fn(conn, account, policy=policy, **kw)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))

    @app.get("/dashboard/overview")
    def dashboard_overview(account: str, policy: str = "chesscom_like_v2",
                           conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.overview, conn, account, policy)

    @app.get("/dashboard/accuracy")
    def dashboard_accuracy(account: str, months: int = 0,
                           time_class: Optional[str] = None,
                           policy: str = "chesscom_like_v2",
                           conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        return _stats_call(stats.accuracy_trend, conn, account, policy,
                           months=months, time_class=time_class)

    @app.get("/dashboard/openings")
    def dashboard_openings(account: str, limit: int = Query(30, le=200),
                           policy: str = "chesscom_like_v2",
                           conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        return _stats_call(stats.repertoire, conn, account, policy, limit=limit)

    @app.get("/dashboard/rating")
    def dashboard_rating(account: str, months: int = 0,
                         policy: str = "chesscom_like_v2",
                         time_class: str | None = None,
                         exclude: str | None = None,
                         conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """exclude: comma-separated time classes to drop from points/estimates/peaks."""
        return _stats_call(stats.rating_trend, conn, account, policy,
                           months=months, time_class=time_class,
                           exclude=exclude.split(",") if exclude else None)

    @app.get("/dashboard/platform-ratings")
    def dashboard_platform_ratings(account: str, refresh: bool = False,
                                   conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        """The rating each linked platform publishes for you today: the time
        class you play most there (0-game provisional perfs excluded), live-
        fetched through the source adapters and cached in platform_rating for
        6 h. A fetch failure serves the stale cache (stale=true) instead of
        erroring; a platform never cached while offline is skipped."""
        try:
            me = stats._self_player(conn, account)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))
        accts = conn.execute(
            """SELECT a.source, a.username FROM account a
               WHERE a.self_player_id = ?
                  OR a.id = (SELECT account_id FROM player WHERE id = ?)""",
            (me, me)).fetchall()
        now_ms = int(time.time() * 1000)
        out: list[dict] = []
        for a in accts:
            src, uname = a["source"], a["username"]
            row = conn.execute(
                """SELECT payload, fetched_utc FROM platform_rating
                   WHERE source=? AND username=?""", (src, uname)).fetchone()
            if row and not refresh and now_ms - row["fetched_utc"] < _PLATFORM_RATING_TTL_MS:
                r = _platform_rating_row(src, uname, json.loads(row["payload"]),
                                         row["fetched_utc"], stale=False)
                if r:
                    out.append(r)
                continue
            stale = False
            try:
                if src == "chesscom":
                    payload = adapter_factory().fetch_stats(uname)
                elif src == "lichess":
                    payload = lichess_adapter_factory().fetch_perfs(uname)
                else:
                    continue        # source with no public ratings API
                conn.execute(
                    """INSERT INTO platform_rating (source, username, payload, fetched_utc)
                       VALUES (?,?,?,?)
                       ON CONFLICT (source, username) DO UPDATE SET
                         payload=excluded.payload, fetched_utc=excluded.fetched_utc""",
                    (src, uname, json.dumps(payload), now_ms))
                conn.commit()
                fetched_utc = now_ms
            except httpx.HTTPError:
                if not row:
                    continue        # never fetched, offline: nothing to say
                payload, fetched_utc, stale = json.loads(row["payload"]), row["fetched_utc"], True
            r = _platform_rating_row(src, uname, payload, fetched_utc, stale)
            if r:
                out.append(r)
        return out

    @app.get("/dashboard/errors")
    def dashboard_errors(account: str, policy: str = "chesscom_like_v2",
                         conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.error_profile, conn, account, policy)

    @app.get("/dashboard/turning-points")
    def dashboard_turning_points(account: str, months: int = 0,
                                 time_class: Optional[str] = None,
                                 limit: int = Query(30, le=100),
                                 policy: str = "chesscom_like_v2",
                                 conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        return _stats_call(stats.turning_points, conn, account, policy,
                           months=months, time_class=time_class, limit=limit)

    @app.get("/dashboard/skill-axes")
    def dashboard_skill_axes(account: str, policy: str = "chesscom_like_v2",
                             conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.skill_axes, conn, account, policy)

    @app.get("/dashboard/habits")
    def dashboard_habits(account: str, policy: str = "chesscom_like_v2",
                         all_clusters: bool = False,
                         conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        return _stats_call(habit.habits, conn, account, policy,
                           big_only=not all_clusters)

    @app.get("/dashboard/patterns")
    def dashboard_patterns(account: str, policy: str = "chesscom_like_v2",
                           all_clusters: bool = False,
                           conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Patterns page: clusters + own-move baseline + coverage (fit date,
        games since the fit, last embedding error)."""
        return _stats_call(habit.patterns, conn, account, policy,
                           big_only=not all_clusters)

    @app.post("/dashboard/habits/fit")
    def dashboard_habits_fit(account: str, body: Optional[HabitFitBody] = None,
                             conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Re-run embed + k-means clustering in the background. Reuses a
        running fit instead of refusing (same contract as subject checks)."""
        try:
            stats._self_player(conn, account)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))
        k = (body.k if body else 14) or 14
        running = conn.execute(
            "SELECT id, status FROM job WHERE kind='habit_fit' "
            "AND status IN ('queued','running') ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if running:
            return {"job_id": running["id"], "status": running["status"],
                    "reused": True}
        job_id = jobs.create("habit_fit", {"account": account, "k": k})
        threading.Thread(target=_run_habit_fit,
                         args=(job_id, account, k, current_db()),
                         daemon=True).start()
        return {"job_id": job_id, "status": "queued"}

    def _run_habit_fit(job_id: int, account: str, k: int,
                       path: str | Path) -> None:
        jconn = open_db(path)
        jconn.execute("PRAGMA busy_timeout = 15000;")
        try:
            jobs.start(job_id)
            res = habit.fit_account(jconn, account, k=k)
            jobs.finish(job_id, "complete", cursor=res)
        except Exception as e:  # embeddings down / too few positions / LLM
            jobs.finish(job_id, "failed", error=repr(e))
        finally:
            jconn.close()

    @app.get("/dashboard/progress")
    def dashboard_progress(account: str,
                           time_class: Optional[str] = None,
                           policy: str = "chesscom_like_v2",
                           conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.week_over_week, conn, account, policy,
                           time_class=time_class)

    @app.get("/dashboard/opening-coach")
    def dashboard_opening_coach(account: str, min_games: int = Query(5, ge=1),
                                limit: int = Query(12, le=100),
                                policy: str = "chesscom_like_v2",
                                conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.opening_coach, conn, account, policy,
                           min_games=min_games, limit=limit)

    @app.get("/openings")
    def openings_list(account: str, min_games: int = Query(1, ge=1),
                      policy: str = "chesscom_like_v2",
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(opening_library.list_openings, conn, account,
                           policy, min_games=min_games)

    @app.get("/openings/detail")
    def openings_detail(account: str, eco: str, name: str,
                        policy: str = "chesscom_like_v2",
                        conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        try:
            return opening_library.opening_detail(conn, account, eco, name,
                                                  policy)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))

    @app.put("/openings/note")
    def openings_note(body: OpeningNoteBody,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return opening_library.save_note(conn, body.eco, body.name,
                                         body.note_md)

    @app.post("/openings/explain")
    def openings_explain(body: OpeningExplainBody,
                         conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        try:
            return opening_library.explain_opening(
                conn, body.account, body.eco, body.name, body.policy,
                force=body.regenerate)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))
        except Exception as e:  # LLM server down etc.
            raise HTTPException(502, f"opening explanation failed: {e!r}")

    @app.get("/dashboard/cascades")
    def dashboard_cascades(account: str, months: int = 0,
                           time_class: Optional[str] = None,
                           policy: str = "chesscom_like_v2",
                           conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(stats.cascades, conn, account, policy,
                           months=months, time_class=time_class)

    @app.get("/dashboard/rating-leakage")
    def dashboard_rating_leakage(account: str, months: int = 0,
                                 time_class: Optional[str] = None,
                                 conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        # no policy arg: pure score-vs-Elo-expectation, label-independent
        try:
            return stats.rating_leakage(conn, account,
                                        months=months, time_class=time_class)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))

    @app.get("/dashboard/book")
    def dashboard_book(account: str, months: int = 0, min_games: int = 5,
                       time_class: Optional[str] = None,
                       policy: str = "chesscom_like_v2",
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(bookmod.book, conn, account, policy,
                           min_games=min_games, months=months,
                           time_class=time_class)

    @app.get("/dashboard/deep-analysis")
    def dashboard_deep_analysis(account: str, months: int = 0,
                                time_class: Optional[str] = None,
                                policy: str = "chesscom_like_v2",
                                conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """The unified deep-analysis report: material trajectory, eval curve,
        missed alternatives, recent form, plus a compact context block."""
        return _stats_call(deep_analysis.deep_analysis, conn, account, policy,
                           months=months, time_class=time_class)

    @app.get("/journey")
    def journey_stats(account: str,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Fun all-time journey stats over the player's real-time games."""
        return _stats_call(journey.journey, conn, account, "chesscom_like_v2")

    @app.get("/countries")
    def countries_stats(account: str,
                        conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Flags met: games per opponent country (unknown bucket included)."""
        return _stats_call(countries.summary, conn, account,
                           "chesscom_like_v2")

    @app.get("/dashboard/pattern-report")
    def dashboard_pattern_report(account: str,
                                 conn: sqlite3.Connection = Depends(get_conn)) -> dict | None:
        try:
            return habit.cached_habit_report(conn, account)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))

    @app.post("/dashboard/pattern-report")
    def dashboard_pattern_report_generate(
            account: str, body: CoachBody = CoachBody(),
            policy: str = "chesscom_like_v2",
            conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        # one Qwen Flash call (~1 min): synchronous like the game debrief
        try:
            return habit.habit_report(conn, account, policy=policy,
                                      force=body.regenerate)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))
        except LookupError as e:
            raise HTTPException(404, str(e))
        except Exception as e:
            raise HTTPException(502, f"pattern report failed: {e!r}")

    # --------------------------------------------------------------- drills

    @app.get("/drills/stats")
    def drills_stats(account: str, policy: str = "chesscom_like_v2",
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(drills.stats, conn, account, policy)

    @app.get("/drills/queue")
    def drills_queue(account: str, limit: int = Query(20, ge=1, le=100),
                     policy: str = "chesscom_like_v2",
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(drills.queue, conn, account, policy, limit=limit)

    @app.post("/drills/focus")
    def drills_focus(body: DrillFocus,
                     policy: str = "chesscom_like_v2",
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        return _stats_call(drills.focus, conn, body.account, policy,
                           moves=[m.model_dump() for m in body.moves])

    @app.post("/drills/attempt")
    def drills_attempt(body: DrillAttempt,
                       policy: str = "chesscom_like_v2",
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        try:
            return drills.attempt(conn, pool(), body.account, body.move_id,
                                  body.uci, practice=body.practice,
                                  policy=policy, solve_ms=body.solve_ms)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0] if e.args else e))
        except ValueError as e:
            raise HTTPException(422, str(e))

    # --------------------------------------------------------------- report

    @app.get("/report/latest")
    def report_latest(account: Optional[str] = None,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict | None:
        return report.latest_report(conn, account)

    @app.get("/report/history")
    def report_history(account: Optional[str] = None,
                       conn: sqlite3.Connection = Depends(get_conn)) -> list[dict]:
        return report.history(conn, account)

    @app.post("/report")
    def report_generate(body: ReportBody,
                        conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        try:
            return report.generate_report(conn, body.account,
                                          policy=body.policy, days=body.days)
        except LookupError as e:
            raise HTTPException(404, str(e))
        except Exception as e:  # LLM server down etc.
            raise HTTPException(502, f"report generation failed: {e!r}")

    # --------------------------------------------------------------- settings

    def _account_pid(conn: sqlite3.Connection, account: str | None) -> int | None:
        """Canonical self id for ?account=. Unknown handle (a fresh login
        that never synced, so no account row yet) = no account layer: the
        global settings, like every other account-scoped endpoint."""
        if not account:
            return None
        sess = session_for(conn, account)
        return None if sess is None else sess["self_player_id"]

    @app.get("/settings")
    def settings_get(account: Optional[str] = None,
                     conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Effective settings. With ?account=: the layering for THAT session
        (account_config over the global row) — the Settings page edits the
        logged-in account this way."""
        return {"settings": llm_config.resolve(conn,
                                               _account_pid(conn, account)),
                "defaults": dict(llm_config.DEFAULTS),
                "env": llm_config.env_overrides(),
                "account_keys": sorted(llm_config.ACCOUNT_KEYS)}

    @app.post("/settings")
    def settings_save(body: SettingsBody, account: Optional[str] = None,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """With ?account=: each key lands in its own layer — account-scoped
        keys (model, language, sync) in that session's row, global keys
        (embeddings, purge) in the shared row, exactly as displayed."""
        try:
            pid = _account_pid(conn, account)
            if pid is None:
                llm_config.save_settings(conn, body.settings)
            else:
                acct = {k: v for k, v in body.settings.items()
                        if k in llm_config.ACCOUNT_KEYS}
                glob = {k: v for k, v in body.settings.items()
                        if k not in llm_config.ACCOUNT_KEYS}
                if glob:
                    llm_config.save_settings(conn, glob)
                if acct:
                    llm_config.save_account_settings(conn, pid, acct)
        except ValueError as e:
            raise HTTPException(422, str(e))
        return {"settings": llm_config.resolve(conn, pid)}

    @app.post("/settings/test")
    def settings_test(account: Optional[str] = None,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Live probe of the SAVED settings (for one session with
        ?account=): one cheap chat (or, for the ollama format, GET
        /api/tags — no generation) plus an embeddings round-trip when
        embed_url is set. Never 5xx: the answer is in the payload so the
        Settings page can render it."""
        pid = _account_pid(conn, account)
        cfg = llm_config.resolve(conn, pid)
        out: dict = {"model": cfg["llm_model"], "llm_url": cfg["llm_url"]}
        t0 = time.time()
        try:
            base = cfg["llm_url"].rstrip("/")
            if cfg["api_format"] == "ollama":
                if base.endswith("/v1"):
                    base = base[:-3].rstrip("/")
                try:
                    req = urllib.request.Request(f"{base}/api/tags")
                    with urllib.request.urlopen(req, timeout=30):
                        pass
                except Exception:
                    # server without /api/tags: fall back to a tiny chat
                    report.chat([{"role": "user", "content": "ping"}],
                                conn=conn, max_tokens=16,
                                timeout=min(30, cfg["timeout"]),
                                self_player_id=pid, purpose="probe")
            else:
                report.chat([{"role": "user", "content": "ping"}],
                            conn=conn, max_tokens=16,
                            timeout=min(30, cfg["timeout"]),
                            self_player_id=pid, purpose="probe")
            out.update(ok=True, ms=int((time.time() - t0) * 1000))
        except Exception as e:
            out.update(ok=False, error=repr(e))
        if cfg["embed_url"]:
            try:
                habit.embed_texts(["test"], url=cfg["embed_url"],
                                  model=cfg["embed_model"])
                out["embeddings_ok"] = True
            except Exception as e:
                out["embeddings_ok"] = False
                out["embeddings_error"] = repr(e)
        else:
            out["embeddings_ok"] = None      # embeddings disabled
        return out

    @app.get("/llm/usage")
    def llm_usage_get(account: Optional[str] = None,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Token usage + cost estimate for one session (all rows without
        ?account=). Costs are recomputed at read time from the recorded token
        counts and the CURRENT price table (account `llm_prices` override >
        built-in DeepSeek defaults), so editing a price re-values history."""
        pid = _account_pid(conn, account)
        cfg = llm_config.resolve(conn, pid)
        out = llm_usage.summary(conn, pid, prices=cfg["llm_prices"])
        out["model"] = cfg["llm_model"]
        out["price"] = llm_usage.price_for(cfg["llm_model"], cfg["llm_prices"])
        return out

    # ----------------------------------------------------- database location

    def _db_info() -> dict:
        cur = current_db()
        try:
            size = cur.stat().st_size if cur.exists() else None
        except OSError:
            size = None
        return {"path": str(cur),
                "size_bytes": size,
                "opened_as": str(Path(db_path).resolve()),
                "redirected": Path(db_path).resolve() != cur}

    @app.get("/settings/purge")
    def purge_status(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Settings → storage status line: window, last run, what's due."""
        cfg = llm_config.resolve(conn)
        days = cfg["purge_older_than_days"]
        return {"days": days,
                "enabled": cfg["purge_enabled"],
                "embeddings_enabled": cfg["purge_embeddings_enabled"],
                "last_run_utc": purge.last_purge_utc(conn),
                "games_due": purge.count_with_notes(conn, days),
                "embed_positions_due": purge.count_embeddings_due(conn, days),
                "stale_vectors_due": purge.count_stale_vectors(conn)}

    @app.post("/settings/purge/run")
    def purge_run(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """One retention sweep NOW (the toggles run it daily; this runs it
        now) — exactly the enabled halves: old games' generated coach text
        (debrief, moment explanations, chat thread), and/or the cached
        position embeddings of positions seen only in past-window games
        — plus any vectors left by a superseded embedding model.
        Games, moves and engine analysis are never touched; text
        regenerates on demand and a refresh re-embeds positions back
        inside the window. VACUUM after: deletes free pages inside the
        file, VACUUM returns them to the filesystem. Blocked while a
        sync/analysis job runs — the sweep would fight the writer and
        VACUUM would stall it."""
        running = conn.execute(
            "SELECT id FROM job WHERE status IN ('queued','running') "
            "ORDER BY id DESC LIMIT 1").fetchone()
        if running:
            raise HTTPException(
                409, f"a sync/analysis job (#{running['id']}) is running — "
                     "the purge must wait for it")
        cfg = llm_config.resolve(conn)
        size0 = current_db().stat().st_size
        res = purge.purge(conn, cfg["purge_older_than_days"],
                          notes=cfg["purge_enabled"],
                          embeddings=cfg["purge_embeddings_enabled"])
        try:
            purge.vacuum(conn)
            size1 = current_db().stat().st_size
        except sqlite3.OperationalError as e:   # busy DB (rare): data is
            size1 = None                        # already deleted; compact later
            res["vacuum_error"] = repr(e)
        if size1 is not None:
            res["freed_bytes"] = max(0, size0 - size1)
        return res

    @app.get("/settings/db")
    def db_location_get() -> dict:
        """Where the SQLite file lives (Settings → Database)."""
        return _db_info()

    @app.post("/settings/db")
    def db_location_set(body: DbLocationBody,
                        conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Relocate the database without a restart. "move" copies the current
        data (VACUUM INTO: one consistent snapshot, WAL-safe); "new" creates an
        empty schema there. Either way the old path keeps a .location redirect
        so the startup --db default follows the file on the next boot. The old
        file itself is left untouched as a backup."""
        cur = current_db()
        if body.mode not in ("move", "new"):
            raise HTTPException(422, 'mode must be "move" or "new"')
        raw = (body.path or "").strip().strip('"')
        if not raw:
            raise HTTPException(422, "path must not be empty")
        if not (raw.startswith("/") or raw.startswith("~")):
            raise HTTPException(
                422, "path must be absolute (start with / or ~) — "
                     "it is read by the server, not your browser")
        if Path(raw).suffix.lower() != ".db":
            raise HTTPException(422, "path must end in .db (e.g. …/chessstats.db)")
        try:
            dest = Path(raw).expanduser().resolve()
        except (RuntimeError, OSError) as e:
            raise HTTPException(422, f"bad path: {e!r}")
        if dest == cur:
            raise HTTPException(409, "that is already the current database")
        if dest.is_dir():
            raise HTTPException(422, f"{dest} is a directory, not a file path")
        if dest.exists() or location_file(dest).exists():
            raise HTTPException(
                409, f"a database already exists at {dest} — pick another path "
                     f"(to return to a previous location, delete {dest} and "
                     f"its .location sidecar first — it is the stale copy)")
        running = conn.execute(
            "SELECT id FROM job WHERE status IN ('queued','running') "
            "ORDER BY id DESC LIMIT 1").fetchone()
        if running:
            raise HTTPException(
                409, f"a sync/analysis job (#{running['id']}) is running — "
                     "wait for it to finish first")
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            raise HTTPException(422, f"cannot create {dest.parent}: {e!r}")
        try:
            if body.mode == "move":
                sc = sqlite3.connect(str(cur))
                try:
                    sc.execute("VACUUM INTO ?", (str(dest),))
                finally:
                    sc.close()
            else:
                open_db(dest).close()
        except sqlite3.Error as e:
            try:
                dest.unlink(missing_ok=True)
            except OSError:
                pass
            raise HTTPException(500, f"could not write {dest}: {e!r}")

        # integrity gate: never re-point the server at a file that disagrees
        nc = open_db(dest)
        try:
            games = nc.execute("SELECT COUNT(*) AS n FROM game").fetchone()["n"]
            if body.mode == "move":
                src_n = conn.execute(
                    "SELECT COUNT(*) AS n FROM game").fetchone()["n"]
                if games != src_n:
                    nc.close()
                    dest.unlink(missing_ok=True)
                    raise HTTPException(
                        500, f"copy check failed ({games} games vs {src_n}) — "
                             "old path still active")
        finally:
            nc.close()
        try:
            location_file(cur).write_text(str(dest) + "\n")
            location_file(dest).unlink(missing_ok=True)
        except OSError as e:
            raise HTTPException(500, f"database copied to {dest} but the "
                                     f"pointer could not be written: {e!r} — "
                                     "not switched; create the redirect manually "
                                     "or fix permissions")
        _db["path"] = dest
        return {"path": str(dest), "mode": body.mode, "games": games,
                "previous_path": str(cur),
                "note": ("data copied; the previous file is still on disk as a "
                         "backup — delete it yourself once you are happy"
                         if body.mode == "move" else
                         ("empty database created; the previous file is "
                          "untouched — delete the .location file next to it "
                          "to start that one again directly"))}

    # --------------------------------------------------------------- jobs

    @app.post("/refresh")
    def refresh(body: RefreshBody) -> dict:
        job_id = jobs.create("fetch", {"username": body.username,
                                       "analyze": body.analyze})
        t = threading.Thread(target=_run_refresh, args=(job_id, body.username,
                                                         body.analyze, current_db(), pool),
                             daemon=True)
        t.start()
        return {"job_id": job_id, "status": "queued"}

    # ------------------------------------------------------------ subject check

    _SUBJECT_LOCK = threading.Lock()
    # job ids the user asked to stop: the worker reads the flag at its
    # checkpoints (while waiting for the lock, after the fetch, between
    # analysis chunks) and finishes the job as `cancelled`. In-memory on
    # purpose: a server restart drops the request; stale-job cleanup covers
    # the DB side.
    _SUBJECT_CANCEL: set[int] = set()
    _SUBJECT_CANCEL_LOCK = threading.Lock()
    # serializes the select-active → cancel → create sequence: two clicks
    # landing at the same millisecond (React StrictMode double-fires the
    # effect in dev) must produce ONE job, never a duplicate pair
    _SUBJECT_STATE_LOCK = threading.Lock()
    SUBJECT_ANALYSIS_CHUNK = 4        # games analyzed per cancel checkpoint
    SUBJECT_LOCK_WAIT_S = 120.0       # a replacing check waits at most this

    def _subject_cancel_requested(job_id: int) -> bool:
        with _SUBJECT_CANCEL_LOCK:
            return job_id in _SUBJECT_CANCEL

    def _subject_request_cancel(job_id: int) -> None:
        with _SUBJECT_CANCEL_LOCK:
            _SUBJECT_CANCEL.add(job_id)

    def _subject_clear_cancel(job_id: int) -> None:
        with _SUBJECT_CANCEL_LOCK:
            _SUBJECT_CANCEL.discard(job_id)

    @app.post("/fairplay/subject/check")
    def subject_check(body: SubjectCheckBody,
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Queue a subject check NOW: fetch the player's recent games from
        their public profile, ingest them under the session (subject mode:
        nothing attaches to self stats), engine-analyze, then the report is
        computed on demand. One check at a time, without the 409 dead-end:
        asking again for the same player attaches to the running job
        (`reused`), asking for another player cancels the running one and
        starts the new one (`replaced`)."""
        if body.source not in ("chesscom", "lichess"):
            raise HTTPException(422, "source must be chesscom or lichess")
        with _SUBJECT_STATE_LOCK:
            # pick the live job (the running one wins over a queued one)
            running = conn.execute(
                "SELECT id, status, params FROM job WHERE kind='subject_check' "
                "AND status IN ('queued','running') "
                "ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, "
                "id DESC LIMIT 1"
            ).fetchone()
            replaced = None
            if running:
                params = json.loads(running["params"] or "{}")
                same = (params.get("source") == body.source
                        and str(params.get("username") or "").casefold()
                            == body.username.casefold()
                        and int(params.get("limit") or 20) == body.limit)
                if same:
                    return {"job_id": running["id"], "status": running["status"],
                            "reused": True, "replaced": None}
                # another player: the old worker finishes as `cancelled` at
                # its next checkpoint; the new job waits for the lock (bounded)
                _subject_request_cancel(running["id"])
                replaced = int(running["id"])
            job_id = jobs.create("subject_check",
                                 {"source": body.source,
                                  "username": body.username,
                                  "limit": body.limit})
        threading.Thread(target=_run_subject_check,
                         args=(job_id, body.source, body.username, body.limit,
                               current_db(), pool, adapter_factory,
                               lichess_adapter_factory),
                         daemon=True).start()
        return {"job_id": job_id, "status": "queued", "reused": False,
                "replaced": replaced}

    @app.post("/fairplay/subject/cancel")
    def subject_cancel(body: SubjectCancelBody) -> dict:
        """Ask a queued/running subject check to stop: the worker sees the
        flag at its next checkpoint (after the fetch, between analysis
        chunks) and finishes the job as `cancelled`; the work already done
        stays cached, so a later re-check resumes from there. A finished job
        is a no-op; 404 for an unknown job or a job of another kind."""
        j = jobs.get(body.job_id)
        if not j or j["kind"] != "subject_check":
            raise HTTPException(404, "subject check job not found")
        active = j["status"] in ("queued", "running")
        if active:
            _subject_request_cancel(body.job_id)
        return {"job_id": body.job_id, "status": j["status"],
                "cancel_requested": active}

    def _run_subject_check(job_id: int, source: str, username: str, limit: int,
                           path: str | Path, get_pool,
                           chesscom_factory, lichess_factory) -> None:
        # the lock closes the window between the endpoint's pre-check and
        # the job's start: a second concurrent check would double the request
        # rate against the public APIs — the exact thing the pacing exists
        # to prevent (same pattern as the opponent sweep). A check that
        # replaced a running one waits for it to notice the cancel flag and
        # let go (bounded: a job must never hang queued forever).
        wait_until = time.time() + SUBJECT_LOCK_WAIT_S
        while not _SUBJECT_LOCK.acquire(timeout=0.25):
            if _subject_cancel_requested(job_id):
                jobs.finish(job_id, "cancelled", None, {"cancelled": True})
                _subject_clear_cancel(job_id)
                return
            if time.time() > wait_until:
                jobs.finish(job_id, "failed",
                            "previous subject check did not stop in time")
                _subject_clear_cancel(job_id)
                return
        jconn = open_db(path)
        jconn.execute("PRAGMA busy_timeout = 15000;")
        try:
            jobs.start(job_id)
            adapter = (chesscom_factory() if source == "chesscom"
                       else lichess_factory())
            payloads, games = adapter.fetch_recent(username, limit=limit)
            if _subject_cancel_requested(job_id):
                jobs.finish(job_id, "cancelled", None,
                            {"cancelled": True, "fetched": len(games)})
                return
            ing = Ingestor(jconn, {}, subject=username).ingest(payloads, games)
            # openings for the new games (book-exit marker for the decision
            # filter); idempotent blanket re-assign is cheap (~0.7 s / 500)
            assign_openings(jconn)
            if games:
                q = ",".join("?" * len(games))
                new_gids = [r["id"] for r in jconn.execute(
                    f"SELECT id FROM game WHERE source=? "
                    f"AND source_game_id IN ({q})",
                    [source, *(g.source_game_id for g in games)])]
            else:
                new_gids = []
            # analyze in small chunks so a cancel request lands between them
            # (the caches keep what is already done; a re-check resumes)
            analyzed = 0
            if new_gids:
                analyzer = Analyzer(jconn, get_pool())
                for i in range(0, len(new_gids), SUBJECT_ANALYSIS_CHUNK):
                    if _subject_cancel_requested(job_id):
                        break
                    analyzer.full_pipeline(new_gids[i:i + SUBJECT_ANALYSIS_CHUNK],
                                           ChessComLikeV2(), standard_params,
                                           brilliant_params)
                    analyzed += len(new_gids[i:i + SUBJECT_ANALYSIS_CHUNK])
                if analyzed:
                    lichess_acc.recompute(jconn, new_gids[:analyzed])
            if _subject_cancel_requested(job_id):
                jobs.finish(job_id, "cancelled", None,
                            {"cancelled": True, "analyzed": analyzed})
                return
            jobs.finish(job_id, "complete", None,
                        {"source": source, "username": username,
                         "fetched": len(games), "new_games": ing.games_new,
                         "analyzed": analyzed})
        except Exception as e:
            if _subject_cancel_requested(job_id):
                jobs.finish(job_id, "cancelled", None, {"cancelled": True})
            else:
                jobs.finish(job_id, "failed", repr(e))
        finally:
            jconn.close()
            _subject_clear_cancel(job_id)
            _SUBJECT_LOCK.release()

    @app.get("/fairplay/subject/report")
    def subject_report(source: str, username: str,
                       limit: int = Query(20, le=100),
                       policy: str = "chesscom_like_v2",
                       conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """The subject-check report for one player's recent games: per-game
        fair-play verdicts aggregated over the sample (flag rate vs the
        library base rate, standout games, consistency), scored against the
        subject's rating band. 404 when the player has no games in the DB
        yet (run the check first)."""
        try:
            return subject.report(conn, source, username, limit=limit,
                                  policy=policy)
        except LookupError as e:
            raise HTTPException(404, str(e)) from e

    @app.get("/settings/opponents")
    def opponents_status(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Opponent account watch: counters + last sweep for the Settings
        strip. 'flagged' is never detectable on the public APIs; open /
        closed / gone / unknown are."""
        cfg = llm_config.resolve(conn)
        r = conn.execute(
            """SELECT id, status, cursor FROM job WHERE kind='opponent_sweep'
               ORDER BY id DESC LIMIT 1""").fetchone()
        return {"enabled": cfg["opponent_watch_enabled"],
                "interval_hours": cfg["opponent_watch_interval_hours"],
                "last_sweep_utc": opponents.last_sweep(conn),
                "last_job": ({"id": r["id"], "status": r["status"],
                              "result": json.loads(r["cursor"]) if r["cursor"] else None}
                             if r else None),
                **opponents.countries_coverage(conn),
                **opponents.summary(conn)}

    @app.get("/settings/opponents/report")
    def opponents_report(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Closed/gone opponent accounts and the games you played against
        them (source links + score) — the report for "who got banned?".
        last_status_utc = when the watch noticed the account turn bad."""
        return opponents.closed_report(conn)

    @app.post("/settings/opponents/run")
    def opponents_run(body: OpponentSweepBody = OpponentSweepBody(),
                      conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """One status sweep NOW, in the background (one polite request per
        opponent, ~9 min for a full pass — same courtesy delays as sync)."""
        running = conn.execute(
            "SELECT id FROM job WHERE kind='opponent_sweep' "
            "AND status IN ('queued','running') ORDER BY id DESC LIMIT 1").fetchone()
        if running:
            raise HTTPException(409, f"an opponent sweep (#{running['id']}) "
                                     "is already running")
        job_id = jobs.create("opponent_sweep", {"max_new": body.max_new})
        threading.Thread(target=_run_opponent_sweep,
                         args=(job_id, body.max_new, current_db()),
                         daemon=True).start()
        return {"job_id": job_id, "status": "queued"}

    def _run_opponent_sweep(job_id: int, max_new: int,
                            path: str | Path) -> None:
        # The manual endpoint and the autosync loop each pre-check for an
        # active sweep, but the loop pre-checks minutes before starting
        # (it sits behind the refresh loop). The lock closes that window:
        # a second concurrent sweep would double the request rate, the
        # exact thing the polite pacing exists to prevent.
        if not _OPPONENT_SWEEP_LOCK.acquire(blocking=False):
            jobs.finish(job_id, "complete", None,
                        {"skipped": True,
                         "reason": "another opponent sweep is already running"})
            return
        jconn = open_db(path)
        jconn.execute("PRAGMA busy_timeout = 15000;")
        try:
            jobs.start(job_id)
            res = opponents.sweep(jconn, max_new=max_new)
            jobs.finish(job_id, "complete", cursor=res)
        except Exception as e:
            jobs.finish(job_id, "failed", repr(e))
        finally:
            jconn.close()
            _OPPONENT_SWEEP_LOCK.release()

    @app.post("/settings/opponents/countries/run")
    def opponents_countries_run(
            body: OpponentSweepBody = OpponentSweepBody(),
            conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Read public profiles to fill opponent country flags, in the
        background (one polite request per never-checked opponent)."""
        running = conn.execute(
            "SELECT id FROM job WHERE kind='country_sweep' "
            "AND status IN ('queued','running') ORDER BY id DESC "
            "LIMIT 1").fetchone()
        if running:
            raise HTTPException(409, f"a country sweep (#{running['id']}) "
                                     "is already running")
        job_id = jobs.create("country_sweep", {"max_new": body.max_new})
        threading.Thread(target=_run_country_sweep,
                         args=(job_id, body.max_new, current_db()),
                         daemon=True).start()
        return {"job_id": job_id, "status": "queued"}

    def _kick_country_backfill(path: str | Path) -> None:
        """Background, polite: read the public profile of opponents whose
        country was never checked (a sync brings new opponents — without
        this the flag only appeared after a manual Settings sweep). Skips
        when a country sweep already runs."""
        if not _COUNTRY_SWEEP_LOCK.acquire(blocking=False):
            return

        def run() -> None:
            c = open_db(path)
            try:
                c.execute("PRAGMA busy_timeout = 15000;")
                opponents.refresh_countries(c)
            except Exception:
                pass
            finally:
                c.close()
                _COUNTRY_SWEEP_LOCK.release()

        threading.Thread(target=run, daemon=True).start()

    def _run_country_sweep(job_id: int, max_new: int,
                           path: str | Path) -> None:
        if not _COUNTRY_SWEEP_LOCK.acquire(blocking=False):
            jobs.finish(job_id, "complete", None,
                        {"skipped": True,
                         "reason": "another country sweep is already running"})
            return
        jconn = open_db(path)
        jconn.execute("PRAGMA busy_timeout = 15000;")
        try:
            jobs.start(job_id)
            res = opponents.refresh_countries(jconn, max_new=max_new)
            jobs.finish(job_id, "complete", cursor=res)
        except Exception as e:
            jobs.finish(job_id, "failed", repr(e))
        finally:
            jconn.close()
            _COUNTRY_SWEEP_LOCK.release()

    # ------------------------------------------------------------- backups

    @app.get("/settings/backups")
    def backups_get() -> dict:
        """Snapshots on disk, newest-first (Settings → backups)."""
        return {"backups": backups.list_snapshots(current_db())}

    def _backup_busy(conn: sqlite3.Connection):
        return conn.execute(
            "SELECT id FROM job WHERE status IN ('queued','running') "
            "ORDER BY id DESC LIMIT 1").fetchone()

    @app.post("/settings/backups/run")
    def backups_run(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """One verified snapshot NOW (VACUUM INTO — consistent even while
        the app writes; quick_check + game count must agree or the file is
        deleted and the call fails). Refused while a sync/analysis job is
        running, the same courtesy as the relocation flow."""
        running = _backup_busy(conn)
        if running:
            raise HTTPException(409, f"a sync/analysis job (#{running['id']}) "
                                     "is running — back up after it finishes")
        cfg = llm_config.resolve(conn)
        try:
            res = backups.create(current_db(), keep=cfg["backup_keep"])
        except (RuntimeError, sqlite3.Error) as e:
            raise HTTPException(500, f"backup failed: {e}") from e
        return res

    @app.get("/settings/backups/{name}/download")
    def backups_download(name: str) -> FileResponse:
        try:
            path = backups.snapshot_path(current_db(), name)
        except (ValueError, FileNotFoundError) as e:
            raise HTTPException(404, "no such backup") from e
        return FileResponse(path, media_type="application/x-sqlite3",
                            filename=path.name)

    @app.delete("/settings/backups/{name}")
    def backups_delete(name: str) -> dict:
        try:
            backups.delete(current_db(), name)
        except (ValueError, FileNotFoundError) as e:
            raise HTTPException(404, "no such backup") from e
        return {"deleted": name}

    @app.delete("/accounts/data")
    def account_data_wipe(body: AccountWipeBody,
                          conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Danger zone — delete ONE account's data (Settings → Danger zone).
        Every game the displayed session played, all rows derived from those
        games, its habit coach, reports and the rating history of every
        handle of the session. Other accounts stay untouched; the login
        stays (↻ re-sync can rebuild); the session's settings row stays
        unless also_settings. Blocked while a sync/analysis job runs — the
        wipe must not fight the writer."""
        running = _backup_busy(conn)
        if running:
            raise HTTPException(
                409, f"a sync/analysis job (#{running['id']}) is running — "
                     "the wipe must wait for it")
        try:
            res = wipe.wipe_account(conn, body.username,
                                    also_settings=body.also_settings)
        except LookupError as e:
            raise HTTPException(404, str(e)) from e
        try:
            conn.execute("VACUUM")   # hand the freed pages back
        except sqlite3.OperationalError:
            pass                     # busy DB: already deleted, compact later
        return res

    @app.get("/jobs/{job_id}")
    def get_job(job_id: int) -> dict:
        j = jobs.get(job_id)
        if not j:
            raise HTTPException(404, "job not found")
        return j

    @app.get("/activity/active")
    def activity_active(conn: sqlite3.Connection = Depends(get_conn)) -> dict:
        """Queued/running background work for the global activity chip dock
        (coach moment generations with live done/total progress + the tracked
        job kinds), plus `recent` — the newest finished events for the
        activity bell menu. Sync (`fetch`) and the Lichess reference build
        keep their own chips; their finished rows also appear in `recent`."""
        def game_numbers(game_ids: set[int]) -> dict[int, int]:
            ids = sorted(game_ids)
            if not ids:
                return {}
            q = ",".join("?" * len(ids))
            owners: dict[int, int] = {}
            for r in conn.execute(
                    f"""SELECT gp.game_id, gp.player_id FROM game_player gp
                          JOIN player p ON p.id = gp.player_id
                         WHERE p.account_id IS NOT NULL
                           AND gp.game_id IN ({q})""", ids):
                owners.setdefault(r["game_id"], r["player_id"])
            by_owner: dict[int, dict[int, int]] = {}
            out: dict[int, int] = {}
            for gid, pid in owners.items():
                if pid not in by_owner:
                    by_owner[pid] = gameno.numbering(conn, pid)
                n = by_owner[pid].get(gid)
                if n is not None:
                    out[gid] = n
            return out

        jobs_out = []
        for r in conn.execute(
                "SELECT id, kind, status, params, cursor, started_utc "
                "FROM job WHERE status IN ('queued','running') AND kind IN "
                "('habit_fit','subject_check','opponent_sweep','country_sweep') "
                "ORDER BY id").fetchall():
            params = json.loads(r["params"]) if r["params"] else {}
            cursor = json.loads(r["cursor"]) if r["cursor"] else {}
            jobs_out.append({"kind": r["kind"], "job_id": r["id"],
                             "status": r["status"], "params": params,
                             "cursor": cursor, "started_utc": r["started_utc"]})
        active_rows = conn.execute(
            """SELECT cr.game_id, cr.status, cr.progress,
                      cr.requested_utc, cr.updated_utc
                 FROM coach_request cr
                WHERE cr.status IN ('queued','running')
                ORDER BY cr.requested_utc""").fetchall()
        active_nums = game_numbers({r["game_id"] for r in active_rows})
        moments_out = []
        for r in active_rows:
            prog = json.loads(r["progress"]) if r["progress"] else {}
            moments_out.append({
                "kind": "coach_moments", "game_id": r["game_id"],
                "my_game_no": active_nums.get(r["game_id"]),
                "status": r["status"],
                "done": prog.get("done"), "total": prog.get("total"),
                "requested_utc": r["requested_utc"],
                "updated_utc": r["updated_utc"]})

        recent: list[dict] = []
        for r in conn.execute(
                "SELECT id, kind, status, params, error, "
                "COALESCE(finished_utc, started_utc, created_utc) AS at "
                "FROM job WHERE status IN ('complete','failed','cancelled') "
                "AND kind IN ('fetch','reference_build','habit_fit',"
                "'subject_check','opponent_sweep','country_sweep') "
                "ORDER BY at DESC LIMIT 20").fetchall():
            recent.append({
                "kind": r["kind"], "job_id": r["id"], "status": r["status"],
                "params": json.loads(r["params"]) if r["params"] else {},
                "error": r["error"], "at": r["at"]})
        recent_moments = conn.execute(
            """SELECT game_id, status, error, updated_utc
                 FROM coach_request
                WHERE status IN ('done','failed')
                ORDER BY updated_utc DESC LIMIT 20""").fetchall()
        recent_nums = game_numbers({r["game_id"] for r in recent_moments})
        for r in recent_moments:
            recent.append({
                "kind": "coach_moments", "game_id": r["game_id"],
                "my_game_no": recent_nums.get(r["game_id"]),
                "status": "complete" if r["status"] == "done" else "failed",
                "error": r["error"], "at": r["updated_utc"]})
        recent.sort(key=lambda e: e["at"] or 0, reverse=True)
        return {"moments": moments_out, "jobs": jobs_out,
                "recent": recent[:20]}

    @app.get("/sync/status")
    def sync_status(conn: sqlite3.Connection = Depends(get_conn)) -> Optional[dict]:
        """Latest fetch job (manual or auto), summarized for the games-page
        strip: when it ran, whether it was automatic, how many games it added."""
        r = conn.execute(
            "SELECT id, status, params, cursor, started_utc, finished_utc, error"
            " FROM job WHERE kind='fetch' ORDER BY id DESC LIMIT 1").fetchone()
        if not r:
            return None
        cur = json.loads(r["cursor"]) if r["cursor"] else {}
        params = json.loads(r["params"]) if r["params"] else {}
        return {"job_id": r["id"], "status": r["status"],
                "auto": bool(params.get("auto")),
                "synced_utc": r["finished_utc"] or r["started_utc"],
                "new_games": cur.get("new_games"),
                "error": r["error"]}

    def _run_refresh(job_id: int, username: str, analyze: bool,
                     path: str | Path, get_pool) -> None:
        # own connection: the job thread is the heavy writer (WAL keeps
        # readers on the request conn unblocked)
        jconn = open_db(path)
        jconn.execute("PRAGMA busy_timeout = 15000;")
        try:
            with _job_lock:
                jobs.start(job_id)
                # a session is one login with up to two site handles; the
                # handle in the request resolves to both. First-ever refresh
                # on an empty DB has no session yet: single chess.com handle,
                # the ingest below creates the rows.
                sess = session_for(jconn, username)
                names = dict(sess["names"]) if sess else {"chesscom": username}
                ing = None
                lichess_since = None
                if "chesscom" in names:
                    adapter = adapter_factory()
                    # months already archived verbatim (url ends /YYYY/MM); the
                    # current month is always refetched: chess.com appends to it
                    archived = set()
                    for r in jconn.execute(
                            "SELECT url FROM raw_payload WHERE source='chesscom' "
                            "AND kind='archive'"):
                        tail = (r["url"] or "").rsplit("/games/", 1)[-1]
                        if len(tail) == 7 and tail[4] == "/":
                            archived.add(tail)
                    this_month = time.strftime("%Y/%m")
                    inv = adapter.list_inventory(names["chesscom"], None)
                    months = [e.source_game_id for e in inv]
                    new_months = [m for m in months
                                  if m not in archived or m == this_month]
                    if new_months:
                        payloads, games = adapter.fetch(names["chesscom"], new_months)
                        ing = Ingestor(jconn, names).ingest(payloads, games)
                else:
                    new_months = []
                if "lichess" in names:
                    # incremental export: watermark = newest lichess game minus
                    # a 6 h overlap (re-fetched rows dedup on game_source_key +
                    # payload sha, so the overlap is free). No lichess games
                    # yet: start at the account's first game.
                    ladapter = lichess_adapter_factory()
                    row = jconn.execute("SELECT MAX(start_utc) AS m FROM game "
                                        "WHERE source='lichess'").fetchone()
                    if row["m"] is not None:
                        wm = str(int(row["m"]) - 21_600_000)
                    else:
                        wm = ladapter.list_inventory(
                            names["lichess"], None)[0].source_game_id
                    payloads, games = ladapter.fetch(names["lichess"], [wm])
                    res = Ingestor(jconn, names).ingest(payloads, games)
                    if ing is None:
                        ing = res
                    else:
                        ing.merge(res)
                    lichess_since = wm
                # book is standard-start only and cheap (~0.7 s / 524 games):
                # blanket idempotent (re)assign covers new games + new book
                assign_openings(jconn)
                # new games bring new opponents: fetch their missing country
                # flag in the background (the flags would otherwise stay
                # empty until a manual Settings sweep)
                _kick_country_backfill(path)
                # a sync that added games moves the whole-library numbers the
                # deep analysis report embeds (stats.overview: counts, score,
                # trends); drop the memo so the Analysis page reflects the new
                # games instead of a pre-sync snapshot. (When analyze=True the
                # branch below invalidates again via full_pipeline — harmless;
                # this covers the sync-only analyze=False path.)
                if ing is not None and ing.games_new > 0:
                    deep_analysis.invalidate_deep_cache()
                new_analyses: list[int] = []
                if analyze:
                    gids = [r["id"] for r in jconn.execute(
                        "SELECT id FROM game WHERE id NOT IN "
                        "(SELECT game_id FROM analysis_state WHERE status='complete')")]
                    if gids:
                        Analyzer(jconn, get_pool()).full_pipeline(
                            gids, ChessComLikeV2(), standard_params, brilliant_params)
                        lichess_acc.recompute(jconn, gids)
                        new_analyses = gids
                elif analyze:
                    # idempotent catch-up: games analyzed before this metric
                    # existed get their lichess accuracy without engine work
                    missing = [r["id"] for r in jconn.execute(
                        "SELECT g.id FROM game g "
                        "JOIN analysis_state s ON s.game_id=g.id "
                        "  AND s.status='complete' "
                        "LEFT JOIN game_lichess_accuracy gla ON gla.game_id=g.id "
                        "WHERE gla.game_id IS NULL")]
                    if missing:
                        lichess_acc.recompute(jconn, missing)
                # auto-coach: scope to the N most recent new games (a bulk
                # import must not queue thousands of LLM debriefs), then
                # probe the endpoint once before starting the worker — down
                # means skip with a cursor note, not per-game failures.
                coach_info: dict | None = None
                if analyze and new_analyses:
                    if not auto_coach:
                        coach_info = {"state": "off"}
                    else:
                        pid = _account_pid(jconn, username)
                        ccfg = llm_config.resolve(jconn, pid)
                        n = int(ccfg["auto_coach_last_n"])
                        if n <= 0:
                            coach_info = {"state": "disabled"}
                        else:
                            new_set = set(new_analyses)
                            rows = jconn.execute(
                                "SELECT id, start_utc FROM game").fetchall()
                            scoped = [r["id"] for r in sorted(
                                (r for r in rows if r["id"] in new_set),
                                key=lambda r: -(r["start_utc"] or 0))[:n]]
                            try:
                                report.chat(
                                    [{"role": "user", "content": "ping"}],
                                    conn=jconn, max_tokens=16,
                                    timeout=min(30, ccfg["timeout"]),
                                    self_player_id=pid, purpose="probe")
                            except Exception as pe:
                                coach_info = {"state": "skipped",
                                              "error": repr(pe)[:200]}
                            else:
                                threading.Thread(
                                    target=_coach_new_games,
                                    args=(path, scoped),
                                    daemon=True).start()
                                coach_info = {"state": "queued",
                                              "scoped": len(scoped),
                                              "new": len(new_analyses)}
                # habit clusters: best-effort — needs the embeddings
                # endpoint (llama.cpp/Ollama) for new embeddings; never
                # fail the refresh job over it
                if fit_habits:
                    try:
                        habit.fit_account(jconn, username)
                    except Exception as he:  # embeddings down / too few positions
                        habit_note = repr(he)
                    else:
                        habit_note = None
                else:
                    habit_note = "disabled"
                jobs.finish(job_id, "complete", cursor={
                    "new_archives": new_months,
                    # no new archive months -> no ingest pass -> zero new games
                    "new_games": 0 if ing is None else ing.games_new,
                    "ingest": None if ing is None else str(ing),
                    "lichess_since": lichess_since,
                    "habit": habit_note,
                    "coach": coach_info})
        except Exception as e:  # job never aborts silently
            jobs.finish(job_id, "failed", error=repr(e))
        finally:
            jconn.close()

    def _coach_new_games(path: str | Path, gids: list[int]) -> None:
        """Auto-debrief: for the scoped new games of a refresh (newest
        first — the caller trims to auto_coach_last_n and pre-checks the
        endpoint), run the debrief + all significant-moment explanations.
        One worker on purpose: the LLM endpoint is single-instance, and a
        user opening a game mid-queue still gets partial results (each row
        commits alone). coach_request rows carry status so the game page
        polls as usual. Circuit breaker: 3 consecutive failures stop the
        queue — the endpoint is down, don't burn through the rest."""
        w = open_db(path)
        w.execute("PRAGMA busy_timeout = 15000;")
        try:
            consecutive = 0
            for gid in gids:
                try:
                    pol_id, run_id = coach.resolve_run(w, gid, "chesscom_like_v2")
                except LookupError:
                    continue
                if coach.cached_debrief(w, gid) is not None:
                    km = coach.moments_to_narrate(w, gid, pol_id, run_id)
                    cm = coach.cached_moments(w, gid)
                    if all(m["ply"] in cm for m in km):
                        continue  # fully covered (manual generate / backfill)
                coach.set_request_status(w, gid, "running")
                try:
                    coach.generate_debrief(w, gid, "chesscom_like_v2")
                    if coach.moments_to_narrate(w, gid, pol_id, run_id):
                        def progress(done: int, total: int, _ply: int,
                                     _w=w, _gid=gid) -> None:
                            coach.set_request_progress(_w, _gid, done, total)

                        coach.generate_moments(w, gid, "chesscom_like_v2",
                                               progress_cb=progress)
                    coach.set_request_status(w, gid, "done")
                    consecutive = 0
                except Exception as e:
                    coach.set_request_status(w, gid, "failed", repr(e))
                    consecutive += 1
                    if consecutive >= 3:
                        break  # endpoint down: stop, don't queue failures
        finally:
            w.close()

    # ------------------------------------------------------------- autosync
    # One daemon loop per server: reads the DB settings every poll, so the
    # toggle and interval take effect without a restart. Sync is PER SESSION:
    # every self player's effective settings (global < its account_config
    # row) decide whether its handles sync, on its own interval. The anchor
    # is that session's newest fetch job — a manual ↻ refresh counts as a
    # sync, so the timer never double-fetches right after a click. Disabled
    # by default.
    # The loop also carries the once-a-day storage purge (Settings →
    # storage): same cheap-poll pattern, gated by purge_enabled. And the
    # periodic opponent account watch (Settings → opponents): gated by
    # opponent_watch_enabled, due on opponent_watch_interval_hours after the
    # last finished opponent_sweep job — a manual run resets the clock too.

    _stop = threading.Event()
    _purged_ms = 0.0

    def _autosync_loop() -> None:
        nonlocal _purged_ms
        while not _stop.wait(sync_poll_seconds):
            try:
                sconn = open_db(current_db())
                due_accounts: list[str] = []
                due_opponents = False
                try:
                    if _purged_ms == 0.0:
                        # survive restarts: the day clock starts at the last
                        # logged sweep, not at this server's boot
                        _purged_ms = float(purge.last_purge_utc(sconn) or 0)
                    gcfg = llm_config.resolve(sconn)
                    if (gcfg["purge_enabled"] or gcfg["purge_embeddings_enabled"]) \
                            and time.time() * 1000 - _purged_ms >= purge.DAY_LOOP_MS:
                        _purged_ms = time.time() * 1000
                        try:
                            r = purge.purge(sconn, gcfg["purge_older_than_days"],
                                            notes=gcfg["purge_enabled"],
                                            embeddings=gcfg["purge_embeddings_enabled"])
                            if (r["games"] or r["positions"]
                                    or r["stale_vectors"]):
                                purge.vacuum(sconn)
                        except sqlite3.OperationalError:
                            pass    # DB busy (a job writes): tomorrow's poll retries
                    # one sync decision per session (its effective settings
                    # decide); the handle to fetch = the session's primary
                    # account row — _run_refresh syncs every handle of the
                    # session from it
                    now_ms = time.time() * 1000
                    for row in sconn.execute(
                        """SELECT a.self_player_id AS pid, a.username AS handle
                           FROM account a
                           WHERE a.self_player_id IS NOT NULL
                           GROUP BY a.self_player_id
                           ORDER BY MIN(a.source)"""
                    ).fetchall():
                        cfg = llm_config.resolve(sconn, row["pid"])
                        if not cfg["auto_sync_enabled"] or not row["handle"]:
                            continue
                        last = sconn.execute(
                            """SELECT MAX(j.finished_utc) AS t FROM job j
                               WHERE j.kind='fetch'
                                 AND j.status IN ('complete','failed')
                                 AND j.id IN (
                                     SELECT j2.id FROM job j2
                                     WHERE json_extract(j2.params,'$.username')
                                           IN (SELECT username FROM account
                                                 WHERE self_player_id=?))""",
                            (row["pid"],)).fetchone()["t"]
                        due = (last or 0) + cfg["auto_sync_interval_hours"] * 3_600_000
                        if due <= now_ms:
                            due_accounts.append(row["handle"])
                    # opponent watch due? global setting; clock = last
                    # finished sweep job (manual runs count, restarts survive)
                    if gcfg["opponent_watch_enabled"]:
                        last_sw = opponents.last_sweep(sconn)
                        due_sw = (last_sw or 0) \
                            + gcfg["opponent_watch_interval_hours"] * 3_600_000
                        busy = sconn.execute(
                            """SELECT 1 FROM job WHERE kind='opponent_sweep'
                               AND status IN ('queued','running') LIMIT 1""").fetchone()
                        if due_sw <= now_ms and not busy:
                            due_opponents = True
                    # database backup due? global setting; clock = newest
                    # snapshot file itself (manual runs count, restarts
                    # survive). Skipped while any job runs — the snapshot
                    # would race a relocation, and VACUUM is cheapest when
                    # the app is idle.
                    if gcfg["backup_enabled"] \
                            and (backups.latest_utc(current_db()) or 0) \
                            + gcfg["backup_interval_hours"] * 3_600_000 <= now_ms \
                            and not sconn.execute(
                                "SELECT 1 FROM job "
                                "WHERE status IN ('queued','running') LIMIT 1"
                            ).fetchone():
                        try:  # a failed backup retries on the next poll
                            backups.create(current_db(), keep=gcfg["backup_keep"])
                        except Exception:
                            pass
                finally:
                    sconn.close()
                for account in due_accounts:
                    jid = jobs.create("fetch", {"username": account,
                                                "analyze": True, "auto": True})
                    _run_refresh(jid, account, True, current_db(), pool)
                if due_opponents:
                    jid = jobs.create("opponent_sweep", {"max_new": 600,
                                                         "auto": True})
                    threading.Thread(target=_run_opponent_sweep,
                                     args=(jid, 600, current_db()),
                                     daemon=True).start()
            except Exception:  # a bad poll must never kill the loop
                continue

    if start_auto_sync:
        threading.Thread(target=_autosync_loop, name="chessstats-autosync",
                         daemon=True).start()

    # warm the fair-play AND rating-trend caches in the background so the first
    # /games list view, /fairplay/flagged call, and dashboard rating chart are
    # instant instead of paying the whole-DB reference pass or bootstrap CI.
    # prewarm_levels fills the per-game verdict cache AND the memoized
    # reference pass; rating_trend prewarm fills both memo keys the dashboard
    # uses. Best-effort -- a failure just leaves the cache cold (recomputed on
    # use).
    def _prewarm_caches() -> None:
        try:
            c = open_db(current_db(), check_same_thread=False)
            try:
                fairplay.prewarm_levels(c)
                # guarantee the reference pass is memoized even when no game
                # level was cached (an empty verdict set would skip it).
                fairplay._ref_stats(c, "chesscom_like_v2")
                # prewarm rating_trend for the dashboard's queries using the
                # actual display name(s) from the database (the frontend sends
                # player.name, not account.username). Dashboard sends
                # exclude=["daily"] per RATING_EXCLUDE.
                display_names = [r["name"] for r in c.execute(
                    "SELECT DISTINCT p.name FROM player p "
                    "JOIN account a ON a.self_player_id = p.id "
                    "WHERE p.name IS NOT NULL")]
                for name in display_names:
                    stats.rating_trend(c, name, months=3,
                                       time_class="rapid", exclude=["daily"])
                    stats.rating_trend(c, name, months=0,
                                       time_class="rapid", exclude=["daily"])
            finally:
                c.close()
        except Exception:
            pass
    threading.Thread(target=_prewarm_caches,
                     name="chessstats-cache-prewarm", daemon=True).start()

    app.router.on_shutdown.append(_stop.set)

    dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="spa")

    return app


def _start_fen(conn: sqlite3.Connection, game_id: int) -> str:
    r = conn.execute("SELECT start_fen FROM game WHERE id=?", (game_id,)).fetchone()
    return r["start_fen"] if r and r["start_fen"] else chess.STARTING_FEN


def _game_players(conn: sqlite3.Connection, game_id: int) -> dict:
    """Same name resolution as the games-list query (account username, else
    the scraped source username) plus rating and result glyph inputs, and
    the account-watch status for opponent-side players (None for myself or
    handles the sweep has not seen)."""
    rows = conn.execute(
        """SELECT gp.color, gp.rating,
                  COALESCE((SELECT a.username FROM account a
                            WHERE a.self_player_id=p.id AND a.source=g.source),
                           a.username, p.source_username) AS name,
                  p.source AS source, p.source_username AS handle,
                  p.account_id IS NOT NULL AS is_self,
                  p.country AS country,
                  ow.status AS watch_status
           FROM game_player gp
           JOIN player p ON p.id=gp.player_id
           JOIN game g ON g.id=gp.game_id
           LEFT JOIN account a ON a.id=p.account_id
           LEFT JOIN opponent_watch ow ON ow.source=g.source
                AND ow.username=p.source_username AND p.account_id IS NULL
           WHERE gp.game_id=?""", (game_id,)).fetchall()
    return {r["color"]: {"name": r["name"], "rating": r["rating"],
                         "source": r["source"], "handle": r["handle"],
                         "is_self": bool(r["is_self"]),
                         "country": r["country"],
                         "watch_status": r["watch_status"]} for r in rows}


# ---------------------------------------------------------------- games list
# The games list pages server-side: every chip on the games page narrows the
# SQL (or, for the fair-play verdict, a bounded candidate pass), so a
# 10 000-game library costs one page of rows per request instead of all of
# them. Shared by /games (the page) and /games/count (the totals) so both
# answer the same filters.

# white/black display names — the SAME expression the /games SELECT uses, so
# the search box matches exactly what the cards render
_GN_WHITE = ("COALESCE((SELECT a.username FROM account a"
             " WHERE a.self_player_id=pw.id AND a.source=g.source),"
             " wu.username, pw.source_username)")
_GN_BLACK = ("COALESCE((SELECT a.username FROM account a"
             " WHERE a.self_player_id=pb.id AND a.source=g.source),"
             " bu.username, pb.source_username)")

# the games-list row columns + their joins (game g, the white/black
# game_player rows gpw/gpb, their players/accounts, the opening)
_GN_COLS = (f"g.id, g.source, g.source_game_id, g.rules, g.time_class,"
            f" g.time_control, g.start_utc, g.end_utc, g.result,"
            f" g.moves_ply AS plies, g.rated, g.termination,"
            f" gpw.rating AS white_rating, gpb.rating AS black_rating,"
            f" pw.country AS white_country, pb.country AS black_country,"
            f" {_GN_WHITE} AS white, {_GN_BLACK} AS black,"
            f" op.eco AS opening_eco, op.name AS opening_name,"
            f" EXISTS(SELECT 1 FROM analysis_state s"
            f"        WHERE s.game_id=g.id AND s.status='complete')"
            f" AS analyzed")
_GN_LIST_FROM = ("FROM game g"
                 " LEFT JOIN game_player gpw ON gpw.game_id=g.id"
                 "      AND gpw.color='white'"
                 " LEFT JOIN game_player gpb ON gpb.game_id=g.id"
                 "      AND gpb.color='black'"
                 " LEFT JOIN player pw ON pw.id=gpw.player_id"
                 " LEFT JOIN player pb ON pb.id=gpb.player_id"
                 " LEFT JOIN account wu ON wu.id=pw.account_id"
                 " LEFT JOIN account bu ON bu.id=pb.account_id"
                 " LEFT JOIN opening op ON op.game_id=g.id")


def _game_scope(conn: sqlite3.Connection, account: Optional[str],
                time_class: Optional[str]):
    """The account + time-class scope every games query starts from.
    Returns (where, params, me): me is the session's canonical self player
    id (None when browsing an unknown handle by exact name)."""
    where: list = []
    params: list = []
    me = None
    if account:
        sess = session_for(conn, account)
        if sess:
            me = sess["self_player_id"]
            where.append("(gpw.player_id=? OR gpb.player_id=?)")
            params += [me, me]
        else:
            where.append("(wu.username=? OR bu.username=?)")
            params += [account, account]
    if time_class and time_class != "all":
        where.append("g.time_class=?")
        params.append(time_class)
    return where, params, me


def _game_list_where(conn: sqlite3.Connection, account: Optional[str],
                     time_class: Optional[str], site: str, result: str,
                     analysis: str, debrief: str, seen: str, fav: str,
                     q: Optional[str], flag: str = "all", rated: str = "all"):
    """WHERE fragments for the games-page chips on top of _game_scope.
    fair-play flagged/clear is NOT handled here — its level is a Python-side
    engine verdict (see _game_flagged_clear_ids). Param order matches
    placeholder order."""
    where, params, me = _game_scope(conn, account, time_class)
    if site and site != "all":
        where.append("g.source=?")
        params.append(site)
    if rated == "rated":
        where.append("g.rated=1")
    elif rated == "unrated":
        # NULL = the feed gave no rated flag (some old imports / variants):
        # not a rated game, so it belongs with the unrated ones
        where.append("COALESCE(g.rated,0)=0")
    if flag in ("closed", "gone"):
        # opponent account watch (Settings): the opponent player row of the
        # game (account_id NULL, same join as the card badge) has that status
        where.append(
            "EXISTS(SELECT 1 FROM game_player gpo"
            " JOIN player po ON po.id=gpo.player_id"
            " JOIN opponent_watch ow ON ow.source=g.source"
            "      AND ow.username=po.source_username"
            " WHERE gpo.game_id=g.id AND po.account_id IS NULL"
            " AND ow.status=?)")
        params.append(flag)
    if result and result != "all" and me is not None:
        # gpw/gpb are the white/black game_player rows and "me" is one of them
        # (the account filter guarantees it), so my POV = side played + result
        if result == "draw":
            where.append("g.result='draw'")
        elif result == "win":
            where.append("((g.result='white' AND gpw.player_id=?)"
                         " OR (g.result='black' AND gpb.player_id=?))")
            params += [me, me]
        elif result == "loss":
            where.append("((g.result='black' AND gpw.player_id=?)"
                         " OR (g.result='white' AND gpb.player_id=?))")
            params += [me, me]
    if analysis == "analyzed":
        where.append("EXISTS(SELECT 1 FROM analysis_state s"
                     " WHERE s.game_id=g.id AND s.status='complete')")
    elif analysis == "pending":
        where.append("NOT EXISTS(SELECT 1 FROM analysis_state s"
                     " WHERE s.game_id=g.id AND s.status='complete')")
    if debrief in ("has", "none"):
        sess = session_for(conn, account) if account else None
        lang = llm_config.current_language(
            conn, sess["self_player_id"] if sess else None)
        if debrief == "has":
            where.append("EXISTS(SELECT 1 FROM game_coach gc"
                         " WHERE gc.game_id=g.id AND gc.lang=?)")
            params.append(lang)
        else:  # none = analyzed but not yet debriefed
            where.append("(EXISTS(SELECT 1 FROM analysis_state s"
                         " WHERE s.game_id=g.id AND s.status='complete')"
                         " AND NOT EXISTS(SELECT 1 FROM game_coach gc"
                         " WHERE gc.game_id=g.id AND gc.lang=?))")
            params.append(lang)
    if seen == "new" and me is not None:
        where.append("NOT EXISTS(SELECT 1 FROM game_visit v"
                     " WHERE v.player_id=? AND v.game_id=g.id)")
        params.append(me)
    elif seen == "seen" and me is not None:
        where.append("EXISTS(SELECT 1 FROM game_visit v"
                     " WHERE v.player_id=? AND v.game_id=g.id)")
        params.append(me)
    if fav == "fav" and me is not None:
        where.append("EXISTS(SELECT 1 FROM game_favorite f"
                     " WHERE f.player_id=? AND f.game_id=g.id)")
        params.append(me)
    if q:
        where.append("(lower(" + _GN_WHITE + " || ' ' || " + _GN_BLACK
                     + " || ' ' || COALESCE(op.name,'')"
                     " || ' ' || COALESCE(op.eco,''))) LIKE ?")
        params.append(f"%{q.lower()}%")
    return where, params, me


def _game_flagged_clear_ids(conn: sqlite3.Connection, account: Optional[str],
                            time_class: Optional[str], site: str, result: str,
                            analysis: str, debrief: str, seen: str, fav: str,
                            q: Optional[str], policy: str, want: str,
                            rated: str = "all") -> list:
    """Ids of the games matching the non-flag chips AND the fair-play verdict
    `want` ("flagged" = watch-or-worse, "clear" = clean). The level is an
    engine-outlier verdict computed in Python, so this pulls the candidate
    games, scores them through the (prewarmed) fair-play cache, and keeps the
    ones whose strict level matches. Returned in list order (finished last
    first: end_utc when known — a daily game just finished belongs at the top
    even if it started days earlier — falling back to start_utc).
    """
    where, params, me = _game_list_where(conn, account, time_class, site,
                                         result, analysis, debrief, seen,
                                         fav, q, "all", rated)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    rows = conn.execute(
        f"SELECT g.id AS id,"
        f" EXISTS(SELECT 1 FROM analysis_state s"
        f"        WHERE s.game_id=g.id AND s.status='complete') AS analyzed,"
        f" gpw.player_id AS wpid, gpb.player_id AS bpid"
        f" {_GN_LIST_FROM} {clause}"
        f" ORDER BY COALESCE(g.end_utc, g.start_utc) DESC, g.id DESC",
        params).fetchall()
    analyzed = [r["id"] for r in rows if r["analyzed"]]
    if not analyzed:
        return []
    colors = {r["id"]: ("white" if r["wpid"] == me else
                        "black" if r["bpid"] == me else None)
              for r in rows if r["analyzed"]}
    lv = fairplay.levels_dual(conn, analyzed, colors, policy)
    flagged = {"watch", "suspicious", "highly_suspicious"}
    out = []
    for r in rows:
        if not r["analyzed"]:
            continue
        level = lv.get(r["id"], {}).get("strict")
        if want == "flagged":
            keep = level in flagged
        else:
            keep = level == "clear"
        if keep:
            out.append(r["id"])
    return out


def main() -> None:  # python -m chessstats.api [--db PATH] [--port N]
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(DEFAULT_DB))
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    import uvicorn
    # a database relocated from Settings leaves a .location redirect at the
    # old path, so the --db default follows it to wherever the data lives now
    uvicorn.run(create_app(resolve_db_location(args.db)),
                host=args.host, port=args.port)


if __name__ == "__main__":
    main()
