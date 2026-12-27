// @vitest-environment jsdom
// Locks ActivityProvider/ActivityIndicator: polling GET /activity/active
// (coach moments with progress, tracked job kinds), click navigation,
// one-shot completion/failure toasts with auto-dismiss, local run() chips and
// toasts, poke() and transient poll failures.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { ActivityJob, ActivityMoment, ActivityResponse } from "@/lib/api";

const h = vi.hoisted(() => ({
  activityActive: vi.fn(),
  job: vi.fn(),
  moments: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

import { LangProvider } from "@/lib/i18n";
import {
  ActivityIndicator, ActivityProvider, POKE_EVENT, useActivity,
  type ActivityTarget, type RunOptions,
} from "@/components/ActivityIndicator";

const EMPTY: ActivityResponse = { moments: [], jobs: [], recent: [] };

const moment = (over: Partial<ActivityMoment> = {}): ActivityMoment => ({
  kind: "coach_moments", game_id: 697, my_game_no: 697, status: "running",
  done: 2, total: 5, requested_utc: 1, updated_utc: 2, ...over,
});

const job = (over: Partial<ActivityJob> = {}): ActivityJob => ({
  kind: "habit_fit", job_id: 9, status: "running",
  params: {}, cursor: {}, started_utc: 1, ...over,
});

function Harness({ onNavigate, probe }: {
  onNavigate?: (t: ActivityTarget) => void;
  probe?: React.ReactNode;
}) {
  return (
    <LangProvider>
      <ActivityProvider onNavigate={onNavigate}>
        {probe}
        <ActivityIndicator />
      </ActivityProvider>
    </LangProvider>
  );
}

function flush() {
  return act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.activityActive.mockResolvedValue(EMPTY);
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
  h.moments.mockResolvedValue({
    game_id: 697, moments: {}, status: "done", error: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ActivityProvider / ActivityIndicator", () => {
  test("renders nothing while idle and polls on the idle cadence", async () => {
    vi.useFakeTimers();
    render(<Harness />);
    await flush();
    expect(h.activityActive).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(/^activity-/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.activityActive).toHaveBeenCalledTimes(2);
  });

  test("tolerates a transient poll failure and retries later", async () => {
    vi.useFakeTimers();
    h.activityActive.mockRejectedValueOnce(new Error("down"));
    render(<Harness />);
    await flush();
    expect(screen.queryByTestId(/^activity-/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.activityActive).toHaveBeenCalledTimes(2);
  });

  test("shows a coach moment chip with progress and opens the game on click", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({ moments: [moment()], jobs: [] });
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    await flush();
    const chip = screen.getByTestId("activity-moment-697");
    expect(chip).toHaveTextContent("coach moments — game #697");
    expect(chip).toHaveTextContent("2/5");
    const bar = chip.querySelector('[style*="width: 40%"]');
    expect(bar).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /coach moments/ }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: "game", gameId: 697 });
  });

  test("moment chip falls back to the game id when progress is unknown", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({
      moments: [moment({ game_id: 5, my_game_no: null, done: null, total: null })],
      jobs: [],
    });
    render(<Harness />);
    await flush();
    const chip = screen.getByTestId("activity-moment-5");
    expect(chip).toHaveTextContent("coach moments — game #5");
    expect(chip.textContent).not.toMatch(/\d+\/\d+/);
    expect(chip.querySelector('[style*="width"]')).toBeNull();
  });

  test("shows tracked job chips with their labels and opens settings", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({
      moments: [],
      jobs: [
        job({ kind: "habit_fit", job_id: 1 }),
        job({ kind: "subject_check", job_id: 2, params: { username: "Bob" } }),
        job({ kind: "opponent_sweep", job_id: 3 }),
        job({ kind: "country_sweep", job_id: 4 }),
      ],
    });
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    await flush();
    expect(screen.getByText("fitting habits…")).toBeInTheDocument();
    expect(screen.getByText("checking opponent Bob…")).toBeInTheDocument();
    expect(screen.getByText("checking opponent accounts…")).toBeInTheDocument();
    expect(screen.getByText("fetching opponent flags…")).toBeInTheDocument();
    fireEvent.click(screen.getByText("fitting habits…"));
    expect(onNavigate).toHaveBeenCalledWith({ kind: "tab", tab: "patterns" });
    fireEvent.click(screen.getByText("fetching opponent flags…"));
    expect(onNavigate).toHaveBeenCalledWith({ kind: "settings", section: "opponents" });
  });

  test("toasts completion when a coach moment finishes and auto-dismisses", async () => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({ moments: [moment()], jobs: [] })
      .mockResolvedValue(EMPTY);
    render(<Harness />);
    await flush();
    expect(screen.getByTestId("activity-moment-697")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.queryByTestId("activity-moment-697")).toBeNull();
    expect(h.moments).toHaveBeenCalledWith(697);
    expect(screen.getByTestId("activity-toast"))
      .toHaveTextContent("coach moments ready — game #697");

    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(screen.queryByTestId("activity-toast")).toBeNull();
  });

  test("toasts failure when a coach moment request fails", async () => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({ moments: [moment()], jobs: [] })
      .mockResolvedValue(EMPTY);
    h.moments.mockResolvedValue({
      game_id: 697, moments: {}, status: "failed", error: "llm down",
    });
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.getByTestId("activity-toast"))
      .toHaveTextContent("coach moments failed: llm down");
  });

  test("toasts job completion from the job endpoint", async () => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({
        moments: [], jobs: [job({ kind: "habit_fit", job_id: 9 })],
      })
      .mockResolvedValue(EMPTY);
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(h.job).toHaveBeenCalledWith(9);
    expect(screen.getByTestId("activity-toast")).toHaveTextContent("habits updated");
  });

  test("toasts job failure with the job error", async () => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({
        moments: [], jobs: [job({ kind: "country_sweep", job_id: 11 })],
      })
      .mockResolvedValue(EMPTY);
    h.job.mockResolvedValue({ status: "failed", error: "net", cursor: null });
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.getByTestId("activity-toast"))
      .toHaveTextContent("flags fetch failed: net");
  });

  test("run() shows a local chip, toasts success and returns the value", async () => {
    vi.useFakeTimers();
    let resolveFn!: (v: string) => void;
    const fn = vi.fn(() => new Promise<string>((r) => { resolveFn = r; }));
    const opts: RunOptions = { label: "Saving…", done: "Saved" };

    function Probe() {
      const activity = useActivity();
      const [out, setOut] = useState("");
      return (
        <>
          <button type="button" onClick={async () => {
            setOut(await activity.run(opts, fn));
          }}>go</button>
          <span data-testid="out">{out}</span>
        </>
      );
    }
    render(<Harness probe={<Probe />} />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("go")); });
    expect(screen.getByTestId("activity-local")).toHaveTextContent("Saving…");
    await act(async () => { resolveFn("ok"); await Promise.resolve(); });
    expect(screen.queryByTestId("activity-local")).toBeNull();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent("Saved");
    expect(screen.getByTestId("out")).toHaveTextContent("ok");
  });

  test("run() shows a failure toast with the error message", async () => {
    vi.useFakeTimers();
    const fn = vi.fn(() => Promise.reject(new Error("boom")));

    function Probe() {
      const activity = useActivity();
      const [out, setOut] = useState("");
      return (
        <>
          <button type="button" onClick={async () => {
            try { setOut(await activity.run({ label: "Saving…" }, fn)); }
            catch { setOut("error"); }
          }}>go</button>
          <span data-testid="out">{out}</span>
        </>
      );
    }
    render(<Harness probe={<Probe />} />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("go")); });
    await flush();
    expect(screen.queryByTestId("activity-local")).toBeNull();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent("failed: boom");
    expect(screen.getByTestId("out")).toHaveTextContent("error");
  });

  test("run() with a target: chip and toast navigate back to the game", async () => {
    vi.useFakeTimers();
    let resolveFn!: (v: string) => void;
    const fn = () => new Promise<string>((r) => { resolveFn = r; });
    const onNavigate = vi.fn();
    const opts: RunOptions = {
      label: "the coach is writing the comment for game #7",
      done: "debrief ready — game #7",
      target: { kind: "game", gameId: 12 },
    };

    function Probe() {
      const activity = useActivity();
      return (
        <button type="button" onClick={() => {
          void activity.run(opts, fn).catch(() => {});
        }}>go</button>
      );
    }
    render(<Harness onNavigate={onNavigate} probe={<Probe />} />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("go")); });
    fireEvent.click(screen.getByRole("button", { name: opts.label }));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });

    await act(async () => { resolveFn("ok"); await Promise.resolve(); });
    expect(screen.queryByTestId("activity-local")).toBeNull();
    expect(screen.getByTestId("activity-toast")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("activity-toast"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });
    expect(screen.queryByTestId("activity-toast")).toBeNull();
  });

  test.each([
    ["habit_fit", "habits updated", "habits fit failed: bad"],
    ["subject_check", "subject check finished", "subject check failed: bad"],
    ["opponent_sweep", "opponent check finished", "opponent check failed: bad"],
    ["country_sweep", "opponent flags fetched", "flags fetch failed: bad"],
  ] as const)("%s finishes with its own toasts", async (kind, done, _failed) => {
    void _failed;
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({
        moments: [],
        jobs: [job({ kind, job_id: 7, params: { username: "Bob" } })],
      })
      .mockResolvedValue(EMPTY);
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent(done);
    vi.useRealTimers();
  });

  test.each([
    ["habit_fit", "habits fit failed: bad"],
    ["subject_check", "subject check failed: bad"],
    ["opponent_sweep", "opponent check failed: bad"],
    ["country_sweep", "flags fetch failed: bad"],
  ] as const)("%s failure uses its own error toast", async (kind, failed) => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({
        moments: [],
        jobs: [job({ kind, job_id: 8, params: { username: "Bob" } })],
      })
      .mockResolvedValue(EMPTY);
    h.job.mockResolvedValue({ status: "failed", error: "bad", cursor: null });
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent(failed);
    vi.useRealTimers();
  });

  test("unknown job kind falls back to the generic label and error toast", async () => {
    vi.useFakeTimers();
    const mystery = job({ kind: "mystery" as ActivityJob["kind"], job_id: 12 });
    h.activityActive
      .mockResolvedValueOnce({ moments: [], jobs: [mystery] })
      .mockResolvedValue(EMPTY);
    h.job.mockResolvedValue({ status: "failed", error: "bad", cursor: null });
    render(<Harness />);
    await flush();
    expect(screen.getByText("background task")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent("failed: bad");
  });

  test("a finished job toasts while another job stays listed", async () => {
    vi.useFakeTimers();
    const j1 = job({ kind: "habit_fit", job_id: 1 });
    const j2 = job({ kind: "opponent_sweep", job_id: 2 });
    h.activityActive
      .mockResolvedValueOnce({ moments: [], jobs: [j1, j2] })
      .mockResolvedValue({ moments: [], jobs: [j2] });
    render(<Harness />);
    await flush();
    expect(screen.getByTestId("activity-job-1")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    expect(screen.queryByTestId("activity-job-1")).toBeNull();
    expect(screen.getByTestId("activity-job-2")).toBeInTheDocument();
    expect(screen.getByTestId("activity-toast")).toHaveTextContent("habits updated");
  });

  test("toast dismiss button closes it at once", async () => {
    vi.useFakeTimers();
    h.activityActive
      .mockResolvedValueOnce({ moments: [moment()], jobs: [] })
      .mockResolvedValue(EMPTY);
    render(<Harness />);
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.queryByTestId("activity-toast")).toBeNull();
  });

  test("pauses polling while the tab is hidden and resumes on visibilitychange", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    try {
      render(<Harness />);
      await flush();
      expect(h.activityActive).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(h.activityActive).not.toHaveBeenCalled();
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await flush();
      expect(h.activityActive).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
    }
  });

  test("poke() triggers an immediate poll and broadcasts the global poke event", async () => {
    vi.useFakeTimers();
    const onPoke = vi.fn();
    window.addEventListener(POKE_EVENT, onPoke);
    try {
      function Probe() {
        const activity = useActivity();
        return <button type="button" onClick={() => activity.poke()}>poke</button>;
      }
      render(<Harness probe={<Probe />} />);
      await flush();
      expect(h.activityActive).toHaveBeenCalledTimes(1);
      await act(async () => { fireEvent.click(screen.getByText("poke")); });
      await flush();
      expect(h.activityActive).toHaveBeenCalledTimes(2);
      expect(onPoke).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(POKE_EVENT, onPoke);
    }
  });

  test("useActivity outside the provider runs actions inline (no UI)", async () => {
    const fn = vi.fn(() => Promise.resolve("x"));
    function Bare() {
      const activity = useActivity();
      const [out, setOut] = useState("");
      return (
        <>
          <button type="button" onClick={async () => {
            setOut(await activity.run({ label: "L" }, fn));
            activity.poke();
          }}>bare</button>
          <span data-testid="bare-out">{out}</span>
        </>
      );
    }
    render(<LangProvider><Bare /></LangProvider>);
    await act(async () => { fireEvent.click(screen.getByText("bare")); });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("bare-out")).toHaveTextContent("x");
    expect(screen.queryByTestId("activity-local")).toBeNull();
  });
});
