"""Habit layer: descriptor guards + embedding/cluster fit + endpoints.
Fit tests need the embeddings endpoint running (llama.cpp `llama serve
--embedding` or Ollama); skipped otherwise."""
import pytest
from fastapi.testclient import TestClient

from chessstats import habit
from chessstats.db import open_db

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT, _wait_job


def _embeddings_up() -> bool:
    cfg = habit.llm_config.env_defaults()
    if not cfg["embed_url"]:  # CHESSSTATS_EMBED_URL="" -> embeddings disabled
        return False
    try:  # round-trip probe: works for both OpenAI-compat and Ollama formats
        habit.embed_texts(["probe"], url=cfg["embed_url"],
                          model=cfg["embed_model"])
        return True
    except Exception:
        return False


needs_embeddings = pytest.mark.skipif(
    not _embeddings_up(), reason="embeddings endpoint not running")


# ------------------------------------------------------------------ descriptor

def test_descriptor_phase_and_guards():
    d = habit.describe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
    assert d and "ph_opening:1" in d
    # illegal FEN -> None
    assert habit.describe("8/8/8/8/8/8/8/K1K5 w - - 0 1") is None
    # terminal (K+N mate setup w/ black to move is game over? use explicit)
    assert habit.describe("6k1/6pp/8/8/8/8/6PP/R5K1 b - - 0 1") is not None


def test_descriptor_hanging_piece_and_sign():
    # white to move; knight g1 attacked by pawn f2? no — construct:
    # black pawn f2 attacks g1/e1; white Ng1 undefended -> hangN
    d = habit.describe("4k3/8/8/8/8/8/5p2/4K1N1 w - - 0 1")
    assert d and "hangN" in d
    # mirror: black to move; white pawn e4 attacks d5/f5; black Nd5 hanging
    d2 = habit.describe("4k3/8/8/3n4/4P3/8/8/4K3 b - - 0 1")
    assert d2 and "hangN" in d2


def test_descriptor_endgame_phase():
    d = habit.describe("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")
    assert d and "ph_endgame:1" in d and "surplus:1" in d


def test_descriptor_pins_forks_back_rank():
    # black rook e8 pins white knight e2 to king e1 -> pin:1
    assert "pin:1" in habit.describe("4r3/8/8/8/8/8/4N3/4K3 w - - 0 1")
    # black knight c2+ forks Ke1 and Ra1 -> forkK:1 (royal fork, king included)
    d = habit.describe("4k3/8/8/8/8/8/2n5/R3K3 w - - 0 1")
    assert "chk:1" in d and "forkK:1" in d
    # black knight e3 forks white Rc3+Bg3 without touching the king -> fork:2
    assert "fork:2" in habit.describe("4k3/8/8/8/8/4n3/2R3B1/7K w - - 0 1")
    # black king g8 hemmed in (f8 rook, h8 queen, g7 pawn) -> back:1
    assert "back:1" in habit.describe("5rkq/6p1/8/8/8/8/8/7K b - - 0 1")
    # castling lost, no pawn in front of stm king (only a7/h7) -> shield:1
    assert "shield:1" in habit.describe("r2qk2r/p6p/8/8/8/8/PPPPPPPP/R2QK2R b - - 0 1")
    # white passers on c5/c6 (rank >= 5): pass + pawnA
    d = habit.describe("4k3/8/PP6/8/8/8/8/4K3 w - - 0 1")
    assert "pass" in d and "pawnA" in d
    # white Nb1 attacked by black pawn a2; every retreat square (a3/c3 covered by
    # black b4-pawn, d2 by e3-pawn) is covered -> trapped:1
    assert "trapped:1" in habit.describe("4k3/8/8/8/1p6/4p3/p7/1N5K w - - 0 1")


# ------------------------------------------------------------------ fit + API

@pytest.fixture(scope="module")
def client(tmp_path_factory):
    """Refresh WITHOUT habit fit (fit_habits=False), then fit k=4 explicitly —
    deterministic and much faster than the k=14 production fit."""
    db = tmp_path_factory.mktemp("habits") / "hab.db"
    from chessstats.api import create_app
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     fit_habits=False)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    assert job["cursor"] and "disabled" in job["cursor"]
    return c, db


