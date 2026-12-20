"""Opening library: every opening the account has actually played gets a
documentation row (created on first view) that holds the user's own note and
a cached LLM explanation, plus a visual "schema" built from the lichess
`chess-openings` book already shipped for ingest (data/openings.tsv) and the
account's own games in that line.

Read-only aggregation (list/detail) + two writes: save_note (user note) and
explain_opening (LLM call cached per language, same pipeline as the coach).
"""
from __future__ import annotations

import io
import json
import sqlite3
import time

import chess
import chess.pgn

from . import llm_config, opening, report, stats

START_FEN = chess.STARTING_FEN

OPENING_SYSTEM = """You are a chess coach explaining an opening to a beginner
who is visual and does not read chess notation fluently. Use ONLY the facts
given (eco, name, book line, the player's stats, and their repeated mistake
with its move, the engine's better move and the moves that led there). Do not
invent other variations.

Structure the reply as markdown with these sections, in this order:
- "## What this opening is" — 2-3 plain sentences: what the first moves do and
  where the pieces end up (mention the squares and pieces by name).
- "## The ideas" — what White is trying to do and what the other side is
  trying to do; name the key squares/pieces concretely.
- "## Your repeated mistake" — only when a repeated mistake is given: explain
  in plain words why the move you keep playing is bad (what it allows) and
  what the engine's move does instead. Cite the move by name (e.g. "Be7") and
  its move number.
- "## What to remember" — 2-3 short rules of thumb for playing this opening.

Be concrete and visual, no filler, 220-320 words. Second person."""


def _book_sans(pgn: str) -> list[str]:
    """SAN moves of a book PGN line (empty on parse failure)."""
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None or game.errors:
        return []
    board = game.board()
    out: list[str] = []
    for mv in game.mainline_moves():
        try:
            out.append(board.san(mv))
        except Exception:
            break
        board.push(mv)
    return out


def _timeline(pgn: str) -> dict:
    """Playable line: start position + one entry per move with the SAN and
    the FEN after it (index k in `moves` = position after move k)."""
    game = chess.pgn.read_game(io.StringIO(pgn))
    moves: list[dict] = []
    if game is not None and not game.errors:
        board = game.board()
        for ply, mv in enumerate(game.mainline_moves()):
            try:
                san = board.san(mv)
            except Exception:
                break
            board.push(mv)
            moves.append({"ply": ply, "san": san, "fen": board.fen()})
    return {"pgn": pgn, "start_fen": START_FEN, "moves": moves}


def _pick_book_pgn(entries: list[str], example_san: list[str]) -> str | None:
    """Prefer the book line sharing the longest prefix with the example game
    (so the schema matches what the player actually plays); tie-break on the
    longer line. Falls back to the longest line."""
    best: str | None = None
    best_key: tuple[int, int] | None = None
    for pgn in entries:
        sans = _book_sans(pgn)
        common = 0
        for a, b in zip(sans, example_san):
            if a != b:
                break
            common += 1
        key = (common, len(sans))
        if best_key is None or key > best_key:
            best_key, best = key, pgn
    return best


def _numbered_san(sequence: list[dict]) -> str:
    """[{ply, san}] -> '1. e4 d5 2. Nf3'."""
    parts: list[str] = []
    for s in sequence:
        ply = s["ply"]
        if ply % 2 == 0:
            parts.append(f"{ply // 2 + 1}. {s['san']}")
        else:
            parts.append(s["san"])
    return " ".join(parts)


def _result_pov(result: str | None, my_color: str | None) -> str | None:
    if result == "draw":
        return "draw"
    if result in ("white", "black") and my_color:
        return "win" if result == my_color else "loss"
    return None


def _line_summary(conn: sqlite3.Connection, me: int,
                  eco: str, name: str) -> dict | None:
    return conn.execute(
        """SELECT COUNT(DISTINCT g.id) AS games,
                  SUM(CASE WHEN (gp.color='white' AND g.result='white')
                             OR (gp.color='black' AND g.result='black')
                      THEN 1 ELSE 0 END) AS wins,
                  SUM(CASE WHEN g.result='draw' THEN 1 ELSE 0 END) AS draws,
                  MAX(g.start_utc) AS last_utc
           FROM opening o
           JOIN game g ON g.id=o.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
           WHERE o.eco=? AND o.name=?""",
        (me, eco, name)).fetchone()


