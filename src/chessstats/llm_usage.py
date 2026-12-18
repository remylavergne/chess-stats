"""LLM token usage log + runtime cost estimation.

Every completion attempt stores the token counts the provider reports (the
OpenAI-compatible `usage` block, or Ollama's prompt_eval/eval counters).
Costs are NOT stored: they are computed at read time from the recorded
counts and the current price table, so editing a price re-values every past
call immediately.

Prices are per 1M tokens in USD, per model name, entered in Settings (the
account setting `llm_prices`), with built-in defaults for DeepSeek's
current models (docs 2026-12-18). DeepSeek bills peak hours at 2x off-peak
(01:00–04:00 and 06:00–10:00 UTC, Monday–Friday; Chinese public holidays
are ignored here). `peak_multiplier` 1 disables the peak premium; a model
with no price entry records tokens but costs $0 (local servers).
"""
from __future__ import annotations

import datetime as _dt
import sqlite3
import time

# per 1M tokens, USD — off-peak base; peak = base * peak_multiplier.
# Source: https://api-docs.deepseek.com/quick_start/pricing (2026-12-18).
DEFAULT_PRICES: dict[str, dict[str, float]] = {
    "deepseek-flash": {"input": 0.15, "input_cached": 0.003, "output": 0.6,
                       "peak_multiplier": 2.0},
    "deepseek-v4-pro": {"input": 0.66, "input_cached": 0.022, "output": 1.98,
                        "peak_multiplier": 2.0},
}
# DeepSeek peak windows: UTC hours [start, end), Monday–Friday.
PEAK_UTC_HOURS = ((1, 4), (6, 10))
PRICE_KEYS = ("input", "input_cached", "output", "peak_multiplier")


def is_peak(ts_utc_ms: int) -> bool:
    """True inside the DeepSeek peak window (UTC Mon–Fri, 01–04h & 06–10h)."""
    d = _dt.datetime.fromtimestamp(ts_utc_ms / 1000, tz=_dt.timezone.utc)
    if d.weekday() >= 5:
        return False
    return any(lo <= d.hour < hi for lo, hi in PEAK_UTC_HOURS)


def validate_prices(value) -> dict:
    """Validate the `llm_prices` setting: {model: {input, input_cached,
    output, peak_multiplier}}, all numbers, prices >= 0, multiplier >= 1."""
    if not isinstance(value, dict):
        raise ValueError("llm_prices must be an object keyed by model name")
    out: dict[str, dict[str, float]] = {}
    for model, entry in value.items():
        if not isinstance(model, str) or not model.strip():
            raise ValueError("llm_prices model names must be non-empty strings")
        if not isinstance(entry, dict):
            raise ValueError(f"llm_prices[{model}] must be an object")
        clean: dict[str, float] = {}
        for k in PRICE_KEYS:
            if k not in entry:
                raise ValueError(f"llm_prices[{model}] missing '{k}'")
            try:
                v = float(entry[k])
            except (TypeError, ValueError):
                raise ValueError(f"llm_prices[{model}].{k} must be a number")
            if v < 0:
                raise ValueError(f"llm_prices[{model}].{k} must be >= 0")
            if k == "peak_multiplier" and v < 1.0:
                raise ValueError(
                    f"llm_prices[{model}].peak_multiplier must be >= 1")
            clean[k] = v
        out[model.strip()] = clean
    return out


def price_for(model: str, custom: dict | None = None) -> dict | None:
    """Effective price for a model: account override > built-in default >
    None (no price known: tokens counted, cost $0)."""
    entry = (custom or {}).get(model)
    if isinstance(entry, dict) and all(k in entry for k in PRICE_KEYS):
        return {k: float(entry[k]) for k in PRICE_KEYS}
    if model in DEFAULT_PRICES:
        return dict(DEFAULT_PRICES[model])
    return None


def usage_from_response(data: dict) -> dict | None:
    """Token counts from one HTTP response body. OpenAI-compatible `usage`
    block (prompt/completion + cached/reasoning details) or Ollama native
    (prompt_eval_count/eval_count). None when the server reports nothing."""
    u = data.get("usage")
    if isinstance(u, dict):
        prompt = int(u.get("prompt_tokens") or 0)
        completion = int(u.get("completion_tokens") or 0)
        details = u.get("completion_tokens_details")
        reasoning = (int(details.get("reasoning_tokens") or 0)
                     if isinstance(details, dict) else 0)
        if "prompt_cache_hit_tokens" in u or "prompt_cache_miss_tokens" in u:
            hit = int(u.get("prompt_cache_hit_tokens") or 0)
            miss = int(u.get("prompt_cache_miss_tokens") or max(prompt - hit, 0))
        else:
            ptd = u.get("prompt_tokens_details")
            hit = (int(ptd.get("cached_tokens") or 0)
                   if isinstance(ptd, dict) else 0)
            miss = max(prompt - hit, 0)
        return {"prompt_tokens": prompt, "completion_tokens": completion,
                "reasoning_tokens": reasoning,
                "cache_hit_tokens": hit, "cache_miss_tokens": miss}
    if "prompt_eval_count" in data or "eval_count" in data:
        prompt = int(data.get("prompt_eval_count") or 0)
        completion = int(data.get("eval_count") or 0)
        return {"prompt_tokens": prompt, "completion_tokens": completion,
                "reasoning_tokens": 0,
                "cache_hit_tokens": 0, "cache_miss_tokens": prompt}
    return None


