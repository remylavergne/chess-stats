// @vitest-environment jsdom
// Regression tests for the subject-check dialog flow: launching/tracking a
// new check, reusing an in-flight/complete job, stop/re-check/retry, errors,
// report loading via api.subjectReport and verdict/report rendering.
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ApiModule } from "./helpers/api";
import type { SubjectCheckStart, SubjectReport } from "@/lib/api";
import type { ActiveSubjectCheck } from "@/lib/subjectCheck";

const h = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  state: null as ActiveSubjectCheck | null,
  subjectCheck: vi.fn(),
  subjectReport: vi.fn(),
  track: vi.fn(),
  ack: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      subjectCheck: h.subjectCheck,
      subjectReport: h.subjectReport,
    },
  };
});

vi.mock("@/lib/subjectCheck", async () => {
  // dynamic import required: vi.mock factories are hoisted above static imports
  const React = await import("react");
  return {
    useSubjectCheck: () => React.useSyncExternalStore(
      (cb: () => void) => {
        h.listeners.add(cb);
        return () => { h.listeners.delete(cb); };
      },
      () => h.state,
    ),
    getSubjectCheck: () => h.state,
    trackSubjectCheck: h.track,
    acknowledgeSubjectCheck: h.ack,
    cancelSubjectCheck: h.cancel,
  };
});

import { LangProvider } from "@/lib/i18n";
import { SubjectCheckPanel } from "@/components/viewer/SubjectCheckPanel";

type PanelProps = ComponentProps<typeof SubjectCheckPanel>;

const setStore = (state: ActiveSubjectCheck | null) => {
  act(() => {
    h.state = state;
    for (const cb of [...h.listeners]) cb();
  });
};

const running = (over: Partial<ActiveSubjectCheck> = {}): ActiveSubjectCheck => ({
  jobId: 42, source: "chesscom", username: "Alice", rating: 1800, limit: 10,
  status: "running", cursor: { fetched: 7, analyzed: 2 }, error: null, ready: false,
  ...over,
});

const REPORT: SubjectReport = {
  source: "chesscom", username: "Alice", policy: "test-policy",
  rating: 1800, requested: 10,
  games_found: 12, games_analyzed: 10,
  decisions: 400, min_decisions: 100, enough_data: true,
  flagged: 1, expected_by_chance: 0.4,
  flag_rate: 0.05, base_rate: 0.02, judged_slots: 100,
  verdict: "watch",
  band: { center: 1800, width: 100, slots: 50 },
  pooled: null,
  standout_cut: { acc: 90, perfect: 0.25 },
  standouts: [{ game_id: 5, midgame_acc: 92, perfect_rate: 0.3 }],
  consistency: { stddev_acc: 4.2, games: 10, min_acc: 70, max_acc: 88 },
  caveats: [],
  per_game: [
    {
      game_id: 5, color: "white", time_class: "blitz",
      start_utc: new Date(2025, 0, 2, 12).getTime(), rating: 1800,
      qual_moves: 30, analyzed: true, level: "watch", points: 2.5,
      signals: [
        { key: "midgame_accuracy", verdict: "mild", value: 88, percentile: 96 },
        { key: "perfect_rate", verdict: "normal", value: 0.24, percentile: 80 },
        { key: "flat_clock", verdict: "strong", value: 0.9 },
      ],
      midgame_acc: 92, perfect_rate: 0.3,
    },
    {
      game_id: 6, color: "black", time_class: "rapid",
      start_utc: null, rating: 1780,
      qual_moves: 0, analyzed: false, level: null, points: null,
      signals: [], midgame_acc: null, perfect_rate: null,
    },
  ],
};

function renderPanel(over: Partial<PanelProps> = {}) {
  const onOpenGame = vi.fn();
  const onClose = vi.fn();
  const props: PanelProps = {
    source: "chesscom", username: "Alice", rating: 1800, limit: 10,
    onOpenGame, onClose, ...over,
  };
  const view = render(
    <LangProvider>
      <SubjectCheckPanel {...props} />
    </LangProvider>,
  );
  return { ...view, onOpenGame, onClose };
}

beforeEach(() => {
  h.subjectCheck.mockReset();
  h.subjectReport.mockReset();
  h.track.mockReset();
  h.ack.mockReset();
  h.cancel.mockReset();
  h.listeners.clear();
  h.state = null;
  h.subjectCheck.mockResolvedValue({ job_id: 42, status: "queued" });
  h.subjectReport.mockResolvedValue(REPORT);
  h.cancel.mockResolvedValue({ job_id: 42, status: "running", cancel_requested: true });
});

