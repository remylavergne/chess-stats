// @vitest-environment jsdom
// Locks OpponentsPage (closed/gone account report tab): loading/error/empty
// states, watch status line, account cards with badges, scores and games
// (in-app open + original game link).
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  ClosedAccount, OpponentClosedReport, OpponentWatchStatus,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  opponentsWatch: vi.fn(),
  opponentsClosedReport: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      opponentsWatch: h.opponentsWatch,
      opponentsClosedReport: h.opponentsClosedReport,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { OpponentsPage } from "@/pages/OpponentsPage";

const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

function watchStatus(over: Partial<OpponentWatchStatus> = {}): OpponentWatchStatus {
  return {
    enabled: true,
    interval_hours: 168,
    last_sweep_utc: at("2026-12-20"),
    last_job: null,
    n: 0,
    open: 0,
    closed: 0,
    gone: 0,
    unknown: 0,
    countries_known: 0,
    countries_unchecked: 0,
    opponents_total: 0,
    ...over,
  };
}

function closedAccount(over: Partial<ClosedAccount> = {}): ClosedAccount {
  return {
    source: "chesscom",
    username: "BadGuy",
    status: "closed",
    status_detail: "closed: fair play",
    last_status_utc: at("2026-12-19"),
    last_checked_utc: at("2026-12-20"),
    country: "FR",
    games: [
      {
        game_id: 5,
        start_utc: at("2026-12-10"),
        time_class: "blitz",
        rated: 1,
        result: "win",
        url: "https://www.chess.com/game/live/5",
      },
    ],
    win: 1,
    loss: 0,
    draw: 0,
    ...over,
  };
}

function report(over: Partial<OpponentClosedReport> = {}): OpponentClosedReport {
  return { accounts: [], n_games: 0, ...over };
}

function renderPage() {
  const onOpen = vi.fn();
  const { container } = render(
    <LangProvider>
      <OpponentsPage onOpen={onOpen} />
    </LangProvider>,
  );
  return { onOpen, container };
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.opponentsWatch.mockResolvedValue(watchStatus());
  h.opponentsClosedReport.mockResolvedValue(report());
});

describe("OpponentsPage", () => {
  test("renders the heading while both requests are pending and calls both report endpoints", () => {
    h.opponentsWatch.mockReturnValue(new Promise(() => {}));
    h.opponentsClosedReport.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Opponents — account watch")).toBeInTheDocument();
    expect(screen.queryByText(/Closed \/ gone accounts/)).not.toBeInTheDocument();
    expect(screen.queryByText(/clean/)).not.toBeInTheDocument();
    expect(h.opponentsWatch).toHaveBeenCalledWith();
    expect(h.opponentsClosedReport).toHaveBeenCalledWith();
  });

  test("report rejection surfaces its message; watch rejection is ignored", async () => {
    h.opponentsWatch.mockRejectedValue(new Error("watch down"));
    h.opponentsClosedReport.mockRejectedValue(new Error("report down"));
    renderPage();
    expect(await screen.findByText("report down")).toBeInTheDocument();
    expect(screen.queryByText(/watch down/)).not.toBeInTheDocument();
  });

  test("nothing checked yet shows the prompt to enable the watch", async () => {
    h.opponentsWatch.mockResolvedValue(watchStatus({
      last_sweep_utc: null, n: 0,
    }));
    h.opponentsClosedReport.mockResolvedValue(report());
    renderPage();
    expect(await screen.findByText(
      "nothing checked yet — turn the watch on (or run it once) in Settings",
    )).toBeInTheDocument();
    expect(screen.queryByText(/opponent account\(s\) on record/)).not.toBeInTheDocument();
  });

  test("a checked-but-clean watch shows the record counts and last check", async () => {
    h.opponentsWatch.mockResolvedValue(watchStatus({
      n: 5, open: 4, closed: 1, gone: 0, unknown: 0,
      last_sweep_utc: at("2026-12-20"),
    }));
    h.opponentsClosedReport.mockResolvedValue(report());
    const { container } = renderPage();
    expect(await screen.findByText(
      "no closed or gone opponent account — the watch is clean",
    )).toBeInTheDocument();
    expect(container.textContent).toContain("5 opponent account(s) on record");
    expect(container.textContent).toContain("open 4");
    expect(container.textContent).toContain("closed 1");
    expect(container.textContent).toContain("unknown 0");
    expect(container.textContent).toContain("last check 20/12/2026");
  });

  test("renders closed and gone accounts with badges, scores, games, links and opens games", async () => {
    const user = userEvent.setup();
    const gone: ClosedAccount = {
      source: "lichess",
      username: "Vanished",
      status: "gone",
      status_detail: null,
      last_status_utc: null,
      last_checked_utc: null,
      country: null,
      games: [
        {
          game_id: 9,
          start_utc: null,
          time_class: "bullet",
          rated: 0,
          result: "loss",
          url: null,
        },
      ],
      win: 0,
      loss: 1,
      draw: 0,
    };
    h.opponentsWatch.mockResolvedValue(watchStatus({
      n: 12, open: 10, closed: 1, gone: 1, unknown: 0,
    }));
    h.opponentsClosedReport.mockResolvedValue(report({
      accounts: [closedAccount(), gone],
      n_games: 2,
    }));
    const { onOpen, container } = renderPage();

    expect(await screen.findByText(
      "Closed / gone accounts — 2 game(s) you played against them",
    )).toBeInTheDocument();
    expect(screen.getByText("BadGuy")).toBeInTheDocument();
    expect(screen.getByText("Vanished")).toBeInTheDocument();
    // the closed account carries FR -> one flag; the gone account has no country
    const badFlag = screen.getByText("BadGuy").parentElement!.querySelector(".fi-fr");
    expect(badFlag).toHaveAttribute("title", "France");
    expect(screen.getByText("Vanished").parentElement!.querySelector(".fi")).toBeNull();
    expect(container.querySelectorAll(".fi")).toHaveLength(1);
    expect(screen.getByTitle(
      "opponent account watch: this handle is closed on chess.com",
    )).toBeInTheDocument();
    expect(screen.getByTitle(
      "opponent account watch: this handle no longer exists on lichess (deleted)",
    )).toBeInTheDocument();
    expect(screen.getByText("1–0–0")).toBeInTheDocument();
    expect(screen.getByText("0–1–0")).toBeInTheDocument();
    expect(container.textContent).toContain("blitz · win");
    expect(container.textContent).toContain("bullet · casual · loss");

    const link = screen.getByRole("link", { name: /chess\.com/ });
    expect(link).toHaveAttribute("href", "https://www.chess.com/game/live/5");
    expect(link).toHaveAttribute("target", "_blank");

    await user.click(screen.getByRole("button", { name: "10/12/2026" }));
    expect(onOpen).toHaveBeenCalledWith(5);
    await user.click(screen.getByRole("button", { name: "#9" }));
    expect(onOpen).toHaveBeenCalledWith(9);
  });
});
