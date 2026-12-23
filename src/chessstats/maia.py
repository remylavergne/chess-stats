"""Maia-3 move predictions for the fair-play ``maia_agreement`` signal.

Maia-3 (CSSLab/maia3, AGPL-3.0 code, weights from Hugging Face) is a
human-move transformer: given a position and a rating it predicts what a
player of that rating would play.  The fair-play scoring compares the played
move to Maia's top-1 move at the mover's rating (`fairplay._slot_stats`:
``maia_top1_rate``) — the "move at your rating" cheat helpers (ATLAS blue
arrow) play exactly that top-1, so they match it almost every time while an
honest player matches it ~2 times in 5.

The model runs in a SEPARATE subprocess (``scripts/maia_worker.py``, one per
worker) and is never imported into chessstats: the app itself stays free of
the AGPL code and of the torch dependency.  Point ``CHESSSTATS_MAIA_PYTHON``
at a Python that has ``maia3`` + ``torch`` installed; without it every entry
point here no-ops (the signal simply stays absent).

Setup of that Python (outside the app; see docs/fairplay.md):
  git clone https://github.com/CSSLab/maia3 /tmp/maia-atlas
  cd /tmp/maia-atlas && uv venv --python 3.13 .venv
  uv pip install --python .venv/bin/python torch numpy python-chess huggingface-hub
  uv pip install --python .venv/bin/python -e .
  export CHESSSTATS_MAIA_PYTHON=/tmp/maia-atlas/.venv/bin/python

CLI backfill (writes `maia_move` rows for every judged candidate position):
  PYTHONPATH=src .venv/bin/python -m chessstats.maia --db var/chessstats.db --workers 10
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from pathlib import Path

import sqlite3

from .fairplay import DECISIVE_DIFF

MODEL = "maia3-5m"           # CSSLab/maia3 5M top-1, temperature 0
POLICY = "chesscom_like_v2"  # label policy whose contested window we mirror
ENV_PYTHON = "CHESSSTATS_MAIA_PYTHON"
PIECE_LIMIT = 28             # same midgame window as fairplay._slot_stats


def python_cmd() -> str | None:
    """The interpreter that runs the Maia worker (None = disabled)."""
    return os.environ.get(ENV_PYTHON) or None


def worker_script() -> Path:
    return Path(__file__).resolve().parents[2] / "scripts" / "maia_worker.py"


def available() -> bool:
    """True when a configured worker python imports maia3 + torch."""
    py = python_cmd()
    if not py:
        return False
    try:
        r = subprocess.run([py, str(worker_script()), "--check"],
                           capture_output=True, text=True, timeout=120)
        return r.returncode == 0
    except Exception:
        return False


def pending(conn: sqlite3.Connection, *, limit: int | None = None,
            game_ids: list[int] | None = None) -> list[tuple[int, str, int, int]]:
    """(position_id, fen, self_elo, oppo_elo) for every contested midgame
    position of a labeled game that has no `maia_move` row yet.  The rating
    pair is the mover's rating (fallback: the opponent's) and the opponent's
    rating (fallback: the mover's) — the exact pair `fairplay._attach_maia`
    looks up."""
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (POLICY,)).fetchone()
    if not pol:
        return []
    have = {(r[0], r[1], r[2]) for r in conn.execute(
        "SELECT position_id, self_elo, oppo_elo FROM maia_move WHERE model=?",
        (MODEL,))}
    q = """SELECT DISTINCT m.played_position_id AS pid, p.fen AS fen,
                  COALESCE(gp_s.rating, gp_o.rating) AS self_elo,
                  COALESCE(gp_o.rating, gp_s.rating) AS oppo_elo
           FROM move m
           JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
           JOIN game g ON g.id = m.game_id AND g.rules = 'chess'
           JOIN position p ON p.id = m.played_position_id
           LEFT JOIN game_player gp_s ON gp_s.game_id = m.game_id
                AND gp_s.color = (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
           LEFT JOIN game_player gp_o ON gp_o.game_id = m.game_id
                AND gp_o.color = (CASE WHEN m.ply % 2 = 0 THEN 'black' ELSE 'white' END)
           WHERE ml.wc_before BETWEEN ? AND ? AND p.piece_count < ?
             AND ml.is_only_move = 0"""
    params: list = [pol["id"], DECISIVE_DIFF, 1 - DECISIVE_DIFF, PIECE_LIMIT]
    if game_ids:
        q += " AND m.game_id IN (" + ",".join("?" * len(game_ids)) + ")"
        params += list(game_ids)
    out: list[tuple[int, str, int, int]] = []
    for r in conn.execute(q, params):
        if r["self_elo"] is None:
            continue
        key = (r["pid"], r["self_elo"], r["oppo_elo"])
        if key in have:
            continue
        out.append((r["pid"], r["fen"], int(r["self_elo"]), int(r["oppo_elo"])))
        if limit is not None and len(out) >= limit:
            break
    return out


def status(conn: sqlite3.Connection) -> dict:
    """Coverage summary: candidate keys total, predicted, missing."""
    pol = conn.execute("SELECT id FROM label_policy WHERE name=?",
                       (POLICY,)).fetchone()
    n_cand = 0
    n_done = 0
    if pol:
        n_cand = conn.execute(
            """SELECT COUNT(*) FROM (
                 SELECT DISTINCT m.played_position_id AS pid,
                        COALESCE(gp_s.rating, gp_o.rating) AS se,
                        COALESCE(gp_o.rating, gp_s.rating) AS oe
                 FROM move m
                 JOIN move_label ml ON ml.move_id = m.id AND ml.policy_id = ?
                 JOIN game g ON g.id = m.game_id AND g.rules = 'chess'
                 JOIN position p ON p.id = m.played_position_id
                 LEFT JOIN game_player gp_s ON gp_s.game_id = m.game_id
                      AND gp_s.color = (CASE WHEN m.ply % 2 = 0 THEN 'white' ELSE 'black' END)
                 LEFT JOIN game_player gp_o ON gp_o.game_id = m.game_id
                      AND gp_o.color = (CASE WHEN m.ply % 2 = 0 THEN 'black' ELSE 'white' END)
                 WHERE ml.wc_before BETWEEN ? AND ? AND p.piece_count < ?
                   AND ml.is_only_move = 0
                   AND COALESCE(gp_s.rating, gp_o.rating) IS NOT NULL)""",
            (pol["id"], DECISIVE_DIFF, 1 - DECISIVE_DIFF, PIECE_LIMIT)).fetchone()[0]
        n_done = conn.execute(
            "SELECT COUNT(*) FROM maia_move WHERE model=?", (MODEL,)).fetchone()[0]
    return {"model": MODEL, "python": bool(python_cmd()),
            "available": available(), "candidate_keys": n_cand,
            "predicted": n_done}


def run_predictions(conn: sqlite3.Connection, *, workers: int = 8,
                    limit: int | None = None,
                    game_ids: list[int] | None = None,
                    progress=None) -> dict:
    """Compute and store `maia_move` rows for the pending keys.  Returns
    counters {"pending", "written", "failed"}.  Spawns `workers` copies of
    scripts/maia_worker.py with CHESSSTATS_MAIA_PYTHON."""
    py = python_cmd()
    if not py:
        return {"pending": 0, "written": 0, "failed": 0,
                "error": f"{ENV_PYTHON} not set"}
    keys = pending(conn, limit=limit, game_ids=game_ids)
    if not keys:
        return {"pending": 0, "written": 0, "failed": 0}
    workers = max(1, min(workers, len(keys)))
    chunks = [keys[i::workers] for i in range(workers)]

    results: list[tuple] = []
    errors: list[tuple[int, str]] = []
    lock = threading.Lock()
    done = 0
    t0 = time.time()

    def work(chunk: list[tuple[int, str, int, int]]) -> None:
        nonlocal done
        p = subprocess.Popen(
            [py, str(worker_script())], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            bufsize=1)
        try:
            assert p.stdin is not None and p.stdout is not None
            for (pid, fen, selo, oelo) in chunk:
                req = json.dumps({"id": pid, "fen": fen,
                                  "self_elo": selo, "oppo_elo": oelo})
                try:
                    p.stdin.write(req + "\n")
                    p.stdin.flush()
                    line = p.stdout.readline()
                except (BrokenPipeError, OSError):
                    line = ""
                if not line:
                    with lock:
                        errors.append((pid, "worker died"))
                    continue
                try:
                    rec = json.loads(line)
                except Exception:
                    with lock:
                        errors.append((pid, "bad json"))
                    continue
                if rec.get("error"):
                    with lock:
                        errors.append((pid, str(rec["error"])))
                    continue
                with lock:
                    results.append((pid, selo, oelo, rec["top1"],
                                    rec.get("top1_prob"), rec.get("top3")))
                    done += 1
                    if progress and done % 2000 == 0:
                        progress(f"  {done}/{len(keys)} "
                                 f"({time.time() - t0:.0f}s)")
        finally:
            try:
                p.stdin and p.stdin.close()
            except Exception:
                pass
            try:
                p.terminate()
                p.wait(timeout=5)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass

    threads = [threading.Thread(target=work, args=(c,), daemon=True)
               for c in chunks if c]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    now = int(time.time() * 1000)
    conn.executemany(
        """INSERT OR REPLACE INTO maia_move
              (position_id, model, self_elo, oppo_elo, top1_uci, top1_prob,
               top3_uci, created_utc)
           VALUES (?,?,?,?,?,?,?,?)""",
        [(pid, MODEL, selo, oelo, top1, prob, top3, now)
         for (pid, selo, oelo, top1, prob, top3) in results])
    conn.commit()
    return {"pending": len(keys), "written": len(results),
            "failed": len(errors)}


def ensure_predictions(conn: sqlite3.Connection,
                       game_ids: list[int] | None = None) -> dict | None:
    """Best-effort hook for the analyzer: predict what is missing for the
    given games (or the whole DB) when a Maia runtime is configured.  Never
    raises — the analysis pipeline must not fail because Maia is absent."""
    if not python_cmd():
        return None
    try:
        return run_predictions(conn, workers=4, game_ids=game_ids)
    except Exception:
        return None


def _main() -> None:
    import argparse
    from .db import open_db

    ap = argparse.ArgumentParser(
        description="Compute Maia-3 predictions (maia_move) for fair-play")
    ap.add_argument("--db", default="var/chessstats.db")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--status", action="store_true",
                    help="print coverage and exit")
    args = ap.parse_args()

    conn = open_db(args.db)
    if args.status:
        print(json.dumps(status(conn), indent=1))
        return
    st = status(conn)
    if not st["available"]:
        raise SystemExit(
            f"Maia worker not available: set {ENV_PYTHON} to a python with "
            f"maia3 + torch (see docs/fairplay.md)")
    print(f"maia: {st['candidate_keys']} candidate keys, {st['predicted']} "
          f"already predicted", flush=True)
    res = run_predictions(conn, workers=args.workers, limit=args.limit,
                          progress=print)
    print(f"maia: done {res}", flush=True)


if __name__ == "__main__":
    _main()
