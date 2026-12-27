// @vitest-environment jsdom
// Locks CoachPage: pending/empty render, mount rejections are absorbed,
// generated report + window selection with exact api args, error surfaced
// on generation failure, latest report with blunders opening games, and
// past-report selection including the back-to-latest flow.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { Blunder, HistoryItem, Report } from "@/lib/api";

const h = vi.hoisted(() => ({
  reportLatest: vi.fn(),
  reportHistory: vi.fn(),
  reportGenerate: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      reportLatest: h.reportLatest,
      reportHistory: h.reportHistory,
      reportGenerate: h.reportGenerate,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { CoachPage } from "@/pages/CoachPage";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";

const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

const blunder: Blunder = {
  game: 12,
  ply: 35,
  san: "Qh5",
  label: "blunder",
  wc_loss_pct: 42,
  engine_best_san: "Nf6",
};

function report(over: Partial<Report> = {}): Report {
  return {
    id: 2,
    period_start_utc: at("2026-12-01"),
    period_end_utc: at("2026-12-20"),
    model: "chat-model-x",
    title: "Latest report",
    report_md: "## Latest\nLatest prose about your form.",
    created_utc: at("2026-12-20"),
    top_blunders: [blunder],
    ...over,
  };
}

function history(over: Partial<HistoryItem> = {}): HistoryItem {
  return {
    id: 2,
    period_start_utc: at("2026-12-01"),
    period_end_utc: at("2026-12-15"),
    model: "chat-model-x",
    title: "Mid December",
    created_utc: at("2026-12-15"),
    games: 40,
    win_rate: 55,
    rating: 1510,
    accuracy: 81.2,
    blunders: 9,
    focus: "middlegame tactics",
    report_md: "Mid December prose.",
    top_blunders: [blunder],
    ...over,
  };
}

const olderHistory = history({
  id: 1,
  period_start_utc: at("2026-11-01"),
  period_end_utc: at("2026-12-01"),
  title: "Early December",
  created_utc: at("2026-12-01"),
  win_rate: 48,
  blunders: 14,
  focus: "stop hanging knights",
  report_md: "Older prose.",
  top_blunders: [],
});

const latestHistory = history();

function renderPage(onOpen = vi.fn()) {
  render(
    <LangProvider>
      <CoachPage user="alice" onOpen={onOpen} />
    </LangProvider>,
  );
  return { onOpen };
}

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(h)) fn.mockReset();
  h.reportLatest.mockResolvedValue(null);
  h.reportHistory.mockResolvedValue([]);
  h.reportGenerate.mockResolvedValue(report());
});

