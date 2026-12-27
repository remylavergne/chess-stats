// @vitest-environment jsdom
// Locks SettingsPage: loading/error states, all mount api calls, form edit +
// save with the exact settings payload, connection test result, backups and
// purge actions, reference-pool removal, and the language toggle.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Account, BackupFile, BackupRunResult, DbLocation, DbMoveResult, LlmSettings,
  LlmUsageSummary, OpponentClosedReport, OpponentWatchStatus, PurgeResult,
  PurgeStatus, ReferencePool, ReferenceStatus, SettingsTestResult,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  settings: vi.fn(),
  saveSettings: vi.fn(),
  testSettings: vi.fn(),
  accounts: vi.fn(),
  llmUsage: vi.fn(),
  purgeStatus: vi.fn(),
  purgeRun: vi.fn(),
  backups: vi.fn(),
  backupRun: vi.fn(),
  backupDelete: vi.fn(),
  referencePool: vi.fn(),
  referenceStatus: vi.fn(),
  referenceBuild: vi.fn(),
  referencePurge: vi.fn(),
  opponentsWatch: vi.fn(),
  opponentsClosedReport: vi.fn(),
  opponentsWatchRun: vi.fn(),
  opponentsCountriesRun: vi.fn(),
  job: vi.fn(),
  linkSession: vi.fn(),
  unlinkSource: vi.fn(),
  renameSession: vi.fn(),
  wipeAccountData: vi.fn(),
  dbLocation: vi.fn(),
  setDbLocation: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      settings: h.settings,
      saveSettings: h.saveSettings,
      testSettings: h.testSettings,
      accounts: h.accounts,
      llmUsage: h.llmUsage,
      purgeStatus: h.purgeStatus,
      purgeRun: h.purgeRun,
      backups: h.backups,
      backupRun: h.backupRun,
      backupDelete: h.backupDelete,
       referencePool: h.referencePool,
      referenceStatus: h.referenceStatus,
      referenceBuild: h.referenceBuild,
      referencePurge: h.referencePurge,
      opponentsWatch: h.opponentsWatch,
      opponentsClosedReport: h.opponentsClosedReport,
      opponentsWatchRun: h.opponentsWatchRun,
      opponentsCountriesRun: h.opponentsCountriesRun,
      job: h.job,
      linkSession: h.linkSession,
      unlinkSource: h.unlinkSource,
      renameSession: h.renameSession,
      wipeAccountData: h.wipeAccountData,
      dbLocation: h.dbLocation,
      setDbLocation: h.setDbLocation,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { SettingsPage } from "@/pages/SettingsPage";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";

const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

function settings(over: Partial<LlmSettings> = {}): LlmSettings {
  return {
    llm_url: "http://localhost:11434/v1",
    llm_model: "model-x",
    api_key: "sk-test",
    api_format: "openai",
    temperature: 0.7,
    max_tokens: 2048,
    timeout: 60,
    embed_url: "http://localhost:8081/v1/embeddings",
    embed_model: "embed-x",
    auto_sync_enabled: false,
    auto_sync_interval_hours: 24,
    auto_coach_last_n: 5,
    purge_enabled: true,
    purge_older_than_days: 180,
    purge_embeddings_enabled: true,
    opponent_watch_enabled: false,
    opponent_watch_interval_hours: 168,
    backup_enabled: false,
    backup_interval_hours: 24,
    backup_keep: 5,
    language: "en",
    llm_prices: {},
    ...over,
  };
}

const account: Account = {
  self_player_id: 1,
  username: "alice",
  display_name: "alice",
  chesscom_username: "alice_cc",
  lichess_username: "alice_li",
  games: 42,
  chesscom_games: 12,
  lichess_games: 30,
  last_utc: at("2026-12-20"),
};

const usage: LlmUsageSummary = {
  currency: "USD",
  model: "model-x",
  price: { input: 0.3, input_cached: 0.03, output: 1.2, peak_multiplier: 1 },
  prices: {},
  default_prices: {
    "model-x": { input: 0.3, input_cached: 0.03, output: 1.2, peak_multiplier: 1 },
  },
  peak_utc_hours: [],
  windows: {
    today: { calls: 3, prompt_tokens: 1000, completion_tokens: 500, reasoning_tokens: 0, cost_usd: 0.5 },
    week: { calls: 5, prompt_tokens: 2000, completion_tokens: 1000, reasoning_tokens: 0, cost_usd: 1.2 },
    month: { calls: 9, prompt_tokens: 4000, completion_tokens: 2000, reasoning_tokens: 0, cost_usd: 2.4 },
    all: { calls: 20, prompt_tokens: 9000, completion_tokens: 4000, reasoning_tokens: 0, cost_usd: 5 },
  },
  by_purpose: [
    { purpose: "chat", calls: 2, prompt_tokens: 100, completion_tokens: 50, reasoning_tokens: 0, cost_usd: 0.1 },
  ],
};

const purge: PurgeStatus = {
  days: 180,
  enabled: true,
  embeddings_enabled: true,
  last_run_utc: at("2026-12-19"),
  games_due: 4,
  embed_positions_due: 1200,
  stale_vectors_due: 100,
};

const backup: BackupFile = {
  name: "chess-2026-12-20.db",
  utc: at("2026-12-20"),
  bytes: 3 * 1048576,
  games: 1200,
};

const pool: ReferencePool = {
  games: 80,
  reference_games: 500,
  slots: 60,
  reference_slots: 400,
  bands: [],
};

const refStatus: ReferenceStatus = {
  pool,
  target_per_band: 500,
  per_band: 500,
  month: "2026-12",
  built_utc: at("2026-12-20"),
  age_days: 2,
  stale: false,
  incomplete: false,
  should_prompt: false,
  should_update: false,
  prompt_dismissed: false,
  update_prompt_key: "key-1",
  active_job: null,
};

const watch: OpponentWatchStatus = {
  enabled: false,
  interval_hours: 168,
  last_sweep_utc: null,
  last_job: null,
  n: 0,
  open: 0,
  closed: 0,
  gone: 0,
  unknown: 0,
  countries_known: 0,
  countries_unchecked: 0,
  opponents_total: 0,
};

const db: DbLocation = {
  path: "/data/chess.db",
  size_bytes: 2 * 1048576,
  opened_as: "/data/chess.db",
  redirected: false,
};

function renderPage(props: {
  user?: string; profileName?: string | null; focusSection?: string | null;
} = {}) {
  const { user = "alice", profileName, focusSection } = props;
  const onAccounts = vi.fn();
  const onRenamed = vi.fn();
  const utils = render(
    <LangProvider>
      <SettingsPage user={user} onAccounts={onAccounts} onRenamed={onRenamed}
                    profileName={profileName} focusSection={focusSection} />
    </LangProvider>,
  );
  return { ...utils, onAccounts, onRenamed };
}

