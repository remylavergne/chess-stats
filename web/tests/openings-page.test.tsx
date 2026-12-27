// @vitest-environment jsdom
// Locks OpeningsPage: loading/error/empty list states, search filtering,
// list -> detail with exact api args, book-line stepping, opening games,
// saving a note, explaining (and re-explaining) the opening, and detail errors.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  OpeningDetail, OpeningExplainResponse, OpeningList, OpeningListLine,
} from "@/lib/api";

const h = vi.hoisted(() => ({
  openingsLibrary: vi.fn(),
  openingDetail: vi.fn(),
  openingSaveNote: vi.fn(),
  openingExplain: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      openingsLibrary: h.openingsLibrary,
      openingDetail: h.openingDetail,
      openingSaveNote: h.openingSaveNote,
      openingExplain: h.openingExplain,
    },
  };
});

// the real chessground board is irrelevant to the page logic under test
vi.mock("@/components/Board", () => ({
  Board: (props: { fen: string }) => (
    <div data-testid="board" data-fen={props.fen} />
  ),
}));

import { LangProvider } from "@/lib/i18n";
import { OpeningsPage } from "@/pages/OpeningsPage";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";

const at = (d: string) => new Date(`${d}T12:00:00`).getTime();

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const FEN_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
const FEN_C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2";

const sicilian: OpeningListLine = {
  eco: "B20",
  name: "Sicilian Defence",
  games: 12,
  wins: 5,
  draws: 2,
  losses: 5,
  score_pct: 50,
  last_utc: at("2026-12-18"),
  wrong_pct: 42,
  wrong_games: 5,
  avg_first_error_ply: 7,
  repeat: {
    ply: 3, san: "d6", from_sq: "d7", to_sq: "d6",
    best_san: "d5", best_uci: "d7d5", count: 3, avg_wc_loss: 0.1,
  },
  has_note: false,
  note_updated_utc: null,
  has_explanation: false,
  explanation_updated_utc: null,
};

const italian: OpeningListLine = {
  eco: "C50",
  name: "Italian Game",
  games: 8,
  wins: 3,
  draws: 2,
  losses: 3,
  score_pct: 50,
  last_utc: null,
  wrong_pct: null,
  wrong_games: null,
  avg_first_error_ply: null,
  repeat: null,
  has_note: true,
  note_updated_utc: at("2026-12-10"),
  has_explanation: true,
  explanation_updated_utc: at("2026-12-11"),
};

function list(over: Partial<OpeningList> = {}): OpeningList {
  return { policy: "p", count: 2, lines: [sicilian, italian], ...over };
}

function detail(over: Partial<OpeningDetail> = {}): OpeningDetail {
  return {
    eco: "B20",
    name: "Sicilian Defence",
    policy: "p",
    games: 12,
    wins: 5,
    draws: 2,
    losses: 5,
    score_pct: 50,
    last_utc: at("2026-12-18"),
    wrong_games: 4,
    wrong_pct: 33,
    avg_first_error_ply: 5,
    repeat: {
      ply: 5, san: "d6", from_sq: "d7", to_sq: "d6",
      best_san: "d5", best_uci: "d7d5", count: 4, avg_wc_loss: 0.12,
      before_fen: START_FEN, label: "mistake",
      wc_before: 0.5, wc_after: 0.38, wc_loss: 0.12,
      example_game_id: 77, example_game_no: 3,
      example_start_utc: at("2026-12-18"),
      sequence: [
        { ply: 1, san: "e4", fen: FEN_E4 },
        { ply: 2, san: "c5", fen: FEN_C5 },
      ],
    },
    book: {
      pgn: "1. e4 c5",
      start_fen: START_FEN,
      moves: [
        { ply: 1, san: "e4", fen: FEN_E4 },
        { ply: 2, san: "c5", fen: FEN_C5 },
      ],
      policy: "p", horizon_ply: 20, min_games: 5, lines: [],
    },
    games_list: [
      {
        game_id: 42,
        start_utc: at("2026-12-18"),
        result: "win",
        result_pov: "win",
        my_color: "white",
        my_rating: 1500,
        opponent: "bob",
        opponent_rating: 1490,
        time_class: "rapid",
        termination: "normal",
      },
    ],
    doc: {
      note_md: "Old note",
      note_updated_utc: null,
      explanation_md: null,
      explanation_model: null,
      explanation_lang: null,
      explanation_utc: null,
    },
    ...over,
  };
}

