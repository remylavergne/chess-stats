"""Game-level coach debrief (LLM narrates, engine judges — D-19).

Same boundary as report.py: labels and win-chance numbers come from
ChessComLikeV2 and are given to the model as final. The model does not
re-grade moves and does not walk the game move by move: it reads the
deterministic facts (label counts, phase quality, key moments with engine
alternatives) and writes what went right, what went wrong, the turning
point, and one thing to drill. One LLM call per game, cached in game_coach.
"""
from __future__ import annotations

import json
import sqlite3
import time

from .explain import MoveFacts, line_to_san, render
from .habit import embed_model
from .labeling import accuracy_from_losses
from . import llm_config
from .report import chat

# dashboard significance: a "missed win" is not an error by the label policy
# (chesscom_like_v2 puts it in excellent/good/inaccuracy) but it gave up a
# clearly winning position: win chance was >=65% before and >=6 points lost.
# Calibrated on this corpus: 327/522 games get >=1, avg 2.3 per game.
MISSED_WIN_BEFORE = 0.65
MISSED_WIN_LOSS = 0.06
NON_ERROR_LABELS = ("brilliant", "best", "excellent", "good", "dubious", "inaccuracy")
MAX_MOMENTS = 12          # costliest errors kept; brilliant is unconditional
MERGE_GAP = 2             # same-side errors within this many plies = one episode
TIME_TROUBLE_MS = 30_000  # clock left AFTER the move

COACH_SYSTEM = """You are a chess coach writing ONE debrief of a full \
recorded game for the player who owns the account. The labels, win-chance \
numbers and engine lines below are GIVEN and final: you never dispute them, \
never re-grade a move, and never invent numbers that are not in the facts. \
Do not narrate the game move by move — a list of every move is useless; \
focus on themes and the handful of moments that decided the game.

Answer in markdown, nothing else:
1. First line: a verdict title of at most 8 words (e.g. "You won the opening, \
lost the middlegame in six moves"). No markdown heading for the title.
2. Then exactly these four `## ` headings, copied VERBATIM (do not append \
or change any words after the heading itself):
   ## What went right
   ## What went wrong
   ## The turning point
   ## One thing to drill
   Under "What went right": the plans and moves that worked, citing specific \
plies. Under "What went wrong": recurring mistakes (not one entry per \
blunder: name the pattern — e.g. hanging pieces in one-move situations, or \
giving up the bishop pair twice) with example plies. Under "The turning \
point": the single moment the game was decided and what the engine line \
shows. Under "One thing to drill": a single concrete practice point grounded \
in these facts, no generic advice.

Rules: second person ("you"). 250-400 words total. Plain prose inside each \
section (you may use one short bullet list where it reads better). Win-chance \
figures in the facts are percentages — use them as stated. Name moves by SAN \
and cite plies as "ply 34". When you quote an engine line (engine_line_san / \
engine_best_san), copy it verbatim as space-separated SAN with no move \
numbers inside (e.g. "Bxb4 Na2 Rxe3 Nxb4") — the interface turns quoted \
lines into lichess links.

The moments list marks each entry's kind (blunder / brilliant / missed_win / \
mistake): a missed_win is NOT an error by the label policy but it gave up a \
clearly winning position — treat it as a lost chance, not a blunder. Entries \
with "time_trouble": true were played under severe clock pressure; say so \
only when the moment is actually flagged."""


def resolve_run(conn: sqlite3.Connection, game_id: int,
                policy: str) -> tuple[int, int]:
    """(policy_id, eval_run_id) for an analyzed game; LookupError otherwise."""
    pol = conn.execute(
        "SELECT id FROM label_policy WHERE name=?", (policy,)).fetchone()
    if not pol:
        raise LookupError(f"policy {policy} not found")
    run = conn.execute(
        """SELECT ml.eval_run_id e FROM move_label ml JOIN move m ON m.id=ml.move_id
           WHERE m.game_id=? AND ml.policy_id=? LIMIT 1""",
        (game_id, pol["id"])).fetchone()
    if not run:
        raise LookupError("game not analyzed")
    return pol["id"], run["e"]


