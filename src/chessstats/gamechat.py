"""Conversational GM coach over one game + the player's whole history.

Same boundary as coach.py/report.py (D-19): labels, win-chance numbers and
engine lines come from the deterministic pipeline and are given to the model
as final — it never re-grades a move and never invents a number. No
tool-calling: deterministic Python data tools assemble ONE compact context
pack per turn (the game being discussed + the player's global profile:
overview stats, error profile, repertoire, habit clusters, costliest past
decisions). If the pack cannot answer, the persona says so.

One thread per game in game_chat; every user message is one fresh LLM call
(no cache, no streaming — report.chat is blocking). Each turn records the
`focus_ply` (the move the UI had under the cursor) and a JSON audit digest
of the pack, same intent as stats_payload next to debrief prose.
"""
from __future__ import annotations

import json
import sqlite3
import time

from . import coach, habit, llm_config, stats
from .report import chat

# chat turns never see FENs: the model cannot visualize a board and 12
# moments x 2 FENs is pure budget waste (the batch debrief path keeps them)
PACK_CHAR_BUDGET = 14_000
HISTORY_TURNS = 12        # last stored turns replayed after the pack

CHAT_SYSTEM = """You are a Grandmaster coach in a live conversation about ONE \
recorded game of the player you are talking to. You never move pieces: the \
labels, win-chance numbers and engine lines in the facts are GIVEN and final \
— never dispute or re-grade them, never invent a number or a move that is \
not in the facts. If the facts cannot answer the question, say exactly what \
you would need to check instead of guessing.

You also see the player's profile: overall stats, error profile, repertoire \
results, position-family "habit clusters" and past costliest decisions. USE \
them: connect this game to their history ("same family as the c7-knight \
positions", "you leave book at ply 9 in this line and score 38%").

Teach like a GM who is also a teacher: name the theme (pawn structure, piece \
activity, king safety, prophylaxis, calculation order, time-management), \
give ONE concrete actionable rule per answer, quote moves in SAN and plies \
as "ply 34", phrase win chances as percentages.

Answer in markdown, plain prose (a short bullet list allowed), 60-180 words, \
second person. No preamble, no headings, no move-by-move narration. When \
the message carries a "focus" move, the player is looking at THAT move — \
center the answer on it; otherwise talk about the whole game.

Reply in the language the player writes in: answer a French question in \
French, an English one in English."""

# the setting decides the language when the thread gives no signal (first
# turn, or a player who switched languages mid-thread); mirrors the same
# instruction used by the batch coach paths
CHAT_LANGUAGE_RULE = {
    "fr": ("The player's interface language is French: unless the message "
           "you are answering is clearly English, answer in French, with "
           "French chess vocabulary (pion, cavalier, fou, tour, dame, "
           "roque). Keep SAN, ECO codes and FENs as written."),
    "en": ("The player's interface language is English: unless the message "
           "you are answering is clearly French, answer in English."),
}


# chat moment entries keep only the load-bearing fields: uci ids and the
# rendered engine_facts sentences duplicate san/engine_best_san/engine_line_san
# and blow the budget on error-heavy games (a game can carry MAX_MOMENTS
# moments; 15 fields each ≈ 2.3 KB per moment after the FEN strip)
MOMENT_KEYS = ("ply", "color", "san", "label", "kind", "wc_loss_pct",
               "engine_best_san", "engine_line_san", "phase", "clock_ms",
               "move_time_ms", "time_trouble", "is_sacrifice")
# a game's debrief can carry dozens of moments (long games: 30+); the chat
# keeps the 12 costliest — same ceiling as coach.MAX_MOMENTS — so the game
# section alone can never blow the pack budget. The focus move travels in
# "focus" regardless, so the move under the cursor is never lost.
MOMENT_CAP = 12


def _strip_fens(facts: dict) -> dict:
    """Drop before/after FENs from a _move_facts dict (chat budget)."""
    facts.pop("before_fen", None)
    facts.pop("after_fen", None)
    return facts


def _timeline(conn: sqlite3.Connection, game_id: int, pol_id: int,
              run_id: int) -> list[dict]:
    """Move order + label per ply, no evals (the model needs order, not numbers)."""
    return [{"ply": r["ply"], "san": r["san"], "label": r["label"]}
            for r in conn.execute(
                """SELECT m.ply, m.san, ml.label FROM move m
                   JOIN move_label ml ON ml.move_id=m.id
                    AND ml.policy_id=? AND ml.eval_run_id=?
                   WHERE m.game_id=? ORDER BY m.ply""",
                (pol_id, run_id, game_id))]


