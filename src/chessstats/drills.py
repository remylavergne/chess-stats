"""Drill mode: spaced-repetition practice on YOUR OWN blunders.

Every blunder/mistake in a completed analysis run already carries the engine's
first choice in move_label.reason (engine_best_uci) and its win-chance before
the move (wc_before) — so a drill costs one engine call ONLY for grading the
attempted move (depth 16 multipv 1 on the resulting position), the same cost
as labeling one move. No new eval runs are created.

SRS = simple Leitner ladder (interval_min):
  hit : 0 -> 10min -> 1d -> 3d -> 7d -> 14d -> 30d (mastered, still monthly)
  miss: back to 10min, lapses++
  the graded solve time modulates the climb: <=5s skips a rung (2 up),
  >=30s holds the rung (floor 10min); unknown time climbs one.
Queue order: priority boost ("drill this pattern") dealt first, then
due-now (most-lapsed first), then never-drilled worst-loss first, then the
soonest upcoming so the UI can show "ready in Xh".
"""
from __future__ import annotations

import datetime
import json
import time

import chess

from .labeling import ChessComLikeV2
from .stats import _policy, _self_player
from . import gameno

DRILL_DEPTH = 16                       # == STANDARD_PARAMS depth: grading
                                       # uses the same strength as the labels
# the Leitner ladder as an ordered list: index = rung, value = minutes
_LADDER = [0, 10, 1440, 4320, 10080, 20160, 43200]
MASTERED_MIN = _LADDER[-1]             # 30d ladder top
_MISS_INTERVAL = 10
FAST_SOLVE_MS = 5_000                  # solved in <=5s: the pattern is
                                       # instant — skip a rung on the way up
SLOW_SOLVE_MS = 30_000                 # solved but >=30s: hold the rung
                                       # instead of climbing (floor 10min)


def _ensure_row(conn, move_id: int) -> None:
    conn.execute(
        "INSERT OR IGNORE INTO drill_state(move_id,due_utc,lapses,successes,"
        "interval_min) VALUES (?,0,0,0,0)", (move_id,))


def _spread_same_game(rows, cap_per_game: int = 3):
    """Keep the SRS order but stop one game from stacking near-identical
    cards: adjacent blunders in the same game differ only by the piece you
    just dropped, so back-to-back they read as the same drill repeated.
    A game contributes at most `cap_per_game` reps to a deck, and the deck
    never shows the same game twice in a row — reps are dealt one at a
    time, most-represented game first (ties break by SRS priority), which
    pushes apart every pair unless pigeonhole forces it (one game holding
    more reps than all the others combined). Priority order within a game
    is untouched."""
    kept, count = [], {}
    for r in rows:
        if count.get(r["game_id"], 0) < cap_per_game:
            kept.append(r)
            count[r["game_id"]] = count.get(r["game_id"], 0) + 1
    rem = {}
    for r in kept:
        rem[r["game_id"]] = rem.get(r["game_id"], 0) + 1
    out, rest, prev = [], list(kept), None
    while rest:
        bi, best = None, 0
        for k, r in enumerate(rest):
            g = r["game_id"]
            if g != prev and rem[g] > best:
                bi, best = k, rem[g]
        if bi is None:                    # only prev's game left: unavoidable
            bi = 0
        r = rest.pop(bi)
        out.append(r)
        prev = r["game_id"]
        rem[prev] -= 1
    return out


