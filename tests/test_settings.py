"""DB-persisted LLM settings: endpoints, resolution order, and the proof
that saved settings drive the actual HTTP calls (urllib stubbed — no server
needed)."""
import json
import urllib.request

import pytest
from fastapi.testclient import TestClient

from chessstats import habit, llm_config, report
from chessstats.api import create_app
from chessstats.db import open_db


@pytest.fixture()
def app(tmp_path):
    db = tmp_path / "settings.db"
    c = TestClient(create_app(db))
    return c, db


class _Resp:
    """context-managed urlopen result json.load can parse"""
    def __init__(self, payload):
        self._raw = json.dumps(payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self._raw


def _capture_openai(monkeypatch):
    """stub report's urlopen; returns a dict that fills with url/headers/body.
    The fake server answers both dialects so one stub covers both formats."""
    seen = {}

    def fake_urlopen(req, timeout=None):
        seen["url"] = req.full_url
        seen["body"] = json.loads(req.data)
        seen["auth"] = req.get_header("Authorization")
        seen["timeout"] = timeout
        payload = ({"message": {"content": "ok"}} if req.full_url.endswith("/api/chat")
                   else {"choices": [{"message": {"content": "ok"}}]})
        return _Resp(payload)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    return seen


def test_settings_roundtrip_and_validation(app):
    c, _ = app
    r = c.get("/settings").json()
    assert r["settings"]["llm_url"] == llm_config.env_defaults()["llm_url"]
    assert set(r["settings"]) == set(llm_config.KEYS)
    assert r["defaults"] == llm_config.DEFAULTS

    r = c.post("/settings", json={"settings": {"llm_model": "test-model",
                                               "temperature": 0.9}})
    assert r.status_code == 200
    s = r.json()["settings"]
    assert s["llm_model"] == "test-model" and s["temperature"] == 0.9
    # merge, not replace: untouched keys keep their resolved value
    assert s["max_tokens"] == llm_config.DEFAULTS["max_tokens"]
    assert c.get("/settings").json()["settings"]["llm_model"] == "test-model"

    for bad, frag in [({"nope": 1}, "unknown key"),
                      ({"temperature": 11}, "temperature"),
                      ({"max_tokens": 1}, "max_tokens"),
                      ({"timeout": 1}, "timeout"),
                      ({"llm_url": "  "}, "llm_url"),
                      ({"api_format": "anthropic"}, "api_format")]:
        r = c.post("/settings", json={"settings": bad})
        assert r.status_code == 422 and frag in r.text, (bad, r.text)

    # empty embed_url is legal: embeddings disabled
    r = c.post("/settings", json={"settings": {"embed_url": ""}})
    assert r.status_code == 200 and r.json()["settings"]["embed_url"] == ""


def test_chat_uses_saved_settings(tmp_path, monkeypatch):
    """no restart, no kwargs: chat() must hit the URL/model/key stored via
    POST /settings — and the ollama format must hit /api/chat, not
    /chat/completions."""
    conn = open_db(tmp_path / "chat.db")
    llm_config.save_settings(conn, {"llm_url": "http://fake/v1",
                                    "llm_model": "fake-m"})
    seen = _capture_openai(monkeypatch)
    assert report.chat([{"role": "user", "content": "x"}], conn=conn) == "ok"
    assert seen["url"] == "http://fake/v1/chat/completions"
    assert seen["body"]["model"] == "fake-m"
    assert seen["body"]["temperature"] == llm_config.DEFAULTS["temperature"]
    assert seen["timeout"] == llm_config.DEFAULTS["timeout"]
    assert seen["auth"] is None          # api_key empty -> no header

    llm_config.save_settings(conn, {"api_key": "sekret"})
    report.chat([{"role": "user", "content": "x"}], conn=conn)
    assert seen["auth"] == "Bearer sekret"

    llm_config.save_settings(conn, {"llm_url": "http://fake:11434",
                                    "api_format": "ollama"})
    report.chat([{"role": "user", "content": "x"}], conn=conn)
    assert seen["url"] == "http://fake:11434/api/chat"
    assert seen["body"]["stream"] is False
    assert seen["body"]["options"]["num_predict"] == llm_config.DEFAULTS["max_tokens"]
    conn.close()


def test_explicit_kwargs_override_settings(tmp_path, monkeypatch):
    conn = open_db(tmp_path / "kw.db")
    llm_config.save_settings(conn, {"llm_url": "http://saved/v1",
                                    "llm_model": "saved-m"})
    seen = _capture_openai(monkeypatch)
    report.chat([{"role": "user", "content": "x"}], conn=conn,
                url="http://override/v1", model="o-m", max_tokens=99,
                timeout=7)
    assert seen["url"] == "http://override/v1/chat/completions"
    assert seen["body"]["model"] == "o-m"
    assert seen["body"]["max_tokens"] == 99 and seen["timeout"] == 7
    conn.close()


def test_settings_survive_restart(tmp_path):
    db = tmp_path / "restart.db"
    c1 = TestClient(create_app(db))
    c1.post("/settings", json={"settings": {"llm_model": "persist-m"}})
    c2 = TestClient(create_app(db))       # fresh app on the same DB
    assert c2.get("/settings").json()["settings"]["llm_model"] == "persist-m"


def test_settings_test_endpoint_reports_failure(app, tmp_path, monkeypatch):
    """an unreachable endpoint must come back as {ok:false,error}, never 5xx"""
    c, db = app
    conn = open_db(db)
    llm_config.save_settings(conn, {"llm_url": "http://127.0.0.1:1/v1",
                                    "embed_url": ""})
    conn.close()

    def boom(*a, **k):
        raise OSError("connection refused")

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    r = c.post("/settings/test")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is False and "connection refused" in body["error"]
    assert body["embeddings_ok"] is None      # embed_url "" -> disabled


def test_embed_model_change_bypasses_cache(tmp_path, monkeypatch):
    """vectors are keyed by model: after switching embed_model the old rows
    must NOT be reused — embed_positions re-fetches and stores under the new
    model."""
    conn = open_db(tmp_path / "embed.db")
    conn.execute("INSERT INTO position (id, fen, hash64, piece_count)"
                 " VALUES (1,'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/"
                 "RNBQKBNR b KQkq - 0 1',1,32)")
    conn.execute("INSERT INTO position_embedding (position_id, model, vector, dim)"
                 " VALUES (1,'old-model',?,4)", (__import__("struct").pack("<4f", 1, 2, 3, 4),))
    llm_config.save_settings(conn, {"embed_model": "new-model",
                                    "embed_url": "http://fake/api/embed"})
    conn.commit()

    calls = []

    def fake_urlopen(req, timeout=None):
        calls.append(json.loads(req.data))
        return _Resp({"embeddings": [[0.1, 0.2, 0.3, 0.4]]})

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    n = habit.embed_positions(conn, [1])
    assert n == 1 and calls[0]["model"] == "new-model"
    models = {r["model"] for r in conn.execute(
        "SELECT model FROM position_embedding WHERE position_id=1")}
    assert models == {"old-model", "new-model"}
    assert habit.embed_model(conn) == "new-model"

    # disabled embeddings: no fetch at all
    llm_config.save_settings(conn, {"embed_url": ""})
    assert habit.embed_positions(conn, [1]) == 0
    assert len(calls) == 1
    conn.close()


def test_language_roundtrip_and_validation(app):
    """one FR/EN switch drives UI + coach; anything else is rejected."""
    c, _ = app
    assert c.get("/settings").json()["settings"]["language"] == "en"
    r = c.post("/settings", json={"settings": {"language": "fr"}})
    assert r.status_code == 200 and r.json()["settings"]["language"] == "fr"
    assert c.get("/settings").json()["settings"]["language"] == "fr"
    r = c.post("/settings", json={"settings": {"language": "de"}})
    assert r.status_code == 422 and "language" in r.text
    db = app[1]
    conn = open_db(db)
    assert llm_config.current_language(conn) == "fr"
    conn.close()


def _seed_sessions(db):
    """two sessions with account rows, as a sync or /sessions link would make"""
    conn = open_db(db)
    try:
        for name in ("alice", "bob"):
            cur = conn.execute(
                "INSERT INTO player(name,kind,source,source_username)"
                " VALUES (?,'self','chesscom',?)", (name, name))
            conn.execute(
                "INSERT INTO account(source,username,self_player_id,added_utc)"
                " VALUES ('chesscom',?,?,?)", (name, cur.lastrowid, 0))
        conn.commit()
    finally:
        conn.close()


def test_settings_per_account_layers(app):
    """?account= edits/resolves that session's layer over the global one;
    account keys are isolated, global keys (embeddings) stay shared."""
    c, db = app
    _seed_sessions(db)

    # global default for reference
    assert c.get("/settings").json()["settings"]["llm_model"] \
        == llm_config.env_defaults()["llm_model"]

    r = c.post("/settings", params={"account": "alice"},
               json={"settings": {"llm_model": "alice-m", "language": "fr"}})
    assert r.status_code == 200
    s = r.json()["settings"]
    assert s["llm_model"] == "alice-m" and s["language"] == "fr"

    # isolation: bob and the global layer keep the defaults
    assert c.get("/settings", params={"account": "bob"}).json()["settings"] \
        ["llm_model"] != "alice-m"
    assert c.get("/settings", params={"account": "bob"}).json()["settings"] \
        ["language"] == "en"
    assert c.get("/settings").json()["settings"]["llm_model"] \
        != "alice-m"

    # a global-only key posted through an account lands in the GLOBAL row
    r = c.post("/settings", params={"account": "alice"},
               json={"settings": {"embed_url": "http://shared/api/embed"}})
    assert r.status_code == 200
    assert c.get("/settings").json()["settings"]["embed_url"] \
        == "http://shared/api/embed"
    assert c.get("/settings", params={"account": "bob"}).json()["settings"] \
        ["embed_url"] == "http://shared/api/embed"

    # merge, not replace: setting model alone keeps alice's language
    c.post("/settings", params={"account": "alice"},
           json={"settings": {"llm_model": "alice-m2"}})
    s = c.get("/settings", params={"account": "alice"}).json()["settings"]
    assert s["llm_model"] == "alice-m2" and s["language"] == "fr"

    conn = open_db(db)
    assert llm_config.current_language(conn) == "en"   # global untouched
    pid = conn.execute("SELECT self_player_id AS p FROM account"
                       " WHERE username='alice'").fetchone()["p"]
    assert llm_config.current_language(conn, pid) == "fr"
    conn.close()


def test_settings_unknown_account_falls_back_to_global(app):
    """a handle with no session yet reads/writes the global layer, never 404"""
    c, _ = app
    s = c.get("/settings", params={"account": "ghost"}).json()["settings"]
    assert s == c.get("/settings").json()["settings"]
    r = c.post("/settings", params={"account": "ghost"},
               json={"settings": {"language": "fr"}})
    assert r.status_code == 200
    assert c.get("/settings").json()["settings"]["language"] == "fr"