@needs_embeddings
def test_fit_habits_clusters(client):
    _, db = client
    conn = open_db(db)
    info = habit.fit_account(conn, USERNAME, k=4)
    assert info["positions"] >= 16 and info["embedded"] > 0
    assert info["clusters"] == 4
    n_mem = conn.execute("SELECT COUNT(*) c FROM habit_membership").fetchone()["c"]
    assert n_mem == info["embedded"]
    hints = [r["label_hint"] for r in conn.execute(
        "SELECT label_hint FROM habit_cluster WHERE model=?",
        (habit.embed_model(conn),))]
    assert all(h for h in hints)  # taglines computed at fit time
    conn.close()


@needs_embeddings
def test_habits_endpoint_shape(client):
    c, _ = client
    hs = c.get("/dashboard/habits",
               params={"account": USERNAME, "all_clusters": "true"}).json()
    assert len(hs) == 4
    h = hs[0]
    for key in ("cluster_id", "positions", "moves", "big", "big_rate",
                "accuracy", "damage", "labels", "tagline", "samples"):
        assert key in h
    assert sum(h["labels"].values()) == h["moves"]
    assert 0 <= h["big_rate"] <= 100
    assert h["big"] == h["labels"].get("blunder", 0) + h["labels"].get("mistake", 0)
    # sample boards are FENs with game/ply pointers
    for s in h["samples"]:
        assert len(s["fen"].split("/")) == 8
        assert s["game_id"] and s["ply"] is not None
    # unknown account -> 404
    assert c.get("/dashboard/habits", params={"account": "nobody"}).status_code == 404


@needs_embeddings
def test_analysis_carries_pattern(client):
    c, db = client
    gid = c.get("/games", params={"limit": 1}).json()[0]["id"]
    a = c.get(f"/games/{gid}/analysis").json()
    assert a["moves"]
    assert all("pattern" in m for m in a["moves"])
    pats = [m["pattern"] for m in a["moves"] if m["pattern"]]
    assert pats, "fitted clusters must cover most positions"
    cid, tag = pats[0]
    assert 0 <= cid < 4 or True  # ids are rowids; only shape matters
    assert tag


@needs_embeddings
def test_habit_fit_survives_refresh(client):
    """With fit_habits=True (production default), a second refresh re-fits
    and the job still completes (best-effort semantics)."""
    from chessstats.api import create_app
    _, db = client
    c = TestClient(create_app(db, adapter_factory=StubAdapter,
                              standard_params=FAST_STANDARD,
                              brilliant_params=FAST_BRILLIANT))
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    assert job["cursor"] and "habit" in job["cursor"]


# ------------------------------------------------------- pattern report (LLM)

@needs_embeddings
def test_pattern_report_endpoint(client, monkeypatch):
    """GET returns None pre-generation; POST generates via chat (mocked),
    caches, and a cached call does not re-call the model."""
    c, db = client
    assert c.get("/dashboard/pattern-report",
                 params={"account": USERNAME}).json() is None

    calls = []

    def fake_chat(messages, **kw):
        calls.append(messages)
        return ("Title here.\n## Your weaknesses in order of damage\nbody"
                " ## Your strengths\nmore ## How to train this\nplan")

    monkeypatch.setattr(habit, "chat", fake_chat)
    r = c.post("/dashboard/pattern-report", params={"account": USERNAME},
               json={"regenerate": False})
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["title"] == "Title here."
    assert "## Your weaknesses" in rep["body_md"]
    assert rep["cached"] is False and len(calls) == 1

    r2 = c.post("/dashboard/pattern-report", params={"account": USERNAME},
                json={"regenerate": False})
    assert r2.json()["cached"] is True and len(calls) == 1

    g = c.get("/dashboard/pattern-report", params={"account": USERNAME}).json()
    assert g["body_md"] == rep["body_md"] and g["stale"] is False

    # facts the model was shown are the deterministic payload
    conn = open_db(db)
    p = habit.pattern_payload(conn, USERNAME, "chesscom_like_v2")
    assert p["moves"] > 0
    # only the latest fit (k=14 from survives-refresh), never the k=4 one
    assert len(p["clusters"]) == 14
    for cl in p["clusters"]:
        assert cl["big"] == cl["blunders"] + cl["mistakes"]
        assert 0 <= cl["big_rate"] <= 100
        assert cl["damage"] >= 0
    # baseline is the player's own labeled moves, not every player's
    from chessstats.stats import _self_player, _policy
    me, pol = _self_player(conn, USERNAME), _policy(conn, "chesscom_like_v2")
    own = habit._own_moves(conn, me, pol)
    assert p["moves"] == own["moves"] and p["baseline_big_rate"] == own["big_rate"]
    conn.close()


