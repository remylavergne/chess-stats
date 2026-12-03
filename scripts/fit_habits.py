#!/usr/bin/env python3
"""Fit habit clusters (embed + k-means) for one account. Requires the
embeddings endpoint (Settings: embed_url/embed_model) for positions not yet
embedded."""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from chessstats.db import open_db
from chessstats import habit


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="var/chessstats.db")
    ap.add_argument("--account", default="remylavergne")
    ap.add_argument("--k", type=int, default=14)
    args = ap.parse_args()
    conn = open_db(args.db)
    info = habit.fit_account(conn, args.account, k=args.k)
    print(info)
    for h in habit.habits(conn, args.account, "chesscom_like_v2"):
        print(f"[{h['cluster_id']:>2}] big {h['big']:>3} ({h['big_rate']:>4}% of {h['moves']:>4}) "
              f"pos {h['positions']:>4}  {h['tagline']}")


if __name__ == "__main__":
    main()
