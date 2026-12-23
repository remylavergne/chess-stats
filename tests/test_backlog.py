"""Backlog features: unseen-game tracking, week-over-week progress,
opening-line coach, auto-sync settings validation + the sync loop firing.
Reuses the stub-adapter fixture DB from test_api."""
import time

import pytest
from fastapi.testclient import TestClient

from chessstats.db import open_db

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    from chessstats.api import create_app
    db = tmp_path_factory.mktemp("backlog") / "bl.db"
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT)
    c = TestClient(app)
    from test_api import _wait_job
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


# ---------------------------------------------------------------- visits

def test_visit_roundtrip(client):
    c, _ = client
    gid = c.get("/games", params={"account": USERNAME, "limit": 2000}).json()[0]["id"]
    row = next(g for g in c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
               if g["id"] == gid)
    assert row["last_opened_utc"] is None

    r = c.post(f"/games/{gid}/visit", params={"account": USERNAME})
    assert r.status_code == 200
    t1 = next(g for g in c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
              if g["id"] == gid)["last_opened_utc"]
    assert t1 is not None and abs(t1 - time.time() * 1000) < 60_000

    # second visit keeps the FIRST timestamp (so "seen since" is stable)
    time.sleep(0.01)
    c.post(f"/games/{gid}/visit", params={"account": USERNAME})
    t2 = next(g for g in c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
              if g["id"] == gid)["last_opened_utc"]
    assert t2 == t1

    # visits are per account: another username still sees the game unseen
    assert "last_opened_utc" in row
    other = c.post(f"/games/{gid}/visit", params={"account": "nobody"})
    assert other.status_code == 404
    missing = c.post("/games/999999/visit", params={"account": USERNAME})
    assert missing.status_code == 404


def test_visits_isolated_per_account(client):
    c, db = client
    # a game USERNAME has never opened
    unseen = next(g["id"] for g in
                  c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
                  if g["last_opened_utc"] is None)
    conn = open_db(db)
    try:
        conn.execute("""INSERT OR IGNORE INTO account(source,username,added_utc)
                        SELECT source,'zz',? FROM account WHERE username=?""",
                     (int(time.time() * 1000), USERNAME))
        conn.execute("INSERT OR IGNORE INTO player(account_id,kind,name) "
                     "SELECT id,'self','zz' FROM account WHERE username='zz'")
        conn.commit()
    finally:
        conn.close()
    assert c.post(f"/games/{unseen}/visit", params={"account": "zz"}).status_code == 200
    rows = c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
    g = next(g for g in rows if g["id"] == unseen)
    assert g["last_opened_utc"] is None, "zz's visit leaked to USERNAME"


def test_visit_all_marks_every_game(client):
    c, _ = client
    rows = c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
    unseen = sum(1 for g in rows if g["last_opened_utc"] is None)
    assert unseen > 0, "fixture needs at least one unseen game"
    r = c.post("/games/visit-all", params={"account": USERNAME})
    assert r.status_code == 200
    assert r.json()["marked"] == unseen
    rows = c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
    assert all(g["last_opened_utc"] is not None for g in rows)
    # idempotent: nothing left to mark
    assert c.post("/games/visit-all", params={"account": USERNAME}).json()["marked"] == 0
    # unknown account → 404
    assert c.post("/games/visit-all", params={"account": "nobody"}).status_code == 404


# -------------------------------------------------------------- progress

def test_week_over_week_windows(client):
    c, _ = client
    p = c.get("/dashboard/progress", params={"account": USERNAME}).json()
    cur, prev, d = p["current"], p["previous"], p["delta"]
    assert cur is not None and cur["games"] >= 1
    assert cur["to_utc"] - cur["from_utc"] == 7 * 86_400_000
    assert prev["to_utc"] == cur["from_utc"]
    assert d["games"] == cur["games"] - prev["games"]
    if cur["accuracy"] is not None and prev["accuracy"] is not None:
        assert d["accuracy"] == round(cur["accuracy"] - prev["accuracy"], 1)
    # windows tile the newest games: the account's latest game is in current
    games = c.get("/games", params={"account": USERNAME, "limit": 2000}).json()
    latest = max(g["start_utc"] for g in games if g["start_utc"])
    assert cur["from_utc"] <= latest < cur["to_utc"]
    assert c.get("/dashboard/progress",
                 params={"account": "nobody"}).status_code == 404


