"""Opponent account watch: every handle ever faced gets a live status check
(chess.com status/404, lichess by account id), stored in opponent_watch.
The signal users care about — "did that suspicious account get closed or
deleted?" — is detectable; "flagged as cheater" is NOT exposed by either
public API, so the honest states are open / closed / gone / unknown. A
rename never breaks tracking: each row anchors on the site account id
(site_id, captured at the first good sighting) — lichess checks query the
id directly (rename-proof), so the same account keeps answering even
under a new handle (the row itself keeps the old handle: it is the join
key for the archived games); a chess.com handle that 200s with a
different id is a recycled/renamed-away shell, so the tracked account
keeps its last known status rather than being judged by the stranger
living at the old name now. A 404 is not trusted as 'gone' at once for
chess.com: a fresh read of an archive month from one of your games shows
the renamed handle under its new username (same player_id), so a rename
lands as open/closed with status_detail 'renamed:<new>' instead of gone.

One sweep is cheap on purpose: ~550 handles, ~1.3 kB each. The job re-checks
handles it has never resolved (or that failed) first; already-good handles
are refreshed oldest-first only when the sweep has room (max_new). With a
weekly job and max_new ~550 a handle is re-verified about weekly and the
request load is bounded by config, so neither site sees bursts.
"""
from __future__ import annotations

import sqlite3
import time

DAY_MS = 86_400_000

# polite sleep between requests, per source (chess.com public API tolerates
# ~60/min; lichess likes ~1/s for anonymous calls)
_SLEEP = {"chesscom": 0.8, "lichess": 1.0}


def _clients():
    # adapters carry their own polite User-Agent; the sweep never fetches
    # archives, so constructing them is all it takes
    from .sources.chesscom import ChessComAdapter
    from .sources.lichess import LichessAdapter
    return {"chesscom": ChessComAdapter(), "lichess": LichessAdapter()}


def opponents(conn: sqlite3.Connection) -> list[tuple[str, str]]:
    """Every (source, username) ever faced in one of your own games,
    excluding your own accounts, lichess's closed AI bots (they 404 on
    /api/user and always will — checking them would just churn 'gone' rows),
    and third-party subject-check games (a kind='self' player must sit in
    the game: those samples are not opponents of yours)."""
    rows = conn.execute(
        """SELECT DISTINCT g.source AS source, p.source_username AS username
           FROM game g
           JOIN game_player gp ON gp.game_id = g.id
           JOIN player p ON p.id = gp.player_id
           WHERE p.account_id IS NULL AND p.source_username IS NOT NULL
             AND g.is_reference = 0
             AND EXISTS (SELECT 1 FROM game_player sg
                         JOIN player sp ON sp.id = sg.player_id
                         WHERE sg.game_id = g.id AND sp.kind = 'self')
             AND NOT (g.source = 'lichess'
                      AND p.source_username LIKE 'lichess AI level%')
           ORDER BY g.source, p.source_username"""
    ).fetchall()
    return [(r["source"], r["username"]) for r in rows]


def _cc_country(j: dict) -> str | None:
    """chess.com profile: country is a URL ending in the ISO-2 code
    (https://api.chess.com/pub/country/FR)."""
    url = j.get("country") or ""
    if "/country/" not in url:
        return None
    code = url.rsplit("/", 1)[-1].strip().upper()
    return code if len(code) == 2 and code.isalpha() else None


def _lc_country(j: dict) -> str | None:
    """lichess profile: profile.flag is the ISO-2 code (often missing)."""
    code = ((j.get("profile") or {}).get("flag") or "").strip().upper()
    return code if len(code) == 2 and code.isalpha() else None


