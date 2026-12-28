// @vitest-environment jsdom
// Regression tests for GameChat: thread loading, seeded input, quick
// questions, send/ask exact args, pending + errors, clearing the thread,
// coach markdown ply links and focus-ply badge/placeholder wiring.
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { LangProvider } from "@/lib/i18n";
import { GameChat } from "@/components/viewer/GameChat";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";
import type { ChatTurn, Move } from "@/lib/api";
import type { ApiModule } from "./helpers/api";

const h = vi.hoisted(() => ({
  chatThread: vi.fn(),
  chatAsk: vi.fn(),
  chatClear: vi.fn(),
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = await orig<ApiModule>();
  return { ...actual, api: { ...actual.api, ...h } };
});

const MOVES: Move[] = [
  {
    ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
    clock_ms: null, is_capture: false, is_castle: false, promotion: null,
    label: "best", eval: { cp: 20, mate_in: null, before_fen: "8/8/8/8/8/8/8/8 w - - 0 1" },
    wc: { before: 0.5, after: 0.5, loss: 0 }, flags: { sac: false, only: false, found_at_depth: null },
    best_line: null, explanation: [],
  },
  {
    ply: 3, san: "Qh5", uci: "d8h5", from: "d8", to: "h5", piece: "q",
    clock_ms: 42_000, is_capture: false, is_castle: false, promotion: null,
    label: "blunder", eval: { cp: -250, mate_in: null, before_fen: "8/8/8/8/8/8/8/8 b - - 0 1" },
    wc: { before: 0.6, after: 0.3, loss: 0.3 }, flags: { sac: false, only: false, found_at_depth: null },
    best_line: null, explanation: [],
  },
];

const TURNS: ChatTurn[] = [
  { id: 1, role: "user", content: "Why this?", focus_ply: 3, created_utc: 1000 },
  { id: 2, role: "coach", content: "## Idea\n**Great** move at ply 4.", focus_ply: 4, created_utc: 1001 },
];

type ChatProps = ComponentProps<typeof GameChat>;

function renderChat(over: Partial<ChatProps> = {}) {
  const props: ChatProps = {
    gameId: 7, user: "alice", focusPly: null, moves: MOVES, seed: null,
    ...over,
  };
  const view = render(
    <LangProvider>
      <GameChat {...props} />
    </LangProvider>,
  );
  return { ...view, props };
}

const scrollIntoView = vi.fn();
const originalScroll = Element.prototype.scrollIntoView;

beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterAll(() => {
  Element.prototype.scrollIntoView = originalScroll;
});

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  scrollIntoView.mockReset();
  h.chatThread.mockResolvedValue({ game_id: 7, messages: [] });
  h.chatAsk.mockResolvedValue({ game_id: 7, reply: "Coach reply", focus_ply: null, model: "m" });
  h.chatClear.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GameChat", () => {
  test("loads the thread for the game/user and renders user, markdown coach turns and ply footer", async () => {
    h.chatThread.mockResolvedValue({ game_id: 7, messages: TURNS });
    const { container } = renderChat();

    await waitFor(() => expect(h.chatThread).toHaveBeenCalledTimes(1));
    expect(h.chatThread).toHaveBeenCalledWith(7, "alice");

    expect(await screen.findByText("Why this?")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Idea" })).toBeInTheDocument();
    expect(screen.getByText("Great").tagName).toBe("STRONG");
    // no onPly handler → the reference stays plain prose (chips covered below)
    expect(container.textContent).toContain("move at ply 4.");
    expect(screen.queryByRole("button", { name: "ply 4" })).toBeNull();
    expect(screen.getByText("about ply 4")).toBeInTheDocument();
    // intro disappears once the thread has messages
    expect(screen.queryByText(/The coach sees this game's engine facts/)).toBeNull();
    expect(screen.getByRole("button", { name: "clear thread" })).toBeInTheDocument();
    expect(container.textContent).toContain("Ask the coach about this game");
  });

  test("a failed thread load silently falls back to the empty-thread description", async () => {
    h.chatThread.mockRejectedValue(new Error("offline"));
    renderChat();
    expect(await screen.findByText(/The coach sees this game's engine facts/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
  });

  test("focus ply badge, placeholder and quick questions; clicking one calls chatAsk with exact args", async () => {
    const pending = Promise.withResolvers<{ game_id: number; reply: string; focus_ply: number | null; model: string }>();
    h.chatAsk.mockReturnValue(pending.promise);
    const { container } = renderChat({ focusPly: 3 });

    expect(screen.getByText("ply 3 · 2…Qh5")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(
      "ask about ply 3… (Enter sends, Shift+Enter newline)",
    )).toBeInTheDocument();
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());

    const quick = [
      "why was ply 3 a Blunder?",
      "what was the winning idea here?",
      "how does this compare to my other games?",
    ];
    for (const q of quick) expect(screen.getByRole("button", { name: q })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: quick[0] }));
    await waitFor(() => expect(h.chatAsk).toHaveBeenCalledWith(
      7, "alice", "why was ply 3 a Blunder?", 3,
    ));
    expect(container.textContent).toContain("why was ply 3 a Blunder?");
    expect(screen.getByText("coach is thinking…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();

    await act(async () => {
      pending.resolve({ game_id: 7, reply: "Because **Qh5** hangs.", focus_ply: 3, model: "m" });
    });
    await waitFor(() => expect(container.textContent).toContain("Because Qh5 hangs."));
    expect(screen.queryByText("coach is thinking…")).toBeNull();
    expect(screen.getByText("about ply 3")).toBeInTheDocument();
    // quick questions are gone once the thread has a message
    expect(screen.queryByRole("button", { name: quick[1] })).toBeNull();
  });

  test("unknown focus ply renders '?' and hides quick questions", async () => {
    renderChat({ focusPly: 99 });
    expect(screen.getByText("ply 99 · ?")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(
      "ask about ply 99… (Enter sends, Shift+Enter newline)",
    )).toBeInTheDocument();
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /what was the winning idea here/ })).toBeNull();
  });

  test("seed prefills and focuses the textarea once per tick, without sending", async () => {
    const { rerender } = renderChat({
      focusPly: 3, seed: { ply: 3, text: "why was ply 3 a Blunder?", tick: 1 },
    });
    const ta = screen.getByPlaceholderText(
      "ask about ply 3… (Enter sends, Shift+Enter newline)",
    ) as HTMLTextAreaElement;
    await waitFor(() => expect(ta).toHaveValue("why was ply 3 a Blunder?"));
    expect(document.activeElement).toBe(ta);
    expect(h.chatAsk).not.toHaveBeenCalled();

    // same tick: new object but same tick id does not overwrite user edits
    fireEvent.change(ta, { target: { value: "edited" } });
    rerender(
      <LangProvider>
        <GameChat gameId={7} user="alice" focusPly={3} moves={MOVES}
                  seed={{ ply: 3, text: "stale", tick: 1 }} />
      </LangProvider>,
    );
    expect(ta).toHaveValue("edited");

    rerender(
      <LangProvider>
        <GameChat gameId={7} user="alice" focusPly={3} moves={MOVES}
                  seed={{ ply: 3, text: "second seed", tick: 2 }} />
      </LangProvider>,
    );
    await waitFor(() => expect(ta).toHaveValue("second seed"));
  });

  test("Enter sends the trimmed question with the focus ply; Shift+Enter does not send", async () => {
    const user = userEvent.setup();
    const { container } = renderChat({ focusPly: 3 });
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());

    const ta = screen.getByPlaceholderText(
      "ask about ply 3… (Enter sends, Shift+Enter newline)",
    );
    await user.type(ta, "  line one{Shift>}{Enter}{/Shift}line two  ");
    expect(h.chatAsk).not.toHaveBeenCalled();
    expect(ta).toHaveValue("  line one\nline two  ");

    await user.type(ta, "{Enter}");
    await waitFor(() => expect(h.chatAsk).toHaveBeenCalledWith(
      7, "alice", "line one\nline two", 3,
    ));
    expect(container.textContent).toContain("line one\nline two");
    expect(await screen.findByText("Coach reply")).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  test("blank questions are ignored and the submit button stays disabled", async () => {
    renderChat();
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());
    const ta = screen.getByPlaceholderText(
      "ask about this game… (Enter sends, Shift+Enter newline)",
    );
    fireEvent.change(ta, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
    fireEvent.submit(ta.closest("form")!);
    expect(h.chatAsk).not.toHaveBeenCalled();
  });

  test("chatAsk failure shows the error, keeps the user turn and clears pending", async () => {
    h.chatAsk.mockRejectedValue(new Error("coach offline"));
    renderChat();
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());

    const ta = screen.getByPlaceholderText(
      "ask about this game… (Enter sends, Shift+Enter newline)",
    );
    fireEvent.change(ta, { target: { value: "What now?" } });
    fireEvent.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(screen.getByText("Error: coach offline")).toBeInTheDocument());
    expect(h.chatAsk).toHaveBeenCalledWith(7, "alice", "What now?", null);
    expect(screen.getByText("What now?")).toBeInTheDocument();
    expect(screen.queryByText("coach is thinking…")).toBeNull();
    // input was cleared on send
    expect(ta).toHaveValue("");
  });

  test("clear thread calls chatClear and empties messages; failures surface", async () => {
    h.chatThread.mockResolvedValue({ game_id: 7, messages: TURNS });
    const { unmount } = renderChat();
    await screen.findByText("Why this?");

    fireEvent.click(screen.getByRole("button", { name: "clear thread" }));
    await waitFor(() => expect(h.chatClear).toHaveBeenCalledWith(7, "alice"));
    await waitFor(() => expect(screen.queryByText("Why this?")).toBeNull());
    expect(screen.getByText(/The coach sees this game's engine facts/)).toBeInTheDocument();
    unmount();

    h.chatClear.mockRejectedValue(new Error("cannot clear"));
    renderChat();
    await screen.findByText("Why this?");
    fireEvent.click(screen.getByRole("button", { name: "clear thread" }));
    expect(await screen.findByText("Error: cannot clear")).toBeInTheDocument();
    expect(screen.getByText("Why this?")).toBeInTheDocument();
  });

  test("coach markdown ply links wire click, filtering and hover previews", async () => {
    h.chatThread.mockResolvedValue({
      game_id: 7,
      messages: [{ id: 2, role: "coach", content: "See ply 3 and ply 99.", focus_ply: null, created_utc: 1 }],
    });
    const onPly = vi.fn();
    const onPlyPreview = vi.fn();
    const onPlyPreviewEnd = vi.fn();
    renderChat({
      onPly, canLinkPly: (p) => p === 3, onPlyPreview, onPlyPreviewEnd,
    });

    const chip = await screen.findByRole("button", { name: "ply 3" });
    expect(screen.queryByRole("button", { name: "ply 99" })).toBeNull();
    expect(screen.getByText(/ply 99/)).toBeInTheDocument();

    fireEvent.click(chip);
    expect(onPly).toHaveBeenCalledWith(3);

    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(onPlyPreview).toHaveBeenCalledWith(3, expect.any(Object));
    fireEvent.pointerLeave(chip);
    expect(onPlyPreviewEnd).toHaveBeenCalled();
  });

  test("bold ply references are chips too, and quoted engine lines link to Lichess", async () => {
    const movesWithLine: Move[] = [
      {
        ...MOVES[0],
        eval: { cp: 20, mate_in: null,
                before_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" },
        best_line: "e2e4 e7e5 g1f3 b8c6",
      },
      MOVES[1],
    ];
    h.chatThread.mockResolvedValue({
      game_id: 7,
      messages: [
        { id: 3, role: "coach",
          content: "Le coup **ply 3: `Qh5`** est une erreur. La ligne e4 e5 Nf3 Nc6 est meilleure.",
          focus_ply: null, created_utc: 1 },
      ],
    });
    const onPly = vi.fn();
    const onPlyPreview = vi.fn();
    const onPlyPreviewEnd = vi.fn();
    const onMovePreview = vi.fn();
    const onLinePreview = vi.fn();
    renderChat({
      moves: movesWithLine, onPly, onPlyPreview, onPlyPreviewEnd, onMovePreview, onLinePreview,
      players: { white: { name: "alice", rating: 1500 },
                 black: { name: "bob", rating: 1600 } },
    });

    // bold-wrapped ply reference is still a chip and stays inside <strong>
    const chip = await screen.findByRole("button", { name: "ply 3" });
    expect(chip.closest("strong")).not.toBeNull();
    fireEvent.click(chip);
    expect(onPly).toHaveBeenCalledWith(3);
    expect(screen.getByText("Qh5").tagName).toBe("CODE");

    // the quoted engine line becomes a lichess.org link whose hover hands
    // the replayed sequence to the animated preview (line starts at ply 0)
    const link = screen.getByRole("link", { name: "e4 e5 Nf3 Nc6" });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/lichess\.org\/paste\?pgn=/);
    expect(link).toHaveAttribute("target", "_blank");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "line", san: "e4", ply: 0,
          beforeFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        }),
      ]),
      expect.any(Object),
    );
    expect(onLinePreview.mock.calls[0][0]).toHaveLength(4);
    expect(onMovePreview).not.toHaveBeenCalled();
    expect(onPlyPreview).not.toHaveBeenCalled();
    fireEvent.pointerLeave(link);
    expect(onPlyPreviewEnd).toHaveBeenCalled();
  });

  test("a quoted engine-line continuation in a chat reply is one link hovering after the prefix", async () => {
    const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const movesWithLine: Move[] = [
      { ...MOVES[0], eval: { cp: 20, mate_in: null, before_fen: START },
        best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" },
      MOVES[1],
    ];
    h.chatThread.mockResolvedValue({
      game_id: 7,
      messages: [{ id: 5, role: "coach",
        content: "Le meilleur coup était e4 ; après e5 Nf3 Nc6 Bb5, la ligne tient.",
        focus_ply: null, created_utc: 1 }],
    });
    const onMovePreview = vi.fn();
    const onLinePreview = vi.fn();
    const onLinePlay = vi.fn();
    renderChat({ moves: movesWithLine, onMovePreview, onLinePreview, onLinePlay });

    const link = await screen.findByRole("link", { name: "e5 Nf3 Nc6 Bb5" });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/lichess\.org\/paste\?pgn=/);
    // the continuation moves never become separate tokens
    expect(screen.queryByRole("button", { name: "e5" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Nf3" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bb5" })).toBeNull();

    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(onLinePreview).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "line", san: "e5", ply: 1, beforeFen: AFTER_E4, from: "e7", to: "e5",
        }),
      ]),
      expect.any(Object),
    );
    expect(onLinePreview.mock.calls[0][0]).toHaveLength(4);
    fireEvent.pointerLeave(link);
    fireEvent.click(link);
    expect(onLinePlay).toHaveBeenCalledWith(onLinePreview.mock.calls[0][0], link.getAttribute("href"));
  });

  test("standalone SAN moves in coach replies are hoverable (played move and plan anchor)", async () => {
    h.chatThread.mockResolvedValue({
      game_id: 7,
      messages: [{ id: 4, role: "coach", content: "Après e4, planifie Kc1.", focus_ply: null, created_utc: 1 }],
    });
    const onMovePreview = vi.fn();
    const onMoveClick = vi.fn();
    renderChat({ onMovePreview, onMoveClick });

    const played = await screen.findByRole("button", { name: "e4" });
    expect(played).toHaveAttribute("data-move-kind", "game");
    fireEvent.pointerEnter(played, { pointerType: "mouse" });
    expect(onMovePreview).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "game", ply: 0, beforeFen: MOVES[0].eval.before_fen }),
      expect.any(Object),
    );
    fireEvent.click(played);
    expect(onMoveClick).toHaveBeenCalledWith(expect.objectContaining({ kind: "game", ply: 0 }));

    const plan = screen.getByRole("button", { name: "Kc1" });
    expect(plan).toHaveAttribute("data-move-kind", "plan");
    fireEvent.pointerEnter(plan, { pointerType: "mouse" });
    expect(onMovePreview).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "plan", san: "Kc1", to: "c1", anchorLabel: "e4" }),
      expect.any(Object),
    );
  });

  test("asking shows the global activity chip with the game target and toast", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<{
      game_id: number; reply: string; focus_ply: number | null; model: string;
    }>();
    h.chatAsk.mockReturnValue(pending.promise);
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <GameChat gameId={7} user="alice" focusPly={null} moves={MOVES} seed={null} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await waitFor(() => expect(h.chatThread).toHaveBeenCalled());
    const ta = screen.getByPlaceholderText(
      "ask about this game… (Enter sends, Shift+Enter newline)",
    );
    await user.type(ta, "why?{Enter}");
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("the coach is writing a reply…");
    fireEvent.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 7 });

    await act(async () => {
      pending.resolve({ game_id: 7, reply: "Because.", focus_ply: null, model: "m" });
      await Promise.resolve();
    });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("the coach replied");
    fireEvent.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 7 });
  });
});
