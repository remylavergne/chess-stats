// @vitest-environment jsdom
// Regression tests for the animated engine-line player:
// - LineHoverPreview: auto-playing miniature board (looping frames, marks,
//   orientation, positioning/clamping, reduced-motion static fallback);
// - LinePeek: modal replay with play/pause, prev/next, clickable move strip,
//   keyboard shortcuts, auto-play once, Lichess link and close paths.
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { LineHoverPreview, LinePeek } from "@/components/viewer/LinePlayer";
import type { MoveRef } from "@/lib/moveRefs";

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

const FEN0 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const FEN1 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const FEN2 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
const FEN3 = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";

const STEPS: MoveRef[] = [
  { kind: "line", san: "e5", beforeFen: FEN0, afterFen: FEN1, ply: 1, from: "e7", to: "e5" },
  { kind: "line", san: "Nf3", beforeFen: FEN1, afterFen: FEN2, ply: 2, from: "g1", to: "f3" },
  { kind: "line", san: "Nc6", beforeFen: FEN2, afterFen: FEN3, ply: 3, from: "b8", to: "c6" },
];
const URL = "https://lichess.org/paste?pgn=abc";

const anchor = (over: Partial<DOMRect> = {}): DOMRect => ({
  left: 100, top: 50, bottom: 80, width: 40, height: 30,
  right: 140, x: 100, y: 50, toJSON: () => ({}), ...over,
});

type HoverProps = ComponentProps<typeof LineHoverPreview>;
type PeekProps = ComponentProps<typeof LinePeek>;

function renderHover(over: Partial<HoverProps> = {}) {
  const props: HoverProps = {
    steps: STEPS, ownerColor: "white", anchor: anchor(), ...over,
  };
  return render(
    <LangProvider>
      <LineHoverPreview {...props} />
    </LangProvider>,
  );
}

function renderPeek(over: Partial<PeekProps> = {}) {
  const onClose = vi.fn();
  const props: PeekProps = {
    steps: STEPS, url: URL, ownerColor: "white", onClose, ...over,
  };
  const view = render(
    <LangProvider>
      <LinePeek {...props} />
    </LangProvider>,
  );
  return { ...view, onClose };
}

const marksOf = (el: HTMLElement) => JSON.parse(el.getAttribute("data-marks") ?? "null");

function stubReducedMotion(matches: boolean) {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
  return () => {
    if (original) Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: original });
    else delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("LineHoverPreview", () => {
  test("starts on the position before the first move, auto-plays each move and loops", () => {
    vi.useFakeTimers();
    const { container, getByTestId } = renderHover({ ownerColor: "black" });
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute("aria-hidden", "true");
    expect(root.className).toContain("pointer-events-none");
    expect(root.style.left).toBe("8px");         // clamped to the left edge
    expect(root.style.top).toBe("90px");         // anchor.bottom + 10
    expect(root.style.width).toBe("380px");

    // 0: start position (no arrow yet)
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN0);
    expect(getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(marksOf(getByTestId("board"))).toBeNull();
    expect(container.textContent).toContain("start position");
    expect(container.textContent).toContain("0/3");
    expect(container.textContent).toContain("click to replay");

    // 1: e5 after 450ms
    act(() => { vi.advanceTimersByTime(450); });
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN1);
    expect(marksOf(getByTestId("board"))).toEqual({ from: "e7", to: "e5", color: "best" });
    expect(container.textContent).toContain("1…e5");
    expect(container.textContent).toContain("ply 1");
    expect(container.textContent).toContain("1/3");

    // 2: Nf3, then 3: Nc6, one per STEP_MS
    act(() => { vi.advanceTimersByTime(900); });
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN2);
    expect(container.textContent).toContain("2.Nf3");
    expect(container.textContent).toContain("2/3");
    act(() => { vi.advanceTimersByTime(900); });
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN3);
    expect(container.textContent).toContain("3/3");

    // end hold (1400ms) → back to the start position, then the loop restarts
    act(() => { vi.advanceTimersByTime(1400); });
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN0);
    expect(container.textContent).toContain("0/3");
    act(() => { vi.advanceTimersByTime(1400); });
    expect(getByTestId("board")).toHaveAttribute("data-fen", FEN1);
    expect(container.textContent).toContain("1/3");
  });

  test("clamps right and flips above the anchor when there is no room below", () => {
    vi.useFakeTimers();
    const { container } = renderHover({
      anchor: anchor({ left: 900, top: 600, bottom: 640, width: 40 }),
    });
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.left).toBe(`${1024 - 380 - 8}px`);
    expect(root.style.top).toBe(`${600 - 480 - 10}px`);
  });

  test("reduced motion: static first move with its arrow, no auto-play", () => {
    vi.useFakeTimers();
    const restore = stubReducedMotion(true);
    try {
      const { container, getByTestId } = renderHover();
      expect(getByTestId("board")).toHaveAttribute("data-fen", FEN0);
      expect(marksOf(getByTestId("board"))).toEqual({ from: "e7", to: "e5", color: "best" });
      expect(container.textContent).toContain("1…e5");
      expect(container.textContent).toContain("1/3");
      act(() => { vi.advanceTimersByTime(5000); });
      expect(getByTestId("board")).toHaveAttribute("data-fen", FEN0);
      expect(container.textContent).toContain("1/3");
    } finally {
      restore();
    }
  });

  test("renders nothing without steps", () => {
    const { container } = renderHover({ steps: [] });
    expect(container.textContent).toBe("");
  });
});

