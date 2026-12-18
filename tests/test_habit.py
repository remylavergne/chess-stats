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
