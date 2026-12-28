// @vitest-environment jsdom
// Regression tests for MomentCard: board orientation/marks, SAN engine line,
// lichess drill/continuation hrefs (paste preference + position fallback),
// explain/ask/ply callbacks, merged badge, clock phases and missing entry.
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { MomentCard } from "@/components/viewer/MomentCard";
import type { Analysis, MomentEntry, MomentMark, Move } from "@/lib/api";

vi.mock("@/components/Board", () => ({
  Board: (props: { fen: string; orientation: string; marks: unknown }) => (
    <div
      data-testid="board"
      data-fen={props.fen}
      data-orientation={props.orientation}
      data-marks={JSON.stringify(props.marks)}
    />
  ),
}));

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const BEFORE_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
const AFTER_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";
const NEXT_FEN = "rnbqkbnr/pppppppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";

const PLAYERS: Analysis["players"] = {
  white: { name: "Alice", rating: 1800 },
  black: { name: "Bob", rating: 1900 },
};

const move = (over: Partial<Move> = {}): Move => ({
  ply: 3, san: "Qh5", uci: "d8h5", from: "d8", to: "h5", piece: "q",
  clock_ms: 42_000, is_capture: false, is_castle: false, promotion: null,
  label: "blunder",
  eval: { cp: -250, mate_in: null, before_fen: BEFORE_FEN },
  wc: { before: 0.62, after: 0.31, loss: 0.31 },
  flags: { sac: false, only: false, found_at_depth: null },
  phase: "opening",
  best_line: "e7e5 g1f3",
  explanation: [],
  pattern: [7, "hanging queen"],
  ...over,
});

const MARK: MomentMark = { ply: 3, kind: "blunder", merged: [5, 8] };
const ENTRY: MomentEntry = {
  ply: 3, title: "Queen lost", body_md: "The **queen** at ply 2 is trapped.",
  model: "gpt-test", updated_utc: Date.UTC(2025, 0, 2, 12),
};
const CONTINUATION = [move({ ply: 4, san: "Nf6", from: "g8", to: "f6", uci: "g8f6",
  eval: { cp: 120, mate_in: null, before_fen: NEXT_FEN } })];

type MomentCardProps = ComponentProps<typeof MomentCard>;

function renderCard(over: Partial<MomentCardProps> = {}) {
  const props: MomentCardProps = {
    mark: MARK, move: move(), entry: ENTRY, ownerColor: "white", players: PLAYERS,
    continuation: CONTINUATION, gameResult: "black", timeClass: "blitz",
    onExplain: vi.fn(), onAsk: vi.fn(), onPly: vi.fn(),
    ...over,
  };
  const view = render(
    <LangProvider>
      <MomentCard {...props} />
    </LangProvider>,
  );
  return { ...view, props };
}

const openedUrl = () => String(vi.mocked(window.open).mock.calls.at(-1)![0]);

const queryParam = (url: string, key: string) =>
  new URL(url).searchParams.get(key);

