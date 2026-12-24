// @vitest-environment jsdom
// Regression tests for EvalChart with a real recharts render in jsdom
// (ResizeObserver + element size stubbed): title/legend/how-to, per-move
// quality dots, clickable moment markers calling onMoment(ply), active-ply
// emphasis, seek dot for a non-moment active ply and empty move data.
import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { EvalChart } from "@/components/viewer/EvalChart";
import type { Analysis, Label, MomentMark, Move } from "@/lib/api";

class FakeResizeObserver {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe() {
    this.cb([], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

let origClientWidth: PropertyDescriptor | undefined;
let origClientHeight: PropertyDescriptor | undefined;

beforeAll(() => {
  origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true, get: () => 800,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true, get: () => 300,
  });
});

afterAll(() => {
  if (origClientWidth) {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", origClientWidth);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  }
  if (origClientHeight) {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  }
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

const move = (ply: number, san: string, label: Label, cp: number,
              phase: Move["phase"], side: "w" | "b"): Move => ({
  ply, san, uci: "e2e4", from: "e2", to: "e4", piece: "p",
  clock_ms: null, is_capture: false, is_castle: false, promotion: null,
  label, eval: { cp, mate_in: null, before_fen: `8/8/8/8/8/8/8/8 ${side} - - 0 1` },
  wc: { before: 0.5, after: 0.5, loss: 0 },
  flags: { sac: false, only: false, found_at_depth: null },
  phase, best_line: null, explanation: [],
});

const MOVES: Move[] = [
  move(0, "e4", "best", 30, "opening", "w"),
  move(1, "e5", "good", -20, "opening", "b"),
  move(2, "Qh5", "blunder", -400, "middlegame", "w"),
  move(3, "Nc6", "mistake", 50, "middlegame", "b"),
  move(4, "Bc4", "brilliant", 250, "endgame", "w"),
  move(5, "Nf6", "inaccuracy", -60, "endgame", "b"),
];

const MOMENTS: MomentMark[] = [
  { ply: 2, kind: "blunder" },
  { ply: 4, kind: "brilliant" },
];

const ANALYSIS: Analysis = {
  game_id: 1, policy: "p", eval_run_id: 1, start_fen: "", moves: MOVES,
  time_class: "blitz", time_control: null, url: null,
  accuracy: null, lichess_accuracy: null, site_accuracy: null,
  source: "chesscom", players: {}, result: null, termination: null,
  owner_color: null, favorited: false,
  label_counts: { white: {}, black: {} }, phases: { white: {}, black: {} },
  opening: null, debrief: null, moments: MOMENTS, moment_coach: {},
  moment_status: null, fair_play: null,
};

type ChartProps = ComponentProps<typeof EvalChart>;

function renderChart(over: Partial<ChartProps> = {}) {
  const onMoment = vi.fn();
  const props: ChartProps = { a: ANALYSIS, moments: MOMENTS, activePly: 4, onMoment, ...over };
  const view = render(
    <LangProvider>
      <EvalChart {...props} />
    </LangProvider>,
  );
  return { ...view, onMoment };
}

const dots = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("circle.recharts-reference-dot-dot"));

const byRadius = (container: HTMLElement, r: string) =>
  dots(container).filter((c) => c.getAttribute("r") === r);

describe("EvalChart", () => {
  test("renders title, legend, how-to and the recharts surface", async () => {
    const { container } = renderChart();
    expect(screen.getByText("Evaluation — click a marker to jump to its explanation"))
      .toBeInTheDocument();
    expect(container.querySelector("#eval-chart")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("svg.recharts-surface")).toBeTruthy());

    const text = container.textContent!;
    expect(text).toContain("white ↑ · black ↓ · shaded bands: opening / middlegame / endgame");
    expect(text).toContain("blunder");
    expect(text).toContain("missed win");
    expect(text).toContain("mistake");
    expect(text).toContain("brilliant");
    expect(text).toContain("how to read this");
    expect(text).toContain("the line");
    expect(text).toContain("tiny dots on the zero line");
    expect(text).toContain("big dots");
    expect(text).toContain("phase bands");
  });

  test("draws small dots per move, larger active moment dot and clickable moment hit areas", async () => {
    const { container, onMoment } = renderChart();
    await waitFor(() => expect(dots(container).length).toBeGreaterThanOrEqual(6));

    // one tiny quality tick per move
    expect(byRadius(container, "1.6")).toHaveLength(6);

    // each moment has a transparent r=13 hit target and a visible dot; the
    // active moment is rendered larger (r=8 vs 5.5)
    const hits = byRadius(container, "13");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toHaveStyle({ cursor: "pointer" });
    expect(hits[0]).toHaveAttribute("fill-opacity", "0");
    expect(byRadius(container, "8")).toHaveLength(1);
    expect(byRadius(container, "5.5")).toHaveLength(1);

    fireEvent.click(hits[0]);
    fireEvent.click(hits[1]);
    expect(onMoment).toHaveBeenNthCalledWith(1, 2);
    expect(onMoment).toHaveBeenNthCalledWith(2, 4);

    // clicking the visible active dot also jumps to the moment
    fireEvent.click(byRadius(container, "8")[0]);
    expect(onMoment).toHaveBeenNthCalledWith(3, 4);
  });

  test("a non-moment active ply shows the seek dot in the move's label colour", async () => {
    const { container } = renderChart({ activePly: 3 });
    await waitFor(() => expect(dots(container).length).toBeGreaterThanOrEqual(6));

    // no active moment → both moment dots are the resting size
    expect(byRadius(container, "8")).toHaveLength(0);
    expect(byRadius(container, "5.5")).toHaveLength(2);

    const seek = byRadius(container, "5");
    expect(seek).toHaveLength(1);
    expect(seek[0]).toHaveAttribute("fill", "#e8722c"); // LABELS.mistake.bg
    expect(seek[0]).not.toHaveStyle({ cursor: "pointer" });
  });

  test("empty move data renders the card without crashing or throwing dots", async () => {
    const { container } = renderChart({ a: { ...ANALYSIS, moves: [] }, moments: [] });
    expect(screen.getByText("Evaluation — click a marker to jump to its explanation"))
      .toBeInTheDocument();
    await waitFor(() => expect(container.querySelector("svg.recharts-surface")).toBeTruthy());
    expect(dots(container)).toHaveLength(0);
  });

  test("per-move quality ticks use each move's LABELS bg", async () => {
    const { container } = renderChart();
    await waitFor(() => expect(byRadius(container, "1.6")).toHaveLength(6));

    const ticks = byRadius(container, "1.6")
      .sort((a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    expect(ticks.map((c) => c.getAttribute("fill"))).toEqual([
      "#1f7a3d", // best
      "#3f9d5a", // good
      "#c0392b", // blunder
      "#e8722c", // mistake
      "#149fbf", // brilliant
      "#e3c11c", // inaccuracy
    ]);
  });

  test("moment markers and hit areas use KIND_COLOR and the active marker keeps its kind colour", async () => {
    const active = renderChart();
    await waitFor(() => expect(byRadius(active.container, "8")).toHaveLength(1));
    expect(byRadius(active.container, "8")[0]).toHaveAttribute("fill", "#149fbf"); // brilliant
    expect(byRadius(active.container, "5.5")[0]).toHaveAttribute("fill", "#c0392b"); // blunder
    const hits = byRadius(active.container, "13")
      .sort((a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    expect(hits.map((c) => c.getAttribute("fill"))).toEqual(["#c0392b", "#149fbf"]);
    active.unmount();

    const resting = renderChart({ activePly: null });
    await waitFor(() => expect(byRadius(resting.container, "5.5")).toHaveLength(2));
    const visible = byRadius(resting.container, "5.5")
      .sort((a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    expect(visible.map((c) => c.getAttribute("fill"))).toEqual(["#c0392b", "#149fbf"]);
  });

  test("legend dots use the four KIND_COLOR backgrounds", async () => {
    const { container } = renderChart();
    await waitFor(() => expect(container.querySelector("svg.recharts-surface")).toBeTruthy());

    const legendDots = Array.from(container.querySelectorAll("i.size-2")) as HTMLElement[];
    expect(legendDots.map((el) => el.style.background)).toEqual([
      "rgb(192, 57, 43)", // blunder #c0392b
      "rgb(216, 185, 28)", // missed win #d8b91c
      "rgb(232, 114, 44)", // mistake #e8722c
      "rgb(20, 159, 191)", // brilliant #149fbf
    ]);
  });

  test("areas, phase bands and the seek dot use the chart colour tokens", async () => {
    const { container } = renderChart({ activePly: 3 });
    await waitFor(() => expect(dots(container).length).toBeGreaterThanOrEqual(6));

    const areas = Array.from(container.querySelectorAll("path.recharts-area-area"))
      .map((p) => p.getAttribute("fill"));
    expect(areas).toEqual(["var(--chart-white)", "var(--chart-black)"]);

    const bands = Array.from(container.querySelectorAll("path.recharts-reference-area-rect"));
    expect(bands).toHaveLength(3);
    expect(bands.map((r) => r.getAttribute("fill"))).toEqual(
      ["var(--foreground)", "var(--foreground)", "var(--foreground)"]);
    // opening 0.04, middlegame 0.015, endgame 0.07
    expect(bands.map((r) => r.getAttribute("fill-opacity"))).toEqual(["0.04", "0.015", "0.07"]);

    // seek dot on a non-moment ply is in the move's label colour
    expect(byRadius(container, "5")[0]).toHaveAttribute("fill", "#e8722c");
  });
});