describe("CoachPage", () => {
  test("renders the heading and empty state while report requests are pending", () => {
    h.reportLatest.mockReturnValue(new Promise(() => {}));
    h.reportHistory.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Coach — your last 30 days")).toBeInTheDocument();
    expect(screen.getByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    )).toBeInTheDocument();
    expect(screen.queryByText(/^Error/)).not.toBeInTheDocument();
  });

  test("mount rejections are absorbed: no crash, still shows the empty state", async () => {
    h.reportLatest.mockRejectedValue(new Error("latest down"));
    h.reportHistory.mockRejectedValue(new Error("history down"));
    renderPage();
    await waitFor(() => {
      expect(h.reportLatest).toHaveBeenCalledWith("alice");
      expect(h.reportHistory).toHaveBeenCalledWith("alice");
    });
    expect(screen.getByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    )).toBeInTheDocument();
    expect(screen.queryByText(/latest down|history down/)).not.toBeInTheDocument();
  });

  test("renders the latest report, worst moves, and opens the game / moment", async () => {
    const user = userEvent.setup();
    h.reportLatest.mockResolvedValue(report());
    const { onOpen } = renderPage();

    expect(await screen.findByText("Latest report")).toBeInTheDocument();
    expect(screen.getByText("Latest prose about your form.")).toBeInTheDocument();
    expect(screen.getByText("period 01/12/2026 → 20/12/2026")).toBeInTheDocument();
    expect(screen.getByText(/chat-model-x ·/)).toBeInTheDocument();
    expect(screen.getByText("worst moves in this window")).toBeInTheDocument();
    expect(screen.getByText("Qh5")).toBeInTheDocument();
    expect(screen.getByText(/blunder · -42%/)).toBeInTheDocument();
    expect(screen.getByText(/engine best:\s*Nf6/)).toBeInTheDocument();
    // button label reflects that a report already exists
    expect(screen.getByRole("button", { name: /regenerate/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "view game" }));
    expect(onOpen).toHaveBeenCalledWith(12);
    await user.click(screen.getByRole("button", { name: "analyze moment" }));
    expect(onOpen).toHaveBeenCalledWith(12, 35);
  });

  test("changing the window and generating requests that window and refreshes history", async () => {
    const user = userEvent.setup();
    const gen = Promise.withResolvers<Report>();
    h.reportGenerate.mockReturnValue(gen.promise);
    h.reportHistory
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([latestHistory]);
    renderPage();
    await screen.findByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    );

    await user.click(screen.getByRole("button", { name: "7d" }));
    await user.click(screen.getByRole("button", { name: "Generate report" }));

    expect(await screen.findByRole("button", { name: "analyzing…" })).toBeDisabled();
    expect(h.reportGenerate).toHaveBeenCalledWith("alice", 7);

    await act(async () => {
      gen.resolve(report({ title: "Fresh report", report_md: "Fresh prose." }));
    });
    expect(await screen.findByText("Fresh report")).toBeInTheDocument();
    expect(screen.getByText("Fresh prose.")).toBeInTheDocument();
    await waitFor(() => expect(h.reportHistory).toHaveBeenCalledTimes(2));
    // history now renders the past-report picker
    expect(screen.getByText("past reports")).toBeInTheDocument();
  });

  test("generation failure surfaces the error message and re-enables the button", async () => {
    const user = userEvent.setup();
    h.reportGenerate.mockRejectedValue(new Error("model down"));
    renderPage();
    await screen.findByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    );

    await user.click(screen.getByRole("button", { name: "Generate report" }));
    expect(await screen.findByText("model down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate report" })).toBeEnabled();
    expect(screen.queryByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    )).not.toBeInTheDocument();
  });

  test("selecting a past report shows its markdown/focus/blunders and 'latest' returns to the newest", async () => {
    const user = userEvent.setup();
    h.reportLatest.mockResolvedValue(report());
    h.reportHistory.mockResolvedValue([latestHistory, olderHistory]);
    renderPage();

    expect(await screen.findByText("Latest report")).toBeInTheDocument();
    expect(screen.getByText("progress")).toBeInTheDocument();
    expect(screen.getByText("past reports")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /15\/12\/2026.*55%/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /01\/12\/2026.*48%/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /01\/12\/2026.*48%/ }));
    expect(screen.getByText("Early December")).toBeInTheDocument();
    expect(screen.getByText("Older prose.")).toBeInTheDocument();
    expect(screen.getByText(/stop hanging knights/)).toBeInTheDocument();
    expect(screen.getByText("period 01/11/2026 → 01/12/2026")).toBeInTheDocument();
    // older report has no blunders: worst-moves card is gone
    expect(screen.queryByText("worst moves in this window")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "latest" }));
    expect(screen.getByText("Latest report")).toBeInTheDocument();
    expect(screen.getByText("Latest prose about your form.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "latest" })).not.toBeInTheDocument();
  });

  test("report generation surfaces in the activity dock with the coach tab target", async () => {
    const user = userEvent.setup();
    const gen = Promise.withResolvers<Report>();
    h.reportGenerate.mockReturnValue(gen.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <CoachPage user="alice" onOpen={vi.fn()} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByText(
      "no report yet — pick a window and generate. Takes about a minute.",
    );
    await user.click(screen.getByRole("button", { name: "Generate report" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("coach is writing the report…");
    await user.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "coach" });

    await act(async () => { gen.resolve(report()); });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("coach report ready");
    await user.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "coach" });
  });
});
