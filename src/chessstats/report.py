"""Phase 4 (D-14): LLM coach report over the deterministic aggregates.

Boundary (D-19): the LLM never judges individual moves and never sees raw
engine data — it gets the SAME numbers the dashboard shows (SQL aggregates +
cluster stats) and narrates them. Every claim it may make is backed by the
stats_payload, which is stored next to the prose for audit.

Chat transport: OpenAI-completions compatible server (local llama.cpp/strata
instance) or Ollama-native /api/chat. Endpoint, model, key, temperature,
max_tokens and timeout come from llm_config: stored Settings row > env
(CHESSSTATS_LLM_URL / CHESSSTATS_LLM_MODEL) > defaults — resolved per call,
so a Settings change takes effect without restarting the server.
"""
from __future__ import annotations

import json
import sqlite3
import time
import urllib.request

from . import llm_config, llm_usage

SYSTEM = """You are a chess coach writing a period report for the player who \
owns this local database. You ONLY get deterministic statistics from an engine \
analysis pipeline covering one time window (plus the previous window for \
comparison); you must not invent games, moves, or numbers.

Output format (exact):
- First line: a verdict title, <= 8 words, no markdown (e.g. "Tactics cost you \
points you were winning").
- Then a "## TL;DR" section: exactly 3 bullet points (<= 14 words each) 
distilling the whole report — the biggest lever to work on, the thing that 
is working, and this period's focus. Plain language; no numbers the sections 
below do not support.
- If the stats include a "previous_focus", add a "## Focus follow-through" 
section right after the TL;DR: 1-2 sentences grading whether the player acted 
on that focus, grounded in this window's numbers. Omit it entirely when there 
is no previous_focus.
- Then the full sections, in order: "## Form" (results, rating, accuracy vs \
the previous window, and the drills block when present — streak, hit rate, \
average solve time over the window versus the previous one), "## What to fix" \
(ordered by the data, max 3, each cited with a game id + SAN + the engine \
alternative when given), "## What is working", "## Training focus for this \
period" (max 2 concrete items — may cite the worst_patterns taglines).
- 300-450 words. Second person. Win-chance numbers are percentages. No praise \
padding; no generic advice the stats do not support. Reference games by id and \
moves by SAN when citing examples."""


