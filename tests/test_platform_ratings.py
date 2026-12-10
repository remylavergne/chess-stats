"""Platform-ratings endpoint: per-platform published rating (most-played
time class), 6 h cache, refresh bypass, stale fallback on fetch failure,
and the adapter-side normalization of the two public APIs. Offline: httpx
MockTransport for the adapters, stub subclasses for the endpoint."""
import json
import sqlite3

import httpx
import pytest
from fastapi.testclient import TestClient

from chessstats.api import create_app, _platform_rating_row
from chessstats.db import open_db
from chessstats.sources.chesscom import ChessComAdapter
from chessstats.sources.lichess import LichessAdapter

# real response shapes (trimmed), verified live against both APIs
CHESSCOM_STATS_RAW = {
    "chess_blitz": {"last": {"rating": 273}, "best": {"rating": 289},
                    "record": {"win": 32, "loss": 27, "draw": 2}},
    "chess_rapid": {"last": {"rating": 404}, "best": {"rating": 420},
                    "record": {"win": 227, "loss": 202, "draw": 25}},
    "chess_daily": {"last": {"rating": 442}, "best": {"rating": 544},
                    "record": {"win": 3, "loss": 4, "draw": 0}},
    "tactics": {"highest": {"rating": 1500}},
}
LICHESS_USER_RAW = {
    "perfs": {
        "puzzle": {"rating": 1068, "games": 100},
        "rapid": {"rating": 804, "games": 24, "prov": True},
        "bullet": {"rating": 1500, "games": 0, "prov": True},
        "blitz": {"rating": 1500, "games": 0, "prov": True},
    },
}


def test_chesscom_fetch_stats_normalizes():
    def handler(request):
        assert request.url.path == "/pub/player/me/stats"
        return httpx.Response(200, json=CHESSCOM_STATS_RAW)

    a = ChessComAdapter(client=httpx.Client(transport=httpx.MockTransport(handler)))
    out = a.fetch_stats("me")
    assert out["rapid"] == {"rating": 404, "best": 420, "games": 454}
    assert out["daily"]["games"] == 7
    assert "chess_rapid" not in out
    assert "tactics" not in out          # no "last" key -> skipped


def test_lichess_fetch_perfs_normalizes():
    def handler(request):
        assert request.url.path == "/api/user/me"
        return httpx.Response(200, json=LICHESS_USER_RAW)

    a = LichessAdapter(client=httpx.Client(transport=httpx.MockTransport(handler)))
    out = a.fetch_perfs("me")
    assert out["rapid"] == {"rating": 804, "best": None, "games": 24}
    assert "puzzle" not in out           # not a game class
    assert out["blitz"]["games"] == 0


def test_selection_tie_goes_to_higher_rating():
    row = _platform_rating_row("chesscom", "me", {
        "blitz": {"rating": 2000, "best": None, "games": 5},
        "rapid": {"rating": 1800, "best": None, "games": 5}}, 0, False)
    assert row["time_class"] == "blitz"


def test_selection_nothing_usable_is_none():
    assert _platform_rating_row(
        "lichess", "me",
        {"blitz": {"rating": 1500, "best": None, "games": 0}}, 0, False) is None


class _StubState:
    def __init__(self):
        self.chesscom_calls = 0
        self.lichess_calls = 0
        self.fail = False


FIXED_CC = {"rapid": {"rating": 404, "best": 420, "games": 454},
            "blitz": {"rating": 273, "best": 289, "games": 61},
            "daily": {"rating": 442, "best": 544, "games": 7}}
FIXED_LI = {"rapid": {"rating": 804, "best": None, "games": 24},
            "blitz": {"rating": 1500, "best": None, "games": 0},
            "bullet": {"rating": 1500, "best": None, "games": 0}}


def _expire_cache(db):
    """Age every cached payload past the 6 h TTL (a fresh cache would
    short-circuit the fetch the test wants to exercise)."""
    conn = sqlite3.connect(db)
    conn.execute("UPDATE platform_rating SET fetched_utc = fetched_utc - 7*3600*1000")
    conn.commit()
    conn.close()