# --------------------------------------------------------- opening coach

def test_opening_coach_shape(client):
    c, _ = client
    oc = c.get("/dashboard/opening-coach",
               params={"account": USERNAME, "min_games": 1}).json()
    assert oc["policy"] == "chesscom_like_v2" and oc["min_games"] == 1
    assert oc["lines"], "fixture games contain labeled errors"
    for ln in oc["lines"]:
        assert ln["games"] >= 1 and ln["wrong_games"] >= 1
        assert 0 < ln["wrong_pct"] <= 100.0
        rep = ln["repeat"]
        if rep is not None:
            assert rep["count"] >= 1
            assert len(rep["best_uci"]) in (4, 5)  # uci (+promotion)
            assert rep["ply"] >= 0 and rep["san"]
    # ranking invariant: most wrong games first
    counts = [ln["wrong_games"] for ln in oc["lines"]]
    assert counts == sorted(counts, reverse=True)
    # min_games filters lines out
    big = c.get("/dashboard/opening-coach",
                params={"account": USERNAME, "min_games": 10_000}).json()
    assert big["lines"] == []


def test_opening_coach_repeat_detail_and_library(client, monkeypatch):
    c, _ = client
    oc = c.get("/dashboard/opening-coach",
               params={"account": USERNAME, "min_games": 1}).json()
    reps = [ln["repeat"] for ln in oc["lines"] if ln["repeat"]]
    assert reps, "fixture should have at least one repeated first error"
    rep = reps[0]
    # detail fields for the visual board / overlay
    assert rep["before_fen"] and rep["label"] in ("blunder", "mistake")
    assert rep["example_game_id"] is not None and rep["example_game_id"] > 0
    assert rep["sequence"] and rep["sequence"][-1]["ply"] == rep["ply"]
    assert rep["sequence"][-1]["san"] == rep["san"]
    assert all(s["fen"] for s in rep["sequence"])

    # openings library lists every played opening, detail carries book + repeat
    ls = c.get("/openings", params={"account": USERNAME}).json()
    assert ls["count"] == len(ls["lines"]) and ls["lines"]
    line = ls["lines"][0]
    assert line["games"] >= 1 and 0 <= line["score_pct"] <= 100
    det = c.get("/openings/detail",
                params={"account": USERNAME, "eco": line["eco"],
                        "name": line["name"]}).json()
    assert det["eco"] == line["eco"] and det["games"] == line["games"]
    assert det["games_list"] and det["games_list"][0]["game_id"] > 0
    assert det["doc"]["note_md"] is None
    if det["book"]:
        assert det["book"]["start_fen"].startswith("rnbqkbnr")
        assert all(m["san"] and m["fen"] for m in det["book"]["moves"])

    # user documentation round-trips
    r = c.put("/openings/note", json={"account": USERNAME, "eco": line["eco"],
                                      "name": line["name"],
                                      "note_md": "  my notes  "})
    assert r.status_code == 200 and r.json()["note_md"] == "my notes"
    det2 = c.get("/openings/detail",
                 params={"account": USERNAME, "eco": line["eco"],
                         "name": line["name"]}).json()
    assert det2["doc"]["note_md"] == "my notes"
    assert det2["doc"]["note_updated_utc"]

    # unknown opening -> 404
    assert c.get("/openings/detail",
                 params={"account": USERNAME, "eco": "Z9",
                         "name": "nope"}).status_code == 404

    # LLM explanation is cached per opening; regenerate calls the model again
    calls: list[str] = []
    from chessstats import opening_library

    def fake_chat(messages, **kw):
        calls.append(kw.get("purpose") or "?")
        return "## What this opening is\n\nThe idea.\n\n## What to remember\n\n- one\n- two"

    monkeypatch.setattr(opening_library.report, "chat", fake_chat)
    body = {"account": USERNAME, "eco": line["eco"], "name": line["name"]}
    r1 = c.post("/openings/explain", json=body)
    assert r1.status_code == 200 and "What to remember" in r1.json()["body_md"]
    assert r1.json()["cached"] is False and calls == ["opening"]
    r2 = c.post("/openings/explain", json=body)
    assert r2.json()["cached"] is True and len(calls) == 1
    r3 = c.post("/openings/explain", json={**body, "regenerate": True})
    assert r3.json()["cached"] is False and len(calls) == 2


