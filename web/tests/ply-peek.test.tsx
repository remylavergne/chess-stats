// @vitest-environment jsdom
// Regression tests for the ply hover preview (positioning, board props,
// compact metadata) and the full PlyPeek dialog (header, sequence, engine
// line, clock, Lichess/open-game/chart links, close paths and Escape).
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { PlyHoverPreview, PlyPeek } from "@/components/viewer/PlyPeek";
import type { Analysis, Move } from "@/lib/api";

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

const BEFORE_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
const PLAYERS: Analysis["players"] = {
  white: { name: "Alice", rating: 1800 },
  black: { name: "Bob", rating: 1900 },
};
const MOVE: Move = {
  ply: 3, san: "Qh5", uci: "d8h5", from: "d8", to: "h5", piece: "q",
  clock_ms: 42_000, is_capture: false, is_castle: false, promotion: null,
  label: "blunder",
  eval: { cp: -250, mate_in: null, before_fen: BEFORE_FEN },
  wc: { before: 0.62, after: 0.31, loss: 0.31 },
  flags: { sac: false, only: false, found_at_depth: null },
  phase: "opening", best_line: "e7e5 g1f3", explanation: [],
};

const anchor = (over: Partial<DOMRect> = {}): DOMRect => ({
  left: 100, top: 50, bottom: 80, width: 40, height: 30,
  right: 140, x: 100, y: 50, toJSON: () => ({}), ...over,
});

type HoverProps = ComponentProps<typeof PlyHoverPreview>;
type PeekProps = ComponentProps<typeof PlyPeek>;

function renderHover(over: Partial<HoverProps> = {}) {
  const props: HoverProps = {
    move: MOVE, ownerColor: "white", players: PLAYERS, anchor: anchor(), ...over,
  };
  return render(
    <LangProvider>
      <PlyHoverPreview {...props} />
    </LangProvider>,
  );
}

function renderPeek(over: Partial<PeekProps> = {}) {
  const onClose = vi.fn();
  const props: PeekProps = {
    move: MOVE, ownerColor: "white", players: PLAYERS, timeClass: "blitz",
    sequence: [{ ply: 0, san: "e4" }, { ply: 1, san: "e5" }, { ply: 3, san: "Qh5" }],
    onClose, ...over,
  };
  const view = render(
    <LangProvider>
      <PlyPeek {...props} />
    </LangProvider>,
  );
  return { ...view, onClose };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PlyHoverPreview", () => {
  test("positions below the anchor, clamps horizontally and renders compact info", () => {
    const { container, getByTestId } = renderHover();
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute("aria-hidden");
    expect(root.className).toContain("pointer-events-none");
    expect(root.style.left).toBe("8px");            // clamped to the left edge
    expect(root.style.top).toBe("90px");            // anchor.bottom + 10
    expect(root.style.width).toBe("380px");

    expect(getByTestId("board")).toHaveAttribute("data-fen", BEFORE_FEN);
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(JSON.parse(getByTestId("board").dataset.marks!)).toEqual({
      from: "d8", to: "h5", color: "blunder", bestFrom: "e7", bestTo: "e5",
    });
    const text = container.textContent!;
    expect(text).toContain("2…Qh5");
    expect(text).toContain("ply 3");
    expect(text).toContain("−31%");
    expect(text).toContain("Bob");
    expect(text).toContain("click for details");
  });

  test("clamps right and flips above the anchor when there is no room below", () => {
    const { container, unmount } = renderHover({
      anchor: anchor({ left: 900, top: 500, bottom: 540, width: 40 }),
      ownerColor: "black",
    });
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.left).toBe(`${1024 - 380 - 8}px`);
    expect(root.style.top).toBe(`${500 - 420 - 10}px`);
    // owner's side at the bottom and 'you' instead of the player name
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(container.textContent).toContain("you");
    unmount();

    // ownerColor null → mover's colour (black moved on ply 3)
    const { container: c2 } = renderHover({ ownerColor: null });
    expect(c2.querySelector('[data-testid="board"]')).toHaveAttribute("data-orientation", "black");
    expect(c2.textContent).toContain("Bob");
  });

  test("no loss label when loss is zero", () => {
    const { container } = renderHover({
      move: { ...MOVE, wc: { before: 0.5, after: 0.5, loss: 0 } },
    });
    expect(container.textContent).not.toContain("−0%");
  });
});

