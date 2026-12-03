"""Ingestor: canonical games + raw payloads -> SQLite (P2 of pipeline-mvp).

Owns ALL writes (adapters never touch the DB, contracts invariant).
Replays each game from start_fen with python-chess using the adapter's UCI
moves: this both VALIDATES the game (illegal move -> flag, skip) and yields
the position graph (normalized FENs, hash64 accelerator, counters).

Idempotency contract (MVP DoD #1): re-ingesting identical games writes zero
new rows anywhere. Game identity = (source, source_game_id); payload identity
= sha256 content hash.
"""
from __future__ import annotations

import hashlib
import sqlite3
from dataclasses import dataclass

import chess

from .core.contracts import CanonicalGame, RawPayload, Rules

_STD_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"


def normalize_fen(board: chess.Board) -> str:
    """Position identity: pieces + side + castling + ep. Halfmove/fullmove
    counters are history, not position -> dropped (D-6)."""
    return " ".join(board.fen().split()[:4])


def fen_hash64(fen: str) -> int:
    """64-bit signed accelerator hash of the normalized FEN (D-6 role:
    fast join/dedup probe; python-chess exposes no Zobrist)."""
    h = int.from_bytes(hashlib.blake2b(fen.encode(), digest_size=8).digest(), "big")
    return h - (1 << 64) if h >= (1 << 63) else h


@dataclass
class IngestResult:
    games_new: int = 0
    games_skipped: int = 0        # already ingested
    games_invalid: int = 0        # illegal replay -> flagged, not stored
    positions_new: int = 0
    moves_new: int = 0
    payloads_new: int = 0

    def merge(self, other: "IngestResult") -> None:
        for f in self.__dataclass_fields__:
            setattr(self, f, getattr(self, f) + getattr(other, f))