def test_opening_book_line_helpers():
    from chessstats import opening_library

    tl = opening_library._timeline("1. e4 d5 2. Nf3")
    assert [m["san"] for m in tl["moves"]] == ["e4", "d5", "Nf3"]
    assert tl["moves"][0]["fen"].startswith("rnbqkbnr/pppppppp/8")
    assert opening_library._pick_book_pgn(
        ["1. e4 d5", "1. e4 d5 2. Nf3"], ["e4", "d5", "Nf3"]
    ) == "1. e4 d5 2. Nf3"
    assert opening_library._numbered_san(
        [{"ply": 0, "san": "e4"}, {"ply": 1, "san": "d5"},
         {"ply": 2, "san": "Nf3"}]
    ) == "1. e4 d5 2. Nf3"
    assert opening_library._result_pov("white", "white") == "win"
    assert opening_library._result_pov("white", "black") == "loss"
    assert opening_library._result_pov("draw", "white") == "draw"


# -------------------------------------------------------------- autosync

def test_settings_autosync_validation(client):
    c, _ = client
    s = c.get("/settings").json()["settings"]
    assert s["auto_sync_enabled"] is False and s["auto_sync_interval_hours"] == 24.0

    bad = c.post("/settings", json={"settings": {"auto_sync_enabled": "yes"}})
    assert bad.status_code == 422
    bad = c.post("/settings", json={"settings": {"auto_sync_interval_hours": 0}})
    assert bad.status_code == 422

    ok = c.post("/settings", json={"settings": {
        "auto_sync_enabled": True, "auto_sync_interval_hours": 1}})
    assert ok.status_code == 200
    assert ok.json()["settings"]["auto_sync_enabled"] is True


def test_autosync_loop_fires_when_due(client):
    """Enabled + stale fetch anchor -> the poll creates an auto fetch job."""
    from chessstats.api import create_app
    _, db = client
    now = int(time.time() * 1000)
    conn = open_db(db)
    try:
        conn.execute("UPDATE job SET finished_utc=? WHERE kind='fetch' "
                     "AND status='complete'", (now - 2 * 3_600_000,))
        conn.commit()
    finally:
        conn.close()

    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     sync_poll_seconds=1.0)
    try:
        c = TestClient(app)   # startup: autosync thread runs with 1s poll
        deadline = time.time() + 10
        seen = None
        while time.time() < deadline and seen is None:
            conn = open_db(db)
            try:
                seen = conn.execute(
                    "SELECT id, params FROM job WHERE kind='fetch'"
                    " AND json_extract(params,'$.auto')=1").fetchone()
            finally:
                conn.close()
            if seen is None:
                time.sleep(0.5)
        assert seen is not None, "autosync loop never fired"
        assert USERNAME in seen["params"]

        # disable so the daemon thread stops touching the shared DB
        c.post("/settings", json={"settings": {"auto_sync_enabled": False}})
    finally:
        app = None  # daemon thread sees enabled=False on its next poll

def test_sync_status_summarizes_last_fetch(client):
    """/sync/status -> the games-page strip payload: newest fetch job wins."""
    c, _ = client
    deadline = time.time() + 30
    while True:                      # the autosync test's job may still run
        s = c.get("/sync/status").json()
        if s["status"] == "complete":
            break
        if time.time() > deadline:
            raise AssertionError(f"last fetch job stuck in {s['status']}")
        time.sleep(0.25)
    j = c.get(f"/jobs/{s['job_id']}").json()
    assert j["status"] == "complete" and j["kind"] == "fetch"
    assert s["synced_utc"] is not None and s["error"] is None
    # cursor now carries the ingest games_new for every fetch job
    assert isinstance(s["new_games"], int)

def test_sync_status_picks_newest_job(client):
    """A fresh /refresh must become the reported sync before older jobs."""
    c, _ = client
    before = c.get("/sync/status").json()["job_id"]
    r = c.post("/refresh", json={"username": USERNAME, "analyze": False})
    assert r.status_code == 200
    deadline = time.time() + 20
    while time.time() < deadline:
        s = c.get("/sync/status").json()
        if s["job_id"] > before and s["status"] == "complete":
            break
        time.sleep(0.25)
    else:
        raise AssertionError("sync/status never advanced to the new job")
    assert s["auto"] is False


# ------------------------------------------------- cascades + rating leakage