describe("PlyPeek dialog", () => {
  test("renders move details, board, sequence, engine line, clock and metadata", () => {
    const { container, getByTestId } = renderPeek();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const text = container.textContent!;

    expect(text).toContain("Position at ply 3");
    expect(text).toContain("2…Qh5");
    expect(text).toContain("moves to here");
    expect(text).toContain("1. e4 e5 Qh5");
    expect(text).toContain("Blunder");
    expect(text).toContain("Bob (black)");
    expect(text).toContain("opening");
    expect(text).toContain("win 62 → 31%");
    expect(text).toContain("−31%");
    expect(text).toContain("42.0s left");
    expect(text).toContain("engine preferred: e5 Nf3");
    expect(text).toContain("engine: e5 Nf3");
    expect(text).toContain("arrow: engine best · red/orange/yellow: played move");

    expect(getByTestId("board")).toHaveAttribute("data-fen", BEFORE_FEN);
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(JSON.parse(getByTestId("board").dataset.marks!)).toEqual({
      from: "d8", to: "h5", color: "blunder", bestFrom: "e7", bestTo: "e5",
    });

    // last move in the sequence is highlighted
    const seqLast = Array.from(dialog.querySelectorAll("span"))
      .find((s) => s.textContent === "Qh5" && s.className.includes("font-semibold"));
    expect(seqLast).toBeTruthy();
  });

  test("optional links are shown with their callbacks and used", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onOpenGame = vi.fn();
    const onShowOnChart = vi.fn();
    renderPeek({ onOpenGame, onShowOnChart });

    fireEvent.click(screen.getByRole("button", { name: "Open game" }));
    expect(onOpenGame).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Show on chart" }));
    expect(onShowOnChart).toHaveBeenCalledWith(3);

    fireEvent.click(screen.getByRole("button", { name: "Analyze on Lichess" }));
    expect(open).toHaveBeenCalledWith(
      `https://lichess.org/analysis/standard/${BEFORE_FEN.replace(/ /g, "_")}`,
      "_blank", "noopener",
    );
  });

  test("hides Open game / Show on chart when callbacks are absent", () => {
    renderPeek({ onOpenGame: undefined, onShowOnChart: undefined, sequence: undefined });
    expect(screen.queryByRole("button", { name: "Open game" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show on chart" })).toBeNull();
    expect(screen.getByRole("button", { name: "Analyze on Lichess" })).toBeInTheDocument();
    expect(screen.queryByText("moves to here")).toBeNull();
  });

  test("daily clock shows time spent on the move and absent clock is omitted", () => {
    const { unmount } = renderPeek({ timeClass: "daily" });
    expect(screen.getByText(/42\.0s on the move/)).toBeInTheDocument();
    expect(screen.queryByText(/42\.0s left/)).toBeNull();
    unmount();

    renderPeek({ move: { ...MOVE, clock_ms: null } });
    expect(screen.queryByText(/⏱/)).toBeNull();
  });

  test("null owner colour orients to the mover and labels the player rather than 'you'", () => {
    renderPeek({ ownerColor: null });
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(screen.getByRole("dialog").textContent).toContain("Bob (black)");
    expect(screen.getByRole("dialog").textContent).not.toContain("you");
  });

  test("closes via the X button, backdrop, but not inner clicks; Escape closes and cleanup removes the listener", () => {
    const { container, unmount, onClose } = renderPeek();
    const overlay = container.firstElementChild as HTMLElement;

    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(window, { key: "Enter" });
    expect(onClose).toHaveBeenCalledTimes(3);

    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