/** one settings card/subtree by its anchor id */
function sec(id: string): HTMLElement {
  const el = document.getElementById(`sec-${id}`);
  if (!el) throw new Error(`missing section ${id}`);
  return el;
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  const s = settings();
  h.settings.mockResolvedValue({ settings: s, defaults: settings(), env: {} });
  h.saveSettings.mockResolvedValue({ settings: s });
  h.testSettings.mockResolvedValue({
    model: "model-x", llm_url: "http://localhost:11434/v1", ok: true, ms: 120,
    embeddings_ok: null,
  } satisfies SettingsTestResult);
  h.accounts.mockResolvedValue([account]);
  h.llmUsage.mockResolvedValue(usage);
  h.purgeStatus.mockResolvedValue(purge);
  h.purgeRun.mockResolvedValue({ games: 4, positions: 1200, stale_vectors: 100, freed_bytes: 5 * 1048576 });
  h.backups.mockResolvedValue({ backups: [backup] });
  h.backupRun.mockResolvedValue({
    name: "chess-2026-12-21.db", utc: at("2026-12-21"),
    bytes: 4 * 1048576, games: 1300, pruned: ["old.db"],
  } satisfies BackupRunResult);
  h.backupDelete.mockResolvedValue({ deleted: "chess-2026-12-20.db" });
  h.referencePool.mockResolvedValue(pool);
  h.referenceStatus.mockResolvedValue(refStatus);
  h.referenceBuild.mockResolvedValue({ job_id: 77, status: "queued", reused: false });
  h.referencePurge.mockResolvedValue({
    games: 500, moves: 1000, positions: 500, evaluations: 200, payloads: 500,
  });
  h.opponentsWatch.mockResolvedValue(watch);
  h.opponentsClosedReport.mockResolvedValue({ accounts: [], n_games: 0 });
  h.opponentsWatchRun.mockResolvedValue({ job_id: 9, status: "queued" });
  h.opponentsCountriesRun.mockResolvedValue({ job_id: 10, status: "queued" });
  h.job.mockResolvedValue({ status: "complete", error: null, cursor: null });
  h.linkSession.mockResolvedValue({ self_player_id: 1, names: {} });
  h.unlinkSource.mockResolvedValue({ ok: true });
  h.renameSession.mockResolvedValue({ self_player_id: 1, display_name: "alice" });
  h.wipeAccountData.mockResolvedValue({ games: 5, handles: ["alice"], settings_reset: false });
  h.dbLocation.mockResolvedValue(db);
  h.setDbLocation.mockResolvedValue({
    path: "/new/chess.db", mode: "move", games: 42,
    previous_path: "/data/chess.db", note: "",
  } satisfies DbMoveResult);
});

describe("SettingsPage", () => {
  test("shows the loading text while settings are pending", () => {
    h.settings.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("loading…")).toBeInTheDocument();
    expect(h.settings).toHaveBeenCalledWith("alice");
    expect(h.accounts).not.toHaveBeenCalled();
  });

  test("loads settings, account, usage, purge, backups, pool, watch and db on mount", async () => {
    const { container, onAccounts } = renderPage();
    expect(await screen.findByText("Settings")).toBeInTheDocument();

    expect(h.settings).toHaveBeenCalledWith("alice");
    expect(h.accounts).toHaveBeenCalledWith();
    expect(h.llmUsage).toHaveBeenCalledWith("alice");
    expect(h.purgeStatus).toHaveBeenCalledWith();
    expect(h.backups).toHaveBeenCalledWith();
    expect(h.referencePool).toHaveBeenCalledWith();
    expect(h.opponentsWatch).toHaveBeenCalledWith();
    expect(h.dbLocation).toHaveBeenCalledWith();
    expect(h.opponentsClosedReport).not.toHaveBeenCalled();
    expect(onAccounts).toHaveBeenCalledWith([account]);

    // account card
    expect(screen.getByText("alice_cc")).toBeInTheDocument();
    expect(screen.getByText("alice_li")).toBeInTheDocument();
    expect(container.textContent).toContain("linked 12 games");
    expect(container.textContent).toContain("linked 30 games");

    // chat model fields
    expect(screen.getByDisplayValue("model-x")).toBeInTheDocument();
    expect(screen.getByDisplayValue("http://localhost:11434/v1")).toBeInTheDocument();
    expect(screen.getByDisplayValue("sk-test")).toBeInTheDocument();
    expect(screen.getByDisplayValue("embed-x")).toBeInTheDocument();

    // usage
    expect(screen.getByText("LLM usage")).toBeInTheDocument();
    expect(container.textContent).toContain("3 calls · 1.5k tokens");
    expect(container.textContent).toContain("2 calls · 150 tokens");

    // storage + purge due counts
    expect(screen.getByText("Storage — retention")).toBeInTheDocument();
    expect(container.textContent).toContain("4 game(s) due.");
    expect(container.textContent).toContain("1,300 row(s) due.");

    // reference pool, backups, database
    expect(container.textContent).toContain(
      "80 analyzed games · 500 from the Lichess sample");
    expect(container.textContent).toContain("1 backup(s) on disk");
    expect(screen.getByText("chess-2026-12-20.db")).toBeInTheDocument();
    expect(screen.getByText("/data/chess.db")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove the Lichess sample" })).toBeEnabled();
  });

  test("settings rejection shows the error message", async () => {
    h.settings.mockRejectedValue(new Error("settings down"));
    renderPage();
    expect(await screen.findByText("settings down")).toBeInTheDocument();
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  });

  test("editing a field marks the form dirty and save sends the exact settings payload", async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText("Settings");

    const model = screen.getByDisplayValue("model-x");
    await user.clear(model);
    await user.type(model, "new-model");
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();

    const expected = settings({ llm_model: "new-model" });
    h.saveSettings.mockResolvedValueOnce({ settings: expected });
    await user.click(screen.getByRole("button", { name: "save" }));

    expect(h.saveSettings).toHaveBeenCalledWith(expected, "alice");
    await waitFor(() => {
      expect(container.textContent).toContain("saved");
    });
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();
    await waitFor(() => expect(h.llmUsage).toHaveBeenCalledTimes(2));
  });

  test("Test connection calls testSettings and renders the result (success and failure)", async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText("Settings");

    h.testSettings.mockResolvedValueOnce({
      model: "model-x", llm_url: "http://localhost:11434/v1", ok: true, ms: 120,
      embeddings_ok: null,
    });
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(h.testSettings).toHaveBeenCalledWith("alice");
    await waitFor(() => {
      expect(container.textContent).toContain(
        "ok — model-x @ http://localhost:11434/v1 in 120 ms");
    });
    expect(container.textContent).toContain("Embeddings: disabled");

    h.testSettings.mockResolvedValueOnce({
      model: "model-x", llm_url: "http://localhost:11434/v1", ok: false,
      error: "connection refused", embeddings_ok: true,
    });
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => {
      expect(container.textContent).toContain("connection refused");
    });
    expect(container.textContent).not.toContain("Embeddings: disabled");
  });

  test("backup run and delete call the api with exact args", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { container } = renderPage();
    await screen.findByText("Settings");

    const updated: BackupFile = {
      name: "chess-2026-12-21.db", utc: at("2026-12-21"),
      bytes: 4 * 1048576, games: 1300,
    };
    h.backups
      .mockResolvedValueOnce({ backups: [updated] })
      .mockResolvedValueOnce({ backups: [] });

    await user.click(screen.getByRole("button", { name: "Back up now" }));
    expect(h.backupRun).toHaveBeenCalledWith();
    await waitFor(() => {
      expect(container.textContent).toContain(
        "snapshot saved — chess-2026-12-21.db (4 MB, 1,300 games) — 1 old backup(s) pruned");
    });
    expect(screen.getByText("chess-2026-12-21.db")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "delete" }));
    expect(window.confirm).toHaveBeenCalledWith("delete backup chess-2026-12-21.db?");
    expect(h.backupDelete).toHaveBeenCalledWith("chess-2026-12-21.db");
    await waitFor(() => {
      expect(container.textContent).toContain("deleted chess-2026-12-21.db");
    });
    expect(screen.getByText("no backup yet — run one now or turn on the weekly backup")).toBeInTheDocument();
  });

  test("storage purge confirms then calls purgeRun and refreshes the status", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { container } = renderPage();
    await screen.findByText("Settings");

    h.purgeStatus.mockResolvedValueOnce({
      ...purge, games_due: 0, embed_positions_due: 0, stale_vectors_due: 0,
    });

    await user.click(screen.getByRole("button", { name: "Run sweep now" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain("older than 180 days");
    expect(h.purgeRun).toHaveBeenCalledWith();
    await waitFor(() => {
      expect(container.textContent).toContain("cleared coach notes on 4 games");
    });
    expect(container.textContent).toContain("5 MB back on disk");
    await waitFor(() => expect(h.purgeStatus).toHaveBeenCalledTimes(2));
    expect(container.textContent).toContain("0 game(s) due.");
  });

  test("reference pool removal arms, confirms and calls referencePurge", async () => {
    const user = userEvent.setup();
    h.referencePool
      .mockResolvedValueOnce(pool)
      .mockResolvedValueOnce({ ...pool, reference_games: 0 });
    const { container } = renderPage();
    await screen.findByText("Settings");
    await waitFor(() =>
      expect(screen.getByText("Reference pool — fair-play baseline")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Remove the Lichess sample" }));
    const confirm = screen.getByRole("button", { name: "Confirm — remove 500 reference games" });
    expect(screen.getByRole("button", { name: "cancel" })).toBeInTheDocument();
    await user.click(confirm);

    expect(h.referencePurge).toHaveBeenCalledWith();
    await waitFor(() => {
      expect(container.textContent).toContain("500 reference game(s) removed");
    });
    await waitFor(() => expect(h.referencePool).toHaveBeenCalledTimes(2));
    expect(container.textContent).toContain("80 analyzed games · 0 from the Lichess sample");
  });

  test("switching the language saves settings and flips the interface to French", async () => {
    const user = userEvent.setup();
    const fr = settings({ language: "fr" });
    h.saveSettings.mockResolvedValue({ settings: fr });
    renderPage();
    await screen.findByText("Settings");

    await user.click(screen.getByRole("button", { name: "Français" }));
    expect(h.saveSettings).toHaveBeenCalledWith({ language: "fr" }, "alice");
    expect(await screen.findByRole("heading", { name: "Réglages" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "enregistrer" })).toBeInTheDocument();
    expect(h.settings).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsPage sections and navigation", () => {
  test("focusSection deep-links to the card once settings load", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: scrollIntoView, configurable: true, writable: true,
    });
    renderPage({ focusSection: "reference" });
    await screen.findByText("Reference pool — fair-play baseline");
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
    });
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("link", { name: "Reference pool" }))
      .toHaveAttribute("aria-current", "true");
  });

  test("section links scroll to the card and scroll-spy marks the active section", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: scrollIntoView, configurable: true, writable: true,
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");

    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    await user.click(within(nav).getByRole("link", { name: "Chat model" }));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(within(nav).getByRole("link", { name: "Chat model" }))
      .toHaveAttribute("aria-current", "true");

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return { top: this.id === "sec-database" ? 100 : 500 } as DOMRect;
    });
    await act(async () => { fireEvent.scroll(window); });
    expect(within(nav).getByRole("link", { name: "Database" }))
      .toHaveAttribute("aria-current", "true");
    expect(within(nav).getByRole("link", { name: "Chat model" }))
      .not.toHaveAttribute("aria-current");
  });

  test("toggling the how-to panels preference persists it", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const box = within(sec("explanations")).getByRole("checkbox");
    expect(box).toBeChecked();
    await user.click(box);
    expect(box).not.toBeChecked();
    expect(localStorage.getItem("chessstats.how.shown")).toBe("false");
  });
});