def owner_color(conn: sqlite3.Connection, game_id: int) -> str | None:
    """The account owner's color in a game (None if no self side)."""
    r = conn.execute(
        """SELECT gp.color FROM game_player gp JOIN player p ON p.id=gp.player_id
           WHERE gp.game_id=? AND p.account_id IS NOT NULL LIMIT 1""",
        (game_id,)).fetchone()
    return r["color"] if r else None


def _move_facts(conn: sqlite3.Connection, game_id: int, pol_id: int,
                run_id: int, ply: int) -> dict:
    """Engine facts for one ply (same join as the analysis endpoint) plus the
    deterministic explanation sentences the LLM must not contradict."""
    r = conn.execute(
        """SELECT m.ply, m.san, m.uci, m.piece, m.from_sq, m.to_sq,
                  m.clock_ms, g.time_class,
                  ml.label, ml.wc_before, ml.wc_after, ml.wc_loss, ml.is_sac,
                  ml.is_only_move, ml.found_at_depth, ml.reason,
                  pp.fen AS before_fen, pn.fen AS after_fen,
                  pp.piece_count AS piece_count,
                  ev.pv AS best_line, ev.cp AS cp_before, ev.mate_in AS mate_before
           FROM move m
           JOIN game g ON g.id=m.game_id
           JOIN move_label ml ON ml.move_id=m.id
            AND ml.policy_id=? AND ml.eval_run_id=?
           JOIN position pp ON pp.id=m.played_position_id
           JOIN position pn ON pn.id=m.next_position_id
           LEFT JOIN evaluation ev ON ev.position_id=m.played_position_id
                AND ev.eval_run_id=? AND ev.multipv=1
           WHERE m.game_id=? AND m.ply=?""",
        (pol_id, run_id, run_id, game_id, ply)).fetchone()
    if not r:
        raise LookupError(f"no labeled move at ply {ply}")
    reason = json.loads(r["reason"]) if r["reason"] else {}
    facts = MoveFacts(
        san=r["san"], piece=r["piece"], from_sq=r["from_sq"], to_sq=r["to_sq"],
        label=r["label"], wc_loss=r["wc_loss"], is_only_move=bool(r["is_only_move"]),
        is_sac=bool(r["is_sac"]), found_at_depth=r["found_at_depth"],
        engine_best_san=reason.get("engine_best_san"),
        engine_line_uci=reason.get("engine_line"),
        before_fen=r["before_fen"], after_fen=r["after_fen"],
        gave_check=False)
    line = None
    if r["best_line"]:
        line = line_to_san(r["before_fen"], r["best_line"])
    pc = r["piece_count"]
    clock = r["clock_ms"]
    # daily has no running clock: chess.com stores per-move ELAPSED time in
    # clock_ms, so it is the time spent on the move, never "time left" and
    # never clock pressure.
    is_daily = r["time_class"] == "daily"
    return {
        "ply": ply,
        "color": "white" if ply % 2 == 0 else "black",
        "san": r["san"],
        "uci": r["uci"],
        "label": r["label"],
        "wc_loss_pct": round(100.0 * (r["wc_loss"] or 0.0), 1),
        "engine_best_san": reason.get("engine_best_san"),
        "engine_best_uci": reason.get("engine_best_uci"),
        "engine_line_san": line,
        "before_fen": r["before_fen"],
        "after_fen": r["after_fen"],
        "is_sacrifice": bool(r["is_sac"]),
        "is_only_move": bool(r["is_only_move"]),
        "phase": "opening" if pc >= 28 else "middlegame" if pc >= 16 else "endgame",
        "clock_ms": None if is_daily else clock,
        "move_time_ms": clock if is_daily else None,
        "time_trouble": (not is_daily) and clock is not None
                        and clock < TIME_TROUBLE_MS,
        "engine_facts": render(facts),
    }


