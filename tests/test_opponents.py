"""Opponent account watch (offline): the sweep tracks accounts by site id
so a rename can't corrupt them, the stored statuses stay open/closed/gone/
unknown (a rename is a mechanism, not a status), and the closed-account
report lists only bad accounts you actually played."""
import time

import pytest

from chessstats import opponents
from chessstats.db import open_db

NOW = int(time.time() * 1000)


class FakeResp:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._payload


class FakeClient:
    """Routes by the handle at the end of the request URL; archive URLs
    (/games/YYYY/MM) answer from the separate archives map."""
    def __init__(self, table, archives=None):
        self._table = table
        self._archives = archives or {}

    def get(self, url, headers=None):
        if "/games/" in url:
            if url not in self._archives:
                return FakeResp(404, None)
            return FakeResp(200, self._archives[url])
        username = url.rsplit("/", 1)[-1]
        if username not in self._table:
            return FakeResp(404, None)
        return FakeResp(200, self._table[username])


class FakeAdapter:
    def __init__(self, table, archives=None):
        self._client = FakeClient(table, archives)


def _adapters(cc, lc, archives=None):
    return {"chesscom": FakeAdapter(cc, archives),
            "lichess": FakeAdapter(lc)}


def _db(tmp_path):
    """One own account + three opponents, one game each: I play white and
    win ('white'), so every opponent seat is black and took the loss."""
    conn = open_db(tmp_path / "t.db")
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(1,'me','self',NULL,'chesscom','me')""")
    conn.execute(
        """INSERT INTO account(id, source, username, self_player_id, added_utc)
           VALUES(1,'chesscom','me',1,?)""", (NOW,))
    conn.execute("UPDATE player SET account_id=1 WHERE id=1")
    opps = {2: ("closedguy", "chesscom"), 3: ("renamedguy", "lichess"),
            4: ("shellguy", "chesscom")}
    for pid, (name, src) in opps.items():
        conn.execute(
            """INSERT INTO player(id,name,kind,account_id,source,source_username)
               VALUES(?,?,'opponent',NULL,?,?)""", (pid, name, src, name))
    games = [("chesscom", "u1", 2), ("lichess", "l1", 3), ("chesscom", "u2", 4)]
    for gid, (src, sgid, opp_pid) in enumerate(games, start=1):
        conn.execute(
            """INSERT INTO game(id,source,source_game_id,start_utc,result)
               VALUES(?,?,?,?,'white')""", (gid, src, sgid, NOW - gid))
        conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                     "VALUES(?,1,'white')", (gid,))
        conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                     "VALUES(?,?,'black')", (gid, opp_pid))
    conn.commit()
    return conn


def _rows(conn):
    return {r["username"]: dict(r) for r in conn.execute(
        "SELECT username,status,site_id FROM opponent_watch")}


def test_sweep_renames_never_break_tracking(tmp_path):
    conn = _db(tmp_path)
    # first sweep: closedguy closed; renamedguy already answers under a
    # NEW lichess handle but the SAME id; shellguy open under player_id 111
    a1 = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "shellguy": {"player_id": 111, "username": "shellguy"}},
        {"renamedguy": {"id": "renamedguy", "username": "RenamedAgain"}})
    r1 = opponents.sweep(conn, sleep_s={}, adapters=a1)
    assert r1["closed"] == 1 and r1["open"] == 2
    rows = _rows(conn)
    assert rows["renamedguy"]["status"] == "open"          # rename kept open
    assert rows["renamedguy"]["site_id"] == "renamedguy"   # id anchor stored
    assert rows["shellguy"]["site_id"] == "111"

    # second sweep: the chess.com handle 'shellguy' now answers for a
    # DIFFERENT player (name recycled); the tracked account's state is
    # unknowable there, so its last status must stand — the impostor's
    # 'open' must not flip anything, and closedguy stays closed.
    a2 = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "shellguy": {"player_id": 222, "username": "impostor"}},
        {"renamedguy": {"id": "renamedguy", "username": "RenamedAgain"}})
    r2 = opponents.sweep(conn, sleep_s={}, adapters=a2)
    assert r2["unresolved"] == 1
    rows = _rows(conn)
    assert rows["shellguy"]["status"] == "open"     # anchor mismatch: kept
    assert rows["closedguy"]["status"] == "closed"  # still closed
    assert "renamed" not in r2                      # no such status exists
    assert set(opponents.summary(conn)) == {"n", "open", "closed", "gone",
                                            "unknown"}


def test_closed_report_only_bad_accounts_with_games(tmp_path):
    conn = _db(tmp_path)
    a1 = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "shellguy": {"player_id": 111, "username": "shellguy"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}})
    opponents.sweep(conn, sleep_s={}, adapters=a1)
    # a gone handle with zero games against you (they were purged): must
    # not pollute the report
    conn.execute(
        """INSERT INTO opponent_watch(source,username,status,status_detail,
                                      site_id,first_seen_utc,last_checked_utc,
                                      last_status_utc)
           VALUES('chesscom','lonelygone','gone',NULL,'777',?,?,?)""",
        (NOW, NOW, NOW))
    conn.commit()
    rep = opponents.closed_report(conn)
    assert {a["username"] for a in rep["accounts"]} == {"closedguy"}
    acc = rep["accounts"][0]
    assert acc["status"] == "closed"
    assert acc["win"] == 1  # opponent seat (black) lost to my 'white' win
    assert acc["games"][0]["game_id"] == 1
    assert all(a["status"] in ("closed", "gone") for a in rep["accounts"])


def test_chesscom_status_string_closed_detected():
    """chess.com reports fair-play bans as status='closed:fair_play_violations'
    with NO isClosed key (verified live 2026-12-15 on blinow). The probe must
    read the status string, not only isClosed."""
    a = _adapters(
        {"cheater": {"player_id": 606614338,
                     "status": "closed:fair_play_violations",
                     "username": "cheater"},
         "normal": {"player_id": 1, "status": "basic", "username": "normal"}},
        {})
    st = opponents.check_one(a, "chesscom", "cheater")
    assert st["status"] == "closed"
    assert st["status_detail"] == "closed:fair_play_violations"
    assert st["site_id"] == "606614338"
    assert opponents.check_one(a, "chesscom", "normal")["status"] == "open"


def test_reference_games_are_not_opponents(tmp_path):
    """The Lichess reference sample (game.is_reference=1) is not an opponent
    you faced: its handles never enter the sweep, and even a watched handle
    must not gather reference games into the closed-account report."""
    conn = _db(tmp_path)
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(9,'sampleguy','opponent',NULL,'chesscom','sampleguy')""")
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result,
                            is_reference)
           VALUES(9,'chesscom','r1',?,'white',1)""", (NOW,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(9,9,'black')")
    conn.commit()
    a = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "shellguy": {"player_id": 111, "username": "shellguy"},
         "sampleguy": {"player_id": 901, "isClosed": True,
                       "username": "sampleguy"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}})
    assert ("chesscom", "sampleguy") not in opponents.opponents(conn)
    opponents.sweep(conn, sleep_s={}, adapters=a)
    assert "sampleguy" not in _rows(conn)
    conn.execute(
        """INSERT INTO opponent_watch(source,username,status,status_detail,
                                      site_id,first_seen_utc,last_checked_utc,
                                      last_status_utc)
           VALUES('chesscom','sampleguy','closed',
                  'closed:fair_play_violations','901',?,?,?)""",
        (NOW, NOW, NOW))
    conn.commit()
    rep = opponents.closed_report(conn)
    assert {a["username"] for a in rep["accounts"]} == {"closedguy"}


def _archive_url(start_utc_ms, self_handle="me"):
    from datetime import datetime, timezone
    month = datetime.fromtimestamp(
        start_utc_ms / 1000, timezone.utc).strftime("%Y/%m")
    return f"https://api.chess.com/pub/player/{self_handle}/games/{month}"


def _renamed_archives(new_name, uuid="u2"):
    return {_archive_url(NOW - 3): {"games": [{
        "uuid": uuid,
        "white": {"username": "me"},
        "black": {"username": new_name}}]}}


def test_subject_games_are_not_opponents(tmp_path):
    """Games fetched by a fair-play subject check are third-party samples
    (no kind='self' player in the game): their players never enter the
    opponent sweep nor the closed-account report."""
    conn = _db(tmp_path)
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(10,'subj','opponent',NULL,'chesscom','subj')""")
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(11,'stranger','opponent',NULL,'chesscom','stranger')""")
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result)
           VALUES(10,'chesscom','s1',?,'white')""", (NOW,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(10,10,'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(10,11,'black')")
    conn.commit()
    names = {u for _, u in opponents.opponents(conn)}
    assert "subj" not in names and "stranger" not in names
    assert {"closedguy", "renamedguy", "shellguy"} <= names
    conn.execute(
        """INSERT INTO opponent_watch(source,username,status,status_detail,
                                      site_id,first_seen_utc,last_checked_utc,
                                      last_status_utc)
           VALUES('chesscom','stranger','closed','closed',NULL,?,?,?)""",
        (NOW, NOW, NOW))
    conn.commit()
    rep = opponents.closed_report(conn)
    assert "stranger" not in {a["username"] for a in rep["accounts"]}


def test_chesscom_rename_is_not_gone(tmp_path):
    """chess.com 404s a renamed handle, but a fresh archive read of one of
    your games shows the new username under the same player_id — the sweep
    records open/closed + renamed:<new> instead of gone."""
    conn = _db(tmp_path)
    opponents.sweep(conn, sleep_s={}, adapters=_adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "shellguy": {"player_id": 111, "username": "shellguy"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}}))
    assert _rows(conn)["shellguy"]["site_id"] == "111"

    a = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "newshell": {"player_id": 111, "status": "basic",
                      "username": "newshell"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}},
        archives=_renamed_archives("newshell"))
    r = opponents.sweep(conn, sleep_s={}, adapters=a)
    assert r["gone"] == 0
    row = conn.execute(
        "SELECT status, status_detail FROM opponent_watch"
        " WHERE username='shellguy'").fetchone()
    assert row["status"] == "open"
    assert row["status_detail"] == "renamed:newshell"

    # the renamed account turned closed: rename detail + closed status
    a2 = _adapters(
        {"closedguy": {"player_id": 900, "isClosed": True,
                       "username": "closedguy"},
         "newshell": {"player_id": 111, "isClosed": True,
                      "username": "newshell"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}},
        archives=_renamed_archives("newshell"))
    opponents.sweep(conn, sleep_s={}, adapters=a2)
    row = conn.execute(
        "SELECT status, status_detail FROM opponent_watch"
        " WHERE username='shellguy'").fetchone()
    assert row["status"] == "closed"
    assert row["status_detail"] == "renamed:newshell"