def check_one(adapters: dict, source: str, username: str,
              site_id: str | None = None) -> dict:
    """One handle's live state: {"status": open|closed|gone|unresolved,
    "status_detail", "last_online", "site_id"}.
    site_id (the account id recorded at the first good sighting) turns
    "the handle answers" into "it answers as the SAME account": a handle
    that resolves to a different account id is 'unresolved' — the tracked
    player renamed away (chess.com leaves a shell under the old name) or
    the name was recycled, and the stranger living there says nothing about
    the tracked account (the sweep keeps its last known status). lichess
    ids survive renames, so the same id answers there even after a rename.
    Raises httpx/http.client network errors — the sweep counts those as
    'unknown' (offline != closed)."""
    from .sources.chesscom import UA as CC_UA
    from .sources.lichess import UA as LC_UA
    if source == "chesscom":
        r = adapters["chesscom"]._client.get(
            f"https://api.chess.com/pub/player/{username}", headers=CC_UA)
        if r.status_code == 404:
            return {"status": "gone", "status_detail": None,
                    "last_online": None, "site_id": None,
                    "country": None, "profile": False}
        r.raise_for_status()
        j = r.json()
        pid = str(j["player_id"]) if j.get("player_id") else None
        if site_id and pid and pid != site_id:
            return {"status": "unresolved", "status_detail": None,
                    "last_online": j.get("last_online"), "site_id": None,
                    "country": None, "profile": False}
        # chess.com fair-play bans answer status="closed:fair_play_violations"
        # with NO isClosed key (verified live 2026-12-15); read both.
        raw_status = j.get("status") or ""
        is_closed = bool(j.get("isClosed")) or raw_status.startswith("closed")
        return {"status": "closed" if is_closed else "open",
                "status_detail": raw_status or None,
                "last_online": j.get("last_online"), "site_id": pid,
                "country": _cc_country(j), "profile": True}
    if source == "lichess":
        r = adapters["lichess"]._client.get(
            f"https://lichess.org/api/user/{username}", headers=LC_UA)
        if r.status_code == 404:
            # lichess answers 404 for closed and for missing alike
            return {"status": "gone", "status_detail": None,
                    "last_online": None, "site_id": None,
                    "country": None, "profile": False}
        r.raise_for_status()
        j = r.json()
        rid = j.get("id")
        if site_id and rid and rid != site_id:
            # only reachable when the handle was queried by name after it
            # was recycled: the stranger's state says nothing about the
            # tracked account
            return {"status": "unresolved", "status_detail": None,
                    "last_online": j.get("seenAt"), "site_id": None,
                    "country": None, "profile": False}
        # lichess keeps the account id across renames (lookups go by id),
        # so the same id under a changed username is a plain rename: the
        # status stands
        return {"status": "closed" if j.get("disabled") else "open",
                "status_detail": "disabled" if j.get("disabled") else None,
                "last_online": j.get("seenAt"), "site_id": rid,
                "country": _lc_country(j), "profile": True}
    return {"status": "unknown", "status_detail": None,
            "last_online": None, "site_id": None,
            "country": None, "profile": False}


def _chesscom_renamed_handle(conn, adapter, username, archive_cache):
    """chess.com has no id lookup: a renamed account 404s under its old
    handle, but its archived games now carry the new username. Re-read the
    archive month of the latest game played against this handle and return
    the new name when it differs from the old one; None when unchanged,
    absent from the archive, or unprovable (missing self account, HTTP
    failure)."""
    from datetime import datetime, timezone
    from .sources.chesscom import UA as CC_UA
    row = conn.execute(
        """SELECT g.source_game_id, g.start_utc, a.username AS self_handle
           FROM game g
           JOIN game_player gp ON gp.game_id = g.id
           JOIN player p ON p.id = gp.player_id
           JOIN game_player sp ON sp.game_id = g.id AND sp.color != gp.color
           JOIN player self_p ON self_p.id = sp.player_id
           JOIN account a ON a.self_player_id = self_p.id
                          AND a.source = 'chesscom'
           WHERE g.source = 'chesscom' AND g.is_reference = 0
             AND p.account_id IS NULL
             AND lower(p.source_username) = lower(?)
           ORDER BY g.start_utc DESC LIMIT 1""", (username,)).fetchone()
    if not row or not row["source_game_id"]:
        return None
    month = datetime.fromtimestamp(
        row["start_utc"] / 1000, timezone.utc).strftime("%Y/%m")
    url = (f"https://api.chess.com/pub/player/{row['self_handle']}"
           f"/games/{month}")
    if url not in archive_cache:
        r = adapter._client.get(url, headers=CC_UA)
        archive_cache[url] = (
            r.json().get("games", []) if r.status_code == 200 else [])
    for g in archive_cache[url]:
        if g.get("uuid") != row["source_game_id"]:
            continue
        for side in ("white", "black"):
            name = (g.get(side) or {}).get("username")
            if name and name.lower() != row["self_handle"].lower():
                return name if name.lower() != username.lower() else None
        return None
    return None


