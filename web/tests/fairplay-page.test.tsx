// @vitest-environment jsdom
// Locks FairPlayPage: loading/error/empty/flagged states with counts, the
// reference-pool section, repeat offenders, opening flagged games, and the
// subject-check launch/cancel/complete-report flow (exact api args).
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  FairPlay, FairPlayFlagged, FairPlayFlaggedGame, RepeatOffender,
  SubjectReport,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  fairplayFlagged: vi.fn(),
  repeatOffenders: vi.fn(),
  subjectCheck: vi.fn(),
  subjectCancel: vi.fn(),
  subjectReport: vi.fn(),
  job: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      fairplayFlagged: h.fairplayFlagged,
      repeatOffenders: h.repeatOffenders,
      subjectCheck: h.subjectCheck,
      subjectCancel: h.subjectCancel,
      subjectReport: h.subjectReport,
      job: h.job,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { FairPlayPage } from "@/pages/FairPlayPage";

const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

function fp(over: Partial<FairPlay> = {}): FairPlay {
  return {
    side: "black",
    level: "suspicious",
    score: 78,
    signals: [{ key: "perfect_rate", verdict: "strong", value: 99, percentile: 99.9 }],
    reason: null,
    reference: {
      slots: 1200, acc_p95: 85, acc_p99: 90, cv_p02: 0.1,
      band: { center: 1600, width: 200, slots: 1200 },
    },
    caveats: ["heuristics, not proof"],
    game_id: 44,
    policy: "p",
    ...over,
  };
}

const flaggedGame: FairPlayFlaggedGame = {
  game_id: 44,
  my_game_no: 7,
  source: "chesscom",
  date: at("2026-12-18"),
  opponent: "CheaterX",
  rating: 1600,
  level: "suspicious",
  level_loose: "watch",
  dual: {
    strict: fp(),
    loose: fp({ level: "watch" }),
  },
};

const offender: RepeatOffender = {
  source: "lichess",
  username: "RepeatGuy",
  rating: 1700,
  flagged: 3,
  games: 5,
  worst_level: "suspicious",
  game_ids: [11, 12],
};

function flagged(over: Partial<FairPlayFlagged> = {}): FairPlayFlagged {
  return {
    counts: { clear: 10, watch: 2, suspicious: 1, highly_suspicious: 0, unknown: 1 },
    self_counts: { clear: 8, watch: 1, suspicious: 1, highly_suspicious: 0, unknown: 0 },
    flagged: [flaggedGame],
    reference_slots: 400,
    reference: {
      games: 50,
      reference_games: 200,
      slots: 40,
      reference_slots: 400,
      bands: [
        { lo: 1200, hi: 1400, slots: 20, reference_slots: 0 },
        { lo: 1400, hi: null, slots: 0, reference_slots: 0 },
      ],
    },
    reference_self_check: {
      slots: 400, judgeable: 390, unknown: 10, clear: 385,
      non_clear: 5, watch: 4, suspicious: 1, highly_suspicious: 0,
      share: 0.0128,
    },
    ...over,
  };
}

const subjectReport: SubjectReport = {
  source: "chesscom",
  username: "CheaterX",
  policy: "p",
  rating: 1600,
  requested: 20,
  games_found: 20,
  games_analyzed: 18,
  decisions: 120,
  min_decisions: 50,
  enough_data: true,
  flagged: 1,
  expected_by_chance: 0.2,
  flag_rate: 0.08,
  base_rate: 0.05,
  judged_slots: 500,
  verdict: "watch",
  band: { center: 1600, width: 100, slots: 50 },
  pooled: null,
  standout_cut: { acc: 95, perfect: 0.9 },
  standouts: [],
  consistency: { stddev_acc: 4.2, games: 18, min_acc: 70, max_acc: 88 },
  caveats: [],
  per_game: [
    {
      game_id: 44,
      color: "white",
      time_class: "rapid",
      start_utc: at("2026-12-18"),
      rating: 1600,
      qual_moves: 40,
      analyzed: true,
      level: "watch",
      points: 2,
      signals: [],
      midgame_acc: 82,
      perfect_rate: 0.7,
    },
  ],
};