describe("LinePeek dialog", () => {
  test("auto-plays once to the end, then stops paused on the final position", () => {
    vi.useFakeTimers();
    renderPeek();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-label", "replay the line");
    expect(dialog.textContent).toContain("start position");
    expect(dialog.textContent).toContain("0/3");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN0);
    expect(marksOf(screen.getByTestId("board"))).toBeNull();
    // playing (pause button) right after opening
    expect(within(dialog).getByRole("button", { name: "pause" })).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(450); });
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN1);
    expect(marksOf(screen.getByTestId("board"))).toEqual({ from: "e7", to: "e5", color: "best" });
    expect(dialog.textContent).toContain("1/3");
    act(() => { vi.advanceTimersByTime(900); });
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN2);
    act(() => { vi.advanceTimersByTime(900); });
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN3);
    expect(dialog.textContent).toContain("3/3");
    // reached the end → paused, next disabled, play offered
    expect(within(dialog).getByRole("button", { name: "play" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "next move" })).toBeDisabled();
    // no further move: the overlay stops (unlike the hover preview)
    act(() => { vi.advanceTimersByTime(5000); });
    expect(dialog.textContent).toContain("3/3");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN3);
  });

  test("controls: pause, play, next, previous, restart and move-strip jumps", () => {
    vi.useFakeTimers();
    renderPeek();
    const dialog = screen.getByRole("dialog");

    // pause stops the autoplay
    fireEvent.click(within(dialog).getByRole("button", { name: "pause" }));
    expect(within(dialog).getByRole("button", { name: "play" })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(dialog.textContent).toContain("0/3");
    // restart / previous are disabled at the start position
    expect(within(dialog).getByRole("button", { name: "restart from the start" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "previous move" })).toBeDisabled();

    // play resumes
    fireEvent.click(within(dialog).getByRole("button", { name: "play" }));
    act(() => { vi.advanceTimersByTime(450); });
    expect(dialog.textContent).toContain("1/3");
    expect(within(dialog).getByRole("button", { name: "pause" })).toBeInTheDocument();

    // next/previous step manually and pause
    fireEvent.click(within(dialog).getByRole("button", { name: "next move" }));
    expect(dialog.textContent).toContain("2/3");
    expect(within(dialog).getByRole("button", { name: "play" })).toBeInTheDocument();
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN2);
    fireEvent.click(within(dialog).getByRole("button", { name: "previous move" }));
    expect(dialog.textContent).toContain("1/3");
    fireEvent.click(within(dialog).getByRole("button", { name: "restart from the start" }));
    expect(dialog.textContent).toContain("0/3");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN0);

    // jump via the move strip
    fireEvent.click(within(dialog).getByRole("button", { name: /Nc6/ }));
    expect(dialog.textContent).toContain("3/3");
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", FEN3);
    expect(within(dialog).getByRole("button", { name: "next move" })).toBeDisabled();

    // play at the end restarts from the start position
    fireEvent.click(within(dialog).getByRole("button", { name: "play" }));
    expect(dialog.textContent).toContain("0/3");
    expect(within(dialog).getByRole("button", { name: "pause" })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(450); });
    expect(dialog.textContent).toContain("1/3");
  });

  test("keyboard: arrows step, Space toggles play, Home restarts, Escape closes", () => {
    vi.useFakeTimers();
    const { onClose } = renderPeek();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "pause" })).toBeInTheDocument();

    // Space pauses autoplay
    fireEvent.keyDown(window, { key: " " });
    expect(within(dialog).getByRole("button", { name: "play" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(dialog.textContent).toContain("1/3");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(dialog.textContent).toContain("2/3");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(dialog.textContent).toContain("1/3");
    fireEvent.keyDown(window, { key: "Home" });
    expect(dialog.textContent).toContain("0/3");
    fireEvent.keyDown(window, { key: " " });
    expect(within(dialog).getByRole("button", { name: "pause" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Lichess link keeps the prefilled paste URL in a new tab", () => {
    renderPeek();
    const lich = screen.getByRole("link", { name: "Analyze on Lichess" });
    expect(lich).toHaveAttribute("href", URL);
    expect(lich).toHaveAttribute("target", "_blank");
    expect(lich).toHaveAttribute("rel", "noopener noreferrer");
    expect(lich.closest("[data-slot='button']")).not.toBeNull();
  });

  test("closes via the X button, backdrop, but not inner clicks; Escape listener is cleaned up", () => {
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

    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  test("reduced motion: opens paused on the start position and never auto-plays", () => {
    vi.useFakeTimers();
    const restore = stubReducedMotion(true);
    try {
      renderPeek();
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("button", { name: "play" })).toBeInTheDocument();
      expect(dialog.textContent).toContain("0/3");
      act(() => { vi.advanceTimersByTime(5000); });
      expect(dialog.textContent).toContain("0/3");
    } finally {
      restore();
    }
  });

  test("renders nothing without steps", () => {
    const { container } = renderPeek({ steps: [] });
    expect(container.textContent).toBe("");
  });
});