def chat(messages: list[dict], conn: sqlite3.Connection | None = None,
         url: str | None = None, model: str | None = None,
         temperature: float | None = None, timeout: int | None = None,
         max_tokens: int | None = None,
         self_player_id: int | None = None,
         purpose: str | None = None) -> str:
    """One completion. Unspecified knobs come from llm_config: the stored
    Settings row when `conn` is given (the production path — changes apply
    immediately), plus that session's overrides when `self_player_id` names
    the account the text is FOR; otherwise env + defaults. Explicit kwargs
    override both. When `conn` is given, every attempt's token usage is
    logged to llm_usage under `purpose` (moment, debrief, report, chat…);
    costs are derived at read time from those token counts."""
    cfg = llm_config.resolve(conn, self_player_id)
    url = cfg["llm_url"] if url is None else url
    model = cfg["llm_model"] if model is None else model
    temperature = cfg["temperature"] if temperature is None else temperature
    timeout = cfg["timeout"] if timeout is None else timeout
    max_tokens = cfg["max_tokens"] if max_tokens is None else max_tokens
    base = url.rstrip("/")
    headers = {"content-type": "application/json"}
    if cfg.get("api_format") == "ollama":
        # Ollama-native: {base}/api/chat. Tolerate a base that was entered
        # with a trailing /v1 (the OpenAI-shim spelling).
        if base.endswith("/v1"):
            base = base[:-3].rstrip("/")
        path = "/api/chat"
    else:
        path = "/chat/completions"
    if cfg.get("api_key"):
        headers["Authorization"] = f"Bearer {cfg['api_key']}"
    # Reasoning models can spend the whole token budget on chain-of-thought
    # and return either empty content, or a partial answer cut mid-sentence,
    # with finish_reason="length". Escalate the budget (up to 3 doublings,
    # capped 32768 — a hard moment needed ~13k, one DeepSeek prompt still
    # exhausted 16384) instead of handing back "" or a truncated tail
    # (callers cached both permanently as the explanation); still cut or
    # empty after the last attempt = error, never a silent blank.
    usages: list[dict] = []
    try:
        for attempt in range(4):
            if path == "/chat/completions":
                body = {"model": model, "messages": messages,
                        "temperature": temperature, "max_tokens": max_tokens}
            else:
                body = {"model": model, "messages": messages, "stream": False,
                        "options": {"temperature": temperature,
                                    "num_predict": max_tokens}}
            req = urllib.request.Request(
                f"{base}{path}", data=json.dumps(body).encode(), headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.load(resp)
            u = llm_usage.usage_from_response(data)
            if u is not None:
                usages.append(u)   # every attempt is billed, empty or not
            if path == "/chat/completions":
                choice = data["choices"][0]
                content = (choice.get("message") or {}).get("content") or ""
                finish = choice.get("finish_reason")
            else:
                content = (data.get("message") or {}).get("content") or ""
                finish = data.get("done_reason")
            if finish == "length":
                if attempt < 3 and max_tokens < 32768:
                    max_tokens = min(max_tokens * 2, 32768)
                    continue
                if content.strip():
                    raise RuntimeError(
                        f"the model output was truncated"
                        f" (finish_reason=length, max_tokens={max_tokens}) — a"
                        " reasoning model can spend the whole budget thinking;"
                        " raise max_tokens in Settings")
                raise RuntimeError(
                    f"the model returned no text (finish_reason={finish},"
                    f" max_tokens={max_tokens}) — a reasoning model can spend"
                    " the whole budget thinking; raise max_tokens in Settings")
            if content.strip():
                return content
            raise RuntimeError(
                f"the model returned no text (finish_reason={finish})")
    finally:
        if conn is not None and usages:
            try:
                for u in usages:
                    llm_usage.record(conn, purpose=purpose or "unknown",
                                     model=model, usage=u,
                                     self_player_id=self_player_id)
            except Exception:
                pass  # bookkeeping must never break a completion


def _window_stats(conn, account: str, policy: str, since_ms: int, until_ms: int):
    from . import stats
    trend = stats.accuracy_trend(conn, account, policy=policy, months=0)
    in_w = [t for t in trend if since_ms <= t["start_utc"] < until_ms]
    if not in_w:
        return None
    acc = sum(t["accuracy"] * t["plies"] for t in in_w) / sum(t["plies"] for t in in_w)
    big = sum(t["blunders"] + t["mistakes"] for t in in_w)
    wdl = {"win": 0, "draw": 0, "loss": 0}
    for t in in_w:
        wdl[t["result"]] += 1
    games = {}  # dedup by game
    for t in in_w:
        games[t["game_id"]] = t
    # latest game's rating, matching overview semantics; max() across mixed
    # time classes invents rating "jumps"
    latest = max(in_w, key=lambda t: t["start_utc"])
    return {"games": len(games), "wdl": wdl, "accuracy": round(acc, 1),
            "big_errors_per_game": round(big / len(games), 2),
            "rating": latest["rating"]}


def _window_blunders(conn, account: str, policy: str, since_ms: int,
                     until_ms: int, limit: int = 6) -> list[dict]:
    """The window's worst self-moves with the engine alternative — the
    concrete evidence the report must cite (same facts as the moment cards)."""
    from .stats import _self_player, _policy
    me, pol = _self_player(conn, account), _policy(conn, policy)
    out = []
    for r in conn.execute(
            """SELECT g.id AS game, m.ply, m.san, ml.label, ml.wc_loss,
                      ml.reason
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id
               JOIN game_player gp ON gp.game_id=g.id AND gp.color=
                    CASE WHEN m.ply%2=0 THEN 'white' ELSE 'black' END
               WHERE gp.player_id=? AND g.start_utc>=? AND g.start_utc<?
                 AND ml.label IN ('blunder','mistake')
               ORDER BY ml.wc_loss DESC LIMIT ?""", (pol, me, since_ms, until_ms, limit)):
        reason = {}
        try:
            reason = json.loads(r["reason"] or "{}")
        except (TypeError, ValueError):
            pass
        out.append({"game": r["game"], "ply": r["ply"], "san": r["san"],
                    "label": r["label"],
                    "wc_loss_pct": round((r["wc_loss"] or 0) * 100, 1),
                    "engine_best_san": reason.get("engine_best_san")})
    return out


def _window_drills(conn: sqlite3.Connection, since_ms: int, until_ms: int,
                   prev_since_ms: int | None = None) -> dict:
    """Drill practice over the window from drill_day (local days): volume,
    hit rate, average solve time — plus the previous window's aggregates for
    the delta and the current streak snapshot. drill_day carries no account
    column (the streak already uses it globally): same semantics here."""
    from . import drills

    def _agg(day_lo: str, day_hi: str) -> dict:
        r = conn.execute(
            """SELECT COALESCE(SUM(drills),0) AS drills,
                      COALESCE(SUM(hits),0) AS hits,
                      SUM(CASE WHEN drills > 0 THEN 1 ELSE 0 END) AS days_active,
                      COALESCE(SUM(solve_ms),0) AS solve_ms,
                      COALESCE(SUM(solve_n),0) AS solve_n
               FROM drill_day WHERE day >= ? AND day <= ?""",
            (day_lo, day_hi)).fetchone()
        return {"drills": r["drills"], "hits": r["hits"],
                "hit_rate_pct": (round(100 * r["hits"] / r["drills"], 1)
                                 if r["drills"] else None),
                "days_active": r["days_active"],
                "avg_solve_ms": (round(r["solve_ms"] / r["solve_n"])
                                 if r["solve_n"] else None)}

    def _day(ms: float) -> str:
        return time.strftime("%Y-%m-%d", time.localtime(ms / 1000))

    out = _agg(_day(since_ms), _day(until_ms))
    if prev_since_ms is not None:
        out["prev"] = _agg(_day(prev_since_ms), _day(since_ms - 1))
    out["streak_now"] = drills.streak(conn)["streak"]
    return out


def build_payload(conn: sqlite3.Connection, account: str, policy: str,
                  days: int = 30) -> dict:
    from . import habit, stats
    now_ms = int(time.time() * 1000)
    since_ms = now_ms - days * 86400_000
    prior_ms = since_ms - days * 86400_000

    payload: dict = {"account": account, "window_days": days,
                     "generated_utc": now_ms}
    cur_w = _window_stats(conn, account, policy, since_ms, now_ms)
    payload["window"] = cur_w
    payload["prev_window"] = (_window_stats(conn, account, policy, prior_ms, since_ms)
                              if cur_w else None)
    payload["all_time"] = stats.overview(conn, account, policy=policy)
    # clusters worst-first with one sample each (the "what to fix" evidence)
    hs = habit.habits(conn, account, policy, big_only=True)
    payload["worst_patterns"] = [
        {k: h[k] for k in ("tagline", "positions", "moves", "big", "big_rate")}
        | {"example": h["samples"][0] if h["samples"] else None}
        for h in hs[:4]]
    payload["best_patterns"] = [
        {k: h[k] for k in ("tagline", "positions", "moves", "big", "big_rate")}
        for h in hs[-2:]]
    rep = stats.repertoire(conn, account, policy=policy, limit=40)
    played = [r for r in rep if r["games"] >= 3]
    payload["openings_worst"] = [
        {k: r[k] for k in ("eco", "name", "games", "score_pct",
                           "errors_per_game", "accuracy")}
        for r in sorted(played, key=lambda r: -r["errors_per_game"])[:5]]
    payload["openings_best"] = [
        {k: r[k] for k in ("eco", "name", "games", "score_pct",
                           "errors_per_game", "accuracy")}
        for r in sorted(played, key=lambda r: r["errors_per_game"])[:3]]
    ep = stats.error_profile(conn, account, policy=policy)
    payload["by_phase"] = ep["by_phase"]
    payload["by_clock"] = ep["by_clock"]
    payload["window_blunders"] = _window_blunders(conn, account, policy,
                                                  since_ms, now_ms)
    payload["drills"] = _window_drills(conn, since_ms, now_ms,
                                       prev_since_ms=prior_ms)
    return payload


def generate_report(conn: sqlite3.Connection, account: str, policy: str,
                    days: int = 30) -> dict:
    payload = build_payload(conn, account, policy, days=days)
    if not payload["window"]:
        raise LookupError(f"no games for {account} in the last {days} days")
    from .stats import _self_player
    me = _self_player(conn, account)
    lang = llm_config.current_language(conn, me)
    prev = latest_report(conn, account)
    prev_focus = _extract_focus(prev["report_md"]) if prev else None
    if prev_focus:
        payload["previous_focus"] = prev_focus
    user = json.dumps(payload, ensure_ascii=False)
    # generous: the reasoning model spends tokens on chain-of-thought;
    # 2600 truncated the report mid-sentence
    md = chat([{"role": "system",
                "content": SYSTEM + llm_config.language_instruction(lang)},
               {"role": "user", "content": user}], conn=conn,
              max_tokens=3400, self_player_id=me, purpose="report").strip()
    model = llm_config.resolve(conn, me)["llm_model"]
    if not md:
        raise RuntimeError("empty report from model")
    # first line is the verdict title (coach.py convention); tolerate models
    # that ignore the two-part shape
    head, _, rest = md.partition("\n")
    title, body = (head.strip() or None), (rest.strip() or md)
    now_ms = int(time.time() * 1000)
    conn.execute(
        "INSERT INTO coach_report (period_start_utc, period_end_utc, model,"
        " title, stats_payload, report_md, lang, player_id, created_utc)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (payload["generated_utc"] - days * 86400_000, payload["generated_utc"],
         model, title, json.dumps(payload), body, lang, me, now_ms))
    conn.commit()
    return {"id": conn.execute("SELECT last_insert_rowid() AS i").fetchone()["i"],
            "model": model, "created_utc": now_ms,
            "title": title, "report_md": body}


