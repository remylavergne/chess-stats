"""Coach report: payload assembly is pure SQL; the LLM call is stubbed.
One live test against the configured local model (skipped if the server is
down) proves the OpenAI-compat client works end to end."""
import json
import urllib.request

import pytest

from chessstats import llm_config, report
from chessstats.db import open_db

from test_api import USERNAME, StubAdapter, FAST_STANDARD, FAST_BRILLIANT, _wait_job


def _llm_up() -> bool:
    try:
        with urllib.request.urlopen(llm_config.env_defaults()["llm_url"] + "/models", timeout=2):
            return True
    except Exception:
        return False


needs_llm = pytest.mark.skipif(not _llm_up(), reason="llm server not reachable")


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    db = tmp_path_factory.mktemp("report") / "rep.db"
    from chessstats.api import create_app
    app = create_app(db, adapter_factory=StubAdapter,
                     standard_params=FAST_STANDARD,
                     brilliant_params=FAST_BRILLIANT,
                     fit_habits=False)
    c = TestClient(app)
    r = c.post("/refresh", json={"username": USERNAME, "analyze": True})
    job = _wait_job(c, r.json()["job_id"])
    assert job["status"] == "complete", job["error"]
    return c, db


from fastapi.testclient import TestClient  # noqa: E402


def test_build_payload_shapes(client):
    _, db = client
    conn = open_db(db)
    # seed one drill day inside the window (today): 4 graded, 3 hits,
    # 30 s of solve time over 3 solves
    import datetime
    today = datetime.date.today().isoformat()
    conn.execute(
        """INSERT INTO drill_day(day, drills, hits, solve_ms, solve_n)
           VALUES(?,?,?,30000,3)
           ON CONFLICT(day) DO UPDATE SET drills=drills+excluded.drills,
             hits=hits+excluded.hits, solve_ms=solve_ms+excluded.solve_ms,
             solve_n=solve_n+excluded.solve_n""", (today, 4, 3))
    conn.commit()
    p = report.build_payload(conn, USERNAME, "chesscom_like_v2", days=36500)
    assert p["window"] and p["window"]["games"] > 0
    assert sum(p["window"]["wdl"].values()) == p["window"]["games"]
    assert 0 <= p["window"]["accuracy"] <= 100
    assert p["all_time"]["games"] == p["window"]["games"]
    # worst patterns sorted worst-first; big_rate descending
    rates = [w["big_rate"] for w in p["worst_patterns"]]
    assert rates == sorted(rates, reverse=True)
    for w in p["worst_patterns"]:
        if w["example"]:
            assert len(w["example"]["fen"].split("/")) == 8
    # window evidence: worst self blunders/mistakes with engine alternative
    assert p["window_blunders"]
    for b in p["window_blunders"]:
        assert b["label"] in ("blunder", "mistake")
        assert 0 <= b["wc_loss_pct"] <= 100
    # drills block: window aggregates + previous-window delta + streak
    d = p["drills"]
    assert d["drills"] == 4 and d["hits"] == 3
    assert d["hit_rate_pct"] == 75.0
    assert d["avg_solve_ms"] == 10000
    assert d["days_active"] == 1
    assert d["prev"]["drills"] == 0
    assert d["streak_now"] >= 1
    conn.close()


def test_generate_stores_and_serves(client, monkeypatch):
    c, _ = client
    monkeypatch.setattr(report, "chat", lambda msgs, **kw:
                        "Tactics cost games.\n## Form\nyou played 3 games. FAKE-NUMBER")
    r = c.post("/report", json={"account": USERNAME, "days": 36500})
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["title"] == "Tactics cost games."
    assert rep["report_md"].startswith("## Form")
    # stats_payload is audit-grade: stored with the prose
    got = c.get("/report/latest").json()
    assert got["id"] == rep["id"] and got["report_md"] == rep["report_md"]
    assert got["title"] == "Tactics cost games."
    payload = json.loads(
        _row(client[1], "SELECT stats_payload FROM coach_report WHERE id=?", rep["id"]))
    assert payload["window"]["games"] > 0
    # D-19: the model only saw stats, and its output is kept verbatim
    assert "FAKE-NUMBER" in got["report_md"]


def _row(db, q, *args):
    conn = open_db(db)
    try:
        return conn.execute(q, args).fetchone()[0]
    finally:
        conn.close()


