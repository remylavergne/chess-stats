// @vitest-environment jsdom
// Regression tests for DashboardPage: loading/error/empty states, fixtures
// rendering, time-class/window filters, reset view and opening/game clicks.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Cascades, ErrorProfile, OpeningBook, OpeningCoach, Overview, PlatformRating,
  Progress, RatingLeakage, RatingTrend, RepRow, SkillAxes, TrendPoint, TurningPoint,
} from "@/lib/api";
import { DashboardPage } from "@/pages/DashboardPage";
import { LangProvider } from "@/lib/i18n";

const h = vi.hoisted(() => ({
  overview: vi.fn(),
  openings: vi.fn(),
  errors: vi.fn(),
  skillAxes: vi.fn(),
  openingCoach: vi.fn(),
  platformRatings: vi.fn(),
  ratingTrend: vi.fn(),
  accuracyTrend: vi.fn(),
  turningPoints: vi.fn(),
  progress: vi.fn(),
  cascades: vi.fn(),
  ratingLeakage: vi.fn(),
  book: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

vi.mock("@/components/Board", () => ({ Board: () => "BoardStub" }));

const T0 = Date.UTC(2026, 0, 15, 12);

const overview = (o: Partial<Overview> = {}): Overview => ({
  account: "alice", policy: "p",
  games: 42, wins: 20, draws: 10, losses: 12, score_pct: 59.5,
  accuracy: { white: 80, black: 78 },
  plies: { white: 1000, black: 900 },
  lichess_accuracy: { white: 77, black: 75 },
  big_errors_per_game: 1.5,
  label_counts: { best: 20, brilliant: 2, excellent: 30, good: 40, inaccuracy: 10, mistake: 5, blunder: 3 },
  ...o,
});

const platformRatings: PlatformRating[] = [
  { source: "chesscom", username: "alice", time_class: "rapid", rating: 1550, best: 1600, games: 100, fetched_utc: T0, stale: false },
  { source: "lichess", username: "alice", time_class: "rapid", rating: 1620, best: 1650, games: 50, fetched_utc: T0, stale: false },
];

const trendPoints: TrendPoint[] = [
  {
    game_id: 1, start_utc: T0, time_class: "rapid", color: "white", source: "chesscom",
    rating: 1500, accuracy: 82, posted_accuracy: 80, plies: 40,
    lichess_accuracy: 79, blunders: 1, mistakes: 1, result: "win",
  },
];

const ratingTrend = (o: Partial<RatingTrend> = {}): RatingTrend => ({
  points: [{
    game_id: 1, start_utc: T0, time_class: "rapid", color: "white", result: "win",
    my_rating: 1500, opp_rating: 1480, accuracy: 82, plies: 40, running_elo: 1490,
  }],
  estimates: {
    rapid: { n: 10, score_pct: 55, ml_elo: 1500, ci95: [1450, 1550], final_running_elo: 1490 },
    all: { n: 10, score_pct: 55, ml_elo: 1500, ci95: [1450, 1550], final_running_elo: 1490 },
    blitz: { n: 4, score_pct: 50, ml_elo: 1480, ci95: [1400, 1560], final_running_elo: 1470 },
  },
  peaks: {
    rapid: { rating: 1600, start_utc: T0 },
    all: { rating: 1600, start_utc: T0 },
  },
  accuracy_fit: { n: 10, implied_elo: 1510 },
  ...o,
});

const repRow: RepRow = {
  eco: "C42", name: "Petrov Defense", games: 10, as_white: 6, as_black: 4,
  wins: 5, draws: 3, losses: 2, score_pct: 65, accuracy: 80,
  lichess_accuracy: 78, avg_wc_loss: 0.04, errors_per_game: 1.2,
  avg_deviation_ply: 8,
};

const errorProfile = (o: Partial<ErrorProfile> = {}): ErrorProfile => ({
  by_phase: [
    { phase: "opening", label: "blunder", n: 2 },
    { phase: "middlegame", label: "mistake", n: 5 },
  ],
  by_time_class: [{ time_class: "rapid", label: "blunder", n: 2 }],
  by_clock: [
    { bucket: "<10s", plies: 20, avg_wc_loss: 0.08, error_rate: 0.2 },
    { bucket: "no_clock", plies: 0, avg_wc_loss: 0, error_rate: 0 },
  ],
  by_game_stage: [{ start_ply: 10, plies: 20, avg_wc_loss: 0.05, big_errors: 3 }],
  ...o,
});

const skillAxes = (o: Partial<SkillAxes> = {}): SkillAxes => ({
  games: 20,
  axes: [
    { key: "tactics", name: "tactics", hint: "blunders per 100 moves — lower is better", higher_better: false, avg: 72, best: 90, worst: 40, games: 20 },
    { key: "consistency", name: "consistency", hint: "inaccuracies per 100 moves — lower is better", higher_better: false, avg: 68, best: 88, worst: 35, games: 20 },
    { key: "conversion", name: "holding wins", hint: "per 100 moves: how often a >=65% position was weakened", higher_better: false, avg: 65, best: 85, worst: 30, games: 20 },
    { key: "engine_vision", name: "engine vision", hint: "best/brilliant moves per 100 — higher is better", higher_better: true, avg: 55, best: 80, worst: 25, games: 20 },
  ],
  history: [
    { month: "2026-01", games: 5, tactics: 72, consistency: 68, conversion: 65, engine_vision: 55 },
    { month: "2026-02", games: 6, tactics: 75, consistency: 70, conversion: 66, engine_vision: 57 },
  ] as unknown as SkillAxes["history"],
  ...o,
});

const openingCoach: OpeningCoach = {
  policy: "p", min_games: 5,
  lines: [{
    eco: "C50", name: "Italian Game", games: 6, wrong_games: 3, wrong_pct: 50,
    avg_first_error_ply: 8,
    repeat: {
      ply: 5, san: "Ng5", from_sq: "f3", to_sq: "g5",
      best_san: "d4", best_uci: "d2d4", count: 3, avg_wc_loss: 0.1,
      before_fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 2",
      example_game_id: 55, example_game_no: 4, example_start_utc: T0,
    },
  }],
};

const turningPoint: TurningPoint = {
  game_id: 99, start_utc: T0, time_class: "rapid", result: "win", color: "white",
  ply: 9, san: "Qh5", piece: "Q", label: "blunder", kind: "blunder",
  wc_before: 0.7, wc_after: 0.4, wc_loss_pct: 30, sac: false,
  eco: "C42", opening: "Petrov Defense", move_no: 5,
};

const progress: Progress = {
  current: { from_utc: T0, to_utc: T0 + 7 * 86400e3, games: 5, analyzed_games: 5, plies: 200, accuracy: 81.2, lichess_accuracy: 79, errors_per_game: 1.8, depth1_per_game: 0.4, score_pct: 60 },
  previous: { from_utc: T0 - 7 * 86400e3, to_utc: T0, games: 4, analyzed_games: 4, plies: 160, accuracy: 79.7, lichess_accuracy: 79.2, errors_per_game: 2.1, depth1_per_game: 0.3, score_pct: 58 },
  delta: { accuracy: 1.5, lichess_accuracy: -0.2, errors_per_game: -0.3, depth1_per_game: 0.1, score_pct: 2 },
};

const cascades: Cascades = {
  policy: "p", after_error_rate: 22, after_clean_rate: 12, ratio: 1.8,
  error_moves: 30, clean_moves: 200,
};

const leakage: RatingLeakage = {
  bands: [{ band: "vs weaker", games: 10, score_pct: 55, expected_pct: 65, delta: -10 }],
  rated_games: 10,
};

const book = {
  policy: "p", horizon_ply: 10, min_games: 5,
  lines: [{
    eco: "B20", name: "Sicilian Defense", color: "white", games: 6,
    compliance_pct: 80, fixes: 1,
    moves: [{ ply: 1, san: "e4", kind: "book", rec_san: "e4", follows: 6, played: 6, of: 6, all_of: 6, all_err: 0 }],
  }],
} as unknown as OpeningBook;

function renderPage(onOpen = vi.fn(), onOpenOpening = vi.fn(), user = "alice") {
  const view = render(
    <LangProvider>
      <DashboardPage user={user} onOpen={onOpen} onOpenOpening={onOpenOpening} />
    </LangProvider>,
  );
  return { ...view, onOpen, onOpenOpening };
}

function speedGroups() {
  return screen.getAllByRole("group").filter((g) =>
    ["all", "bullet", "blitz", "rapid"].every((n) => within(g).queryByRole("button", { name: n })));
}

class FakeResizeObserver {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe() { this.cb([], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.overview.mockResolvedValue(overview());
  h.openings.mockResolvedValue([repRow]);
  h.errors.mockResolvedValue(errorProfile());
  h.skillAxes.mockResolvedValue(skillAxes());
  h.openingCoach.mockResolvedValue(openingCoach);
  h.platformRatings.mockResolvedValue(platformRatings);
  h.ratingTrend.mockResolvedValue(ratingTrend());
  h.accuracyTrend.mockResolvedValue(trendPoints);
  h.turningPoints.mockResolvedValue([turningPoint]);
  h.progress.mockResolvedValue(progress);
  h.cascades.mockResolvedValue(cascades);
  h.ratingLeakage.mockResolvedValue(leakage);
  h.book.mockResolvedValue(book);
});

describe("DashboardPage", () => {
  test("initial loading placeholders then loaded data, with all mount api calls", async () => {
    const pending = Promise.withResolvers<Overview>();
    h.overview.mockReturnValue(pending.promise);

    renderPage();

    expect(screen.queryByText("20W 10D 12L · 59.5%")).not.toBeInTheDocument();
    expect(screen.getByText("turning points — your costliest moves")).toBeInTheDocument();
    expect(h.overview).toHaveBeenCalledWith("alice");
    expect(h.openings).toHaveBeenCalledWith("alice", 15);
    expect(h.errors).toHaveBeenCalledWith("alice");
    expect(h.skillAxes).toHaveBeenCalledWith("alice");
    expect(h.openingCoach).toHaveBeenCalledWith("alice");
    expect(h.platformRatings).toHaveBeenCalledWith("alice");
    expect(h.ratingTrend).toHaveBeenCalledWith("alice", 3, "rapid", ["daily"]);
    expect(h.ratingTrend).toHaveBeenCalledWith("alice", 0, "rapid", ["daily"]);
    expect(h.accuracyTrend).toHaveBeenCalledWith("alice", 0, "rapid");
    expect(h.turningPoints).toHaveBeenCalledWith("alice", 0, "rapid", 24);
    expect(h.progress).toHaveBeenCalledWith("alice", "rapid");
    expect(h.cascades).toHaveBeenCalledWith("alice", 0, "rapid");
    expect(h.ratingLeakage).toHaveBeenCalledWith("alice", 0, "rapid");
    expect(h.book).toHaveBeenCalledWith("alice", 0, 5, "rapid");

    await act(async () => { pending.resolve(overview()); });
    expect(await screen.findByText("20W 10D 12L · 59.5%")).toBeInTheDocument();
  });

  test("overview rejection surfaces the error message without crashing", async () => {
    h.overview.mockRejectedValue(new Error("overview down"));

    renderPage();

    expect(await screen.findByText("Error: overview down")).toBeInTheDocument();
    expect(screen.getByText("turning points — your costliest moves")).toBeInTheDocument();
    // headline tiles fall back to dashes
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  test("empty data shows empty-state copy across cards", async () => {
    h.overview.mockResolvedValue(overview({
      games: 0, wins: 0, draws: 0, losses: 0, score_pct: 0,
      accuracy: { white: 0, black: 0 }, lichess_accuracy: undefined,
      big_errors_per_game: 0, label_counts: {},
    }));
    h.openings.mockResolvedValue([]);
    h.errors.mockResolvedValue({ by_phase: [], by_time_class: [], by_clock: [], by_game_stage: [] });
    h.skillAxes.mockResolvedValue({ games: 0, axes: [], history: [] });
    h.openingCoach.mockResolvedValue({ policy: "p", min_games: 5, lines: [] });
    h.platformRatings.mockResolvedValue([]);
    h.ratingTrend.mockResolvedValue({
      points: [], estimates: {}, peaks: {}, accuracy_fit: { n: 0 },
    });
    h.accuracyTrend.mockResolvedValue([]);
    h.turningPoints.mockResolvedValue([]);
    h.progress.mockResolvedValue({ current: null, previous: null, delta: null });
    h.cascades.mockResolvedValue({ policy: "p", after_error_rate: null, after_clean_rate: null, ratio: null, error_moves: 0, clean_moves: 0 });
    h.ratingLeakage.mockResolvedValue({ bands: [], rated_games: 0 });
    h.book.mockResolvedValue({ policy: "p", horizon_ply: 0, min_games: 5, lines: [] } as unknown as OpeningBook);

    renderPage();

    expect(await screen.findByText("0W 0D 0L · 0%")).toBeInTheDocument();
    expect(screen.getByText("not computed")).toBeInTheDocument();
    expect(screen.getAllByText("no games in window").length).toBeGreaterThan(0);
    expect(screen.getByText("no rated rapid games in this window")).toBeInTheDocument();
    expect(screen.getByText("no errors in window")).toBeInTheDocument();
    expect(screen.getByText("no clock data")).toBeInTheDocument();
    expect(screen.getByText("no data")).toBeInTheDocument();
    expect(screen.getByText("repertoire (as played)")).toBeInTheDocument();
    expect(screen.queryByText("opening coach — first thing you get wrong")).not.toBeInTheDocument();
  });

  test("happy path renders headline KPIs, cards and tables", async () => {
    renderPage();

    expect(await screen.findByText("20W 10D 12L · 59.5%")).toBeInTheDocument();
    expect(screen.getByText("rapid · 100 games")).toBeInTheDocument();
    expect(screen.getByText("1550")).toBeInTheDocument();
    expect(screen.getByText("1620")).toBeInTheDocument();
    expect(screen.getByText("this week vs last")).toBeInTheDocument();
    expect(screen.getByText(/accuracy-implied 1510/)).toBeInTheDocument();
    expect(screen.getByText("Petrov Defense")).toBeInTheDocument();
    expect(screen.getByText("Qh5")).toBeInTheDocument();
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(screen.getByText("Sicilian Defense")).toBeInTheDocument();
    expect(screen.getByText("opening book — what I actually play (first 5 moves)")).toBeInTheDocument();
    expect(screen.getByText("vs weaker")).toBeInTheDocument();
    expect(screen.getByText("error cascades — my errors cluster")).toBeInTheDocument();
  });

  test("elo-class switch and time-class switch call their exact api args", async () => {
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    // groups: index 0 is the real-elo class picker, index 1 is the shared tc picker
    const groups = speedGroups();
    expect(groups.length).toBeGreaterThanOrEqual(2);

    await userEvent.click(within(groups[0]).getByRole("button", { name: "blitz" }));
    await waitFor(() => {
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 3, "blitz", ["daily"]);
    });
    // changing the elo class does not refetch the windowed dashboard data
    expect(h.accuracyTrend).toHaveBeenCalledTimes(1);

    await userEvent.click(within(groups[1]).getByRole("button", { name: "blitz" }));
    await waitFor(() => {
      expect(h.accuracyTrend).toHaveBeenCalledWith("alice", 0, "blitz");
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 0, "blitz", ["daily"]);
      expect(h.turningPoints).toHaveBeenCalledWith("alice", 0, "blitz", 24);
      expect(h.progress).toHaveBeenCalledWith("alice", "blitz");
      expect(h.cascades).toHaveBeenCalledWith("alice", 0, "blitz");
      expect(h.ratingLeakage).toHaveBeenCalledWith("alice", 0, "blitz");
      expect(h.book).toHaveBeenCalledWith("alice", 0, 5, "blitz");
    });
  });

  test("time-window switch refetches windowed data and reset view restores defaults", async () => {
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    const windows = screen.getAllByRole("group", { name: "window" });
    await userEvent.click(within(windows[0]).getByRole("button", { name: "6m" }));

    await waitFor(() => {
      expect(h.accuracyTrend).toHaveBeenCalledWith("alice", 6, "rapid");
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 6, "rapid", ["daily"]);
      expect(h.turningPoints).toHaveBeenCalledWith("alice", 6, "rapid", 24);
      expect(h.cascades).toHaveBeenCalledWith("alice", 6, "rapid");
      expect(h.ratingLeakage).toHaveBeenCalledWith("alice", 6, "rapid");
      expect(h.book).toHaveBeenCalledWith("alice", 6, 5, "rapid");
    });

    const reset = screen.getByRole("button", { name: /reset view/i });
    await userEvent.click(reset);
    await waitFor(() => {
      expect(h.accuracyTrend).toHaveBeenLastCalledWith("alice", 0, "rapid");
    });
    expect(screen.queryByRole("button", { name: /reset view/i })).not.toBeInTheDocument();
  });

  test("clicking the opening name and a turning point invokes the navigation callbacks", async () => {
    const { onOpen, onOpenOpening } = renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    await userEvent.click(screen.getByRole("button", { name: "Italian Game" }));
    expect(onOpenOpening).toHaveBeenCalledWith("C50", "Italian Game");

    await userEvent.click(screen.getByText("Qh5").closest("button")!);
    expect(onOpen).toHaveBeenCalledWith(99);
  });

  test("progress card skips null deltas, shows zero/positive/negative values and dashes missing stats", async () => {
    h.progress.mockResolvedValue({
      current: {
        from_utc: T0, to_utc: T0 + 7 * 86400e3, games: 3, analyzed_games: 3, plies: 100,
        accuracy: null, lichess_accuracy: null, errors_per_game: null,
        depth1_per_game: null, score_pct: null,
      },
      previous: {
        from_utc: T0 - 7 * 86400e3, to_utc: T0, games: 2, analyzed_games: 2, plies: 80,
        accuracy: null, lichess_accuracy: null, errors_per_game: null,
        depth1_per_game: null, score_pct: null,
      },
      delta: { accuracy: 0, errors_per_game: 1.25, score_pct: -2 },
    });
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("this week vs last")).toBeInTheDocument();
    expect(screen.getByText("0.0")).toBeInTheDocument();
    expect(screen.getByText("+1.3")).toBeInTheDocument();
    expect(screen.getByText("-2.0%")).toBeInTheDocument();
    expect(screen.queryByText("one-ply misses/game")).not.toBeInTheDocument();
    expect(screen.getByTitle(/accuracy: — now vs —/)).toBeInTheDocument();
  });

  test("opening score cells follow the 55/45 colour thresholds", async () => {
    h.openings.mockResolvedValue([
      { ...repRow, eco: "C01", name: "High line", score_pct: 65 },
      { ...repRow, eco: "C02", name: "At fifty-five", score_pct: 55 },
      { ...repRow, eco: "C03", name: "Mid line", score_pct: 50 },
      { ...repRow, eco: "C04", name: "At forty-five", score_pct: 45 },
      { ...repRow, eco: "C05", name: "Low line", score_pct: 44 },
    ]);
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    const scoreCell = (name: string) => {
      const row = screen.getByText(name).closest("tr")!;
      return within(row).getByText(/%$/).closest("td")!;
    };
    expect(scoreCell("High line").style.color).toBe("var(--success)");
    expect(scoreCell("At fifty-five").style.color).toBe("var(--success)");
    expect(scoreCell("Mid line").style.color).toBe("");
    expect(scoreCell("At forty-five").style.color).toBe("");
    expect(scoreCell("Low line").style.color).toBe("var(--error)");
  });

  test("progress delta colours follow sign and higher-is-better direction", async () => {
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    // fixture delta: accuracy +1.5 (higher better), lichess -0.2 (error),
    // errors/game -0.3 (lower better → success), one-ply +0.1 (error),
    // score +2.0% (success)
    expect(screen.getByText("+1.5").style.color).toBe("var(--success)");
    expect(screen.getByText("-0.2").style.color).toBe("var(--error)");
    expect(screen.getByText("-0.3").style.color).toBe("var(--success)");
    expect(screen.getByText("+0.1").style.color).toBe("var(--error)");
    expect(screen.getByText("+2.0%").style.color).toBe("var(--success)");
  });

  test("zero progress deltas are muted and leakage deltas use the ±3 colour thresholds", async () => {
    h.progress.mockResolvedValue({
      ...progress,
      delta: { accuracy: 0, errors_per_game: 0, score_pct: -5 },
    });
    h.ratingLeakage.mockResolvedValue({
      bands: [
        { band: "d-minus-4", games: 5, score_pct: 50, expected_pct: 54, delta: -4 },
        { band: "d-minus-3", games: 5, score_pct: 50, expected_pct: 53, delta: -3 },
        { band: "d-zero", games: 5, score_pct: 50, expected_pct: 50, delta: 0 },
        { band: "d-plus-3", games: 5, score_pct: 50, expected_pct: 47, delta: 3 },
        { band: "d-plus-4", games: 5, score_pct: 50, expected_pct: 46, delta: 4 },
      ],
      rated_games: 25,
    });
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    for (const zero of screen.getAllByText("0.0")) {
      expect(zero.style.color).toBe("var(--muted-foreground)");
    }
    expect(screen.getByText("-5.0%").style.color).toBe("var(--error)");

    const deltaCell = (band: string, text: string) => {
      const row = screen.getByText(band).closest("tr")!;
      return within(row).getByText(text).closest("td")!;
    };
    expect(deltaCell("d-minus-4", "-4").style.color).toBe("var(--error)");
    expect(deltaCell("d-minus-3", "-3").style.color).toBe("");
    expect(deltaCell("d-zero", "0").style.color).toBe("");
    expect(deltaCell("d-plus-3", "+3").style.color).toBe("");
    expect(deltaCell("d-plus-4", "+4").style.color).toBe("var(--success)");
  });

  test("best move % counts best + brilliant over all label counts", async () => {
    h.overview.mockResolvedValue(overview({
      label_counts: { best: 4, brilliant: 1, good: 3, blunder: 2 },
    }));
    const first = renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    // (4 best + 1 brilliant) / 10 total = 50.0%
    expect(screen.getByText("50.0%")).toBeInTheDocument();
    first.unmount();

    h.overview.mockResolvedValue(overview({
      label_counts: { best: 4, good: 4, blunder: 2 },
    }));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    // without brilliant: 4 / 10 = 40.0%
    expect(screen.getByText("40.0%")).toBeInTheDocument();
  });

  test("other inline threshold colours: wrong%, cascade rate and turning-point kind", async () => {
    h.openingCoach.mockResolvedValue({
      policy: "p", min_games: 5,
      lines: [
        { ...openingCoach.lines[0], name: "Bad line", wrong_pct: 50 },
        { ...openingCoach.lines[0], name: "OK line", wrong_pct: 49, repeat: null },
      ],
    });
    h.turningPoints.mockResolvedValue([
      turningPoint,
      { ...turningPoint, game_id: 100, ply: 15, kind: "brilliant", label: "brilliant" },
    ]);
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");

    const wrongCell = (name: string, pct: string) => {
      const row = screen.getByText(name).closest("tr")!;
      return within(row).getByText(pct).closest("td")!;
    };
    expect(wrongCell("Bad line", "50%").style.color).toBe("var(--error)");
    expect(wrongCell("OK line", "49%").style.color).toBe("");
    // cascade after-error-rate is always an error callout
    expect(screen.getByText("22%").style.color).toBe("var(--error)");
    // turning-point cards colour their kind chip and dot with KIND_COLOR
    const blunderChips = screen.getAllByText("blunder")
      .filter((el) => (el as HTMLElement).style.color.length > 0);
    expect(blunderChips.length).toBeGreaterThan(0);
    for (const chip of blunderChips) expect(chip.style.color).toBe("rgb(192, 57, 43)");
    const brilliantChips = screen.getAllByText("brilliant")
      .filter((el) => (el as HTMLElement).style.color.length > 0);
    expect(brilliantChips.length).toBeGreaterThan(0);
    for (const chip of brilliantChips) expect(chip.style.color).toBe("rgb(20, 159, 191)");
  });

  test("platform and posted-accuracy series handle lichess-only and mixed months", async () => {
    h.accuracyTrend.mockResolvedValue([
      { ...trendPoints[0], start_utc: T0, source: "chesscom", posted_accuracy: 85, accuracy: 80 },
      {
        ...trendPoints[0], game_id: 2, start_utc: T0 + 40 * 86400e3,
        source: "lichess", posted_accuracy: null, lichess_accuracy: null, accuracy: 70,
      },
    ]);
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(document.body.textContent).toContain("posted − ours +5 pts");
    expect(document.body.textContent).toContain("1 games");
  });

  test("real elo card handles missing interval/replay/peak and a single rating point", async () => {
    const elo3m: RatingTrend = {
      points: [{
        game_id: 1, start_utc: T0, time_class: "rapid", color: "white", result: "loss",
        my_rating: null, opp_rating: null, accuracy: 70, plies: 40, running_elo: null,
      }],
      estimates: { all: { n: 1, score_pct: 40, ml_elo: 1450, ci95: null, final_running_elo: null } },
      peaks: {},
      accuracy_fit: { n: 0 },
    };
    h.ratingTrend.mockImplementation((_u: string, months: number) =>
      Promise.resolve(months === 3 ? elo3m : ratingTrend()));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("1450")).toBeInTheDocument();
    expect(screen.getByText("best estimate")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.getByText(/1 games · 0W 0D 1L vs avg 0/)).toBeInTheDocument();
  });

  test("elo class all requests untyped estimates and sorts all-time peaks", async () => {
    const withPeaks = ratingTrend({
      peaks: {
        rapid: { rating: 1600, start_utc: T0 },
        blitz: { rating: 1700, start_utc: T0 },
        all: { rating: 1650, start_utc: T0 },
      },
      estimates: {
        rapid: { n: 4, score_pct: 50, ml_elo: 1480, ci95: [1400, 1560], final_running_elo: 1470 },
        all: { n: 10, score_pct: 55, ml_elo: 1500, ci95: [1450, 1550], final_running_elo: 1490 },
      },
    });
    h.ratingTrend.mockImplementation((_u: string, months: number) =>
      Promise.resolve(months === 3 ? withPeaks : ratingTrend()));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("all-time peaks by game type:")).toBeInTheDocument();
    const groups = speedGroups();
    await userEvent.click(within(groups[0]).getByRole("button", { name: "all" }));
    await waitFor(() => {
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 3, undefined, ["daily"]);
    });
    // peak lookup falls back to peaks.all when the selected class has none
    await userEvent.click(within(groups[0]).getByRole("button", { name: "bullet" }));
    await waitFor(() => {
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 3, "bullet", ["daily"]);
    });
  });

  test("windowed rating with all time classes tolerates missing estimates", async () => {
    const windowTrend = ratingTrend({
      points: [{
        game_id: 2, start_utc: T0 + 86400e3, time_class: "rapid", color: "white", result: "draw",
        my_rating: null, opp_rating: null, accuracy: 70, plies: 30, running_elo: null,
      }],
      estimates: { all: { n: 1, score_pct: 50, ml_elo: null, ci95: null, final_running_elo: null } },
      peaks: {},
      accuracy_fit: { n: 0 },
    });
    h.ratingTrend.mockImplementation((_u: string, months: number) =>
      Promise.resolve(months === 3 ? ratingTrend() : windowTrend));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    const groups = speedGroups();
    await userEvent.click(within(groups[1]).getByRole("button", { name: "all" }));
    await waitFor(() => {
      expect(h.accuracyTrend).toHaveBeenCalledWith("alice", 0, undefined);
      expect(h.ratingTrend).toHaveBeenCalledWith("alice", 0, undefined, ["daily"]);
      expect(h.turningPoints).toHaveBeenCalledWith("alice", 0, undefined, 24);
      expect(h.progress).toHaveBeenCalledWith("alice", undefined);
      expect(h.cascades).toHaveBeenCalledWith("alice", 0, undefined);
      expect(h.ratingLeakage).toHaveBeenCalledWith("alice", 0, undefined);
      expect(h.book).toHaveBeenCalledWith("alice", 0, 5, undefined);
    });
    expect(await screen.findByText(/ML —/)).toBeInTheDocument();
  });

  test("headline tiles tolerate missing accuracy keys and sparse label counts", async () => {
    h.overview.mockResolvedValue(overview({
      accuracy: {} as Record<string, number>,
      lichess_accuracy: { white: 80 } as Record<string, number>,
      label_counts: { blunder: 2 },
    }));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("40.0")).toBeInTheDocument();
    expect(screen.getByText("0.0%")).toBeInTheDocument();
  });

  test("non-overview api failures degrade without crashing", async () => {
    h.openings.mockRejectedValue(new Error("x"));
    h.errors.mockRejectedValue(new Error("x"));
    h.skillAxes.mockRejectedValue(new Error("x"));
    h.openingCoach.mockRejectedValue(new Error("x"));
    h.platformRatings.mockRejectedValue(new Error("x"));
    h.ratingTrend.mockRejectedValue(new Error("x"));
    h.accuracyTrend.mockRejectedValue(new Error("x"));
    h.turningPoints.mockRejectedValue(new Error("x"));
    h.progress.mockRejectedValue(new Error("x"));
    h.cascades.mockRejectedValue(new Error("x"));
    h.ratingLeakage.mockRejectedValue(new Error("x"));
    h.book.mockRejectedValue(new Error("x"));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.queryByText("this week vs last")).not.toBeInTheDocument();
    expect(screen.getAllByText("no games in window").length).toBeGreaterThan(0);
    expect(screen.getByText("no errors in window")).toBeInTheDocument();
    expect(screen.getByText("no clock data")).toBeInTheDocument();
    expect(screen.getByText("no data")).toBeInTheDocument();
  });

  test("opening coach, book, leakage and turning point variants render every branch", async () => {
    h.openings.mockResolvedValue([
      repRow,
      { ...repRow, eco: "D00", name: "Low score line", score_pct: 40, lichess_accuracy: null, avg_deviation_ply: null },
      { ...repRow, eco: "E00", name: "Even line", score_pct: 50 },
    ]);
    h.openingCoach.mockResolvedValue({
      policy: "p", min_games: 5,
      lines: [
        {
          eco: "C50", name: "Italian Game", games: 6, wrong_games: 3, wrong_pct: 50,
          avg_first_error_ply: 8, repeat: openingCoach.lines[0].repeat,
        },
        {
          eco: "C60", name: "Ruy Lopez", games: 5, wrong_games: 1, wrong_pct: 20,
          avg_first_error_ply: null, repeat: null,
        },
      ],
    });
    const bookVariant = {
      policy: "p", horizon_ply: 10, min_games: 5,
      lines: [
        book.lines[0],
        {
          eco: "C20", name: "King's Pawn", color: "black", games: 8,
          compliance_pct: null, fixes: 0,
          moves: [{ ply: 1, san: "h4", kind: "fix", rec_san: "d4", follows: 2, played: 4, of: 6, all_of: 5, all_err: 4 }],
        },
        {
          eco: "C30", name: "King's Gambit", color: "white", games: 9,
          compliance_pct: 50, fixes: 2,
          moves: [{ ply: 3, san: "f4", kind: "fix", rec_san: "Nf3", follows: 3, played: 3, of: 5, all_of: 5, all_err: 3 }],
        },
      ],
    } as unknown as OpeningBook;
    h.book.mockResolvedValue(bookVariant);
    h.cascades.mockResolvedValue({
      policy: "p", after_error_rate: 22, after_clean_rate: null, ratio: null,
      error_moves: 30, clean_moves: 200,
    });
    h.ratingLeakage.mockResolvedValue({
      bands: [
        { band: "vs weaker", games: 10, score_pct: 55, expected_pct: 65, delta: -10 },
        { band: "even", games: 8, score_pct: 55, expected_pct: 50, delta: 5 },
        { band: "vs stronger", games: 6, score_pct: 50, expected_pct: 50, delta: 0 },
      ],
      rated_games: 24,
    });
    h.turningPoints.mockResolvedValue([
      turningPoint,
      {
        ...turningPoint, game_id: 100, ply: 15, san: "Nf3", kind: "missed_win", label: "mistake",
        wc_before: 0.9, wc_after: 0.5, wc_loss_pct: 40, eco: null, opening: null,
      },
    ]);
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("Low score line")).toBeInTheDocument();
    expect(screen.getByText("in book")).toBeInTheDocument();
    expect(screen.getByText("Ruy Lopez")).toBeInTheDocument();
    expect(screen.getByText("King's Pawn")).toBeInTheDocument();
    expect(screen.getByTitle(/across ALL your openings you play h4/)).toBeInTheDocument();
    expect(screen.getByText("1.h4→d4")).toBeInTheDocument();
    expect(screen.getByText("3.f4→Nf3")).toBeInTheDocument();
    expect(screen.getByTitle(/book compliance 0%/)).toBeInTheDocument();
    expect(screen.getByText("missed win")).toBeInTheDocument();
    expect(screen.getByText(/rapid · −40% win chance/)).toBeInTheDocument();
    expect(screen.getByText("+5")).toBeInTheDocument();
    expect(screen.getByText("vs stronger")).toBeInTheDocument();
    expect(screen.getByText(/vs —% after a clean move/)).toBeInTheDocument();
    expect(screen.getByText(/×— clustering/)).toBeInTheDocument();
  });

  test("opening coach renders plain names when onOpenOpening is not provided", async () => {
    render(
      <LangProvider>
        <DashboardPage user="alice" onOpen={vi.fn()} />
      </LangProvider>,
    );
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Italian Game" })).not.toBeInTheDocument();
  });

  test("repeat chip hover preview, dismissals, peek click and open-game with ply", async () => {
    const { onOpen } = renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    const chip = screen.getByTitle(/you played Ng5/);
    fireEvent.pointerEnter(chip);
    expect(screen.queryByText("click for details")).not.toBeInTheDocument();
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(await screen.findByText("click for details")).toBeInTheDocument();
    fireEvent.pointerLeave(chip);
    await waitFor(() => expect(screen.queryByText("click for details")).not.toBeInTheDocument());
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(await screen.findByText("click for details")).toBeInTheDocument();
    fireEvent.scroll(window);
    await waitFor(() => expect(screen.queryByText("click for details")).not.toBeInTheDocument());

    await userEvent.click(chip);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Open game" }));
    expect(onOpen).toHaveBeenCalledWith(55, 5);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  test("repeat peek without an example game hides Open game and closes with X", async () => {
    h.openingCoach.mockResolvedValue({
      policy: "p", min_games: 5,
      lines: [{
        eco: "C50", name: "Italian Game", games: 6, wrong_games: 3, wrong_pct: 50,
        avg_first_error_ply: 8,
        repeat: { ...openingCoach.lines[0].repeat, example_game_id: null },
      }],
    });
    const { onOpen } = renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    await userEvent.click(screen.getByTitle(/you played Ng5/));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Open game" })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("skill axes toggleSet selection updates chips and reset restores defaults", async () => {
    h.skillAxes.mockResolvedValue(skillAxes({
      axes: [
        ...skillAxes().axes,
        { key: "flat", name: "flat axis", hint: "flat hint", higher_better: false, avg: 50, best: 50, worst: 50, games: 20 },
      ],
    }));
    localStorage.setItem("chessstats.dash.axes", JSON.stringify(["tactics", "engine_vision"]));
    renderPage();
    await screen.findByText("20W 10D 12L · 59.5%");
    expect(screen.getByRole("button", { name: /reset view/i })).toBeInTheDocument();
    const flatChip = screen.getByRole("button", { name: "flat axis" });
    expect(flatChip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(flatChip);
    expect(flatChip).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(flatChip);
    expect(flatChip).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByRole("button", { name: /reset view/i }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /reset view/i })).not.toBeInTheDocument();
    });
  });

  test("charts render in a sized container and execute axis/tooltip formatters", async () => {
    const multiTrend: TrendPoint[] = [
      { ...trendPoints[0], start_utc: Date.UTC(2026, 0, 5, 12), source: "chesscom", posted_accuracy: 80, accuracy: 82 },
      { ...trendPoints[0], game_id: 2, start_utc: Date.UTC(2026, 0, 20, 12), source: "lichess", posted_accuracy: null, accuracy: 76 },
      { ...trendPoints[0], game_id: 3, start_utc: Date.UTC(2026, 1, 10, 12), source: "chesscom", posted_accuracy: 85, accuracy: 84 },
    ];
    const multiPoints = [
      { game_id: 1, start_utc: Date.UTC(2026, 0, 5, 12), time_class: "rapid", color: "white", result: "win" as const, my_rating: 1500, opp_rating: 1480, accuracy: 82, plies: 40, running_elo: 1490 },
      { game_id: 2, start_utc: Date.UTC(2026, 0, 20, 12), time_class: "rapid", color: "black", result: "draw" as const, my_rating: 1510, opp_rating: 1500, accuracy: 78, plies: 42, running_elo: 1500 },
      { game_id: 3, start_utc: Date.UTC(2026, 1, 10, 12), time_class: "rapid", color: "white", result: "loss" as const, my_rating: 1520, opp_rating: 1530, accuracy: 75, plies: 38, running_elo: 1495 },
    ];
    h.accuracyTrend.mockResolvedValue(multiTrend);
    h.ratingTrend.mockResolvedValue(ratingTrend({
      points: multiPoints,
      peaks: { rapid: { rating: 1600, start_utc: T0 }, blitz: { rating: 1700, start_utc: T0 } },
    }));
    h.turningPoints.mockResolvedValue([
      turningPoint,
      { ...turningPoint, game_id: 100, ply: 15, san: "Nf3", kind: "missed_win", eco: null, opening: null },
    ]);
    h.skillAxes.mockResolvedValue(skillAxes({
      axes: [
        ...skillAxes().axes,
        { key: "flat", name: "flat axis", hint: "flat hint", higher_better: false, avg: 50, best: 50, worst: 50, games: 20 },
      ],
      history: [
        { month: "2026-01", games: 5, tactics: 72, consistency: 68, conversion: 65, engine_vision: 55 },
        { month: "2026-02", games: 6, tactics: 75, consistency: 70, conversion: 66, engine_vision: 57 },
        { month: "2026-03", games: 4, tactics: 78, consistency: 72, conversion: 68, engine_vision: 60 },
      ] as unknown as SkillAxes["history"],
    }));

    const cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 300 });
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      renderPage();
      await screen.findByText("20W 10D 12L · 59.5%");
      await waitFor(() => expect(document.querySelector("svg.recharts-surface")).toBeTruthy());
      for (const wrapper of document.querySelectorAll(".recharts-wrapper")) {
        fireEvent.mouseMove(wrapper, { clientX: 120, clientY: 120 });
      }
      expect(document.body.textContent).toContain("Jan");
    } finally {
      vi.unstubAllGlobals();
      if (cw) Object.defineProperty(HTMLElement.prototype, "clientWidth", cw);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      if (ch) Object.defineProperty(HTMLElement.prototype, "clientHeight", ch);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    }
  });
});