def list_openings(conn: sqlite3.Connection, account: str,
                  policy: str = "chesscom_like_v2",
                  min_games: int = 1, detail_limit: int = 12) -> dict:
    """Every opening the account has played (≥ min_games), biggest first, with
    the go-wrong share and the repeated first error per line. The first
    `detail_limit` lines also carry the position/sequence detail (used for the
    thumbnail boards) so the list stays cheap for large repertoires."""
    me = stats._self_player(conn, account)
    rows = conn.execute(
        """SELECT o.eco AS eco, o.name AS name,
                  COUNT(DISTINCT g.id) AS games,
                  SUM(CASE WHEN (gp.color='white' AND g.result='white')
                             OR (gp.color='black' AND g.result='black')
                      THEN 1 ELSE 0 END) AS wins,
                  SUM(CASE WHEN g.result='draw' THEN 1 ELSE 0 END) AS draws,
                  MAX(g.start_utc) AS last_utc
           FROM opening o
           JOIN game g ON g.id=o.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
           WHERE o.eco IS NOT NULL AND o.name IS NOT NULL
           GROUP BY o.eco, o.name
           HAVING games >= ?
           ORDER BY games DESC, last_utc DESC""",
        (me, min_games)).fetchall()
    # every played opening gets its documentation row (created on first look)
    for r in rows:
        conn.execute("INSERT OR IGNORE INTO opening_doc(eco, name) VALUES (?,?)",
                     (r["eco"], r["name"]))
    conn.commit()
    coach = stats.opening_coach(conn, account, policy, min_games=1, limit=5000,
                                with_detail=False)
    by_key = {(l["eco"], l["name"]): l for l in coach["lines"]}
    docs = {(d["eco"], d["name"]): d for d in conn.execute(
        """SELECT eco, name,
                  (note_md IS NOT NULL AND note_md <> '') AS has_note,
                  note_updated_utc,
                  (explanation_md IS NOT NULL AND explanation_md <> '')
                      AS has_explanation,
                  explanation_model, explanation_utc
           FROM opening_doc""")}
    pol_id = stats._policy(conn, policy)
    lines = []
    for i, r in enumerate(rows):
        key = (r["eco"], r["name"])
        games = r["games"]
        wins = r["wins"] or 0
        draws = r["draws"] or 0
        c = by_key.get(key)
        d = docs.get(key)
        rep = c["repeat"] if c else None
        if rep and i < detail_limit:
            detail = stats._repeat_detail(
                conn, me, pol_id, r["eco"], r["name"], rep["ply"], rep["san"],
                rep["from_sq"], rep["to_sq"])
            if detail:
                rep = {**rep, **detail}
        lines.append({
            "eco": r["eco"], "name": r["name"], "games": games,
            "wins": wins, "draws": draws,
            "losses": games - wins - draws,
            "score_pct": round(100.0 * (wins + 0.5 * draws) / games, 1),
            "last_utc": r["last_utc"],
            "wrong_pct": c["wrong_pct"] if c else None,
            "wrong_games": c["wrong_games"] if c else None,
            "avg_first_error_ply": c["avg_first_error_ply"] if c else None,
            "repeat": rep,
            "has_note": bool(d and d["has_note"]),
            "note_updated_utc": d["note_updated_utc"] if d else None,
            "has_explanation": bool(d and d["has_explanation"]),
            "explanation_updated_utc": d["explanation_utc"] if d else None,
        })
    return {"policy": policy, "count": len(lines), "lines": lines}


def opening_detail(conn: sqlite3.Connection, account: str, eco: str, name: str,
                   policy: str = "chesscom_like_v2") -> dict:
    """One opening: stats, the visual line from the book, the repeated first
    error (position + sequence + engine line), recent games and the doc row."""
    me = stats._self_player(conn, account)
    r = _line_summary(conn, me, eco, name)
    if not r or not r["games"]:
        raise KeyError(f"no games for opening {eco} {name!r}")
    games = r["games"]
    wins = r["wins"] or 0
    draws = r["draws"] or 0
    coach = stats.opening_coach(conn, account, policy, min_games=1, limit=5000,
                                with_detail=False)
    c = next((l for l in coach["lines"]
              if l["eco"] == eco and l["name"] == name), None)
    rep = c["repeat"] if c else None
    if rep:
        detail = stats._repeat_detail(
            conn, me, stats._policy(conn, policy), eco, name,
            rep["ply"], rep["san"], rep["from_sq"], rep["to_sq"])
        if detail:
            rep = {**rep, **detail}
    entries = opening.book_entries(eco, name)
    example_san = [s["san"] for s in (rep or {}).get("sequence", [])]
    pgn = _pick_book_pgn(entries, example_san)
    book = _timeline(pgn) if pgn else None
    game_rows = conn.execute(
        """SELECT g.id AS game_id, g.start_utc AS start_utc, g.result AS result,
                  g.time_class AS time_class, g.termination AS termination,
                  gp.color AS my_color, gp.rating AS my_rating,
                  opp_p.name AS opponent, opp.rating AS opponent_rating
           FROM opening o
           JOIN game g ON g.id=o.game_id
           JOIN game_player gp ON gp.game_id=g.id AND gp.player_id=?
           LEFT JOIN game_player opp ON opp.game_id=g.id
                AND opp.color <> gp.color
           LEFT JOIN player opp_p ON opp_p.id=opp.player_id
           WHERE o.eco=? AND o.name=?
           ORDER BY g.start_utc DESC LIMIT 12""",
        (me, eco, name)).fetchall()
    conn.execute("INSERT OR IGNORE INTO opening_doc(eco, name) VALUES (?,?)",
                 (eco, name))
    conn.commit()
    doc = conn.execute(
        """SELECT note_md, note_updated_utc, explanation_md, explanation_model,
                  explanation_lang, explanation_utc
           FROM opening_doc WHERE eco=? AND name=?""", (eco, name)).fetchone()
    return {
        "eco": eco, "name": name, "policy": policy,
        "games": games, "wins": wins, "draws": draws,
        "losses": games - wins - draws,
        "score_pct": round(100.0 * (wins + 0.5 * draws) / games, 1),
        "last_utc": r["last_utc"],
        "wrong_games": c["wrong_games"] if c else None,
        "wrong_pct": c["wrong_pct"] if c else None,
        "avg_first_error_ply": c["avg_first_error_ply"] if c else None,
        "repeat": rep,
        "book": book,
        "games_list": [{
            "game_id": g["game_id"], "start_utc": g["start_utc"],
            "result": g["result"],
            "result_pov": _result_pov(g["result"], g["my_color"]),
            "my_color": g["my_color"], "my_rating": g["my_rating"],
            "opponent": g["opponent"], "opponent_rating": g["opponent_rating"],
            "time_class": g["time_class"], "termination": g["termination"],
        } for g in game_rows],
        "doc": {
            "note_md": doc["note_md"] if doc else None,
            "note_updated_utc": doc["note_updated_utc"] if doc else None,
            "explanation_md": doc["explanation_md"] if doc else None,
            "explanation_model": doc["explanation_model"] if doc else None,
            "explanation_lang": doc["explanation_lang"] if doc else None,
            "explanation_utc": doc["explanation_utc"] if doc else None,
        },
    }


