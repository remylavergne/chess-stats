"""Opening assignment: per-game ECO + name + deviation ply.

Book: lichess `chess-openings` TSV (eco, name, pgn) checked into data/
(3866 lines, CC0-licensed; one-time curl merge of the a-e.tsv files). The
book is source-independent (chess.com's own eco/url fields live in
source_extra and are never used by core — D-2).

Semantics (mirrors lichess):
- Walk the game's moves from the standard start; the game's opening is the
  DEEPEST book position seen along the walk -> (eco, name).
- eco_start_ply: first ply where the final eco code appeared along the chain.
- deviation_ply: first ply whose resulting position is in no book line at all
  (NULL = game never left the book).
- Non-standard starts (odds/FEN games) get no row: the book is standard-only.
"""
from __future__ import annotations

import io
import sqlite3
from dataclasses import dataclass
from pathlib import Path

import chess
import chess.pgn

DEFAULT_BOOK = Path(__file__).resolve().parents[2] / "data" / "openings.tsv"

# fen (normalized) -> (eco, name, ply_depth); deeper entries supersede
# shallower ones for the same fen (more specific sub-line name).
_Book = dict[str, tuple[str, str, int]]
_book_cache: dict[str, _Book] = {}
_PgnIndex = dict[tuple[str, str], list[str]]
_pgn_index_cache: dict[str, _PgnIndex] = {}


def book_entries(eco: str, name: str, path: Path = DEFAULT_BOOK) -> list[str]:
    """Book PGN strings for one (eco, name) — a name can sit on several lines
    (transpositions, deeper variations); empty when the name is unknown."""
    key = str(path)
    if key not in _pgn_index_cache:
        idx: _PgnIndex = {}
        with open(path, encoding="utf-8") as f:
            header = f.readline().rstrip("\n").split("\t")
            assert header == ["eco", "name", "pgn"], f"unexpected book header: {header}"
            for line in f:
                cols = line.rstrip("\n").split("\t")
                if len(cols) == 3:
                    idx.setdefault((cols[0], cols[1]), []).append(cols[2])
        _pgn_index_cache[key] = idx
    return _pgn_index_cache[key].get((eco, name), [])


def load_book(path: Path = DEFAULT_BOOK) -> _Book:
    key = str(path)
    if key in _book_cache:
        return _book_cache[key]
    book: _Book = {}
    with open(path, encoding="utf-8") as f:
        header = f.readline().rstrip("\n").split("\t")
        assert header == ["eco", "name", "pgn"], f"unexpected book header: {header}"
        for line in f:
            cols = line.rstrip("\n").split("\t")
            if len(cols) != 3:
                continue
            eco, name, pgn = cols
            game = chess.pgn.read_game(io.StringIO(pgn))
            if game is None or game.errors:
                continue
            board = game.board()
            fen0 = _fen(board)
            depth = 0
            for move in game.mainline_moves():
                board.push(move)
                depth += 1
                fen = _fen(board)
                cur = book.get(fen)
                if cur is None or depth > cur[2]:
                    book[fen] = (eco, name, depth)
            # a line may end exactly where a shorter line's key already sits;
            # the deeper name above wins because we key on resulting fens.
            _ = fen0
    _book_cache[key] = book
    return book


def _fen(board: chess.Board) -> str:
    return " ".join(board.fen().split()[:4])


@dataclass
class OpeningInfo:
    eco: str | None
    name: str | None
    eco_start_ply: int | None
    deviation_ply: int | None


def classify_fens(fens: list[str], book: _Book | None = None) -> OpeningInfo:
    """fens = normalized position FENs AFTER each ply, from the standard start."""
    book = book or load_book()
    best: tuple[str, str] | None = None
    eco_start_ply: int | None = None
    last_eco: str | None = None
    deviation: int | None = None
    for ply, fen in enumerate(fens, 1):
        hit = book.get(fen)
        if hit is None:
            if deviation is None:
                deviation = ply
            continue  # book contains transpositions; keep walking (lichess semantics)
        best = (hit[0], hit[1])
        if hit[0] != last_eco:
            eco_start_ply = ply
            last_eco = hit[0]
    if best is None:
        return OpeningInfo(None, None, None, deviation if deviation == 1 else None)
    return OpeningInfo(best[0], best[1], eco_start_ply, deviation)


def assign_openings(conn: sqlite3.Connection, game_ids: list[int] | None = None) -> int:
    """(Re)compute opening rows for games. Returns number of games written.
    Idempotent: INSERT OR REPLACE on the game_id PK."""
    book = load_book()
    where = ""
    params: tuple = ()
    if game_ids is not None:
        where = f"WHERE id IN ({','.join('?' * len(game_ids))})"
        params = tuple(game_ids)
    rows = conn.execute(
        f"SELECT id, start_fen FROM game {where}", params).fetchall()
    written = 0
    for g in rows:
        if g["start_fen"] not in (None, chess.STARTING_FEN):
            continue  # odds games: standard-only book
        moves = conn.execute(
            "SELECT uci FROM move WHERE game_id=? ORDER BY ply", (g["id"],)).fetchall()
        if not moves:
            continue
        board = chess.Board()
        fens: list[str] = []
        for mv in moves:
            try:
                move = chess.Move.from_uci(mv["uci"])
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            board.push(move)
            fens.append(_fen(board))
        info = classify_fens(fens, book)
        conn.execute(
            "INSERT OR REPLACE INTO opening (game_id, eco, name, eco_start_ply, deviation_ply)"
            " VALUES (?,?,?,?,?)",
            (g["id"], info.eco, info.name, info.eco_start_ply, info.deviation_ply))
        written += 1
    conn.commit()
    return written