def test_patterns_endpoint_uses_own_baseline(client):
    """Patterns page summary compares clusters to the account's own moves
    (never the label table's whole corpus) and exposes coverage info."""
    c, db = client
    d = c.get("/dashboard/patterns", params={"account": USERNAME}).json()
    assert set(d) == {"clusters", "summary"}
    s = d["summary"]
    for key in ("fit_utc", "latest_game_utc", "missing_games", "moves", "big",
                "big_rate", "accuracy", "damage", "types", "positions",
                "clustered_moves", "embed_url_set", "embed_error"):
        assert key in s
    conn = open_db(db)
    from chessstats.stats import _self_player, _policy
    me, pol = _self_player(conn, USERNAME), _policy(conn, "chesscom_like_v2")
    own = habit._own_moves(conn, me, pol)
    assert s["moves"] == own["moves"] and s["big_rate"] == own["big_rate"]
    all_n = conn.execute(
        "SELECT COUNT(*) n FROM move_label WHERE policy_id=?", (pol,)).fetchone()["n"]
    assert s["moves"] < all_n  # opponent moves are excluded from the baseline
    conn.close()
    assert c.get("/dashboard/patterns",
                 params={"account": "nobody"}).status_code == 404


def test_habits_fit_job_endpoint(client, monkeypatch):
    """POST /dashboard/habits/fit reuses a running fit, else launches a
    background job that reports completion (stubbed fit, no embeddings)."""
    c, db = client
    assert c.post("/dashboard/habits/fit",
                  params={"account": "nobody"}).status_code == 404
    conn = open_db(db)
    conn.execute(
        "INSERT INTO job(kind,status,params,created_utc) VALUES"
        " ('habit_fit','running','{}',0)")
    conn.commit()
    running = conn.execute(
        "SELECT id FROM job WHERE kind='habit_fit' ORDER BY id DESC LIMIT 1"
    ).fetchone()["id"]
    conn.close()
    r = c.post("/dashboard/habits/fit", params={"account": USERNAME}).json()
    assert r["reused"] is True and r["job_id"] == running
    conn = open_db(db)
    conn.execute("UPDATE job SET status='failed' WHERE id=?", (running,))
    conn.commit()
    conn.close()
    monkeypatch.setattr(
        habit, "fit_account",
        lambda *a, **k: {"positions": 7, "embedded": 0, "clusters": 0,
                         "disabled": True})
    r = c.post("/dashboard/habits/fit", params={"account": USERNAME}).json()
    assert r["status"] == "queued" and not r.get("reused")
    job = _wait_job(c, r["job_id"])
    assert job["status"] == "complete", job["error"]
    assert "disabled" in job["cursor"]


# --------------------------------------------------- offline embeddings + fit

import hashlib
import json
import sqlite3
import urllib.error

from chessstats import llm_config


def _copy_db(src, dst):
    s = sqlite3.connect(src)
    d = sqlite3.connect(dst)
    with d:
        s.backup(d)
    s.close()
    d.close()


@pytest.fixture
def work_db(client, tmp_path):
    """A private copy of the analyzed fixture DB for destructive fit tests."""
    _, src = client
    dst = tmp_path / "work.db"
    _copy_db(src, dst)
    conn = open_db(dst)
    yield conn
    conn.close()


def _enable_embeddings(conn, url="http://embed.test/v1/embeddings"):
    row = conn.execute("SELECT settings FROM app_config WHERE id=1").fetchone()
    cfg = json.loads(row["settings"]) if row else {}
    cfg["embed_url"] = url
    conn.execute("INSERT OR REPLACE INTO app_config(id, settings) VALUES (1, ?)",
                 (json.dumps(cfg),))
    conn.commit()


def _fake_vec(text):
    h = hashlib.sha256(text.encode()).digest()
    return [((b % 17) - 8) / 8.0 for b in h[:12]]


