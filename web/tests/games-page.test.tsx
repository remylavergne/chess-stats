// @vitest-environment jsdom
// Regression tests for GamesPage: loading/empty/error states, data rendering,
// filters, debounced search, favorites, visit marking, pager and onOpen.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type { GameRow, GamesStats, RepeatOffender } from "@/lib/api";
import { GamesPage } from "@/pages/GamesPage";
import { LangProvider } from "@/lib/i18n";
import { SyncProvider } from "@/components/SyncIndicator";

const h = vi.hoisted(() => ({
  games: vi.fn(),
  gamesCount: vi.fn(),
  gamesStats: vi.fn(),
  repeatOffenders: vi.fn(),
  visitAll: vi.fn(),
  refresh: vi.fn(),
  favorite: vi.fn(),
  unfavorite: vi.fn(),
  syncStatus: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

const STATS: GamesStats = {
  games: 20, wins: 10, draws: 5, losses: 5,
  chesscom_games: 15, lichess_games: 5,
  score_pct: 62.5, avg_accuracy: 80.5,
  avg_lichess_accuracy: 78.2, errors_per_game: 2.1,
};

const game = (o: Partial<GameRow> = {}): GameRow => ({
  id: 1, source: "chesscom", source_game_id: "g1", rules: "chess",
  time_class: "blitz", time_control: "300+0",
  start_utc: Date.UTC(2026, 0, 1, 12), end_utc: Date.UTC(2026, 0, 1, 12, 10),
  result: "white", plies: 42, rated: 1, termination: "Normal",
  white_rating: 1500, black_rating: 1520,
  white: "Alice", black: "Bob", analyzed: 1,
  opening_eco: "C42", opening_name: "Petrov Defense",
  my_color: "white", accuracy: 82.5, lichess_accuracy: 80.1,
  blunders: 1, mistakes: 2, debriefed: 0, moments: 0,
  last_opened_utc: null, favorited: 0,
  fair_play_level: "clear", fair_play_level_loose: "clear",
  opponent_watch_status: null, opp_country: null,
  ...o,
});

const offender = (o: Partial<RepeatOffender> = {}): RepeatOffender => ({
  source: "chesscom", username: "shady", rating: 1600,
  flagged: 2, games: 3, worst_level: "watch", game_ids: [1, 2],
  ...o,
});

function renderPage(onOpen = vi.fn(), user = "alice") {
  const view = render(
    <LangProvider>
      <SyncProvider onDoneClick={() => {}}>
        <GamesPage user={user} onOpen={onOpen} />
      </SyncProvider>
    </LangProvider>,
  );
  return { ...view, onOpen };
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.games.mockResolvedValue([]);
  h.gamesCount.mockResolvedValue({ count: 0, filtered: 0, unseen: 0, faved: 0 });
  h.gamesStats.mockResolvedValue(STATS);
  h.repeatOffenders.mockResolvedValue({ offenders: [], min_games: 2 });
  h.visitAll.mockResolvedValue({ ok: true, marked: 0 });
  h.refresh.mockResolvedValue({ job_id: 1 });
  h.favorite.mockResolvedValue({ ok: true });
  h.unfavorite.mockResolvedValue({ ok: true });
  h.syncStatus.mockResolvedValue(null);
});

describe("GamesPage", () => {
  test("shows initial loading/empty state then renders loaded games", async () => {
    const pending = Promise.withResolvers<GameRow[]>();
    h.games.mockReturnValue(pending.promise);

    const { onOpen } = renderPage();

    // loading state before the games promise settles
    expect(screen.getByPlaceholderText("opponent / opening…")).toBeInTheDocument();
    expect(screen.getByText("no games yet — hit refresh to fetch.")).toBeInTheDocument();
    expect(h.games).toHaveBeenCalledWith({ account: "alice", limit: 12, offset: 0 });
    expect(h.gamesCount).toHaveBeenCalledWith({ account: "alice" });
    expect(h.gamesStats).toHaveBeenCalledWith("alice", undefined);
    expect(h.repeatOffenders).toHaveBeenCalledWith("alice");

    await act(async () => { pending.resolve([game()]); });

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("Petrov Defense")).toBeInTheDocument();
    expect(screen.getByText("82.5")).toBeInTheDocument();
    expect(screen.queryByText("no games yet — hit refresh to fetch.")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("Bob").closest("button")!);
    expect(onOpen).toHaveBeenCalledWith(1);
  });

  test("api rejection does not crash and refresh failure surfaces an error message", async () => {
    h.games.mockRejectedValue(new Error("games down"));
    h.gamesCount.mockRejectedValue(new Error("count down"));
    h.gamesStats.mockRejectedValue(new Error("stats down"));
    h.repeatOffenders.mockRejectedValue(new Error("offenders down"));
    h.refresh.mockRejectedValue(new Error("boom"));

    renderPage();

    expect(await screen.findByText("no games yet — hit refresh to fetch.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("opponent / opening…")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(h.refresh).toHaveBeenCalledWith("alice");
    expect(await screen.findByText("refresh failed: Error: boom")).toBeInTheDocument();
  });

  test("empty state with zero counts", async () => {
    renderPage();
    expect(await screen.findByText("no games yet — hit refresh to fetch.")).toBeInTheDocument();
    expect(screen.getByText("0 of 0", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /prev/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
  });

  test("happy path renders stats, repeat offenders and rows", async () => {
    h.games.mockResolvedValue([
      game(),
      game({ id: 2, white: "Carol", my_color: "black", result: "black", opening_name: "Sicilian Defense", opening_eco: "B20", accuracy: 71.2, favorited: 1 }),
    ]);
    h.gamesCount.mockResolvedValue({ count: 20, filtered: 20, unseen: 2, faved: 1 });
    h.gamesStats.mockResolvedValue({ ...STATS, games: 20 });
    h.repeatOffenders.mockResolvedValue({ offenders: [offender()], min_games: 2 });

    renderPage();

    expect(await screen.findByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("Carol")).toBeInTheDocument();
    expect(screen.getByText("Sicilian Defense")).toBeInTheDocument();
    // stats strip
    expect(screen.getByText("20 games")).toBeInTheDocument();
    expect(screen.getByText("62.5%")).toBeInTheDocument();
    expect(screen.getByText("avg acc")).toBeInTheDocument();
    // unseen + faved counts
    expect(screen.getByTitle("games you have not opened yet")).toHaveTextContent("2 unseen");
    expect(screen.getByTitle("games you starred")).toHaveTextContent("1 faved");
    // repeat offender chip
    expect(screen.getByText("repeat suspects")).toBeInTheDocument();
    expect(screen.getByText("shady")).toBeInTheDocument();
    expect(screen.getByText("shady").closest("button")).toHaveTextContent("2/3");
    // pager reflects filtered count
    expect(screen.getByText(/1–2 of 20/)).toBeInTheDocument();
  });

  test("speed filter refetches with time_class and stats with time class", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    const speed = screen.getByRole("group", { name: "speed" });
    await userEvent.click(within(speed).getByRole("button", { name: "blitz" }));

    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", time_class: "blitz", limit: 12, offset: 0,
      });
    });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", time_class: "blitz",
    });
    expect(h.gamesStats).toHaveBeenLastCalledWith("alice", "blitz");
    // filter active changes the empty-state wording
    expect(screen.getByText("no games match the filters — ✕ clear all to reset")).toBeInTheDocument();
  });

  test("result filter, clear all resets every filter", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 1, filtered: 1, unseen: 0, faved: 0 });
    renderPage();
    await screen.findByText("Bob");

    const result = screen.getByRole("group", { name: "result" });
    await userEvent.click(within(result).getByRole("button", { name: "win" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", result: "win", limit: 12, offset: 0,
      });
    });

    await userEvent.click(screen.getByRole("button", { name: /clear all/i }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 0 });
    });
  });

  test("debounced search query refetches after 300ms", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");
    const user = userEvent.setup();

    await user.type(screen.getByPlaceholderText("opponent / opening…"), "petrov");

    // not fired per keystroke: still the initial request right after typing
    expect(h.games).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", q: "petrov", limit: 12, offset: 0,
      });
    }, { timeout: 1500 });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", q: "petrov",
    });
  });

  test("favorite and unfavorite call the matching api", async () => {
    h.games.mockResolvedValue([
      game(),
      game({ id: 2, white: "Carol", my_color: "black", result: "black", favorited: 1 }),
    ]);
    renderPage();
    await screen.findByText("Bob");

    await userEvent.click(screen.getAllByTitle("favorite")[0]);
    expect(h.favorite).toHaveBeenCalledWith(1, "alice");
    expect(h.unfavorite).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getAllByTitle("unfavorite")).toHaveLength(2);
    });

    await userEvent.click(screen.getAllByTitle("unfavorite")[1]);
    expect(h.unfavorite).toHaveBeenCalledWith(2, "alice");
  });

  test("mark all as seen calls visitAll and reloads the list", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 1, filtered: 1, unseen: 1, faved: 0 });
    renderPage();
    await screen.findByText("Bob");
    const callsBefore = h.games.mock.calls.length;

    await userEvent.click(screen.getByRole("button", { name: /mark all as seen/i }));
    expect(h.visitAll).toHaveBeenCalledWith("alice");

    await waitFor(() => {
      expect(h.games.mock.calls.length).toBe(callsBefore + 1);
    });
    expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 0 });
  });

  test("unseen stat button filters to unseen games", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 3, filtered: 3, unseen: 2, faved: 0 });
    renderPage();
    await screen.findByText("Bob");

    await userEvent.click(screen.getByTitle("games you have not opened yet"));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", seen: "new", limit: 12, offset: 0,
      });
    });
  });

  test("next/prev pager changes offset", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 30, filtered: 30, unseen: 0, faved: 0 });
    renderPage();
    await screen.findByText("Bob");

    const next = screen.getByRole("button", { name: /next/i });
    const prev = screen.getByRole("button", { name: /prev/i });
    expect(prev).toBeDisabled();
    await userEvent.click(next);
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 12 });
    });
    expect(prev).toBeEnabled();
  });

  test("refresh button starts a sync job", async () => {
    h.refresh.mockResolvedValue({ job_id: 7 });
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(h.refresh).toHaveBeenCalledWith("alice");
    expect(h.syncStatus).toHaveBeenCalled();
  });

  test("every filter chip sends its exact query param and switching back to all removes it", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    const cases: {
      group: string;
      option: string | RegExp;
      key: string;
      value: string;
    }[] = [
      { group: "site", option: /chess\.com/, key: "site", value: "chesscom" },
      { group: "site", option: /lichess/, key: "site", value: "lichess" },
      { group: "type", option: "rated", key: "rated", value: "rated" },
      { group: "type", option: "unrated", key: "rated", value: "unrated" },
      { group: "opp", option: "flagged", key: "flag", value: "flagged" },
      { group: "opp", option: "clean", key: "flag", value: "clear" },
      { group: "opp", option: "closed", key: "flag", value: "closed" },
      { group: "opp", option: "gone", key: "flag", value: "gone" },
      { group: "engine", option: "analyzed", key: "analysis", value: "analyzed" },
      { group: "engine", option: "not analyzed", key: "analysis", value: "pending" },
      { group: "coach", option: "debriefed", key: "debrief", value: "has" },
      { group: "coach", option: "needs debrief", key: "debrief", value: "none" },
      { group: "seen", option: "unseen", key: "seen", value: "new" },
      { group: "seen", option: "opened", key: "seen", value: "seen" },
      { group: "fav", option: "fav", key: "fav", value: "fav" },
    ];

    for (const c of cases) {
      const group = screen.getByRole("group", { name: c.group });
      await userEvent.click(within(group).getByRole("button", { name: c.option }));

      await waitFor(() => {
        expect(h.games).toHaveBeenLastCalledWith({
          account: "alice", [c.key]: c.value, limit: 12, offset: 0,
        });
      });
      expect(h.gamesCount).toHaveBeenLastCalledWith({
        account: "alice", [c.key]: c.value,
      });
      expect(h.gamesStats).toHaveBeenLastCalledWith("alice", undefined);

      await userEvent.click(within(group).getByRole("button", { name: "all" }));
      await waitFor(() => {
        expect(h.games).toHaveBeenLastCalledWith({
          account: "alice", limit: 12, offset: 0,
        });
      });
      expect(h.gamesCount).toHaveBeenLastCalledWith({ account: "alice" });
      expect(h.gamesStats).toHaveBeenLastCalledWith("alice", undefined);
    }
  });

  test("opp closed then gone chips send flag=closed then flag=gone", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    const opp = screen.getByRole("group", { name: "opp" });
    await userEvent.click(within(opp).getByRole("button", { name: "closed" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", flag: "closed", limit: 12, offset: 0,
      });
    });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", flag: "closed",
    });

    await userEvent.click(within(opp).getByRole("button", { name: "gone" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", flag: "gone", limit: 12, offset: 0,
      });
    });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", flag: "gone",
    });
  });

  test("clear all resets every chip and search and refetches unfiltered", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    const click = async (groupName: string, option: string | RegExp) => {
      await userEvent.click(
        within(screen.getByRole("group", { name: groupName }))
          .getByRole("button", { name: option }),
      );
    };
    await click("speed", "blitz");
    await click("site", /lichess/);
    await click("type", "unrated");
    await click("result", "win");
    await click("opp", "flagged");
    await click("engine", "analyzed");
    await click("coach", "debriefed");
    await click("seen", "opened");
    await click("fav", "fav");

    const input = screen.getByPlaceholderText("opponent / opening…");
    await userEvent.type(input, "petrov");
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith(expect.objectContaining({ q: "petrov" }));
    }, { timeout: 1500 });

    await userEvent.click(screen.getByRole("button", { name: /clear all/i }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", limit: 12, offset: 0,
      });
    }, { timeout: 1500 });
    expect(h.gamesCount).toHaveBeenLastCalledWith({ account: "alice" });
    expect(h.gamesStats).toHaveBeenLastCalledWith("alice", undefined);

    expect(input).toHaveValue("");
    for (const name of ["speed", "site", "type", "result", "opp", "engine", "coach", "seen", "fav"]) {
      const group = screen.getByRole("group", { name });
      expect(within(group).getByRole("button", { name: "all" })).toHaveAttribute("aria-pressed", "true");
    }
  });

  test("clear-search button clears the input and refetches without q after debounce", async () => {
    renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");
    const input = screen.getByPlaceholderText("opponent / opening…");
    const user = userEvent.setup();

    await user.type(input, "petrov");
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", q: "petrov", limit: 12, offset: 0,
      });
    }, { timeout: 1500 });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", q: "petrov",
    });

    await user.click(screen.getByTitle("clear search"));
    expect(input).toHaveValue("");
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", limit: 12, offset: 0,
      });
    }, { timeout: 1500 });
    expect(h.gamesCount).toHaveBeenLastCalledWith({ account: "alice" });
  });

  test("filter state persists across remount and is sent on mount", async () => {
    const first = renderPage();
    await screen.findByText("no games yet — hit refresh to fetch.");

    const result = screen.getByRole("group", { name: "result" });
    await userEvent.click(within(result).getByRole("button", { name: "win" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", result: "win", limit: 12, offset: 0,
      });
    });
    const opp = screen.getByRole("group", { name: "opp" });
    await userEvent.click(within(opp).getByRole("button", { name: "flagged" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", result: "win", flag: "flagged", limit: 12, offset: 0,
      });
    });

    expect(JSON.parse(localStorage.getItem("chessstats.games.result") ?? "null")).toBe("win");
    expect(JSON.parse(localStorage.getItem("chessstats.games.flag") ?? "null")).toBe("flagged");

    first.unmount();
    h.games.mockClear();
    h.gamesCount.mockClear();
    renderPage();

    await waitFor(() => {
      expect(h.games).toHaveBeenCalledWith({
        account: "alice", result: "win", flag: "flagged", limit: 12, offset: 0,
      });
    });
    expect(h.gamesCount).toHaveBeenCalledWith({
      account: "alice", result: "win", flag: "flagged",
    });
  });

  test("changing a filter after paging resets offset to 0", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 30, filtered: 30, unseen: 0, faved: 0 });
    renderPage();
    await screen.findByText("Bob");

    await userEvent.click(screen.getByRole("button", { name: /next/i }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 12 });
    });

    const type = screen.getByRole("group", { name: "type" });
    await userEvent.click(within(type).getByRole("button", { name: "rated" }));
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({
        account: "alice", rated: "rated", limit: 12, offset: 0,
      });
    });
    expect(h.gamesCount).toHaveBeenLastCalledWith({
      account: "alice", rated: "rated",
    });
    expect(screen.getByRole("button", { name: /prev/i })).toBeDisabled();
  });

  test("row flag renders ISO fr and special XW with FR title", async () => {
    localStorage.setItem("chessstats.lang", "fr");
    h.games.mockResolvedValue([
      game({ id: 1, black: "Pierre", opp_country: "fr" }),
      game({ id: 2, black: "Rhys", opp_country: "XW" }),
    ]);
    renderPage();
    await screen.findByText("Pierre");
    expect(screen.getByText("Rhys")).toBeInTheDocument();

    const fr = document.querySelector(".fi-fr");
    expect(fr).not.toBeNull();
    expect(fr).toHaveAttribute("title", "France");

    const wales = document.querySelector(".fi-gb-wls");
    expect(wales).not.toBeNull();
    expect(wales).toHaveAttribute("title", "Pays de Galles");
  });

  test("unrated row renders the UNRATED badge", async () => {
    h.games.mockResolvedValue([
      game({ id: 1, black: "Bob", rated: 0 }),
      game({ id: 2, black: "Carol", rated: 1 }),
    ]);
    renderPage();
    await screen.findByText("Bob");

    const bobCard = screen.getByText("Bob").closest("button")!;
    expect(within(bobCard).getByTitle("unrated")).toHaveTextContent("unrated");
    const carolCard = screen.getByText("Carol").closest("button")!;
    expect(within(carolCard).queryByTitle("unrated")).not.toBeInTheDocument();
  });

  test("opponent watch closed/gone rows render the watch badge title", async () => {
    h.games.mockResolvedValue([
      game({ id: 1, black: "ClosedGuy", source: "chesscom", opponent_watch_status: "closed" }),
      game({ id: 2, black: "GoneGuy", source: "lichess", opponent_watch_status: "gone" }),
    ]);
    renderPage();
    await screen.findByText("ClosedGuy");
    expect(screen.getByText("GoneGuy")).toBeInTheDocument();

    expect(screen.getByTitle("opponent account watch: this handle is closed on chess.com"))
      .toHaveTextContent("closed");
    expect(screen.getByTitle("opponent account watch: this handle no longer exists on lichess (deleted)"))
      .toHaveTextContent("gone");
  });

  test("filters show the x of y games header when active", async () => {
    h.games.mockResolvedValue([game()]);
    h.gamesCount.mockResolvedValue({ count: 20, filtered: 7, unseen: 0, faved: 0 });
    renderPage();
    await screen.findByText("Bob");

    expect(screen.queryByText("7 of 20 games")).not.toBeInTheDocument();
    const opp = screen.getByRole("group", { name: "opp" });
    await userEvent.click(within(opp).getByRole("button", { name: "flagged" }));
    expect(await screen.findByText("7 of 20 games")).toBeInTheDocument();
  });
});
