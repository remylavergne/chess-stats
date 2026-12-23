"""Opponent country flags: profile parsing (chess.com URL / lichess flag),
the polite backfill that stores country + marks checked, the sweep storing
it for free from the profile it already fetches, and the games-per-country
summary (unknown bucket kept apart, reference/subject games excluded)."""
import time

from chessstats import countries, opponents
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
    def __init__(self, table):
        self._table = table
        self.calls = []

    def get(self, url, headers=None):
        username = url.rsplit("/", 1)[-1]
        self.calls.append(username)
        if username not in self._table:
            return FakeResp(404, None)
        return FakeResp(200, self._table[username])


class FakeAdapter:
    def __init__(self, table):
        self._client = FakeClient(table)


def _adapters(cc, lc):
    return {"chesscom": FakeAdapter(cc), "lichess": FakeAdapter(lc)}


def _db(tmp_path):
    """One self + four opponents with one game each (I play white and win
    except the draw vs drewguy)."""
    conn = open_db(tmp_path / "t.db")
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(1,'me','self',NULL,'chesscom','me')""")
    conn.execute(
        """INSERT INTO account(id, source, username, self_player_id, added_utc)
           VALUES(1,'chesscom','me',1,?)""", (NOW,))
    conn.execute("UPDATE player SET account_id=1 WHERE id=1")
    opps = {2: ("frenchguy", "chesscom"), 3: ("noccguy", "chesscom"),
            4: ("belguy", "lichess"), 5: ("goneguy", "lichess")}
    for pid, (name, src) in opps.items():
        conn.execute(
            """INSERT INTO player(id,name,kind,account_id,source,source_username)
               VALUES(?,?,'opponent',NULL,?,?)""", (pid, name, src, name))
    results = {2: "white", 3: "white", 4: "draw", 5: "white"}
    for gid, opp_pid in enumerate((2, 3, 4, 5), start=1):
        src = "chesscom" if opp_pid in (2, 3) else "lichess"
        conn.execute(
            """INSERT INTO game(id,source,source_game_id,start_utc,result)
               VALUES(?,?,?,?,?)""",
            (gid, src, f"g{gid}", NOW - gid, results[opp_pid]))
        conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                     "VALUES(?,1,'white')", (gid,))
        conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                     "VALUES(?,?,'black')", (gid, opp_pid))
    conn.commit()
    return conn


def _profiles():
    return (
        {"frenchguy": {"player_id": 1,
                       "country": "https://api.chess.com/pub/country/FR"},
         "noccguy": {"player_id": 2}},                 # profile, no country
        {"belguy": {"id": "belguy", "profile": {"flag": "be"}}},
    )


def test_job_kind_migration_adds_country_sweep(tmp_path):
    """An existing DB whose job CHECK predates 'country_sweep' rebuilds its
    job table in place with the new kind (same migration as subject_check)."""
    import sqlite3
    from chessstats.db import SCHEMA_PATH
    path = tmp_path / "jobmigrate.db"
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA_PATH.read_text())
    conn.executescript("""