def test_chesscom_gone_stays_gone_when_rename_unprovable(tmp_path):
    """No archive, game missing from it, or a new handle pointing at a
    different player_id → still gone (never a false rename)."""
    conn = _db(tmp_path)
    base = {"closedguy": {"player_id": 900, "isClosed": True,
                          "username": "closedguy"},
            "shellguy": {"player_id": 111, "username": "shellguy"}}
    lc = {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}}
    opponents.sweep(conn, sleep_s={}, adapters=_adapters(base, lc))

    # archive has no game with that uuid → gone
    a1 = _adapters(
        {"closedguy": base["closedguy"],
         "newshell": {"player_id": 111, "username": "newshell"}},
        lc, archives=_renamed_archives("newshell", uuid="other"))
    opponents.sweep(conn, sleep_s={}, adapters=a1)
    assert conn.execute(
        "SELECT status FROM opponent_watch WHERE username='shellguy'"
    ).fetchone()["status"] == "gone"

    # new handle answers under a DIFFERENT player_id (name recycled, not
    # a rename of our opponent) → gone
    (tmp_path / "second").mkdir()
    conn2 = _db(tmp_path / "second")
    opponents.sweep(conn2, sleep_s={}, adapters=_adapters(base, lc))
    a2 = _adapters(
        {"closedguy": base["closedguy"],
         "newshell": {"player_id": 222, "username": "newshell"}},
        lc, archives=_renamed_archives("newshell"))
    opponents.sweep(conn2, sleep_s={}, adapters=a2)
    assert conn2.execute(
        "SELECT status FROM opponent_watch WHERE username='shellguy'"
    ).fetchone()["status"] == "gone"