def is_missed_win(label: str, wc_before: float, wc_loss: float) -> bool:
    """Quiet-but-costly: not an error by the label policy, but it gave up a
    clearly winning position (calibrated constants above)."""
    return (label in NON_ERROR_LABELS and (wc_before or 0.0) >= MISSED_WIN_BEFORE
            and (wc_loss or 0.0) >= MISSED_WIN_LOSS)


def significant_moments(conn: sqlite3.Connection, game_id: int, pol_id: int,
                        run_id: int) -> list[dict]:
    """Chart markers / narration units, ply order. Brilliant is unconditional;
    errors (blunder, missed win, mistake) compete on real cost: the
    MAX_MOMENTS costliest ones by win-chance loss are kept, and same-side
    errors within MERGE_GAP plies collapse into ONE episode — a single card,
    a single explanation — anchored on the costliest ply with the absorbed
    plies listed in `merged`. Entries {ply, kind[, merged]} with kind in
    blunder/brilliant/missed_win/mistake."""
    # CROSS JOIN pins the join order: driving from move_label_lookup
    # (eval_run_id, policy_id, label) scans the whole eval run (~700k rows).
    rows = conn.execute(
        """SELECT m.ply, ml.label, ml.wc_before, ml.wc_loss
           FROM move m CROSS JOIN move_label ml ON ml.move_id=m.id
           WHERE m.game_id=? AND ml.policy_id=? AND ml.eval_run_id=?""",
        (game_id, pol_id, run_id)).fetchall()
    brilliant: list[dict] = []
    errors: list[dict] = []
    for r in rows:
        if r["label"] == "brilliant":
            brilliant.append({"ply": r["ply"], "kind": "brilliant"})
        elif r["label"] == "blunder" or is_missed_win(
                r["label"], r["wc_before"], r["wc_loss"]):
            kind = "blunder" if r["label"] == "blunder" else "missed_win"
            errors.append({"ply": r["ply"], "kind": kind,
                           "cost": r["wc_loss"] or 0.0})
        elif r["label"] == "mistake":
            errors.append({"ply": r["ply"], "kind": "mistake",
                           "cost": r["wc_loss"] or 0.0})
    # costliest errors kept; the rest ride on the chart labels only
    keep = sorted(sorted(errors, key=lambda e: -e["cost"])[:MAX_MOMENTS],
                  key=lambda e: e["ply"])
    merged: list[dict] = []
    taken = [False] * len(keep)
    for i, e in enumerate(keep):
        if taken[i]:
            continue
        group = [e]
        taken[i] = True
        parity, last = e["ply"] % 2, e["ply"]
        for j in range(i + 1, len(keep)):
            if taken[j] or keep[j]["ply"] % 2 != parity:
                continue  # opponent ply: never in this episode, own groups later
            if keep[j]["ply"] - last > MERGE_GAP:
                break     # sorted: same-side errors only get further away
            group.append(keep[j])
            taken[j] = True
            last = keep[j]["ply"]
        if len(group) == 1:
            merged.append({"ply": e["ply"], "kind": e["kind"]})
        else:
            anchor = max(group, key=lambda x: x["cost"])
            merged.append({
                "ply": anchor["ply"], "kind": anchor["kind"],
                "merged": sorted(x["ply"] for x in group
                                 if x["ply"] != anchor["ply"])})
    return sorted(brilliant + merged, key=lambda m: m["ply"])


def _pattern_hint(conn: sqlite3.Connection, position_id: int) -> str | None:
    """Habit-cluster hint for one played position (same source as the
    analysis endpoint's per-move `pattern`)."""
    r = conn.execute(
        """SELECT hc.label_hint FROM habit_membership hm
           JOIN habit_cluster hc ON hc.id=hm.cluster_id AND hc.model=?
           WHERE hm.position_id=? ORDER BY hm.distance LIMIT 1""",
        (embed_model(conn), position_id)).fetchone()
    return (r["label_hint"] or "general positions") if r else None


