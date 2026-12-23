"""Analyzer (P3 of pipeline-mvp): cache-driven, resumable, provenance-clean.

Two campaigns per corpus (D-11):
  standard  : depth 16, MultiPV 3 on every played position
  brilliant : depth 22, MultiPV 5, ONLY on positions where the standard pass
              says the played move is a sacrifice or (possibly) the only move

Each campaign = its own eval_run row (provider+params+engine identity unique).
Positions already evaluated in that run are never re-searched (MVP DoD #2:
kill mid-run, restart, zero lost/dup evals). Labels are computed per game
from adjacent positions of the standard run (+ brilliant evidence).

The pool never writes; the analyzer owns all writes. The policy is pure.
"""
from __future__ import annotations

import json
import sqlite3
import time
from dataclasses import dataclass

import chess

from . import deep_analysis
from . import fairplay
from . import maia
from . import stats
from .core.contracts import (
    AlternativeEval,
    Evaluation,
    LabelPolicy,
    MoveEvalContext,
    Rules,
)
from .engine.stockfish import StockfishPool, params_hash
from .labeling import policy_hash

STANDARD_PARAMS = {"depth": 16, "multipv": 3, "threads_per_worker": 1}
BRILLIANT_PARAMS = {"depth": 22, "multipv": 5, "threads_per_worker": 1}
PIECE_VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3,
               chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
_KNOWN_TYPES = (chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK,
                chess.QUEEN, chess.KING)


def fen_searchable(fen: str | None) -> bool:
    """False when a UCI engine refuses the position. Stockfish 19 prints
    `CRITICAL ERROR ... Unsupported position` and EXITS on fairy starts —
    lichess "From Position" games (13 pawns, 7 extra queens). Legal chess
    play only removes material, so the start position decides for the whole
    game: check it once, never feed the engine a fatal FEN."""
    if fen is None:
        return True                                    # standard start
    try:
        b = chess.Board(fen)
    except ValueError:
        return False
    for color in (chess.WHITE, chess.BLACK):
        if len(b.pieces(chess.KING, color)) != 1:
            return False
        if len(b.pieces(chess.PAWN, color)) > 8:
            return False
        if sum(len(b.pieces(pt, color)) for pt in _KNOWN_TYPES) > 16:
            return False
    return True


def _material(board: chess.Board, color: bool) -> int:
    return sum(PIECE_VALUE[p.piece_type]
               for p in board.piece_map().values() if p.color == color)


def material_balance(board: chess.Board, color: bool) -> int:
    return _material(board, color) - _material(board, not color)


def is_sacrifice(fen_before: str, fen_after: str, played_uci: str,
                 reply_uci: str | None) -> bool:
    """Offered-sacrifice signal (D-11, redefined 2026-12-09): the mover's
    best move hands over a piece — the opponent's best reply CAPTURES the
    very piece just moved — and the giveaway is piece-level (deficit >= 2;
    a pawn trade is not a sacrifice) and real (>= 4 points, or taken by
    the king: the Bxh7+ pattern, king dragged into the open). Quiet moves
    whose reply captures elsewhere are not sacrifices. Whether it was
    SOUND is what the label decides later — candidates only feed the d22
    pass."""
    if not reply_uci:
        return False
    try:
        b0 = chess.Board(fen_before)
        m1 = chess.Board(fen_after)
        played = chess.Move.from_uci(played_uci)
        reply = chess.Move.from_uci(reply_uci)
    except ValueError:
        return False
    mover = b0.turn
    if reply not in m1.legal_moves or reply.to_square != played.to_square:
        return False                       # the reply must take the moved piece
    captured = m1.piece_at(reply.to_square)
    if captured is None or captured.color != mover:
        return False                       # ...and it must be the mover's piece
    kp = m1.piece_at(reply.from_square)
    king_take = (kp is not None and kp.color != mover
                 and kp.piece_type == chess.KING)
    bal0 = material_balance(b0, mover)
    m1.push(reply)
    deficit = bal0 - material_balance(m1, mover)
    return deficit >= 2 and (deficit >= 4 or king_take)


@dataclass
class AnalysisResult:
    eval_run_id: int
    positions_searched: int = 0
    positions_cached: int = 0
    evaluations_written: int = 0
    labels_written: int = 0
    games_done: int = 0
    games_skipped: int = 0
    positions_refused: int = 0
    elapsed_s: float = 0.0