class Ingestor:
    def __init__(self, conn: sqlite3.Connection, self_username: str) -> None:
        self.conn = conn
        self.self_username = self_username
        # fen -> position id, preloaded: one SELECT per ingest instead of one
        # per ply (~35k here). Correctness still rests on the fen UNIQUE index.
        self._pos_cache: dict[str, int] = {
            r["fen"]: r["id"] for r in conn.execute("SELECT id, fen FROM position")
        }

    # ------------------------------------------------------------------ main

    def ingest(self, payloads: list[RawPayload], games: list[CanonicalGame]) -> IngestResult:
        total = IngestResult()
        for p in payloads:
            total.payloads_new += self._store_payload(p)
        # game -> payload(s) that actually contain it
        game_to_payloads: dict[str, list[int]] = {}
        for p in payloads:
            pid = self._payload_id(p.content)
            for gid in p.source_game_ids:
                game_to_payloads.setdefault(gid, []).append(pid)
        for g in games:
            total.merge(self._ingest_game(g, game_to_payloads.get(g.source_game_id, [])))
        self.conn.commit()
        return total

    # -------------------------------------------------------------- payloads

    def _store_payload(self, p: RawPayload) -> int:
        sha = hashlib.sha256(p.content).hexdigest()
        cur = self.conn.execute(
            "INSERT OR IGNORE INTO raw_payload(source,fetched_utc,url,kind,content_sha,content)"
            " VALUES (?,?,?,?,?,?)",
            (p.source, p.fetched_utc_ms, p.url, p.kind, sha, p.content),
        )
        return cur.rowcount

    def _payload_id(self, content: bytes) -> int:
        sha = hashlib.sha256(content).hexdigest()
        return self.conn.execute(
            "SELECT id FROM raw_payload WHERE content_sha = ?", (sha,)
        ).fetchone()["id"]

    # ----------------------------------------------------------------- game

    def _ingest_game(self, g: CanonicalGame, payload_ids: list[int]) -> IngestResult:
        r = IngestResult()
        existing = self.conn.execute(
            "SELECT id FROM game WHERE source=? AND source_game_id=?",
            (g.source, g.source_game_id),
        ).fetchone()
        if existing:
            r.games_skipped = 1
            return r

        # replay & validate
        try:
            board = chess.Board(g.start_fen)
            if g.rules is not Rules.CHESS:
                raise IngestSkip(f"rules={g.rules.value} not replayable")
            path: list[tuple[chess.Board, object]] = []
            for mv in g.moves:
                move = chess.Move.from_uci(mv.uci)
                if move not in board.pseudo_legal_moves or move not in board.legal_moves:
                    raise IngestSkip(f"illegal move ply {mv.ply}: {mv.uci}")
                path.append((board.copy(), mv))
                board.push(move)
        except IngestSkip as e:
            self._flag_invalid_game(g, str(e))
            r.games_invalid = 1
            return r

        self_account = self._account_id(g.source, self.self_username)
        white_id = self._player_id(g.source, g.white.username, self_account)
        black_id = self._player_id(g.source, g.black.username, self_account)

        cur = self.conn.execute(
            """INSERT INTO game(source,source_game_id,rules,time_control,time_class,
                                 rated,start_utc,end_utc,result,termination,start_fen,
                                 moves_ply,source_extra)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (g.source, g.source_game_id, g.rules.value, g.time_control,
             g.time_class.value, None if g.rated is None else int(g.rated),
             g.start_utc_ms, g.end_utc_ms, g.result.value, g.termination,
             g.start_fen if g.start_fen != chess.STARTING_FEN else None,
             len(g.moves), _json(g.source_extra)),
        )
        game_id = cur.lastrowid
        r.games_new = 1

        self.conn.execute(
            "INSERT INTO game_player(game_id,player_id,color,rating) VALUES (?,?,?,?)",
            (game_id, white_id, "white", g.white.rating))
        self.conn.execute(
            "INSERT INTO game_player(game_id,player_id,color,rating) VALUES (?,?,?,?)",
            (game_id, black_id, "black", g.black.rating))

        for pid in payload_ids:
            self.conn.execute(
                "INSERT OR IGNORE INTO game_payload(game_id,payload_id) VALUES (?,?)",
                (game_id, pid))

        start_board = path[0][0] if path else board
        start_pos, _ = self._position_id(start_board, is_start=True)
        prev_pos = start_pos
        for board, mv in path:
            next_board = board.copy()
            next_board.push(chess.Move.from_uci(mv.uci))
            next_pos, created = self._position_id(next_board, is_start=False)
            r.positions_new += created
            self.conn.execute(
                """INSERT INTO move(game_id,ply,san,uci,piece,from_sq,to_sq,
                                    played_position_id,next_position_id,clock_ms,
                                    halfmove_clock,fullmove_number,gave_check,is_capture,
                                    is_castle,promotion)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (game_id, mv.ply, mv.san, mv.uci, mv.piece, mv.from_sq, mv.to_sq,
                 prev_pos, next_pos, mv.clock.remaining_ms if mv.clock else None,
                 board.halfmove_clock, board.fullmove_number,
                 int(mv.gave_check), int(mv.is_capture), int(mv.is_castle), mv.promotion),
            )
            r.moves_new += 1
            prev_pos = next_pos
        return r

    # ------------------------------------------------------------- helpers

    def _position_id(self, board: chess.Board, is_start: bool) -> tuple[int, int]:
        fen = normalize_fen(board)
        cached = self._pos_cache.get(fen)
        if cached is not None:
            return cached, 0
        cur = self.conn.execute(
            "INSERT INTO position(fen,hash64,is_start,piece_count) VALUES (?,?,?,?)",
            (fen, fen_hash64(fen), int(is_start), len(board.piece_map())),
        )
        pid = cur.lastrowid
        self._pos_cache[fen] = pid
        return pid, 1

    def _account_id(self, source: str, username: str) -> int:
        row = self.conn.execute(
            "SELECT id FROM account WHERE source=? AND username=?",
            (source, username)).fetchone()
        if row:
            return row["id"]
        cur = self.conn.execute(
            "INSERT INTO account(source,username,added_utc) VALUES (?,?,?)",
            (source, username, 0),
        )
        return cur.lastrowid

    def _player_id(self, source: str, username: str, account_id: int) -> int:
        row = self.conn.execute(
            "SELECT id FROM player WHERE source=? AND source_username=?",
            (source, username)).fetchone()
        if row:
            return row["id"]
        kind = "self" if username == self.self_username else "opponent"
        cur = self.conn.execute(
            "INSERT INTO player(name,kind,account_id,source,source_username)"
            " VALUES (?,?,?,?,?)",
            (username, kind, account_id if kind == "self" else None, source, username),
        )
        return cur.lastrowid

    def _flag_invalid_game(self, g: CanonicalGame, reason: str) -> None:
        extra = dict(g.source_extra)
        extra["ingest_error"] = reason
        self.conn.execute(
            """INSERT OR IGNORE INTO game(source,source_game_id,rules,time_control,
                                          time_class,start_utc,result,source_extra)
               VALUES (?,?,?,?,?,?,?,?)""",
            (g.source, g.source_game_id, g.rules.value, g.time_control,
             g.time_class.value, g.start_utc_ms, g.result.value, _json(extra)),
        )


class IngestSkip(Exception):
    pass


def _json(d: dict) -> str:
    import json
    return json.dumps(d, default=str)