def moment_payload(conn: sqlite3.Connection, game_id: int, ply: int,
                   kind: str, policy: str = "chesscom_like_v2",
                   merged: list[int] | None = None) -> dict:
    """All facts for ONE moment + enough game context for one LLM call.
    `merged` = plies absorbed into this episode (same side, nearby): they
    arrive as `neighbours` so the one explanation covers the sequence."""
    pol_id, run_id = resolve_run(conn, game_id, policy)
    facts = _move_facts(conn, game_id, pol_id, run_id, ply)
    g = conn.execute("SELECT result, termination FROM game WHERE id=?",
                     (game_id,)).fetchone()
    owner = owner_color(conn, game_id)
    op = conn.execute("SELECT eco, name FROM opening WHERE game_id=?",
                      (game_id,)).fetchone()
    pid = conn.execute("SELECT played_position_id p FROM move WHERE game_id=? AND ply=?",
                       (game_id, ply)).fetchone()["p"]
    facts["kind"] = kind
    out = {
        "result": g["result"], "termination": g["termination"],
        "owner_color": owner,
        "opening": {"eco": op["eco"], "name": op["name"]} if op else None,
        "moment": facts,
        "pattern": _pattern_hint(conn, pid),
    }
    if merged:
        out["neighbours"] = [
            {k: _move_facts(conn, game_id, pol_id, run_id, p)[k]
             for k in ("ply", "san", "label", "wc_loss_pct")}
            for p in sorted(merged)]
    return out


MOMENT_SYSTEM = """You are a chess coach explaining ONE critical moment of a \
recorded game to the account owner. The label, kind, win-chance numbers and \
engine lines in the facts are GIVEN and final: never dispute or re-grade them, \
never invent numbers that are not in the facts. Explain the WHY, not the \
evaluation — the chart already shows the evaluation.

Answer in plain markdown, nothing else:
1. First line: a verdict title of at most 8 words (e.g. "Bd3 hands over the \
bishop pair"). No heading marks on the title line.
2. Then one prose explanation of 90-140 words. Cover, in natural order: what \
the position was about (the strategic or tactical theme at stake — initiative, \
piece activity, pawn structure, king safety, a concrete tactic); what the \
played move did or missed; what the engine's alternative (name its SAN) \
achieves, with the concrete follow-up from the engine line; and one sentence \
of transferable advice specific enough to act on ("before every recapture, \
check the rook lift one rank up"), never generic ("be more careful").
If kind is "missed_win": the player was clearly winning and this move let the \
win slip without an outright error — say what the winning idea was. If kind \
is "brilliant": explain why the move deserves the badge. If the move belongs \
to the opponent, frame it as what the owner must recognize and respond to. \
If the facts carry "neighbours", this is ONE episode: the anchor move plus \
nearby same-side moves — weave them into the single explanation (name each \
neighbour by its SAN), it is one bad sequence, not separate games.

Rules: second person ("you") for the owner's moves. Percentages are win \
chances — phrase them as percentages. Mention the clock/time-trouble fact \
only when present. No headings, no bullet lists, no preamble."""


def owner_player_id(conn: sqlite3.Connection, game_id: int) -> int | None:
    """The session id that OWNS a game (its canonical self player — every
    game_player "mine" row points at it), or None for a game with no self
    side (browsing an opponent's game). Coach text is generated in, and
    looked up under, that session's language + model settings."""
    r = conn.execute(
        """SELECT gp.player_id AS pid FROM game_player gp
           JOIN player p ON p.id=gp.player_id
           WHERE gp.game_id=? AND p.kind='self' LIMIT 1""",
        (game_id,)).fetchone()
    return r["pid"] if r else None