function renderPage() {
  const onOpen = vi.fn();
  const { container } = render(
    <LangProvider>
      <FairPlayPage user="alice" onOpen={onOpen} />
    </LangProvider>,
  );
  return { onOpen, container };
}

const flushPromises = async () => {
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.fairplayFlagged.mockResolvedValue(flagged());
  h.repeatOffenders.mockResolvedValue({ offenders: [offender], min_games: 2 });
  h.subjectCheck.mockResolvedValue({ job_id: 9, status: "queued" });
  h.subjectCancel.mockResolvedValue({ job_id: 9, status: "cancelled", cancel_requested: true });
  h.subjectReport.mockResolvedValue(subjectReport);
  h.job.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("FairPlayPage", () => {
  test("mounts with the heading and glossary while flagged requests are pending", () => {
    h.fairplayFlagged.mockReturnValue(new Promise(() => {}));
    h.repeatOffenders.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Fair-play — why an opponent gets flagged")).toBeInTheDocument();
    expect(screen.getByText("Understanding the signals")).toBeInTheDocument();
    expect(screen.queryByText("game(s) analyzed")).not.toBeInTheDocument();
    expect(screen.queryByText(/clean for now/)).not.toBeInTheDocument();
    expect(h.fairplayFlagged).toHaveBeenCalledWith("alice");
    expect(h.repeatOffenders).toHaveBeenCalledWith("alice");
  });

  test("flagged rejection surfaces the message; offender rejection is ignored", async () => {
    h.fairplayFlagged.mockRejectedValue(new Error("fairplay down"));
    h.repeatOffenders.mockRejectedValue(new Error("offenders down"));
    renderPage();
    expect(await screen.findByText("fairplay down")).toBeInTheDocument();
    expect(screen.queryByText(/offenders down/)).not.toBeInTheDocument();
  });

  test("clean result shows zero counts and the empty message without the reference pool", async () => {
    h.fairplayFlagged.mockResolvedValue(flagged({
      counts: { clear: 0, watch: 0, suspicious: 0, highly_suspicious: 0, unknown: 0 },
      flagged: [],
      reference: {
        games: 0, reference_games: 0, slots: 0, reference_slots: 0, bands: [],
      },
    }));
    h.repeatOffenders.mockResolvedValue({ offenders: [], min_games: 2 });
    renderPage();
    expect(await screen.findByText(
      "no flagged games — the fair-play pass is clean for now",
    )).toBeInTheDocument();
    expect(screen.getByText("game(s) analyzed")).toBeInTheDocument();
    expect(screen.queryByText("Repeat suspects — flagged in 2 or more games")).not.toBeInTheDocument();
    expect(screen.queryByText(/Reference pool —/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("reference-self-check")).not.toBeInTheDocument();
  });

  test("renders counts, reference pool, flagged games with signals and repeat offenders", async () => {
    const { container } = renderPage();
    expect(await screen.findByText("Flagged games — 1 game(s)")).toBeInTheDocument();

    const tile = (label: string) =>
      screen.getByText(label).closest("div")!.textContent ?? "";
    expect(tile("game(s) analyzed")).toContain("14");
    expect(tile("no flags")).toContain("10");
    expect(tile("worth a second look")).toContain("2");
    expect(tile("suspicious")).toContain("1");
    expect(tile("highly suspicious")).toContain("0");
    expect(tile("not enough data")).toContain("1");

    // own side uses the same scale (false-positive calibration)
    expect(screen.getByText("Your own side — same fair-play scale")).toBeInTheDocument();
    expect(tile("your side — analyzed")).toContain("10");
    expect(tile("your side — no flags")).toContain("8");
    expect(tile("your side — worth a look")).toContain("1");
    expect(tile("your side — suspicious")).toContain("1");
    expect(tile("your side — highly suspicious")).toContain("0");
    expect(tile("your side — insufficient data")).toContain("0");

    // reference pool band with slots > 0 is rendered
    expect(container.textContent).toContain(
      "Reference pool — 50 analyzed games, 200 from the Lichess sample");
    expect(container.textContent).toContain("1200–1399 · 20");
    expect(screen.getByTestId("reference-self-check").textContent)
      .toContain("Self-check: 1.3% of reference sides would be flagged (5 / 390)");

    // flagged game row
    expect(screen.getByText("CheaterX")).toBeInTheDocument();
    expect(screen.getByText("1600")).toBeInTheDocument();
    expect(container.textContent).toContain("Engine-perfect moves · strong");

    // repeat offenders
    expect(screen.getByText("Repeat suspects — flagged in 2 or more games")).toBeInTheDocument();
    expect(screen.getByText("RepeatGuy")).toBeInTheDocument();
    expect(container.textContent).toContain("flagged in 3 of 5");
  });

  test("clicking a flagged game or offender game calls onOpen with its id", async () => {
    const { onOpen } = renderPage();
    await screen.findByText("Flagged games — 1 game(s)");
    fireEvent.click(screen.getByRole("button", { name: "18/12/2026" }));
    expect(onOpen).toHaveBeenCalledWith(44);
    fireEvent.click(screen.getByRole("button", { name: "#11" }));
    expect(onOpen).toHaveBeenCalledWith(11);
    fireEvent.click(screen.getByRole("button", { name: "#12" }));
    expect(onOpen).toHaveBeenCalledWith(12);
  });

  test("subject check launches a check job and Stop cancels it with the job id", async () => {
    const user = userEvent.setup();
    h.subjectCheck.mockResolvedValue({ job_id: 21, status: "queued" });
    renderPage();
    await flushPromises();
    expect(screen.getByText("Flagged games — 1 game(s)")).toBeInTheDocument();

    const checks = screen.getAllByRole("button", { name: "Check this player" });
    await user.click(checks[1]);
    await flushPromises();

    expect(h.subjectCheck).toHaveBeenCalledWith("lichess", "RepeatGuy", 20);
    expect(screen.getByText("Subject check — RepeatGuy")).toBeInTheDocument();
    expect(screen.getByText(
      "Checking RepeatGuy — fetching their last 20 games…",
    )).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(h.subjectCancel).toHaveBeenCalledWith(21);

    await user.click(screen.getByRole("button", { name: "close" }));
    expect(screen.queryByText("Subject check — RepeatGuy")).not.toBeInTheDocument();
  });

  test("a completed subject check loads its report and opens a game", async () => {
    const user = userEvent.setup();
    h.subjectCheck.mockResolvedValue({ job_id: 22, status: "queued" });
    h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
    const { onOpen, container } = renderPage();
    await flushPromises();
    expect(screen.getByText("Flagged games — 1 game(s)")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: "Check this player" })[0]);
    await flushPromises();
    expect(screen.getByText(
      "Checking CheaterX — fetching their last 20 games…",
    )).toBeInTheDocument();

    // the background store polls the job after 500ms, then loads the report
    expect(await screen.findByText("Recent games checked", {}, { timeout: 2000 }))
      .toBeInTheDocument();

    expect(h.job).toHaveBeenCalledWith(22);
    expect(h.subjectReport).toHaveBeenCalledWith("chesscom", "CheaterX", 20);
    expect(screen.getByText("Subject check — CheaterX")).toBeInTheDocument();
    expect(screen.getByText("18/20")).toBeInTheDocument();
    expect(container.textContent).toContain("1 flagged game · 0.2 expected by chance");
    expect(screen.getByText("Per-game verdicts")).toBeInTheDocument();
    expect(screen.getByText(/18\/12\/2026 · W · 1600 · rapid/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /18\/12\/2026 · W · 1600 · rapid/ }));
    expect(onOpen).toHaveBeenCalledWith(44);
  });
});