def test_history_dedupes_regenerated_periods(client):
    c, db = client
    conn = open_db(db)
    try:
        row = conn.execute(
            "SELECT * FROM coach_report ORDER BY id DESC LIMIT 1").fetchone()
        assert row is not None
        # regenerated a moment later: same calendar end day and window span,
        # bounds shifted by a couple of seconds
        shift = 2000
        cur = conn.execute(
            "INSERT INTO coach_report(period_start_utc, period_end_utc, model,"
            " title, stats_payload, report_md, lang, player_id, created_utc)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (row["period_start_utc"] + shift, row["period_end_utc"] + shift,
             "dup-model", "DUP TITLE", row["stats_payload"], "DUP MD",
             row["lang"], row["player_id"], row["created_utc"] + 1))
        dup_id = cur.lastrowid
        conn.commit()
    finally:
        conn.close()
    hist = c.get("/report/history", params={"account": USERNAME}).json()
    days = [(h["period_end_utc"] // 86_400_000,
             h["period_end_utc"] - h["period_start_utc"]) for h in hist]
    assert len(days) == len(set(days))
    # newest report of the period wins (the duplicate just inserted)
    assert hist[0]["id"] == dup_id and hist[0]["title"] == "DUP TITLE"


def test_report_no_games_404(client, monkeypatch):
    c, _ = client
    monkeypatch.setattr(report, "chat", lambda msgs, **kw: "x")
    assert c.post("/report", json={"account": "nobody"}).status_code == 404
    # LLM unreachable -> 502, never a crashed job
    def boom(*a, **k):
        raise OSError("connection refused")
    monkeypatch.setattr(report, "chat", boom)
    r = c.post("/report", json={"account": USERNAME, "days": 36500})
    assert r.status_code == 502


@needs_llm
def test_live_report(client):
    c, _ = client
    r = c.post("/report", json={"account": USERNAME, "days": 36500})
    assert r.status_code == 200, r.text
    md = r.json()["report_md"]
    assert len(md) > 200 and "#" in md


class _FakeResp:
    def __init__(self, payload):
        self._payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return json.dumps(self._payload).encode()


def _chat_reply(content, finish="stop", reasoning=""):
    return {"choices": [{"message": {"content": content,
                                     "reasoning_content": reasoning},
                         "finish_reason": finish}]}


def test_chat_retries_once_when_reasoning_exhausts_budget(monkeypatch):
    """A reasoning model can spend the whole max_tokens on chain-of-thought
    and return empty content with finish_reason=length (DeepSeek did this
    with 1600/2600 on moment prompts). chat() escalates the budget (up to
    two doublings) instead of returning "" (which the coach cached as an
    empty explanation)."""
    seen = []
    replies = [
        _chat_reply("", finish="length", reasoning="thinking..."),
        _chat_reply("a5 misses the fork\n\nbody", finish="stop"),
    ]

    def fake_urlopen(req, timeout=None):
        seen.append(json.loads(req.data))
        return _FakeResp(replies.pop(0))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    out = report.chat([{"role": "user", "content": "x"}],
                      url="http://stub/v1", model="m", max_tokens=1600)
    assert out == "a5 misses the fork\n\nbody"
    assert [b["max_tokens"] for b in seen] == [1600, 3200]


def test_chat_raises_when_reply_stays_empty(monkeypatch):
    seen = []

    def fake_urlopen(req, timeout=None):
        seen.append(json.loads(req.data))
        return _FakeResp(_chat_reply("", finish="length", reasoning="..."))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(RuntimeError, match="returned no text.*finish_reason=length"):
        report.chat([{"role": "user", "content": "x"}],
                    url="http://stub/v1", model="m", max_tokens=1600)
    assert [b["max_tokens"] for b in seen] == [1600, 3200, 6400, 12800]
    # from a 2600-token base the last attempt gets 20800 (cap raised from
    # 16384 — one DeepSeek prompt exhausted 16384 reasoning tokens)
    seen.clear()
    with pytest.raises(RuntimeError, match="returned no text"):
        report.chat([{"role": "user", "content": "x"}],
                    url="http://stub/v1", model="m", max_tokens=2600)
    assert [b["max_tokens"] for b in seen] == [2600, 5200, 10400, 20800]
    # a non-length empty reply is an error too, without retrying
    seen.clear()
    monkeypatch.setattr(report.urllib.request, "urlopen",
                        lambda req, timeout=None: _FakeResp(
                            _chat_reply("   ", finish="stop")))
    with pytest.raises(RuntimeError, match="returned no text"):
        report.chat([{"role": "user", "content": "x"}],
                    url="http://stub/v1", model="m", max_tokens=1600)


