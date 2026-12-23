"""LLM token usage log + runtime cost estimation.

Token counts come from the provider response (OpenAI-compatible `usage`
block or Ollama native counters); costs are computed at read time from the
recorded counts and the current price table, so editing a price re-values
every past call immediately.
"""
import datetime
import json

import pytest
from fastapi.testclient import TestClient

from chessstats import llm_usage, report
from chessstats.api import create_app
from chessstats.db import open_db


class _Resp:
    def __init__(self, payload):
        self._raw = json.dumps(payload).encode()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self._raw


def _ms(y, mo, d, h, mi=0):
    return int(datetime.datetime(y, mo, d, h, mi,
                                 tzinfo=datetime.timezone.utc).timestamp() * 1000)


def _usage(prompt=1000, completion=200, hit=0, reasoning=0):
    return {"prompt_tokens": prompt, "completion_tokens": completion,
            "total_tokens": prompt + completion,
            "prompt_cache_hit_tokens": hit,
            "prompt_cache_miss_tokens": prompt - hit,
            "completion_tokens_details": {"reasoning_tokens": reasoning}}


def _reply(content="ok", finish="stop", usage=None):
    d = {"choices": [{"message": {"content": content}, "finish_reason": finish}]}
    if usage is not None:
        d["usage"] = usage
    return d


def test_usage_from_response_openai_and_ollama():
    u = llm_usage.usage_from_response(_reply(usage=_usage(
        prompt=1200, completion=300, hit=1000, reasoning=250)))
    assert u == {"prompt_tokens": 1200, "completion_tokens": 300,
                 "reasoning_tokens": 250,
                 "cache_hit_tokens": 1000, "cache_miss_tokens": 200}
    # generic OpenAI shape: prompt_tokens_details.cached_tokens
    u2 = llm_usage.usage_from_response({"usage": {
        "prompt_tokens": 50, "completion_tokens": 10,
        "prompt_tokens_details": {"cached_tokens": 30}}})
    assert u2["cache_hit_tokens"] == 30 and u2["cache_miss_tokens"] == 20
    # Ollama native counters
    u3 = llm_usage.usage_from_response({
        "message": {"content": "x"}, "prompt_eval_count": 90, "eval_count": 12})
    assert u3 == {"prompt_tokens": 90, "completion_tokens": 12,
                  "reasoning_tokens": 0, "cache_hit_tokens": 0,
                  "cache_miss_tokens": 90}
    assert llm_usage.usage_from_response({"message": {"content": "x"}}) is None


def test_peak_window_and_cost():
    # 2026-12-18 is a Friday, 2026-12-19 a Saturday
    assert llm_usage.is_peak(_ms(2026, 12, 18, 2))       # 01:00–04:00 UTC
    assert llm_usage.is_peak(_ms(2026, 12, 18, 6))       # 06:00–10:00 UTC
    assert llm_usage.is_peak(_ms(2026, 12, 18, 9, 59))
    assert not llm_usage.is_peak(_ms(2026, 12, 18, 4))   # window end exclusive
    assert not llm_usage.is_peak(_ms(2026, 12, 18, 10))
    assert not llm_usage.is_peak(_ms(2026, 12, 18, 12))  # off-peak day
    assert not llm_usage.is_peak(_ms(2026, 12, 19, 2))   # Saturday: off-peak
    price = llm_usage.DEFAULT_PRICES["deepseek-flash"]
    u = {"prompt_tokens": 1000, "completion_tokens": 200000,
         "reasoning_tokens": 150000, "cache_hit_tokens": 0,
         "cache_miss_tokens": 1000}
    off = llm_usage.cost_usd(u, price, _ms(2026, 12, 18, 12))
    peak = llm_usage.cost_usd(u, price, _ms(2026, 12, 18, 2))
    # 1000 miss * $0.15/M + 200000 output * $0.60/M = $0.00015 + $0.12
    assert off == pytest.approx(0.12015)
    assert peak == pytest.approx(off * 2)
    # cache-hit input has its own (much cheaper) rate
    u2 = {"cache_hit_tokens": 1_000_000, "cache_miss_tokens": 0,
          "completion_tokens": 0}
    assert llm_usage.cost_usd(u2, price, _ms(2026, 12, 18, 12)) \
        == pytest.approx(0.003)
    # no price (local server): tokens counted, cost 0
    assert llm_usage.cost_usd(u, None, _ms(2026, 12, 18, 12)) == 0.0