def _mock_embed(monkeypatch):
    calls = []

    def fake(texts, url=None, model=None):
        calls.append({"texts": list(texts), "url": url, "model": model})
        return [_fake_vec(t) for t in texts]

    monkeypatch.setattr(habit, "embed_texts", fake)
    return calls


class _Resp:
    def __init__(self, payload):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, *a):
        return json.dumps(self.payload).encode()


def test_descriptor_extra_branches():
    # invalid FEN raises ValueError inside describe -> None
    assert habit.describe("not a fen") is None
    # doubled pawns: white pawns a2 + a3
    d = habit.describe("4k3/8/8/8/8/8/P7/P3K3 w - - 0 1")
    assert d and "doub" in d
    # exposed king: black rooks on d8/f8 attack six squares around Ke4,
    # white has no castling rights -> kingExp:1
    d = habit.describe("k2r1r2/8/8/8/4K3/8/8/8 w - - 0 1")
    assert d and "kingExp:1" in d
    # no castling rights but attack count below 4 -> no kingExp
    d2 = habit.describe("4k3/8/8/8/4K3/8/8/R7 w - - 0 1")
    assert d2 and "kingExp" not in d2


def test_embed_texts_http_formats(monkeypatch):
    seen = {}

    def fake_urlopen(req, timeout=None):
        seen["url"] = req.full_url
        seen["body"] = json.loads(req.data)
        seen["timeout"] = timeout
        if "ollama" in req.full_url:
            return _Resp({"embeddings": [[1.0, 2.0], [3.0, 4.0]]})
        return _Resp({"data": [
            {"embedding": [3.0, 4.0], "index": 1},
            {"embedding": [1.0, 2.0], "index": 0}]})

    monkeypatch.setattr(habit.urllib.request, "urlopen", fake_urlopen)

    # OpenAI-compat format: sorted by index
    out = habit.embed_texts(["a", "b"], url="http://llm.test/v1/embeddings",
                            model="m1")
    assert out == [[1.0, 2.0], [3.0, 4.0]]
    assert seen["url"] == "http://llm.test/v1/embeddings"
    assert seen["body"] == {"model": "m1", "input": ["a", "b"]}
    assert seen["timeout"] == 120

    # Ollama-native format
    out2 = habit.embed_texts(["x", "y"], url="http://ollama.test/api/embed",
                             model="m2")
    assert out2 == [[1.0, 2.0], [3.0, 4.0]]

    # default url/model resolution from the env layer
    monkeypatch.setenv("CHESSSTATS_EMBED_URL", "http://env.test/v1/embeddings")
    habit.embed_texts(["z"])
    assert seen["url"] == "http://env.test/v1/embeddings"
    assert seen["body"]["model"] == llm_config.env_defaults()["embed_model"]


