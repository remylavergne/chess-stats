// @vitest-environment jsdom
// Locks HabitsPage (Patterns): loading/error/empty states, summary tiles and
// cluster cards, sort control, sample thumbnails opening a game, the
// cluster → drill queue bridge, re-fit polling, and the pattern report
// generate/regenerate flows with exact api arguments.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  HabitCluster, PatternsOverview, PatternReport, PatternsSummary,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  patterns: vi.fn(),
  patternReport: vi.fn(),
  patternReportGenerate: vi.fn(),
  habitFit: vi.fn(),
  job: vi.fn(),
  drillsFocus: vi.fn(),
  activityActive: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      patterns: h.patterns,
      patternReport: h.patternReport,
      patternReportGenerate: h.patternReportGenerate,
      habitFit: h.habitFit,
      job: h.job,
      drillsFocus: h.drillsFocus,
      activityActive: h.activityActive,
    },
  };
});

// the real chessground board is irrelevant to the page logic under test
vi.mock("@/components/Board", () => ({
  Board: (props: { fen: string }) => (
    <div data-testid="mini-board" data-fen={props.fen} />
  ),
}));

import { LangProvider } from "@/lib/i18n";
import { HabitsPage } from "@/pages/HabitsPage";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

function summary(over: Partial<PatternsSummary> = {}): PatternsSummary {
  return {
    fit_utc: at("2026-12-10"),
    latest_game_utc: at("2026-12-09"),
    missing_games: 0,
    moves: 1000,
    big: 80,
    big_rate: 8,
    accuracy: 82.5,
    damage: 1234,
    types: 2,
    positions: 420,
    clustered_moves: 640,
    embed_url_set: true,
    embed_error: null,
    ...over,
  };
}

function cluster(over: Partial<HabitCluster> = {}): HabitCluster {
  return {
    cluster_id: 1,
    k: 1,
    positions: 100,
    moves: 150,
    big: 25,
    big_rate: 12.5,
    accuracy: 78.4,
    damage: 200,
    labels: { blunder: 4, mistake: 6, good: 10 },
    tagline: "Piece hanging in the middlegame",
    samples: [
      { fen: START_FEN, san: "Qxe5", label: "blunder", game_id: 42, my_game_no: 7, ply: 31 },
    ],
    ...over,
  };
}

const secondCluster = cluster({
  cluster_id: 2,
  positions: 20,
  moves: 30,
  big: 5,
  big_rate: 20,
  accuracy: null,
  damage: 50,
  labels: { inaccuracy: 2 },
  tagline: "Quiet endgame slips",
  samples: [],
});

function overview(over: Partial<PatternsOverview> = {}): PatternsOverview {
  return {
    clusters: [cluster(), secondCluster],
    summary: summary(),
    ...over,
  };
}

function report(over: Partial<PatternReport> = {}): PatternReport {
  return {
    player_id: 1,
    model: "gpt-test",
    title: "Your habits",
    body_md: "**Bold** finding about your middlegame.",
    fit_utc: at("2026-12-10"),
    updated_utc: at("2026-12-11"),
    stale: false,
    ...over,
  };
}

function renderPage(onOpen = vi.fn(), onGoDrills = vi.fn()) {
  render(
    <LangProvider>
      <HabitsPage user="alice" onOpen={onOpen} onGoDrills={onGoDrills} />
    </LangProvider>,
  );
  return { onOpen, onGoDrills };
}

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(h)) fn.mockReset();
  h.patterns.mockResolvedValue(overview());
  h.patternReport.mockResolvedValue(null);
  h.patternReportGenerate.mockResolvedValue(report());
  h.habitFit.mockResolvedValue({ job_id: 9, status: "queued" });
  h.job.mockResolvedValue({ job_id: 9, status: "complete", error: null });
  h.drillsFocus.mockResolvedValue({ boosted: 3, skipped: 1 });
  h.activityActive.mockResolvedValue({ moments: [], jobs: [], recent: [] });
});