def sweep(conn: sqlite3.Connection, *, max_new: int = 600,
          now_ms: int | None = None, sleep_s=None,
          adapters=None) -> dict:
    """Check the un-checked handles first, then refresh the oldest-known.
    Network failures mark 'unknown' (never counted as closed). Returns a
    result dict for the job cursor + a settings strip."""
    now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
    adapters = adapters or _clients()
    slp = sleep_s if sleep_s is not None else _SLEEP
    targets = opponents(conn)
    known = {(r["source"], r["username"]): r for r in conn.execute(
        "SELECT source, username, status, status_detail, last_online,"
        " last_checked_utc, last_status_utc, site_id FROM opponent_watch")}
    never = [t for t in targets if t not in known]
    stale = sorted((t for t in targets if t in known),
                   key=lambda t: known[t]["last_checked_utc"] or 0)
    queue = never + stale
    counts = {"open": 0, "closed": 0, "gone": 0, "unresolved": 0, "unknown": 0}
    changed: list[str] = []
    checked = 0
    archive_cache: dict[str, list] = {}
    for source, username in queue[:max_new]:
        prev = known.get((source, username))
        # lichess ids are rename-proof lookup keys: ask the site by the
        # stored id (the handle may already point elsewhere after a rename)
        lookup = prev["site_id"] if (prev and prev["site_id"]
                                     and source == "lichess") else username
        try:
            st = check_one(adapters, source, lookup,
                           prev["site_id"] if prev else None)
        except Exception:
            st = {"status": "unknown", "status_detail": None,
                  "last_online": None, "site_id": None}
        if source == "chesscom" and st["status"] == "gone":
            # a renamed chess.com account 404s under its old handle: check
            # the fresh archive of one game against it before saying gone
            try:
                new_name = _chesscom_renamed_handle(
                    conn, adapters["chesscom"], username, archive_cache)
            except Exception:
                new_name = None
            if new_name:
                try:
                    nst = check_one(adapters, "chesscom", new_name)
                except Exception:
                    nst = {"status": "unknown", "status_detail": None,
                           "last_online": None, "site_id": None}
                same_id = (not prev or not prev["site_id"]
                           or not nst["site_id"]
                           or nst["site_id"] == prev["site_id"])
                if nst["status"] in ("open", "closed") and same_id:
                    st = {**nst, "status_detail": f"renamed:{new_name}"}
        counts[st["status"]] += 1
        if st["status"] == "unresolved":
            # the handle now answers for a DIFFERENT account: the tracked
            # one renamed away or the name was recycled. The stranger's
            # state says nothing about it — keep the last known status
            # (chess.com publishes no id lookup to follow the rename).
            st = {"status": prev["status"], "status_detail": prev["status_detail"],
                  "last_online": prev["last_online"]} if prev else \
                 {"status": "unknown", "status_detail": None,
                  "last_online": None}
        if prev and prev["status"] != st["status"]:
            changed.append(f"{username} ({source}): {prev['status']} -> "
                           f"{st['status']}")
        # a status CHANGE gets a timestamp — the Settings report orders
        # "accounts that went bad since you last looked" on it. First
        # sighting already bad counts as a change (unknown arrival date).
        flipped = (prev is None
                   and st["status"] in ("closed", "gone")) or \
                  (prev is not None and prev["status"] != st["status"])
        new_status_utc = now_ms if flipped else (
            prev["last_status_utc"] if prev else None)
        # the id anchor stays the FIRST good sighting: it names the account
        # the archived games were played against. A NULL anchor (row predates
        # the column) backfills from this response.
        new_site_id = (prev["site_id"] if prev and prev["site_id"]
                       else st["site_id"])
        conn.execute(
            """INSERT INTO opponent_watch(source, username, status,
                                          status_detail, site_id,
                                          last_online, first_seen_utc,
                                          last_checked_utc, last_status_utc)
               VALUES(?,?,?,?,?,?,?,?,?)
               ON CONFLICT(source, username) DO UPDATE SET
                 status=excluded.status,
                 status_detail=excluded.status_detail,
                 site_id=COALESCE(site_id, excluded.site_id),
                 last_online=excluded.last_online,
                 last_checked_utc=excluded.last_checked_utc,
                 last_status_utc=excluded.last_status_utc""",
            (source, username, st["status"], st["status_detail"],
             new_site_id,
             st["last_online"], now_ms, now_ms, new_status_utc))
        if st.get("profile"):
            # the same profile JSON carries the country flag — store it for
            # free (the country backfill only visits players never read)
            conn.execute(
                """UPDATE player SET country=?, country_checked_utc=?
                   WHERE source=? AND source_username=?
                     AND account_id IS NULL""",
                (st.get("country"), now_ms, source, username))
        conn.commit()
        checked += 1
        time.sleep(slp.get(source, 0.5))
    n_known = conn.execute("SELECT COUNT(*) n FROM opponent_watch").fetchone()["n"]
    return {"checked": checked, "total_opponents": len(targets),
            "known": n_known, **counts,
            "status_changed": changed[:50],
            "remaining": max(0, len(queue) - checked)}


