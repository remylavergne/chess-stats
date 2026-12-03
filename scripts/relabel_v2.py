"""One-shot: register chesscom_like_v2 and relabel every analyzed game.

Engine work is bounded: eval cache keeps the standard pass at zero new
evaluations; only positions newly flagged by V2's candidate trigger get the
d22 brilliant pass. Run from repo root: .venv/bin/python scripts/relabel_v2.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from chessstats.analysis import (BRILLIANT_PARAMS, STANDARD_PARAMS, Analyzer)
from chessstats.db import open_db
from chessstats.engine.stockfish import StockfishPool
from chessstats.labeling import ChessComLikeV2

DB = Path("var/chessstats.db")


def main() -> None:
    conn = open_db(DB)
    gids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE rules='chess' AND "
        "EXISTS(SELECT 1 FROM move WHERE game_id=game.id) ORDER BY id")]
    print(f"relabelling {len(gids)} chess games with chesscom_like_v2", flush=True)
    pool = StockfishPool(12, hash_mb=384)
    try:
        res = Analyzer(conn, pool).full_pipeline(gids, ChessComLikeV2())
    finally:
        pool.close()
    print("standard:", res["standard"], "\ncandidates:", res["brilliant_candidates"],
          "\nbrilliant:", res["brilliant"], "\nlabels:", res["labels_written"],
          "\nskipped:", res["games_skipped"], flush=True)
    for r in conn.execute(
            "SELECT ml.label, COUNT(*) c FROM move_label ml "
            "JOIN label_policy p ON p.id=ml.policy_id WHERE p.name='chesscom_like_v2' "
            "GROUP BY 1 ORDER BY c DESC"):
        print(f"  {r['label']:10s} {r['c']}")


if __name__ == "__main__":
    main()