def game_facts(conn: sqlite3.Connection, game_id: int,
               policy: str = "chesscom_like_v2",
               focus_ply: int | None = None) -> dict:
    """The game being discussed: debrief facts + moment list + move timeline +
    (optional) the focused move's full facts."""
    pol_id, run_id = coach.resolve_run(conn, game_id, policy)
    pack = coach.debrief_payload(conn, game_id, policy)
    moments = [{k: m[k] for k in MOMENT_KEYS} for m in pack["moments"]]
    if len(moments) > MOMENT_CAP:      # keep the costliest, in ply order
        moments.sort(key=lambda m: m["ply"])
        keep = sorted(sorted(moments, key=lambda m: -(m["wc_loss_pct"] or 0.0))
                      [:MOMENT_CAP], key=lambda m: m["ply"])
        moments = keep
    pack["moments"] = moments
    pack["moves_timeline"] = _timeline(conn, game_id, pol_id, run_id)
    pack["pattern"] = None
    if focus_ply is not None:
        try:
            focus = coach._move_facts(conn, game_id, pol_id, run_id, focus_ply)
        except LookupError:
            focus = None
        if focus:
            _strip_fens(focus)
            pack["focus"] = focus
            by_ply = {t["ply"]: t for t in pack["moves_timeline"]}
            neigh = [by_ply[p] for p in (focus_ply - 1, focus_ply + 1)
                     if p in by_ply]
            if neigh:
                pack["focus_neighbors"] = neigh
            pid = conn.execute(
                "SELECT played_position_id p FROM move WHERE game_id=? AND ply=?",
                (game_id, focus_ply)).fetchone()
            if pid:
                pack["pattern"] = coach._pattern_hint(conn, pid["p"])
    return pack


def player_context(conn: sqlite3.Connection, account: str,
                   policy: str = "chesscom_like_v2",
                   opening: dict | None = None) -> dict:
    """The player's global file: who they are across both sites and all
    history. Each piece is omitted when that data doesn't exist yet
    (pattern_payload raises LookupError before the first habit fit; the
    stats helpers raise KeyError for an unknown account/policy)."""
    ctx: dict = {}
    for key, fn in (
            ("profile", lambda: stats.overview(conn, account, policy=policy)),
            ("error_profile",
             lambda: stats.error_profile(conn, account, policy=policy))):
        try:
            ctx[key] = fn()
        except (LookupError, KeyError):
            pass
    try:
        rows = stats.repertoire(conn, account, limit=200, policy=policy)
        in_opening = None
        if opening:
            eco, name = opening.get("eco"), (opening.get("name") or "").lower()
            for r in rows:
                if (eco and r["eco"] == eco) or (name and r["name"].lower() == name):
                    in_opening = r
                    break
        ctx["repertoire_in_this_opening"] = in_opening
        worst = sorted((r for r in rows if r["games"] >= 2),
                       key=lambda r: r["score_pct"])[:5]
        ctx["repertoire_worst_5"] = worst
    except (LookupError, KeyError):
        pass
    try:
        clusters = habit.pattern_payload(conn, account, policy)["clusters"]
        ctx["habit_clusters_top3"] = [
            {k: c[k] for k in ("name", "positions", "moves", "accuracy",
                               "big_rate", "avg_wc_loss_pct")}
            | {"examples": c["examples"][:2]}
            for c in clusters[:3]]
    except (LookupError, KeyError):
        pass
    try:
        rep = habit.cached_habit_report(conn, account)
        if rep:
            ctx["pattern_report"] = {"title": rep["title"],
                                     "body_md": rep["body_md"][:1200]}
    except (LookupError, KeyError):
        pass
    try:
        ctx["costliest_history"] = [
            {k: t[k] for k in ("game_id", "ply", "san", "label", "wc_loss_pct")}
            for t in stats.turning_points(conn, account, months=0,
                                          policy=policy, limit=5)]
    except (LookupError, KeyError):
        pass
    return ctx