class _BoomClient(FakeClient):
    """FakeClient whose matching URLs raise a network error."""
    def __init__(self, table, archives=None, boom=()):
        super().__init__(table, archives)
        self._boom = tuple(boom)

    def get(self, url, headers=None):
        for token in self._boom:
            if token in url:
                raise OSError(f"network down: {url}")
        return super().get(url, headers)


class _BoomAdapter:
    def __init__(self, table, archives=None, boom=()):
        self._client = _BoomClient(table, archives, boom)


class _CodeAdapter:
    def __init__(self, code):
        self.code = code
        outer = self

        class _Client:
            def get(self, url, headers=None):
                return FakeResp(outer.code, None)

        self._client = _Client()


def test_check_one_edge_cases_and_country_parsing():
    a = _adapters(
        {"ccfr": {"player_id": 1, "username": "ccfr",
                  "country": "https://api.chess.com/pub/country/fr"},
         "ccbad": {"player_id": 2, "username": "ccbad",
                   "country": "https://example.org/nope"},
         "ccshort": {"player_id": 3, "username": "ccshort",
                     "country": "https://api.chess.com/pub/country/FRA"}},
        {"lcus": {"id": "lcus", "username": "lcus",
                  "profile": {"flag": " us "}},
         "lcnoflag": {"id": "lcnoflag", "username": "lcnoflag"}})
    st = opponents.check_one(a, "chesscom", "ccfr")
    assert st["country"] == "FR" and st["profile"] is True
    assert opponents.check_one(a, "chesscom", "ccbad")["country"] is None
    assert opponents.check_one(a, "chesscom", "ccshort")["country"] is None
    lc = opponents.check_one(a, "lichess", "lcus")
    assert lc["country"] == "US" and lc["status"] == "open"
    assert opponents.check_one(a, "lichess", "lcnoflag")["country"] is None
    # lichess 404 resolves to gone (never unresolved)
    gone = opponents.check_one(a, "lichess", "missing")
    assert gone["status"] == "gone" and gone["profile"] is False
    # a different lichess id under the queried handle is unresolved
    unr = opponents.check_one(a, "lichess", "lcus", site_id="other")
    assert unr["status"] == "unresolved" and unr["site_id"] is None
    assert unr["country"] is None and unr["profile"] is False
    # unknown source is honestly unknown, never open/gone
    unk = opponents.check_one(a, "other", "x")
    assert unk["status"] == "unknown"
    # disabled lichess account is closed with detail
    closed = opponents.check_one(
        _adapters({}, {"lcus": {"id": "lcus", "disabled": True}}),
        "lichess", "lcus")
    assert closed["status"] == "closed"
    assert closed["status_detail"] == "disabled"
    assert closed["country"] is None


