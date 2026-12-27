// @vitest-environment jsdom
// Locks the header activity bell: unseen badge + seen persistence, active
// (moments/jobs/local runs) and recent sections, row labels/targets for every
// kind, local run lifecycle (in progress → recent, success/failure), empty
// state and click-outside close.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  ActivityJob, ActivityMoment, ActivityRecent, ActivityResponse,
} from "@/lib/api";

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
  ActivityBell, ActivityProvider, useActivity, type ActivityTarget,
  type RunOptions,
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

const recent = (over: Partial<ActivityRecent> = {}): ActivityRecent => ({
  kind: "coach_moments", status: "complete", at: 1000, error: null,
  game_id: 697, my_game_no: 697, ...over,
});

function Harness({ onNavigate, probe }: {
  onNavigate?: (t: ActivityTarget) => void;
  probe?: React.ReactNode;
}) {
  return (
    <LangProvider>
      <ActivityProvider onNavigate={onNavigate}>
        {probe}
        <ActivityBell />
      </ActivityProvider>
    </LangProvider>
  );
}

function flush() {
  return act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

const openBell = () => fireEvent.click(screen.getByTestId("activity-bell"));

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.activityActive.mockResolvedValue(EMPTY);
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
  h.moments.mockResolvedValue({
    game_id: 697, moments: {}, status: "done", error: null,
  });
  localStorage.removeItem("chessstats.activity.seenUtc");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ActivityBell", () => {
  test("badge counts unseen finished events, clears on open, and rows navigate", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({
      moments: [],
      jobs: [],
      recent: [
        recent({ at: 5_000 }),
        recent({ kind: "habit_fit", job_id: 9, game_id: undefined,
                 my_game_no: undefined, at: 6_000 }),
      ],
    });
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    await flush();
    expect(screen.getByTestId("activity-bell-badge")).toHaveTextContent("2");

    openBell();
    expect(screen.getByTestId("activity-bell-menu")).toBeInTheDocument();
    expect(screen.getByText("nothing running")).toBeInTheDocument();
    expect(screen.getByText("coach moments ready — game #697")).toBeInTheDocument();
    expect(screen.getByText("habits updated")).toBeInTheDocument();
    expect(screen.queryByTestId("activity-bell-badge")).toBeNull();
    expect(localStorage.getItem("chessstats.activity.seenUtc")).not.toBeNull();

    fireEvent.click(screen.getByText("coach moments ready — game #697"));
    expect(onNavigate).toHaveBeenCalledWith({ kind: "game", gameId: 697 });
    expect(screen.queryByTestId("activity-bell-menu")).toBeNull();

    // seen state means the badge does not come back on the next render
    expect(screen.queryByTestId("activity-bell-badge")).toBeNull();
  });

  test("shows active moments with progress and tracked jobs, clickable to their target", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({
      moments: [moment()],
      jobs: [job({ kind: "opponent_sweep", job_id: 3 })],
      recent: [],
    });
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    await flush();
    openBell();
    expect(screen.getByText("coach moments — game #697 · 2/5")).toBeInTheDocument();
    expect(screen.getByText("checking opponent accounts…")).toBeInTheDocument();

    fireEvent.click(screen.getByText("coach moments — game #697 · 2/5"));
    expect(onNavigate).toHaveBeenCalledWith({ kind: "game", gameId: 697 });

    openBell();
    fireEvent.click(screen.getByText("checking opponent accounts…"));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "opponents" });
  });

  test("local run moves from in progress to recent, both rows navigate", async () => {
    vi.useFakeTimers();
    let resolveFn!: (v: string) => void;
    const fn = () => new Promise<string>((r) => { resolveFn = r; });
    const onNavigate = vi.fn();
    const opts: RunOptions = {
      label: "le coach écrit le commentaire de la partie 7",
      done: "commentaire prêt — partie 7",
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

    openBell();
    expect(screen.getByText(opts.label)).toBeInTheDocument();
    fireEvent.click(screen.getByText(opts.label));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });

    openBell();
    await act(async () => { resolveFn("ok"); await Promise.resolve(); });
    expect(screen.getByText("commentaire prêt — partie 7")).toBeInTheDocument();
    fireEvent.click(screen.getByText("commentaire prêt — partie 7"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });
  });

  test("local run failure lands in recent with its error", async () => {
    vi.useFakeTimers();
    const fn = () => Promise.reject(new Error("boom"));

    function Probe() {
      const activity = useActivity();
      return (
        <button type="button" onClick={() => {
          void activity.run({ label: "Saving…" }, fn).catch(() => {});
        }}>go</button>
      );
    }
    render(<Harness probe={<Probe />} />);
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("go")); });
    await flush();
    openBell();
    expect(screen.getByText("failed: boom")).toBeInTheDocument();
  });

  test("recent job kinds carry their own labels and targets", async () => {
    vi.useFakeTimers();
    h.activityActive.mockResolvedValue({
      moments: [],
      jobs: [],
      recent: [
        recent({ kind: "subject_check", job_id: 1, game_id: undefined,
                 my_game_no: undefined, at: 9_000 }),
        recent({ kind: "country_sweep", job_id: 2, game_id: undefined,
                 my_game_no: undefined, at: 8_000 }),
        recent({ kind: "habit_fit", job_id: 3, game_id: undefined,
                 my_game_no: undefined, at: 7_000 }),
        recent({ kind: "fetch", job_id: 4, game_id: undefined,
                 my_game_no: undefined, at: 6_000, status: "complete" }),
        recent({ kind: "fetch", job_id: 5, game_id: undefined,
                 my_game_no: undefined, at: 5_000, status: "failed",
                 error: "net" }),
        recent({ kind: "reference_build", job_id: 6, game_id: undefined,
                 my_game_no: undefined, at: 4_000 }),
        recent({ kind: "reference_build", job_id: 7, game_id: undefined,
                 my_game_no: undefined, at: 3_000, status: "failed",
                 error: "crash" }),
        recent({ kind: "coach_moments", status: "failed", at: 2_000,
                 game_id: 5, my_game_no: null, error: "llm" }),
      ],
    });
    const onNavigate = vi.fn();
    render(<Harness onNavigate={onNavigate} />);
    await flush();
    openBell();
    expect(screen.getByText("subject check finished")).toBeInTheDocument();
    expect(screen.getByText("opponent flags fetched")).toBeInTheDocument();
    expect(screen.getByText("habits updated")).toBeInTheDocument();
    expect(screen.getByText("sync complete")).toBeInTheDocument();
    expect(screen.getByText("sync failed: net")).toBeInTheDocument();
    expect(screen.getByText("reference sample ready")).toBeInTheDocument();
    expect(screen.getByText("reference sample failed: crash")).toBeInTheDocument();
    expect(screen.getByText("coach moments failed: llm")).toBeInTheDocument();

    fireEvent.click(screen.getByText("habits updated"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "patterns" });
    openBell();
    fireEvent.click(screen.getByText("subject check finished"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "fairplay" });
    openBell();
    fireEvent.click(screen.getByText("sync complete"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "games" });
    openBell();
    fireEvent.click(screen.getByText("reference sample ready"));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "reference" });
    openBell();
    fireEvent.click(screen.getByText("coach moments failed: llm"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 5 });
  });

  test("empty state and click-outside close", async () => {
    vi.useFakeTimers();
    render(<Harness />);
    await flush();
    expect(screen.queryByTestId("activity-bell-badge")).toBeNull();
    openBell();
    expect(screen.getByText("nothing running")).toBeInTheDocument();
    expect(screen.getByText("no activity yet")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("activity-bell-menu")).toBeNull();
  });
});