def fetch_country(adapters: dict, source: str,
                  username: str) -> tuple[str | None, bool]:
    """(country_code | None, profile_read). profile_read is True when the
    site answered a 200 profile: a profile without a country is a definitive
    'unknown' (mark checked), while 404/network failures are retried later."""
    st = check_one(adapters, source, username)
    return st.get("country"), bool(st.get("profile"))


def refresh_countries(conn: sqlite3.Connection, *,
                      max_new: int | None = None,
                      now_ms: int | None = None, sleep_s=None,
                      adapters=None) -> dict:
    """Read the public profile of every real opponent whose country was
    never checked (country_checked_utc IS NULL) and store its ISO-2 flag
    code. Same polite per-source delays as the status sweep; a player is
    marked checked only when the site answered a profile."""
    now_ms = now_ms if now_ms is not None else int(time.time() * 1000)
    adapters = adapters or _clients()
    slp = sleep_s if sleep_s is not None else _SLEEP
    targets = set(opponents(conn))
    rows = conn.execute(
        """SELECT id, source, source_username FROM player
           WHERE account_id IS NULL AND source_username IS NOT NULL
             AND country_checked_utc IS NULL
           ORDER BY id""").fetchall()
    all_todo = [r for r in rows
                if (r["source"], r["source_username"]) in targets]
    todo = all_todo[:max_new] if max_new is not None else all_todo
    checked = with_country = failed = 0
    for r in todo:
        try:
            country, profile = fetch_country(adapters, r["source"],
                                             r["source_username"])
        except Exception:
            failed += 1
            continue
        if not profile:
            # 404 / unresolved: no profile read, retry on a later pass
            failed += 1
            continue
        conn.execute(
            "UPDATE player SET country=?, country_checked_utc=? WHERE id=?",
            (country, now_ms, r["id"]))
        conn.commit()
        checked += 1
        if country:
            with_country += 1
        time.sleep(slp.get(r["source"], 0.5))
    return {"checked": checked, "with_country": with_country,
            "without_country": checked - with_country, "failed": failed,
            "remaining": max(0, len(all_todo) - checked)}