describe("HabitsPage", () => {
  test("shows a loading state until patterns resolve", async () => {
    h.patterns.mockReturnValue(new Promise(() => {}));
    h.patternReport.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Patterns — where your mistakes live")).toBeInTheDocument();
    expect(screen.getByText("loading patterns…")).toBeInTheDocument();
    expect(screen.queryByText("situation types")).not.toBeInTheDocument();
  });

  test("surfaces a patterns API rejection without crashing", async () => {
    h.patterns.mockRejectedValue(new Error("boom"));
    renderPage();
    expect(await screen.findByText("Error: boom")).toBeInTheDocument();
    expect(screen.queryByText("loading patterns…")).not.toBeInTheDocument();
    expect(screen.getByText("Patterns — where your mistakes live")).toBeInTheDocument();
  });

  test("empty state explains there are no clusters and no refit without embeddings", async () => {
    h.patterns.mockResolvedValue({
      clusters: [],
      summary: summary({
        types: 0, positions: 0, clustered_moves: 0, missing_games: 0,
        embed_url_set: false, fit_utc: null,
      }),
    });
    renderPage();
    expect(await screen.findByText(
      "no pattern clusters yet — analyze your games and run the grouping.",
    )).toBeInTheDocument();
    expect(screen.getByText(
      "Embeddings are disabled in Settings — patterns cannot be re-fitted.",
    )).toBeInTheDocument();
    expect(screen.queryByText("Generate deep analysis")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run grouping" })).not.toBeInTheDocument();
  });

  test("renders summary tiles, cluster cards sorted by damage, and opens a sample game", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderPage();

    expect(await screen.findByText("Piece hanging in the middlegame")).toBeInTheDocument();
    expect(h.patterns).toHaveBeenCalledWith("alice");
    expect(h.patternReport).toHaveBeenCalledWith("alice");

    // KPI tiles
    expect(screen.getByText("situation types")).toBeInTheDocument();
    expect(screen.getByText("error rate — your moves")).toBeInTheDocument();
    expect(screen.getByText("8.0%")).toBeInTheDocument();
    expect(screen.getByText("640 of 1,000 of your moves in clusters")).toBeInTheDocument();

    // default sort is damage: cluster 1 (200) above cluster 2 (50)
    const first = screen.getByText("Piece hanging in the middlegame");
    const second = screen.getByText("Quiet endgame slips");
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(screen.getByText("100 positions · 150 of your moves")).toBeInTheDocument();
    expect(screen.getByText("25 big errors — 12.5% here vs 8.0% overall")).toBeInTheDocument();
    expect(screen.getByText("78.4% accuracy")).toBeInTheDocument();
    expect(screen.getByText("game 7 · move 16")).toBeInTheDocument();

    // sample thumbnail opens the game at its ply
    await user.click(screen.getByTitle("open game 7"));
    expect(onOpen).toHaveBeenCalledWith(42, 31);

    // sorting by error rate puts cluster 2 (20%) first
    await user.click(screen.getByRole("button", { name: "by error rate" }));
    expect(
      second.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("Drill this pattern queues the cluster's samples and opens drills", async () => {
    const user = userEvent.setup();
    const { onGoDrills } = renderPage();
    await screen.findByText("Piece hanging in the middlegame");

    await user.click(screen.getByRole("button", { name: "Drill this pattern" }));
    expect(h.drillsFocus).toHaveBeenCalledWith("alice", [{ game_id: 42, ply: 31 }]);
    expect(await screen.findByText("3 positions in your drill queue")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /open drills/ }));
    expect(onGoDrills).toHaveBeenCalledTimes(1);
  });

  test("shows a message when queueing for drills fails", async () => {
    const user = userEvent.setup();
    h.drillsFocus.mockRejectedValue(new Error("nope"));
    renderPage();
    await screen.findByText("Piece hanging in the middlegame");
    await user.click(screen.getByRole("button", { name: "Drill this pattern" }));
    expect(await screen.findByText("could not queue for drills — try again")).toBeInTheDocument();
  });

  test("re-fits patterns across the coverage banner and reloads data on completion", async () => {
    const user = userEvent.setup();
    const stale = overview({
      summary: summary({ missing_games: 3, types: 2, embed_url_set: true }),
    });
    const fresh = overview({
      summary: summary({ missing_games: 0, types: 2, embed_url_set: true }),
    });
    h.patterns.mockResolvedValueOnce(stale).mockResolvedValue(fresh);
    renderPage();

    expect(await screen.findByText(
      "3 games played since the last grouping are not included.",
    )).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Re-fit now" }));

    expect(h.habitFit).toHaveBeenCalledWith("alice");
    await waitFor(() => expect(h.job).toHaveBeenCalledWith(9));
    await waitFor(() => expect(h.patterns).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(
      screen.queryByText("3 games played since the last grouping are not included."),
    ).not.toBeInTheDocument());
    expect(screen.getByText(/up to date/)).toBeInTheDocument();
    expect(h.patternReport).toHaveBeenCalledTimes(2);
  });

  test("surfaces a failed re-fit job error from the server", async () => {
    const user = userEvent.setup();
    h.patterns.mockResolvedValue({
      clusters: [cluster()],
      summary: summary({ missing_games: 1, embed_url_set: true }),
    });
    h.job.mockResolvedValue({ job_id: 9, status: "failed", error: "embeddings down" });
    renderPage();

    expect(await screen.findByText(
      "1 game played since the last grouping is not included.",
    )).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Re-fit now" }));
    expect(await screen.findByText("embeddings down")).toBeInTheDocument();
    expect(h.patterns).toHaveBeenCalledTimes(1);
  });

  test("generates and regenerates the pattern report with exact api args", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Piece hanging in the middlegame");

    await user.click(screen.getByRole("button", { name: "Generate deep analysis" }));
    expect(h.patternReportGenerate).toHaveBeenCalledWith("alice", false);
    expect(await screen.findByText("Your habits")).toBeInTheDocument();
    expect(screen.getByText("Bold").tagName).toBe("STRONG");
    expect(screen.getByText(/finding about your middlegame\./)).toBeInTheDocument();
    expect(screen.getByText(/gpt-test ·/)).toBeInTheDocument();

    h.patternReportGenerate.mockResolvedValueOnce(
      report({ body_md: "Fresh diagnosis.", title: "New habits" }),
    );
    await user.click(screen.getByRole("button", { name: /redo/i }));
    expect(h.patternReportGenerate).toHaveBeenLastCalledWith("alice", true);
    expect(await screen.findByText("Fresh diagnosis.")).toBeInTheDocument();
    expect(screen.getByText("New habits")).toBeInTheDocument();
  });

  test("shows an error if pattern report generation fails", async () => {
    const user = userEvent.setup();
    h.patternReportGenerate.mockRejectedValue(new Error("report down"));
    renderPage();
    await screen.findByText("Piece hanging in the middlegame");
    await user.click(screen.getByRole("button", { name: "Generate deep analysis" }));
    expect(await screen.findByText("Error: report down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate deep analysis" })).toBeEnabled();
  });

  test("pattern report generation surfaces in the activity dock with the patterns tab target", async () => {
    const user = userEvent.setup();
    const gen = Promise.withResolvers<PatternReport>();
    h.patternReportGenerate.mockReturnValue(gen.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <HabitsPage user="alice" onOpen={vi.fn()} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByText("Piece hanging in the middlegame");
    await user.click(screen.getByRole("button", { name: "Generate deep analysis" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("analyzing patterns…");
    await user.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "patterns" });

    await act(async () => { gen.resolve(report()); await Promise.resolve(); });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("patterns report ready");
    await user.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "patterns" });
  });

  test("re-fit surfaces the habit_fit job in the activity dock via poke", async () => {
    const user = userEvent.setup();
    h.patterns.mockResolvedValue(overview({
      summary: summary({ types: 2, missing_games: 3, embed_url_set: true }),
    }));
    h.activityActive
      .mockResolvedValueOnce({ moments: [], jobs: [], recent: [] })
      .mockResolvedValue({
        moments: [],
        jobs: [{
          kind: "habit_fit", job_id: 9, status: "running",
          params: { account: "alice" }, cursor: {}, started_utc: 1,
        }],
        recent: [],
      });
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <HabitsPage user="alice" onOpen={vi.fn()} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByText("Piece hanging in the middlegame");
    expect(screen.queryByTestId("activity-job-9")).toBeNull();
    // the stale banner with the Re-fit button is visible
    await screen.findByText("3 games played since the last grouping are not included.");
    expect(screen.getByRole("button", { name: "Re-fit now" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Re-fit now" }));
    const chip = await screen.findByTestId("activity-job-9");
    expect(chip).toHaveTextContent("fitting habits…");
    await user.click(within(chip).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "patterns" });
  });
});