def queue(conn, account: str, limit: int = 20,
          policy: str = "chesscom_like_v2") -> dict:
    """Drill deck for the account: due + never-drilled first."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    now = int(time.time() * 1000)
    base = """
        SELECT ml.move_id AS move_id, m.game_id AS game_id, m.ply AS ply,
               pp.fen AS before_fen, gp.color AS color,
               m.san AS played_san, ml.label AS label,
               ml.wc_loss AS wc_loss, ml.wc_before AS wc_before,
               ml.found_at_depth AS found_at_depth,
               json_extract(ml.reason,'$.engine_best_uci') AS best_uci,
               json_extract(ml.reason,'$.engine_line') AS engine_line,
               COALESCE(ds.due_utc,0) AS due_utc, COALESCE(ds.lapses,0) AS lapses,
               COALESCE(ds.successes,0) AS successes,
               COALESCE(ds.interval_min,0) AS interval_min,
               COALESCE(ds.priority,0) AS priority,
               o.eco AS eco, o.name AS opening,
               pm.uci AS prev_uci
        FROM move_label ml
        JOIN move m ON m.id=ml.move_id
        JOIN game g ON g.id=m.game_id AND g.rules='chess'
        JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
             AND (m.ply % 2 = 0) = (gp.color='white')
        JOIN position pp ON pp.id=m.played_position_id
        LEFT JOIN move pm ON pm.game_id=m.game_id AND pm.ply=m.ply-1
        LEFT JOIN drill_state ds ON ds.move_id=m.id
        LEFT JOIN opening o ON o.game_id=g.id
        WHERE ml.policy_id=? AND ml.label IN ('blunder','mistake')
          AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                              WHERE game_id=g.id AND status='complete')
          AND json_extract(ml.reason,'$.engine_best_uci') IS NOT NULL"""
    # tier 0: drilled & due; tier 1: never drilled (worst first);
    # tier 2: future — kept only to top up a short deck.
    # inside tier 0: priority boost ("drill this pattern") first.
    # inside tier 1 only: depth-1 oversights first — 57 % of this deck's best
    # moves were one-ply visible (found_at_depth=1): pure recognition gaps,
    # the highest-ROI reps. NULLs (older label runs) sort last via COALESCE.
    rows = conn.execute(
        base + """
        ORDER BY CASE WHEN ds.due_utc IS NULL THEN 1
                      WHEN ds.due_utc <= ? THEN 0 ELSE 2 END,
                 CASE WHEN ds.due_utc IS NOT NULL AND ds.due_utc <= ?
                           THEN COALESCE(ds.priority,0) ELSE 0 END DESC,
                 CASE WHEN ds.due_utc IS NULL
                           AND COALESCE(ml.found_at_depth,999)=1 THEN 0 ELSE 1 END,
                 ds.lapses DESC, ds.due_utc ASC, ml.wc_loss DESC
        LIMIT ?""", (me, pol, now, now, max(limit * 4, 40))).fetchall()
    # priority items deal first — the focus session outranks the same-game
    # spread; the rest of the deck keeps the spread untouched
    hot = [r for r in rows if r["priority"]]
    rest = _spread_same_game([r for r in rows if not r["priority"]])
    rows = (hot + rest)[:limit]
    nums = gameno.numbering(conn, me)
    items = []
    for r in rows:
        tier2 = r["interval_min"] > 0 and r["due_utc"] > now
        items.append({
            "move_id": r["move_id"], "game_id": r["game_id"],
            "my_game_no": nums.get(r["game_id"]), "ply": r["ply"],
            "before_fen": r["before_fen"], "color": r["color"],
            "played_san": r["played_san"], "label": r["label"],
            "wc_loss": round(r["wc_loss"], 4),
            "best_uci": r["best_uci"], "engine_line": r["engine_line"], "eco": r["eco"], "opening": r["opening"],
            "lapses": r["lapses"], "successes": r["successes"],
            "found_at_depth": r["found_at_depth"],
            # the opponent's move that produced this position — the board
            # tints its from/to squares so the threat/cause is visible
            "prev_uci": r["prev_uci"],
            "due_in_min": None if not tier2 else (r["due_utc"] - now) // 60000,
            "scheduled": tier2,
            "priority": bool(r["priority"]),
        })
    return {"items": items}


def attempt(conn, pool, account: str, move_id: int, uci: str,
            practice: bool = False,
            policy: str = "chesscom_like_v2",
            solve_ms: int | None = None) -> dict:
    """Grade one attempt against the cached position + one fresh engine line.

    Loss = wc_before (stored mover-POV) - wc_after(mover-POV of the attempted
    move), i.e. exactly the labeling metric; verdict bands come from the same
    ChessComLikeV2 policy the labels use.
    solve_ms: wall time on the client from card open to the graded move (None
    for practice replays); clamped, then kept on drill_state (last attempt)
    and summed on drill_day (hits only) for the average-solve progression.
    """
    me, pol = _self_player(conn, account), _policy(conn, policy)
    r = conn.execute(
        """SELECT ml.wc_before AS wc_before, m.game_id AS game_id, m.ply AS ply,
                  pp.fen AS before_fen, gp.color AS color,
                  json_extract(ml.reason,'$.engine_best_uci') AS best_uci
           FROM move_label ml
           JOIN move m ON m.id=ml.move_id
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
                AND (m.ply % 2 = 0) = (gp.color='white')
           JOIN position pp ON pp.id=m.played_position_id
           WHERE ml.move_id=? AND ml.policy_id=? AND ml.eval_run_id=(
                 SELECT eval_run_id FROM analysis_state
                 WHERE game_id=m.game_id AND status='complete')
             AND ml.label IN ('blunder','mistake')""",
        (me, move_id, pol)).fetchone()
    if not r or not r["best_uci"]:
        raise KeyError("drill not found")
    board = chess.Board(r["before_fen"])
    try:
        mv = board.parse_uci(uci)
    except ValueError:
        # chessground's move event carries no promotion piece; a bare
        # e7e8-style uci is only ever meant as queen promotion here
        if uci[-2] in "abcdefgh" and uci[-1] in "18":
            try:
                mv = board.parse_uci(uci + "q")
            except ValueError:
                raise ValueError("illegal move for this position")
        else:
            raise ValueError("illegal move for this position")
    board.push(mv)
    after_fen = board.fen()

    pol_obj = ChessComLikeV2()
    if board.is_checkmate():
        # mover just delivered mate; engine emits no info lines on terminal
        # positions, so settle it from the board (0.999 = wc_from_cp's mate)
        wc_after = 0.999
    elif board.is_stalemate() or board.is_insufficient_material() or \
            board.can_claim_draw():
        wc_after = 0.5
    else:
        res = pool.evaluate_batch([(after_fen, DRILL_DEPTH, 1)])[
            (after_fen, 1)]
        if not res:
            # engine refused or emitted nothing for the after position: the
            # item can't be graded; surface as a retryable 422, not a crash
            raise ValueError(f"position not engine-evaluable: {after_fen}")
        ev = res[0]
        # eval at after_fen is opponent-POV; mover POV flips it (mate sign too)
        wc_after = 1.0 - pol_obj.wc(ev.cp, ev.mate_in)
    loss = max(0.0, r["wc_before"] - wc_after)
    if uci == r["best_uci"]:
        verdict = "best"
    # same bands as ChessComLikeV2.classify (played != best branch)
    elif loss <= pol_obj.EXCELLENT:
        verdict = "excellent"
    elif loss <= pol_obj.GOOD:
        verdict = "good"
    elif loss < pol_obj.INACCURACY:
        verdict = "inaccuracy"
    elif loss < pol_obj.MISTAKE:
        verdict = "mistake"
    else:
        verdict = "blunder"
    best_board = chess.Board(r["before_fen"])
    best_san = best_board.san(chess.Move.from_uci(r["best_uci"]))

    now = int(time.time() * 1000)
    hit = verdict in ("best", "excellent", "good")
    # an idle/backgrounded tab must not poison the speed stats: a "solve"
    # longer than 10 minutes is not a solve
    if solve_ms is not None:
        solve_ms = max(0, min(int(solve_ms), 600_000))
    if not practice:
        # daily tally for the streak (practice replays don't count); solved
        # times are summed per day (hits only) so the average can progress
        conn.execute(
            """INSERT INTO drill_day(day, drills, hits, solve_ms, solve_n)
               VALUES(?,?,?,?,?)
               ON CONFLICT(day) DO UPDATE SET drills=drills+1,
                                              hits=hits+excluded.hits,
                                              solve_ms=solve_ms+excluded.solve_ms,
                                              solve_n=solve_n+excluded.solve_n""",
            (time.strftime("%Y-%m-%d", time.localtime(now / 1000)), 1,
             1 if hit else 0,
             solve_ms if (hit and solve_ms is not None) else 0,
             1 if (hit and solve_ms is not None) else 0))
    climb = None                           # rungs gained on the graded climb

    if practice:
        # redo after a verdict: the answer arrow is already on screen, so this
        # rep grades but must NOT move the SRS schedule of the real attempt
        row = conn.execute("SELECT interval_min FROM drill_state WHERE move_id=?",
                           (move_id,)).fetchone()
        interval = row["interval_min"] if row else _MISS_INTERVAL
    else:
        _ensure_row(conn, move_id)
        cur = conn.execute(
            "SELECT lapses, successes, interval_min, last_solve_ms FROM drill_state "
            "WHERE move_id=?", (move_id,)).fetchone()
        if hit:
            # adaptive climb: an instant solve skips a rung, a slow one holds
            # the rung — a solved card never goes due immediately (floor 10min)
            steps = 1
            if solve_ms is not None:
                if solve_ms <= FAST_SOLVE_MS:
                    steps = 2
                elif solve_ms >= SLOW_SOLVE_MS:
                    steps = 0
            rung = (_LADDER.index(cur["interval_min"])
                    if cur["interval_min"] in _LADDER else 0)
            interval = _LADDER[min(rung + steps, len(_LADDER) - 1)]
            if steps == 0:
                interval = max(interval, _MISS_INTERVAL)
            climb = steps
            conn.execute(
                """UPDATE drill_state SET successes=successes+1, interval_min=?,
                          due_utc=?, last_utc=?, last_result='hit', priority=0,
                          last_solve_ms=? WHERE move_id=?""",
                (interval, now + interval * 60000, now,
                 solve_ms if solve_ms is not None else cur["last_solve_ms"], move_id))
        else:
            interval = _MISS_INTERVAL
            conn.execute(
                """UPDATE drill_state SET lapses=lapses+1, interval_min=?,
                          due_utc=?, last_utc=?, last_result='miss', priority=0,
                          last_solve_ms=? WHERE move_id=?""",
                (interval, now + interval * 60000, now,
                 solve_ms if solve_ms is not None else cur["last_solve_ms"], move_id))
        conn.commit()
    return {
        "move_id": move_id, "verdict": verdict,
        "wc_loss": round(loss, 4),
        "best_uci": r["best_uci"], "best_san": best_san,
        "user_uci": uci, "after_fen": after_fen,
        "hit": hit, "interval_min": interval,
        "climb": climb,
        "solve_ms": solve_ms,
    }


def focus(conn, account: str, moves: list[dict],
          policy: str = "chesscom_like_v2") -> dict:
    """One-shot queue boost: "drill this pattern" from the habits page.

    Each {game_id, ply} resolves to the account's own move; eligible ones
    (blunder/mistake with a known engine best on a complete analysis — the
    deck's own criteria) get priority=1 and due=now, so the next queue fetch
    deals them first. The boost is consumed by the next graded attempt.
    Non-eligible or foreign moves are counted, never boosted."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    now = int(time.time() * 1000)
    boosted = skipped = 0
    for mv in moves:
        r = conn.execute(
            """SELECT m.id AS id FROM move m
               JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
               JOIN game g ON g.id=m.game_id AND g.rules='chess'
               JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
                    AND (m.ply % 2 = 0) = (gp.color='white')
               WHERE m.game_id=? AND m.ply=?
                 AND ml.label IN ('blunder','mistake')
                 AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                     WHERE game_id=g.id AND status='complete')
                 AND json_extract(ml.reason,'$.engine_best_uci') IS NOT NULL""",
            (pol, me, mv["game_id"], mv["ply"])).fetchone()
        if not r:
            skipped += 1
            continue
        _ensure_row(conn, r["id"])
        conn.execute("UPDATE drill_state SET priority=1, due_utc=? WHERE move_id=?",
                     (now, r["id"]))
        boosted += 1
    conn.commit()
    return {"boosted": boosted, "skipped": skipped}


def stats(conn, account: str, policy: str = "chesscom_like_v2") -> dict:
    """Deck summary for the drills header."""
    me, pol = _self_player(conn, account), _policy(conn, policy)
    now = int(time.time() * 1000)
    counts = conn.execute(
        """SELECT COUNT(*) AS candidates,
                  SUM(CASE WHEN ds.move_id IS NULL THEN 1 ELSE 0 END) AS fresh,
                  SUM(CASE WHEN ds.due_utc <= ? THEN 1 ELSE 0 END) AS due,
                  SUM(CASE WHEN ds.interval_min >= ? THEN 1 ELSE 0 END) AS mastered
           FROM move_label ml
           JOIN move m ON m.id=ml.move_id
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
                AND (m.ply % 2 = 0) = (gp.color='white')
           LEFT JOIN drill_state ds ON ds.move_id=m.id
           WHERE ml.policy_id=? AND ml.label IN ('blunder','mistake')
             AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=g.id AND status='complete')
             AND json_extract(ml.reason,'$.engine_best_uci') IS NOT NULL""",
        (now, MASTERED_MIN, me, pol)).fetchone()
    # all-time graded attempts come from drill_day, not the last result per
    # card: drill_state only keeps 15 cards, drill_day keeps every attempt
    alltime = conn.execute(
        "SELECT COALESCE(SUM(drills),0) AS attempts,"
        " COALESCE(SUM(hits),0) AS hits FROM drill_day").fetchone()
    out = {"candidates": counts["candidates"], "fresh": counts["fresh"] or 0,
           "due": counts["due"] or 0, "mastered": counts["mastered"] or 0,
           "hits": alltime["hits"],
           "misses": alltime["attempts"] - alltime["hits"]}
    # depth-1 share of the deck: best move was ONE ply deep — pure blindness
    out["depth1"] = conn.execute(
        """SELECT COUNT(*) FROM move_label ml
           JOIN move m ON m.id=ml.move_id
           JOIN game g ON g.id=m.game_id AND g.rules='chess'
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
                AND (m.ply % 2 = 0) = (gp.color='white')
           WHERE ml.policy_id=? AND ml.label IN ('blunder','mistake')
             AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                 WHERE game_id=g.id AND status='complete')
             AND json_extract(ml.reason,'$.engine_best_uci') IS NOT NULL
             AND ml.found_at_depth=1""", (me, pol)).fetchone()[0]
    out.update(streak(conn))
    return out


def streak(conn) -> dict:
    """Consecutive local days with >=1 graded drill. Today not yet drilled does
    NOT break the run (grace); any earlier gap does."""
    rows = conn.execute("SELECT day, drills, hits, solve_ms, solve_n FROM drill_day "
                        "ORDER BY day DESC LIMIT 400").fetchall()
    tally = {r["day"]: r for r in rows}
    today = datetime.date.today()
    key = lambda d: d.isoformat()

    # grace: anchor the run at today if drilled, else yesterday
    start = today if key(today) in tally else today - datetime.timedelta(1)
    current = 0
    d = start
    while key(d) in tally:                 # today not drilled yet: current==0
        current += 1
        d -= datetime.timedelta(1)

    longest = run = 0
    prev = None
    for r in sorted(rows, key=lambda r: r["day"]):
        day = datetime.date.fromisoformat(r["day"])
        run = run + 1 if prev and (day - prev).days == 1 else 1
        longest = max(longest, run)
        prev = day
    t = tally.get(key(today))
    history = []
    for off in range(13, -1, -1):          # last 14 days, zeros included
        r = tally.get(key(today - datetime.timedelta(off)))
        day = key(today - datetime.timedelta(off))
        entry = {"day": day,
                 "drills": r["drills"] if r else 0,
                 "hits": r["hits"] if r else 0}
        # average solve time on solved (hit) drills that day, ms; None when
        # nothing solved — the sparkline stays hidden for that day
        if r and r["solve_n"]:
            entry["solve_avg_ms"] = round(r["solve_ms"] / r["solve_n"])
        history.append(entry)
    return {"streak": current, "longest_streak": max(longest, current),
            "today_drills": t["drills"] if t else 0,
            "today_hits": t["hits"] if t else 0,
            "days_active": len(rows), "history": history,
            "solve_ms": t["solve_ms"] if t else 0,
            "solve_n": t["solve_n"] if t else 0,
            "today_solve_avg_ms": (round(t["solve_ms"] / t["solve_n"])
                                   if t and t["solve_n"] else None)}