@pytest.fixture()
def env(tmp_path):
    st = _StubState()
    db = tmp_path / "pr.db"
    conn = open_db(db)
    conn.execute("""INSERT INTO label_policy (id, name, definition, definition_hash, created_utc)
                    VALUES (1, 'chesscom_like_v2', '{}', 'h', 0)""")
    conn.execute("INSERT INTO player (id, name, kind) VALUES (1, 'me', 'self')")
    conn.execute("""INSERT INTO account (id, source, username, added_utc, self_player_id)
                    VALUES (1, 'chesscom', 'me', 0, 1)""")
    conn.execute("""INSERT INTO account (id, source, username, added_utc, self_player_id)
                    VALUES (2, 'lichess', 'me-li', 0, 1)""")
    # one game so overview() has rows: its wins/draws SUMs come back NULL on
    # an empty DB (pre-existing edge; this file only checks the ratings key)
    conn.execute("""INSERT INTO game (id, source, source_game_id, start_utc, result)
                    VALUES (1, 'chesscom', 'g1', 0, 'white')""")
    conn.execute("""INSERT INTO game_player (game_id, player_id, color)
                    VALUES (1, 1, 'white')""")
    conn.commit()
    conn.close()

    class CCStub(ChessComAdapter):
        def fetch_stats(self, account):
            st.chesscom_calls += 1
            if st.fail:
                raise httpx.ConnectError("offline")
            return json.loads(json.dumps(FIXED_CC))

    class LIStub(LichessAdapter):
        def fetch_perfs(self, account):
            st.lichess_calls += 1
            if st.fail:
                raise httpx.ConnectError("offline")
            return json.loads(json.dumps(FIXED_LI))

    app = create_app(db, adapter_factory=CCStub, lichess_adapter_factory=LIStub,
                     fit_habits=False, auto_coach=False, start_auto_sync=False)
    return TestClient(app), st, db


def test_selection_and_cache(env):
    client, st, db = env
    r = client.get("/dashboard/platform-ratings", params={"account": "me"})
    assert r.status_code == 200
    rows = {x["source"]: x for x in r.json()}
    # most-played time class wins: chess.com rapid (454 games), lichess rapid (24)
    assert rows["chesscom"]["rating"] == 404
    assert rows["chesscom"]["time_class"] == "rapid"
    assert rows["lichess"]["rating"] == 804
    assert rows["lichess"]["games"] == 24
    assert all(x["stale"] is False for x in rows.values())
    assert st.chesscom_calls == 1 and st.lichess_calls == 1
    # second call: served from the cache, no new fetch
    r2 = client.get("/dashboard/platform-ratings", params={"account": "me"})
    assert [x["rating"] for x in r2.json()] == [x["rating"] for x in r.json()]
    assert st.chesscom_calls == 1 and st.lichess_calls == 1


def test_refresh_bypasses_cache(env):
    client, st, db = env
    client.get("/dashboard/platform-ratings", params={"account": "me"})
    client.get("/dashboard/platform-ratings", params={"account": "me", "refresh": True})
    assert st.chesscom_calls == 2


def test_ttl_expiry_refetches(env):
    client, st, db = env
    client.get("/dashboard/platform-ratings", params={"account": "me"})
    _expire_cache(db)
    client.get("/dashboard/platform-ratings", params={"account": "me"})
    assert st.chesscom_calls == 2


def test_stale_fallback_on_fetch_failure(env):
    client, st, db = env
    client.get("/dashboard/platform-ratings", params={"account": "me"})
    _expire_cache(db)
    st.fail = True
    r = client.get("/dashboard/platform-ratings", params={"account": "me"})
    assert r.status_code == 200
    rows = {x["source"]: x for x in r.json()}
    assert rows["chesscom"]["rating"] == 404
    assert rows["chesscom"]["stale"] is True
    assert st.chesscom_calls == 2      # tried, failed, served the cache


def test_never_fetched_offline_is_skipped(env):
    client, st, db = env
    st.fail = True
    r = client.get("/dashboard/platform-ratings", params={"account": "me"})
    assert r.status_code == 200
    assert r.json() == []


def test_unknown_account_is_404(env):
    client, st, db = env
    r = client.get("/dashboard/platform-ratings", params={"account": "nobody"})
    assert r.status_code == 404


def test_overview_drops_ratings(env):
    client, st, db = env
    r = client.get("/dashboard/overview", params={"account": "me"})
    assert r.status_code == 200
    body = r.json()
    assert body["games"] == 1
    assert "ratings" not in body