def record(conn: sqlite3.Connection, *, purpose: str, model: str,
           usage: dict, self_player_id: int | None = None,
           ts_utc: int | None = None) -> None:
    """Log one billed attempt. Commits so bookkeeping survives later errors."""
    conn.execute(
        "INSERT INTO llm_usage(ts_utc,self_player_id,purpose,model,"
        "prompt_tokens,completion_tokens,reasoning_tokens,"
        "cache_hit_tokens,cache_miss_tokens) VALUES (?,?,?,?,?,?,?,?,?)",
        (int(ts_utc if ts_utc is not None else time.time() * 1000),
         self_player_id, purpose or "unknown", model or "",
         int(usage.get("prompt_tokens") or 0),
         int(usage.get("completion_tokens") or 0),
         int(usage.get("reasoning_tokens") or 0),
         int(usage.get("cache_hit_tokens") or 0),
         int(usage.get("cache_miss_tokens") or 0)))
    conn.commit()


def cost_usd(usage: dict, price: dict | None, ts_utc_ms: int) -> float:
    """USD cost of one attempt at the given price (peak multiplier applied
    when the attempt landed in a peak window)."""
    if not price:
        return 0.0
    mult = price.get("peak_multiplier", 1.0) if is_peak(ts_utc_ms) else 1.0
    return (usage.get("cache_hit_tokens", 0) * price.get("input_cached", 0.0)
            + usage.get("cache_miss_tokens", 0) * price.get("input", 0.0)
            + usage.get("completion_tokens", 0) * price.get("output", 0.0)
            ) * mult / 1e6


def _bucket() -> dict:
    return {"calls": 0, "prompt_tokens": 0, "completion_tokens": 0,
            "reasoning_tokens": 0, "cost_usd": 0.0}


def _add(bucket: dict, row, cost: float) -> None:
    bucket["calls"] += 1
    bucket["prompt_tokens"] += row["prompt_tokens"]
    bucket["completion_tokens"] += row["completion_tokens"]
    bucket["reasoning_tokens"] += row["reasoning_tokens"]
    bucket["cost_usd"] += cost


def summary(conn: sqlite3.Connection, self_player_id: int | None = None,
            prices: dict | None = None, now_ms: int | None = None) -> dict:
    """Usage totals + cost for one session (None = every row) with the
    given custom price table (None = built-in defaults only). Windows are
    computed against now: `today` from UTC midnight, `week` 7 days, `month`
    30 days, `all` everything. Costs are rounded to 6 decimals."""
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    day_ms, week_ms, month_ms = 86400000, 7 * 86400000, 30 * 86400000
    day_start = now - (now % day_ms)
    sql = ("SELECT ts_utc, purpose, model, prompt_tokens, completion_tokens,"
           " reasoning_tokens, cache_hit_tokens, cache_miss_tokens"
           " FROM llm_usage")
    args: tuple = ()
    if self_player_id is not None:
        sql += " WHERE self_player_id = ?"
        args = (self_player_id,)
    windows = {k: _bucket() for k in ("today", "week", "month", "all")}
    by_purpose: dict[str, dict] = {}
    for row in conn.execute(sql, args):
        ts = row["ts_utc"]
        price = price_for(row["model"], prices)
        cost = cost_usd(dict(row), price, ts)
        for name, since in (("today", day_start), ("week", now - week_ms),
                            ("month", now - month_ms), ("all", 0)):
            if ts >= since:
                _add(windows[name], row, cost)
        p = by_purpose.setdefault(row["purpose"], _bucket())
        _add(p, row, cost)
    for bucket in list(windows.values()) + list(by_purpose.values()):
        bucket["cost_usd"] = round(bucket["cost_usd"], 6)
    purposes = [{"purpose": k, **v} for k, v in by_purpose.items()]
    purposes.sort(key=lambda x: (-x["cost_usd"], -x["calls"], x["purpose"]))
    return {"currency": "USD", "windows": windows,
            "by_purpose": purposes, "prices": prices or {},
            "default_prices": DEFAULT_PRICES, "peak_utc_hours": PEAK_UTC_HOURS,
            "generated_utc": now}
