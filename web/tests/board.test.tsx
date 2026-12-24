// @vitest-environment jsdom
// Locks the chessground wrapper: mount config (view-only vs movable, brushes,
// events, coordinates), state sync (fen/orientation/turn/dests/sync bump),
// auto-shape arrows from marks, opp-move class and teardown.
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Key } from "chessground/types";
import { Board, type MarkedMove } from "@/components/Board";
import { LABELS, type Label } from "@/lib/api";

const h = vi.hoisted(() => ({
  cg: vi.fn(),
  set: vi.fn(),
  setAutoShapes: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock("chessground", () => ({
  Chessground: (el: unknown, cfg: unknown) => {
    h.cg(el, cfg);
    return { set: h.set, setAutoShapes: h.setAutoShapes, destroy: h.destroy };
  },
}));

const FEN_W = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const FEN_B = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";

type Cfg = {
  fen: string;
  orientation: "white" | "black";
  viewOnly?: boolean;
  turnColor?: "white" | "black";
  lastMove?: [Key, Key];
  coordinates?: boolean;
  coordinatesOnSquares?: boolean;
  events?: { move?: (from: Key, to: Key) => void };
  highlight?: { lastMove: boolean; check: boolean };
  drawable?: { visible: boolean; brushes: Record<string, { key: string; color: string; opacity: number; lineWidth: number }> };
  movable?: { free: boolean; dests: Map<Key, Key[]>; showDests?: boolean; color?: "white" | "black" };
};

const initCfg = () => h.cg.mock.calls[0][1] as Cfg;
const setCfg = (i = -1) => h.set.mock.calls.at(i)![0] as Cfg;
const shapes = (i = -1) => h.setAutoShapes.mock.calls.at(i)![0] as { orig: Key; dest: Key; brush: string }[];

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
});

describe("Board wrapper", () => {
  test("view-only mount config: fen, orientation, coordinates, brushes and events", () => {
    const { container } = render(<Board fen={FEN_W} orientation="white" marks={null} />);

    const el = h.cg.mock.calls[0][0] as HTMLElement;
    expect(el).toBe(container.firstChild);
    expect(el.className).toContain("cg-wrap");
    expect(el.className).not.toContain("opp-move");

    const cfg = initCfg();
    expect(cfg.fen).toBe(FEN_W);
    expect(cfg.orientation).toBe("white");
    expect(cfg.viewOnly).toBe(true);
    expect(cfg.coordinates).toBe(true);
    expect(cfg.coordinatesOnSquares).toBe(true);
    expect(cfg.highlight).toEqual({ lastMove: true, check: true });
    expect(cfg.lastMove).toBeUndefined();
    expect(cfg.movable).toBeUndefined();
    expect(cfg.drawable?.visible).toBe(true);

    // all four chessground defaults plus every label brush must be defined
    // with a matching `key` and a valid hex colour
    const brushes = cfg.drawable!.brushes;
    expect(Object.keys(brushes).sort()).toEqual([
      "best", "blue", "blunder", "brilliant", "dubious", "excellent",
      "good", "green", "inaccuracy", "mistake", "red", "suggestion", "yellow",
    ]);
    for (const [name, b] of Object.entries(brushes)) {
      expect(b.key).toBe(name);
      expect(b.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(b.opacity).toBeGreaterThan(0);
      expect(b.opacity).toBeLessThanOrEqual(1);
    }
    expect(brushes.suggestion.color).toBe("#2f8f4e");
    expect(brushes.suggestion.opacity).toBe(0.35);
    expect(brushes.blunder.color).toBe("#c0392b");
  });

  test("brushes pin exact colors, opacities and line widths; label brushes come from LABELS", () => {
    render(<Board fen={FEN_W} orientation="white" marks={null} />);
    const brushes = initCfg().drawable!.brushes;
    expect(brushes).toEqual({
      // chessground's four required defaults mapped to the palette
      green:      { key: "green",      color: "#2f8f4e", opacity: 0.85, lineWidth: 3.5 },
      red:        { key: "red",        color: "#c0392b", opacity: 0.85, lineWidth: 3.5 },
      blue:       { key: "blue",       color: "#149fbf", opacity: 0.9,  lineWidth: 4 },
      yellow:     { key: "yellow",     color: "#d8b91c", opacity: 0.85, lineWidth: 3.5 },
      // chess.com label language (D-19 palette)
      blunder:    { key: "blunder",    color: "#c0392b", opacity: 0.85, lineWidth: 3.5 },
      mistake:    { key: "mistake",    color: "#e8722c", opacity: 0.85, lineWidth: 3.5 },
      inaccuracy: { key: "inaccuracy", color: "#e3c11c", opacity: 0.85, lineWidth: 3.5 },
      dubious:    { key: "dubious",    color: "#8f6f1f", opacity: 0.85, lineWidth: 3.5 },
      good:       { key: "good",       color: "#3f9d5a", opacity: 0.85, lineWidth: 3.5 },
      excellent:  { key: "excellent",  color: "#2f8f4e", opacity: 0.85, lineWidth: 3.5 },
      best:       { key: "best",       color: "#1f7a3d", opacity: 0.85, lineWidth: 3.5 },
      brilliant:  { key: "brilliant",  color: "#149fbf", opacity: 0.9,  lineWidth: 4 },
      suggestion: { key: "suggestion", color: "#2f8f4e", opacity: 0.35, lineWidth: 2.5 },
    });
    // Boards arrows and badges must not drift apart: every label brush uses
    // the exact background hex of its LABELS entry.
    const labels: Label[] = [
      "best", "blunder", "brilliant", "dubious",
      "excellent", "good", "inaccuracy", "mistake",
    ];
    for (const label of labels) {
      expect(brushes[label].color).toBe(LABELS[label].bg);
    }
  });

  test("hideCoords turns both coordinate flags off", () => {
    render(<Board fen={FEN_W} orientation="black" marks={null} hideCoords />);
    const cfg = initCfg();
    expect(cfg.orientation).toBe("black");
    expect(cfg.coordinates).toBe(false);
    expect(cfg.coordinatesOnSquares).toBe(false);
  });

  test("movable config is built only when onMove is given; move event uses the latest callback", () => {
    const on1 = vi.fn();
    const on2 = vi.fn();
    const dests = new Map<Key, Key[]>([["e2", ["e3", "e4"] as Key[]]]);
    const { rerender } = render(
      <Board fen={FEN_W} orientation="white" marks={null} onMove={on1} dests={dests} movableColor="white" />,
    );

    const cfg = initCfg();
    expect(cfg.viewOnly).toBe(false);
    expect(cfg.movable).toEqual({ free: false, dests, showDests: true, color: "white" });
    cfg.events!.move!("e2", "e4");
    expect(on1).toHaveBeenCalledWith("e2", "e4");

    rerender(
      <Board fen={FEN_W} orientation="white" marks={null} onMove={on2} dests={dests} movableColor="white" />,
    );
    // the event closure was captured on mount but must pick up the new prop
    cfg.events!.move!("e2", "e4");
    expect(on1).toHaveBeenCalledTimes(1);
    expect(on2).toHaveBeenCalledWith("e2", "e4");

    // default dests is an empty map when omitted
    const { container } = render(<Board fen={FEN_W} orientation="white" marks={null} onMove={on2} />);
    expect(container.firstChild).toBeInTheDocument();
    const lastInit = h.cg.mock.calls.at(-1)![1] as Cfg;
    expect(lastInit.movable?.dests).toBeInstanceOf(Map);
    expect(lastInit.movable?.dests.size).toBe(0);
    expect(lastInit.movable?.color).toBeUndefined();
  });

  test("state sync mirrors fen/orientation/interactive/lastMove and derives turnColor", () => {
    const onMove = vi.fn();
    const { rerender } = render(
      <Board fen={FEN_W} orientation="white" marks={null} onMove={onMove} />,
    );
    expect(h.set).toHaveBeenLastCalledWith({
      fen: FEN_W, orientation: "white", viewOnly: false,
      turnColor: "white",
      movable: { free: false, showDests: true, dests: new Map() },
    });

    rerender(<Board fen={FEN_B} orientation="black" marks={null} onMove={onMove} />);
    expect(h.set).toHaveBeenLastCalledWith({
      fen: FEN_B, orientation: "black", viewOnly: false,
      turnColor: "black",
      movable: { free: false, showDests: true, dests: new Map() },
    });

    // view-only board: no turnColor/movable keys in the sync config
    rerender(<Board fen={FEN_B} orientation="black" marks={null} />);
    const sync = setCfg();
    expect(sync).toEqual({ fen: FEN_B, orientation: "black", viewOnly: true });
    expect("turnColor" in sync).toBe(false);
    expect("movable" in sync).toBe(false);
  });

  test("interactive=false keeps the board view-only while still syncing dests", () => {
    const onMove = vi.fn();
    const dests = new Map<Key, Key[]>([["d2", ["d4"] as Key[]]]);
    render(
      <Board fen={FEN_B} orientation="white" marks={null} onMove={onMove}
             dests={dests} interactive={false} movableColor="black" />,
    );
    expect(setCfg()).toEqual({
      fen: FEN_B, orientation: "white", viewOnly: true, turnColor: "black",
      movable: { free: false, showDests: true, dests, color: "black" },
    });
  });

  test("dests / lastMove / sync changes push a new set()", () => {
    const onMove = vi.fn();
    const d1 = new Map<Key, Key[]>([["e2", ["e4"] as Key[]]]);
    const d2 = new Map<Key, Key[]>([["e2", ["e3"] as Key[]]]);
    const { rerender } = render(
      <Board fen={FEN_W} orientation="white" marks={null} onMove={onMove} dests={d1} />,
    );
    h.set.mockClear();

    rerender(<Board fen={FEN_W} orientation="white" marks={null} onMove={onMove} dests={d2} />);
    expect(h.set).toHaveBeenCalledTimes(1);
    expect(setCfg().movable?.dests).toBe(d2);

    h.set.mockClear();
    rerender(<Board fen={FEN_W} orientation="white" marks={null} onMove={onMove} dests={d2}
                   lastMove={["e2", "e4"]} />);
    expect(setCfg().lastMove).toEqual(["e2", "e4"]);

    // same props + bumped sync forces another re-sync
    h.set.mockClear();
    rerender(<Board fen={FEN_W} orientation="white" marks={null} onMove={onMove} dests={d2}
                   lastMove={["e2", "e4"]} sync={1} />);
    expect(h.set).toHaveBeenCalledTimes(1);
    expect(setCfg().lastMove).toEqual(["e2", "e4"]);
  });

  test("lastMove adds the opp-move class and is omitted from the sync config when absent", () => {
    const { container, rerender } = render(
      <Board fen={FEN_W} orientation="white" marks={null} lastMove={["e2", "e4"]} />,
    );
    expect(container.firstChild).toHaveClass("opp-move");
    expect(initCfg().lastMove).toEqual(["e2", "e4"]);
    expect(setCfg().lastMove).toEqual(["e2", "e4"]);

    rerender(<Board fen={FEN_W} orientation="white" marks={null} />);
    expect(container.firstChild).not.toHaveClass("opp-move");
    const sync = setCfg();
    expect("lastMove" in sync).toBe(false);
  });

  test("marks become auto shapes: played arrow plus translucent engine suggestion", () => {
    const marks: MarkedMove = {
      from: "d8", to: "h4", color: "blunder", bestFrom: "e7", bestTo: "e5",
    };
    const { rerender } = render(<Board fen={FEN_W} orientation="white" marks={marks} />);
    expect(shapes()).toEqual([
      { orig: "e7", dest: "e5", brush: "suggestion" },
      { orig: "d8", dest: "h4", brush: "blunder" },
    ]);

    // best move equal to the played move is not drawn twice
    rerender(<Board fen={FEN_W} orientation="white"
                    marks={{ from: "e7", to: "e5", color: "best", bestFrom: "e7", bestTo: "e5" }} />);
    expect(shapes()).toEqual([{ orig: "e7", dest: "e5", brush: "best" }]);

    // no best line: played arrow only; null marks: empty list
    rerender(<Board fen={FEN_W} orientation="white"
                    marks={{ from: "e2", to: "e4", color: "good" }} />);
    expect(shapes()).toEqual([{ orig: "e2", dest: "e4", brush: "good" }]);
    rerender(<Board fen={FEN_W} orientation="white" marks={null} />);
    expect(shapes()).toEqual([]);
  });

  test("unmount destroys the chessground instance", () => {
    const { unmount } = render(<Board fen={FEN_W} orientation="white" marks={null} />);
    expect(h.destroy).not.toHaveBeenCalled();
    unmount();
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });
});
