// @vitest-environment jsdom
// Regression tests for DeepAnalysisPage: loading/error/empty states, fixture
// rendering, time-class/window filters and opening a game from list rows.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { DeepAnalysis, Overview, RepRow, TurningPoint } from "@/lib/api";
import { DeepAnalysisPage } from "@/pages/DeepAnalysisPage";
import { LangProvider } from "@/lib/i18n";

const h = vi.hoisted(() => ({
  deepAnalysis: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

const T0 = Date.UTC(2026, 0, 15, 12);
const DAY = 86_400_000;

const overview: Overview = {
  account: "alice", policy: "p",
  games: 2, wins: 1, draws: 1, losses: 0, score_pct: 75,
  accuracy: { white: 82, black: 80 }, plies: { white: 20, black: 20 },
  lichess_accuracy: { white: 80, black: 78 },
  big_errors_per_game: 1, label_counts: { best: 20, blunder: 2 },
};

const repRow: RepRow = {
  eco: "C42", name: "Petrov Defense", games: 10, as_white: 6, as_black: 4,
  wins: 5, draws: 3, losses: 2, score_pct: 63, accuracy: 80,
  lichess_accuracy: 78, avg_wc_loss: 0.04, errors_per_game: 1.2,
  avg_deviation_ply: 8,
};

const turningPoint: TurningPoint = {
  game_id: 33, start_utc: T0, time_class: "rapid", result: "win", color: "white",
  ply: 23, san: "Qh5", piece: "Q", label: "blunder", kind: "blunder",
  wc_before: 0.7, wc_after: 0.45, wc_loss_pct: 25, sac: false,
  eco: "C30", opening: "King's Gambit", move_no: 12,
};

const analysis = (o: Partial<DeepAnalysis> = {}): DeepAnalysis => ({
  account: "alice", policy: "p",
  window: { months: 0, time_class: null },
  material: {
    policy: "p", games: 2, plies: 40,
    by_phase: [
      { phase: "opening", plies: 10, avg_balance: 0.5, ahead_pct: 60, down_pct: 40 },
      { phase: "middlegame", plies: 20, avg_balance: 0.2, ahead_pct: 55, down_pct: 45 },
      { phase: "endgame", plies: 10, avg_balance: -0.1, ahead_pct: 45, down_pct: 55 },
    ],
    avg_closing_balance: 1.5, material_losses: 3,
    worst_drops: [{
      game_id: 11, ply: 9, move_no: 5, san: "Nxe4",
      phase: "opening", drop: 1.2, label: "blunder",
    }],
  },
  eval_curve: {
    policy: "p", games: 2, plies: 40,
    avg_wc: 0.61, volatility: 0.123, big_swings: 4, big_swings_per_game: 2,
    clear_pct: 56, balanced_pct: 30,
    chokes: 1, chokes_per_loss: 0.5, comebacks: 2, comebacks_per_win: 1,
  },
  alternatives: {
    policy: "p", moves: 40, engine_top_rate: 72.5, forced_pct: 10,
    alt_gap_avg_cp: 35,
    label_counts: { best: 20, inaccuracy: 3, blunder: 2 },
    error_cost: { blunder: { count: 2, avg_wc_loss: 0.15 } },
    worst_errors: [{
      game_id: 22, ply: 15, move_no: 8, label: "blunder",
      played_san: "Nf3", wc_loss: 0.15,
      engine_best: { engine_best_san: "d4" },
    }],
  },
  form: {
    anchor: T0,
    windows: [
      { days: 30, from_utc: T0 - 30 * DAY, to_utc: T0, games: 5, analyzed_games: 5, plies: 200, accuracy: 80, errors_per_game: 1.5, score_pct: 60 },
      { days: 90, from_utc: T0 - 90 * DAY, to_utc: T0, games: 12, analyzed_games: 12, plies: 480, accuracy: 79, errors_per_game: 1.7, score_pct: 58 },
      { days: 180, from_utc: T0 - 180 * DAY, to_utc: T0, games: 24, analyzed_games: 24, plies: 960, accuracy: 78, errors_per_game: 1.8, score_pct: 57 },
    ],
    trend: { games: 10, slope_per_30d: 0.5, direction: "improving" },
  },
  context: {
    overview,
    turning_points: [turningPoint],
    error_shape: {
      by_phase: [
        { phase: "opening", label: "blunder", n: 2 },
        { phase: "middlegame", label: "mistake", n: 5 },
      ],
      by_clock: [],
    },
    top_openings: [repRow],
  },
  ...o,
});

const emptyAnalysis = (): DeepAnalysis => analysis({
  material: {
    ...analysis().material,
    games: 0, plies: 0,
    by_phase: [], worst_drops: [], avg_closing_balance: null,
    material_losses: 0,
  },
  context: {
    ...analysis().context,
    turning_points: [],
    top_openings: [],
    error_shape: { by_phase: [], by_clock: [] },
  },
});

function renderPage(onOpen = vi.fn(), user = "alice") {
  render(
    <LangProvider>
      <DeepAnalysisPage user={user} onOpen={onOpen} />
    </LangProvider>,
  );
  return { onOpen };
}

beforeEach(() => {
  h.deepAnalysis.mockReset();
  h.deepAnalysis.mockResolvedValue(analysis());
});

describe("DeepAnalysisPage", () => {
  test("shows loading state then renders the analysis", async () => {
    const pending = Promise.withResolvers<DeepAnalysis>();
    h.deepAnalysis.mockReturnValue(pending.promise);

    renderPage();

    expect(h.deepAnalysis).toHaveBeenCalledWith("alice", 0, undefined);
    expect(screen.getByRole("heading", { level: 1, name: "Deep analysis" })).toBeInTheDocument();
    expect(screen.getByText("…")).toBeInTheDocument();
    expect(screen.queryByText("avg win chance")).not.toBeInTheDocument();

    await act(async () => { pending.resolve(analysis()); });

    expect(await screen.findByText("2 games · 40 plies")).toBeInTheDocument();
    expect(screen.queryByText("…")).not.toBeInTheDocument();
    expect(screen.getByText("avg win chance")).toBeInTheDocument();
  });

  test("api rejection surfaces the error message without crashing", async () => {
    h.deepAnalysis.mockRejectedValue(new Error("deep down"));

    renderPage();

    expect(await screen.findByText("Error: deep down")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Deep analysis" })).toBeInTheDocument();
    expect(screen.queryByText("…")).not.toBeInTheDocument();
    expect(screen.queryByText("avg win chance")).not.toBeInTheDocument();
  });

  test("empty data shows the no-games message", async () => {
    h.deepAnalysis.mockResolvedValue(emptyAnalysis());

    renderPage();

    expect(await screen.findByText("no games in this window")).toBeInTheDocument();
    expect(screen.getByText("0 games · 0 plies")).toBeInTheDocument();
    expect(screen.queryByText("avg win chance")).not.toBeInTheDocument();
    expect(screen.queryByText("material by phase")).not.toBeInTheDocument();
  });

  test("happy path renders summary tiles, worst moves, decisive moments and top openings", async () => {
    renderPage();

    expect(await screen.findByText("2 games · 40 plies")).toBeInTheDocument();
    expect(screen.getByText("61 %")).toBeInTheDocument();
    expect(screen.getByText("pawns ahead on average")).toBeInTheDocument();
    expect(screen.getByText("+1.50")).toBeInTheDocument();
    expect(screen.getByText("forced 10.0 %")).toBeInTheDocument();
    expect(screen.getByText("↗ improving")).toBeInTheDocument();
    expect(screen.getByText("0.50 pts / 30 days")).toBeInTheDocument();
    expect(screen.getByText("move 5 Nxe4")).toBeInTheDocument();
    expect(screen.getByText("Nf3")).toBeInTheDocument();
    expect(screen.getByText("engine: d4")).toBeInTheDocument();
    expect(screen.getByText("Qh5")).toBeInTheDocument();
    expect(screen.getByText("Petrov Defense")).toBeInTheDocument();
    expect(screen.getByText("C42")).toBeInTheDocument();
    expect(screen.getByText("10 games")).toBeInTheDocument();
    expect(screen.getByText("63 %")).toBeInTheDocument();
    expect(screen.getByText("acc 80.0")).toBeInTheDocument();
  });

  test("time-class filter refetches with time_class and all passes undefined", async () => {
    renderPage();
    await screen.findByText("2 games · 40 plies");

    const speed = screen.getAllByRole("group").find((g) =>
      ["all", "bullet", "blitz", "rapid"].every((n) => within(g).queryByRole("button", { name: n })));
    expect(speed).toBeDefined();

    await userEvent.click(within(speed!).getByRole("button", { name: "blitz" }));
    await waitFor(() => {
      expect(h.deepAnalysis).toHaveBeenLastCalledWith("alice", 0, "blitz");
    });

    await userEvent.click(within(speed!).getByRole("button", { name: "all" }));
    await waitFor(() => {
      expect(h.deepAnalysis).toHaveBeenLastCalledWith("alice", 0, undefined);
    });
  });

  test("time-window filter refetches with months and keeps time class", async () => {
    renderPage();
    await screen.findByText("2 games · 40 plies");

    const speed = screen.getAllByRole("group").find((g) =>
      ["all", "bullet", "blitz", "rapid"].every((n) => within(g).queryByRole("button", { name: n })));
    await userEvent.click(within(speed!).getByRole("button", { name: "blitz" }));
    await waitFor(() => {
      expect(h.deepAnalysis).toHaveBeenLastCalledWith("alice", 0, "blitz");
    });

    const window = screen.getByRole("group", { name: "window" });
    await userEvent.click(within(window).getByRole("button", { name: "6m" }));
    await waitFor(() => {
      expect(h.deepAnalysis).toHaveBeenLastCalledWith("alice", 6, "blitz");
    });
  });

  test("clicking worst drops, worst errors and decisive moments opens the game", async () => {
    const { onOpen } = renderPage();
    await screen.findByText("2 games · 40 plies");

    await userEvent.click(screen.getByText("move 5 Nxe4").closest("button")!);
    expect(onOpen).toHaveBeenCalledWith(11);

    await userEvent.click(screen.getByText("Nf3").closest("button")!);
    expect(onOpen).toHaveBeenCalledWith(22);

    await userEvent.click(screen.getByText("Qh5").closest("button")!);
    expect(onOpen).toHaveBeenCalledWith(33);
  });
});