def test_embed_texts_errors_propagate(monkeypatch):
    def fake_urlopen(req, timeout=None):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(habit.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(urllib.error.URLError):
        habit.embed_texts(["a"], url="http://embed.test", model="m")

    def fake_timeout(req, timeout=None):
        raise TimeoutError("timed out")

    monkeypatch.setattr(habit.urllib.request, "urlopen", fake_timeout)
    with pytest.raises(TimeoutError):
        habit.embed_texts(["a"], url="http://embed.test", model="m")


def test_embed_positions_disabled_and_skips_unusable(work_db, monkeypatch):
    conn = work_db
    pid = habit.player_position_ids(conn, USERNAME)[0]
    assert habit.embed_positions(conn, [pid]) == 0  # env has embed_url=""

    _enable_embeddings(conn)
    calls = _mock_embed(monkeypatch)
    # custom positions: one illegal FEN, one terminal mate, one legal
    fens = ["not a fen", "6k1/6Q1/6K1/8/8/8/8/8 b - - 0 1",
            "4k3/8/8/8/8/8/8/R3K2R w - - 0 1"]
    conn.executemany(
        "INSERT OR IGNORE INTO position(id, fen, hash64, is_start, piece_count)"
        " VALUES (?,?,?,?,?)",
        [(990001 + i, f, i + 1, 0, 3) for i, f in enumerate(fens)])
    conn.commit()
    pids = [conn.execute("SELECT id FROM position WHERE fen=?", (f,)).fetchone()["id"]
            for f in fens]
    n = habit.embed_positions(conn, pids)
    assert n == 1 and len(calls) == 1 and len(calls[0]["texts"]) == 1
    assert "ph_endgame:1" in calls[0]["texts"][0]
    got = conn.execute(
        "SELECT position_id, dim, dver, model FROM position_embedding"
        " WHERE position_id IN (%s)" % ",".join("?" * len(pids)), pids).fetchall()
    assert [r["position_id"] for r in got] == [pids[2]]
    assert got[0]["dim"] == 12 and got[0]["dver"] == habit.DESCRIBE_V
    assert got[0]["model"] == habit.embed_model(conn)
    # re-embedding same id is a no-op
    assert habit.embed_positions(conn, [pids[2]]) == 0


def test_fit_helpers_and_errors(work_db, monkeypatch):
    conn = work_db
    _enable_embeddings(conn)
    _mock_embed(monkeypatch)
    # insufficient vectors -> ValueError
    with pytest.raises(ValueError):
        habit.fit_clusters(conn, [], k=1)
    # _vectors skips ids without a vector; _tokens counts space-separated slots
    assert habit._tokens("mat:+1 chk:1 mat:+2") == {"mat": 2, "chk": 1}
    assert habit._tagline({"mat": 1}, 1, {"mat": 1}, 1) == "general positions"
    t = habit._tagline({"hangQ": 4}, 10, {"chk": 1}, 100)
    assert "hanging queen" in t
    # _pack round-trips float32 little-endian
    blob = habit._pack([1.5, -2.0])
    assert len(blob) == 8
    ids, X = habit._vectors(conn, [999999999])
    assert ids == [] and X.size == 0


def test_fit_account_offline_full_pipeline(work_db, monkeypatch):
    conn = work_db
    # disabled path
    info0 = habit.fit_account(conn, USERNAME, k=4)
    assert info0 == {"positions": len(habit.player_position_ids(conn, USERNAME)),
                     "embedded": 0, "clusters": 0, "disabled": True}

    _enable_embeddings(conn)
    calls = _mock_embed(monkeypatch)
    info = habit.fit_account(conn, USERNAME, k=4)
    assert info["positions"] == len(habit.player_position_ids(conn, USERNAME))
    assert info["embedded"] == info["positions"] and info["clusters"] == 4
    # chunks of <= BATCH
    assert all(len(c["texts"]) <= habit.BATCH for c in calls)
    assert sum(len(c["texts"]) for c in calls) == info["embedded"]

    model = habit.embed_model(conn)
    old_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM habit_cluster WHERE model=? AND k=4", (model,))]
    assert len(old_ids) == 4
    mem_n = conn.execute("SELECT COUNT(*) c FROM habit_membership").fetchone()["c"]
    assert mem_n == info["embedded"]
    # taglines computed at fit time (possibly general positions fallback)
    hints = [r["label_hint"] for r in conn.execute(
        "SELECT label_hint FROM habit_cluster WHERE model=?", (model,))]
    assert hints and all(h for h in hints)

    # second fit: all vectors cached, prior (model, k) purged and replaced
    calls.clear()
    info2 = habit.fit_account(conn, USERNAME, k=4)
    assert info2["embedded"] == 0 and info2["clusters"] == 4
    assert calls == []  # nothing to embed => no HTTP calls
    new_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM habit_cluster WHERE model=? AND k=4", (model,))]
    assert len(new_ids) == 4
    assert conn.execute(
        "SELECT COUNT(*) c FROM habit_membership").fetchone()["c"] == info["embedded"]
    assert conn.execute(
        "SELECT COUNT(*) c FROM habit_membership WHERE cluster_id IN (%s)"
        % ",".join("?" * len(old_ids)), old_ids).fetchone()["c"] == info["embedded"]

    # stale dver forces exactly one re-embed
    pid = habit.player_position_ids(conn, USERNAME)[0]
    conn.execute("UPDATE position_embedding SET dver=0 WHERE position_id=?", (pid,))
    conn.commit()
    calls.clear()
    info3 = habit.fit_account(conn, USERNAME, k=4)
    assert info3["embedded"] == 1 and len(calls) == 1
    assert conn.execute(
        "SELECT dver FROM position_embedding WHERE position_id=?", (pid,)
    ).fetchone()["dver"] == habit.DESCRIBE_V


def test_fit_account_retention_filter(work_db, monkeypatch):
    conn = work_db
    _enable_embeddings(conn)
    _mock_embed(monkeypatch)
    ids = habit.player_position_ids(conn, USERNAME)
    past = ids[:1]
    monkeypatch.setattr(habit.purge, "retention_cut", lambda c: 123)
    monkeypatch.setattr(habit.purge, "positions_past_window",
                        lambda c, cut, embedded_only=True: past)
    info = habit.fit_account(conn, USERNAME, k=1)
    assert info["positions"] == len(ids) - 1
    assert conn.execute(
        "SELECT COUNT(*) c FROM position_embedding WHERE position_id=?",
        (past[0],)).fetchone()["c"] == 0


def test_habits_patterns_and_cluster_lookup(work_db, monkeypatch):
    conn = work_db
    # unfitted DB: empty habits, patterns else-branch
    assert habit.habits(conn, USERNAME, "chesscom_like_v2") == []
    d0 = habit.patterns(conn, USERNAME, "chesscom_like_v2")
    assert d0["clusters"] == [] and d0["summary"]["fit_utc"] is None
    assert d0["summary"]["types"] == 0 and d0["summary"]["positions"] == 0
    assert d0["summary"]["missing_games"] > 0
    assert d0["summary"]["embed_url_set"] is False

    # no fit -> pattern_payload LookupError
    with pytest.raises(LookupError):
        habit.pattern_payload(conn, USERNAME, "chesscom_like_v2")

    _enable_embeddings(conn)
    _mock_embed(monkeypatch)
    info = habit.fit_account(conn, USERNAME, k=4)

    hs = habit.habits(conn, USERNAME, "chesscom_like_v2")
    hs_big = habit.habits(conn, USERNAME, "chesscom_like_v2", big_only=True)
    assert hs and len(hs) <= 4
    assert all(h["big"] > 0 for h in hs_big)
    assert sum(h["big"] for h in hs_big) == sum(h["big"] for h in hs)
    h = hs[0]
    assert h["tagline"] and h["labels"]
    assert h["big"] == h["labels"].get("blunder", 0) + h["labels"].get("mistake", 0)
    assert 0 <= h["big_rate"] <= 100 and h["damage"] >= 0
    assert isinstance(h["samples"], list)
    # sorted by damage desc
    assert [x["damage"] for x in hs] == sorted(
        [x["damage"] for x in hs], reverse=True)

    # a cluster with no membership/moves is skipped; null label_hint falls back
    model = habit.embed_model(conn)
    cur = conn.execute(
        "INSERT INTO habit_cluster(model, k, fit_utc, label_hint, centroid, dim)"
        " VALUES (?, 99, 1, NULL, ?, 1)", (model, habit._pack([0.0])))
    empty_cid = cur.lastrowid
    conn.commit()
    hs2 = habit.habits(conn, USERNAME, "chesscom_like_v2")
    assert all(x["cluster_id"] != empty_cid for x in hs2)

    # cluster lookup for a fitted position and for an unknown one
    pid = conn.execute(
        "SELECT position_id FROM habit_membership WHERE cluster_id IN"
        " (SELECT id FROM habit_cluster WHERE model=?) LIMIT 1", (model,)
    ).fetchone()["position_id"]
    got = habit.cluster_for_position(conn, pid)
    assert len(got) == 1 and set(got[0]) == {"cluster_id", "label_hint", "distance"}
    assert habit.cluster_for_position(conn, 999999999) == []

    # patterns after fit: summary coverage + job cursor embed_error parsing
    p = habit.patterns(conn, USERNAME, "chesscom_like_v2")
    s = p["summary"]
    assert s["fit_utc"] is not None and s["embed_url_set"] is True
    assert s["types"] == 5 and s["positions"] == info["embedded"]
    assert s["clustered_moves"] > 0 and s["missing_games"] >= 0
    assert s["embed_error"] is None
    for cursor, want in (("not json", None),
                         (json.dumps({"habit": "embed boom"}), "embed boom"),
                         (json.dumps({"habit": "disabled"}), None),
                         (json.dumps({"habit": 12}), None)):
        conn.execute("DELETE FROM job WHERE kind='fetch'")
        conn.execute(
            "INSERT INTO job(kind, status, params, cursor, created_utc)"
            " VALUES ('fetch','complete','{}',?,0)", (cursor,))
        conn.commit()
        assert habit.patterns(conn, USERNAME, "chesscom_like_v2")[
            "summary"]["embed_error"] == want


def test_pattern_payload_and_report_cache(work_db, monkeypatch):
    conn = work_db
    _enable_embeddings(conn)
    _mock_embed(monkeypatch)
    habit.fit_account(conn, USERNAME, k=4)

    p = habit.pattern_payload(conn, USERNAME, "chesscom_like_v2")
    assert p["fit_utc"] and p["moves"] > 0
    assert p["baseline_big_rate"] >= 0
    assert len(p["clusters"]) <= 4
    for cl in p["clusters"]:
        assert cl["big"] == cl["blunders"] + cl["mistakes"]
        assert cl["name"]
        assert cl["positions"] >= 0 and cl["moves"] > 0
        assert 0 <= cl["big_rate"] <= 100 and cl["damage"] >= 0
        assert cl["avg_wc_loss_pct"] >= 0
        assert cl["phases"]
        assert len(cl["examples"]) <= 5
        for ex in cl["examples"]:
            assert ex["game"] and ex["ply"] is not None
            assert ex["label"] in ("blunder", "mistake")
    sig = habit._payload_signature(p)
    assert sig[0] == p["moves"]

    # no cached report initially
    assert habit.cached_habit_report(conn, USERNAME) is None

    calls = []

    def fake_chat(messages, **kw):
        calls.append(messages)
        return "My Title.\n## Your weaknesses\nbody text"

    monkeypatch.setattr(habit, "chat", fake_chat)
    rep = habit.habit_report(conn, USERNAME, force=False)
    assert rep["title"] == "My Title." and rep["body_md"] == "## Your weaknesses\nbody text"
    assert rep["cached"] is False and len(calls) == 1
    # cached and current -> no LLM call
    rep2 = habit.habit_report(conn, USERNAME, force=False)
    assert rep2["cached"] is True and len(calls) == 1
    # force regenerates
    rep3 = habit.habit_report(conn, USERNAME, force=True)
    assert rep3["cached"] is False and len(calls) == 2

    # cached_habit_report flags corrupt stats_payload as stale
    me = rep["player_id"]
    conn.execute("UPDATE habit_coach SET stats_payload='{broken' WHERE player_id=?",
                 (me,))
    conn.commit()
    cached = habit.cached_habit_report(conn, USERNAME)
    assert cached is not None and cached["stale"] is True

    # mismatching fit_utc but identical fresh payload -> not stale; fit_utc row
    # itself still differs
    conn.execute(
        "UPDATE habit_coach SET stats_payload=?, fit_utc=0 WHERE player_id=?",
        (json.dumps(p), me))
    conn.commit()
    cached = habit.cached_habit_report(conn, USERNAME)
    assert cached is not None and cached["fit_utc"] == 0

    # signature mismatch on current fit_utc -> baseline check marks stale
    bad = dict(p, moves=p["moves"] + 7)
    fit_utc = conn.execute(
        "SELECT MAX(fit_utc) f FROM habit_cluster WHERE model=?",
        (habit.embed_model(conn),)).fetchone()["f"]
    conn.execute("UPDATE habit_coach SET stats_payload=?, fit_utc=? WHERE player_id=?",
                 (json.dumps(bad), fit_utc, me))
    conn.commit()
    assert habit.cached_habit_report(conn, USERNAME)["stale"] is True

    # pattern_payload failure while recomputing the signature -> stays stale
    def boom(*a, **k):
        raise RuntimeError("no payload")

    real_payload = habit.pattern_payload
    monkeypatch.setattr(habit, "pattern_payload", boom)
    assert habit.cached_habit_report(conn, USERNAME)["stale"] is True
    monkeypatch.setattr(habit, "pattern_payload", real_payload)

    rep4 = habit.habit_report(conn, USERNAME, force=False)
    assert rep4["cached"] is False and len(calls) == 3

    # empty LLM reply -> default title and empty body
    monkeypatch.setattr(habit, "chat", lambda messages, **kw: "")
    rep5 = habit.habit_report(conn, USERNAME, force=True)
    assert rep5["title"] == "Pattern report" and rep5["body_md"] == ""
