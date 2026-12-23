"""Maia-3 prediction worker (runs in a SEPARATE Python process).

The app never imports maia3/torch: `chessstats.maia` spawns this script with
the python given by CHESSSTATS_MAIA_PYTHON (one process per worker) and
talks JSON-lines over stdin/stdout.

Request  (one JSON object per line on stdin):
  {"id": <int>, "fen": "<full FEN>", "self_elo": <int>, "oppo_elo": <int>}
Response (one JSON object per line on stdout):
  {"id": <int>, "top1": "<uci>", "top1_prob": 0.23, "top3": "u1 u2 u3"}
  or {"id": <int>, "error": "<message>"}

Model: Maia3 5M (UofTCSSLab/Maia3-5M), deterministic top-1 (temperature 0),
conditioned on self_elo (the mover's rating) and oppo_elo (the opponent's).
"""
from __future__ import annotations

import json
import sys

import chess


def main() -> None:
    if "--check" in sys.argv:
        import maia3  # noqa: F401
        import torch  # noqa: F401
        print("ok")
        return

    # keep one core per worker: the parent runs several in parallel
    import torch
    torch.set_num_threads(1)

    from maia3.dataset import tokenize_board
    from maia3.uci import Maia3UCIEngine, parse_args

    cfg = parse_args(["--model", "5m", "--multipv", "3"])
    eng = Maia3UCIEngine(cfg)
    eng.ensure_model_loaded()
    eng.temperature = 0.0  # deterministic argmax

    out = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            board = chess.Board(req["fen"])
            if board.is_game_over():
                out.write(json.dumps({"id": rid, "error": "game over"}) + "\n")
                out.flush()
                continue
            eng.board = board
            eng.self_elo = int(req["self_elo"])
            eng.oppo_elo = int(req.get("oppo_elo") or req["self_elo"])
            eng.history.clear()
            eng.history.append(tokenize_board(eng.board))
            mv, top = eng.score_moves()
            if mv is None:
                out.write(json.dumps({"id": rid, "error": "no move"}) + "\n")
            else:
                out.write(json.dumps({
                    "id": rid,
                    "top1": mv.uci(),
                    "top1_prob": round(float(top[0]["policy"]), 4) if top else None,
                    "top3": " ".join(m["move"].uci() for m in top[:3]),
                }) + "\n")
        except Exception as exc:  # keep the worker alive for the next line
            try:
                out.write(json.dumps({"id": rid,
                                      "error": f"{type(exc).__name__}: {exc}"}) + "\n")
            except Exception:
                pass
        out.flush()


if __name__ == "__main__":
    main()
