// @vitest-environment jsdom
// Regression tests for the App shell: login picker, profile creation wizard,
// signed-in shell + GamesPage, account switching, lazy tab navigation, nav
// badges/seen acknowledgement, theme switching and offline robustness.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Account, GamesStats, NavBadgesResponse, ReferenceStatus, RepeatOffender,
  SettingsResponse,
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
  referenceStatus: vi.fn(),
  referenceBuild: vi.fn(),
  referenceDismiss: vi.fn(),
  job: vi.fn(),
  activityActive: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return { ...actual, api: { ...actual.api, ...h } };
});

// Lazy page modules are stubbed so tab navigation is fast and page-specific
// API work does not leak into shell tests. GamesPage stays real.
vi.mock("@/pages/GamePage", () => ({
  GamePage: ({ gameId, focusPly, onBack, onOpenOther }: {
    gameId: number; focusPly: number | null;
    onBack: () => void; onOpenOther: (id: number) => void;
  }) => (
    <div>
      <span>GamePageStub</span>
      <span data-testid="game-id">{String(gameId)}</span>
      <span data-testid="game-focus">{String(focusPly)}</span>
      <button type="button" onClick={onBack}>game-back</button>
      <button type="button" onClick={() => onOpenOther(77)}>game-open-other</button>
    </div>
  ),
}));
vi.mock("@/pages/DashboardPage", () => ({
  DashboardPage: ({ onOpen, onOpenOpening }: {
    onOpen: (id: number, ply?: number | null) => void;
    onOpenOpening?: (eco: string, name: string) => void;
  }) => (
    <div>
      <span>DashboardPageStub</span>
      <button type="button" onClick={() => onOpen(42)}>dash-open-game</button>
      <button type="button" onClick={() => onOpen(42, 7)}>dash-open-game-ply</button>
      <button type="button" onClick={() => onOpenOpening?.("C50", "Italian Game")}>dash-open-opening</button>
    </div>
  ),
}));
vi.mock("@/pages/DeepAnalysisPage", () => ({ DeepAnalysisPage: () => "DeepAnalysisPageStub" }));
vi.mock("@/pages/HabitsPage", () => ({
  HabitsPage: ({ onGoDrills }: { onGoDrills?: () => void }) => (
    <div>
      <span>HabitsPageStub</span>
      <button type="button" onClick={() => onGoDrills?.()}>habits-go-drills</button>
    </div>
  ),
}));
vi.mock("@/pages/DrillsPage", () => ({ DrillsPage: () => "DrillsPageStub" }));
vi.mock("@/pages/CoachPage", () => ({ CoachPage: () => "CoachPageStub" }));
vi.mock("@/pages/OpponentsPage", () => ({ OpponentsPage: () => "OpponentsPageStub" }));
vi.mock("@/pages/FairPlayPage", () => ({ FairPlayPage: () => "FairPlayPageStub" }));
vi.mock("@/pages/JourneyPage", () => ({ JourneyPage: () => "JourneyPageStub" }));
vi.mock("@/pages/SettingsPage", () => ({
  SettingsPage: ({ profileName, onRenamed }: {
    profileName: string; onRenamed: (n: string) => void;
  }) => (
    <div>
      <span>SettingsPageStub</span>
      <span data-testid="profile-name">{profileName}</span>
      <button type="button" onClick={() => onRenamed("renamed")}>settings-rename</button>
    </div>
  ),
}));
vi.mock("@/pages/OpeningsPage", () => ({
  OpeningsPage: ({ initial }: { initial?: { eco: string; name: string } | null }) => (
    <div>
      <span>OpeningsPageStub</span>
      <span data-testid="opening-initial">{initial ? `${initial.eco}:${initial.name}` : "none"}</span>
    </div>
  ),
}));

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

