"""Maia-3 top-1 move predictor for the ATLAS cheat-sim bench.

ATLAS (chesscheats.com) draws a blue dotted arrow = "the move a player at your
rating would make" (its Maia3 model), and tells users to play mostly that
one. This helper reproduces that arrow for a list of positions.

Run with a Python env that has `maia3` + `torch` installed (the project
.venv works once `uv pip install --python .venv/bin/python torch
"maia3 @ git+https://github.com/CSSLab/maia3"` has been run):
  .venv/bin/python scripts/atlas_maia_predict.py in.json out.json

Input JSON:  [{"fen": "...", "elo": 420, "oppo_elo": 450}, ...]
Output JSON: {"<fen>|<elo>|<oppo_elo>": {"uci": "...", "prob": 0.23,
              "top": [["uci", 0.23], ...]}, ...}
(5M model, the smallest one shipped under UofTCSSLab/Maia3-5M.)
"""
from __future__ import annotations

import json
import sys
import time

import chess


def main() -> None:
    if len(sys.argv) < 3:
        raise SystemExit("usage: atlas_maia_predict.py in.json out.json [model=5m]")
    in_path, out_path = sys.argv[1], sys.argv[2]
    model = sys.argv[3] if len(sys.argv) > 3 else "5m"

    from maia3.uci import Maia3UCIEngine, parse_args
    from maia3.dataset import tokenize_board

    cfg = parse_args(["--model", model, "--multipv", "3"])
    eng = Maia3UCIEngine(cfg)
    eng.ensure_model_loaded()
    eng.temperature = 0.0  # deterministic argmax

    positions = json.load(open(in_path))
    out: dict[str, dict] = {}
    t0 = time.time()
    for i, p in enumerate(positions):
        fen = p["fen"]
        elo = int(p.get("elo") or 1500)
        oppo = int(p.get("oppo_elo") or elo)
        key = f"{fen}|{elo}|{oppo}"
        if key in out:
            continue
        try:
            board = chess.Board(fen)
        except ValueError:
            continue
        if board.is_game_over():
            continue
        eng.board = board
        eng.self_elo = elo
        eng.oppo_elo = oppo
        eng.history.clear()
        eng.history.append(tokenize_board(eng.board))
        mv, top = eng.score_moves()
        if mv is None:
            continue
        out[key] = {
            "uci": mv.uci(),
            "prob": float(top[0]["policy"]) if top else None,
            "top": [[m["move"].uci(), round(float(m["policy"]), 4)]
                    for m in top],
        }
        if (i + 1) % 250 == 0:
            print(f"  {i + 1}/{len(positions)} ({time.time() - t0:.0f}s)",
                  file=sys.stderr, flush=True)

    json.dump(out, open(out_path, "w"))
    print(f"wrote {len(out)} predictions -> {out_path} "
          f"({time.time() - t0:.0f}s)", file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