def test_sweep_network_error_marks_unknown(tmp_path, monkeypatch):
    conn = _db(tmp_path)
    sleeps = []
    monkeypatch.setattr(opponents.time, "sleep", sleeps.append)
    adapters = {
        "chesscom": _BoomAdapter(
            {"closedguy": {"player_id": 900, "username": "closedguy"},
             "shellguy": {"player_id": 111, "username": "shellguy"}},
            boom=("/closedguy",)),
        "lichess": FakeAdapter(
            {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}})}
    r = opponents.sweep(conn, sleep_s={"chesscom": 0.0, "lichess": 0.0},
                        adapters=adapters, now_ms=NOW)
    assert r["unknown"] == 1 and r["open"] == 2
    row = conn.execute(
        "SELECT status, last_checked_utc FROM opponent_watch"
        " WHERE username='closedguy'").fetchone()
    assert row["status"] == "unknown"
    assert row["last_checked_utc"] == NOW
    assert sleeps == [0.0, 0.0, 0.0]


def test_sweep_archive_and_second_lookup_errors_keep_gone(tmp_path, monkeypatch):
    monkeypatch.setattr(opponents.time, "sleep", lambda s: None)
    base = {"closedguy": {"player_id": 900, "isClosed": True,
                          "username": "closedguy"},
            "shellguy": {"player_id": 111, "username": "shellguy"}}
    lc = {"renamedguy": {"id": "renamedguy", "username": "renamedguy"}}

    # archive fetch raises: rename cannot be proven, stays gone
    (tmp_path / "a").mkdir()
    conn = _db(tmp_path / "a")
    a = {"chesscom": _BoomAdapter({"closedguy": base["closedguy"]},
                                  boom=("/games/",)),
         "lichess": FakeAdapter(lc)}
    opponents.sweep(conn, sleep_s={"chesscom": 0.0, "lichess": 0.0},
                    adapters=a, now_ms=NOW)
    assert conn.execute(
        "SELECT status FROM opponent_watch WHERE username='shellguy'"
    ).fetchone()["status"] == "gone"

    # archive proves a new handle, but that handle's status check raises:
    # an unknown answer must not convert gone into open
    (tmp_path / "b").mkdir()
    conn2 = _db(tmp_path / "b")
    a2 = {"chesscom": _BoomAdapter(
              {"closedguy": base["closedguy"]},
              archives=_renamed_archives("newshell"),
              boom=("/newshell",)),
          "lichess": FakeAdapter(lc)}
    opponents.sweep(conn2, sleep_s={"chesscom": 0.0, "lichess": 0.0},
                    adapters=a2, now_ms=NOW)
    assert conn2.execute(
        "SELECT status FROM opponent_watch WHERE username='shellguy'"
    ).fetchone()["status"] == "gone"