describe("SettingsPage account card", () => {
  test("links a chess.com handle through linkSession and refreshes the account", async () => {
    const user = userEvent.setup();
    const noChess: Account = {
      ...account, chesscom_username: null, chesscom_games: 0,
    };
    const linked: Account = {
      ...noChess, chesscom_username: "alice_new", chesscom_games: 1,
    };
    h.accounts.mockResolvedValueOnce([noChess]).mockResolvedValueOnce([linked]);
    const { onAccounts } = renderPage();
    await screen.findByText("Settings");

    const card = sec("account");
    const linkBtn = await within(card).findByRole("button", {
      name: "link a chess.com username…",
    });
    await user.click(linkBtn);
    const input = within(card).getByPlaceholderText("chess.com username for this session");
    expect(within(card).getByRole("button", { name: "link" })).toBeDisabled();
    await user.type(input, "alice_new");
    await user.click(within(card).getByRole("button", { name: "link" }));

    await waitFor(() => {
      expect(h.linkSession).toHaveBeenCalledWith("alice", "alice_new", "chesscom");
    });
    await waitFor(() => expect(within(card).getByText("alice_new")).toBeInTheDocument());
    expect(card.textContent).toContain("linked 1 game");
    expect(onAccounts).toHaveBeenCalledTimes(2);
    expect(within(card).queryByPlaceholderText("chess.com username for this session"))
      .not.toBeInTheDocument();
  });

  test("cancels a pending lichess link and surfaces link failures", async () => {
    const user = userEvent.setup();
    const noHandles: Account = {
      ...account, chesscom_username: null, lichess_username: null,
      chesscom_games: 0, lichess_games: 0,
    };
    h.accounts.mockResolvedValue([noHandles]);
    renderPage();
    await screen.findByText("Settings");

    const card = sec("account");
    await user.click(await within(card).findByRole("button", {
      name: "link a lichess username…",
    }));
    expect(within(card).getByPlaceholderText("lichess username for this session"))
      .toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "cancel" }));
    expect(within(card).getByRole("button", { name: "link a lichess username…" }))
      .toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "link a lichess username…" }));
    await user.type(
      within(card).getByPlaceholderText("lichess username for this session"),
      "bad_li",
    );
    h.linkSession.mockRejectedValueOnce(new Error("409 taken"));
    await user.click(within(card).getByRole("button", { name: "link" }));
    expect(await within(card).findByText("409 taken")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "link" })).toBeEnabled();
    expect(h.linkSession).toHaveBeenCalledWith("alice", "bad_li", "lichess");
  });

  test("unlinks a handle only after confirmation and surfaces unlink errors", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const withoutChess: Account = {
      ...account, chesscom_username: null, chesscom_games: 0,
    };
    h.accounts
      .mockResolvedValueOnce([account])
      .mockResolvedValueOnce([withoutChess]);
    renderPage();
    await screen.findByText("Settings");

    const card = sec("account");
    await waitFor(() => {
      expect(within(card).getAllByRole("button", { name: "unlink" })).toHaveLength(2);
    });
    const unlinks = within(card).getAllByRole("button", { name: "unlink" });
    await user.click(unlinks[0]);
    expect(confirm).toHaveBeenCalledWith(
      "Unlinking removes the login handle; the imported games stay with the session.",
    );
    expect(h.unlinkSource).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await user.click(unlinks[0]);
    await waitFor(() => expect(h.unlinkSource).toHaveBeenCalledWith(1, "chesscom"));
    await waitFor(() => {
      expect(within(card).getByRole("button", { name: "link a chess.com username…" }))
        .toBeInTheDocument();
    });
    expect(within(card).getByText("alice_li")).toBeInTheDocument();
    expect(h.accounts).toHaveBeenCalledTimes(2);

    h.unlinkSource.mockRejectedValueOnce(new Error("unlink denied"));
    await user.click(within(card).getByRole("button", { name: "unlink" }));
    expect(await within(card).findByText("unlink denied")).toBeInTheDocument();
  });

  test("renames the profile through renameSession and calls onRenamed", async () => {
    const user = userEvent.setup();
    const renamed: Account = { ...account, display_name: "Alicia", username: "Alicia" };
    h.accounts.mockResolvedValueOnce([account]).mockResolvedValueOnce([renamed]);
    const { onRenamed } = renderPage();
    await screen.findByText("Settings");

    const card = sec("account");
    await waitFor(() => expect(within(card).getByDisplayValue("alice")).toBeInTheDocument());
    const nameInput = within(card).getByDisplayValue("alice");
    const renameBtn = within(card).getByRole("button", { name: "rename" });
    expect(renameBtn).toBeDisabled();
    await user.clear(nameInput);
    await user.type(nameInput, "Alicia");
    expect(renameBtn).toBeEnabled();
    await user.click(renameBtn);

    expect(h.renameSession).toHaveBeenCalledWith(1, "Alicia");
    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Alicia"));
    await waitFor(() => expect(within(card).getByDisplayValue("Alicia")).toBeInTheDocument());
    expect(card.textContent).toContain("Alicia — your profile.");
    expect(h.accounts).toHaveBeenCalledTimes(2);
  });

  test("rename errors are shown with the HTTP status prefix stripped", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");

    const card = sec("account");
    await waitFor(() => expect(within(card).getByDisplayValue("alice")).toBeInTheDocument());
    const nameInput = within(card).getByDisplayValue("alice");
    await user.clear(nameInput);
    await user.type(nameInput, "Bob");
    h.renameSession.mockRejectedValueOnce(new Error("409 name already used"));
    await user.click(within(card).getByRole("button", { name: "rename" }));
    expect(await within(card).findByText("name already used")).toBeInTheDocument();
  });

  test("renders a placeholder and disabled controls when no account matches the user", async () => {
    h.accounts.mockResolvedValue([]);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("account");
    await waitFor(() => expect(h.accounts).toHaveBeenCalledWith());
    expect(within(card).getByText("loading…")).toBeInTheDocument();
    expect(within(card).getByRole("textbox")).toBeDisabled();
    expect(within(card).getByRole("button", { name: "rename" })).toBeDisabled();
  });

  test("account load failure is surfaced in the card", async () => {
    h.accounts.mockRejectedValue(new Error("accounts down"));
    renderPage();
    await screen.findByText("Settings");
    expect(await within(sec("account")).findByText("accounts down")).toBeInTheDocument();
  });
});

