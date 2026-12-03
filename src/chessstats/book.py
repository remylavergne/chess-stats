"""Personal opening book: what you ACTUALLY play in each opening line,
engine-corrected. Lichess's repertoire trainer / chess.com's opening
explorer, built from your own games instead of a database.

Method (no new tables — derived on the fly, one query):
- every one of my moves before HORIZON_PLY (first 8 moves per side) is
  grouped by the exact position (position table is unique per FEN) it was
  played from — ACROSS openings: transposing into the same position from a
  different opening is the same position, and that is the point;
- the BOOK move at a position is my modal move there; if that modal move is
  a labeled blunder/mistake in at least FIX_ERR_RATIO of my games in the
  position (>= FIX_MIN_VISITS visits, counted across all openings) AND the
  engine's first choice differed, the entry becomes a FIX: the engine's
  move is the recommendation;
- per line (eco+color, >= min_games games): follows/played/of are counted
  INSIDE the line for display and compliance; visits/of_total are the
  cross-opening counts the FIX gate is based on, so rare transposition
  splits no longer hide repeated mistakes. Lines carrying a FIX sort
  first, then worst compliance, so what to repair is always on top;
- the line's move sequence stays contiguous: at each ply the majority
  branch continues the line, deviations after it are simply not in the book.
"""
from __future__ import annotations

import sqlite3
import time

from .stats import _policy, _self_player

HORIZON_PLY = 16      # first 8 moves per side
MIN_GAMES = 5         # line needs this many of my games to enter the book
FIX_ERR_RATIO = 0.5   # modal move errors in >= half the games -> fix it
FIX_MIN_VISITS = 2    # ... but never on a position reached only once