def save_note(conn: sqlite3.Connection, eco: str, name: str,
              note_md: str) -> dict:
    """Persist the user's own documentation for an opening."""
    note = (note_md or "").strip()
    now = int(time.time() * 1000)
    conn.execute(
        """INSERT INTO opening_doc(eco, name, note_md, note_updated_utc)
           VALUES (?,?,?,?)
           ON CONFLICT(eco, name) DO UPDATE SET
             note_md = excluded.note_md,
             note_updated_utc = excluded.note_updated_utc""",
        (eco, name, note or None, now))
    conn.commit()
    return {"eco": eco, "name": name, "note_md": note or None,
            "note_updated_utc": now}


def explain_opening(conn: sqlite3.Connection, account: str, eco: str, name: str,
                    policy: str = "chesscom_like_v2",
                    force: bool = False) -> dict:
    """LLM explanation of one opening (plain language + your repeated
    mistake), cached per language in opening_doc."""
    me = stats._self_player(conn, account)
    lang = llm_config.current_language(conn, me)
    if not force:
        row = conn.execute(
            """SELECT explanation_md, explanation_model, explanation_lang,
                      explanation_utc
               FROM opening_doc WHERE eco=? AND name=?""", (eco, name)).fetchone()
        if (row and row["explanation_md"]
                and (row["explanation_lang"] in (None, lang))):
            return {"eco": eco, "name": name,
                    "body_md": row["explanation_md"],
                    "model": row["explanation_model"],
                    "updated_utc": row["explanation_utc"], "cached": True}
    d = opening_detail(conn, account, eco, name, policy)
    rep = d["repeat"]
    facts = {
        "eco": eco, "name": name,
        "book_line_san": (d["book"]["pgn"] if d["book"] else None),
        "your_stats": {
            "games": d["games"], "score_pct": d["score_pct"],
            "wrong_pct": d["wrong_pct"],
        },
        "your_repeat_mistake": None if not rep else {
            "ply": rep["ply"],
            "move_number": rep["ply"] // 2 + 1,
            "played_san": rep["san"],
            "engine_better_san": rep.get("best_san"),
            "engine_better_uci": rep.get("best_uci"),
            "times": rep["count"],
            "avg_win_chance_loss_pct": round(100.0 * rep["avg_wc_loss"], 1),
            "moves_that_led_there_san": _numbered_san(rep.get("sequence", [])),
        },
    }
    cfg = llm_config.resolve(conn, me)
    reply = report.chat(
        [{"role": "system",
          "content": OPENING_SYSTEM + llm_config.language_instruction(lang)},
         {"role": "user", "content": json.dumps(facts)}],
        conn=conn, max_tokens=max(cfg["max_tokens"], 3400),
        self_player_id=me, purpose="opening")
    text = "\n".join(ln for ln in reply.strip().splitlines()
                     if not ln.strip().startswith("```")).strip()
    model = cfg["llm_model"]
    now = int(time.time() * 1000)
    conn.execute(
        """INSERT INTO opening_doc(eco, name, explanation_md, explanation_model,
                                   explanation_lang, explanation_utc)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(eco, name) DO UPDATE SET
             explanation_md = excluded.explanation_md,
             explanation_model = excluded.explanation_model,
             explanation_lang = excluded.explanation_lang,
             explanation_utc = excluded.explanation_utc""",
        (eco, name, text, model, lang, now))
    conn.commit()
    return {"eco": eco, "name": name, "body_md": text, "model": model,
            "updated_utc": now, "cached": False}