beforeEach(() => {
  vi.spyOn(window, "open").mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("MomentCard", () => {
  test("renders header metadata, board orientation and marks", () => {
    const { container, getByTestId } = renderCard();
    expect(getByTestId("board")).toHaveAttribute("data-fen", BEFORE_FEN);
    // ownerColor wins over the mover's colour for orientation
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(JSON.parse(getByTestId("board").dataset.marks!)).toEqual({
      from: "d8", to: "h5", color: "blunder", bestFrom: "e7", bestTo: "e5",
    });

    const text = container.textContent!;
    expect(text).toContain("Blunder");
    expect(text).toContain("2…Qh5");
    expect(text).toContain("ply 3");
    expect(text).toContain("(+3… +5.)");
    expect(text).toContain("Bob (black)");
    expect(text).toContain("opening");
    expect(text).toContain("win 62 → 31%");
    expect(text).toContain("−31%");
    expect(text).toContain("42.0s left");
    expect(text).toContain("label: Blunder");
    // engine best line converted from UCI to SAN
    expect(text).toContain("engine: e5 Nf3");
    expect(text).toContain("recurring pattern: hanging queen");
    expect(text).toContain("02/01/2025");
    expect(text).toContain("gpt-test");
    expect(text).toContain("The queen at ply 2 is trapped.");
  });

  test("owner side is labelled 'you' and viewed from the owner's side", () => {
    const { container, getByTestId } = renderCard({ ownerColor: "black" });
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(container.textContent).toContain("you");
    expect(container.textContent).not.toContain("Bob (black)");
  });

  test("low clock uses the warning badge and daily reports time spent on the move", () => {
    const low = renderCard({ move: move({ clock_ms: 29_000 }) });
    const badgeText = screen.getByText(/29\.0s left/);
    expect(badgeText.className).toContain("border-warning");
    low.unmount();

    const daily = renderCard({ timeClass: "daily" });
    expect(daily.container.textContent).toContain("42.0s on the move");
    expect(daily.container.textContent).not.toContain("42.0s left");
  });

  test("Drill in Lichess prefers /paste?pgn= with the engine line and falls back to the position URL", () => {
    const { unmount } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Drill in Lichess" }));
    const url = openedUrl();
    expect(url.startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    expect(vi.mocked(window.open).mock.calls[0][1]).toBe("_blank");
    expect(vi.mocked(window.open).mock.calls[0][2]).toBe("noopener");
    const pgn = queryParam(url, "pgn")!;
    expect(pgn).toContain('[Event "ChessStats drill"]');
    expect(pgn).toContain('[White "Alice"]');
    expect(pgn).toContain('[Black "Bob"]');
    expect(pgn).toContain("e5");
    expect(pgn).toContain("Nf3");
    expect(pgn).toContain("[Result \"*\"]");
    unmount();

    // an unparseable engine line produces no drill PGN → bare position URL
    vi.mocked(window.open).mockClear();
    renderCard({ move: move({ best_line: "zzzz" }) });
    expect(screen.queryByText(/engine:/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Drill in Lichess" }));
    expect(openedUrl()).toBe(
      `https://lichess.org/analysis/standard/${BEFORE_FEN.replace(/ /g, "_")}`,
    );
  });

  test("Continue game in Lichess opens the real continuation PGN or does nothing without moves", () => {
    const { unmount } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Continue game in Lichess" }));
    const url = openedUrl();
    expect(url.startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    const pgn = queryParam(url, "pgn")!;
    expect(pgn).toContain('[Event "ChessStats game from moment"]');
    expect(pgn).toContain("Nf6");
    expect(pgn).toContain("0-1");
    unmount();

    vi.mocked(window.open).mockClear();
    renderCard({ continuation: [] });
    fireEvent.click(screen.getByRole("button", { name: "Continue game in Lichess" }));
    expect(window.open).not.toHaveBeenCalled();
  });

  test("Ask the coach seeds the question with move number, SAN and label", () => {
    const onAsk = vi.fn();
    renderCard({ onAsk });
    fireEvent.click(screen.getByRole("button", { name: "Ask the coach" }));
    expect(onAsk).toHaveBeenCalledWith(3, "why was ply 3 (2…Qh5) a Blunder?");
  });

  test("markdown ply chips call onPly, canLinkPly filters and hover wires previews", () => {
    const onPly = vi.fn();
    const onPlyPreview = vi.fn();
    const onPlyPreviewEnd = vi.fn();
    const { unmount } = renderCard({ onPly, onPlyPreview, onPlyPreviewEnd });
    const chip = screen.getByRole("button", { name: "ply 2" });
    fireEvent.click(chip);
    expect(onPly).toHaveBeenCalledWith(2);
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(onPlyPreview).toHaveBeenCalledWith(2, expect.any(Object));
    fireEvent.pointerLeave(chip);
    expect(onPlyPreviewEnd).toHaveBeenCalled();
    unmount();

    renderCard({ onPly, canLinkPly: () => false });
    expect(screen.queryByRole("button", { name: "ply 2" })).toBeNull();
  });

  test("coach prose in a moment links engine lines and hovers SAN moves when given the game", () => {
    // regression: moment explanations lacked the debrief/chat treatment
    const moves: Move[] = [
      move({ ply: 1, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
        eval: { cp: 20, mate_in: null, before_fen: START_FEN },
        best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" }),
      move({ ply: 2, san: "e5", uci: "e7e5", from: "e7", to: "e5", piece: "p",
        eval: { cp: -10, mate_in: null, before_fen: BEFORE_FEN }, best_line: null }),
      move({ ply: 3, san: "c4", uci: "c2c4", from: "c2", to: "c4", piece: "p",
        eval: { cp: 60, mate_in: null, before_fen: AFTER_E5 }, best_line: null }),
    ];
    const entry: MomentEntry = {
      ...ENTRY,
      body_md: "Le coup c4 était douteux. La ligne e4 e5 Nf3 Nc6 Bb5 est la meilleure.",
    };
    const onPlyPreview = vi.fn();
    const onPlyPreviewEnd = vi.fn();
    const onMovePreview = vi.fn();
    const onMoveClick = vi.fn();
    const onLinePreview = vi.fn();
    const onLinePlay = vi.fn();
    renderCard({ move: moves[2], entry, moves, onPlyPreview, onPlyPreviewEnd,
      onMovePreview, onMoveClick, onLinePreview, onLinePlay });

    // quoted engine line → Lichess link, hover hands the replayed sequence
    // to the animated preview (not a game ply lookup)
    const link = screen.getByRole("link", { name: "e4 e5 Nf3 Nc6 Bb5" });
    expect(link.getAttribute("href")).toContain("https://lichess.org/paste?pgn=");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ kind: "line", san: "e4", ply: 1, beforeFen: START_FEN, from: "e2", to: "e4" }),
      ]),
      expect.any(Object),
    );
    expect(onLinePreview.mock.calls[0][0]).toHaveLength(5);
    expect(onMovePreview).not.toHaveBeenCalled();
    expect(onPlyPreview).not.toHaveBeenCalled();
    fireEvent.pointerLeave(link);
    expect(onPlyPreviewEnd).toHaveBeenCalledTimes(1);
    // clicking the line opens the player with the sequence + Lichess URL
    fireEvent.click(link);
    expect(onLinePlay).toHaveBeenCalledWith(onLinePreview.mock.calls[0][0], link.getAttribute("href"));

    // standalone SAN token → hoverable move button
    const token = screen.getByRole("button", { name: "c4" });
    expect(token).toHaveAttribute("data-move-kind", "game");
    fireEvent.pointerEnter(token, { pointerType: "mouse" });
    expect(onMovePreview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "game", san: "c4", ply: 3 }),
      expect.any(Object),
    );
    fireEvent.pointerLeave(token);
    expect(onPlyPreviewEnd).toHaveBeenCalledTimes(2);
    fireEvent.click(token);
    expect(onMoveClick).toHaveBeenCalledWith(expect.objectContaining({ kind: "game", ply: 3 }));
  });

  test("a quoted continuation is ONE Lichess link whose hover starts after the unquoted best move", () => {
    // game 718 regression: the coach names the best move ("e4") and quotes
    // its continuation ("e5 Nf3 Nc6 Bb5") in the next sentence — the
    // continuation must be one link, never separate plan tokens
    const AFTER_E4_NORM = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const moves: Move[] = [
      move({ ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
        eval: { cp: 20, mate_in: null, before_fen: START_FEN },
        best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" }),
      move({ ply: 1, san: "e5", uci: "e7e5", from: "e7", to: "e5", piece: "p",
        eval: { cp: -10, mate_in: null, before_fen: AFTER_E4_NORM } }),
    ];
    const entry: MomentEntry = {
      ...ENTRY,
      body_md: "Le meilleur coup était e4 ; après e5 Nf3 Nc6 Bb5, la ligne tient.",
    };
    const onMovePreview = vi.fn();
    const onLinePreview = vi.fn();
    const onLinePlay = vi.fn();
    renderCard({ move: moves[0], entry, moves, onMovePreview, onLinePreview, onLinePlay });

    const link = screen.getByRole("link", { name: "e5 Nf3 Nc6 Bb5" });
    expect(link.getAttribute("href")).toContain("https://lichess.org/paste?pgn=");
    // none of the quoted continuation moves becomes a separate token
    expect(screen.queryByRole("button", { name: "e5" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Nf3" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bb5" })).toBeNull();

    // hover preview gets the full sequence, starting after the unquoted e4
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "line", san: "e5", ply: 1, beforeFen: AFTER_E4_NORM,
          from: "e7", to: "e5",
        }),
      ]),
      expect.any(Object),
    );
    expect(onLinePreview.mock.calls[0][0]).toHaveLength(4);
    fireEvent.pointerLeave(link);
    fireEvent.click(link);
    expect(onLinePlay).toHaveBeenCalledWith(onLinePreview.mock.calls[0][0], link.getAttribute("href"));

    // the isolated best move resolves from the mistake's own position
    const best = screen.getByRole("button", { name: "e4" });
    expect(best).toHaveAttribute("data-move-kind", "line");
    fireEvent.pointerEnter(best, { pointerType: "mouse" });
    expect(onMovePreview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "line", san: "e4", ply: 0, beforeFen: START_FEN }),
      expect.any(Object),
    );
  });

  test("without an explanation it still offers the Lichess shortcuts, coaching and ask", () => {
    const onExplain = vi.fn();
    const onAsk = vi.fn();
    const { container } = renderCard({ entry: null, onExplain, onAsk });
    expect(container.textContent).toContain("No explanation yet for this moment.");
    // Lichess shortcuts no longer depend on the explanation being present
    fireEvent.click(screen.getByRole("button", { name: "Drill in Lichess" }));
    expect(openedUrl().startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    vi.mocked(window.open).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Continue game in Lichess" }));
    expect(openedUrl().startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Coach this game's moments" }));
    expect(onExplain).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: "Ask the coach" }));
    expect(onAsk).toHaveBeenCalledWith(3, "why was ply 3 (2…Qh5) a Blunder?");
  });

  test("brilliant moment renders its badge, colour, label swatch and brilliant board brush", () => {
    const mark: MomentMark = { ply: 3, kind: "brilliant" };
    const { container, getByTestId } = renderCard({
      mark,
      move: move({ label: "brilliant" }),
    });

    // badge text + KIND_COLOR.brilliant background and white foreground
    const badge = screen.getByText("Brilliant");
    expect(badge.style.background).toBe("rgb(20, 159, 191)"); // #149fbf
    expect(badge.style.color).toBe("rgb(255, 255, 255)");

    // board is told to draw the played move with the brilliant brush
    expect(JSON.parse(getByTestId("board").dataset.marks!)).toEqual({
      from: "d8", to: "h5", color: "brilliant", bestFrom: "e7", bestTo: "e5",
    });

    // legend swatch under the board uses LABELS.brilliant.bg
    const swatch = container.querySelector("i.h-1") as HTMLElement;
    expect(swatch.style.background).toBe("rgb(20, 159, 191)");
    expect(container.textContent).toContain("label: Brilliant");

    // opponent made this move (ply 3 = black, owner is white)
    expect(container.textContent).toContain("Bob (black)");
    expect(container.textContent).not.toContain("you");
  });

  test("brilliant moment owned by the account says 'you' and flips the board", () => {
    const mark: MomentMark = { ply: 3, kind: "brilliant" };
    const { container, getByTestId } = renderCard({
      mark,
      move: move({ label: "brilliant" }),
      ownerColor: "black",
    });
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(container.textContent).toContain("you");
    expect(container.textContent).not.toContain("Bob (black)");
    expect(screen.getByText("Brilliant").style.background).toBe("rgb(20, 159, 191)");
    expect(container.textContent).toContain("label: Brilliant");
  });

  test("FR locale renders a brilliant moment as Magnifique", () => {
    localStorage.setItem("chessstats.lang", "fr");
    try {
      const mark: MomentMark = { ply: 3, kind: "brilliant" };
      const { container } = renderCard({
        mark,
        move: move({ label: "brilliant" }),
        ownerColor: "black",
      });
      const badge = screen.getByText("Magnifique");
      expect(badge.style.background).toBe("rgb(20, 159, 191)");
      const text = container.textContent!;
      expect(text).toContain("étiquette : Magnifique");
      expect(text).toContain("vous");
    } finally {
      localStorage.removeItem("chessstats.lang");
    }
  });

  test("FR locale translates panel labels and phrases", () => {
    localStorage.setItem("chessstats.lang", "fr");
    try {
      const { container } = renderCard({ ownerColor: "black" });
      const text = container.textContent!;
      expect(text).toContain("Gaffe");
      expect(text).toContain("vous");
      expect(text).toContain("ouverture");
      expect(text).toContain("gain 62 → 31 %");
      expect(text).toContain("étiquette : Gaffe");
      expect(text).toContain("Entraînement sur Lichess");
    } finally {
      localStorage.removeItem("chessstats.lang");
    }
  });
});