def book(conn: sqlite3.Connection, account: str,
         policy: str = "chesscom_like_v2", min_games: int = MIN_GAMES,
         months: int = 0, time_class: str | None = None) -> dict:
    me, pol = _self_player(conn, account), _policy(conn, policy)
    now_ms = int(time.time() * 1000)
    where, params = ["gp.player_id=? AND g.rules='chess'"], [me]
    if time_class and time_class != "all":
        where.append("g.time_class=?")
        params.append(time_class)
    if months > 0:
        where.append("g.start_utc>=?")
        params.append(now_ms - months * 30 * 86_400_000)

    rows = conn.execute(
        f"""SELECT m.game_id AS game_id, m.ply AS ply, m.uci AS uci,
                   m.san AS san, m.played_position_id AS pos,
                   gp.color AS color, o.eco AS eco, o.name AS name,
                   ml.label AS label,
                   json_extract(ml.reason,'$.engine_best_uci') AS best_uci,
                   json_extract(ml.reason,'$.engine_best_san') AS best_san
            FROM move m
            JOIN game g ON g.id=m.game_id
            JOIN game_player gp ON gp.game_id=g.id AND gp.color =
                 (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
            JOIN opening o ON o.game_id=g.id AND o.eco IS NOT NULL
            LEFT JOIN move_label ml ON ml.move_id=m.id AND ml.policy_id=?
                 AND ml.eval_run_id=(SELECT eval_run_id FROM analysis_state
                                     WHERE game_id=m.game_id AND status='complete')
            WHERE {' AND '.join(where)} AND m.ply<?""",
        [pol, *params, HORIZON_PLY]).fetchall()

    # per-line game counts (all my games of that line, not just the ones
    # whose horizon moves were labeled)
    line_games = {(r["eco"], r["name"], r["color"]): r["n"]
                  for r in conn.execute(
        f"""SELECT o.eco AS eco, o.name AS name, gp.color AS color,
                   COUNT(DISTINCT g.id) AS n
            FROM game g
            JOIN game_player gp ON gp.game_id=g.id
            JOIN opening o ON o.game_id=g.id AND o.eco IS NOT NULL
            WHERE {' AND '.join(where)}
            GROUP BY o.eco, o.name, gp.color""", params)}

    # GLOBAL (position_id, uci) tally — the cross-opening evidence for a
    # repeated mistake: the same position reached via different openings is
    # ONE position for the engine and for you.
    habit: dict[tuple, dict] = {}
    # (eco,name,color,position_id) -> line-local tally of my moves there
    pos: dict[tuple, dict] = {}
    for r in rows:
        h = habit.setdefault((r["pos"], r["uci"]),
                             {"n": 0, "err": 0, "best_uci": None, "best_san": None})
        h["n"] += 1
        if r["label"] in ("blunder", "mistake"):
            h["err"] += 1
        if r["best_uci"] and h["best_uci"] is None:
            h["best_uci"], h["best_san"] = r["best_uci"], r["best_san"]
        st = pos.setdefault((r["eco"], r["name"], r["color"], r["pos"]),
                            {"ply": r["ply"], "n": 0, "moves": {}})
        st["n"] += 1
        mv = st["moves"].setdefault(r["uci"], {"n": 0, "san": r["san"]})
        mv["n"] += 1

    # one book entry per (line, ply): the majority position at that ply
    per_ply: dict[tuple, dict[int, dict]] = {}
    for (eco, name, color, posid), st in pos.items():
        modal = max(st["moves"].items(), key=lambda kv: kv[1]["n"])[0]
        m = st["moves"][modal]
        # follows = how often the RECOMMENDED move was played INSIDE this
        # line (drives compliance); played = how often I play my modal move
        # here (display). The FIX gate is cross-opening: my habit in this
        # position over ALL my games.
        entry = {"ply": st["ply"], "san": m["san"], "kind": "book",
                 "rec_san": m["san"], "follows": m["n"], "played": m["n"],
                 "of": st["n"]}
        h = habit[(posid, modal)]
        if (h["n"] >= FIX_MIN_VISITS and h["err"] >= FIX_ERR_RATIO * h["n"]
                and h["best_uci"] and h["best_uci"] != modal):
            entry["kind"] = "fix"
            entry["rec_san"] = h["best_san"] or h["best_uci"]
            entry["follows"] = st["moves"].get(h["best_uci"], {"n": 0})["n"]
            entry["all_of"], entry["all_err"] = h["n"], h["err"]
        bucket = per_ply.setdefault((eco, name, color), {})
        cur = bucket.get(st["ply"])
        # majority branch wins; on a VISIT TIE a cross-opening FIX takes the
        # slot over a normal head, so repeated habits aren't hidden by the
        # dict-order tiebreak — but a 1-visit fix never displaces a 10-visit
        # majority
        if (cur is None
                or (entry["of"], entry["kind"] == "fix") > (cur["of"], cur["kind"] == "fix")):
            bucket[st["ply"]] = entry

    out_lines = []
    for (eco, name, color), bucket in per_ply.items():
        games = line_games.get((eco, name, color), 0)
        if games < min_games:
            continue
        entries, ply = [], (0 if color == "white" else 1)
        while ply in bucket:                          # contiguous from ply 0/1
            entries.append(bucket[ply])
            ply += 2
        if not entries:
            continue
        follows = sum(e["follows"] for e in entries)
        tries = sum(e["of"] for e in entries)
        out_lines.append({
            "eco": eco, "name": name, "color": color, "games": games,
            "compliance_pct": round(100.0 * follows / tries, 1) if tries else None,
            "fixes": sum(e["kind"] == "fix" for e in entries),
            "moves": [{"ply": e["ply"], "san": e["san"], "kind": e["kind"],
                       "rec_san": e["rec_san"], "follows": e["follows"],
                       "played": e["played"], "of": e["of"],
                       "all_of": e.get("all_of", e["of"]),
                       "all_err": e.get("all_err", 0)} for e in entries],
        })
    # lines carrying a fix come FIRST (it's the actionable part), then
    # worst compliance, then bigger lines
    out_lines.sort(key=lambda l: (l["fixes"] == 0,
                                  l["compliance_pct"]
                                  if l["compliance_pct"] is not None else 101.0,
                                  -l["games"]))
    return {"policy": policy, "horizon_ply": HORIZON_PLY,
            "min_games": min_games, "lines": out_lines}