def test_renamed_handle_edge_cases_and_cache(tmp_path):
    conn = _db(tmp_path)
    # no game row for a ghost handle
    assert opponents._chesscom_renamed_handle(
        conn, FakeAdapter({}), "ghost", {}) is None
    # matching game but neither side names a different handle
    same = {_archive_url(NOW - 3): {"games": [{
        "uuid": "u2",
        "white": {"username": "me"},
        "black": {"username": "shellguy"}}]}}
    assert opponents._chesscom_renamed_handle(
        conn, FakeAdapter({}, same), "shellguy", {}) is None
    same_self = {_archive_url(NOW - 3): {"games": [{
        "uuid": "u2",
        "white": {"username": "me"},
        "black": {"username": "me"}}]}}
    assert opponents._chesscom_renamed_handle(
        conn, FakeAdapter({}, same_self), "shellguy", {}) is None
    # a warm archive cache is used without any HTTP request
    cache = {_archive_url(NOW - 3): [{
        "uuid": "u2",
        "white": {"username": "me"},
        "black": {"username": "newshell"}}]}

    class _NoGetClient:
        def get(self, *a, **k):
            raise AssertionError("cache should be used")

    class _NoGetAdapter:
        _client = _NoGetClient()

    assert opponents._chesscom_renamed_handle(
        conn, _NoGetAdapter(), "shellguy", cache) == "newshell"


