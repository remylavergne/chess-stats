// @vitest-environment jsdom
// Locks ReferencePrompt: hidden states, active-job resume, build/dismiss
// success and error paths, progress message parsing and Hide.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { ReferenceStatus } from "@/lib/api";

const h = vi.hoisted(() => ({
  referenceStatus: vi.fn(),
  referenceBuild: vi.fn(),
  referenceDismiss: vi.fn(),
  job: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

import { LangProvider } from "@/lib/i18n";
import { ReferencePrompt } from "@/components/ReferencePrompt";
import { ActivityProvider } from "@/components/ActivityIndicator";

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

function renderPrompt() {
  return render(<LangProvider><ReferencePrompt /></LangProvider>);
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.referenceStatus.mockResolvedValue(base);
  h.referenceBuild.mockResolvedValue({ job_id: 5, status: "queued", reused: false });
  h.referenceDismiss.mockResolvedValue({ ...base, prompt_dismissed: true });
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
});

describe("ReferencePrompt", () => {
  test("renders nothing when no prompt is due", async () => {
    const { container } = renderPrompt();
    await waitFor(() => expect(h.referenceStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("resumes an active job on mount, ignores non-JSON cursors and Hide closes", async () => {
    h.referenceStatus.mockResolvedValue({
      ...base, active_job: { job_id: 9, status: "running", cursor: null },
    });
    h.job.mockResolvedValue({ status: "running", error: null, cursor: "not-json" });
    renderPrompt();
    expect(await screen.findByRole("dialog",
      { name: "Reference sample build in progress" })).toBeInTheDocument();
    expect(await screen.findByText("Starting the reference sample build…"))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("shows a failed job error and keeps the proposal available", async () => {
    h.referenceStatus.mockResolvedValue({ ...base, should_prompt: true });
    h.job.mockResolvedValue({ status: "failed", error: "boom", cursor: null });
    renderPrompt();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Build the sample" }));
    expect(await screen.findByText("boom")).toBeInTheDocument();
    await waitFor(() => expect(h.job).toHaveBeenCalledWith(5));
  });

  test("surfaces build-start and dismissal errors", async () => {
    h.referenceStatus.mockResolvedValue({ ...base, should_prompt: true });
    h.referenceBuild.mockRejectedValueOnce(new Error("build refused"));
    h.referenceDismiss.mockRejectedValueOnce(new Error("dismiss refused"));
    renderPrompt();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Build the sample" }));
    expect(await screen.findByText("build refused")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(await screen.findByText("dismiss refused")).toBeInTheDocument();
  });

  test("hides after a successful build and refreshes status", async () => {
    h.referenceStatus.mockResolvedValue({ ...base, should_prompt: true });
    renderPrompt();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Build the sample" }));
    await waitFor(() => expect(h.referenceStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("shows the update proposal with the current sample details", async () => {
    h.referenceStatus.mockResolvedValue({
      ...base, should_update: true, incomplete: true, per_band: 200,
      month: "2026-10", age_days: 60,
    });
    renderPrompt();
    const dialog = await screen.findByRole("dialog",
      { name: "Update the Lichess reference sample?" });
    expect(dialog).toHaveTextContent("200 games per band (2026-10)");
    expect(dialog).toHaveTextContent("500 games per band");
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    await waitFor(() => expect(h.referenceDismiss).toHaveBeenCalledWith("update"));
  });

  test("legacy sample without per-band metadata explains the rebuild target", async () => {
    h.referenceStatus.mockResolvedValue({
      ...base, should_update: true, incomplete: true, stale: true,
      per_band: null, month: null, age_days: null,
    });
    renderPrompt();
    const dialog = await screen.findByRole("dialog",
      { name: "Update the Lichess reference sample?" });
    expect(dialog).toHaveTextContent("predates the 500-games-per-band target");
    expect(dialog).not.toHaveTextContent("holds 0 games");
  });

  test("update button starts the rebuild job", async () => {
    h.referenceStatus.mockResolvedValue({
      ...base, should_update: true, incomplete: true, per_band: 200,
      month: "2026-10", age_days: 60,
    });
    h.job.mockResolvedValue({ status: "running", error: null, cursor: null });
    renderPrompt();
    await screen.findByRole("dialog", { name: "Update the Lichess reference sample?" });
    fireEvent.click(screen.getByRole("button", { name: "Update the sample" }));
    await waitFor(() => expect(h.referenceBuild).toHaveBeenCalledWith());
    await waitFor(() => expect(h.job).toHaveBeenCalledWith(5));
  });

  test("building pokes the global status trackers", async () => {
    h.referenceStatus.mockResolvedValue({ ...base, should_prompt: true });
    const onPoke = vi.fn();
    window.addEventListener("chessstats:poke-status", onPoke);
    try {
      render(
        <LangProvider>
          <ActivityProvider>
            <ReferencePrompt />
          </ActivityProvider>
        </LangProvider>,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Build the sample" }));
      await waitFor(() => expect(h.referenceBuild).toHaveBeenCalledWith());
      expect(onPoke).toHaveBeenCalled();
    } finally {
      window.removeEventListener("chessstats:poke-status", onPoke);
    }
  });
});