def test_cascades_shape(client):
    c, _ = client
    r = c.get("/dashboard/cascades", params={"account": USERNAME})
    assert r.status_code == 200
    t = r.json()
    assert t["policy"] == "chesscom_like_v2"
    # fixture labels errors, so both rates exist; ratio is their quotient
    assert t["error_moves"] >= 1 and t["clean_moves"] >= 1
    assert 0.0 <= t["after_error_rate"] <= 100.0
    assert 0.0 <= t["after_clean_rate"] <= 100.0
    assert t["ratio"] == round(t["after_error_rate"] / t["after_clean_rate"], 2)
    assert c.get("/dashboard/cascades",
                 params={"account": "nobody"}).status_code == 404


def test_rating_leakage_bands(client):
    c, db = client
    r = c.get("/dashboard/rating-leakage", params={"account": USERNAME})
    assert r.status_code == 200
    lk = r.json()
    assert lk["rated_games"] >= 1
    total = sum(b["games"] for b in lk["bands"])
    assert total == lk["rated_games"], "bands must partition rated games"
    for b in lk["bands"]:
        assert b["band"] in ("vs much stronger", "vs stronger", "even",
                             "vs weaker", "vs much weaker")
        assert 0.0 <= b["score_pct"] <= 100.0
        assert 0.0 <= b["expected_pct"] <= 100.0
        assert abs(b["delta"] - (b["score_pct"] - b["expected_pct"])) < 0.11
    # fixture games all carry ratings: the even band (or any) uses them
    conn = open_db(db)
    try:
        n_rated = conn.execute(
            """SELECT COUNT(*) FROM game g JOIN game_player gp ON gp.game_id=g.id
               JOIN player p ON p.id=gp.player_id
               JOIN account a ON a.id=p.account_id AND a.username=?
               WHERE gp.rating IS NOT NULL""", (USERNAME,)).fetchone()[0]
    finally:
        conn.close()
    assert lk["rated_games"] >= 1 and lk["rated_games"] <= n_rated


def test_progress_depth1_kpi(client):
    c, _ = client
    p = c.get("/dashboard/progress", params={"account": USERNAME}).json()
    cur = p["current"]
    assert "depth1_per_game" in cur
    assert cur["depth1_per_game"] is None or cur["depth1_per_game"] >= 0
    d = p["delta"]
    if cur["depth1_per_game"] is not None and p["previous"]["depth1_per_game"] is not None:
        assert d["depth1_per_game"] == round(
            cur["depth1_per_game"] - p["previous"]["depth1_per_game"], 1)


def test_stale_eval_run_labels_do_not_double_counts(client):
    """Re-analysis (new engine) keeps old move_label rows and flips
    analysis_state: policy-only joins would double every count. Every
    label-consuming metric filters to the game's COMPLETE eval_run."""
    c, db = client
    before = {
        "progress": c.get("/dashboard/progress", params={"account": USERNAME}).json(),
        "cascades": c.get("/dashboard/cascades", params={"account": USERNAME}).json(),
        "drills": c.get("/drills/stats", params={"account": USERNAME}).json(),
    }
    conn = open_db(db)
    try:
        g = conn.execute(
            """SELECT m.game_id AS gid, COUNT(*) AS n FROM move_label ml
               JOIN move m ON m.id=ml.move_id WHERE ml.policy_id=1
               GROUP BY m.game_id HAVING n >= 5 LIMIT 1""").fetchone()
        # simulate the planned SF re-run: new complete run + copied labels,
        # old run's labels stay in place (schema provenance, analysis.py)
        conn.execute(
            """INSERT INTO eval_run(id,provider,engine_name,params,params_hash,
                                    started_utc,finished_utc,status)
               VALUES(999,'stockfish','SF dup test','{}','dup-run',0,0,'complete')""")
        conn.execute(
            """INSERT OR IGNORE INTO move_label
               SELECT ml.move_id, 999, ml.policy_id, ml.label, ml.cp_loss,
                      ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_only_move,
                      ml.is_sac, ml.found_at_depth, ml.reason
               FROM move_label ml JOIN move m ON m.id=ml.move_id
               WHERE m.game_id=?""", (g["gid"],))
        conn.execute("UPDATE analysis_state SET eval_run_id=999 WHERE game_id=?",
                     (g["gid"],))
        conn.commit()
    finally:
        conn.close()
    after = {
        "progress": c.get("/dashboard/progress", params={"account": USERNAME}).json(),
        "cascades": c.get("/dashboard/cascades", params={"account": USERNAME}).json(),
        "drills": c.get("/drills/stats", params={"account": USERNAME}).json(),
    }
    for key in before:
        assert after[key] == before[key], (key, before[key], after[key])
    # the copied rows are still there — the FILTER is what saves the counts
    with open_db(db) as conn:
        n999 = conn.execute(
            "SELECT COUNT(*) c FROM move_label WHERE eval_run_id=999").fetchone()["c"]
        assert n999 >= 5


