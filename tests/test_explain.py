"""Deterministic explanation rendering: UCI->SAN lines, hanging-piece
geometry, and per-label sentences (no LLM)."""
import chess
import pytest

from chessstats.explain import MoveFacts, hangs, line_to_san, render

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
# white pawn e4 is attacked by the black d5 pawn and undefended
HUNG_AFTER = "4k3/8/8/3p4/4P3/8/8/4K3 b - - 0 1"
# same, but a white f3 pawn defends e4
DEFENDED_AFTER = "4k3/8/8/3p4/4P3/5P2/8/4K3 b - - 0 1"


def facts(**overrides):
    base = dict(san="e4", piece="p", from_sq="e2", to_sq="e4", label="good",
                wc_loss=0.05, is_only_move=False, is_sac=False,
                found_at_depth=None, engine_best_san=None,
                engine_line_uci=None, before_fen=START, after_fen=AFTER_E4,
                gave_check=False)
    base.update(overrides)
    return MoveFacts(**base)


def test_line_to_san_renders_legal_tokens():
    # a PV is replayed move by move (both sides) and rendered as SAN
    assert line_to_san(START, "e2e4 e7e5 g1f3 b8c6 f1b5") == "e4 e5 Nf3 Nc6 Bb5"
    assert line_to_san(START, "e2e4 e7e5 g1f3", max_moves=1) == "e4"
    assert line_to_san(START, "e2e4 e7e5 g1f3", max_moves=2) == "e4 e5"
    assert line_to_san(START, "") == ""


def test_line_to_san_stops_on_bad_tokens_and_invalid_fen():
    # non-UCI token ends replay cleanly, keeping the legal prefix
    assert line_to_san(START, "e2e4 e7e5 nonsense g1f3") == "e4 e5"
    # a move illegal in the position stops the line (g1f3 after white's e4)
    assert line_to_san(START, "e2e4 g1f3 d2d4") == "e4"
    assert line_to_san(START, "e2e4 e7e5 g1f3 e7e5") == "e4 e5 Nf3"
    assert line_to_san(START, "bogus") == ""
    # unparsable FEN returns the empty string
    assert line_to_san("not a fen", "e2e4") == ""


def test_hangs_detects_attacked_undefended_piece():
    board = chess.Board(HUNG_AFTER)
    assert hangs(board, mover=True, to_sq="e4") is True
    # a defending piece makes it not hang
    assert hangs(chess.Board(DEFENDED_AFTER), mover=True, to_sq="e4") is False
    # empty square
    assert hangs(board, mover=True, to_sq="e5") is False
    # piece at the square belongs to the other side
    assert hangs(board, mover=True, to_sq="d5") is False
    assert hangs(board, mover=False, to_sq="d5") is True


def test_render_brilliant_variants():
    out = render(facts(label="brilliant", found_at_depth=18, is_sac=True,
                       san="Nxf7"))
    assert len(out) == 2
    assert out[0] == "Nxf7 is brilliant: the engine only found it at depth 18."
    assert out[1] == "It is a sound sacrifice — every alternative loses more."

    out = render(facts(label="brilliant", found_at_depth=None, is_sac=False,
                       san="Qh5"))
    assert out == ["It is a sound only move — every alternative loses more."]


def test_render_best_variants():
    out = render(facts(label="best", san="Nf3", is_only_move=True))
    assert out == ["Nf3 is the engine's top choice at this depth.",
                   "It was effectively the only move — anything else "
                   "collapses the position."]
    out = render(facts(label="best", san="Nf3", is_only_move=False))
    assert out == ["Nf3 is the engine's top choice at this depth."]


def test_render_excellent():
    out = render(facts(label="excellent", san="Nf3"))
    assert out == ["Nf3 nearly matches the engine's line: under 2% "
                   "of win chance separates them."]


def test_render_good_and_dubious_with_engine_alternative():
    out = render(facts(label="good", san="Nf3", wc_loss=0.07,
                       engine_best_san="d4"))
    assert out == ["Nf3 is playable but not the engine's pick "
                   "(7% win chance conceded).", "Engine preferred d4."]

    out = render(facts(label="good", san="Nf3", engine_best_san="Nf3"))
    assert out == ["Nf3 is playable but not the engine's pick "
                   "(5% win chance conceded)."]

    out = render(facts(label="dubious", san="a3", wc_loss=0.12,
                       engine_best_san="d4"))
    assert out == ["a3 is slightly risky: about 12% win chance lost.",
                   "Engine preferred d4."]

    out = render(facts(label="dubious", san="a3"))
    assert out == ["a3 is slightly risky: about 5% win chance lost."]


@pytest.mark.parametrize("label, word", [
    ("inaccuracy", "Inaccuracy"),
    ("mistake", "Mistake"),
    ("blunder", "Blunder"),
])
def test_render_error_labels_with_line_and_engine_pref(label, word):
    out = render(facts(label=label, san="Qh5", wc_loss=0.31,
                       engine_best_san="Nf3",
                       engine_line_uci="e2e4 e7e5 g1f3"))
    assert out == [
        f"{word}: Qh5 gives up about 31% win chance.",
        "Engine preferred Nf3.",
        "The line could have been: e4 e5 Nf3.",
    ]


def test_render_error_label_without_pref_or_playable_line():
    # engine_best_san equals the played move; illegal line yields no sentence
    out = render(facts(label="blunder", san="e4", wc_loss=0.4,
                       engine_best_san="e4", engine_line_uci="bogus"))
    assert out == ["Blunder: e4 gives up about 40% win chance."]

    out = render(facts(label="mistake", san="e4", wc_loss=0.2,
                       engine_line_uci="e2e4"))
    assert out[-1] == "The line could have been: e4."


def test_render_tolerates_invalid_fens():
    out = render(facts(label="good", before_fen="bad", after_fen="also bad",
                       engine_line_uci="e2e4 e7e5"))
    assert out == ["e4 is playable but not the engine's pick "
                   "(5% win chance conceded)."]

    out = render(facts(label="blunder", before_fen="bad",
                       after_fen="bad", engine_best_san="Nf3"))
    assert out == ["Blunder: e4 gives up about 5% win chance.",
                   "Engine preferred Nf3."]


def test_render_geometry_sentence_for_hung_piece():
    out = render(facts(label="good", after_fen=HUNG_AFTER, piece="p"))
    assert out[-1] == "The pawn on e4 is left attacked and undefended."

    out = render(facts(label="good", after_fen=HUNG_AFTER, piece="x"))
    assert out[-1] == "The piece on e4 is left attacked and undefended."

    # a defended piece adds no geometry sentence
    out = render(facts(label="good", after_fen=DEFENDED_AFTER, piece="p"))
    assert not any("left attacked" in s for s in out)