DROP INDEX job_status;
ALTER TABLE job RENAME TO job_old;
CREATE TABLE job (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('fetch','ingest','analyze')),
    status      TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
    params      TEXT, cursor TEXT, error TEXT,
    created_utc INTEGER NOT NULL, started_utc INTEGER, finished_utc INTEGER
);
INSERT INTO job(id,kind,status,created_utc) VALUES (1,'fetch','complete',1);
DROP TABLE job_old;
CREATE INDEX job_status ON job(kind, status);
""")
    conn.commit()
    conn.close()
    db = open_db(path)
    try:
        ddl = db.execute("SELECT sql FROM sqlite_master WHERE name='job'"
                         ).fetchone()[0]
        assert "country_sweep" in ddl
        assert db.execute("SELECT COUNT(*) c FROM job WHERE kind='fetch'"
                          ).fetchone()["c"] == 1
        db.execute("INSERT INTO job(kind,created_utc) VALUES ('country_sweep', 2)")
        db.commit()
    finally:
        db.close()


def test_profile_country_parsing():
    assert opponents._cc_country(
        {"country": "https://api.chess.com/pub/country/FR"}) == "FR"
    assert opponents._cc_country({"country": None}) is None
    assert opponents._cc_country({"country": "https://api.chess.com/pub/country/XX"}) == "XX"
    assert opponents._cc_country({"country": "https://api.chess.com/pub/country/123"}) is None
    assert opponents._lc_country({"profile": {"flag": "be"}}) == "BE"
    assert opponents._lc_country({"profile": {}}) is None
    assert opponents._lc_country({}) is None


def test_refresh_countries_stores_and_marks_checked(tmp_path):
    conn = _db(tmp_path)
    a = _adapters(*_profiles())
    res = opponents.refresh_countries(conn, sleep_s={}, adapters=a, now_ms=NOW)
    # 3 profiles answered, 2 with a country; goneguy 404s => not marked
    # (remaining = the one unmarked handle, retried on a later pass)
    assert res == {"checked": 3, "with_country": 2, "without_country": 1,
                   "failed": 1, "remaining": 1}
    rows = {r["source_username"]: (r["country"], r["country_checked_utc"])
            for r in conn.execute(
                "SELECT source_username, country, country_checked_utc"
                " FROM player WHERE account_id IS NULL")}
    assert rows["frenchguy"] == ("FR", NOW)
    assert rows["noccguy"] == (None, NOW)   # profile read: definitive unknown
    assert rows["belguy"] == ("BE", NOW)
    assert rows["goneguy"] == (None, None)  # 404: retried on a later pass
    # second pass only retries the one never marked checked
    before = len(a["lichess"]._client.calls)
    res2 = opponents.refresh_countries(conn, sleep_s={}, adapters=a,
                                       now_ms=NOW + 1)
    assert res2["checked"] == 0 and res2["failed"] == 1
    assert a["lichess"]._client.calls[before:] == ["goneguy"]


def test_refresh_countries_picks_up_new_opponents(tmp_path):
    """New games bring new opponents: a later backfill pass must visit the
    newly-added unchecked handle (their flag would otherwise stay empty)."""
    conn = _db(tmp_path)
    a = _adapters(*_profiles())
    opponents.refresh_countries(conn, sleep_s={}, adapters=a, now_ms=NOW)
    assert set(a["chesscom"]._client.calls) == {"frenchguy", "noccguy"}
    # a sync adds a new opponent and one of his games
    conn.execute(
        """INSERT INTO player(id,name,kind,account_id,source,source_username)
           VALUES(6,'newguy','opponent',NULL,'chesscom','newguy')""")
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result)
           VALUES(60,'chesscom','g60',?,'white')""", (NOW - 60,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 " VALUES(60,1,'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 " VALUES(60,6,'black')")
    conn.commit()
    a["chesscom"]._client._table["newguy"] = {
        "player_id": 6, "country": "https://api.chess.com/pub/country/DE"}
    before = len(a["chesscom"]._client.calls)
    res = opponents.refresh_countries(conn, sleep_s={}, adapters=a,
                                      now_ms=NOW + 2)
    assert res["checked"] == 1 and res["with_country"] == 1
    assert a["chesscom"]._client.calls[before:] == ["newguy"]
    row = conn.execute(
        "SELECT country, country_checked_utc FROM player WHERE id=6"
    ).fetchone()
    assert row["country"] == "DE" and row["country_checked_utc"] == NOW + 2


def test_sweep_stores_country_from_profile(tmp_path):
    conn = _db(tmp_path)
    a = _adapters(*_profiles())
    opponents.sweep(conn, sleep_s={}, adapters=a, now_ms=NOW)
    rows = {r["source_username"]: r["country"] for r in conn.execute(
        "SELECT source_username, country FROM player"
        " WHERE account_id IS NULL")}
    assert rows["frenchguy"] == "FR"
    assert rows["noccguy"] is None
    assert rows["belguy"] == "BE"


def test_countries_summary_counts_games_and_skips_unknown(tmp_path):
    conn = _db(tmp_path)
    conn.execute("UPDATE player SET country='FR' WHERE id=2")
    conn.execute("UPDATE player SET country='BE' WHERE id=4")
    # a second game vs frenchguy, lost; noccguy and goneguy carry no country
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result)
           VALUES(30,'chesscom','g30',?,'black')""", (NOW - 30,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(30,1,'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(30,2,'black')")
    # reference game + subject-check game between opponents only: no self
    # seat, so neither may show up in my countries
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result,is_reference)
           VALUES(40,'chesscom','g40',?,'white',1)""", (NOW - 40,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(40,2,'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(40,3,'black')")
    conn.execute(
        """INSERT INTO game(id,source,source_game_id,start_utc,result)
           VALUES(41,'chesscom','g41',?,'white')""", (NOW - 41,))
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(41,2,'white')")
    conn.execute("INSERT INTO game_player(game_id,player_id,color)"
                 "VALUES(41,4,'black')")
    conn.commit()

    s = countries.summary(conn, "me")
    assert s["total_countries"] == 2
    assert s["known_games"] == 3          # FR 2 + BE 1
    assert s["unknown_games"] == 2        # noccguy + goneguy
    assert s["unknown_opponents"] == 2
    assert [c["code"] for c in s["countries"]] == ["FR", "BE"]
    fr = s["countries"][0]
    assert fr["games"] == 2 and fr["opponents"] == 1
    assert fr["wins"] == 1 and fr["losses"] == 1 and fr["draws"] == 0
    be = s["countries"][1]
    assert be["games"] == 1 and be["draws"] == 1
