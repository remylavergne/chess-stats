#!/usr/bin/env python
"""Analyze every ingested chess.com game at production depth (D-11).
Resumable: kill mid-run, rerun; cached positions are never re-searched."""
import json
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))

from chessstats.analysis import STANDARD_PARAMS, BRILLIANT_PARAMS, Analyzer  # noqa: E402
from chessstats.db import open_db  # noqa: E402
from chessstats.engine.stockfish import StockfishPool  # noqa: E402
from chessstats.ingest import Ingestor  # noqa: E402
from chessstats.labeling import ChessComLikeV1  # noqa: E402
from chessstats.sources.chesscom import ChessComAdapter  # noqa: E402
from chessstats.core.contracts import RawPayload  # noqa: E402

FIX = pathlib.Path(__file__).resolve().parents[1] / "design" / "fixtures"
DB = pathlib.Path(__file__).resolve().parents[1] / "var" / "chessstats.db"
USERNAME = "remylavergne"


def main() -> None:
    conn = open_db(DB)
    adapter = ChessComAdapter()
    payloads, games = [], []
    for f in sorted(FIX.glob("archive_*.json")):
        c = f.read_bytes()
        parsed = adapter.parse_archive(c)
        payloads.append(RawPayload(
            kind="archive", url=str(f), content=c, source="chesscom",
            fetched_utc_ms=0, source_game_ids=[g.source_game_id for g in parsed]))
        games.extend(parsed)
    t0 = time.time()
    ing = Ingestor(conn, USERNAME).ingest(payloads, games)
    print(f"ingest: {ing} ({time.time()-t0:.1f}s)", flush=True)

    game_ids = [r["id"] for r in conn.execute(
        "SELECT id FROM game WHERE (source_extra IS NULL OR "
        "json_extract(source_extra,'$.ingest_error') IS NULL) ORDER BY id")]
    print(f"analyzing {len(game_ids)} games @ {STANDARD_PARAMS} + "
          f"{BRILLIANT_PARAMS}", flush=True)

    pool = StockfishPool(12, hash_mb=384)
    an = Analyzer(conn, pool)
    t1 = time.time()
    out = an.full_pipeline(game_ids, ChessComLikeV1(),
                           standard_params=STANDARD_PARAMS,
                           brilliant_params=BRILLIANT_PARAMS)
    pool.close()
    dt = time.time() - t1
    print(f"standard: searched={out['standard'].positions_searched} "
          f"evals={out['standard'].evaluations_written} "
          f"({out['standard'].elapsed_s:.0f}s)", flush=True)
    print(f"brilliant candidates: {out['brilliant_candidates']} "
          f"evals={out['brilliant'].evaluations_written} "
          f"({out['brilliant'].elapsed_s:.0f}s)", flush=True)
    print(f"labels written: {out['labels_written']}  total {dt:.0f}s", flush=True)
    dist = {r["label"]: r["c"] for r in conn.execute(
        "SELECT ml.label, COUNT(*) c FROM move_label ml GROUP BY ml.label")}
    print("distribution:", json.dumps(dist), flush=True)
    print("DONE", flush=True)


if __name__ == "__main__":
    main()