# ---------------------------------------------------------------- book

def test_opening_book_shape(client):
    c, db = client
    r = c.get("/dashboard/book", params={"account": USERNAME, "min_games": 1})
    assert r.status_code == 200
    b = r.json()
    assert b["policy"] == "chesscom_like_v2"
    assert b["horizon_ply"] == 16
    lines = b["lines"]
    assert lines, "fixture games carry labeled early errors"
    def check_invariants(b):
        for l in b["lines"]:
            assert l["games"] >= b["min_games"]
            assert l["color"] in ("white", "black")
            assert 0.0 <= l["compliance_pct"] <= 100.0
            start = 0 if l["color"] == "white" else 1
            plies = [m["ply"] for m in l["moves"]]
            assert plies == list(range(start, start + 2 * len(plies), 2)), l
            assert all(p < 16 for p in plies)
            assert l["fixes"] == sum(m["kind"] == "fix" for m in l["moves"])
            for m in l["moves"]:
                assert m["san"] and m["rec_san"]
                assert m["kind"] in ("book", "fix")
                assert 0 <= m["follows"] <= m["played"] <= m["of"]
                if m["kind"] == "fix":
                    assert m["rec_san"] != m["san"]
                    assert m["all_of"] >= 2   # FIX_MIN_VISITS gate (cross-opening)
                    assert m["all_err"] >= m["all_of"] * 0.5
                    assert m["all_of"] >= m["played"]  # global modal count >= line-local
        comp = lambda ls: [(l["compliance_pct"] if l["compliance_pct"] is not None else 101.0) for l in ls]
        fix_ls = [l for l in b["lines"] if l["fixes"]]
        norm_ls = [l for l in b["lines"] if not l["fixes"]]
        assert [id(l) for l in b["lines"] if l["fixes"]] == \
            [id(l) for l in b["lines"][:len(fix_ls)]]     # fix lines come first
        assert comp(fix_ls) == sorted(comp(fix_ls))       # worst-comp within each
        assert comp(norm_ls) == sorted(comp(norm_ls))
    check_invariants(b)
    # fixture's labeled early errors all sit on positions reached once ->
    # the FIX_MIN_VISITS gate means zero fixes...
    assert not any(m["kind"] == "fix" for l in lines for m in l["moves"])
    # ...until a REPEATED position has its modal move erroring: force that
    # (last test in file; module fixture, isolated db)
    conn = open_db(db)
    try:
        tgt = conn.execute(
            """SELECT m.played_position_id AS pos, m.uci AS uci, COUNT(*) AS n
               FROM move m
               JOIN game_player gp ON gp.game_id=m.game_id AND gp.color =
                    (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
               JOIN player p ON p.id=gp.player_id AND p.kind='self'
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=1
               WHERE m.ply<16
                 AND json_extract(ml.reason,'$.engine_best_uci') NOT NULL
                 AND json_extract(ml.reason,'$.engine_best_uci') != m.uci
               GROUP BY pos, m.uci HAVING n >= 2 LIMIT 1""").fetchone()
        assert tgt, "stub games repeat a position where the engine disagreed"
        conn.execute(
            """UPDATE move_label SET label='blunder'
               WHERE policy_id=1 AND move_id IN
                 (SELECT m.id FROM move m
                  WHERE m.played_position_id=? AND m.uci=?)""",
            (tgt["pos"], tgt["uci"]))
        conn.commit()
    finally:
        conn.close()
    b2 = c.get("/dashboard/book", params={"account": USERNAME, "min_games": 1}).json()
    check_invariants(b2)
    fixes = [m for l in b2["lines"] for m in l["moves"] if m["kind"] == "fix"]
    assert fixes, "repeated modal blunder must flip to a fix"
    # cross-opening gate: fixes may surface even in lines visited once here
    assert all(m["all_of"] >= 2 and m["all_err"] >= m["all_of"] * 0.5 for m in fixes)
    # min_games threshold only ever filters lines in
    two = c.get("/dashboard/book", params={"account": USERNAME,
               "min_games": 2}).json()["lines"]
    assert len(two) <= len(lines) and all(l["games"] >= 2 for l in two)
    # huge threshold excludes everything
    assert c.get("/dashboard/book", params={"account": USERNAME,
               "min_games": 10_000}).json()["lines"] == []
    assert c.get("/dashboard/book", params={"account": "nobody"}).status_code == 404