def latest_report(conn: sqlite3.Connection,
                  account: str | None = None) -> dict | None:
    """Newest report in the effective language. With an account: only rows
    generated for that session (pre-scoping rows, player_id NULL, stay
    visible); without: any session's — the unauthenticated pre-login view."""
    from .stats import _self_player
    me = _self_player(conn, account) if account else None
    lang = llm_config.current_language(conn, me)
    if account:
        r = conn.execute(
            "SELECT id, period_start_utc, period_end_utc, model, title,"
            " report_md, stats_payload, created_utc FROM coach_report WHERE lang=?"
            " AND (player_id=? OR player_id IS NULL)"
            " ORDER BY id DESC LIMIT 1",
            (lang, me)).fetchone()
    else:
        r = conn.execute(
            "SELECT id, period_start_utc, period_end_utc, model, title,"
            " report_md, stats_payload, created_utc FROM coach_report WHERE lang=?"
            " ORDER BY id DESC LIMIT 1",
            (lang,)).fetchone()
    if r is None:
        return None
    d = dict(r)
    d["top_blunders"] = _payload_blunders(d.pop("stats_payload", None))
    return d


def _extract_focus(md: str | None) -> str | None:
    """Body of a report's "## Training focus" section, or None. The model's
    header varies ("... for this period"); match the prefix. The section runs
    to the next "## " header or end of text."""
    if not md:
        return None
    lines = md.split("\n")
    start = None
    for i, ln in enumerate(lines):
        if ln.strip().lower().startswith("## training focus"):
            start = i + 1
            break
    if start is None:
        return None
    body = []
    for ln in lines[start:]:
        if ln.strip().startswith("## "):
            break
        body.append(ln)
    return "\n".join(body).strip() or None


