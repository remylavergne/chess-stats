// @vitest-environment jsdom
// Locks ReferenceBuildIndicator: percent parsing (structured + batch text),
// persistence from server state on mount, click-to-settings, completion and
// failure toasts, auto-dismiss and transient poll failures.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { ReferenceStatus } from "@/lib/api";

const h = vi.hoisted(() => ({
  referenceStatus: vi.fn(),
  job: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

import { LangProvider } from "@/lib/i18n";
import {
  parseBuildCursor, ReferenceBuildIndicator,
} from "@/components/ReferenceBuildIndicator";

const base: ReferenceStatus = {
  pool: { games: 10, reference_games: 500, slots: 20, reference_slots: 400, bands: [] },
  target_per_band: 500,
  per_band: 500,
  month: "2026-12",
  built_utc: 1_700_000_000_000,
  age_days: 2,
  stale: false,
  incomplete: false,
  should_prompt: false,
  should_update: false,
  prompt_dismissed: false,
  update_prompt_key: "key-1",
  active_job: null,
};

const cursor = (obj: Record<string, unknown>) => JSON.stringify(obj);

function activeStatus(jobId: number, cur: string | null): ReferenceStatus {
  return { ...base, active_job: { job_id: jobId, status: "running", cursor: cur } };
}

function renderIndicator(onOpenSettings = vi.fn()) {
  render(
    <LangProvider>
      <ReferenceBuildIndicator onOpenSettings={onOpenSettings} />
    </LangProvider>);
  return onOpenSettings;
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.referenceStatus.mockResolvedValue(base);
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("parseBuildCursor", () => {
  test("structured fields win and values are clamped", () => {
    expect(parseBuildCursor(cursor({
      message: "whatever", percent: 150, batch: 2, batches: 4,
    }))).toEqual({ message: "whatever", percent: 100, batch: 2, batches: 4 });
    expect(parseBuildCursor(cursor({
      message: "x", percent: -5, batch: 1, batches: 4,
    })).percent).toBe(0);
  });

  test("derives percent from the batch message when fields are absent", () => {
    expect(parseBuildCursor(cursor({
      message: "batch 4/48: new=50 analyzed+=50 positions=6087",
      updated_utc: 1,
    }))).toEqual({
      message: "batch 4/48: new=50 analyzed+=50 positions=6087",
      percent: 8, batch: 4, batches: 48,
    });
  });

  test("non-batch messages and malformed cursors have no percent", () => {
    expect(parseBuildCursor(cursor({
      message: "downloading 250 / 600 MB of 2026-12 dump",
    }))).toEqual({
      message: "downloading 250 / 600 MB of 2026-12 dump",
      percent: null, batch: null, batches: null,
    });
    expect(parseBuildCursor("not-json")).toEqual({
      message: null, percent: null, batch: null, batches: null,
    });
    expect(parseBuildCursor(null)).toEqual({
      message: null, percent: null, batch: null, batches: null,
    });
  });
});

describe("ReferenceBuildIndicator", () => {
  test("renders nothing when no build is running", async () => {
    vi.useFakeTimers();
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(h.referenceStatus).toHaveBeenCalled();
    expect(screen.queryByTestId("reference-build-chip")).toBeNull();
  });

  test("shows percent from an active job and updates on the next poll", async () => {
    vi.useFakeTimers();
    h.referenceStatus
      .mockResolvedValueOnce(activeStatus(7, cursor({
        message: "batch 4/48: new=50 analyzed+=50",
      })))
      .mockResolvedValueOnce(activeStatus(7, cursor({
        message: "batch 24/48: new=50 analyzed+=50",
        batch: 24, batches: 48, percent: 50,
      })));
    const onOpen = renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("reference sample 8%")).toBeInTheDocument();
    expect(screen.getByText("batch 4/48")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText("reference sample 50%")).toBeInTheDocument();
    expect(screen.getByText("batch 24/48")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /reference sample/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test("shows the raw message without a percentage before batches", async () => {
    vi.useFakeTimers();
    h.referenceStatus.mockResolvedValue(activeStatus(8, cursor({
      message: "downloading 250 / 600 MB of 2026-12 dump",
    })));
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("reference sample build")).toBeInTheDocument();
    expect(screen.getByText("downloading 250 / 600 MB of 2026-12 dump"))
      .toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  test("tolerates a non-JSON cursor while the job starts", async () => {
    vi.useFakeTimers();
    h.referenceStatus.mockResolvedValue(activeStatus(9, "not-json"));
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("reference sample build")).toBeInTheDocument();
  });

  test("toasts completion once and auto-dismisses after 8s", async () => {
    vi.useFakeTimers();
    h.referenceStatus
      .mockResolvedValueOnce(activeStatus(9, cursor({ message: "batch 47/48" })))
      .mockResolvedValue(base);
    h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByTestId("reference-build-chip")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.queryByTestId("reference-build-chip")).toBeNull();
    expect(h.job).toHaveBeenCalledWith(9);
    expect(screen.getByText("reference sample ready")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(screen.queryByText("reference sample ready")).toBeNull();
  });

  test("failed job toasts the error and the dismiss button closes it", async () => {
    vi.useFakeTimers();
    h.referenceStatus
      .mockResolvedValueOnce(activeStatus(11, cursor({ message: "batch 1/2" })))
      .mockResolvedValue(base);
    h.job.mockResolvedValue({ status: "failed", error: "boom", cursor: null });
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByText("reference sample failed: boom")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
    expect(screen.queryByText("reference sample failed: boom")).toBeNull();
  });

  test("completion poll failure suppresses the toast without crashing", async () => {
    vi.useFakeTimers();
    h.referenceStatus
      .mockResolvedValueOnce(activeStatus(12, cursor({ message: "batch 1/2" })))
      .mockResolvedValue(base);
    h.job.mockRejectedValue(new Error("offline"));
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.queryByTestId("reference-build-chip")).toBeNull();
    expect(screen.queryByText(/reference sample/)).toBeNull();
  });

  test("poll failures are swallowed and polling continues on the 60 s idle cadence", async () => {
    vi.useFakeTimers();
    h.referenceStatus
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(activeStatus(13, cursor({ message: "batch 2/4" })));
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByTestId("reference-build-chip")).toBeNull();
    // idle cadence is 60 s: nothing fires after 10 s
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(h.referenceStatus).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(50_000); });
    expect(screen.getByText("reference sample 50%")).toBeInTheDocument();
    expect(h.referenceStatus).toHaveBeenCalledTimes(2);
    // once the job is active, the loop tightens to 2 s
    h.referenceStatus.mockResolvedValue(activeStatus(13, cursor({ message: "batch 3/4" })));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(h.referenceStatus).toHaveBeenCalledTimes(3);
  });

  test("re-polls immediately on the global poke event", async () => {
    vi.useFakeTimers();
    h.referenceStatus.mockResolvedValue(activeStatus(7, cursor({
      message: "downloading 10 / 600 MB of 2026-12 dump",
    })));
    renderIndicator();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(h.referenceStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("chessstats:poke-status"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.referenceStatus).toHaveBeenCalledTimes(2);
  });
});
