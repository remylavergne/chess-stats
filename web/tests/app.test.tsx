// @vitest-environment jsdom
// Regression tests for the App shell: login picker, profile creation wizard,
// signed-in shell + GamesPage, account switching, lazy tab navigation, nav
// badges/seen acknowledgement, theme switching and offline robustness.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Account, GamesStats, NavBadgesResponse, RepeatOffender, SettingsResponse,
} from "@/lib/api";
import App from "@/App";
import { LangProvider } from "@/lib/i18n";

const h = vi.hoisted(() => ({
  accounts: vi.fn(),
  games: vi.fn(),
  gamesCount: vi.fn(),
  gamesStats: vi.fn(),
  repeatOffenders: vi.fn(),
  navBadges: vi.fn(),
  navSeen: vi.fn(),
  settings: vi.fn(),
  syncStatus: vi.fn(),
  refresh: vi.fn(),
  visit: vi.fn(),
  favorite: vi.fn(),
  unfavorite: vi.fn(),
  createProfile: vi.fn(),
  linkSession: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

// Lazy page modules are stubbed so tab navigation is fast and page-specific
// API work does not leak into shell tests. GamesPage stays real.
vi.mock("@/pages/GamePage", () => ({ GamePage: () => "GamePageStub" }));
vi.mock("@/pages/DashboardPage", () => ({ DashboardPage: () => "DashboardPageStub" }));
vi.mock("@/pages/DeepAnalysisPage", () => ({ DeepAnalysisPage: () => "DeepAnalysisPageStub" }));
vi.mock("@/pages/HabitsPage", () => ({ HabitsPage: () => "HabitsPageStub" }));
vi.mock("@/pages/DrillsPage", () => ({ DrillsPage: () => "DrillsPageStub" }));
vi.mock("@/pages/CoachPage", () => ({ CoachPage: () => "CoachPageStub" }));
vi.mock("@/pages/OpponentsPage", () => ({ OpponentsPage: () => "OpponentsPageStub" }));
vi.mock("@/pages/FairPlayPage", () => ({ FairPlayPage: () => "FairPlayPageStub" }));
vi.mock("@/pages/JourneyPage", () => ({ JourneyPage: () => "JourneyPageStub" }));
vi.mock("@/pages/SettingsPage", () => ({ SettingsPage: () => "SettingsPageStub" }));
vi.mock("@/pages/OpeningsPage", () => ({ OpeningsPage: () => "OpeningsPageStub" }));

const accountsFixture: Account[] = [
  {
    self_player_id: 1, username: "alice", display_name: "alice",
    chesscom_username: "alice_cc", lichess_username: null,
    games: 12, chesscom_games: 12, lichess_games: 0, last_utc: null,
  },
  {
    self_player_id: 2, username: null, display_name: "bob",
    chesscom_username: null, lichess_username: null,
    games: 0, chesscom_games: 0, lichess_games: 0, last_utc: null,
  },
];

const emptyStats: GamesStats = {
  games: 0, wins: 0, draws: 0, losses: 0,
  chesscom_games: 0, lichess_games: 0,
  score_pct: null, avg_accuracy: null,
  avg_lichess_accuracy: null, errors_per_game: null,
};

const emptyBadges: NavBadgesResponse = {
  badges: {
    drills: { count: 0, new: 0 },
    opponents: { count: 0, new: 0 },
    fairplay: { count: 0, new: 0 },
  },
};

const settingsResponse = { settings: { language: "en" } } as unknown as SettingsResponse;

function renderApp() {
  return render(
    <LangProvider>
      <App />
    </LangProvider>,
  );
}

function stubMatchMedia(matches = false) {
  const mq = {
    matches, media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  window.matchMedia = vi.fn().mockImplementation(() => mq as unknown as MediaQueryList);
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.accounts.mockResolvedValue(accountsFixture);
  h.games.mockResolvedValue([]);
  h.gamesCount.mockResolvedValue({ count: 0, filtered: 0, unseen: 0, faved: 0 });
  h.gamesStats.mockResolvedValue(emptyStats);
  h.repeatOffenders.mockResolvedValue({ offenders: [] as RepeatOffender[], min_games: 2 });
  h.navBadges.mockResolvedValue(emptyBadges);
  h.navSeen.mockResolvedValue({ badge: "drills", count: 0, new: 0 });
  h.settings.mockResolvedValue(settingsResponse);
  h.syncStatus.mockResolvedValue(null);
  h.refresh.mockResolvedValue({ job_id: 1 });
  h.visit.mockResolvedValue({ ok: true });
  h.favorite.mockResolvedValue({ ok: true });
  h.unfavorite.mockResolvedValue({ ok: true });
  h.createProfile.mockResolvedValue({ self_player_id: 3, display_name: "newuser", names: {} });
  h.linkSession.mockResolvedValue({ self_player_id: 3, names: {} });

  stubMatchMedia(false);
  // jsdom lacks pointer-capture & scrollIntoView used by Radix Select
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  document.documentElement.classList.remove("dark");
});

describe("App shell", () => {
  test("login picker lists accounts and selecting one sets localStorage and enters the shell", async () => {
    renderApp();

    expect(h.accounts).toHaveBeenCalled();
    expect(await screen.findByText("libraries on this server")).toBeInTheDocument();
    const aliceBtn = screen.getByRole("button", { name: /alice/ });
    expect(aliceBtn).toHaveTextContent("alice_cc");
    expect(aliceBtn).toHaveTextContent("12 games");
    const bobBtn = screen.getByRole("button", { name: /bob/ });
    expect(bobBtn).toHaveTextContent("no handle linked yet");

    await userEvent.click(aliceBtn);

    expect(localStorage.getItem("chessstats.user")).toBe("alice");
    // signed-in shell: nav + real games page
    expect(await screen.findByPlaceholderText("opponent / opening…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "switch account" })).toHaveTextContent("alice");
    // per-account settings pulled after sign-in, games + badges fetched for alice
    await waitFor(() => {
      expect(h.settings).toHaveBeenCalledWith("alice");
      expect(h.navBadges).toHaveBeenCalledWith("alice");
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 0 });
    });
    expect(h.gamesCount).toHaveBeenLastCalledWith({ account: "alice" });
    expect(h.gamesStats).toHaveBeenLastCalledWith("alice", undefined);
    expect(h.repeatOffenders).toHaveBeenLastCalledWith("alice");
    expect(h.syncStatus).toHaveBeenCalled();
    // accounts re-fetched when the current account changed
    expect(h.accounts.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test("creating a profile calls createProfile, links a handle, then opens the app", async () => {
    h.accounts.mockResolvedValue([]);
    renderApp();

    const nameInput = await screen.findByPlaceholderText("your profile name");
    const createBtn = screen.getByRole("button", { name: "create" });
    expect(createBtn).toBeDisabled();

    await userEvent.type(nameInput, "newuser");
    await userEvent.click(createBtn);
    expect(h.createProfile).toHaveBeenCalledWith("newuser");

    expect(await screen.findByText("profile “newuser” created — add your usernames")).toBeInTheDocument();
    expect(localStorage.getItem("chessstats.user")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /link a chess\.com username/i }));
    const handleInput = screen.getByPlaceholderText("chess.com username");
    await userEvent.type(handleInput, "bob_cc");
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    await waitFor(() => {
      expect(h.linkSession).toHaveBeenCalledWith("newuser", "bob_cc", "chesscom");
    });
    expect(await screen.findByText("bob_cc")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "open the app" }));
    expect(localStorage.getItem("chessstats.user")).toBe("newuser");
    expect(await screen.findByPlaceholderText("opponent / opening…")).toBeInTheDocument();
  });

  test("profile creation failure shows the error and stays on login", async () => {
    h.accounts.mockResolvedValue([]);
    h.createProfile.mockRejectedValue(new Error("profile already exists"));
    renderApp();

    const nameInput = await screen.findByPlaceholderText("your profile name");
    await userEvent.type(nameInput, "dup");
    await userEvent.click(screen.getByRole("button", { name: "create" }));

    expect(await screen.findByText("profile already exists")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("your profile name")).toBeEnabled();
    expect(localStorage.getItem("chessstats.user")).toBeNull();
  });

  test("login screen stays usable when the accounts fetch fails", async () => {
    h.accounts.mockRejectedValue(new Error("offline"));
    renderApp();

    expect(await screen.findByPlaceholderText("your profile name")).toBeInTheDocument();
    expect(screen.queryByText("libraries on this server")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "create" })).toBeDisabled();
  });

  test("signed-in shell renders nav and GamesPage and survives an accounts fetch failure", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.accounts.mockRejectedValue(new Error("offline"));
    renderApp();

    expect(await screen.findByPlaceholderText("opponent / opening…")).toBeInTheDocument();
    expect(screen.getByText("no games yet — hit refresh to fetch.")).toBeInTheDocument();
    // every nav section is present
    for (const label of [
      "games", "dashboard", "journey", "analysis", "patterns", "openings",
      "drills", "coach", "opponents", "fair-play", "settings",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    // no-handles banner stays hidden because the account list failed to load
    expect(screen.queryByText(/No username linked yet/)).not.toBeInTheDocument();
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 0 });
      expect(h.navBadges).toHaveBeenCalledWith("alice");
    });
  });

  test("switching account updates localStorage and reloads per-account data", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "alice", limit: 12, offset: 0 });
    });
    const accountsCalls = h.accounts.mock.calls.length;

    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    await userEvent.click(await screen.findByRole("option", { name: /bob/ }));

    expect(localStorage.getItem("chessstats.user")).toBe("bob");
    await waitFor(() => {
      expect(h.games).toHaveBeenLastCalledWith({ account: "bob", limit: 12, offset: 0 });
      expect(h.gamesCount).toHaveBeenLastCalledWith({ account: "bob" });
      expect(h.gamesStats).toHaveBeenLastCalledWith("bob", undefined);
      expect(h.navBadges).toHaveBeenCalledWith("bob");
      expect(h.settings).toHaveBeenCalledWith("bob");
      expect(h.accounts.mock.calls.length).toBeGreaterThan(accountsCalls);
    });
  });

  test("nav tab clicks render the matching lazy page", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    const cases: [string, string][] = [
      ["dashboard", "DashboardPageStub"],
      ["journey", "JourneyPageStub"],
      ["analysis", "DeepAnalysisPageStub"],
      ["patterns", "HabitsPageStub"],
      ["openings", "OpeningsPageStub"],
      ["drills", "DrillsPageStub"],
      ["coach", "CoachPageStub"],
      ["opponents", "OpponentsPageStub"],
      ["fair-play", "FairPlayPageStub"],
      ["settings", "SettingsPageStub"],
    ];
    for (const [tab, marker] of cases) {
      await userEvent.click(screen.getByRole("button", { name: tab }));
      expect(await screen.findByText(marker)).toBeInTheDocument();
    }

    // back to games renders the real GamesPage again
    await userEvent.click(screen.getByRole("button", { name: "games" }));
    expect(await screen.findByPlaceholderText("opponent / opening…")).toBeInTheDocument();
    expect(screen.queryByText("SettingsPageStub")).not.toBeInTheDocument();
  });

  test("nav badges display new counts and entering a tab acknowledges them via navSeen", async () => {
    localStorage.setItem("chessstats.user", "alice");
    const badgeResponse: NavBadgesResponse = {
      badges: {
        drills: { count: 12, new: 3 },
        opponents: { count: 5, new: 1 },
        fairplay: { count: 2, new: 4 },
      },
    };
    h.navBadges.mockResolvedValue(badgeResponse);
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    expect(await screen.findByTitle("3 new drills due")).toHaveTextContent("3");
    expect(screen.getByTitle("1 new closed / gone opponent account(s)")).toHaveTextContent("1");
    expect(screen.getByTitle("4 new suspicious or worse opponent(s)")).toHaveTextContent("4");
    expect(h.navBadges).toHaveBeenCalledWith("alice");
    expect(h.navSeen).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /drills/ }));

    expect(await screen.findByText("DrillsPageStub")).toBeInTheDocument();
    await waitFor(() => {
      expect(h.navSeen).toHaveBeenCalledWith("alice", "drills");
      expect(h.navBadges.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    // the acknowledged tab badge is cleared; the other tabs keep theirs
    await waitFor(() => {
      expect(screen.queryByTitle("3 new drills due")).not.toBeInTheDocument();
    });
    expect(screen.getByTitle("1 new closed / gone opponent account(s)")).toHaveTextContent("1");
    expect(screen.getByTitle("4 new suspicious or worse opponent(s)")).toHaveTextContent("4");
  });

  test("theme select toggles the dark class and persists the mode", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    expect(document.documentElement).not.toHaveClass("dark");

    await userEvent.click(screen.getByRole("combobox", { name: "theme" }));
    await userEvent.click(await screen.findByRole("option", { name: /dark mode/i }));

    expect(document.documentElement).toHaveClass("dark");
    expect(localStorage.getItem("chessstats.theme")).toBe('"dark"');

    await userEvent.click(screen.getByRole("combobox", { name: "theme" }));
    await userEvent.click(await screen.findByRole("option", { name: /light mode/i }));

    expect(document.documentElement).not.toHaveClass("dark");
    expect(localStorage.getItem("chessstats.theme")).toBe('"light"');
  });
});