def countries_coverage(conn: sqlite3.Connection) -> dict:
    """How many of your real opponents carry a flag (and how many have
    never had their profile read)."""
    targets = set(opponents(conn))
    rows = conn.execute(
        """SELECT source, source_username, country, country_checked_utc
           FROM player
           WHERE account_id IS NULL AND source_username IS NOT NULL""")
    known = unchecked = 0
    for r in rows:
        if (r["source"], r["source_username"]) not in targets:
            continue
        if r["country"]:
            known += 1
        elif r["country_checked_utc"] is None:
            unchecked += 1
    return {"countries_known": known, "countries_unchecked": unchecked,
            "opponents_total": len(targets)}


def last_sweep(conn: sqlite3.Connection) -> "int | None":
    """Most recent finished opponent_sweep job, for the loop's clock."""
    r = conn.execute(
        """SELECT finished_utc FROM job WHERE kind='opponent_sweep'
           AND status IN ('complete','failed')
           ORDER BY id DESC LIMIT 1""").fetchone()
    return r["finished_utc"] if r else None


def summary(conn: sqlite3.Connection) -> dict:
    """Counters for the Settings strip (cheap, indexed by hand)."""
    r = conn.execute(
        """SELECT COUNT(*) AS n, COALESCE(SUM(status='open'),0) AS open,
                  COALESCE(SUM(status='closed'),0) AS closed,
                  COALESCE(SUM(status='gone'),0) AS gone,
                  COALESCE(SUM(status='unknown'),0) AS unknown
           FROM opponent_watch""").fetchone()
    return dict(r)


def closed_report(conn: sqlite3.Connection) -> dict:
    """Every closed/gone opponent handle you actually played against, with
    those games (source links included) and your score. Sorted by most
    recent status change: the 'went bad since you last looked' view.
    Handles with zero games against you are left out — the report is about
    accounts you met."""
    handles = conn.execute(
        """SELECT ow.source, ow.username, ow.status, ow.status_detail,
                  ow.site_id, ow.last_status_utc, ow.last_checked_utc,
                  (SELECT p.country FROM player p
                   WHERE p.source=ow.source AND p.source_username=ow.username
                     AND p.account_id IS NULL LIMIT 1) AS country
           FROM opponent_watch ow
           WHERE ow.status IN ('closed','gone')
           ORDER BY COALESCE(ow.last_status_utc, ow.last_checked_utc) DESC,
                    ow.username""").fetchall()
    out = []
    for h in handles:
        rows = conn.execute(
            """SELECT g.id, g.source, g.source_game_id, g.start_utc,
                      g.time_class, g.rated, g.result, gp.color,
                      json_extract(g.source_extra, '$.url') AS url
               FROM game g
               JOIN game_player gp ON gp.game_id = g.id
               JOIN player p ON p.id = gp.player_id
               WHERE g.source = ? AND p.source_username = ?
                 AND p.account_id IS NULL AND g.is_reference = 0
                 AND EXISTS (SELECT 1 FROM game_player sg
                             JOIN player sp ON sp.id = sg.player_id
                             WHERE sg.game_id = g.id AND sp.kind = 'self')
               ORDER BY g.start_utc""",
            (h["source"], h["username"])).fetchall()
        if not rows:
            continue  # no games against you on record: not a met account
        games = []
        score = {"win": 0, "loss": 0, "draw": 0}
        for g in rows:
            # result stores the winner side ('white'/'black'/'draw'/'unknown');
            # gp.color is the OPPONENT's seat, so a win for that seat is a
            # loss for you
            res = ("win" if g["result"] in ("white", "black")
                   and g["result"] != g["color"]
                   else "loss" if g["result"] == g["color"] else "draw")
            score[res] += 1
            games.append({"game_id": g["id"], "start_utc": g["start_utc"],
                          "time_class": g["time_class"], "rated": g["rated"],
                          "result": res,
                          "url": g["url"] or (
                              f"https://lichess.org/{g['source_game_id']}"
                              if g["source"] == "lichess" else None)})
        out.append({**dict(h), "games": games, **score})
    return {"accounts": out, "n_games": sum(len(a["games"]) for a in out)}