describe("SettingsPage danger zone", () => {
  test("wipes data with also_settings, shows the message and reloads settings", async () => {
    const user = userEvent.setup();
    renderPage({ profileName: "Alice P" });
    await screen.findByText("Settings");
    const danger = sec("danger");
    const input = within(danger).getByPlaceholderText("Type Alice P to confirm");
    const btn = within(danger).getByRole("button", { name: "Delete Alice P's data" });
    expect(btn).toBeDisabled();
    await user.type(input, "Alice P");
    expect(btn).toBeEnabled();
    await user.click(within(danger).getByRole("checkbox", {
      name: /Also erase this account's settings/,
    }));
    await user.click(btn);

    expect(h.wipeAccountData).toHaveBeenCalledWith("Alice P", { also_settings: true });
    expect(await within(danger).findByText(
      "5 games of Alice P deleted Settings erased too.",
    )).toBeInTheDocument();
    await waitFor(() => expect(h.settings).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(input).toHaveValue(""));
  });

  test("wipes without settings, shows singular counts and surfaces wipe errors", async () => {
    const user = userEvent.setup();
    h.wipeAccountData.mockResolvedValueOnce({
      games: 1, handles: ["alice"], settings_reset: false,
    });
    renderPage();
    await screen.findByText("Settings");
    const danger = sec("danger");
    const input = within(danger).getByPlaceholderText("Type alice to confirm");
    const btn = within(danger).getByRole("button", { name: "Delete alice's data" });
    await user.type(input, "alice");
    await user.click(btn);

    expect(h.wipeAccountData).toHaveBeenCalledWith("alice", { also_settings: false });
    expect(await within(danger).findByText("1 game of alice deleted")).toBeInTheDocument();
    expect(h.settings).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(input).toHaveValue(""));

    h.wipeAccountData.mockRejectedValueOnce(new Error("409 sync running"));
    await user.type(input, "alice");
    await user.click(btn);
    expect(await within(danger).findByText("409 sync running")).toBeInTheDocument();
  });

  test("a settings reload failure after an erase is surfaced", async () => {
    const user = userEvent.setup();
    h.settings
      .mockResolvedValueOnce({ settings: settings(), defaults: settings(), env: {} })
      .mockRejectedValueOnce(new Error("reload down"));
    renderPage();
    await screen.findByText("Settings");
    const danger = sec("danger");
    await user.type(within(danger).getByPlaceholderText("Type alice to confirm"), "alice");
    await user.click(within(danger).getByRole("checkbox", {
      name: /Also erase this account's settings/,
    }));
    await user.click(within(danger).getByRole("button", { name: "Delete alice's data" }));
    await waitFor(() => expect(h.settings).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("reload down")).toBeInTheDocument();
  });
});

describe("SettingsPage database card", () => {
  test("moves the database and creates a new one through setDbLocation", async () => {
    const user = userEvent.setup();
    h.setDbLocation
      .mockResolvedValueOnce({
        path: "/new/chess.db", mode: "move", games: 42,
        previous_path: "/data/chess.db", note: "",
      } satisfies DbMoveResult)
      .mockResolvedValueOnce({
        path: "/fresh/chess.db", mode: "new", games: 0,
        previous_path: "/data/chess.db", note: "",
      } satisfies DbMoveResult);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("database");
    expect(within(card).getByText("/data/chess.db")).toBeInTheDocument();
    expect(card.textContent).toContain("2 MB");

    const input = within(card).getByPlaceholderText("/absolute/path/to/chessstats.db");
    const moveBtn = within(card).getByRole("button", { name: "Move database" });
    expect(moveBtn).toBeDisabled();
    await user.type(input, "/new/chess.db");
    expect(moveBtn).toBeEnabled();
    await user.click(moveBtn);

    expect(h.setDbLocation).toHaveBeenCalledWith("/new/chess.db", "move");
    await waitFor(() => {
      expect(card.textContent).toContain("moved — 42 games now at /new/chess.db.");
    });
    await waitFor(() => expect(h.dbLocation).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(input).toHaveValue(""));

    await user.click(within(card).getByRole("button", { name: "start a new database" }));
    expect(within(card).getByRole("button", { name: "Create new database" }))
      .toBeDisabled();
    await user.type(input, "/fresh/chess.db");
    await user.click(within(card).getByRole("button", { name: "Create new database" }));
    expect(h.setDbLocation).toHaveBeenLastCalledWith("/fresh/chess.db", "new");
    await waitFor(() => {
      expect(card.textContent).toContain("new empty database now at /fresh/chess.db.");
    });
  });

  test("database card surfaces load and apply errors", async () => {
    const user = userEvent.setup();
    h.dbLocation.mockRejectedValueOnce(new Error("db down"));
    h.setDbLocation.mockRejectedValueOnce(new Error("disk full"));
    renderPage();
    await screen.findByText("Settings");
    const card = sec("database");
    expect(await within(card).findByText("db down")).toBeInTheDocument();

    const input = within(card).getByPlaceholderText("/absolute/path/to/chessstats.db");
    await user.type(input, "/x/chess.db");
    await user.click(within(card).getByRole("button", { name: "Move database" }));
    expect(await within(card).findByText("disk full")).toBeInTheDocument();
    expect(input).toHaveValue("/x/chess.db");
    expect(within(card).getByRole("button", { name: "Move database" })).toBeEnabled();
  });

  test("database card shows the redirect note when the file was opened elsewhere", async () => {
    h.dbLocation.mockResolvedValue({
      ...db, size_bytes: null, opened_as: "/old/chess.db", redirected: true,
    });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("database");
    expect(await within(card).findByText("/data/chess.db")).toBeInTheDocument();
    expect(card.textContent).toContain("the server was started pointing at");
    expect(within(card).getByText("/old/chess.db")).toBeInTheDocument();
    expect(card.textContent).toContain("a redirect there follows this file");
    expect(card.textContent).not.toContain("MB");
  });
});

