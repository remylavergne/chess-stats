"""Stockfish UCI provider (P3 of pipeline-mvp).

One StockfishProcess = one UCI subprocess (Threads=1); StockfishPool runs
N processes across cores. Providers NEVER persist: they return Evaluations;
the analyzer writes them with provenance (contracts invariant).
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from typing import Iterable, Iterator, Optional, Sequence

from ..core.contracts import AnalysisPhase, EvalRunSpec, Evaluation, Rules

DEFAULT_PATH = (
    os.environ.get("CHESSSTATS_STOCKFISH")
    or shutil.which("stockfish")
    or "/opt/homebrew/bin/stockfish"
)


def params_hash(params: dict) -> str:
    return hashlib.sha256(json.dumps(params, sort_keys=True).encode()).hexdigest()


class UnsearchablePosition(Exception):
    """The engine refused the FEN and *exits* on it — Stockfish 19 prints
    `info string CRITICAL ERROR: ... Unsupported position. WHITE has more
    than 8 pawns / Too many pieces for WHITE` for fairy starts (lichess
    "From Position" games: 13 pawns, 7 extra queens) and dies. The worker
    respawns the engine and reports None so the caller records the refusal
    instead of hanging on a dead pipe (job-wedge regression)."""

    def __init__(self, fen: str, reason: str) -> None:
        super().__init__(f"engine refused position: {reason}")
        self.fen = fen
        self.reason = reason


class StockfishProcess:
    """Single UCI engine subprocess. Call evaluate() sequentially on it."""

    def __init__(self, path: str = DEFAULT_PATH, hash_mb: int = 128) -> None:
        self.p = subprocess.Popen(
            [path], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, bufsize=1,
        )
        self._send("uci")
        handshake = self._until("uciok")
        # Stockfish may not print the banner until fed input on a pipe;
        # the first handshake line IS the banner ("Stockfish 19 by ...").
        self.engine_name = handshake[0].strip() if handshake else "stockfish"
        self._send(f"setoption name Threads value 1")
        self._send(f"setoption name Hash value {hash_mb}")
        self._send(f"setoption name MultiPV value 1")
        self._send("isready")
        self._until("readyok")

    @property
    def engine_version(self) -> str:
        return self.engine_name

    def _send(self, cmd: str) -> None:
        assert self.p.stdin is not None and self.p.stdout is not None
        self.p.stdin.write(cmd + "\n")
        self.p.stdin.flush()

    def _until(self, token: str) -> list[str]:
        lines: list[str] = []
        assert self.p.stdout is not None
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("stockfish process died")
            lines.append(line.strip())
            if line.strip().startswith(token):
                return lines

    def evaluate(self, fen: str, depth: int, multipv: int = 1) -> list[Evaluation]:
        """Search `fen` to `depth`. Returns multipv lines (index 1..N).
        cp is side-to-move POV; mate_in signed same way.
        Raises UnsearchablePosition if the engine refuses `fen` (fairy FEN:
        >8 pawns, >16 pieces — it prints CRITICAL ERROR and exits)."""
        self._send(f"setoption name MultiPV value {multipv}")
        self._send(f"position fen {fen}")
        self._send(f"go depth {depth}")
        best_depth: dict[int, int] = {}
        best_line: dict[int, str] = {}
        line_by_depth: dict[int, str] = {}      # multipv-1 line per depth
        final_best: Optional[str] = None
        while True:
            raw = self.p.stdout.readline()      # type: ignore[union-attr]
            if not raw:
                raise RuntimeError("stockfish process died")
            line = raw.strip()
            if "CRITICAL ERROR" in line:
                # the `position` (or option) command was refused: anything
                # this engine might print next is stale-board garbage.
                # SF prints this for fairy FENs, then hangs or exits.
                raise UnsearchablePosition(fen, line)
            if line.startswith("bestmove"):
                final_best = line.split()[1] if len(line.split()) > 1 else None
                break
            if line.startswith("info ") and " pv " in line:
                parts = line.split()
                d = _field(parts, "depth")
                mv_idx = _field(parts, "multipv") or 1
                if d is not None and d > best_depth.get(mv_idx, -1):
                    best_depth[mv_idx] = d
                    best_line[mv_idx] = line
                    if mv_idx == 1:
                        line_by_depth[d] = line

        def first_found(info: str) -> Optional[int]:
            """Earliest search depth at which this line's top move was already
            the engine's multipv-1 choice -> brilliant evidence (D-11)."""
            if not info or " pv " not in info:
                return None
            top = info.split(" pv ", 1)[1].split()[0]
            for d in sorted(line_by_depth):
                dinfo = line_by_depth[d]
                if " pv " in dinfo and dinfo.split(" pv ", 1)[1].split()[0] == top:
                    return d
            return None
        out: list[Evaluation] = []
        for idx in range(1, multipv + 1):
            info = best_line.get(idx, "")
            if not info:
                continue
            parts = info.split()
            reached = _field(parts, "depth") or 0
            cp: Optional[int] = None
            mate: Optional[int] = None
            si = parts.index("score") if "score" in parts else -1
            if si >= 0 and si + 2 < len(parts):
                if parts[si + 1] == "cp":
                    cp = int(float(parts[si + 2]))
                elif parts[si + 1] == "mate":
                    mate = int(parts[si + 2])
            nps = _field(parts, "nps")
            pv: list[str] = []
            if " pv " in info:
                pv = info.split(" pv ", 1)[1].split()
            out.append(Evaluation(fen=fen, cp=cp, mate_in=mate, depth=reached,
                                  nps=nps, pv_uci=pv,
                                  first_found_depth=first_found(info)))
        return out

    def close(self) -> None:
        try:
            self._send("quit")
            self.p.wait(timeout=5)
        except Exception:
            self.p.kill()


