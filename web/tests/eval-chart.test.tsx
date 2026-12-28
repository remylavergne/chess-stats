// @vitest-environment jsdom
// Regression tests for EvalChart with a real recharts render in jsdom
// (ResizeObserver + element size stubbed): title/legend/how-to, per-move
// quality dots, clickable moment markers calling onMoment(ply), active-ply
// emphasis, seek dot for a non-moment active ply and empty move data.
import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { EvalChart } from "@/components/viewer/EvalChart";
import type { Analysis, FairPlay, Label, MomentMark, Move } from "@/lib/api";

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

const EVIDENCE: NonNullable<Analysis["fair_play_evidence"]> = {
  side: "white",
  moves: [
    { ply: 0, wc_loss: 0, spent_ms: null, margin_cp: 40, perfect: true,
      fast_perfect: false, maia_match: false, in_top3: true, maia_top1: null },
    { ply: 1, wc_loss: 0, spent_ms: 4000, margin_cp: 70, perfect: true,
      fast_perfect: false, maia_match: true, in_top3: true, maia_top1: "e7e5" },
    { ply: 2, wc_loss: 0.05, spent_ms: 5500, margin_cp: null, perfect: false,
      fast_perfect: false, maia_match: false, in_top3: true, maia_top1: null },
    { ply: 3, wc_loss: 0, spent_ms: 1000, margin_cp: 30, perfect: true,
      fast_perfect: true, maia_match: false, in_top3: true, maia_top1: null },
    { ply: 4, wc_loss: 0, spent_ms: 1200, margin_cp: 20, perfect: true,
      fast_perfect: true, maia_match: true, in_top3: true, maia_top1: "f2f4" },
  ],
  burst_spans: [{ from_ply: 3, to_ply: 4, length: 2 }],
};

const SELF_EVIDENCE: NonNullable<Analysis["fair_play_self_evidence"]> = {
  side: "white",
  moves: [
    { ply: 0, wc_loss: 0, spent_ms: null, margin_cp: 40, perfect: true,
      fast_perfect: false, maia_match: false, in_top3: true, maia_top1: null },
  ],
  burst_spans: [],
};