describe("SettingsPage storage card", () => {
  test("edits retention toggles and days, then saves the exact payload", async () => {
    const user = userEvent.setup();
    const updated = settings({
      purge_enabled: false, purge_embeddings_enabled: false,
      purge_older_than_days: 365,
    });
    h.saveSettings.mockResolvedValueOnce({ settings: updated });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("storage");
    const coach = within(card).getByRole("checkbox", { name: /Delete AI coach text/ });
    expect(coach).toBeChecked();
    await user.click(coach);
    expect(coach).not.toBeChecked();
    await user.click(within(card).getByRole("checkbox", {
      name: /Delete position embeddings/,
    }));
    await user.click(within(card).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "1 year" }));
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();
    await waitFor(() => expect(h.purgeStatus).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenCalledWith(updated, "alice");
  });

  test("sweep confirmation can be declined", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage();
    await screen.findByText("Settings");
    await user.click(within(sec("storage")).getByRole("button", { name: "Run sweep now" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain(
      "the AI coach text (moment explanations, debrief, chat) of 4 games");
    expect(confirm.mock.calls[0][0]).toContain(
      "1,300 cached position embeddings (including 100 rows of superseded embedding models)");
    expect(h.purgeRun).not.toHaveBeenCalled();
  });

  test("sweep runs without confirmation when no rows are due", async () => {
    h.purgeStatus.mockResolvedValue({
      ...purge, games_due: 0, embed_positions_due: 0, stale_vectors_due: 0,
    });
    const confirm = vi.spyOn(window, "confirm");
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const card = sec("storage");
    await waitFor(() => expect(card.textContent).toContain("0 game(s) due."));
    await user.click(within(card).getByRole("button", { name: "Run sweep now" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(h.purgeRun).toHaveBeenCalledWith();
  });

  test("sweep messages cover partial caches, singular counts, deferred compaction and empty results", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("storage");
    const runBtn = () => within(card).getByRole("button", { name: "Run sweep now" });

    h.purgeRun.mockResolvedValueOnce({
      games: 0, positions: 5, stale_vectors: 2, vacuum_error: "busy",
    } satisfies PurgeResult);
    await user.click(runBtn());
    await waitFor(() => {
      expect(card.textContent).toContain(
        "cleared embeddings of 5 positions + 2 superseded-model vector rows (compact deferred: busy)");
    });

    h.purgeRun.mockResolvedValueOnce({
      games: 1, positions: 0, stale_vectors: 0, freed_bytes: 1048576,
      vacuum_error: "locked",
    } satisfies PurgeResult);
    await user.click(runBtn());
    await waitFor(() => {
      expect(card.textContent).toContain(
        "cleared coach notes on 1 game — 1 MB back on disk (compact deferred: locked)");
    });

    h.purgeRun.mockResolvedValueOnce({
      games: 0, positions: 0, stale_vectors: 0,
    } satisfies PurgeResult);
    await user.click(runBtn());
    await waitFor(() => {
      expect(card.textContent).toContain("nothing older than the window to clear");
    });

    h.purgeRun.mockRejectedValueOnce(new Error("purge broke"));
    await user.click(runBtn());
    expect(await within(card).findByText("purge broke")).toBeInTheDocument();
    expect(runBtn()).toBeEnabled();
  });

  test("sweep status load failure is shown", async () => {
    h.purgeStatus.mockRejectedValueOnce(new Error("purge status down"));
    renderPage();
    await screen.findByText("Settings");
    expect(await within(sec("storage")).findByText("purge status down"))
      .toBeInTheDocument();
  });
});

describe("SettingsPage reference pool card", () => {
  test("reference pool load failure is shown", async () => {
    h.referencePool.mockRejectedValueOnce(new Error("pool down"));
    renderPage();
    await screen.findByText("Settings");
    expect(await within(sec("reference")).findByText("pool down")).toBeInTheDocument();
  });

  test("removal can be cancelled and surfaces purge errors while staying armed", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    const remove = await screen.findByRole("button", { name: "Remove the Lichess sample" });
    await waitFor(() => expect(remove).toBeEnabled());
    await user.click(remove);
    await user.click(screen.getByRole("button", { name: "cancel" }));
    expect(screen.getByRole("button", { name: "Remove the Lichess sample" }))
      .toBeInTheDocument();
    expect(h.referencePurge).not.toHaveBeenCalled();

    h.referencePurge.mockRejectedValueOnce(new Error("purge refused"));
    await user.click(screen.getByRole("button", { name: "Remove the Lichess sample" }));
    await user.click(screen.getByRole("button", {
      name: "Confirm — remove 500 reference games",
    }));
    expect(await within(card).findByText("purge refused")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm — remove 500 reference games" }))
      .toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "cancel" })).toBeEnabled();
  });

  test("removal is disabled when the sample holds no games", async () => {
    h.referencePool.mockResolvedValue({ ...pool, reference_games: 0 });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    await waitFor(() => {
      expect(card.textContent).toContain("80 analyzed games · 0 from the Lichess sample");
    });
    expect(within(card).getByRole("button", { name: "Remove the Lichess sample" }))
      .toBeDisabled();
  });

  test("build button starts the sample job and follows progress", async () => {
    const user = userEvent.setup();
    h.referencePool.mockResolvedValue({ ...pool, reference_games: 0 });
    h.referenceStatus.mockResolvedValue({
      ...refStatus, pool: { ...pool, reference_games: 0 },
      per_band: null, month: null, should_prompt: true, should_update: false,
    });
    h.job.mockResolvedValue({
      status: "running", error: null,
      cursor: JSON.stringify({ message: "downloading 42 MB" }),
    });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    const build = await within(card).findByRole("button",
      { name: "Build the Lichess sample" });
    await user.click(build);
    expect(h.referenceBuild).toHaveBeenCalledWith();
    await waitFor(() => expect(h.job).toHaveBeenCalledWith(77));
    expect(await within(card).findByText(
      "Building in the background — progress: downloading 42 MB")).toBeInTheDocument();
    expect(build).toBeDisabled();
  });

  test("stale or incomplete samples expose the update button and warnings", async () => {
    h.referenceStatus.mockResolvedValue({
      ...refStatus, per_band: 200, incomplete: true, should_update: true,
      month: "2026-10", age_days: 60, stale: true,
    });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    expect(await within(card).findByRole("button",
      { name: "Update the Lichess sample" })).toBeInTheDocument();
    expect(card.textContent).toContain("Sample is incomplete (200 of 500 games per band)");
    expect(card.textContent).toContain("Sample: 2026-10 · 200 games per band");
  });

  test("legacy samples show the rebuild target and unknown age", async () => {
    h.referenceStatus.mockResolvedValue({
      ...refStatus, per_band: null, month: null, built_utc: null, age_days: null,
      incomplete: true, stale: true, should_update: true,
    });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    expect(await within(card).findByText(
      "Legacy sample — rebuild it to reach 500 games per band")).toBeInTheDocument();
    expect(card.textContent).toContain(
      "Sample age is unknown — update it to follow the latest Lichess dump");
  });

  test("build-start errors and failed resumed jobs are surfaced", async () => {
    const user = userEvent.setup();
    h.referencePool.mockResolvedValue({ ...pool, reference_games: 0 });
    h.referenceStatus.mockResolvedValue({
      ...refStatus, pool: { ...pool, reference_games: 0 },
      per_band: null, month: null, should_prompt: true,
    });
    h.referenceBuild.mockRejectedValueOnce(new Error("build refused"));
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    await user.click(await within(card).findByRole("button",
      { name: "Build the Lichess sample" }));
    expect(await within(card).findByText("build refused")).toBeInTheDocument();
  });

  test("a resumed build job showing progress and a failure updates the card", async () => {
    h.referenceStatus.mockResolvedValue({
      ...refStatus,
      active_job: { job_id: 9, status: "running", cursor: null },
    });
    h.job.mockResolvedValue({ status: "failed", error: "stockfish crashed", cursor: "not-json" });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("reference");
    expect(await within(card).findByText("Build failed: stockfish crashed"))
      .toBeInTheDocument();
    expect(h.job).toHaveBeenCalledWith(9);
  });
});