def generate_moment(conn: sqlite3.Connection, game_id: int, ply: int,
                    kind: str, policy: str = "chesscom_like_v2",
                    force: bool = False,
                    merged: list[int] | None = None) -> dict:
    """One LLM call per moment; cached in moment_coach per language."""
    owner = owner_player_id(conn, game_id)
    lang = llm_config.current_language(conn, owner)
    if not force:
        row = conn.execute(
            "SELECT title, body_md, model, updated_utc FROM moment_coach "
            "WHERE game_id=? AND ply=? AND lang=?",
            (game_id, ply, lang)).fetchone()
        if row:
            return {"game_id": game_id, "ply": ply, "title": row["title"],
                    "body_md": row["body_md"], "model": row["model"],
                    "updated_utc": row["updated_utc"], "cached": True}
    payload = moment_payload(conn, game_id, ply, kind, policy, merged=merged)
    cfg = llm_config.resolve(conn, owner)
    # 1600 was the local-model cap but a reasoning model spends tokens on
    # chain-of-thought before writing: let a higher Settings max_tokens
    # through (chat() also retries once when the budget ran out empty)
    reply = chat(
        [{"role": "system",
          "content": MOMENT_SYSTEM + llm_config.language_instruction(lang)},
         {"role": "user", "content": json.dumps(payload)}],
        conn=conn, max_tokens=max(cfg["max_tokens"], 1600),
        self_player_id=owner, purpose="moment")
    model = cfg["llm_model"]
    text = _strip_fences(reply or "")
    lines = text.split("\n", 1)
    title = lines[0].strip() if len(lines) == 2 else None
    body = lines[1].strip() if len(lines) == 2 else text
    now = int(time.time() * 1000)
    conn.execute(
        "INSERT OR REPLACE INTO moment_coach"
        "(game_id,ply,model,title,body_md,stats_payload,lang,updated_utc) "
        "VALUES (?,?,?,?,?,?,?,?)",
        (game_id, ply, model, title or None, body, json.dumps(payload),
         lang, now))
    conn.commit()
    return {"game_id": game_id, "ply": ply, "title": title or None,
            "body_md": body, "model": model, "updated_utc": now,
            "cached": False}


def moments_to_narrate(conn: sqlite3.Connection, game_id: int,
                       pol_id: int, run_id: int) -> list[dict]:
    """Which significant moments get an LLM explanation: every moment on the
    owner's side, plus opponent BRILLIANTS only (worth recognizing when they
    land on you). Opponent blunders/mistakes/missed wins stay as chart
    markers (engine facts, free): paying the coach model to essay on their
    errors was ~47 % of the calls (188/403 corpus rows) and teaches less
    than it costs. A game with no self side (browsing) keeps everything."""
    sig = significant_moments(conn, game_id, pol_id, run_id)
    color = owner_color(conn, game_id)
    if color is None:
        return sig
    return [m for m in sig
            if ("white" if m["ply"] % 2 == 0 else "black") == color
            or m["kind"] == "brilliant"]


def generate_moments(conn: sqlite3.Connection, game_id: int,
                     policy: str = "chesscom_like_v2", force: bool = False,
                     progress_cb=None) -> list[dict]:
    """Generate every narration-worthy moment's explanation, sequentially;
    each row commits on its own so partial results are usable. progress_cb
    (done, total, ply) for callers that poll. One moment failing (a reasoning
    model can exhaust its token budget on a hard prompt) does not starve the
    rest: failures are collected and reported together at the end."""
    pol_id, run_id = resolve_run(conn, game_id, policy)
    moments = moments_to_narrate(conn, game_id, pol_id, run_id)
    out = []
    failures: list[tuple[int, str]] = []
    for i, m in enumerate(moments):
        try:
            out.append(generate_moment(conn, game_id, m["ply"], m["kind"],
                                       policy, force=force,
                                       merged=m.get("merged")))
        except Exception as e:  # keep going: the other moments still matter
            failures.append((m["ply"], repr(e)))
        if progress_cb:
            progress_cb(i + 1, len(moments), m["ply"])
    if failures:
        detail = "; ".join(f"ply {ply}: {err[:160]}" for ply, err in failures)
        raise RuntimeError(
            f"{len(failures)} of {len(moments)} moments failed — {detail}")
    return out