const WATCH: FairPlay = {
  side: "white", level: "watch", score: 1, signals: [], reason: null,
  reference: { slots: 0, acc_p95: null, acc_p99: null, cv_p02: null, band: null },
  caveats: [], game_id: 1, policy: "p",
};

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

  test("clicking a curve point or quality tick opens Lichess at that move's before position", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const { container } = renderChart({ activePly: null });
    await waitFor(() => expect(container.querySelector("svg.recharts-surface")).toBeTruthy());

    const points = byRadius(container, "7").sort(
      (a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    expect(points).toHaveLength(MOVES.length);
    fireEvent.click(points[2]);
    expect(openSpy).toHaveBeenCalledWith(
      `https://lichess.org/analysis/standard/${MOVES[2].eval.before_fen.replace(/ /g, "_")}`,
      "_blank", "noopener");

    openSpy.mockClear();
    const ticks = byRadius(container, "1.6").sort(
      (a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    fireEvent.click(ticks[1]);
    expect(openSpy).toHaveBeenCalledWith(
      `https://lichess.org/analysis/standard/${MOVES[1].eval.before_fen.replace(/ /g, "_")}`,
      "_blank", "noopener");
    expect(container.textContent).toContain("click a point for Lichess");
    expect(container.textContent).toContain("opens Lichess analysis at the position before the move");
    openSpy.mockRestore();
  });

  test("fair-play evidence overlay toggles, colours markers and draws burst spans", async () => {
    const a = { ...ANALYSIS, fair_play_evidence: EVIDENCE };
    const { container, onMoment } = renderChart({ a, activePly: null });
    await waitFor(() => expect(container.querySelector("svg.recharts-surface")).toBeTruthy());

    const toggle = screen.getByRole("button", { name: "fair-play evidence" });
    const legendRow = screen.getByTestId("fair-play-legend");
    expect(legendRow).toHaveClass("min-h-6");
    expect(legendRow).toContainElement(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(byRadius(container, "4")).toHaveLength(0);

    fireEvent.focus(toggle);
    const tooltip = screen.getByRole("tooltip");
    expect(screen.getByText("per-move evidence behind the fair-play score")).toBeInTheDocument();
    expect(screen.getByText(/within 0.02 win chance of the best move/)).toBeInTheDocument();
    expect(screen.getByText(/consecutive fast-perfect moves/)).toBeInTheDocument();
    expect(screen.getByText("click to show these markers")).toBeInTheDocument();
    for (const label of ["engine-perfect (4)", "fast perfect (2)", "Maia top-1 (2)",
      "engine top-3 (1)", "fast-perfect bursts (1)"]) {
      expect(within(tooltip).getByText(label)).toBeInTheDocument();
      expect(within(legendRow).getByText(label)).toBeInTheDocument();
    }

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(within(legendRow).getByText("engine-perfect (4)")).toBeInTheDocument();
    expect(within(legendRow).getByText("fast-perfect bursts (1)")).toBeInTheDocument();
    await waitFor(() => expect(byRadius(container, "4")).toHaveLength(5));

    const markers = byRadius(container, "4").sort(
      (a, b) => Number(a.getAttribute("cx")) - Number(b.getAttribute("cx")));
    expect(markers.map((c) => c.getAttribute("fill"))).toEqual([
      "var(--success)",   // ply 0 perfect
      "var(--accent)",    // ply 1 maia top-1
      "var(--foreground)", // ply 2 imperfect but engine top-3
      "var(--warning)",   // ply 3 fast perfect
      "var(--warning)",   // ply 4 fast perfect + maia (fast wins priority)
    ]);
    expect(byRadius(container, "10")).toHaveLength(5);
    fireEvent.click(byRadius(container, "10")[2]);
    expect(onMoment).toHaveBeenCalledWith(2);

    const areas = Array.from(container.querySelectorAll("path.recharts-reference-area-rect"));
    expect(areas).toHaveLength(4);   // 3 phase bands + 1 fast-perfect burst
    expect(areas[3]).toHaveAttribute("fill", "var(--warning)");
    expect(areas[3]).toHaveAttribute("fill-opacity", "0.1");
    const text = container.textContent!;
    expect(text).toContain("fast-perfect burst");
    expect(text).toContain("engine-perfect");
    expect(text).toContain("moves in contested middlegame positions");
  });

  test("fair-play evidence switches between the opponent and own side", async () => {
    const a = {
      ...ANALYSIS,
      fair_play: { ...WATCH, side: "black" as const, level: "clear" as const },
      fair_play_self: { ...WATCH, side: "white" as const, level: "watch" as const },
      fair_play_evidence: EVIDENCE,
      fair_play_self_evidence: SELF_EVIDENCE,
    };
    const { container } = renderChart({ a, activePly: null });
    await waitFor(() => expect(byRadius(container, "4")).toHaveLength(1));

    const legendRow = screen.getByTestId("fair-play-legend");
    const you = screen.getByRole("button", { name: "you" });
    const opp = screen.getByRole("button", { name: "opponent" });
    expect(legendRow).toContainElement(you);
    expect(legendRow).toContainElement(opp);
    expect(you).toHaveAttribute("aria-pressed", "true");
    expect(opp).toHaveAttribute("aria-pressed", "false");

    // both sides' counts are shown at once (you · opponent) for comparison
    const counts = screen.getByTestId("fair-play-counts");
    expect(counts.textContent).toContain("you · opponent");
    expect(within(counts).getByTestId("fp-pair-you-perfect").textContent).toBe("1");
    expect(within(counts).getByTestId("fp-pair-opp-perfect").textContent).toBe("4");
    expect(within(counts).getByTestId("fp-pair-you-fast").textContent).toBe("0");
    expect(within(counts).getByTestId("fp-pair-opp-fast").textContent).toBe("2");
    expect(within(counts).getByTestId("fp-pair-you-maia").textContent).toBe("0");
    expect(within(counts).getByTestId("fp-pair-opp-maia").textContent).toBe("2");
    expect(within(counts).getByTestId("fp-pair-you-top3").textContent).toBe("0");
    expect(within(counts).getByTestId("fp-pair-opp-top3").textContent).toBe("1");
    expect(within(counts).getByTestId("fp-pair-you-burst").textContent).toBe("0");
    expect(within(counts).getByTestId("fp-pair-opp-burst").textContent).toBe("1");
    // the side whose markers are drawn on the chart is emphasised
    expect(within(counts).getByTestId("fp-pair-you-perfect")).toHaveClass("font-semibold");
    expect(within(counts).getByTestId("fp-pair-opp-perfect")).not.toHaveClass("font-semibold");

    fireEvent.click(opp);
    await waitFor(() => expect(byRadius(container, "4")).toHaveLength(5));
    expect(opp).toHaveAttribute("aria-pressed", "true");
    expect(you).toHaveAttribute("aria-pressed", "false");
    expect(within(counts).getByTestId("fp-pair-opp-perfect")).toHaveClass("font-semibold");
    expect(within(counts).getByTestId("fp-pair-you-perfect")).not.toHaveClass("font-semibold");
  });

  test("fair-play evidence is open by default for a flagged opponent", async () => {
    const a = { ...ANALYSIS, fair_play: WATCH, fair_play_evidence: EVIDENCE };
    const { container } = renderChart({ a, activePly: null });
    await waitFor(() => expect(byRadius(container, "4")).toHaveLength(5));
    expect(screen.getByRole("button", { name: "fair-play evidence" }))
      .toHaveAttribute("aria-pressed", "true");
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