/** capture the poll intervals started by the opponent job buttons (only the
 * async job-poll callbacks, ignoring the polling intervals of `waitFor`) */
function captureIntervals() {
  const callbacks: Array<() => Promise<void>> = [];
  vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void) => {
    if (fn.constructor.name === "AsyncFunction") {
      callbacks.push(fn as unknown as () => Promise<void>);
    }
    return 1;
  }) as unknown as typeof setInterval);
  return callbacks;
}

describe("SettingsPage opponent accounts card", () => {
  test("shows counts, country coverage, last check and the closed-account report", async () => {
    h.opponentsWatch.mockResolvedValue({
      ...watch, n: 5, open: 2, closed: 1, gone: 1, unknown: 1,
      countries_known: 3, countries_unchecked: 2, opponents_total: 5,
      last_sweep_utc: at("2026-12-20"),
    });
    h.opponentsClosedReport.mockResolvedValue({
      accounts: [{
        source: "lichess", username: "bob", status: "closed", status_detail: null,
        last_status_utc: null, last_checked_utc: null, games: [],
        win: 0, loss: 0, draw: 0,
      }],
      n_games: 2,
    } satisfies OpponentClosedReport);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("opponents");
    await waitFor(() => expect(h.opponentsClosedReport).toHaveBeenCalledWith());
    expect(card.textContent).toContain("5 opponent account(s) on record");
    expect(card.textContent).toContain("open 2");
    expect(card.textContent).toContain("closed 1");
    expect(card.textContent).toContain("gone 1");
    expect(card.textContent).toContain("unknown 1");
    expect(card.textContent).toContain("3 of 5 opponents have a country flag");
    expect(card.textContent).toContain("last check");
    expect(card.textContent).toContain(
      "the full report — closed/gone accounts and the games you played against them — is on the opponents tab");
  });

  test("opponent watch load failure is shown", async () => {
    h.opponentsWatch.mockRejectedValueOnce(new Error("watch down"));
    renderPage();
    await screen.findByText("Settings");
    expect(await within(sec("opponents")).findByText("watch down")).toBeInTheDocument();
  });

  test("checking accounts now polls the job until complete and refreshes status", async () => {
    const user = userEvent.setup();
    const callbacks = captureIntervals();
    renderPage();
    await screen.findByText("Settings");
    const card = sec("opponents");
    await user.click(within(card).getByRole("button", { name: "Check accounts now" }));
    expect(h.opponentsWatchRun).toHaveBeenCalledWith();
    expect(within(card).getByRole("button", { name: "checking…" })).toBeDisabled();
    expect(card.textContent).toContain("checking every opponent account… a few minutes");

    await waitFor(() => expect(callbacks).toHaveLength(1));
    await act(async () => { await callbacks[0](); });
    expect(h.job).toHaveBeenCalledWith(9);
    await waitFor(() => {
      expect(within(card).getByRole("button", { name: "Check accounts now" })).toBeEnabled();
    });
    expect(card.textContent).not.toContain("checking every opponent account");
    await waitFor(() => expect(h.opponentsWatch).toHaveBeenCalledTimes(2));
  });

  test("opponent account sweep reports job failures and immediate start errors", async () => {
    const user = userEvent.setup();
    const callbacks = captureIntervals();
    h.job.mockResolvedValueOnce({ status: "failed", error: "boom", cursor: null });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("opponents");

    await user.click(within(card).getByRole("button", { name: "Check accounts now" }));
    await waitFor(() => expect(callbacks).toHaveLength(1));
    await act(async () => { await callbacks[0](); });
    expect(await within(card).findByText("sweep failed: boom")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Check accounts now" })).toBeEnabled();

    h.opponentsWatchRun.mockRejectedValueOnce(new Error("sweep refused"));
    await user.click(within(card).getByRole("button", { name: "Check accounts now" }));
    expect(await within(card).findByText("sweep refused")).toBeInTheDocument();
    expect(card.textContent).not.toContain("checking every opponent account");
    expect(within(card).getByRole("button", { name: "Check accounts now" })).toBeEnabled();
  });

  test("fetching flags polls the country job, reports failures and start errors", async () => {
    const user = userEvent.setup();
    const callbacks = captureIntervals();
    h.job
      .mockResolvedValueOnce({ status: "failed", error: null, cursor: null })
      .mockResolvedValueOnce({ status: "complete", error: null, cursor: null });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("opponents");

    await user.click(within(card).getByRole("button", { name: "Fetch flags" }));
    expect(h.opponentsCountriesRun).toHaveBeenCalledWith();
    expect(within(card).getByRole("button", { name: "fetching flags…" })).toBeDisabled();
    expect(card.textContent).toContain(
      "fetching country flags — one profile read per opponent…");
    await waitFor(() => expect(callbacks).toHaveLength(1));
    await act(async () => { await callbacks[0](); });
    expect(await within(card).findByText("sweep failed: unknown error")).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Fetch flags" }));
    await waitFor(() => expect(callbacks).toHaveLength(2));
    await act(async () => { await callbacks[1](); });
    await waitFor(() => expect(card.textContent).not.toContain("fetching country flags"));
    expect(within(card).getByRole("button", { name: "Fetch flags" })).toBeEnabled();

    h.opponentsCountriesRun.mockRejectedValueOnce(new Error("flags refused"));
    await user.click(within(card).getByRole("button", { name: "Fetch flags" }));
    expect(await within(card).findByText("flags refused")).toBeInTheDocument();
    expect(card.textContent).not.toContain("fetching country flags");
    expect(within(card).getByRole("button", { name: "Fetch flags" })).toBeEnabled();
  });
});

describe("SettingsPage backups card", () => {
  test("backup list load failure and backup run failure are surfaced", async () => {
    const user = userEvent.setup();
    h.backups.mockRejectedValueOnce(new Error("list down"));
    h.backupRun.mockRejectedValueOnce(new Error("backup failed"));
    renderPage();
    await screen.findByText("Settings");
    const card = sec("backups");
    expect(await within(card).findByText("list down")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back up now" }));
    expect(await within(card).findByText("backup failed")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Back up now" })).toBeEnabled();
  });

  test("backup deletion can be declined and delete errors are shown", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("backups");
    await waitFor(() => {
      expect(within(card).getByText("chess-2026-12-20.db")).toBeInTheDocument();
    });
    await user.click(within(card).getByRole("button", { name: "delete" }));
    expect(confirm).toHaveBeenCalledWith("delete backup chess-2026-12-20.db?");
    expect(h.backupDelete).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    h.backupDelete.mockRejectedValueOnce(new Error("cannot delete"));
    await user.click(within(card).getByRole("button", { name: "delete" }));
    expect(h.backupDelete).toHaveBeenCalledWith("chess-2026-12-20.db");
    expect(await within(card).findByText("cannot delete")).toBeInTheDocument();
  });

  test("edits backup toggles and numeric inputs and saves the exact payload", async () => {
    const user = userEvent.setup();
    const updated = settings({
      backup_enabled: true, backup_interval_hours: 48, backup_keep: 10,
    });
    h.saveSettings.mockResolvedValueOnce({ settings: updated });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("backups");
    await user.click(within(card).getByRole("checkbox", {
      name: /Back the database up automatically/,
    }));
    fireEvent.change(within(card).getByLabelText(/Interval \(hours\)/), {
      target: { value: "48" },
    });
    fireEvent.change(within(card).getByLabelText(/Snapshots kept/), {
      target: { value: "10" },
    });
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenCalledWith(updated, "alice");
  });

  test("backup list shows the empty state", async () => {
    h.backups.mockResolvedValue({ backups: [] });
    renderPage();
    await screen.findByText("Settings");
    const card = sec("backups");
    expect(await within(card).findByText(
      "no backup yet — run one now or turn on the weekly backup",
    )).toBeInTheDocument();
    expect(card.textContent).toContain("0 backup(s) on disk");
  });

  test("backup entry omits a missing game count and a run without pruning omits the prune note", async () => {
    const user = userEvent.setup();
    h.backups
      .mockResolvedValueOnce({ backups: [{ ...backup, games: null }] })
      .mockResolvedValueOnce({ backups: [] });
    h.backupRun.mockResolvedValueOnce({
      name: "fresh.db", utc: at("2026-12-21"), bytes: 2 * 1048576,
      games: 0, pruned: [],
    } satisfies BackupRunResult);
    renderPage();
    await screen.findByText("Settings");
    const card = sec("backups");
    await waitFor(() => {
      expect(within(card).getByText("chess-2026-12-20.db")).toBeInTheDocument();
    });
    expect(card.textContent).not.toContain("game(s)");
    await user.click(within(card).getByRole("button", { name: "Back up now" }));
    await waitFor(() => {
      expect(card.textContent).toContain("snapshot saved — fresh.db (2 MB, 0 games)");
    });
    expect(card.textContent).not.toContain("old backup(s) pruned");
    expect(card.textContent).toContain("0 backup(s) on disk");
  });
});

describe("SettingsPage chat model, embeddings and usage", () => {
  test("edits chat model, embeddings and automatic sync fields and saves the exact payload", async () => {
    const user = userEvent.setup();
    const expected = settings({
      api_format: "ollama", temperature: 1.5, max_tokens: 4096, timeout: 90,
      embed_url: "http://embed/v1/embeddings", embed_model: "embed-y",
      auto_sync_enabled: true, auto_sync_interval_hours: 12, auto_coach_last_n: 25,
    });
    h.saveSettings.mockResolvedValueOnce({ settings: expected });
    renderPage();
    await screen.findByText("Settings");

    const chat = sec("chat");
    await user.click(within(chat).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /ollama/ }));
    fireEvent.change(within(chat).getByLabelText(/Temperature/), {
      target: { value: "1.5" },
    });
    fireEvent.change(within(chat).getByLabelText(/Max tokens/), {
      target: { value: "4096" },
    });
    fireEvent.change(within(chat).getByLabelText(/Timeout \(s\)/), {
      target: { value: "90" },
    });
    const emb = sec("embeddings");
    fireEvent.change(within(emb).getByLabelText(/Embed URL/), {
      target: { value: "http://embed/v1/embeddings" },
    });
    fireEvent.change(within(emb).getByLabelText(/Embed model/), {
      target: { value: "embed-y" },
    });
    const sync = sec("sync");
    await user.click(within(sync).getByRole("checkbox", {
      name: /Fetch \+ analyze new games automatically/,
    }));
    fireEvent.change(within(sync).getByLabelText(/Interval \(hours\)/), {
      target: { value: "12" },
    });
    fireEvent.change(within(sync).getByLabelText(/Auto-coach/), {
      target: { value: "25" },
    });
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenCalledWith(expected, "alice");
  });

  test("marks chat and embeddings fields whose value comes from the environment", async () => {
    const s = settings();
    h.settings.mockResolvedValue({
      settings: s,
      defaults: settings(),
      env: { llm_url: s.llm_url, embed_url: s.embed_url, llm_model: "other-model" },
    });
    renderPage();
    await screen.findByText("Settings");
    expect(sec("chat").textContent).toContain("from environment");
    expect(sec("embeddings").textContent).toContain("from environment");
    expect(within(sec("chat")).getByText(/Exactly as the server knows it/).textContent)
      .not.toContain("from environment");
  });

  test("renders usage windows, reasoning tokens and the unknown-price warning", async () => {
    const rich: LlmUsageSummary = {
      ...usage,
      price: null,
      windows: {
        today: { calls: 0, prompt_tokens: 100, completion_tokens: 0, reasoning_tokens: 0, cost_usd: 0 },
        week: { calls: 2, prompt_tokens: 0, completion_tokens: 800, reasoning_tokens: 0, cost_usd: 0.005 },
        month: { calls: 4, prompt_tokens: 2_000_000, completion_tokens: 500_000, reasoning_tokens: 0, cost_usd: 12.5 },
        all: { calls: 7, prompt_tokens: 3000, completion_tokens: 1000, reasoning_tokens: 0, cost_usd: 1 },
      },
      by_purpose: [{
        purpose: "moment", calls: 1, prompt_tokens: 1000, completion_tokens: 100,
        reasoning_tokens: 1500, cost_usd: 0.25,
      }],
    };
    h.llmUsage.mockResolvedValue(rich);
    renderPage();
    await screen.findByText("Settings");
    const chat = sec("chat");
    await waitFor(() => expect(chat.textContent).toContain("$0.0050"));
    expect(chat.textContent).toContain("$0");
    expect(chat.textContent).toContain("$12.50");
    expect(chat.textContent).toContain("$1.00");
    expect(chat.textContent).toContain("0 calls · 100 tokens");
    expect(chat.textContent).toContain("2.50M tokens");
    expect(chat.textContent).toContain("4.0k tokens");
    expect(chat.textContent).toContain("moment");
    expect(chat.textContent).toContain("1 calls · 1.1k tokens (reasoning 1.5k)");
    expect(chat.textContent).toContain("$0.250");
    expect(chat.textContent).toContain("No price known for model-x");
  });

  test("usage is refreshed after a save and omitted when loading fails", async () => {
    const user = userEvent.setup();
    h.llmUsage
      .mockResolvedValueOnce(usage)
      .mockRejectedValueOnce(new Error("usage down"));
    renderPage();
    await screen.findByText("Settings");
    expect(await screen.findByText("LLM usage")).toBeInTheDocument();
    const model = screen.getByDisplayValue("model-x");
    await user.clear(model);
    await user.type(model, "new-model");
    h.saveSettings.mockResolvedValueOnce({
      settings: settings({ llm_model: "new-model" }),
    });
    await user.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() => expect(h.llmUsage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("LLM usage")).not.toBeInTheDocument());
  });

  test("edits custom prices, clamps the peak multiplier, clears fields to zero and resets to defaults", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const chat = sec("chat");
    const inputField = () => within(chat).getByLabelText(/Input \(cache miss\)/);
    const peakField = () => within(chat).getByLabelText(/Peak multiplier/);
    expect(inputField()).toHaveAttribute("placeholder", "0.3");

    fireEvent.change(inputField(), { target: { value: "0.6" } });
    expect(inputField()).toHaveValue(0.6);
    fireEvent.change(peakField(), { target: { value: "0.5" } });
    expect(peakField()).toHaveValue(1);
    fireEvent.change(within(chat).getByLabelText(/Output/), { target: { value: "" } });

    const expected = settings({
      llm_prices: {
        "model-x": { input: 0.6, input_cached: 0.03, output: 0, peak_multiplier: 1 },
      },
    });
    h.saveSettings.mockResolvedValueOnce({ settings: expected });
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenCalledWith(expected, "alice");

    const reset = await within(chat).findByRole("button", { name: "reset to defaults" });
    await user.click(reset);
    expect(within(chat).queryByRole("button", { name: "reset to defaults" }))
      .not.toBeInTheDocument();
    expect((inputField() as HTMLInputElement).value).toBe("");
    expect(inputField()).toHaveAttribute("placeholder", "0.3");
    h.saveSettings.mockResolvedValueOnce({ settings: settings() });
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenLastCalledWith(settings(), "alice");
  });

  test("prefills stored custom prices", async () => {
    const custom = settings({
      llm_prices: {
        "model-x": { input: 0.5, input_cached: 0.1, output: 1, peak_multiplier: 2 },
      },
    });
    h.settings.mockResolvedValue({ settings: custom, defaults: settings(), env: {} });
    renderPage();
    await screen.findByText("Settings");
    const chat = sec("chat");
    expect(within(chat).getByLabelText(/Input \(cache miss\)/)).toHaveValue(0.5);
    expect(within(chat).getByLabelText(/Peak multiplier/)).toHaveValue(2);
    expect(within(chat).getByRole("button", { name: "reset to defaults" }))
      .toBeInTheDocument();
  });

  test("price edits are ignored while the model name is empty", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const chat = sec("chat");
    fireEvent.change(within(chat).getByLabelText(/Model name/), {
      target: { value: "  " },
    });
    fireEvent.change(within(chat).getByLabelText(/Input \(cache miss\)/), {
      target: { value: "2" },
    });
    const expected = settings({ llm_model: "  " });
    h.saveSettings.mockResolvedValueOnce({ settings: expected });
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(h.saveSettings).toHaveBeenCalledWith(expected, "alice");
  });

  test("Test connection surfaces request errors and embedding failure details", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    h.testSettings.mockRejectedValueOnce(new Error("test down"));
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("test down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();

    h.testSettings.mockResolvedValueOnce({
      model: "model-x", llm_url: "http://localhost:11434/v1", ok: true,
      embeddings_ok: false, embeddings_error: "embed refused",
    } satisfies SettingsTestResult);
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => {
      expect(document.body.textContent).toContain(
        "ok — model-x @ http://localhost:11434/v1 in — ms");
    });
    expect(document.body.textContent).toContain("embed refused");
  });

  test("save shows the busy state, surfaces errors and keeps the form dirty", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Settings");
    const model = screen.getByLabelText(/Model name/);
    await user.clear(model);
    await user.type(model, "new-model");

    const pending = Promise.withResolvers<{ settings: LlmSettings }>();
    h.saveSettings.mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(screen.getByRole("button", { name: "saving…" })).toBeDisabled();
    await act(async () => {
      pending.resolve({ settings: settings({ llm_model: "new-model" }) });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "save" })).toBeEnabled());
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();

    await user.clear(model);
    await user.type(model, "bad-model");
    h.saveSettings.mockRejectedValueOnce(new Error("save denied"));
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("save denied")).toBeInTheDocument();
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
  });

  test("language save failure keeps the interface unchanged and shows the error", async () => {
    const user = userEvent.setup();
    h.saveSettings.mockRejectedValue(new Error("lang denied"));
    renderPage();
    await screen.findByText("Settings");
    await user.click(screen.getByRole("button", { name: "Français" }));
    expect(h.saveSettings).toHaveBeenCalledWith({ language: "fr" }, "alice");
    expect(await screen.findByText("lang denied")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Réglages" })).not.toBeInTheDocument();
  });

  test("backup run surfaces in the activity dock with the backups settings target", async () => {
    const user = userEvent.setup();
    const run = Promise.withResolvers<BackupRunResult>();
    h.backupRun.mockReturnValue(run.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <SettingsPage user="alice" onAccounts={vi.fn()} onRenamed={vi.fn()} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByText("Settings");
    await user.click(screen.getByRole("button", { name: "Back up now" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("creating a backup…");
    await user.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "backups" });

    await act(async () => {
      run.resolve({
        name: "chess-2026-12-21.db", utc: at("2026-12-21"),
        bytes: 4 * 1048576, games: 1300, pruned: ["old.db"],
      } satisfies BackupRunResult);
      await Promise.resolve();
    });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("backup saved");
    await user.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "backups" });
  });

  test("Test connection surfaces in the activity dock with the chat settings target", async () => {
    const user = userEvent.setup();
    const run = Promise.withResolvers<SettingsTestResult>();
    h.testSettings.mockReturnValue(run.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <SettingsPage user="alice" onAccounts={vi.fn()} onRenamed={vi.fn()} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByText("Settings");
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("testing the model connection…");
    await user.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "chat" });

    await act(async () => {
      run.resolve({
        model: "model-x", llm_url: "http://localhost:11434/v1", ok: true,
        ms: 120, embeddings_ok: null,
      });
      await Promise.resolve();
    });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("connection test finished");
    await user.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith(
      { kind: "settings", section: "chat" });
  });

  test("building the reference sample pokes the global status trackers", async () => {
    const user = userEvent.setup();
    h.referencePool.mockResolvedValue({ ...pool, reference_games: 0 });
    h.referenceStatus.mockResolvedValue({
      ...refStatus, pool: { ...pool, reference_games: 0 },
      per_band: null, month: null, should_prompt: true, should_update: false,
    });
    const onPoke = vi.fn();
    window.addEventListener("chessstats:poke-status", onPoke);
    try {
      render(
        <LangProvider>
          <ActivityProvider>
            <SettingsPage user="alice" onAccounts={vi.fn()} onRenamed={vi.fn()} />
          </ActivityProvider>
        </LangProvider>,
      );
      await screen.findByText("Settings");
      const card = sec("reference");
      const build = await within(card).findByRole("button",
        { name: "Build the Lichess sample" });
      await user.click(build);
      expect(onPoke).toHaveBeenCalled();
    } finally {
      window.removeEventListener("chessstats:poke-status", onPoke);
    }
  });
});
