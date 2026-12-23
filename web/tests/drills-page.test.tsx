// @vitest-environment jsdom
// Locks DrillsPage: loading/error/empty states, deck sidebar stats, the
// current drill card, graded attempt → verdict → stats refresh, practice
// redo (schedule frozen, no solve_ms), miss + reveal answer, next card,
// and attempt failures restoring the card.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  DrillAttemptResult, DrillItem, DrillStats,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  drillsStats: vi.fn(),
  drillsQueue: vi.fn(),
  drillsAttempt: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      drillsStats: h.drillsStats,
      drillsQueue: h.drillsQueue,
      drillsAttempt: h.drillsAttempt,
    },
  };
});

// Hold the board at arm's length: the test drives `onMove` with one legal
// move (e2e4) instead of simulating a chessground drag in jsdom.
vi.mock("@/components/Board", () => ({
  Board: (props: {
    onMove?: (from: string, to: string) => void;
    interactive?: boolean;
  }) => (
    <button
      type="button"
      data-testid="board"
      disabled={!props.onMove || props.interactive === false}
      onClick={() => props.onMove?.("e2", "e4")}
    >
      mock board
    </button>
  ),
}));

import { LangProvider } from "@/lib/i18n";
import { DrillsPage } from "@/pages/DrillsPage";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const BLACK_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";

function item(over: Partial<DrillItem> = {}): DrillItem {
  return {
    move_id: 101,
    game_id: 55,
    my_game_no: 12,
    ply: 32,
    before_fen: START_FEN,
    color: "white",
    played_san: "Qh5",
    label: "blunder",
    wc_loss: 0.4,
    best_uci: "e2e4",
    engine_line: null,
    eco: "C20",
    opening: "King's Pawn Opening",
    lapses: 1,
    successes: 2,
    found_at_depth: 1,
    prev_uci: "e7e5",
    due_in_min: 0,
    scheduled: false,
    priority: true,
    ...over,
  };
}

const secondItem = item({
  move_id: 202,
  game_id: 56,
  my_game_no: 13,
  ply: 18,
  before_fen: BLACK_FEN,
  color: "black",
  played_san: "Nf6",
  label: "mistake",
  eco: "C50",
  opening: "Italian Game",
  found_at_depth: 3,
  priority: false,
});

const scheduledItem = item({
  move_id: 303,
  game_id: 57,
  opening: "Endgame Technique",
  eco: "K30",
  scheduled: true,
  due_in_min: 90,
});

function stats(over: Partial<DrillStats> = {}): DrillStats {
  return {
    candidates: 12,
    fresh: 5,
    due: 3,
    mastered: 2,
    hits: 10,
    misses: 4,
    depth1: 6,
    streak: 4,
    longest_streak: 9,
    today_drills: 2,
    today_hits: 1,
    days_active: 7,
    history: [
      { day: "2026-12-22", drills: 3, hits: 2, solve_avg_ms: 4200 },
      { day: "2026-12-23", drills: 0, hits: 0, solve_avg_ms: null },
    ],
    solve_ms: 5000,
    solve_n: 2,
    today_solve_avg_ms: 4200,
    ...over,
  };
}

function attempt(over: Partial<DrillAttemptResult> = {}): DrillAttemptResult {
  return {
    move_id: 101,
    verdict: "best",
    wc_loss: 0,
    best_uci: "e2e4",
    best_san: "e4",
    user_uci: "e2e4",
    after_fen: AFTER_FEN,
    hit: true,
    interval_min: 1440,
    solve_ms: 3000,
    climb: 2,
    ...over,
  };
}

function renderPage() {
  render(
    <LangProvider>
      <DrillsPage user="alice" />
    </LangProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  for (const fn of Object.values(h)) fn.mockReset();
  h.drillsStats.mockResolvedValue(stats());
  h.drillsQueue.mockResolvedValue({ items: [item()] });
  h.drillsAttempt.mockResolvedValue(attempt());
});