def test_chat_escalates_when_partial_reply_hits_length(monkeypatch):
    """A reasoning model can also return a non-empty tail cut mid-sentence
    with finish_reason="length" (game 718 ply 43: "... Avant chaque" cached
    as the explanation). It must be retried with a bigger budget, never
    returned as a complete answer."""
    seen = []
    replies = [
        _chat_reply("Le moment est tactique … Avant chaque", finish="length"),
        _chat_reply("Le moment est tactique.\n\nTexte complet.", finish="stop"),
    ]

    def fake_urlopen(req, timeout=None):
        seen.append(json.loads(req.data))
        return _FakeResp(replies.pop(0))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    out = report.chat([{"role": "user", "content": "x"}],
                      url="http://stub/v1", model="m", max_tokens=1600)
    assert out == "Le moment est tactique.\n\nTexte complet."
    assert [b["max_tokens"] for b in seen] == [1600, 3200]


def test_chat_raises_when_reply_stays_truncated(monkeypatch):
    seen = []

    def fake_urlopen(req, timeout=None):
        seen.append(json.loads(req.data))
        return _FakeResp(_chat_reply("half sentence", finish="length"))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(RuntimeError,
                       match="output was truncated.*finish_reason=length"):
        report.chat([{"role": "user", "content": "x"}],
                    url="http://stub/v1", model="m", max_tokens=1600)
    assert [b["max_tokens"] for b in seen] == [1600, 3200, 6400, 12800]


def test_chat_ollama_done_reason_length_with_content_escalates(
        tmp_path, monkeypatch):
    conn = _report_db(tmp_path)
    settings = json.dumps({
        "api_format": "ollama", "llm_url": "http://stub/", "llm_model": "m",
        "temperature": 0.2, "timeout": 5, "max_tokens": 1000})
    conn.execute("INSERT INTO app_config(id,settings) VALUES(1,?)",
                 (settings,))
    conn.commit()
    seen = []
    replies = [
        {"message": {"content": "moitié de phrase"}, "done_reason": "length"},
        {"message": {"content": "phrase complète."}, "done_reason": "stop"},
    ]

    def fake_urlopen(req, timeout=None):
        body = json.loads(req.data)
        seen.append(body)
        return _FakeResp(replies.pop(0))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    out = report.chat([{"role": "user", "content": "x"}], conn=conn,
                      self_player_id=1)
    assert out == "phrase complète."
    assert [b["options"]["num_predict"] for b in seen] == [1000, 2000]


def test_generate_moments_continues_past_one_failure(monkeypatch):
    """One moment failing on the LLM (reasoning model exhausts its budget)
    must not starve the other moments of the same game: the loop continues,
    and the error at the end lists the failed plies (game 2783: ply 46 blew
    the budget and plies 50/70 were never attempted)."""
    from chessstats import coach
    calls = []
    monkeypatch.setattr(coach, "resolve_run", lambda conn, gid, pol: (1, 1))
    monkeypatch.setattr(coach, "moments_to_narrate",
                        lambda conn, gid, pol, run: [
                            {"ply": 14, "kind": "blunder"},
                            {"ply": 46, "kind": "missed_win"},
                            {"ply": 70, "kind": "blunder"}])

    def fake_moment(conn, gid, ply, kind, policy="x", force=False, merged=None):
        calls.append(ply)
        if ply == 46:
            raise RuntimeError(
                "the model returned no text (finish_reason=length)")
        return {"ply": ply}

    monkeypatch.setattr(coach, "generate_moment", fake_moment)
    seen = []
    with pytest.raises(RuntimeError,
                       match=r"1 of 3 moments failed.*ply 46.*finish_reason=length"):
        coach.generate_moments(
            None, 2783, progress_cb=lambda d, t, p: seen.append((d, t, p)))
    assert calls == [14, 46, 70]
    assert seen == [(1, 3, 14), (2, 3, 46), (3, 3, 70)]

def _report_db(tmp_path):
    """Minimal database with one self session (no games needed for the
    helper/generate tests that stub build_payload)."""
    conn = open_db(tmp_path / "report.db")
    conn.execute(
        "INSERT INTO player(id,name,kind) VALUES(1,'me','self')")
    conn.execute(
        "INSERT INTO account(id,source,username,self_player_id,added_utc)"
        " VALUES(1,'chesscom','me',1,0)")
    conn.execute("UPDATE player SET account_id=1 WHERE id=1")
    conn.commit()
    return conn