def test_fetch_country_and_refresh_edge_cases(tmp_path, monkeypatch):
    conn = _db(tmp_path)
    # a player in the player table who never played us is ignored
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username,
                              country)
           VALUES(20,'extra','opponent',NULL,'chesscom','extra','FR')""")
    conn.commit()

    # pass 1: first two todo rows both fail (404 and network error),
    # max_new bounds the pass; no sleep happens on failures
    sleeps = []
    monkeypatch.setattr(opponents.time, "sleep", sleeps.append)
    failing = {
        "chesscom": FakeAdapter(
            {"shellguy": {"player_id": 111, "username": "shellguy"}}),
        "lichess": _BoomAdapter({}, boom=("/renamedguy",))}
    r1 = opponents.refresh_countries(
        conn, max_new=2, now_ms=NOW,
        sleep_s={"chesscom": 0.1, "lichess": 0.2}, adapters=failing)
    assert r1 == {"checked": 0, "with_country": 0,
                  "without_country": 0, "failed": 2, "remaining": 3}
    assert sleeps == []
    assert conn.execute(
        "SELECT country_checked_utc FROM player WHERE id=2"
    ).fetchone()[0] is None
    assert opponents.countries_coverage(conn) == {
        "countries_known": 0, "countries_unchecked": 3,
        "opponents_total": 3}

    # direct fetch_country: 200 with country, 200 without, 404 -> unread,
    # 429/5xx raise for the caller to count as failed
    working = _adapters(
        {"closedguy": {"player_id": 900, "username": "closedguy",
                       "country": "https://api.chess.com/pub/country/fr"},
         "shellguy": {"player_id": 111, "username": "shellguy"}},
        {"renamedguy": {"id": "renamedguy", "username": "renamedguy",
                        "profile": {"flag": "us"}}})
    assert opponents.fetch_country(working, "chesscom", "closedguy") == (
        "FR", True)
    assert opponents.fetch_country(working, "chesscom", "shellguy") == (
        None, True)
    assert opponents.fetch_country(working, "chesscom", "missing") == (
        None, False)
    assert opponents.fetch_country(working, "lichess", "missing") == (
        None, False)
    for code in (429, 500):
        ad = {"chesscom": _CodeAdapter(code),
              "lichess": _CodeAdapter(code)}
        with pytest.raises(RuntimeError, match=f"HTTP {code}"):
            opponents.fetch_country(ad, "chesscom", "closedguy")
        with pytest.raises(RuntimeError, match=f"HTTP {code}"):
            opponents.fetch_country(ad, "lichess", "closedguy")

    # pass 2: profiles read; unknown country on a 200 is marked checked
    sleeps.clear()
    r2 = opponents.refresh_countries(
        conn, now_ms=NOW, sleep_s={"chesscom": 0.1, "lichess": 0.2},
        adapters=working)
    assert r2 == {"checked": 3, "with_country": 2,
                  "without_country": 1, "failed": 0, "remaining": 0}
    assert sleeps == [0.1, 0.2, 0.1]
    rows = {r["source_username"]: dict(r) for r in conn.execute(
        "SELECT source_username, country, country_checked_utc FROM player"
        " WHERE id IN (2,3,4)")}
    assert rows["closedguy"]["country"] == "FR"
    assert rows["renamedguy"]["country"] == "US"
    assert rows["shellguy"]["country"] is None
    assert all(r["country_checked_utc"] == NOW for r in rows.values())
    assert opponents.countries_coverage(conn) == {
        "countries_known": 2, "countries_unchecked": 0,
        "opponents_total": 3}

    # pass 3: every opponent is checked now, so nothing is fetched
    sleeps.clear()
    r3 = opponents.refresh_countries(
        conn, now_ms=NOW + 1,
        sleep_s={"chesscom": 0.1, "lichess": 0.2}, adapters=working)
    assert r3 == {"checked": 0, "with_country": 0,
                  "without_country": 0, "failed": 0, "remaining": 0}
    assert sleeps == []


def test_last_sweep_and_summary(tmp_path):
    conn = _db(tmp_path)
    assert opponents.last_sweep(conn) is None
    # later non-matching jobs are ignored; failed/complete count
    conn.execute(
        "INSERT INTO job(kind,status,created_utc,finished_utc)"
        " VALUES('opponent_sweep','complete',1,123)")
    conn.execute(
        "INSERT INTO job(kind,status,created_utc,finished_utc)"
        " VALUES('opponent_sweep','running',2,999)")
    conn.execute(
        "INSERT INTO job(kind,status,created_utc,finished_utc)"
        " VALUES('fetch','failed',3,888)")
    conn.execute(
        "INSERT INTO job(kind,status,created_utc,finished_utc)"
        " VALUES('opponent_sweep','failed',4,456)")
    conn.commit()
    assert opponents.last_sweep(conn) == 456
    assert opponents.summary(conn) == {
        "n": 0, "open": 0, "closed": 0, "gone": 0, "unknown": 0}
