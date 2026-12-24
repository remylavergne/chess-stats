// @vitest-environment jsdom
// Regression tests for the share card: drawCard runs against a mocked 2D
// canvas context, draws the key game texts/legend/images and handles minimal
// analyses; ShareCardPreview loads images, draws once and exposes PNG/JPG
// download links.
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { drawCard, ShareCardPreview, type CardImages } from "@/components/viewer/ShareCard";
import type { Analysis, Move } from "@/lib/api";

const FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const move = (ply: number, label: Move["label"], cp: number): Move => ({
  ply, san: ply % 2 ? "e5" : "e4", uci: ply % 2 ? "e7e5" : "e2e4",
  from: ply % 2 ? "e7" : "e2", to: ply % 2 ? "e5" : "e4", piece: "p",
  clock_ms: null, is_capture: false, is_castle: false, promotion: null,
  label, eval: { cp, mate_in: null, before_fen: FEN },
  wc: { before: 0.5, after: 0.5, loss: 0 },
  flags: { sac: false, only: false, found_at_depth: null },
  best_line: null, explanation: [],
});

const ANALYSIS: Analysis = {
  game_id: 12, my_game_no: 12, policy: "p", eval_run_id: 1,
  start_fen: FEN,
  moves: [
    move(0, "best", 20), move(1, "good", 10),
    move(2, "blunder", -250), move(3, "mistake", -120),
  ],
  time_class: "blitz", time_control: "180", url: null,
  accuracy: { white: 91.4, black: 77.6 },
  lichess_accuracy: { white: 90.2, black: null },
  site_accuracy: { white: 80.1, black: 75.5 },
  source: "chesscom",
  players: {
    white: { name: "Alice", rating: 1800, country: "fr" },
    black: { name: "Bob", rating: 1900, country: "us" },
  },
  result: "white", termination: null, owner_color: "white",
  start_utc: Date.UTC(2025, 0, 2, 12), rated: 1, moves_ply: 8,
  favorited: false,
  label_counts: {
    white: { best: 2, good: 1, blunder: 1 },
    black: { best: 1, good: 2, inaccuracy: 1, mistake: 1, blunder: 1 },
  },
  phases: {
    white: {
      opening: { plies: 6, avg_wc_loss: 0.01, grade: "best" },
      endgame: { plies: 4, avg_wc_loss: 0.03, grade: "good" },
    },
    black: {
      middlegame: { plies: 8, avg_wc_loss: 0.06, grade: "mistake" },
      endgame: { plies: 4, avg_wc_loss: 0.07, grade: "mistake" },
    },
  },
  opening: { eco: "C42", name: "Petrov Defense" },
  debrief: null,
  moments: [
    { ply: 2, kind: "blunder" },
    { ply: 3, kind: "mistake" },
  ],
  moment_coach: {},
  moment_status: null,
  fair_play: null,
};

type Op = { op: string; fillStyle?: string; strokeStyle?: string; text?: string };

type Ctx = {
  fillText: ReturnType<typeof vi.fn>;
  strokeText: ReturnType<typeof vi.fn>;
  drawImage: ReturnType<typeof vi.fn>;
  bezierCurveTo: ReturnType<typeof vi.fn>;
  createLinearGradient: ReturnType<typeof vi.fn>;
  [key: string]: unknown;
};