const refStatus: ReferenceStatus = {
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

function renderApp() {
  return render(
    <LangProvider>
      <App />
    </LangProvider>,
  );
}

let lastMq: { listeners: ((e: { matches: boolean }) => void)[] } | null = null;

function stubMatchMedia(matches = false) {
  const listeners: ((e: { matches: boolean }) => void)[] = [];
  const mq = {
    matches, media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn((type: string, cb: (e: { matches: boolean }) => void) => {
      if (type === "change") listeners.push(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (e: { matches: boolean }) => void) => {
      if (type === "change") {
        const i = listeners.indexOf(cb);
        if (i >= 0) listeners.splice(i, 1);
      }
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  lastMq = { listeners };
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
  h.referenceStatus.mockResolvedValue(refStatus);
  h.referenceBuild.mockResolvedValue({ job_id: 5, status: "queued", reused: false });
  h.referenceDismiss.mockResolvedValue({ ...refStatus, should_prompt: false, prompt_dismissed: true });
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
  h.activityActive.mockResolvedValue({ moments: [], jobs: [], recent: [] });

  lastMq = null;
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

  test("global reference build chip persists across tabs and opens settings on click", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.referenceStatus.mockResolvedValue({
      ...refStatus,
      active_job: {
        job_id: 44, status: "running",
        cursor: JSON.stringify({ message: "batch 12/48: new=50" }),
      },
    });
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    const chip = await screen.findByTestId("reference-build-chip");
    expect(chip).toHaveTextContent("reference sample 25%");
    expect(chip).toHaveTextContent("batch 12/48");

    // the chip is app-wide: it survives tab navigation
    await userEvent.click(screen.getByRole("button", { name: "dashboard" }));
    expect(await screen.findByText("DashboardPageStub")).toBeInTheDocument();
    expect(screen.getByTestId("reference-build-chip")).toBeInTheDocument();

    await userEvent.click(within(chip).getByRole("button"));
    expect(await screen.findByText("SettingsPageStub")).toBeInTheDocument();
  });

  test("global activity chip shows a running coach moment job across tabs and opens the game", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.activityActive.mockResolvedValue({
      moments: [{
        kind: "coach_moments", game_id: 42, my_game_no: 42, status: "running",
        done: 1, total: 3, requested_utc: 1, updated_utc: 2,
      }],
      jobs: [],
    });
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    const chip = await screen.findByTestId("activity-moment-42");
    expect(chip).toHaveTextContent("coach moments — game #42");
    expect(chip).toHaveTextContent("1/3");

    // the chip is app-wide: it survives tab navigation
    await userEvent.click(screen.getByRole("button", { name: "dashboard" }));
    expect(await screen.findByText("DashboardPageStub")).toBeInTheDocument();
    expect(screen.getByTestId("activity-moment-42")).toBeInTheDocument();

    // clicking opens the game in the viewer
    await userEvent.click(within(chip).getByRole("button"));
    expect(await screen.findByText("GamePageStub")).toBeInTheDocument();
    expect(screen.getByTestId("game-id")).toHaveTextContent("42");
  });

  test("activity bell lists a finished event and navigates to the game detail", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.activityActive.mockResolvedValue({
      moments: [],
      jobs: [],
      recent: [{
        kind: "coach_moments", status: "complete", at: Date.now(),
        error: null, game_id: 42, my_game_no: 42,
      }],
    });
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    expect(await screen.findByTestId("activity-bell-badge")).toHaveTextContent("1");
    await userEvent.click(screen.getByTestId("activity-bell"));
    const row = await screen.findByText("coach moments ready — game #42");
    await userEvent.click(row);
    expect(await screen.findByText("GamePageStub")).toBeInTheDocument();
    expect(screen.getByTestId("game-id")).toHaveTextContent("42");
  });

  test("activity bell routes a settings job to Settings and the game chip to the game", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.activityActive.mockResolvedValue({
      moments: [],
      jobs: [],
      recent: [{
        kind: "opponent_sweep", job_id: 8, status: "complete",
        at: Date.now(), error: null, params: {},
      }],
    });
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByTestId("activity-bell"));
    await userEvent.click(await screen.findByText("opponent check finished"));
    expect(await screen.findByText("SettingsPageStub")).toBeInTheDocument();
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
    await waitFor(() => expect(h.navSeen).toHaveBeenCalledWith("alice", "drills"));
    // the acknowledged tab badge is cleared locally; the other tabs keep theirs
    await waitFor(() => {
      expect(screen.queryByTitle("3 new drills due")).not.toBeInTheDocument();
    });
    expect(screen.getByTitle("1 new closed / gone opponent account(s)")).toHaveTextContent("1");
    expect(screen.getByTitle("4 new suspicious or worse opponent(s)")).toHaveTextContent("4");
    // entering a badge tab only acks — the counters are not refetched
    expect(h.navBadges).toHaveBeenCalledTimes(1);
    // switching to a non-badge tab neither refetches nor acks
    await userEvent.click(screen.getByRole("button", { name: /dashboard/ }));
    await screen.findByText("DashboardPageStub");
    expect(h.navBadges).toHaveBeenCalledTimes(1);
    expect(h.navSeen).toHaveBeenCalledTimes(1);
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

  test("mobile menu toggles, shows badges, navigates, and closes via overlay, Escape and button", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.navBadges.mockResolvedValue({
      badges: {
        drills: { count: 12, new: 3 },
        opponents: { count: 5, new: 1 },
        fairplay: { count: 2, new: 4 },
      },
    });
    const { container } = renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    const sectionsBtn = () => screen.getByRole("button", { name: "sections" });
    expect(sectionsBtn()).toHaveAttribute("aria-expanded", "false");
    // closed burger shows the emerald dot when badges are pending
    expect(sectionsBtn().querySelector('span[aria-hidden="true"]')).toBeTruthy();

    await userEvent.click(sectionsBtn());
    expect(sectionsBtn()).toHaveAttribute("aria-expanded", "true");
    const menu = document.getElementById("mobile-menu")!;
    expect(menu).toBeInTheDocument();
    expect(within(menu).getByTitle("3 new drills due")).toHaveTextContent("3");
    expect(within(menu).getByTitle("1 new closed / gone opponent account(s)")).toHaveTextContent("1");
    expect(within(menu).getByTitle("4 new suspicious or worse opponent(s)")).toHaveTextContent("4");

    await userEvent.click(within(menu).getByRole("button", { name: /dashboard/ }));
    expect(await screen.findByText("DashboardPageStub")).toBeInTheDocument();
    expect(sectionsBtn()).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("mobile-menu")).toBeNull();

    await userEvent.click(sectionsBtn());
    const overlay = container.querySelector(".fixed.inset-0.z-40")!;
    fireEvent.click(overlay);
    expect(document.getElementById("mobile-menu")).toBeNull();

    await userEvent.click(sectionsBtn());
    expect(document.getElementById("mobile-menu")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.getElementById("mobile-menu")).toBeNull();

    await userEvent.click(sectionsBtn());
    await userEvent.click(sectionsBtn());
    expect(document.getElementById("mobile-menu")).toBeNull();
  });

  test("account dropdown opens the link form, ignores blank submits, shows busy then succeeds", async () => {
    localStorage.setItem("chessstats.user", "alice");
    const pending = Promise.withResolvers<{ self_player_id: number; names: Record<string, string> }>();
    h.linkSession.mockReturnValue(pending.promise);
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    await userEvent.click(await screen.findByRole("option", { name: /link a lichess username/i }));
    const input = await screen.findByPlaceholderText("lichess username for this session");
    await userEvent.type(input, "   ");
    fireEvent.submit(input.closest("form")!);
    expect(h.linkSession).not.toHaveBeenCalled();

    await userEvent.clear(input);
    await userEvent.type(input, "alice_li");
    const accountsBefore = h.accounts.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    expect(h.linkSession).toHaveBeenCalledWith("alice", "alice_li");
    expect(await screen.findByRole("button", { name: "checking…" })).toBeInTheDocument();
    pending.resolve({ self_player_id: 1, names: {} });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("lichess username for this session")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(h.accounts.mock.calls.length).toBeGreaterThan(accountsBefore);
    });
  });

  test("link form strips errors from Error and non-Error rejections and cancels cleanly", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.linkSession
      .mockRejectedValueOnce(new Error("422 bad handle"))
      .mockRejectedValueOnce("500 server down");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    await userEvent.click(await screen.findByRole("option", { name: /link a lichess username/i }));
    const input = await screen.findByPlaceholderText("lichess username for this session");
    await userEvent.type(input, "bad");
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    expect(await screen.findByText("bad handle")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("lichess username for this session")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "link" }));
    expect(await screen.findByText("server down")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.queryByPlaceholderText("lichess username for this session")).not.toBeInTheDocument();
  });

  test("account dropdown create-a-profile logs out and returns to the login screen", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    await userEvent.click(await screen.findByRole("option", { name: /create a profile/ }));
    expect(localStorage.getItem("chessstats.user")).toBeNull();
    expect(await screen.findByPlaceholderText("your profile name")).toBeInTheDocument();
  });

  test("accounts with lichess handles and a single game render site tags and select details", async () => {
    h.accounts.mockResolvedValue([{
      self_player_id: 5, username: "carol", display_name: "carol",
      chesscom_username: null, lichess_username: "carol_li",
      games: 1, chesscom_games: 0, lichess_games: 1, last_utc: null,
    }]);
    const { container } = renderApp();
    expect(await screen.findByText("libraries on this server")).toBeInTheDocument();
    expect(screen.getByTitle("1 lichess games")).toBeInTheDocument();
    expect(container.textContent).toContain("1 game");

    await userEvent.click(screen.getByRole("button", { name: /carol/ }));
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    const opt = await screen.findByRole("option", { name: /carol/ });
    expect(opt).toHaveTextContent("carol_li");
    // the link option is hidden once the account already has a lichess handle
    expect(screen.queryByRole("option", { name: /link a lichess username/i })).not.toBeInTheDocument();
  });

  test("no-handles banner opens settings and renaming updates the account", async () => {
    localStorage.setItem("chessstats.user", "bob");
    renderApp();
    expect(await screen.findByText(/No username linked yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "open settings" }));
    expect(await screen.findByText("SettingsPageStub")).toBeInTheDocument();
    expect(screen.getByTestId("profile-name")).toHaveTextContent("bob");

    await userEvent.click(screen.getByRole("button", { name: "settings-rename" }));
    expect(localStorage.getItem("chessstats.user")).toBe("renamed");
    expect(screen.getByRole("combobox", { name: "switch account" })).toHaveTextContent("renamed");
    expect(screen.getByTestId("profile-name")).toHaveTextContent("renamed");
  });

  test("dashboard callbacks open opening docs and games; game view supports ply, switching and back", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.visit.mockRejectedValue(new Error("offline"));
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");

    await userEvent.click(screen.getByRole("button", { name: "dashboard" }));
    await screen.findByText("DashboardPageStub");
    await userEvent.click(screen.getByRole("button", { name: "dash-open-opening" }));
    expect(await screen.findByText("OpeningsPageStub")).toBeInTheDocument();
    expect(screen.getByTestId("opening-initial")).toHaveTextContent("C50:Italian Game");

    await userEvent.click(screen.getByRole("button", { name: "dashboard" }));
    await screen.findByText("DashboardPageStub");
    await userEvent.click(screen.getByRole("button", { name: "dash-open-game-ply" }));
    expect(await screen.findByText("GamePageStub")).toBeInTheDocument();
    expect(screen.getByTestId("game-id")).toHaveTextContent("42");
    expect(screen.getByTestId("game-focus")).toHaveTextContent("7");
    await waitFor(() => expect(h.visit).toHaveBeenCalledWith(42, "alice"));

    await userEvent.click(screen.getByRole("button", { name: "game-open-other" }));
    await waitFor(() => expect(h.visit).toHaveBeenCalledWith(77, "alice"));
    expect(screen.getByTestId("game-id")).toHaveTextContent("77");
    expect(screen.getByTestId("game-focus")).toHaveTextContent("null");

    await userEvent.click(screen.getByRole("button", { name: "game-back" }));
    expect(await screen.findByText("DashboardPageStub")).toBeInTheDocument();
  });

  test("habits drill shortcut navigates to drills", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByRole("button", { name: "patterns" }));
    await screen.findByText("HabitsPageStub");
    await userEvent.click(screen.getByRole("button", { name: "habits-go-drills" }));
    expect(await screen.findByText("DrillsPageStub")).toBeInTheDocument();
  });

  test("profile wizard links lichess, surfaces errors and cancels editing", async () => {
    h.accounts.mockResolvedValue([]);
    h.linkSession
      .mockRejectedValueOnce(new Error("422 unknown user"))
      .mockRejectedValueOnce("500 offline");
    renderApp();
    const nameInput = await screen.findByPlaceholderText("your profile name");
    await userEvent.type(nameInput, "wiz");
    await userEvent.click(screen.getByRole("button", { name: "create" }));
    await screen.findByText("profile “newuser” created — add your usernames");

    await userEvent.click(screen.getByRole("button", { name: /link a lichess username/i }));
    expect(screen.getByPlaceholderText("lichess username")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.queryByPlaceholderText("lichess username")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /link a chess\.com username/i }));
    const handle = screen.getByPlaceholderText("chess.com username");
    await userEvent.type(handle, "bad");
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    expect(await screen.findByText("unknown user")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    expect(await screen.findByText("offline")).toBeInTheDocument();

    h.linkSession.mockResolvedValueOnce({ self_player_id: 3, names: {} });
    await userEvent.click(screen.getByRole("button", { name: "cancel" }));
    await userEvent.click(screen.getByRole("button", { name: /link a lichess username/i }));
    await userEvent.type(screen.getByPlaceholderText("lichess username"), "wiz_li");
    await userEvent.click(screen.getByRole("button", { name: "link" }));
    await waitFor(() => {
      expect(h.linkSession).toHaveBeenLastCalledWith("newuser", "wiz_li", "lichess");
    });
    expect(await screen.findByText("wiz_li")).toBeInTheDocument();
  });

  test("profile creation ignores empty submits and strips non-Error rejections", async () => {
    h.accounts.mockResolvedValue([]);
    h.createProfile.mockRejectedValueOnce("500 server busy");
    renderApp();
    const nameInput = await screen.findByPlaceholderText("your profile name");
    fireEvent.submit(nameInput.closest("form")!);
    expect(h.createProfile).not.toHaveBeenCalled();

    await userEvent.type(nameInput, "newbie");
    await userEvent.click(screen.getByRole("button", { name: "create" }));
    expect(await screen.findByText("server busy")).toBeInTheDocument();
  });

  test("system theme follows OS preference changes and persists system mode", async () => {
    localStorage.setItem("chessstats.user", "alice");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByRole("combobox", { name: "theme" }));
    await userEvent.click(await screen.findByRole("option", { name: /system theme/i }));
    expect(localStorage.getItem("chessstats.theme")).toBe('"system"');
    expect(document.documentElement).not.toHaveClass("dark");

    act(() => { lastMq!.listeners.forEach((cb) => cb({ matches: true })); });
    expect(document.documentElement).toHaveClass("dark");
    act(() => { lastMq!.listeners.forEach((cb) => cb({ matches: false })); });
    expect(document.documentElement).not.toHaveClass("dark");
  });

  test("sync completion toast click navigates and dismisses the toast", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.syncStatus
      .mockResolvedValueOnce({
        job_id: 7, status: "running", auto: false,
        synced_utc: null, new_games: null, error: null,
      })
      .mockResolvedValueOnce({
        job_id: 7, status: "complete", auto: false,
        synced_utc: null, new_games: 2, error: null,
      });
    vi.useFakeTimers();
    try {
      renderApp();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText("syncing games…")).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(screen.getByText("2 new games")).toBeInTheDocument();
      fireEvent.click(screen.getByText("2 new games"));
      expect(screen.queryByText("2 new games")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test("nav badges poll pauses while the page is hidden and refreshes on visible", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.navBadges.mockResolvedValue(emptyBadges);
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    vi.useFakeTimers();
    try {
      renderApp();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(h.navBadges).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(h.navBadges).toHaveBeenCalledTimes(1);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(h.navBadges).toHaveBeenCalledTimes(1);
      hidden = false;
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(h.navBadges).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
  });


  test("unmounting while nav badges are in flight ignores the late response", async () => {
    localStorage.setItem("chessstats.user", "alice");
    const pending = Promise.withResolvers<NavBadgesResponse>();
    h.navBadges.mockReturnValue(pending.promise);
    const { unmount } = renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await waitFor(() => expect(h.navBadges).toHaveBeenCalledWith("alice"));
    unmount();
    pending.resolve(emptyBadges);
    await act(async () => { await Promise.resolve(); });
  });

  test("signed-in user missing from accounts falls back to the raw name", async () => {
    localStorage.setItem("chessstats.user", "ghost");
    renderApp();
    await screen.findByPlaceholderText("opponent / opening…");
    await userEvent.click(screen.getByRole("combobox", { name: "switch account" }));
    expect(await screen.findByRole("option", { name: /ghost/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "settings" }));
    await screen.findByText("SettingsPageStub");
    expect(screen.getByTestId("profile-name")).toHaveTextContent("ghost");
  });

  test("first launch proposes the Lichess sample and Later dismisses it", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.referenceStatus.mockResolvedValue({
      ...refStatus, pool: { ...refStatus.pool, reference_games: 0 },
      should_prompt: true,
    });
    renderApp();
    const dialog = await screen.findByRole("dialog",
      { name: "Build the Lichess fair-play sample?" });
    expect(dialog).toHaveTextContent("500 real-time rated games per 200-Elo band");
    await userEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(h.referenceDismiss).toHaveBeenCalledWith("first");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  test("build button starts the reference job and shows progress", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.referenceStatus.mockResolvedValue({
      ...refStatus, pool: { ...refStatus.pool, reference_games: 0 },
      should_prompt: true,
    });
    h.job.mockResolvedValue({
      status: "running", error: null,
      cursor: JSON.stringify({ message: "downloading 12 MB of 2026-12 dump" }),
    });
    renderApp();
    await screen.findByRole("dialog", { name: "Build the Lichess fair-play sample?" });
    await userEvent.click(screen.getByRole("button", { name: "Build the sample" }));
    expect(h.referenceBuild).toHaveBeenCalledWith();
    await waitFor(() => expect(h.job).toHaveBeenCalledWith(5));
    expect(await screen.findByText(
      "Progress: downloading 12 MB of 2026-12 dump")).toBeInTheDocument();
  });

  test("stale sample proposes an update instead of a first build", async () => {
    localStorage.setItem("chessstats.user", "alice");
    h.referenceStatus.mockResolvedValue({
      ...refStatus, should_prompt: false, should_update: true,
      incomplete: true, per_band: 200, month: "2026-10", age_days: 60,
    });
    renderApp();
    await screen.findByRole("dialog", { name: "Update the Lichess reference sample?" });
    expect(screen.getByText(/The current sample holds 200 games per band/))
      .toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(h.referenceDismiss).toHaveBeenCalledWith("update");
  });
});