describe("DrillsPage", () => {
  test("shows a loading state until the deck resolves", () => {
    h.drillsStats.mockReturnValue(new Promise(() => {}));
    h.drillsQueue.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("loading drill deck…")).toBeInTheDocument();
  });

  test("surfaces a deck API rejection without crashing", async () => {
    h.drillsStats.mockRejectedValue(new Error("deck unavailable"));
    h.drillsQueue.mockRejectedValue(new Error("deck unavailable"));
    renderPage();
    expect(await screen.findByText("Error: deck unavailable")).toBeInTheDocument();
    expect(screen.queryByText("loading drill deck…")).not.toBeInTheDocument();
  });

  test("empty deck explains nothing is due and reloads on demand", async () => {
    const user = userEvent.setup();
    h.drillsQueue.mockResolvedValue({ items: [scheduledItem] });
    renderPage();

    expect(await screen.findByText("no positions due right now.")).toBeInTheDocument();
    expect(screen.getByText(
      "1 scheduled from today will come back later; new games you analyze add fresh ones automatically.",
    )).toBeInTheDocument();
    expect(screen.getByText(/queued for later today:/)).toHaveTextContent(
      "Endgame Technique (scheduled in 2h)",
    );

    await user.click(screen.getByRole("button", { name: "reload deck" }));
    await waitFor(() => expect(h.drillsQueue).toHaveBeenCalledTimes(2));
    expect(h.drillsStats).toHaveBeenCalledTimes(2);
  });

  test("renders the queue card, sidebar stats, and upcoming drills", async () => {
    h.drillsQueue.mockResolvedValue({ items: [item(), secondItem, scheduledItem] });
    renderPage();

    expect(await screen.findByText("King's Pawn Opening")).toBeInTheDocument();
    expect(h.drillsStats).toHaveBeenCalledWith("alice");
    expect(h.drillsQueue).toHaveBeenCalledWith("alice", 20);

    // card header
    expect(screen.getByText("C20")).toBeInTheDocument();
    expect(screen.getByText("move 17 · you played Qh5 (blunder)")).toBeInTheDocument();
    expect(screen.getByText(/you play white/)).toBeInTheDocument();
    expect(screen.getByText("one-ply miss")).toBeInTheDocument();
    expect(screen.getByText("pattern focus")).toBeInTheDocument();
    expect(screen.getByText(
      "Your move. Find the engine's choice — you had it in the game, and lost it.",
    )).toBeInTheDocument();

    // sidebar stats
    expect(screen.getByText(/🔥 4/)).toBeInTheDocument();
    expect(screen.getByText(/days · best 9/)).toBeInTheDocument();
    expect(screen.getByText(/2 today \(1 hit\)/)).toBeInTheDocument();
    expect(screen.getByText("due now")).toBeInTheDocument();
    expect(screen.getAllByText("one-ply misses")).toHaveLength(2);
    expect(screen.getByText("10 / 4")).toBeInTheDocument();

    // scheduled items are not due now, only listed below
    expect(screen.getByText(/queued for later today:/)).toHaveTextContent(
      "Endgame Technique (scheduled in 2h)",
    );
  });

  test("answering a card grades it, shows the verdict, refreshes stats, and advances", async () => {
    const user = userEvent.setup();
    h.drillsQueue.mockResolvedValue({ items: [item(), secondItem] });
    renderPage();
    await screen.findByText("King's Pawn Opening");

    await user.click(screen.getByTestId("board"));
    expect(h.drillsAttempt).toHaveBeenCalledTimes(1);
    expect(h.drillsAttempt).toHaveBeenCalledWith(
      "alice", 101, "e2e4", false, expect.any(Number),
    );

    expect(await screen.findByText(/That's the move\./)).toBeInTheDocument();
    expect(screen.getByText(/Best — exactly the engine's move/)).toBeInTheDocument();
    expect(screen.getByText(/solved in 3s/)).toBeInTheDocument();
    expect(screen.getByText(/back in 1 day/)).toBeInTheDocument();
    expect(screen.getByText(/instant solve — skipped a rung/)).toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeDisabled();

    // onDone refreshes the sidebar stats
    await waitFor(() => expect(h.drillsStats).toHaveBeenCalledTimes(2));

    // next drill advances to the second card
    await user.click(screen.getAllByRole("button", { name: "next drill" })[0]);
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(screen.getByText(/you play black/)).toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeEnabled();
  });

  test("redo replays the card as practice with the schedule frozen", async () => {
    const user = userEvent.setup();
    h.drillsAttempt
      .mockResolvedValueOnce(attempt())
      .mockResolvedValueOnce(attempt({ climb: null }));
    renderPage();
    await screen.findByText("King's Pawn Opening");

    await user.click(screen.getByTestId("board"));
    await screen.findByText(/That's the move\./);

    await user.click(screen.getAllByRole("button", { name: "redo" })[0]);
    expect(screen.getByText(
      "Your move. Find the engine's choice — you had it in the game, and lost it.",
    )).toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeEnabled();

    await user.click(screen.getByTestId("board"));
    expect(h.drillsAttempt).toHaveBeenCalledTimes(2);
    expect(h.drillsAttempt).toHaveBeenLastCalledWith(
      "alice", 101, "e2e4", true, undefined,
    );
    expect(await screen.findByText(/practice · schedule unchanged/)).toBeInTheDocument();
    // only the graded first attempt refreshed stats (onDone); the practice
    // replay did not trigger another refresh
    await waitFor(() => expect(h.drillsStats).toHaveBeenCalledTimes(2));
    expect(h.drillsStats).toHaveBeenCalledTimes(2);
  });

  test("a miss hides the answer until the player asks to reveal it", async () => {
    const user = userEvent.setup();
    h.drillsAttempt.mockResolvedValue(attempt({
      verdict: "blunder",
      wc_loss: 0.35,
      best_uci: "g1f3",
      best_san: "Nf6",
      user_uci: "e2e4",
      hit: false,
      interval_min: 10,
      solve_ms: null,
      climb: null,
    }));
    renderPage();
    await screen.findByText("King's Pawn Opening");

    await user.click(screen.getByTestId("board"));
    expect(await screen.findByText(/Not it — but I won't flash the answer/)).toBeInTheDocument();
    expect(screen.queryByText(/engine:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nf6/)).not.toBeInTheDocument();
    expect(screen.getByText(/Qh5 is what you played in the game — this spot will come back in 10 minutes\./))
      .toBeInTheDocument();
    expect(screen.getByText(/^back in 10 min$/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "show answer" }));
    expect(screen.getByText(
      "Answer shown — redo it from memory, or take the next drill.",
    )).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "show answer" })).not.toBeInTheDocument();
    expect(screen.getByText(/engine:/)).toHaveTextContent("Nf6");
    expect(screen.getByText(/you lost 35\.0% win chance/)).toBeInTheDocument();
  });

  test("a failed attempt surfaces the error and leaves the card retryable", async () => {
    const user = userEvent.setup();
    h.drillsAttempt.mockRejectedValue(new Error("grading failed"));
    renderPage();
    await screen.findByText("King's Pawn Opening");

    await user.click(screen.getByTestId("board"));
    expect(await screen.findByText("Error: grading failed")).toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeEnabled();
    expect(screen.getByText(
      "Your move. Find the engine's choice — you had it in the game, and lost it.",
    )).toBeInTheDocument();
  });
});