def cached_moments(conn: sqlite3.Connection, game_id: int) -> dict[int, dict]:
    """Cached explanations for the game's session language, keyed by ply."""
    rows = conn.execute(
        "SELECT ply, title, body_md, model, updated_utc FROM moment_coach "
        "WHERE game_id=? AND lang=?",
        (game_id, llm_config.current_language(
            conn, owner_player_id(conn, game_id)))).fetchall()
    return {r["ply"]: {"ply": r["ply"], "title": r["title"],
                       "body_md": r["body_md"], "model": r["model"],
                       "updated_utc": r["updated_utc"]} for r in rows}


def set_request_status(conn: sqlite3.Connection, game_id: int, status: str,
                       error: str | None = None) -> None:
    now = int(time.time() * 1000)
    conn.execute(
        """INSERT INTO coach_request(game_id,status,error,progress,requested_utc,updated_utc)
           VALUES (?,?,?,NULL,?,?)
           ON CONFLICT(game_id) DO UPDATE SET status=excluded.status,
             error=excluded.error, updated_utc=excluded.updated_utc,
             progress=CASE WHEN excluded.status='running'
                           THEN coach_request.progress ELSE NULL END""",
        (game_id, status, error, now, now))
    conn.commit()


def set_request_progress(conn: sqlite3.Connection, game_id: int,
                         done: int, total: int) -> None:
    """Live moment-generation progress (done/total) for an active request;
    read by GET /activity/active for the global activity indicator."""
    conn.execute(
        "UPDATE coach_request SET progress=?, updated_utc=? "
        "WHERE game_id=? AND status IN ('queued','running')",
        (json.dumps({"done": int(done), "total": int(total)}),
         int(time.time() * 1000), game_id))
    conn.commit()


def get_request_status(conn: sqlite3.Connection, game_id: int) -> dict | None:
    r = conn.execute("SELECT * FROM coach_request WHERE game_id=?",
                     (game_id,)).fetchone()
    return dict(r) if r else None


def debrief_payload(conn: sqlite3.Connection, game_id: int,
                    policy: str = "chesscom_like_v2") -> dict:
    """Whole-game facts for one LLM call: aggregate quality, phase profile,
    the account owner's label mix, key moments with engine alternatives."""
    pol_id, run_id = resolve_run(conn, game_id, policy)
    g = conn.execute(
        "SELECT result, termination, moves_ply FROM game WHERE id=?",
        (game_id,)).fetchone()
    if not g:
        raise LookupError("game not found")
    # which side is the account owner (the player linked to an account)
    owner = owner_color(conn, game_id)

    losses: dict[str, list[float]] = {"white": [], "black": []}
    label_counts: dict[str, dict[str, int]] = {"white": {}, "black": {}}
    phase_rows: dict[str, dict[str, list]] = {
        c: {p: [] for p in ("opening", "middlegame", "endgame")}
        for c in ("white", "black")}
    for r in conn.execute(
            """SELECT m.ply, ml.wc_loss, ml.label, pp.piece_count
               FROM move m
               JOIN move_label ml ON ml.move_id=m.id
                AND ml.policy_id=? AND ml.eval_run_id=?
               JOIN position pp ON pp.id=m.played_position_id
               WHERE m.game_id=?""", (pol_id, run_id, game_id)):
        color = "white" if r["ply"] % 2 == 0 else "black"
        losses[color].append(r["wc_loss"])
        lc = label_counts[color]
        lc[r["label"]] = lc.get(r["label"], 0) + 1
        pc = r["piece_count"]
        ph = "opening" if pc >= 28 else "middlegame" if pc >= 16 else "endgame"
        phase_rows[color][ph].append((r["label"], r["wc_loss"]))
    phases = {}
    for color, by_phase in phase_rows.items():
        phases[color] = {}
        for ph, items in by_phase.items():
            if not items:
                continue
            tally: dict[str, int] = {}
            for lab, loss in items:
                tally[lab] = tally.get(lab, 0) + 1
            grade = max(tally, key=lambda l: (tally[l], l == "blunder"))
            phases[color][ph] = {
                "plies": len(items),
                "avg_wc_loss_pct": round(100.0 * sum(l or 0.0 for _, l in items)
                                         / len(items), 1),
                "grade": grade}
    op = conn.execute(
        "SELECT eco, name FROM opening WHERE game_id=?", (game_id,)).fetchone()
    # same significance as the dashboard markers (blunders, brilliants, missed
    # wins, then worst mistakes) so the debrief never contradicts the chart
    moments = []
    for sig in significant_moments(conn, game_id, pol_id, run_id):
        facts = _move_facts(conn, game_id, pol_id, run_id, sig["ply"])
        facts["kind"] = sig["kind"]
        moments.append(facts)
    return {
        "result": g["result"], "termination": g["termination"],
        "owner_color": owner,
        "opening": {"eco": op["eco"], "name": op["name"]} if op else None,
        "accuracy": {c: round(accuracy_from_losses(v), 1) if v else 0.0
                     for c, v in losses.items()},
        "label_counts": label_counts,
        "phases": phases,
        "moments": moments,
    }