# ------------------------------------------------- book ply-majority tie rule

def _book_db(db_path, normal_n: int):
    """Minimal DB: one D02 'white' line; ply 0..6 heads are unanimous, ply 8
    has two positions reached by different games — a normal head visited
    normal_n times (inserted FIRST) and a cross-opening FIX position visited
    exactly twice (both games blunder the modal move)."""
    from chessstats.db import open_db
    conn = open_db(db_path)
    now = int(time.time() * 1000)
    conn.execute("INSERT INTO account(id,source,username,added_utc) VALUES(1,'test','acct',?)", (now,))
    conn.execute("INSERT INTO player(id,name,kind,account_id) VALUES(1,'me','self',1)")
    conn.execute("INSERT INTO eval_run(id,provider,params,params_hash,started_utc,status)"
                 "VALUES(1,'stockfish','{}','h',?,'complete')", (now,))
    conn.execute("INSERT INTO label_policy(id,name,definition,definition_hash,created_utc)"
                 "VALUES(1,'chesscom_like_v2','{}','h',?)", (now,))
    # positions: 1=start; every ply its own (unique index move(game_id,ply) aside)
    pids = list(range(1, 7))            # ply0..8 my move positions, +6 = after-ply8 not needed
    for pid in pids + [p + 100 for p in pids]:   # next_position targets
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     "VALUES(?,?,?,0,32)", (pid, f"fen{pid}", pid))

    mid = 0
    def add_move(gid, ply, uci, san, pos):
        nonlocal mid
        mid += 1
        conn.execute(
            "INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,to_sq,"
            "played_position_id,next_position_id) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (mid, gid, ply, san, uci, "p", "a1", "b1", pos, pos + 100))
        return mid

    for g in range(1, normal_n + 3):
        conn.execute("INSERT INTO game(id,source,source_game_id,rules,time_class,start_utc,result)"
                     "VALUES(?,'test',?,'chess','rapid',?,'white')", (g, f"g{g}", now))
        conn.execute("INSERT INTO game_player(game_id,player_id,color,rating) VALUES(?,1,'white',1500)", (g,))
        conn.execute("INSERT INTO opening(game_id,eco,name) VALUES(?,'D02','Test Line')", (g,))
        conn.execute("INSERT INTO analysis_state(game_id,eval_run_id,status,plies_done,updated_utc)"
                     "VALUES(?,1,'complete',9,?)", (g, now))
        for ply, uci, san in [(0, "e2e4", "e4"), (2, "g1f3", "Nf3"),
                              (4, "d2d4", "d4"), (6, "b1c3", "Nc3")]:
            add_move(g, ply, uci, san, ply // 2 + 1)
        if g <= normal_n:                       # normal ply-8 head inserted FIRST
            add_move(g, 8, "a1b1", "Rb1", 5)
        else:                                    # cross-opening fix position
            m = add_move(g, 8, "d1d3", "Qd3", 6)
            conn.execute("INSERT INTO move_label(move_id,eval_run_id,policy_id,label,cp_loss,"
                         "wc_before,wc_after,wc_loss,reason) "
                         "VALUES(?,1,1,'blunder',300,0.9,0.2,0.7,"
                         "'{\"engine_best_uci\":\"a1a2\",\"engine_best_san\":\"Ra2\"}')", (m,))
    return conn


def test_book_ply_tie_prefers_fix_but_not_over_majority(tmp_path):
    from chessstats.book import book

    tie = book(_book_db(tmp_path / "tie", normal_n=2), "acct", min_games=3)
    assert len(tie["lines"]) == 1
    head8 = {m["ply"]: m for m in tie["lines"][0]["moves"]}[8]
    assert head8["kind"] == "fix" and head8["san"] == "Qd3"   # of=2 ties, fix wins
    assert head8["rec_san"] == "Ra2"

    maj = book(_book_db(tmp_path / "maj", normal_n=5), "acct", min_games=3)
    head8 = {m["ply"]: m for m in maj["lines"][0]["moves"]}[8]
    assert head8["kind"] == "book" and head8["san"] == "Rb1"  # of=5 majority kept
    assert maj["lines"][0]["fixes"] == 0                      # fix not in the line


def test_book_filters_and_empty_bucket_line(tmp_path):
    from chessstats.db import open_db
    from chessstats.book import book
    conn = open_db(tmp_path / "bfilters.db")
    now = int(time.time() * 1000)
    conn.execute("INSERT INTO account(id,source,username,added_utc)"
                 " VALUES (1,'test','acct',?)", (now,))
    conn.execute("INSERT INTO player(id,name,kind,account_id)"
                 " VALUES (1,'me','self',1)")
    conn.execute("INSERT INTO label_policy(id,name,definition,definition_hash,"
                 "created_utc) VALUES (1,'chesscom_like_v2','{}','h',?)", (now,))
    for pid in (1, 2, 3):
        conn.execute("INSERT INTO position(id,fen,hash64,is_start,piece_count)"
                     " VALUES (?,?,?,0,32)", (pid, f"fen{pid}", pid))
    mid = 0

    def add_game(gid, eco, name, tclass, start):
        nonlocal mid
        conn.execute("INSERT INTO game(id,source,source_game_id,rules,"
                     "time_class,start_utc,result) VALUES (?,'test',?,"
                     "'chess',?,?,'white')", (gid, f"g{gid}", tclass, start))
        conn.execute("INSERT INTO game_player(game_id,player_id,color,rating)"
                     " VALUES (?,1,'white',1500)", (gid,))
        conn.execute("INSERT INTO opening(game_id,eco,name) VALUES (?,?,?)",
                     (gid, eco, name))

    def add_move(gid, ply, pos):
        nonlocal mid
        mid += 1
        conn.execute("INSERT INTO move(id,game_id,ply,san,uci,piece,from_sq,"
                     "to_sq,played_position_id,next_position_id) VALUES "
                     "(?,?,?,'e4','e2e4','p','e2','e4',?,2)",
                     (mid, gid, ply, pos))

    # D02: 3 rapid recent games + 1 old blitz game, moves at ply 0 and 2
    for i, (tc, start) in enumerate((("rapid", now), ("rapid", now),
                                     ("rapid", now), ("blitz", now - 60 * 86400000))):
        gid = 1 + i
        add_game(gid, "D02", "Line", tc, start)
        add_move(gid, 0, 1)
        add_move(gid, 2, 1)
    # D03: 3 games with a bucket only at ply 2 -> empty contiguous entries
    for i in range(3):
        gid = 10 + i
        add_game(gid, "D03", "NoPly0", "rapid", now)
        add_move(gid, 2, 3)
    conn.commit()
    filtered = book(conn, "acct", min_games=3, time_class="rapid", months=1)
    assert [ln["eco"] for ln in filtered["lines"]] == ["D02"]
    assert filtered["lines"][0]["games"] == 3
    assert book(conn, "acct", min_games=3, time_class="blitz")["lines"] == []
    assert book(conn, "acct", min_games=3, months=0, time_class="all"
                )["lines"][0]["eco"] == "D02"
    conn.close()


def test_opening_library_unparseable_and_failing_lines(monkeypatch):
    from chessstats import opening_library as ol
    assert ol._book_sans("") == []
    assert ol._book_sans("not a pgn") == []
    assert ol._timeline("not a pgn")["moves"] == []

    assert ol._pick_book_pgn(["1. e4 d5"], ["e4", "c5"]) == "1. e4 d5"
    assert ol._result_pov(None, "white") is None
    assert ol._result_pov("white", None) is None

    class FakeBoard:
        def san(self, mv):
            raise ValueError("bad move")
    class FakeGame:
        errors = []
        def board(self):
            return FakeBoard()
        def mainline_moves(self):
            return [object()]
    monkeypatch.setattr(ol.chess.pgn, "read_game", lambda *a: FakeGame())
    assert ol._book_sans("1. e4") == []
    assert ol._timeline("1. e4")["moves"] == []