def test_chat_ollama_config_auth_and_usage_logging(tmp_path, monkeypatch):
    conn = _report_db(tmp_path)
    settings = json.dumps({
        "api_format": "ollama", "llm_url": "http://stub/v1/",
        "api_key": "sekret", "llm_model": "m", "temperature": 0.2,
        "timeout": 5, "max_tokens": 123})
    conn.execute("INSERT INTO app_config(id,settings) VALUES(1,?)",
                 (settings,))
    conn.commit()
    seen = []

    def fake_urlopen(req, timeout=None):
        body = json.loads(req.data)
        seen.append((req, body, timeout))
        return _FakeResp({
            "message": {"content": "bonjour"},
            "done_reason": "stop",
            "prompt_eval_count": 10,
            "eval_count": 4})

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    out = report.chat([{"role": "user", "content": "x"}], conn=conn,
                      self_player_id=1, purpose="report")
    assert out == "bonjour"
    req, body, timeout = seen[0]
    assert req.full_url == "http://stub/api/chat"
    assert req.get_header("Authorization") == "Bearer sekret"
    assert body == {
        "model": "m",
        "messages": [{"role": "user", "content": "x"}],
        "stream": False,
        "options": {"temperature": 0.2, "num_predict": 123}}
    assert timeout == 5
    row = conn.execute(
        "SELECT purpose, model, self_player_id, prompt_tokens,"
        " completion_tokens FROM llm_usage").fetchone()
    assert dict(row) == {
        "purpose": "report", "model": "m", "self_player_id": 1,
        "prompt_tokens": 10, "completion_tokens": 4}