function fakeCtx() {
  const drawn: string[] = [];
  const ops: Op[] = [];
  const ctx: Ctx = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 1,
    textAlign: "left", textBaseline: "alphabetic",
    fillText: vi.fn((text: string) => {
      drawn.push(String(text));
      ops.push({ op: "fillText", text: String(text), fillStyle: ctx.fillStyle as string });
    }),
    measureText: vi.fn((text: string) => ({ width: String(text).length * 7 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillRect: vi.fn(() => { ops.push({ op: "fillRect", fillStyle: ctx.fillStyle as string }); }),
    strokeRect: vi.fn(), beginPath: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), arc: vi.fn(),
    fill: vi.fn(() => { ops.push({ op: "fill", fillStyle: ctx.fillStyle as string }); }),
    stroke: vi.fn(() => { ops.push({ op: "stroke", strokeStyle: ctx.strokeStyle as string }); }),
    closePath: vi.fn(), roundRect: vi.fn(),
    bezierCurveTo: vi.fn(), save: vi.fn(), restore: vi.fn(),
    setLineDash: vi.fn(), drawImage: vi.fn(), scale: vi.fn(),
    strokeText: vi.fn(),
  };
  return { ctx, drawn, ops };
}

// EN identity translator with interpolation, matching the shape drawCard expects
const t = (en: string, vars?: Record<string, string | number>) => {
  let s = en;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
};

const img = () => ({} as HTMLImageElement);
const ALL_IMAGES: CardImages = {
  site: img(), icon: img(), flags: { white: img(), black: img() },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("drawCard", () => {
  test("draws the game header, players, stats, chart, legend and images", () => {
    const { ctx, drawn } = fakeCtx();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const canvas = document.createElement("canvas");

    drawCard(canvas, ANALYSIS, t, "en-US", ALL_IMAGES);

    expect(getContext).toHaveBeenCalledWith("2d");
    expect(canvas.width).toBe(2160);
    expect(canvas.height).toBe(1448);
    expect(ctx.scale).toHaveBeenCalledWith(2, 2);

    const text = drawn.join("");
    expect(text).toContain("chess.com");
    expect(text).toContain("blitz 3+0");
    expect(text).toContain("January 2, 2025 · rated");
    expect(text).toContain("Alice");
    expect(text).toContain("(you)");
    expect(text).toContain("Bob");
    expect(text).toContain("1800");
    expect(text).toContain("1900");
    // 1-0 score for White
    expect(drawn).toContain("1");
    expect(drawn).toContain("0");
    expect(text).toContain("OPENING");
    expect(text).toContain("C42 · Petrov Defense");
    expect(text).toContain("MOVES");
    expect(drawn).toContain("8");
    expect(text).toContain("ACCURACY");
    expect(drawn).toContain("91.4");
    expect(drawn).toContain("77.6");
    expect(text).toContain("LICHESS FORMULA");
    expect(drawn).toContain("90.2");
    // per-label counts white · black
    expect(drawn).toContain("2 · 1");
    expect(drawn).toContain("1 · 1");
    expect(drawn).toContain("white: best");
    expect(drawn).toContain("black: mistake");
    expect(drawn).toContain("white: good");
    expect(text).toContain("evaluation (pawns)");
    expect(text).toContain("white ↑ · black ↓ · shaded bands: opening / middlegame / endgame");
    expect(text).toContain("CHESS-STATS");
    expect(text).toContain("blunder");
    expect(text).toContain("mistake");
    expect(text).toContain("missed win");
    expect(text).toContain("brilliant");
    expect(text).toContain("game #12");

    // chart series with >1 move draws monotone curves and moment dots
    expect(ctx.bezierCurveTo).toHaveBeenCalled();
    expect(ctx.drawImage).toHaveBeenCalledTimes(5);
    const drawnImages = ctx.drawImage.mock.calls.map((c) => c[0]);
    expect(drawnImages).toContain(ALL_IMAGES.site);
    expect(drawnImages).toContain(ALL_IMAGES.icon);
    expect(drawnImages).toContain(ALL_IMAGES.flags!.white);
    expect(drawnImages).toContain(ALL_IMAGES.flags!.black);
  });

  test("minimal analysis falls back to dashes, draw score, default names and no images", () => {
    const { ctx, drawn } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const minimal: Analysis = {
      ...ANALYSIS,
      game_id: 77, my_game_no: null, moves: [], moves_ply: null,
      opening: null, accuracy: null, lichess_accuracy: null, site_accuracy: null,
      players: {}, owner_color: null, result: "draw", rated: null,
      start_utc: null, time_control: null, time_class: "daily",
      label_counts: { white: {}, black: {} },
      phases: { white: {}, black: {} },
      moments: [],
    };
    const canvas = document.createElement("canvas");

    drawCard(canvas, minimal, t, "en-US", { site: null, icon: null });

    const text = drawn.join("");
    expect(text).toContain("daily");
    expect(drawn).toContain("white");
    expect(drawn).toContain("black");
    expect(text).toContain("game #77");
    expect(drawn.filter((d) => d === "½").length).toBeGreaterThanOrEqual(2);
    expect(drawn).toContain("—");
    expect(drawn).toContain("0");
    expect(ctx.drawImage).not.toHaveBeenCalled();
    expect(ctx.bezierCurveTo).not.toHaveBeenCalled();
  });

  test("eval graph draws white/black areas and KIND_COLOR moment dots; legend draws every kind in its colour", () => {
    const { ctx, ops } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const analysis: Analysis = {
      ...ANALYSIS,
      moments: [
        { ply: 2, kind: "blunder" },
        { ply: 3, kind: "missed_win" },
        { ply: 0, kind: "brilliant" },
      ],
    };

    drawCard(document.createElement("canvas"), analysis, t, "en-US", { site: null, icon: null });

    const fillOps = ops.filter((o) => o.op === "fill").map((o) => o.fillStyle);
    // lichess-style areas in the canvas equivalents of --chart-white / --chart-black
    expect(fillOps).toContain("#fafafa");
    expect(fillOps).toContain("#1f1f1f");
    // moment dots in KIND_COLOR
    expect(fillOps).toContain("#c0392b"); // blunder
    expect(fillOps).toContain("#d8b91c"); // missed win
    expect(fillOps).toContain("#149fbf"); // brilliant
    // eval line + zero line strokes
    const strokeOps = ops.filter((o) => o.op === "stroke").map((o) => o.strokeStyle);
    expect(strokeOps).toContain("#262626");
    expect(strokeOps).toContain("rgba(20,24,32,0.45)");

    // each legend item's dot is filled immediately before its name
    for (const [name, color] of [
      ["blunder", "#c0392b"], ["mistake", "#e8722c"],
      ["missed win", "#d8b91c"], ["brilliant", "#149fbf"],
    ] as const) {
      const at = ops.findIndex((o) => o.op === "fillText" && o.text === name);
      expect(at).toBeGreaterThan(0);
      const prevFill = [...ops.slice(0, at)].reverse().find((o) => o.op === "fill");
      expect(prevFill?.fillStyle).toBe(color);
    }
  });

  test("label counts and quality ticks use the label colours (brilliant #149fbf)", () => {
    const { ctx, ops } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const labels: Move["label"][] = [
      "brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder", "dubious",
    ];
    const counts: Partial<Record<Move["label"], number>> = {
      best: 101, excellent: 102, good: 103, inaccuracy: 104, mistake: 105, blunder: 106,
    };
    const analysis: Analysis = {
      ...ANALYSIS,
      moves: labels.map((l, i) => move(i, l, i % 2 ? -50 : 50)),
      label_counts: { white: counts, black: {} },
      phases: {
        white: { opening: { plies: 4, avg_wc_loss: 0.01, grade: "brilliant" } },
        black: {},
      },
      moments: [],
    };

    drawCard(document.createElement("canvas"), analysis, t, "en-US", { site: null, icon: null });

    const textOp = (text: string) => ops.find((o) => o.op === "fillText" && o.text === text);
    // band 2 label count colours
    for (const [n, color] of [
      [101, "#1f7a3d"], // best
      [102, "#2f8f4e"], // excellent
      [103, "#3f9d5a"], // good
      [104, "#96760a"], // inaccuracy darkened for the white card
      [105, "#c85a17"], // mistake darkened for the white card
      [106, "#c0392b"], // blunder
    ] as const) {
      expect(textOp(`${n} · 0`)?.fillStyle).toBe(color);
    }
    // phase grade in the brilliant colour
    expect(textOp("white: brilliant")?.fillStyle).toBe("#149fbf");
    // quality ticks cover all labels, including dubious and brilliant
    const fillOps = ops.filter((o) => o.op === "fill").map((o) => o.fillStyle);
    for (const color of [
      "#149fbf", "#1f7a3d", "#2f8f4e", "#3f9d5a", "#96760a", "#c85a17", "#c0392b", "#8f6f1f",
    ]) {
      expect(fillOps).toContain(color);
    }
  });

  test("two-digit moves_ply is drawn as one value, not split as a pair", () => {
    const { ctx, drawn } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    drawCard(document.createElement("canvas"), { ...ANALYSIS, moves_ply: 10 },
      t, "en-US", { site: null, icon: null });

    // regression: the moves column is a string while the accuracy columns
    // are arrays — a length check on the string split "10" into "1 · 0"
    const at = drawn.findIndex((_, i) => drawn.slice(i, i + 5).join("") === "MOVES");
    expect(drawn[at + 5]).toBe("10");
  });

  test("localized translator and fr-FR date are used for header text", () => {
    const { ctx, drawn } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const tr = (en: string, vars?: Record<string, string | number>) => {
      const map: Record<string, string> = {
        rated: "classée", "evaluation (pawns)": "évaluation (pions)",
        blunder: "gaffe", mistake: "erreur", "missed win": "gain manqué",
        brilliant: "magnifique",
      };
      let s = map[en] ?? en;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    };
    drawCard(document.createElement("canvas"), ANALYSIS, tr, "fr-FR", {
      site: null, icon: null,
    });
    const text = drawn.join("");
    expect(text).toContain("2 janvier 2025 · classée");
    expect(text).toContain("évaluation (pions)");
    expect(text).toContain("gaffe");
    expect(text).toContain("gain manqué");
  });
});

describe("ShareCardPreview", () => {
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  }

  test("long opening names wrap and clip with an ellipsis; unknown result draws a dash", () => {
    const { ctx, drawn } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const longName = "Sicilian Defence Najdorf Variation English Attack Classical "
      + "with an extremely long descriptive suffix that keeps going";
    drawCard(document.createElement("canvas"), {
      ...ANALYSIS,
      result: "unknown",
      opening: { eco: "B90", name: longName },
    }, t, "en-US", { site: null, icon: null });
    // first line keeps the ECO prefix, the clipped continuation ends in …
    expect(drawn.some((s) => s.startsWith("B90 · "))).toBe(true);
    expect(drawn.some((s) => s.endsWith("…"))).toBe(true);
    expect(drawn).toContain("–");
  });

  test("loads images, draws the card and exposes PNG/JPG download links", async () => {
    vi.stubGlobal("Image", FakeImage);
    const { ctx } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockImplementation((type?: string) =>
        type === "image/jpeg" ? "data:image/jpeg;base64,JPG" : "data:image/png;base64,PNG");

    render(
      <LangProvider>
        <ShareCardPreview a={ANALYSIS} />
      </LangProvider>,
    );

    const preview = screen.getByAltText("Share card");
    await waitFor(() => expect(preview).toHaveAttribute("src", "data:image/png;base64,PNG"));

    expect(toDataURL).toHaveBeenCalledWith("image/png");
    expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.92);
    const pngLink = screen.getByText("Download PNG").closest("a")!;
    expect(pngLink).toHaveAttribute("href", "data:image/png;base64,PNG");
    expect(pngLink).toHaveAttribute("download", "chess-stats-game-12.png");
    const jpgLink = screen.getByText("Download JPG").closest("a")!;
    expect(jpgLink).toHaveAttribute("href", "data:image/jpeg;base64,JPG");
    expect(jpgLink).toHaveAttribute("download", "chess-stats-game-12.jpg");
  });

  test("loads and draws the two player flag SVGs on the share card", async () => {
    // regression 21f12f3: player flags were missing from the share card PNG
    const images: { src: string }[] = [];
    class TrackingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      constructor() { images.push(this); }
      get src() { return this._src; }
      set src(value: string) {
        this._src = value;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", TrackingImage);
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const cls = (el as HTMLElement).className ?? "";
      if (cls.includes("fi-fr")) {
        return { backgroundImage: 'url("/assets/flags/fr.svg")' } as CSSStyleDeclaration;
      }
      if (cls.includes("fi-us")) {
        return { backgroundImage: 'url("/assets/flags/us.svg")' } as CSSStyleDeclaration;
      }
      return realGetComputedStyle(el, pseudo);
    });
    const { ctx } = fakeCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64,PNG");

    render(
      <LangProvider>
        <ShareCardPreview a={ANALYSIS} />
      </LangProvider>,
    );

    const preview = screen.getByAltText("Share card");
    await waitFor(() => expect(preview).toHaveAttribute("src", "data:image/png;base64,PNG"));

    const loaded = images.map((i) => i.src);
    expect(loaded).toContain("/assets/flags/fr.svg");
    expect(loaded).toContain("/assets/flags/us.svg");
    const drawn = ctx.drawImage.mock.calls
      .map((c) => c[0])
      .filter((v): v is { src: string } => typeof v === "object" && v !== null
        && "src" in v && typeof v.src === "string")
      .map((v) => v.src);
    expect(drawn).toContain("/assets/flags/fr.svg");
    expect(drawn).toContain("/assets/flags/us.svg");
  });
});