def _field(parts: list[str], name: str, default=None):
    if name in parts:
        try:
            return int(parts[parts.index(name) + 1])
        except (ValueError, IndexError):
            return default
    return default


class StockfishPool:
    """N persistent worker threads, each owning one engine subprocess,
    pulling (fen, depth) jobs from a queue. Engines live for the pool's
    lifetime (startup is ~0.5s each; never respawn per batch)."""

    def __init__(self, n_workers: int, path: str = DEFAULT_PATH, hash_mb: int = 128) -> None:
        import queue as _q
        self.n = max(1, n_workers)
        self.path, self.hash_mb = path, hash_mb
        self._q: "_q.Queue[Optional[tuple[str, int, dict[str, Evaluation]]]]" = _q.Queue()
        probe = StockfishProcess(path, hash_mb)
        self.engine_name, self.engine_version = probe.engine_name, probe.engine_version
        probe.close()
        self._threads = [
            threading.Thread(target=self._worker, daemon=True) for _ in range(self.n)
        ]
        for t in self._threads:
            t.start()

    def _worker(self) -> None:
        proc = StockfishProcess(self.path, self.hash_mb)
        while True:
            item = self._q.get()
            if item is None:                     # shutdown sentinel
                break
            fen, depth, multipv, sink = item
            if (fen, multipv) not in sink:       # dedup: first job wins
                try:
                    sink[(fen, multipv)] = proc.evaluate(fen, depth, multipv)
                except UnsearchablePosition:
                    # fairy FEN: no eval, and the engine usually exits on it —
                    # reap the refused process (no zombie/hash lingering) and
                    # respawn so the rest of the batch keeps running
                    sink[(fen, multipv)] = None
                    try:
                        proc.close()
                    except Exception:
                        pass
                    proc = StockfishProcess(self.path, self.hash_mb)
            self._q.task_done()
        proc.close()

    def evaluate_batch(
        self, jobs: Sequence[tuple[str, int, int]]
    ) -> dict[tuple[str, int], Optional[list[Evaluation]]]:
        """jobs = (fen, depth, multipv); dedup by (fen, multipv). Blocking.
        A refused (fairy/illegal-for-uci) FEN maps to None, never raises."""
        clean: dict[tuple[str, int], int] = {}
        for fen, depth, multipv in jobs:
            clean.setdefault((fen, multipv), depth)
        out: dict[tuple[str, int], list[Evaluation]] = {}
        for (fen, multipv), depth in clean.items():
            self._q.put((fen, depth, multipv, out))
        self._q.join()
        return out

    def spec(self, params: dict) -> EvalRunSpec:
        return EvalRunSpec(provider="stockfish",
                           engine_name=self.engine_name.split(" by ")[0],
                           engine_version=self.engine_version,
                           params={**params, "engine": self.engine_name})

    def close(self) -> None:
        for _ in self._threads:
            self._q.put(None)
        for t in self._threads:
            t.join(timeout=10)

    def supports(self, rules: Rules) -> bool:
        return rules is Rules.CHESS
