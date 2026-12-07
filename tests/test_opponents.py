"""Opponent account watch (offline): the sweep tracks accounts by site id
so a rename can't corrupt them, the stored statuses stay open/closed/gone/
unknown (a rename is a mechanism, not a status), and the closed-account
report lists only bad accounts you actually played."""
import time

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
    """Routes by the handle at the end of the request URL."""
    def __init__(self, table):
        self._table = table

    def get(self, url, headers=None):
        username = url.rsplit("/", 1)[-1]
        if username not in self._table:
            return FakeResp(404, None)
        return FakeResp(200, self._table[username])


class FakeAdapter:
    def __init__(self, table):
        self._client = FakeClient(table)


def _adapters(cc, lc):
    return {"chesscom": FakeAdapter(cc), "lichess": FakeAdapter(lc)}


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