def _payload_blunders(stats_payload: str | None) -> list[dict]:
    """The window's worst-move list from a stored report's stats_payload
    snapshot — the concrete evidence the report cites. Tolerates missing
    or old payloads."""
    if not stats_payload:
        return []
    try:
        p = json.loads(stats_payload)
    except (TypeError, ValueError):
        return []
    bl = p.get("window_blunders")
    return bl if isinstance(bl, list) else []


def _report_metrics(stats_payload: str | None) -> dict:
    """The handful of numbers the progress strip charts, pulled from a stored
    report's stats_payload snapshot. Tolerates missing or old payloads."""
    out = {"games": None, "win_rate": None, "rating": None,
           "accuracy": None, "blunders": None}
    if not stats_payload:
        return out
    try:
        p = json.loads(stats_payload)
    except (TypeError, ValueError):
        return out
    w = p.get("window") or {}
    out["games"] = w.get("games")
    out["rating"] = w.get("rating")
    out["accuracy"] = w.get("accuracy")
    wdl = w.get("wdl") or {}
    decided = wdl.get("win", 0) + wdl.get("draw", 0) + wdl.get("loss", 0)
    if decided:
        out["win_rate"] = round(100 * wdl.get("win", 0) / decided)
    bl = p.get("window_blunders")
    if isinstance(bl, list):
        out["blunders"] = len(bl)
    return out


def history(conn: sqlite3.Connection,
            account: str | None = None) -> list[dict]:
    """Every report newest-first, with the metrics the progress strip charts
    and each report's training-focus section. Same language/player scoping
    as latest_report."""
    from .stats import _self_player
    me = _self_player(conn, account) if account else None
    lang = llm_config.current_language(conn, me)
    cols = ("id, period_start_utc, period_end_utc, model, title,"
            " report_md, stats_payload, created_utc")
    if account:
        rows = conn.execute(
            f"SELECT {cols} FROM coach_report WHERE lang=?"
            " AND (player_id=? OR player_id IS NULL) ORDER BY id DESC",
            (lang, me)).fetchall()
    else:
        rows = conn.execute(
            f"SELECT {cols} FROM coach_report WHERE lang=?"
            " ORDER BY id DESC", (lang,)).fetchall()
    out = []
    seen_periods: set[tuple[int, int]] = set()
    DAY_MS = 86_400_000
    for r in rows:
        # rows are newest-first: keep the latest report per period so
        # regenerated duplicates don't stack identical buttons / chart points.
        # Regenerating a day later shifts the bounds by seconds, so key on
        # the end calendar day + the window span instead of exact timestamps.
        period = (r["period_end_utc"] // DAY_MS,
                  r["period_end_utc"] - r["period_start_utc"])
        if period in seen_periods:
            continue
        seen_periods.add(period)
        d = {k: r[k] for k in ("id", "period_start_utc",
                               "period_end_utc", "model", "title",
                               "created_utc")}
        d.update(_report_metrics(r["stats_payload"]))
        d["top_blunders"] = _payload_blunders(r["stats_payload"])
        d["focus"] = _extract_focus(r["report_md"])
        d["report_md"] = r["report_md"]
        out.append(d)
    return out