describe("SubjectCheckPanel", () => {
  test("launches a new check, shows progress, then tracks the returned job", async () => {
    const deferred = Promise.withResolvers<SubjectCheckStart>();
    h.subjectCheck.mockReturnValue(deferred.promise);
    const { container } = renderPanel();

    expect(screen.getByRole("heading", { name: /Subject check — Alice/ })).toBeInTheDocument();
    expect(container.textContent).toContain("1800");
    expect(screen.getByText(
      "Checking Alice — fetching their last 10 games…",
    )).toBeInTheDocument();
    expect(h.subjectCheck).toHaveBeenCalledTimes(1);
    expect(h.subjectCheck).toHaveBeenCalledWith("chesscom", "Alice", 10);
    expect(h.track).not.toHaveBeenCalled();

    await act(async () => {
      deferred.resolve({ job_id: 42, status: "queued" });
    });
    await waitFor(() => expect(h.track).toHaveBeenCalledWith({
      jobId: 42, source: "chesscom", username: "Alice", rating: 1800, limit: 10,
    }));
  });

  test("reuses a running job for the same player (case-insensitive) and shows progress + Stop", () => {
    setStore(running({ username: "alice" }));
    const { container, onClose } = renderPanel();

    expect(h.subjectCheck).not.toHaveBeenCalled();
    expect(screen.getByText("7 game(s) fetched · Analyzing with the engine…")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Subject check — Alice/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(h.cancel).toHaveBeenCalledWith(42);

    // cursor without analyzed count
    setStore(running({ cursor: { fetched: 3 } }));
    expect(screen.getByText("3 game(s) fetched")).toBeInTheDocument();
    expect(container.textContent).not.toContain("Analyzing with the engine");

    // cursor object without fetched/analyzed
    setStore(running({ cursor: {} }));
    expect(screen.getByText("Fetching games…")).toBeInTheDocument();

    // no cursor at all
    setStore(running({ cursor: null }));
    expect(screen.getByText(
      "Checking Alice — fetching their last 10 games…",
    )).toBeInTheDocument();
    // the job is still attached, so Stop stays available even without a cursor
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();

    // close paths
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test("does not reuse a check for a different player; launches its own", async () => {
    setStore(running({ username: "Bob" }));
    renderPanel();
    await waitFor(() => expect(h.subjectCheck).toHaveBeenCalledWith("chesscom", "Alice", 10));
    await waitFor(() => expect(h.track).toHaveBeenCalledTimes(1));
  });

  test("a cancelled job shows the cancelled notice and Retry launches again", async () => {
    setStore(running());
    renderPanel();
    setStore(running({ status: "cancelled", cursor: null }));
    expect(screen.getByText("Check cancelled.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(h.subjectCheck).toHaveBeenCalledTimes(1));
    expect(h.subjectCheck).toHaveBeenCalledWith("chesscom", "Alice", 10);
  });

  test("failed jobs and launch failures render the error with Retry", async () => {
    h.subjectCheck.mockRejectedValueOnce(new Error("offline"));
    renderPanel();

    expect(await screen.findByText("check failed: offline")).toBeInTheDocument();
    expect(h.track).not.toHaveBeenCalled();

    h.subjectCheck.mockResolvedValueOnce({ job_id: 7, status: "queued" });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(h.subjectCheck).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.track).toHaveBeenCalledWith({
      jobId: 7, source: "chesscom", username: "Alice", rating: 1800, limit: 10,
    }));

    setStore(running({ jobId: 7, status: "failed", error: "engine crashed" }));
    expect(await screen.findByText("check failed: engine crashed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  test("a complete job acknowledges and loads the report via api.subjectReport, rendering the verdict", async () => {
    setStore(running({ status: "complete", ready: true, cursor: null }));
    const { container, onOpenGame } = renderPanel();

    await waitFor(() => expect(h.subjectReport).toHaveBeenCalledWith("chesscom", "Alice", 10));
    expect(h.ack).toHaveBeenCalledWith(42);
    expect(await screen.findByText("Recent games checked")).toBeInTheDocument();

    const text = container.textContent!;
    expect(text).toContain("watch");
    expect(text).toContain("1 flagged game · 0.4 expected by chance");
    expect(text).toContain("10/12");
    expect(text).toContain("400");
    expect(text).toContain("decisions");
    expect(text).toContain("2%");
    expect(text).toContain("±100 Elo around 1800 (50 rated slots in the reference pool)");
    expect(text).toContain("±4.2 per-game accuracy spread");
    expect(text).toContain("(70–88)");
    expect(text).toContain("lower = steadier play");
    expect(text).toContain("Standout games — games beyond the top 5%");
    expect(text).toContain("02/01/2025 · W · 1800 · blitz");
    expect(text).toContain("30 mv");
    expect(text).toContain("Midgame accuracy vs pool");
    expect(text).toContain("Engine-perfect moves");
    // signals are capped at two chips in the compact row
    expect(text).not.toContain("Clock flatness");
    expect(text).toContain("#6 · B · 1780 · rapid");
    expect(text).toContain("not analyzed yet");
    expect(text).toContain("The reference pool is your library plus a Lichess sample");

    // standout game: accessible star + open-game navigation from both the
    // standout chip and the per-game row
    const star = screen.getByLabelText("standout");
    expect(star).toHaveAttribute("title",
      "outstanding: midgame accuracy 92% ≥ 90% (top 5% of the ±100 Elo band)" +
      " · perfect rate 30% ≥ 25% (top 5% of the ±100 Elo band)");
    expect(screen.getByLabelText("Fair play: worth a second look")).toBeInTheDocument();
    // standout stars carry the warning tone (legend chip + per-game row)
    expect(screen.getByLabelText("standout").querySelector("svg"))
      .toHaveClass("text-[var(--warning)]");
    expect(screen.getByTitle("open game").querySelector("svg"))
      .toHaveClass("text-[var(--warning)]");

    fireEvent.click(screen.getByRole("button", { name: "#5" }));
    expect(onOpenGame).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByRole("button", { name: /02\/01\/2025 · W/ }));
    expect(onOpenGame).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByRole("button", { name: /#6 · B/ }));
    expect(onOpenGame).toHaveBeenCalledWith(6);

    // re-check relaunches the background check
    h.subjectCheck.mockClear();
    fireEvent.click(screen.getByTitle("re-check"));
    await waitFor(() => expect(h.subjectCheck).toHaveBeenCalledWith("chesscom", "Alice", 10));
    await waitFor(() => expect(screen.queryByText("Recent games checked")).toBeNull());
  });

  test("insufficient data report renders the banner, explanation, missing band and empty list", async () => {
    h.subjectReport.mockResolvedValue({
      ...REPORT,
      verdict: "insufficient_data", enough_data: false,
      decisions: 40, min_decisions: 100, flagged: 2, expected_by_chance: 0,
      band: null, consistency: null, standouts: [], per_game: [],
    });
    setStore(running({ status: "complete", ready: true, cursor: null }));
    const { container } = renderPanel();

    await screen.findByText("insufficient data");
    expect(screen.getByText("insufficient data", { selector: "span" }))
      .toHaveClass("bg-muted", "text-muted-foreground");
    const text = container.textContent!;
    expect(text).toContain("2 flagged games · 0 expected by chance");
    expect(text).toContain(
      "Not enough data — 40 counted decisions is below the 100 needed to conclude anything.",
    );
    expect(text).toContain("no reliable peer band — clock/burst signals only");
    expect(text).not.toContain("Consistency");
    expect(text).toContain("no games found for this player");
    expect(text).not.toContain("Standout games");
  });

  test.each([
    ["clear", "clear", "bg-[var(--success)]/15", "text-[var(--success)]"],
    ["watch", "watch", "bg-[var(--warning)]/15", "text-[var(--warning)]"],
    ["elevated", "elevated", "bg-[var(--warning)]/25", "text-[var(--warning)]"],
    ["strong", "strong", "bg-[var(--error)]/15", "text-[var(--error)]"],
  ] as const)("renders the %s verdict label with tone classes", async (verdict, label, bg, text) => {
    h.subjectReport.mockResolvedValue({ ...REPORT, verdict });
    setStore(running({ status: "complete", ready: true, cursor: null }));
    const { container } = renderPanel();
    await screen.findByText("Recent games checked");
    expect(container.textContent).toContain(label);
    const chip = screen.getByText(label, { selector: "span" });
    expect(chip).toHaveClass(bg, text);
  });

  test("a report fetch failure acknowledges the job and shows the error", async () => {
    h.subjectReport.mockRejectedValue(new Error("report gone"));
    setStore(running({ status: "complete", ready: true, cursor: null }));
    renderPanel();

    expect(await screen.findByText("check failed: report gone")).toBeInTheDocument();
    expect(h.ack).toHaveBeenCalledWith(42);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
