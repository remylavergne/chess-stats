"""D-19 explanation rendering: deterministic templates over stored facts.

Every sentence traces to an engine fact (evaluation pv, found_at_depth,
material/attack geometry from python-chess on stored FENs) or the versioned
label policy's reason JSON. No LLM anywhere; phase 4 may rephrase the output.
"""
from __future__ import annotations

from dataclasses import dataclass

import chess


@dataclass(frozen=True)
class MoveFacts:
    """Everything render() needs for one move, straight from v-analysis rows."""
    san: str
    piece: str
    from_sq: str
    to_sq: str
    label: str
    wc_loss: float
    is_only_move: bool
    is_sac: bool
    found_at_depth: int | None
    engine_best_san: str | None
    engine_line_uci: str | None      # space-separated UCI from played pos
    before_fen: str                  # position the move was played from
    after_fen: str                   # position after the move
    gave_check: bool


PIECE_NAME = {"p": "pawn", "n": "knight", "b": "bishop",
              "r": "rook", "q": "queen", "k": "king"}


def line_to_san(fen: str, uci_line: str, max_moves: int = 6) -> str:
    """UCI pv -> readable SAN line ('Nf3 d5 Bb5+ ...'); stops at first
    illegal/replay break (quiescence tails stay raw, that's fine)."""
    try:
        board = chess.Board(fen)
    except ValueError:
        return ""
    out: list[str] = []
    for tok in uci_line.split()[:max_moves]:
        try:
            mv = chess.Move.from_uci(tok)
        except ValueError:
            break
        if mv not in board.legal_moves:
            break
        out.append(board.san(mv))
        board.push(mv)
    return " ".join(out)


def hangs(board_after: chess.Board, mover: bool, to_sq: str) -> bool:
    """Mover's landed piece attacked and undefended (board AFTER the move)."""
    sq = chess.parse_square(to_sq)
    if board_after.piece_at(sq) is None or board_after.piece_at(sq).color != mover:
        return False
    opp = not mover
    return (board_after.is_attacked_by(opp, sq)
            and not board_after.is_attacked_by(mover, sq))


def render(f: MoveFacts) -> list[str]:
    """Ordered sentences (0..3) explaining the label for one move."""
    out: list[str] = []
    try:
        before = chess.Board(f.before_fen)
    except ValueError:
        before = None
    try:
        after = chess.Board(f.after_fen)
    except ValueError:
        after = None

    engine_pref = (f"Engine preferred {f.engine_best_san}."
                   if f.engine_best_san and f.engine_best_san != f.san else "")
    line = ""
    if f.engine_line_uci and before is not None:
        san_line = line_to_san(f.before_fen, f.engine_line_uci)
        if san_line:
            line = f"The line could have been: {san_line}."

    if f.label == "brilliant":
        why = f.san
        if f.found_at_depth:
            out.append(f"{why} is brilliant: the engine only found it "
                       f"at depth {f.found_at_depth}.")
        kind = "sacrifice" if f.is_sac else "only move"
        out.append(f"It is a sound {kind} — every alternative loses more.")
        return out

    if f.label == "best":
        out.append(f"{f.san} is the engine's top choice at this depth.")
        if f.is_only_move:
            out.append("It was effectively the only move — anything else "
                       "collapses the position.")
        return out

    pct = round(f.wc_loss * 100)
    if f.label == "excellent":
        out.append(f"{f.san} nearly matches the engine's line: under 2% "
                   f"of win chance separates them.")
    elif f.label == "good":
        out.append(f"{f.san} is playable but not the engine's pick "
                   f"({pct}% win chance conceded).")
        if engine_pref:
            out.append(engine_pref)
    elif f.label == "dubious":
        out.append(f"{f.san} is slightly risky: about {pct}% win chance lost.")
        if engine_pref:
            out.append(engine_pref)
    elif f.label in ("inaccuracy", "mistake", "blunder"):
        word = {"inaccuracy": "Inaccuracy", "mistake": "Mistake",
                "blunder": "Blunder"}[f.label]
        out.append(f"{word}: {f.san} gives up about {pct}% win chance.")
        if engine_pref:
            out.append(engine_pref)
        if line:
            out.append(line)

    # geometry fact: hung the piece we just moved (any non-brilliant label)
    if after is not None:
        mover = not after.turn          # whoever moved into this position
        if hangs(after, mover, f.to_sq):
            name = PIECE_NAME.get(f.piece, "piece")
            out.append(f"The {name} on {f.to_sq} is left attacked and undefended.")
    return out