def test_price_for_defaults_and_validation():
    assert llm_usage.price_for("deepseek-flash")["output"] == 0.6
    assert llm_usage.price_for("my-local-llama") is None
    custom = {"deepseek-flash": {"input": 1.0, "input_cached": 0.1,
                                 "output": 2.0, "peak_multiplier": 1.0}}
    assert llm_usage.price_for("deepseek-flash", custom)["output"] == 2.0
    with pytest.raises(ValueError):
        llm_usage.validate_prices({"m": {"input": 1}})       # missing keys
    with pytest.raises(ValueError):
        llm_usage.validate_prices({"m": {"input": -1, "input_cached": 0,
                                         "output": 0, "peak_multiplier": 1}})
    with pytest.raises(ValueError):
        llm_usage.validate_prices({"m": {"input": 1, "input_cached": 0,
                                         "output": 0, "peak_multiplier": 0.5}})


def test_record_summary_and_runtime_repricing(tmp_path):
    conn = open_db(tmp_path / "usage.db")
    noon = _ms(2026, 12, 18, 12)   # Friday noon UTC, off-peak
    llm_usage.record(conn, purpose="moment", model="deepseek-flash",
                     ts_utc=noon - 1000,
                     usage={"prompt_tokens": 1000, "completion_tokens": 200000,
                            "reasoning_tokens": 150000, "cache_hit_tokens": 0,
                            "cache_miss_tokens": 1000})
    llm_usage.record(conn, purpose="debrief", model="deepseek-flash",
                     ts_utc=noon - 2 * 86400000,
                     usage={"prompt_tokens": 500, "completion_tokens": 100000,
                            "reasoning_tokens": 50000, "cache_hit_tokens": 0,
                            "cache_miss_tokens": 500})
    # local model with no price: tokens counted, $0
    llm_usage.record(conn, purpose="chat", model="llama3", ts_utc=noon - 1000,
                     usage={"prompt_tokens": 10, "completion_tokens": 5,
                            "reasoning_tokens": 0, "cache_hit_tokens": 0,
                            "cache_miss_tokens": 10})

    s = llm_usage.summary(conn, None, now_ms=noon)
    today = s["windows"]["today"]
    assert today["calls"] == 2                      # moment + chat (local)
    assert today["reasoning_tokens"] == 150000
    assert today["cost_usd"] == pytest.approx(0.12015)   # chat costs $0
    week = s["windows"]["week"]
    assert week["calls"] == 3
    assert week["cost_usd"] == pytest.approx(0.12015 + 0.060075)
    assert [p["purpose"] for p in s["by_purpose"]] == ["moment", "debrief", "chat"]

    # editing a price re-values the SAME stored rows at read time
    custom = {"deepseek-flash": {"input": 0.15, "input_cached": 0.003,
                                 "output": 1.2, "peak_multiplier": 2.0}}
    s2 = llm_usage.summary(conn, None, prices=custom, now_ms=noon)
    assert s2["windows"]["today"]["cost_usd"] == pytest.approx(
        0.00015 + 200000 * 1.2 / 1e6)      # 0.24015 instead of 0.12015


def test_chat_records_usage_per_attempt(tmp_path, monkeypatch):
    conn = open_db(tmp_path / "chat.db")
    replies = [
        _reply("", finish="length",
               usage=_usage(prompt=1200, completion=1600, reasoning=1600)),
        _reply("title\n\nbody", finish="stop",
               usage=_usage(prompt=1200, completion=300, hit=1000, reasoning=250)),
    ]

    def fake_urlopen(req, timeout=None):
        return _Resp(replies.pop(0))

    monkeypatch.setattr(report.urllib.request, "urlopen", fake_urlopen)
    out = report.chat([{"role": "user", "content": "x"}], conn=conn,
                      url="http://stub/v1", model="deepseek-flash",
                      max_tokens=1600, purpose="moment")
    assert out == "title\n\nbody"
    rows = conn.execute(
        "SELECT purpose, model, prompt_tokens, completion_tokens, "
        "reasoning_tokens, cache_hit_tokens, cache_miss_tokens "
        "FROM llm_usage ORDER BY id").fetchall()
    assert len(rows) == 2                       # the empty attempt is billed too
    assert [r["purpose"] for r in rows] == ["moment", "moment"]
    assert rows[0]["completion_tokens"] == 1600
    assert rows[0]["reasoning_tokens"] == 1600
    assert rows[1]["cache_hit_tokens"] == 1000
    assert rows[1]["cache_miss_tokens"] == 200


