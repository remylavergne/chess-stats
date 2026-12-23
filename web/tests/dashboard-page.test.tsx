// @vitest-environment jsdom
// Regression tests for DashboardPage: loading/error/empty states, fixtures
// rendering, time-class/window filters, reset view and opening/game clicks.
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
  render(
    <LangProvider>
      <DashboardPage user={user} onOpen={onOpen} onOpenOpening={onOpenOpening} />
    </LangProvider>,
  );
  return { onOpen, onOpenOpening };
}

function speedGroups() {
  return screen.getAllByRole("group").filter((g) =>
    ["all", "bullet", "blitz", "rapid"].every((n) => within(g).queryByRole("button", { name: n })));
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
});