def ensure_run(conn: sqlite3.Connection, pool: StockfishPool, params: dict) -> int:
    spec = pool.spec(params)
    ph = params_hash(params)
    row = conn.execute(
        "SELECT id FROM eval_run WHERE provider=? AND params_hash=? AND engine_version=?",
        (spec.provider, ph, spec.engine_version)).fetchone()
    if row:
        return row["id"]
    cur = conn.execute(
        "INSERT INTO eval_run(provider,engine_name,engine_version,params,params_hash,"
        "started_utc,status) VALUES (?,?,?,?,?,?,?)",
        (spec.provider, spec.engine_name, spec.engine_version,
         json.dumps(params, sort_keys=True), ph,
         int(time.time() * 1000), "running"))
    return cur.lastrowid


class Analyzer:
    def __init__(self, conn: sqlite3.Connection, pool: StockfishPool) -> None:
        self.conn = conn
        self.pool = pool

    # ------------------------------------------------------------------ run

    def analyze(self, run_params: dict, game_ids: list[int] | None = None,
                position_ids: list[int] | None = None,
                deadline_s: float | None = None) -> AnalysisResult:
        """Standard pass: pass game_ids. Brilliant pass: pass the candidate
        position_ids only (D-11) — shared cache semantics either way.
        `deadline_s` is an opt-in per-position wall-clock cap (the pool kills
        an over-running search and records the position as None/skipped)."""
        run_id = ensure_run(self.conn, self.pool, run_params)
        depth = run_params["depth"]
        multipv = run_params["multipv"]
        res = AnalysisResult(eval_run_id=run_id)
        # a pass in flight: crash mid-search leaves 'running' (resume signal);
        # cache-first replay makes rerun exact either way
        self.conn.execute(
            "UPDATE eval_run SET status='running' WHERE id=? AND status != 'running'",
            (run_id,))
        self.conn.commit()

        if position_ids is not None:
            all_ids = list(dict.fromkeys(position_ids))
            q = ",".join("?" * len(all_ids)) if all_ids else None
            work = self.conn.execute(
                f"SELECT id, fen FROM position WHERE id IN ({q}) "
                f"AND id NOT IN (SELECT position_id FROM evaluation "
                f"WHERE eval_run_id=? AND multipv=1)",
                (*all_ids, run_id)).fetchall() if q else []
            res.positions_cached = len(all_ids) - len(work)
        else:
            work = self._positions_for_games(game_ids or [], run_id)
            if game_ids:
                # cache hits = played/next positions minus the work list
                q = ",".join("?" * len(game_ids))
                total = self.conn.execute(
                    f"SELECT COUNT(DISTINCT p.id) c FROM move m "
                    f"JOIN game g ON g.id = m.game_id "
                    f"JOIN position p ON p.id IN (m.played_position_id, m.next_position_id) "
                    f"WHERE m.game_id IN ({q}) AND g.rules='chess'",
                    game_ids).fetchone()["c"]
                res.positions_cached = total - len(work)
        todo = [(w["fen"], depth, multipv) for w in work]

        if todo:
            t0 = time.time()
            evals = self.pool.evaluate_batch(todo, deadline_s=deadline_s)
            res.positions_searched = len(evals)
            res.evaluations_written = self._write_evals(evals, run_id, multipv)
            self.conn.commit()
            res.elapsed_s = time.time() - t0

        # pass finished without crash: status is about the campaign's last
        # pass, not corpus coverage (a brilliant campaign only ever covers
        # candidates); new games re-open the run via 'running' again
        self.conn.execute(
            "UPDATE eval_run SET status='complete', finished_utc=? WHERE id=?",
            (int(time.time() * 1000), run_id))
        self.conn.commit()
        return res

    def _positions_for_games(self, game_ids: list[int], run_id: int) -> list:
        if not game_ids:
            return []
        q = ",".join("?" * len(game_ids))
        rows = self.conn.execute(
            f"SELECT DISTINCT p.id, p.fen FROM move m "
            f"JOIN game g ON g.id = m.game_id "
            f"JOIN position p ON p.id IN (m.played_position_id, m.next_position_id) "
            f"WHERE m.game_id IN ({q}) AND g.rules='chess' "
            f"AND p.id NOT IN (SELECT position_id FROM evaluation WHERE eval_run_id=? "
            f"AND multipv=1)",
            (*game_ids, run_id)).fetchall()
        return rows

    def _write_evals(self, evals: dict, run_id: int, multipv: int) -> int:
        fens = [fen for (fen, _mv) in evals]
        q = ",".join("?" * len(fens))
        pos_ids = {
            r["fen"]: r["id"] for r in self.conn.execute(
                f"SELECT id, fen FROM position WHERE fen IN ({q})", fens)
        }
        n = 0
        for (fen, _mv), lines in evals.items():
            pid = pos_ids.get(fen)
            if pid is None:
                continue
            if lines is None:
                # engine refused the FEN (fairy start position): no eval, and
                # it is NOT marked cached — a fairy game is analyzed once
                # (analysis_state complete) so these never re-search
                continue
            if not lines:
                # game-over position: engine emits no info lines (bestmove
                # (none)). Derive from board state: mated STMe = mate_in -1,
                # stalemate = level. Marks the position cached (DoD #2).
                mate = -1 if _is_checkmate(fen) else None
                self.conn.execute(
                    "INSERT OR REPLACE INTO evaluation"
                    "(position_id,eval_run_id,multipv,cp,mate_in,depth,"
                    " first_found_depth,nps,pv) VALUES (?,?,?,?,?,?,?,?,?)",
                    (pid, run_id, 1, 0 if mate is None else 0, mate, 0,
                     None, None, None))
                n += 1
                continue
            for idx, ev in enumerate(lines, start=1):
                self.conn.execute(
                    "INSERT OR REPLACE INTO evaluation"
                    "(position_id,eval_run_id,multipv,cp,mate_in,depth,"
                    " first_found_depth,nps,pv) VALUES (?,?,?,?,?,?,?,?,?)",
                    (pid, run_id, idx, ev.cp if ev.cp is not None else 0,
                     ev.mate_in, ev.depth, ev.first_found_depth, ev.nps,
                     " ".join(ev.pv_uci) if ev.pv_uci else None))
                n += 1
        return n

    # ------------------------------------------------------------- labeling

    def label_games(self, game_ids: list[int], run_id: int,
                    policy: LabelPolicy, brilliant_run_id: int | None = None) -> int:
        pol_id = self._policy_id(policy)
        total = 0
        for gid in game_ids:
            total += self._label_game(gid, run_id, pol_id, policy, brilliant_run_id)
        self.conn.commit()
        return total

    def _policy_id(self, policy: LabelPolicy) -> int:
        ph = policy_hash(policy)
        row = self.conn.execute(
            "SELECT id FROM label_policy WHERE definition_hash=?", (ph,)).fetchone()
        if row:
            return row["id"]
        cur = self.conn.execute(
            "INSERT INTO label_policy(name,definition,definition_hash,created_utc)"
            " VALUES (?,?,?,?)",
            (policy.policy_name, json.dumps(policy.definition(), sort_keys=True),
             ph, int(time.time() * 1000)))
        return cur.lastrowid

    def _eval_rows(self, position_ids: list[int], run_id: int) -> dict[int, dict[int, tuple]]:
        q = ",".join("?" * len(position_ids))
        out: dict[int, dict[int, tuple]] = {}
        for r in self.conn.execute(
                f"SELECT position_id, multipv, cp, mate_in, depth, first_found_depth, pv "
                f"FROM evaluation WHERE position_id IN ({q}) AND eval_run_id=?",
                (*position_ids, run_id)):
            out.setdefault(r["position_id"], {})[r["multipv"]] = r
        return out

    def _label_game(self, gid: int, run_id: int, pol_id: int,
                    policy: LabelPolicy, brilliant_run_id: int | None) -> int:
        moves = self.conn.execute(
            "SELECT m.*, p.fen, pn.fen AS fen_after "
            "FROM move m JOIN position p ON p.id=m.played_position_id "
            "JOIN position pn ON pn.id=m.next_position_id "
            "WHERE m.game_id=? ORDER BY m.ply", (gid,)).fetchall()
        if not moves:
            return 0
        played_ids = [m["played_position_id"] for m in moves]
        next_ids = [m["next_position_id"] for m in moves]
        evals = self._eval_rows(list(dict.fromkeys(played_ids + next_ids)), run_id)
        blevals = (self._eval_rows(played_ids, brilliant_run_id)
                   if brilliant_run_id else {})

        written = 0
        for m in moves:
            before = evals.get(m["played_position_id"], {}).get(1)
            after = evals.get(m["next_position_id"], {}).get(1)
            if before is None or after is None:
                continue
            ev_before = _to_eval(before)
            ev_after = _to_eval(after)
            best_pv = (before["pv"] or "").split()
            best_uci = best_pv[0] if best_pv else None
            alts = [AlternativeEval(uci=(e["pv"] or "").split()[0], evaluation=_to_eval(e))
                    for mpv, e in sorted(evals.get(m["played_position_id"], {}).items())
                    if mpv > 1 and e["pv"]]
            is_sac = self._is_sacrifice(m, after)
            # found_at_depth = the depth at which the brilliant run found
            # the line of the PLAYED move (its own multipv entry — mpv1 may
            # be a different move); fall back to the standard run's depth.
            brows = blevals.get(m["played_position_id"], {})
            bline = next((e for _, e in sorted(brows.items())
                          if (e["pv"] or "").split()[:1] == [m["uci"]]), None)
            if bline is None:
                bline = brows.get(1)
            found = (bline["first_found_depth"] if bline and bline["first_found_depth"]
                     else before["first_found_depth"])
            ctx = MoveEvalContext(
                fen=m["fen"], san=m["san"], uci=m["uci"],
                evaluation=ev_before, played_eval=ev_after,
                best_move_uci=best_uci,
                best_move_san=self._uci_to_san(m["fen"], best_uci) if best_uci else None,
                alternatives=alts, found_at_depth=found,
                is_sac=is_sac, is_capture=bool(m["is_capture"]),
                gave_check=bool(m["gave_check"]), piece=m["piece"])
            lab = policy.classify(ctx)
            self.conn.execute(
                "INSERT OR REPLACE INTO move_label(move_id,eval_run_id,policy_id,label,"
                "cp_loss,wc_before,wc_after,wc_loss,is_only_move,is_sac,found_at_depth,reason)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (m["id"], run_id, pol_id, lab.label, lab.cp_loss, lab.wc_before,
                 lab.wc_after, lab.wc_loss, int(lab.is_only_move), int(lab.is_sac),
                 lab.found_at_depth,
                 json.dumps(lab.reason) if lab.reason else None))
            written += 1
        return written

    def _is_sacrifice(self, m: sqlite3.Row, after) -> bool:
        """Offered sac: the opponent's best reply (after-position pv[0])
        captures the piece the mover just moved; deficit piece-level and
        real (>= 4 or a king take) -> candidate (D-11)."""
        reply = (after["pv"] or "").split()
        return is_sacrifice(m["fen"], m["fen_after"], m["uci"],
                            reply[0] if reply else None)

    @staticmethod
    def _uci_to_san(fen: str, uci: str) -> str | None:
        try:
            board = chess.Board(fen)
            mv = chess.Move.from_uci(uci)
            return board.san(mv) if mv in board.legal_moves else None
        except ValueError:
            return None

    def mark_done(self, game_ids: list[int], run_id: int) -> None:
        for gid in game_ids:
            self.conn.execute(
                "INSERT OR REPLACE INTO analysis_state(game_id,eval_run_id,status,"
                "plies_done,updated_utc) VALUES (?,?,?,?,?)",
                (gid, run_id, "complete",
                 self.conn.execute("SELECT COUNT(*) c FROM move WHERE game_id=?",
                                   (gid,)).fetchone()["c"],
                 int(time.time() * 1000)))
        self.conn.commit()

    def mark_skipped_variants(self, game_ids: list[int], run_id: int) -> None:
        q = ",".join("?" * len(game_ids))
        if q:
            self.conn.execute(
                f"INSERT OR REPLACE INTO analysis_state"
                f"(game_id,eval_run_id,status,plies_done,updated_utc) "
                f"SELECT id,?,'skipped_variant',0,? FROM game WHERE id IN ({q})",
                (run_id, int(time.time() * 1000), *game_ids))
            self.conn.commit()

    # ---------------------------------------------------------- candidates

    def brilliant_candidates(self, game_ids: list[int], run_id: int,
                             policy: LabelPolicy) -> list[int]:
        """Positions where the standard run suggests a brilliant pass is
        worthwhile (D-11): played move == engine best AND (sacrifice flag OR
        the 2nd-best multipv line collapses). Only positions NOT already in
        the brilliant run."""
        out: set[int] = set()
        for gid in game_ids:
            moves = self.conn.execute(
                "SELECT m.id, m.uci, m.is_capture, m.played_position_id, "
                "m.next_position_id, p.fen, pn.fen AS fen_after "
                "FROM move m JOIN position p ON p.id=m.played_position_id "
                "JOIN position pn ON pn.id=m.next_position_id "
                "WHERE m.game_id=?", (gid,)).fetchall()
            pos_ids = list(dict.fromkeys(
                [m["played_position_id"] for m in moves]
                + [m["next_position_id"] for m in moves]))
            if not pos_ids:
                continue
            evs = self._eval_rows(pos_ids, run_id)
            for m in moves:
                row1 = evs.get(m["played_position_id"], {}).get(1)
                if row1 is None:
                    continue
                best_pv = (row1["pv"] or "").split()
                if not best_pv or best_pv[0] != m["uci"]:
                    continue                      # not engine-best: not brilliant
                alts = [e for mpv, e in evs.get(m["played_position_id"], {}).items()
                        if mpv > 1]
                after = evs.get(m["next_position_id"], {}).get(1)
                is_sac = after is not None and self._is_sacrifice(m, after)
                wc1 = _wc(row1["cp"], row1["mate_in"])
                collapse = alts and (
                    wc1 - max(_wc(a["cp"], a["mate_in"]) for a in alts)
                    > policy.ONLY_MOVE_MARGIN)
                if is_sac or collapse:
                    out.add(m["played_position_id"])
        return sorted(out)

    def full_pipeline(self, game_ids: list[int], policy: LabelPolicy,
                      standard_params: dict = STANDARD_PARAMS,
                      brilliant_params: dict = BRILLIANT_PARAMS) -> dict:
        """standard run -> brilliant candidates -> brilliant run -> labels.
        Non-chess games get 'skipped_variant' state. Returns per-stage
        counters (each stage is idempotent via the cache)."""
        q = ",".join("?" * len(game_ids)) if game_ids else None
        chess_ids, variant_ids, unsearchable_ids, empty_ids = [], [], [], []
        if q:
            for r in self.conn.execute(
                    f"""SELECT g.id, g.rules, g.start_fen,
                               (SELECT COUNT(*) FROM move m
                                 WHERE m.game_id=g.id) AS plies
                        FROM game g WHERE g.id IN ({q})""",
                    game_ids):
                if r["rules"] != "chess":
                    variant_ids.append(r["id"])
                elif not fen_searchable(r["start_fen"]):
                    # legal-chess rules but a fairy start FEN (lichess "From
                    # Position"): no engine on earth will touch it
                    unsearchable_ids.append(r["id"])
                elif r["plies"] == 0:
                    # aborted game with no move at all: nothing to analyse,
                    # marking it 'complete' would count it as an analyzed
                    # game in every aggregate
                    empty_ids.append(r["id"])
                else:
                    chess_ids.append(r["id"])
        std = self.analyze(standard_params, game_ids=chess_ids)
        brilliant_run = ensure_run(self.conn, self.pool, brilliant_params)
        cands = self.brilliant_candidates(chess_ids, std.eval_run_id, policy)
        br = self.analyze(brilliant_params, position_ids=cands)
        labels = self.label_games(chess_ids, std.eval_run_id, policy,
                                  brilliant_run_id=br.eval_run_id)
        self.mark_done(chess_ids, std.eval_run_id)
        # Maia-3 predictions for the new games (fair-play maia_agreement
        # signal) — best-effort, a no-op when no Maia runtime is configured
        maia.ensure_predictions(self.conn, chess_ids)
        for skipped in (variant_ids, unsearchable_ids, empty_ids):
            if skipped:
                self.mark_skipped_variants(skipped, std.eval_run_id)
        # This campaign wrote labels/evaluations: every cached fair-play
        # level, rating-trend result and deep-analysis report are stale now
        # (the global reference moved).
        fairplay.invalidate_level_cache()
        stats.invalidate_trend_cache()
        deep_analysis.invalidate_deep_cache()
        # re-warm the list-view cache in this job's thread so the next /games
        # call is instant; best-effort -- a failure just leaves it cold and
        # verdicts are recomputed on demand.
        try:
            fairplay.prewarm_levels(self.conn, policy.policy_name)
        except Exception:
            pass
        return {"standard": std, "brilliant_candidates": len(cands),
                "brilliant": br, "labels_written": labels,
                "games_skipped": len(variant_ids) + len(unsearchable_ids)
                + len(empty_ids)}


def _is_checkmate(fen: str) -> bool:
    try:
        return chess.Board(fen).is_checkmate()
    except ValueError:
        return False


def _to_eval(row: sqlite3.Row) -> Evaluation:
    return Evaluation(fen="", cp=row["cp"], mate_in=row["mate_in"],
                      depth=row["depth"], nps=None,
                      pv_uci=(row["pv"] or "").split(),
                      first_found_depth=row["first_found_depth"])


def _wc(cp, mate) -> float:
    from .labeling import wc_from_cp
    return wc_from_cp(cp, mate)
