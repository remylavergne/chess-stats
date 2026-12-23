// @vitest-environment jsdom
// Locks the background subject-check store: polling loop survives dialog
// close, terminal states stop polling, 404 fails fast, transient errors
// retry, a new track supersedes stale polls, and the ready dot acknowledges.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";

const h = vi.hoisted(() => ({
  job: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: { ...actual.api, job: h.job, subjectCancel: h.cancel },
  };
});

// dynamic import because the store holds module-level state/timers that
// vi.resetModules() must reset between tests
async function load() {
  return import("../src/lib/subjectCheck.ts");
}
const flush = async () => {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const advance = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const init = (jobId = 1) => ({
  jobId, source: "chesscom", username: "Bob", rating: 1800, limit: 20,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  h.job.mockReset();
  h.cancel.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("subjectCheck store", () => {
  test("initial state is queued; polls after 500ms and follows running → complete", async () => {
    h.job
      .mockResolvedValueOnce({ status: "running", error: null, cursor: '{"fetched":3}' })
      .mockResolvedValueOnce({ status: "complete", error: null, cursor: null });
    const s = await load();
    s.trackSubjectCheck(init());
    expect(s.getSubjectCheck()).toMatchObject({ status: "queued", ready: false, cursor: null });
    await advance(500);
    expect(h.job).toHaveBeenCalledWith(1);
    expect(s.getSubjectCheck()).toMatchObject({
      status: "running", ready: false, cursor: { fetched: 3 },
    });
    // running polls again after 1500ms
    await advance(1499);
    expect(h.job).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(h.job).toHaveBeenCalledTimes(2);
    expect(s.getSubjectCheck()).toMatchObject({ status: "complete", ready: true });
    // terminal state: no more polling
    await advance(10_000);
    expect(h.job).toHaveBeenCalledTimes(2);
  });

  test("queued status polls again after 800ms", async () => {
    h.job
      .mockResolvedValueOnce({ status: "queued", error: null, cursor: null })
      .mockResolvedValueOnce({ status: "complete", error: null, cursor: null });
    const s = await load();
    s.trackSubjectCheck(init());
    await advance(500);
    await advance(799);
    expect(h.job).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(h.job).toHaveBeenCalledTimes(2);
    expect(s.getSubjectCheck()?.status).toBe("complete");
  });

  test("404 job (deleted/reset) fails immediately with the API message", async () => {
    const { ApiError } = await import("../src/lib/api.ts");
    h.job.mockRejectedValueOnce(new ApiError("job 1 not found", 404));
    const s = await load();
    s.trackSubjectCheck(init());
    await advance(500);
    expect(s.getSubjectCheck()).toMatchObject({
      status: "failed", error: "job 1 not found", ready: false,
    });
    await advance(10_000);
    expect(h.job).toHaveBeenCalledTimes(1);
  });

  test("transient poll failure retries after 2500ms", async () => {
    h.job
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ status: "complete", error: null, cursor: null });
    const s = await load();
    s.trackSubjectCheck(init());
    await advance(500);
    expect(s.getSubjectCheck()?.status).toBe("queued");
    await advance(2499);
    expect(h.job).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(h.job).toHaveBeenCalledTimes(2);
    expect(s.getSubjectCheck()?.status).toBe("complete");
  });

  test("unknown status strings are ignored; error text and bad cursor handled", async () => {
    h.job
      .mockResolvedValueOnce({ status: "weird", error: "warn", cursor: "not json" })
      .mockResolvedValueOnce({ status: "failed", error: "boom", cursor: null });
    const s = await load();
    s.trackSubjectCheck(init());
    await advance(500);
    expect(s.getSubjectCheck()).toMatchObject({
      status: "queued", error: "warn", cursor: null,
    });
    await advance(800);
    expect(s.getSubjectCheck()).toMatchObject({
      status: "failed", error: "boom", ready: false,
    });
  });

  test("tracking a new job supersedes stale polls from the old one", async () => {
    let resolveOld!: (v: unknown) => void;
    h.job
      .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
      .mockResolvedValueOnce({ status: "complete", error: null, cursor: null });
    const s = await load();
    s.trackSubjectCheck(init(1));
    await advance(500);
    s.trackSubjectCheck(init(2));
    resolveOld({ status: "failed", error: "stale", cursor: null });
    await flush();
    expect(s.getSubjectCheck()).toMatchObject({ jobId: 2, status: "queued" });
    await advance(500);
    expect(s.getSubjectCheck()).toMatchObject({ jobId: 2, status: "complete", ready: true });
  });

  test("acknowledgeSubjectCheck clears ready only for the matching ready job", async () => {
    h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
    const s = await load();
    s.trackSubjectCheck(init());
    await advance(500);
    expect(s.getSubjectCheck()?.ready).toBe(true);
    s.acknowledgeSubjectCheck(99);          // wrong job: no-op
    expect(s.getSubjectCheck()?.ready).toBe(true);
    s.acknowledgeSubjectCheck(1);
    expect(s.getSubjectCheck()?.ready).toBe(false);
    s.acknowledgeSubjectCheck(1);           // already cleared: no-op
    expect(s.getSubjectCheck()?.ready).toBe(false);
  });

  test("cancelSubjectCheck forwards the job id to the API", async () => {
    h.cancel.mockResolvedValue({ job_id: 4, status: "cancelled", cancel_requested: true });
    const s = await load();
    await s.cancelSubjectCheck(4);
    expect(h.cancel).toHaveBeenCalledWith(4);
  });

  test("pure matchers: case-insensitive username, only while running, ready only when complete", () => {
    const running = {
      jobId: 1, source: "chesscom", username: "Bob", rating: null, limit: 20,
      status: "running" as const, cursor: null, error: null, ready: false,
    };
    expect(true).toBe(true);
    // dynamic import keeps module state fresh; matchers are pure
    return load().then((s) => {
      expect(s.isCheckRunning(running, "chesscom", "bob")).toBe(true);
      expect(s.isCheckRunning(running, "chesscom", "BOB")).toBe(true);
      expect(s.isCheckRunning(running, "lichess", "bob")).toBe(false);
      expect(s.isCheckRunning(running, "chesscom", null)).toBe(false);
      expect(s.isCheckRunning(null, "chesscom", "bob")).toBe(false);
      expect(s.isCheckRunning({ ...running, status: "complete" }, "chesscom", "bob")).toBe(false);
      expect(s.isCheckReady(running, "chesscom", "bob")).toBe(false);
      const done = { ...running, status: "complete" as const, ready: true };
      expect(s.isCheckReady(done, "chesscom", "bob")).toBe(true);
      expect(s.isCheckReady({ ...done, ready: false }, "chesscom", "bob")).toBe(false);
      expect(s.isCheckReady(done, "chesscom", "")).toBe(false);
    });
  });

  test("useSubjectCheck subscribes to the store", async () => {
    h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
    const s = await load();
    const { result } = renderHook(() => s.useSubjectCheck());
    expect(result.current).toBeNull();
    act(() => s.trackSubjectCheck(init()));
    expect(result.current).toMatchObject({ jobId: 1, status: "queued" });
    await advance(500);
    expect(result.current).toMatchObject({ status: "complete", ready: true });
  });
});