def _trim(pack: dict) -> str:
    """Serialize the pack; if over budget, drop global-context pieces in
    increasing order of importance. The game is trimmed only as a last
    resort — and only by capping the moment list to its costliest entries
    (long games with dozens of moments can exceed the budget on their own;
    the focus move is kept separately in "focus", so no asked-about move
    is ever lost)."""
    s = json.dumps(pack, separators=(",", ":"))
    if len(s) <= PACK_CHAR_BUDGET:
        return s
    player = pack["player"]
    order = ["pattern_report", "repertoire_worst_5", "costliest_history",
             "habit_clusters_top3", "repertoire_in_this_opening",
             "error_profile", "profile"]
    for key in order:
        player.pop(key, None)
        s = json.dumps(pack, separators=(",", ":"))
        if len(s) <= PACK_CHAR_BUDGET:
            return s
    # leftovers not in the known hierarchy, biggest first
    for key in sorted(player, key=lambda k: -len(json.dumps(player[k]))):
        player.pop(key)
        s = json.dumps(pack, separators=(",", ":"))
        if len(s) <= PACK_CHAR_BUDGET:
            return s
    game = pack["game"]
    while len(s) > PACK_CHAR_BUDGET and len(game["moments"]) > 4:
        worst = min(game["moments"], key=lambda m: m["wc_loss_pct"] or 0.0)
        game["moments"].remove(worst)  # drop the cheapest, keep ply order
        s = json.dumps(pack, separators=(",", ":"))
    return s


def ask(conn: sqlite3.Connection, game_id: int, account: str,
        question: str, focus_ply: int | None = None,
        policy: str = "chesscom_like_v2") -> dict:
    """One chat turn: assemble the pack, persist the question, call the LLM,
    persist the reply. LookupError propagates for unanalyzed games."""
    pol_id, run_id = coach.resolve_run(conn, game_id, policy)
    game_ctx = game_facts(conn, game_id, policy, focus_ply)
    player_ctx = player_context(conn, account, policy,
                                opening=game_ctx.get("opening"))
    now = int(time.time() * 1000)
    # persist the question BEFORE the LLM call: a failed call still shows
    # what was asked
    conn.execute(
        "INSERT INTO game_chat(game_id,role,content,focus_ply,created_utc) "
        "VALUES (?,'user',?,?,?)", (game_id, question, focus_ply, now))
    conn.commit()

    # history (which already ends with this question) follows the pack
    # chronologically, so "that move" references the current focus
    history = conn.execute(
        "SELECT role, content FROM game_chat WHERE game_id=? ORDER BY id DESC "
        "LIMIT ?", (game_id, HISTORY_TURNS)).fetchall()
    # the fallback language (the question itself may be written in the other
    # language — CHAT_LANGUAGE_RULE says to follow the player's message) is
    # the SESSION's language, not the global one
    me = stats._self_player(conn, account)
    lang = llm_config.current_language(conn, me)
    messages = [{"role": "system",
                 "content": CHAT_SYSTEM + "\n\n" + CHAT_LANGUAGE_RULE[lang]},
                {"role": "user",
                 "content": _trim({"game": game_ctx, "player": player_ctx,
                                   "focus_ply": focus_ply})}]
    # chat APIs (llama.cpp, Ollama, OpenAI-compat) accept only
    # system|user|assistant — the stored 'coach' role must map to
    # 'assistant' when replayed (report.chat forwards verbatim)
    messages += [{"role": "assistant" if r["role"] == "coach" else r["role"],
                  "content": r["content"]}
                 for r in reversed(history)]

    reply = chat(messages, conn=conn, max_tokens=1400, self_player_id=me,
                 purpose="chat")
    text = coach._strip_fences(reply or "")
    model = llm_config.resolve(conn, me)["llm_model"]
    digest = json.dumps({"focus_ply": focus_ply,
                         "player_keys": sorted(player_ctx)},
                        separators=(",", ":"))
    conn.execute(
        "INSERT INTO game_chat(game_id,role,content,focus_ply,facts_pack,"
        "created_utc) VALUES (?,'coach',?,?,?,?)",
        (game_id, text, focus_ply, digest, int(time.time() * 1000)))
    conn.commit()
    return {"game_id": game_id, "reply": text, "focus_ply": focus_ply,
            "model": model}


def thread(conn: sqlite3.Connection, game_id: int) -> list[dict]:
    return [{"id": r["id"], "role": r["role"], "content": r["content"],
             "focus_ply": r["focus_ply"], "created_utc": r["created_utc"]}
            for r in conn.execute(
                "SELECT id, role, content, focus_ply, created_utc FROM game_chat "
                "WHERE game_id=? ORDER BY id", (game_id,))]


def clear(conn: sqlite3.Connection, game_id: int) -> None:
    conn.execute("DELETE FROM game_chat WHERE game_id=?", (game_id,))
    conn.commit()
