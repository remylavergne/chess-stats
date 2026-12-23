// @vitest-environment jsdom
// Locks SettingsPage: loading/error states, all mount api calls, form edit +
// save with the exact settings payload, connection test result, backups and
// purge actions, reference-pool removal, and the language toggle.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Account, BackupFile, BackupRunResult, DbLocation, LlmSettings,
  LlmUsageSummary, OpponentWatchStatus, PurgeStatus, ReferencePool,
  SettingsTestResult,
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
  referencePurge: vi.fn(),
  opponentsWatch: vi.fn(),
  opponentsClosedReport: vi.fn(),
  dbLocation: vi.fn(),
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
      referencePurge: h.referencePurge,
      opponentsWatch: h.opponentsWatch,
      opponentsClosedReport: h.opponentsClosedReport,
      dbLocation: h.dbLocation,
    },
  };
});

import { LangProvider } from "@/lib/i18n";
import { SettingsPage } from "@/pages/SettingsPage";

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

function renderPage() {
  const onAccounts = vi.fn();
  const onRenamed = vi.fn();
  const utils = render(
    <LangProvider>
      <SettingsPage user="alice" onAccounts={onAccounts} onRenamed={onRenamed} />
    </LangProvider>,
  );
  return { ...utils, onAccounts, onRenamed };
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
  h.referencePurge.mockResolvedValue({
    games: 500, moves: 1000, positions: 500, evaluations: 200, payloads: 500,
  });
  h.opponentsWatch.mockResolvedValue(watch);
  h.opponentsClosedReport.mockResolvedValue({ accounts: [], n_games: 0 });
  h.dbLocation.mockResolvedValue(db);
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