def _strip_fences(text: str) -> str:
    lines = [ln for ln in text.strip().splitlines()
             if not ln.strip().startswith("```")]
    return "\n".join(lines).strip()


def generate_debrief(conn: sqlite3.Connection, game_id: int,
                     policy: str = "chesscom_like_v2",
                     force: bool = False) -> dict:
    """One LLM call per game; result cached in game_coach per language."""
    owner = owner_player_id(conn, game_id)
    lang = llm_config.current_language(conn, owner)
    if not force:
        row = conn.execute(
            "SELECT title, body_md, model, updated_utc FROM game_coach "
            "WHERE game_id=? AND lang=?", (game_id, lang)).fetchone()
        if row:
            return {"game_id": game_id, "title": row["title"],
                    "body_md": row["body_md"], "model": row["model"],
                    "updated_utc": row["updated_utc"], "cached": True}
    facts = debrief_payload(conn, game_id, policy)
    cfg = llm_config.resolve(conn, owner)
    # 3400: the reasoning model spends tokens on chain-of-thought; 2200
    # truncated a live report mid-section. A higher Settings max_tokens wins.
    reply = chat(
        [{"role": "system",
          "content": COACH_SYSTEM + llm_config.language_instruction(lang)},
         {"role": "user", "content": json.dumps(facts)}],
        conn=conn, max_tokens=max(cfg["max_tokens"], 3400),
        self_player_id=owner, purpose="debrief")
    model = cfg["llm_model"]
    text = _strip_fences(reply or "")
    lines = text.split("\n", 1)
    title = lines[0].strip() if len(lines) == 2 else None
    body = lines[1].strip() if len(lines) == 2 else text
    now = int(time.time() * 1000)
    conn.execute(
        "INSERT OR REPLACE INTO game_coach"
        "(game_id,model,title,body_md,stats_payload,lang,updated_utc) "
        "VALUES (?,?,?,?,?,?,?)",
        (game_id, model, title or None, body, json.dumps(facts), lang, now))
    conn.commit()
    return {"game_id": game_id, "title": title or None, "body_md": body,
            "model": model, "updated_utc": now, "cached": False}


def cached_debrief(conn: sqlite3.Connection, game_id: int) -> dict | None:
    row = conn.execute(
        "SELECT title, body_md, model, updated_utc FROM game_coach "
        "WHERE game_id=? AND lang=?",
        (game_id, llm_config.current_language(
            conn, owner_player_id(conn, game_id)))).fetchone()
    if not row:
        return None
    return {"game_id": game_id, "title": row["title"], "body_md": row["body_md"],
            "model": row["model"], "updated_utc": row["updated_utc"]}