def test_llm_usage_endpoint_and_price_override(tmp_path):
    db = tmp_path / "api.db"
    c = TestClient(create_app(db))
    conn = open_db(db)
    noon = _ms(2026, 12, 18, 12)
    llm_usage.record(conn, purpose="debrief", model="deepseek-flash",
                     ts_utc=noon,
                     usage={"prompt_tokens": 1000, "completion_tokens": 100000,
                            "reasoning_tokens": 70000, "cache_hit_tokens": 0,
                            "cache_miss_tokens": 1000})
    conn.close()
    r0 = c.post("/settings", json={"settings": {"llm_model": "deepseek-flash"}})
    assert r0.status_code == 200, r0.text
    r = c.get("/llm/usage").json()
    assert r["currency"] == "USD"
    assert r["price"]["output"] == 0.6
    assert r["windows"]["all"]["calls"] == 1
    base = r["windows"]["all"]["cost_usd"]
    assert base == pytest.approx(0.00015 + 0.06)
    # saving a custom price for the model re-values the SAME rows on the
    # next read (costs are never stored)
    r2 = c.post("/settings", json={"settings": {"llm_prices": {
        "deepseek-flash": {"input": 0.15, "input_cached": 0.003,
                           "output": 1.2, "peak_multiplier": 2.0}}}})
    assert r2.status_code == 200, r2.text
    r3 = c.get("/llm/usage").json()
    assert r3["price"]["output"] == 1.2
    assert r3["windows"]["all"]["cost_usd"] == pytest.approx(0.00015 + 0.12)
    # bad price shape is rejected (422)
    r4 = c.post("/settings", json={"settings": {"llm_prices": {
        "deepseek-flash": {"input": 0.15}}}})
    assert r4.status_code == 422


def test_validate_prices_rejects_bad_shapes():
    with pytest.raises(ValueError, match="must be an object"):
        llm_usage.validate_prices(["nope"])
    with pytest.raises(ValueError, match="non-empty strings"):
        llm_usage.validate_prices({"   ": {"input": 1, "input_cached": 0,
                                           "output": 0, "peak_multiplier": 1}})
    with pytest.raises(ValueError, match="must be an object"):
        llm_usage.validate_prices({"m": 5})
    with pytest.raises(ValueError, match="must be a number"):
        llm_usage.validate_prices({"m": {"input": "abc", "input_cached": 0,
                                         "output": 0, "peak_multiplier": 1}})
    ok = llm_usage.validate_prices({" m ": {"input": 1, "input_cached": 0,
                                            "output": 0, "peak_multiplier": 1}})
    assert set(ok) == {"m"}


def test_summary_filters_by_self_player(tmp_path):
    conn = open_db(tmp_path / "own.db")
    conn.execute("INSERT INTO player(id,name,kind) VALUES (1,'a','self')")
    conn.execute("INSERT INTO player(id,name,kind) VALUES (2,'b','self')")
    conn.commit()
    noon = _ms(2026, 12, 18, 12)
    for pid, purpose in ((1, "moment"), (2, "debrief")):
        llm_usage.record(conn, purpose=purpose, model="llama3",
                         self_player_id=pid, ts_utc=noon,
                         usage={"prompt_tokens": 10, "completion_tokens": 5})
    s = llm_usage.summary(conn, 1, now_ms=noon)
    assert s["windows"]["all"]["calls"] == 1
    assert [p["purpose"] for p in s["by_purpose"]] == ["moment"]