function renderPage(initial?: { eco: string; name: string } | null) {
  const onOpen = vi.fn();
  const { container } = render(
    <LangProvider>
      <OpeningsPage user="alice" onOpen={onOpen} initial={initial} />
    </LangProvider>,
  );
  return { onOpen, container };
}

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.openingsLibrary.mockResolvedValue(list());
  h.openingDetail.mockResolvedValue(detail());
  h.openingSaveNote.mockResolvedValue({
    eco: "B20", name: "Sicilian Defence",
    note_md: "New idea", note_updated_utc: at("2026-12-20"),
  });
  h.openingExplain.mockResolvedValue({
    eco: "B20", name: "Sicilian Defence",
    body_md: "## Ideas\nDevelop pieces early.",
    model: "test-model", updated_utc: at("2026-12-20"),
  } satisfies OpeningExplainResponse);
});

describe("OpeningsPage", () => {
  test("shows the heading and loading state while the library request is pending", () => {
    h.openingsLibrary.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("openings — your repertoire, visualised")).toBeInTheDocument();
    expect(screen.getByText("loading…")).toBeInTheDocument();
    expect(h.openingsLibrary).toHaveBeenCalledWith("alice");
  });

  test("library rejection surfaces the error message without crashing", async () => {
    h.openingsLibrary.mockRejectedValue(new Error("list down"));
    renderPage();
    expect(await screen.findByText("Error: list down")).toBeInTheDocument();
    expect(screen.getByText("openings — your repertoire, visualised")).toBeInTheDocument();
    expect(screen.queryByText("loading…")).not.toBeInTheDocument();
  });

  test("empty library renders the empty state", async () => {
    h.openingsLibrary.mockResolvedValue(list({ count: 0, lines: [] }));
    renderPage();
    expect(await screen.findByText("no opening matches.")).toBeInTheDocument();
    expect(screen.getByText("0 openings")).toBeInTheDocument();
  });

  test("renders the library and filters lines from the search box", async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    expect(await screen.findByText("Sicilian Defence")).toBeInTheDocument();
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(screen.getByText("2 openings")).toBeInTheDocument();
    expect(container.textContent).toContain("12 games · 50%");
    expect(container.textContent).toContain("go wrong 42%");
    expect(container.textContent).toContain("d6 ×3 → d5");

    const input = screen.getByPlaceholderText("search an opening…");
    await user.type(input, "ital");
    expect(screen.getByText("Italian Game")).toBeInTheDocument();
    expect(screen.queryByText("Sicilian Defence")).not.toBeInTheDocument();
    expect(screen.getByText("1 openings")).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "zzz");
    expect(screen.getByText("no opening matches.")).toBeInTheDocument();
    expect(screen.getByText("0 openings")).toBeInTheDocument();
  });

  test("opens a detail, steps the book line, and opens games from the repeat and game list", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderPage();

    await user.click(await screen.findByRole("button", { name: /Sicilian Defence/ }));
    expect(await screen.findByText("your games in this line")).toBeInTheDocument();
    expect(h.openingDetail).toHaveBeenCalledWith("alice", "B20", "Sicilian Defence");

    expect(screen.getByText("move 3")).toBeInTheDocument();
    expect(screen.getByText("4 / 12")).toBeInTheDocument();
    expect(screen.getByText("33%")).toBeInTheDocument();
    expect(screen.getByText("bob")).toBeInTheDocument();
    expect(screen.getByText("your repeated mistake")).toBeInTheDocument();

    const board = () => screen.getAllByTestId("board")[0];
    expect(board()).toHaveAttribute("data-fen", START_FEN);
    await user.click(screen.getByRole("button", { name: "next" }));
    expect(board()).toHaveAttribute("data-fen", FEN_E4);
    await user.click(screen.getByRole("button", { name: "prev" }));
    expect(board()).toHaveAttribute("data-fen", START_FEN);
    await user.click(screen.getByRole("button", { name: "next" }));
    await user.click(screen.getByRole("button", { name: "next" }));
    expect(board()).toHaveAttribute("data-fen", FEN_C5);

    await user.click(screen.getByRole("button", { name: "Open game #3" }));
    expect(onOpen).toHaveBeenCalledWith(77, 5);

    await user.click(screen.getByRole("button", { name: /bob/ }));
    expect(onOpen).toHaveBeenCalledWith(42);
  });

  test("saves the note and explains the opening with exact api calls", async () => {
    const user = userEvent.setup();
    const { container } = renderPage();

    await user.click(await screen.findByRole("button", { name: /Sicilian Defence/ }));
    expect(await screen.findByText("your documentation")).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText("write your notes here…");
    expect(textarea).toHaveValue("Old note");
    const save = screen.getByRole("button", { name: "save" });
    expect(save).toBeDisabled();
    await user.clear(textarea);
    await user.type(textarea, "New idea");
    expect(save).toBeEnabled();
    await user.click(save);

    expect(h.openingSaveNote).toHaveBeenCalledWith(
      "alice", "B20", "Sicilian Defence", "New idea");
    await waitFor(() => {
      expect(container.textContent).toContain("saved 20/12/2026");
    });

    expect(screen.queryByText("Develop pieces early.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Explain this opening" }));
    expect(h.openingExplain).toHaveBeenCalledWith(
      "alice", "B20", "Sicilian Defence", false);
    expect(await screen.findByText("Develop pieces early.")).toBeInTheDocument();
    expect(container.textContent).toContain("test-model · 20/12/2026");

    h.openingExplain.mockResolvedValueOnce({
      eco: "B20", name: "Sicilian Defence",
      body_md: "Updated explanation.",
      model: "test-model", updated_utc: at("2026-12-21"),
    });
    await user.click(screen.getByRole("button", { name: /redo/ }));
    expect(h.openingExplain).toHaveBeenLastCalledWith(
      "alice", "B20", "Sicilian Defence", true);
    expect(await screen.findByText("Updated explanation.")).toBeInTheDocument();
  });

  test("detail rejection shows the error and the back button returns to the library", async () => {
    const user = userEvent.setup();
    h.openingDetail.mockRejectedValue(new Error("detail down"));
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Sicilian Defence/ }));
    expect(await screen.findByText("Error: detail down")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /back to openings/ }));
    expect(await screen.findByText("openings — your repertoire, visualised")).toBeInTheDocument();
    expect(screen.getByText("Sicilian Defence")).toBeInTheDocument();
  });

  test("opening explanation surfaces in the activity dock with the openings tab target", async () => {
    const user = userEvent.setup();
    const gen = Promise.withResolvers<OpeningExplainResponse>();
    h.openingExplain.mockReturnValue(gen.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <OpeningsPage user="alice" onOpen={vi.fn()}
                        initial={{ eco: "B20", name: "Sicilian Defence" }} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByRole("button", { name: "Explain this opening" });
    await user.click(screen.getByRole("button", { name: "Explain this opening" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("the coach is writing the explanation…");
    await user.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "openings" });

    await act(async () => {
      gen.resolve({
        eco: "B20", name: "Sicilian Defence",
        body_md: "## Ideas\nDevelop pieces early.",
        model: "test-model", updated_utc: at("2026-12-20"),
      });
      await Promise.resolve();
    });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("opening explanation ready");
    await user.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "tab", tab: "openings" });
  });
});