def test_chat_usage_logging_failure_never_breaks_completion(
        tmp_path, monkeypatch):
    conn = _report_db(tmp_path)
    monkeypatch.setattr(
        report.llm_usage, "record",
        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db locked")))
    monkeypatch.setattr(
        report.urllib.request, "urlopen",
        lambda req, timeout=None: _FakeResp({
            "choices": [{"message": {"content": "hi"},
                         "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 2}}))
    out = report.chat([{"role": "user", "content": "x"}], conn=conn,
                      url="http://stub/v1", model="m")
    assert out == "hi"


def test_payload_helpers_tolerate_missing_and_bad_data():
    assert report._extract_focus(None) is None
    assert report._extract_focus("no section here") is None
    assert report._extract_focus(
        "## Training Focus for this period\n\nDo A\nDo B") == "Do A\nDo B"
    assert report._extract_focus(
        "## TL;DR\nx\n## training focus\nDo C\n## Form\ny") == "Do C"
    assert report._extract_focus("## Training focus\n\n## Form") is None
    assert report._payload_blunders(None) == []
    assert report._payload_blunders("{bad") == []
    assert report._payload_blunders(
        json.dumps({"window_blunders": "nope"})) == []
    blunders = [{"game": 1}]
    assert report._payload_blunders(
        json.dumps({"window_blunders": blunders})) == blunders
    defaults = {"games": None, "win_rate": None, "rating": None,
                "accuracy": None, "blunders": None}
    assert report._report_metrics(None) == defaults
    assert report._report_metrics("{bad") == defaults
    assert report._report_metrics(json.dumps({"window": None})) == defaults
    assert report._report_metrics(json.dumps({
        "window": {"games": 4, "rating": 1500, "accuracy": 80.5,
                   "wdl": {"win": 2, "draw": 1, "loss": 1}},
        "window_blunders": [{"game": 1}, {"game": 2}]})) == {
        "games": 4, "win_rate": 50, "rating": 1500,
        "accuracy": 80.5, "blunders": 2}


def test_latest_report_and_history_without_account(tmp_path):
    conn = _report_db(tmp_path)
    payload = json.dumps({
        "window": {"games": 2, "rating": 1200, "accuracy": 77.7,
                   "wdl": {"win": 1, "draw": 0, "loss": 1}},
        "window_blunders": [{"game": 1}]})
    md = "Title\n## Training focus\nPractice forks\n## Form\nbody"
    ins = ("INSERT INTO coach_report(id,period_start_utc,period_end_utc,"
           "model,title,stats_payload,report_md,lang,player_id,created_utc)"
           " VALUES(?,?,?,?,?,?,?,?,?,?)")
    # two reports for the same period: newer (player_id NULL) wins
    conn.execute(ins, (1, 0, 86_400_000, "m", "OLD", payload, md,
                       "en", 1, 1))
    conn.execute(ins, (2, 2000, 86_400_000 + 2000, "m", "NEW", payload,
                       md, "en", None, 2))
    conn.execute(ins, (3, 86_400_000, 2 * 86_400_000, "m", "NEXT",
                       payload, md, "en", 1, 3))
    # French report is not in the effective language
    conn.execute(ins, (4, 2 * 86_400_000, 3 * 86_400_000, "m", "FR",
                       payload, md, "fr", 1, 4))
    conn.commit()

    latest = report.latest_report(conn)
    assert latest["id"] == 3 and latest["title"] == "NEXT"
    assert latest["top_blunders"] == [{"game": 1}]

    hist = report.history(conn)
    assert [h["id"] for h in hist] == [3, 2]
    newest = hist[1]
    assert newest["title"] == "NEW"
    assert newest["games"] == 2 and newest["win_rate"] == 50
    assert newest["rating"] == 1200 and newest["accuracy"] == 77.7
    assert newest["blunders"] == 1
    assert newest["focus"] == "Practice forks"
    assert newest["top_blunders"] == [{"game": 1}]

    # account scoping hides other sessions' rows but keeps NULL legacy rows
    scoped = report.history(conn, "me")
    assert {h["id"] for h in scoped} == {3, 2}


def test_generate_report_errors_and_previous_focus(tmp_path, monkeypatch):
    conn = _report_db(tmp_path)
    monkeypatch.setattr(report, "build_payload",
                        lambda *a, **k: {"window": None})
    called = []
    monkeypatch.setattr(report, "chat",
                        lambda *a, **k: called.append(1) or "x")
    with pytest.raises(LookupError, match="no games"):
        report.generate_report(conn, "me", "pol", days=7)
    assert called == []

    payload = {"window": {"games": 1},
               "generated_utc": 1_700_000_000_000, "account": "me"}
    monkeypatch.setattr(report, "build_payload", lambda *a, **k: payload)
    monkeypatch.setattr(
        report, "latest_report",
        lambda conn, account=None: {"report_md":
                                    "## Training focus\nWork on forks"})
    seen = []

    def fake_chat(msgs, **kw):
        seen.append((msgs, kw))
        return "Verdict\n## Form\nbody"

    monkeypatch.setattr(report, "chat", fake_chat)
    res = report.generate_report(conn, "me", "pol", days=7)
    assert res["title"] == "Verdict"
    assert res["report_md"] == "## Form\nbody"
    user = json.loads(seen[0][0][1]["content"])
    assert user["previous_focus"] == "Work on forks"
    assert seen[0][1]["purpose"] == "report"
    assert seen[0][1]["max_tokens"] == 3400
    row = conn.execute(
        "SELECT title, report_md, lang, player_id FROM coach_report"
        " WHERE id=?", (res["id"],)).fetchone()
    assert dict(row) == {"title": "Verdict", "report_md": "## Form\nbody",
                         "lang": "en", "player_id": 1}

    # empty model output is an error, not a stored blank report
    monkeypatch.setattr(report, "latest_report", lambda *a, **k: None)
    monkeypatch.setattr(report, "chat", lambda *a, **k: "   \n")
    with pytest.raises(RuntimeError, match="empty report"):
        report.generate_report(conn, "me", "pol")


def test_window_blunders_tolerates_bad_reason_json(client):
    """A malformed stored reason JSON must not break the evidence list."""
    _, db = client
    from chessstats.stats import _self_player
    conn = open_db(db)
    try:
        me = _self_player(conn, USERNAME)
        row = conn.execute(
            """SELECT ml.move_id, ml.eval_run_id, ml.policy_id, ml.reason,
                      m.ply, m.game_id
               FROM move_label ml JOIN move m ON m.id=ml.move_id
               JOIN game_player gp ON gp.game_id=m.game_id AND gp.color =
                 CASE WHEN m.ply%2=0 THEN 'white' ELSE 'black' END
               WHERE gp.player_id=? AND ml.label IN ('blunder','mistake')
               LIMIT 1""", (me,)).fetchone()
        assert row is not None
        conn.execute(
            "UPDATE move_label SET reason=? WHERE move_id=? AND"
            " eval_run_id=? AND policy_id=?",
            ("{not json", row["move_id"], row["eval_run_id"],
             row["policy_id"]))
        conn.commit()
        bl = report._window_blunders(
            conn, USERNAME, "chesscom_like_v2", 0, 10**14, limit=1000)
        match = [b for b in bl if b["game"] == row["game_id"]
                 and b["ply"] == row["ply"]]
        assert match and match[0]["engine_best_san"] is None
    finally:
        conn.execute(
            "UPDATE move_label SET reason=? WHERE move_id=? AND"
            " eval_run_id=? AND policy_id=?",
            (row["reason"], row["move_id"], row["eval_run_id"],
             row["policy_id"]))
        conn.commit()
        conn.close()
