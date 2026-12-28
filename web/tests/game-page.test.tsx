// @vitest-environment jsdom
// Regression tests for GamePage: loading/error/empty states, header metadata,
// favorite toggling, original/Lichess links, PGN download/copy, share card
// toggle, player cards (owner order, links, watches, fair play, clocks,
// subject-check button states), coach debrief generate/redo and polling,
// moment list/filtering/controls, marker/stats/ply jumps, chat seeding and
// focus plumbing, PlyPeek/hover preview, subject panel wiring, and back-to-top.
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";
import type {
  Analysis, FairPlay, GameDebrief, MomentEntry, MomentMark, Move,
} from "@/lib/api";
import { ActivityIndicator, ActivityProvider } from "@/components/ActivityIndicator";

const h = vi.hoisted(() => ({
  analysis: vi.fn(),
  favorite: vi.fn(),
  unfavorite: vi.fn(),
  moments: vi.fn(),
  momentsGenerate: vi.fn(),
  coach: vi.fn(),
  coachCached: vi.fn(),
  chatThread: vi.fn(),
  chatAsk: vi.fn(),
  chatClear: vi.fn(),
  listeners: new Set<() => void>(),
  subjectState: null as null | {
    jobId: number; source: string; username: string; status: string;
    ready?: boolean; rating?: number | null; limit?: number;
    cursor?: unknown; error?: string | null;
  },
}));

vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: {
      ...actual.api,
      analysis: h.analysis,
      favorite: h.favorite,
      unfavorite: h.unfavorite,
      moments: h.moments,
      momentsGenerate: h.momentsGenerate,
      coach: h.coach,
      coachCached: h.coachCached,
      chatThread: h.chatThread,
      chatAsk: h.chatAsk,
      chatClear: h.chatClear,
    },
  };
});

vi.mock("@/lib/subjectCheck", async () => {
  const React = await import("react");
  type St = {
    status: string; source: string; username: string; ready?: boolean;
  } | null;
  const matches = (st: St, source: string, username: string | null | undefined) =>
    !!st && !!username && st.source === source
    && st.username.toLowerCase() === username.toLowerCase();
  return {
    useSubjectCheck: () => React.useSyncExternalStore(
      (cb: () => void) => {
        h.listeners.add(cb);
        return () => { h.listeners.delete(cb); };
      },
      () => h.subjectState,
    ),
    isCheckRunning: (st: St, source: string, username: string | null | undefined) =>
      matches(st, source, username)
      && (st!.status === "queued" || st!.status === "running"),
    isCheckReady: (st: St, source: string, username: string | null | undefined) =>
      matches(st, source, username) && !!st!.ready && st!.status === "complete",
  };
});

vi.mock("@/components/Board", () => ({
  Board: (props: {
    fen: string; orientation: string; marks: unknown;
  }) => (
    <div
      data-testid="board"
      data-fen={props.fen}
      data-orientation={props.orientation}
      data-marks={props.marks ? JSON.stringify(props.marks) : ""}
    />
  ),
}));

vi.mock("@/components/viewer/EvalChart", () => ({
  EvalChart: ({ moments, activePly, onMoment }: {
    a: unknown; moments: MomentMark[]; activePly: number | null;
    onMoment: (ply: number) => void;
  }) => (
    <div
      id="eval-chart"
      data-testid="eval-chart"
      data-active-ply={activePly == null ? "none" : String(activePly)}
      data-moments={moments.map((m) => m.ply).join(",")}
    >
      {moments.map((m) => (
        <button key={m.ply} type="button" aria-label={`marker-${m.ply}`}
                onClick={() => onMoment(m.ply)}>
          marker {m.ply}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("@/components/viewer/ShareCard", () => ({
  ShareCardPreview: ({ a }: { a: Analysis }) => (
    <div data-testid="share-card">Share preview {a.game_id}</div>
  ),
}));

vi.mock("@/components/viewer/SubjectCheckPanel", () => ({
  SubjectCheckPanel: ({ source, username, rating, onOpenGame, onClose }: {
    source: string; username: string; rating?: number | null;
    onOpenGame?: (id: number) => void; onClose: () => void;
  }) => (
    <div
      data-testid="subject-panel"
      data-source={source}
      data-username={username}
      data-rating={rating == null ? "null" : String(rating)}
      data-has-open={onOpenGame ? "yes" : "no"}
    >
      <button type="button" onClick={onClose}>panel-close</button>
      {onOpenGame && (
        <button type="button" onClick={() => onOpenGame(55)}>panel-open-game</button>
      )}
    </div>
  ),
}));

import { LangProvider } from "@/lib/i18n";
import { GamePage } from "@/pages/GamePage";
import { gamePgn } from "@/lib/pgn";

const START_UTC = new Date(2025, 0, 2, 12, 0, 0).getTime();

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
const AFTER_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";
const AFTER_NF3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
const AFTER_NC6 = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
const AFTER_BC4 = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";

function mv(over: Partial<Move>): Move {
  return {
    ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
    clock_ms: null, is_capture: false, is_castle: false, promotion: null,
    label: "best",
    eval: { cp: 0, mate_in: null, before_fen: START_FEN },
    wc: { before: 0.5, after: 0.5, loss: 0 },
    flags: { sac: false, only: false, found_at_depth: null },
    phase: "opening", best_line: null, explanation: [],
    ...over,
  };
}

const MOVES: Move[] = [
  mv({
    ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", label: "best",
    clock_ms: 290_000, eval: { cp: 30, mate_in: null, before_fen: START_FEN },
    wc: { before: 0.50, after: 0.52, loss: 0.0 }, best_line: "e2e4",
  }),
  mv({
    ply: 1, san: "e5", uci: "e7e5", from: "e7", to: "e5", label: "good",
    clock_ms: 288_000, eval: { cp: -20, mate_in: null, before_fen: AFTER_E4 },
    wc: { before: 0.48, after: 0.50, loss: 0.02 },
  }),
  mv({
    ply: 2, san: "Nf3", uci: "g1f3", from: "g1", to: "f3", piece: "n",
    label: "blunder", clock_ms: 285_000,
    eval: { cp: -400, mate_in: null, before_fen: AFTER_E5 },
    wc: { before: 0.62, after: 0.31, loss: 0.31 }, best_line: "d2d4",
  }),
  mv({
    ply: 3, san: "Nc6", uci: "b8c6", from: "b8", to: "c6", piece: "n",
    label: "brilliant", clock_ms: 286_000,
    eval: { cp: 50, mate_in: null, before_fen: AFTER_NF3 },
    wc: { before: 0.31, after: 0.28, loss: 0.03 }, best_line: "d7d5",
  }),
  mv({
    ply: 4, san: "Bc4", uci: "f1c4", from: "f1", to: "c4", piece: "b",
    label: "best", clock_ms: 280_000,
    eval: { cp: 250, mate_in: null, before_fen: AFTER_NC6 },
    wc: { before: 0.70, after: 0.72, loss: 0.02 }, best_line: "f1c4",
  }),
  mv({
    ply: 5, san: "Nf6", uci: "g8f6", from: "g8", to: "f6", piece: "n",
    label: "inaccuracy", clock_ms: 284_000, phase: "middlegame",
    eval: { cp: -60, mate_in: null, before_fen: AFTER_BC4 },
    wc: { before: 0.70, after: 0.66, loss: 0.04 }, best_line: "f8c5",
  }),
];

const MOMENTS: MomentMark[] = [
  { ply: 2, kind: "blunder" },
  { ply: 3, kind: "brilliant" },
  { ply: 5, kind: "mistake" },
];

const ENTRY2: MomentEntry = {
  ply: 2, title: "Early blunder",
  body_md: "The knight went to the wrong square at ply 2.",
  model: "moment-model", updated_utc: START_UTC,
};
const ENTRY3: MomentEntry = {
  ply: 3, title: "Opponent spark",
  body_md: "A nice sacrifice at ply 3.",
  model: "moment-model", updated_utc: START_UTC,
};

const DEBRIEF: GameDebrief = {
  game_id: 12, model: "chat-model-x", title: "Game flow",
  body_md: "The mistake came at ply 2. Stale ply 99.",
  updated_utc: START_UTC,
};
const DEBRIEF_REDO: GameDebrief = {
  ...DEBRIEF, model: "chat-model-y", title: null, body_md: "No title take.",
};

const FAIR: FairPlay = {
  side: "black", level: "watch", score: 0.4,
  signals: [
    { key: "midgame_accuracy", verdict: "mild", value: 88, percentile: 96 },
    { key: "flat_clock", verdict: "normal", value: 0.9 },
  ],
  reason: null,
  reference: {
    slots: 2000, acc_p95: 90, acc_p99: 95, cv_p02: 1.2,
    band: { center: 1800, width: 100, slots: 50 },
  },
  caveats: ["statistical only"],
  game_id: 12, policy: "strict",
};
const FAIR_LOOSE: FairPlay = { ...FAIR, level: "suspicious" };

const ANALYSIS: Analysis = {
  game_id: 12, my_game_no: 7, policy: "strict", eval_run_id: 3,
  start_fen: START_FEN, moves: MOVES,
  time_class: "blitz", time_control: "180+2",
  url: "https://www.chess.com/game/live/123",
  accuracy: { white: 91.4, black: 77.6 },
  lichess_accuracy: { white: 90.2, black: 77.1 },
  site_accuracy: { white: 89.5, black: 75.5 },
  source: "chesscom",
  players: {
    white: {
      name: "Alice", rating: 1800, country: "fr", source: "chesscom",
      handle: "alice", is_self: true,
    },
    black: {
      name: "Bob", rating: 1900, country: "us", source: "chesscom",
      handle: "bob", watch_status: "closed",
    },
  },
  result: "white", termination: "time_forfeit", owner_color: "white",
  start_utc: START_UTC, rated: 1, moves_ply: 6,
  favorited: false,
  label_counts: {
    white: { best: 2, blunder: 1 },
    black: { good: 1, brilliant: 1, inaccuracy: 1 },
  },
  phases: {
    white: { opening: { plies: 4, avg_wc_loss: 0.01, grade: "best" } },
    black: {
      opening: { plies: 4, avg_wc_loss: 0.02, grade: "good" },
      endgame: { plies: 2, avg_wc_loss: 0.05, grade: "mistake" },
    },
  },
  opening: { eco: "C55", name: "Two Knights Defense" },
  debrief: null, moments: MOMENTS, moment_coach: {},
  moment_status: null, fair_play: null,
};

function analysis(over: Partial<Analysis> = {}): Analysis {
  return { ...ANALYSIS, ...over };
}

type PageProps = ComponentProps<typeof GamePage>;

function renderPage(over: Partial<PageProps> = {}) {
  const onBack = vi.fn();
  const onOpenOther = vi.fn();
  const view = render(
    <LangProvider>
      <GamePage
        gameId={12}
        user="alice"
        onBack={onBack}
        focusPly={null}
        onOpenOther={onOpenOther}
        {...over}
      />
    </LangProvider>,
  );
  return { ...view, onBack, onOpenOther };
}

async function loaded(over: Partial<PageProps> = {}, title = "Game #7") {
  const view = renderPage(over);
  await screen.findByRole("heading", { name: title });
  return view;
}

const setSubjectState = (state: typeof h.subjectState) => {
  act(() => {
    h.subjectState = state;
    for (const cb of [...h.listeners]) cb();
  });
};

const scrollIntoView = vi.fn();
const originalScroll = Element.prototype.scrollIntoView;

beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterAll(() => {
  Element.prototype.scrollIntoView = originalScroll;
});

beforeEach(() => {
  for (const value of Object.values(h)) {
    if (typeof value === "function" && "mockReset" in value) value.mockReset();
  }
  h.listeners.clear();
  h.subjectState = null;
  scrollIntoView.mockReset();
  vi.spyOn(window, "open").mockReturnValue(null);

  h.analysis.mockResolvedValue(ANALYSIS);
  h.favorite.mockResolvedValue({ ok: true });
  h.unfavorite.mockResolvedValue({ ok: true });
  h.moments.mockResolvedValue({ game_id: 12, moments: {}, status: null, error: null });
  h.momentsGenerate.mockResolvedValue({ game_id: 12, status: "queued" });
  h.coach.mockResolvedValue(DEBRIEF);
  h.coachCached.mockResolvedValue(null);
  h.chatThread.mockResolvedValue({ game_id: 12, messages: [] });
  h.chatAsk.mockResolvedValue({
    game_id: 12, reply: "Coach reply", focus_ply: null, model: "m",
  });
  h.chatClear.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GamePage loading, header and layout", () => {
  test("shows loading then renders the analysis header, metadata and child panels", async () => {
    const pending = Promise.withResolvers<Analysis>();
    h.analysis.mockReturnValue(pending.promise);
    const { container } = renderPage();

    expect(screen.getByText("loading game…")).toBeInTheDocument();
    expect(h.analysis).toHaveBeenCalledWith(12, "alice");

    await act(async () => { pending.resolve(ANALYSIS); });
    expect(await screen.findByRole("heading", { name: "Game #7" })).toBeInTheDocument();

    expect(screen.getByAltText("chess.com")).toHaveAttribute("title", "chess.com");
    const text = container.textContent!;
    expect(text).toContain("blitz 3+2");
    expect(text).toContain("C55 · Two Knights Defense");
    expect(text).toContain("time forfeit");
    expect(screen.getByText("Jan 2, 2025")).toBeInTheDocument();
    expect(screen.getByTitle(/^02\/01\/2025, /)).toBeInTheDocument();

    // player cards: ratings + last clocks per side
    expect(text).toContain("1800 · 4:40 left");
    expect(text).toContain("1900 · 4:44 left");
    // only the linked (opponent) card exposes a profile link
    const profile = screen.getByTitle("open online profile");
    expect(profile).toHaveAttribute("href", "https://www.chess.com/member/Bob");
    expect(profile).toHaveTextContent("Bob");
    expect(screen.getAllByTitle("open online profile")).toHaveLength(1);
    // account watch badge
    expect(screen.getByTitle(
      "opponent account watch: this handle is closed on chess.com",
    )).toHaveTextContent("closed");
    // result glyphs
    expect(text).toContain("🏆");
    expect(text).toContain("✕");
    // only the non-self opponent card has a subject-check button
    expect(screen.getAllByRole("button", { name: "Check this player" })).toHaveLength(1);

    // eval chart and moments plumbing
    const chart = screen.getByTestId("eval-chart");
    expect(chart).toHaveAttribute("data-active-ply", "none");
    expect(chart).toHaveAttribute("data-moments", "2,3,5");
    expect(screen.getByRole("heading", { name: "Significant moments (2)" }))
      .toBeInTheDocument();
    // two boards rendered by the two shown moment cards, oriented to owner (white)
    const boards = screen.getAllByTestId("board");
    expect(boards).toHaveLength(2);
    for (const b of boards) expect(b).toHaveAttribute("data-orientation", "white");
    expect(boards[0]).toHaveAttribute("data-fen", AFTER_E5);

    // chat thread and stats
    expect(h.chatThread).toHaveBeenCalledWith(12, "alice");
    expect(screen.getByText("Ask the coach about this game")).toBeInTheDocument();
    expect(screen.getAllByText("Move quality").length).toBeGreaterThan(0);
    expect(text).toContain("91%");
    // back navigation lives in the header too
    fireEvent.click(screen.getByRole("button", { name: /games/i }));
  });

  test("analysis rejection renders the error view with a working back button", async () => {
    h.analysis.mockRejectedValue(new Error("analysis down"));
    const { onBack } = renderPage();

    expect(await screen.findByText(/Error: analysis down/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test("minimal empty analysis falls back to dashes, colors and empty-move card", async () => {
    const minimal = analysis({
      game_id: 99, my_game_no: null, moves: [], players: {}, url: null,
      opening: null, termination: null, start_utc: null, accuracy: null,
      lichess_accuracy: null, site_accuracy: null, result: null,
      owner_color: null, source: "pgn", fair_play: null, moments: [],
      moment_coach: {}, label_counts: { white: {}, black: {} },
      phases: { white: {}, black: {} },
      time_class: "daily", time_control: "1/259200",
    });
    h.analysis.mockResolvedValue(minimal);
    const { container, onBack } = await loaded({ gameId: 42, user: "bob" }, "Game #99");

    expect(h.analysis).toHaveBeenCalledWith(42, "bob");
    const text = container.textContent!;
    expect(text).toContain("white");
    expect(text).toContain("black");
    expect(text).toContain("—");
    expect(screen.getByText("no moves in this game")).toBeInTheDocument();
    expect(screen.queryByTestId("eval-chart")).toBeNull();
    expect(screen.queryByText("Ask the coach about this game")).toBeNull();
    expect(screen.queryByText("no significant moments flagged in this game.")).toBeNull();
    expect(screen.queryByRole("link", { name: /View on/ })).toBeNull();
    expect(screen.queryByTitle("open online profile")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check this player" })).toBeNull();
    expect(screen.queryByText(/left$/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /games/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test("back-to-top button appears past the scroll threshold and scrolls home", async () => {
    let y = 650;
    const origScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    const scrollTo = vi.fn();
    const origScrollTo = Object.getOwnPropertyDescriptor(window, "scrollTo");
    Object.defineProperty(window, "scrollTo", {
      configurable: true, writable: true, value: scrollTo,
    });
    try {
      await loaded();
      const top = screen.getByRole("button", { name: "Back to top" });
      fireEvent.click(top);
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

      y = 100;
      act(() => { window.dispatchEvent(new Event("scroll")); });
      expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
    } finally {
      if (origScrollY) Object.defineProperty(window, "scrollY", origScrollY);
      else Reflect.deleteProperty(window, "scrollY");
      if (origScrollTo) Object.defineProperty(window, "scrollTo", origScrollTo);
      else Reflect.deleteProperty(window, "scrollTo");
    }
  });
});

describe("GamePage actions", () => {
  test("favorite and unfavorite call the exact API args; rejection rolls back", async () => {
    await loaded();
    const fav = screen.getByTitle("favorite");
    expect(fav).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(fav);
    expect(fav).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(h.favorite).toHaveBeenCalledWith(12, "alice"));

    const unfav = screen.getByTitle("unfavorite");
    fireEvent.click(unfav);
    expect(unfav).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(h.unfavorite).toHaveBeenCalledWith(12, "alice"));

    h.favorite.mockRejectedValueOnce(new Error("nope"));
    fireEvent.click(screen.getByTitle("favorite"));
    // optimistic flip, then rollback once the API rejects
    expect(screen.getByTitle("unfavorite")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(screen.getByTitle("favorite")).toHaveAttribute("aria-pressed", "false"),
    );
  });

  test("original-game, Lichess-analyze and share-card controls work", async () => {
    const { container } = await loaded();

    const original = screen.getByRole("link", { name: /View on chess\.com/ });
    expect(original).toHaveAttribute("href", "https://www.chess.com/game/live/123");
    expect(original).toHaveAttribute("target", "_blank");
    expect(original).toHaveAttribute("rel", "noopener");
    expect(original).toHaveAttribute("title", "the original game on chess.com");

    fireEvent.click(screen.getByRole("button", { name: "Analyze on Lichess" }));
    expect(window.open).toHaveBeenCalledTimes(1);
    const [url, target, features] = vi.mocked(window.open).mock.calls[0];
    expect(String(url).startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    expect(new URL(String(url)).searchParams.get("pgn")).toBe(gamePgn(ANALYSIS));
    expect(target).toBe("_blank");
    expect(features).toBe("noopener");

    const shareBtn = screen.getByTitle("draw a shareable image of this game");
    expect(shareBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(shareBtn);
    expect(shareBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("share-card")).toHaveTextContent("Share preview 12");
    fireEvent.click(shareBtn);
    expect(shareBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("share-card")).toBeNull();
    expect(container.textContent).not.toContain("Share preview");
  });

  test("PGN download creates a blob link, clicks it and revokes after the handoff", async () => {
    const createURL = vi.fn((_blob: Blob) => "blob:mock");
    const revokeURL = vi.fn((_url: string) => {});
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true, writable: true, value: createURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true, writable: true, value: revokeURL,
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      await loaded();
      vi.useFakeTimers();
      fireEvent.click(screen.getByTitle(
        "save this game as a PGN file (importable on chess.com / lichess)",
      ));

      expect(createURL).toHaveBeenCalledTimes(1);
      const blob = createURL.mock.calls[0][0];
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe("application/x-chess-pgn");
      expect(await blob.text()).toBe(gamePgn(ANALYSIS));
      expect(click).toHaveBeenCalledTimes(1);
      const anchor = (click.mock.contexts[0] as HTMLAnchorElement);
      expect(anchor.download).toBe("chessstats-game-7.pgn");
      expect(anchor.href).toBe("blob:mock");
      expect(document.body.contains(anchor)).toBe(false);

      act(() => { vi.advanceTimersByTime(1000); });
      expect(revokeURL).toHaveBeenCalledWith("blob:mock");
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  test("copy PGN uses the clipboard, flips to copied!, resets, and handles blocked clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const orig = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText },
    });
    try {
      await loaded();
      vi.useFakeTimers();
      const copy = screen.getByTitle("copy the PGN to the clipboard");
      await act(async () => { fireEvent.click(copy); });
      expect(writeText).toHaveBeenCalledWith(gamePgn(ANALYSIS));
      expect(copy).toHaveTextContent("copied!");

      act(() => { vi.advanceTimersByTime(1500); });
      expect(copy).toHaveTextContent("copy PGN");

      writeText.mockRejectedValueOnce(new Error("blocked"));
      await act(async () => { fireEvent.click(copy); });
      expect(writeText).toHaveBeenCalledTimes(2);
      expect(copy).toHaveTextContent("copy PGN");
    } finally {
      vi.useRealTimers();
      if (orig) Object.defineProperty(navigator, "clipboard", orig);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});

describe("GamePage player cards and subject check", () => {
  test("lichess source links use the lichess profile and game labels", async () => {
    h.analysis.mockResolvedValue(analysis({
      source: "lichess", url: "https://lichess.org/abcd1234",
      players: {
        white: { name: "Me", rating: null, is_self: true },
        black: { name: "Foe", rating: 1500, source: "lichess", handle: "foe" },
      },
      fair_play: null,
    }));
    const { container } = await loaded();

    const original = screen.getByRole("link", { name: /View on lichess/ });
    expect(original).toHaveAttribute("href", "https://lichess.org/abcd1234");
    expect(original).toHaveAttribute("title", "the original game on lichess");
    expect(screen.getByTitle("open online profile"))
      .toHaveAttribute("href", "https://lichess.org/@/Foe");
    expect(screen.getByAltText("lichess")).toBeInTheDocument();
    expect(container.textContent).toContain("— · 4:40 left");
    expect(container.textContent).toContain("1500 · 4:44 left");
    expect(screen.getByRole("button", { name: "Check this player" })).toBeInTheDocument();
  });

  test("shows fair-play dots on both the opponent and the owner card", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: FAIR, fair_play_loose: FAIR_LOOSE,
      fair_play_self: { ...FAIR, side: "white", level: "clear" },
      fair_play_self_loose: { ...FAIR_LOOSE, side: "white", level: "clear" },
    }));
    await loaded();
    expect(screen.getByLabelText("Fair play: worth a second look")).toBeInTheDocument();
    expect(screen.getByLabelText("Fair play: no flags")).toBeInTheDocument();
  });

  test("renders the side-by-side fair-play breakdown with plain-language verdicts", async () => {
    const opponent: FairPlay = {
      ...FAIR,
      side: "black", level: "watch", score: 1,
      signals: [
        { key: "midgame_accuracy", verdict: "normal", value: 53.3, percentile: 39 },
        { key: "perfect_rate", verdict: "normal", value: 0.595, percentile: 63 },
        { key: "maia_agreement", verdict: "normal", value: 0.5, percentile: 93 },
        { key: "flat_clock", verdict: "normal", value: 1.02, percentile: 22 },
        { key: "fast_perfect_burst", verdict: "mild", value: 3, percentile: 95 },
      ],
      reference: {
        ...FAIR.reference,
        band: { center: 455, width: 300, slots: 1756 },
      },
    };
    const self: FairPlay = {
      ...FAIR,
      side: "white", level: "clear", score: 0,
      signals: [
        { key: "midgame_accuracy", verdict: "normal", value: 67.8, percentile: 68 },
        { key: "perfect_rate", verdict: "normal", value: 0.703, percentile: 83 },
        { key: "maia_agreement", verdict: "normal", value: 0.378, percentile: 59 },
        { key: "flat_clock", verdict: "normal", value: 0.86, percentile: 48 },
        { key: "fast_perfect_burst", verdict: "normal", value: 2, percentile: 86 },
      ],
      reference: {
        ...FAIR.reference,
        band: { center: 482, width: 300, slots: 1791 },
      },
    };
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: opponent, fair_play_loose: { ...opponent, level: "watch" },
      fair_play_self: self, fair_play_self_loose: self,
    }));
    await loaded();
    const bd = screen.getByTestId("fair-play-breakdown");
    expect(within(bd).getByTestId("fp-breakdown-toggle"))
      .toHaveAttribute("aria-expanded", "true");
    expect(within(bd).getByText("Fair-play analysis")).toBeInTheDocument();
    expect(within(bd).getByText("opponent · Bob")).toBeInTheDocument();
    expect(within(bd).getByText("you · Alice")).toBeInTheDocument();
    expect(within(bd).getByText("Fair play: worth a second look")).toBeInTheDocument();
    expect(within(bd).getByText("Fair play: no flags")).toBeInTheDocument();
    expect(within(bd).getByText(
      "Fast-perfect burst: 3 engine-perfect moves in a row, each in under 2.5 s — only the top 5% of similar-rated players do that. The other indicators are within the normal range.",
    )).toBeInTheDocument();
    expect(within(bd).getByText(
      "Nothing stands out: no signal is above the thresholds for this rating band. The play looks normal for this level.",
    )).toBeInTheDocument();
    expect(within(bd).getByText(
      "Reference: ±300 Elo around 455 · 1,756 sides",
    )).toBeInTheDocument();
    expect(within(bd).getByText(
      "Reference: ±300 Elo around 482 · 1,791 sides",
    )).toBeInTheDocument();
    const burst = screen.getByTestId("fp-signal-fast_perfect_burst");
    expect(within(burst).getAllByText("3")[0]).toBeInTheDocument();
    expect(within(burst).getAllByText("2")[0]).toBeInTheDocument();
    expect(within(burst).getAllByText("mild")[0]).toBeInTheDocument();
    expect(within(burst).getAllByText("p95").length).toBeGreaterThan(0);
    expect(within(burst).getAllByText("in range").length).toBeGreaterThan(0);
    const accuracy = screen.getByTestId("fp-signal-midgame_accuracy");
    expect(within(accuracy).getByText("53.3 %")).toBeInTheDocument();
    expect(within(accuracy).getByText("67.8 %")).toBeInTheDocument();
    expect(within(accuracy).getByText("p39")).toBeInTheDocument();
    expect(within(accuracy).getByText("p68")).toBeInTheDocument();
  });

  test("fair-play breakdown explains why an isolated timing outlier stays clear", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: {
        ...FAIR,
        side: "black", level: "clear", score: 1,
        signals: [
          { key: "midgame_accuracy", verdict: "normal", value: 50, percentile: 40 },
          { key: "flat_clock", verdict: "mild", value: 0.55, percentile: 98 },
        ],
      },
      fair_play_loose: {
        ...FAIR_LOOSE, side: "black", level: "clear", score: 2,
        signals: [{ key: "flat_clock", verdict: "strong", value: 0.55, percentile: 98 }],
      },
    }));
    await loaded();
    const bd = screen.getByTestId("fair-play-breakdown");
    const toggle = within(bd).getByTestId("fp-breakdown-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(bd).getByText("opponent: no flags")).toBeInTheDocument();
    expect(within(bd).queryByText(/^No flag:/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(bd).getByText("Fair play: no flags")).toBeInTheDocument();
    expect(within(bd).getByText(
      "No flag: 1 signal(s) sit above their individual threshold (Clock flatness), but they do not meet the quality-evidence bar — isolated timing or move-shape outliers do not make a suspicious pattern.",
    )).toBeInTheDocument();
    const flat = screen.getByTestId("fp-signal-flat_clock");
    expect(within(flat).getByText("isolated")).toBeInTheDocument();
    expect(flat).not.toHaveClass("bg-[var(--warning)]/5");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(bd).queryByText(/^No flag:/)).toBeNull();
  });

  test("omits the fair-play breakdown when neither side has a fair-play score", async () => {
    await loaded();
    expect(screen.queryByTestId("fair-play-breakdown")).toBeNull();
  });

  test("fair-play breakdown handles missing data, loose pass, reasons and single side", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: {
        ...FAIR,
        side: "black", level: "unknown", score: null, signals: [],
        reason: null,
        reference: { ...FAIR.reference, band: null },
      },
      fair_play_loose: { ...FAIR_LOOSE, level: "watch", signals: [] },
    }));
    await loaded();
    const bd = screen.getByTestId("fair-play-breakdown");
    expect(within(bd).getByText(
      "Not enough contested moves to judge this side — one game is a small sample.",
    )).toBeInTheDocument();
    expect(within(bd).getByText("Loose pass: worth a second look"))
      .toBeInTheDocument();
    expect(within(bd).queryByTestId(/^fp-signal-/)).toBeNull();
    expect(within(bd).queryByText(/^Reference:/)).toBeNull();
    expect(screen.queryByText("you · Alice")).toBeNull();
  });

  test("fair-play breakdown explains a stored reason without repeating the signal list", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: { ...FAIR, side: "black", reason: "manual explanation" },
      fair_play_self: { ...FAIR, side: "white", level: "clear", reason: null },
      fair_play_self_loose: { ...FAIR_LOOSE, side: "white", level: "suspicious" },
    }));
    await loaded();
    const bd = screen.getByTestId("fair-play-breakdown");
    expect(within(bd).getByText("manual explanation")).toBeInTheDocument();
    expect(within(bd).getByText("Loose pass: suspicious")).toBeInTheDocument();
  });

  test("fair-play breakdown formats every signal kind, strong verdicts and missing cells", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: {
        ...FAIR,
        side: "black", level: "suspicious", score: 3,
        signals: [
          { key: "perfect_rate", verdict: "strong", value: 0.95, percentile: 99 },
          { key: "fast_perfect_burst", verdict: "normal", value: 2, percentile: 80 },
          { key: "timing_vs_difficulty", verdict: "normal", value: 0.123, percentile: 50 },
          { key: "rating_plausibility", verdict: "mild", value: 88, percentile: 97,
            ceiling_acc: 70 },
          { key: "mystery_signal", verdict: "normal", value: 1.2345, percentile: 50 },
        ],
      },
      fair_play_self: {
        ...FAIR,
        side: "white", level: "watch", score: 1,
        signals: [
          { key: "maia_agreement", verdict: "normal", value: 0.378, percentile: 59 },
          { key: "flat_clock", verdict: "normal", value: 0.86, percentile: 48 },
          { key: "engine_line_deviation", verdict: "normal", value: 0.36, percentile: 81 },
          { key: "rating_plausibility", verdict: "normal", value: 0.8, percentile: 50,
            ceiling_perfect: 0.7 },
        ],
      },
    }));
    await loaded();
    expect(within(screen.getByTestId("fp-signal-perfect_rate")).getByText("95 %"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-perfect_rate")).getByText("strong"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-perfect_rate")).getByText("—"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-maia_agreement")).getByText("37.8 %"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-flat_clock")).getByText("0.86"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-engine_line_deviation")).getByText("36 %"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-engine_line_deviation")).getByText("—"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-timing_vs_difficulty")).getByText("+0.12"))
      .toBeInTheDocument();
    const plaus = screen.getByTestId("fp-signal-rating_plausibility");
    expect(within(plaus).getByText("88 % (≤ 70 %)")).toBeInTheDocument();
    expect(within(plaus).getByText("80 % (≤ 70 %)")).toBeInTheDocument();
    const mystery = screen.getByTestId("fp-signal-mystery_signal");
    expect(within(mystery).getAllByText("mystery_signal").length).toBeGreaterThan(0);
    expect(within(mystery).getByText("1.23")).toBeInTheDocument();
  });

  test("fair-play breakdown explains every signal with a plain sentence, including all-firing sides", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "white",
      fair_play: {
        ...FAIR,
        side: "black", level: "watch", score: 2,
        signals: [
          { key: "midgame_accuracy", verdict: "mild", value: 88, percentile: 96 },
          { key: "perfect_rate", verdict: "mild", value: 0.9, percentile: 96 },
          { key: "maia_agreement", verdict: "mild", value: 0.7, percentile: 96 },
          { key: "flat_clock", verdict: "mild", value: 0.5, percentile: 96 },
          { key: "fast_perfect_burst", verdict: "mild", value: 3, percentile: 95 },
          { key: "timing_vs_difficulty", verdict: "mild", value: 0.1, percentile: 96 },
          { key: "engine_line_deviation", verdict: "mild", value: 0.6, percentile: 96 },
          { key: "rating_plausibility", verdict: "mild", value: 0.5, percentile: 99 },
          { key: "mystery_signal", verdict: "mild", value: 1.2345, percentile: 88 },
        ],
      },
    }));
    await loaded();
    const bd = screen.getByTestId("fair-play-breakdown");
    const text = bd.textContent ?? "";
    expect(text).toContain(
      "Midgame accuracy: 88 %, above 96% of players in the same rating band.",
    );
    expect(text).toContain(
      "Engine-perfect moves: 90 % of contested moves matched the engine's best move, putting the player in the top 4% of the band.",
    );
    expect(text).toContain(
      "Maia-3 agreement: 70 % of contested moves were the move Maia-3 expects at this rating, in the top 4% of the band.",
    );
    expect(text).toContain(
      "Clock flatness: time spent per move is unusually regular (CV 0.50) — in the flattest 4% of the band.",
    );
    expect(text).toContain(
      "Fast-perfect burst: 3 engine-perfect moves in a row, each in under 2.5 s — only the top 5% of similar-rated players do that.",
    );
    expect(text).toContain(
      "Thinking time vs difficulty: the time spent barely follows how hard the position is (ρ +0.10), in the top 4% of the reference pool.",
    );
    expect(text).toContain(
      "Engine-line deviations: 60 % of imperfect moves still stayed inside the engine's top-3 lines, in the top 4% of the band.",
    );
    expect(text).toContain(
      "Rating plausibility: 0.5 — above the absolute ceiling for ratings under 600.",
    );
    expect(text).toContain("Unrecognised signal mystery_signal: 1.23 (mild).");
    expect(within(bd).queryByText(/The other indicators are within the normal range/))
      .toBeNull();
    expect(within(screen.getByTestId("fp-signal-rating_plausibility")).getByText("0.5"))
      .toBeInTheDocument();
    expect(within(screen.getByTestId("fp-signal-mystery_signal")).getByText("1.23"))
      .toBeInTheDocument();
  });

  test("owner on black flips card order and board orientation, shows fair-play dots", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: "black",
      players: {
        white: {
          name: "Bob", rating: 1950, country: "us", source: "chesscom",
          handle: "bob",
        },
        black: {
          name: "Alice", rating: 1800, country: "fr", source: "chesscom",
          handle: "alice", is_self: true,
        },
      },
      fair_play: FAIR, fair_play_loose: FAIR_LOOSE,
    }));
    const { onOpenOther } = await loaded();

    const fpDot = screen.getByLabelText("Fair play: worth a second look");
    const looseDot = screen.getByLabelText("Fair play: suspicious pattern — loose pass");
    const profile = screen.getByTitle("open online profile");
    expect(profile).toHaveAttribute("href", "https://www.chess.com/member/Bob");
    // the owner (black) card comes first, before the linked opponent (white)
    expect(fpDot.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(looseDot).toBeInTheDocument();
    // moment boards are viewed from the owner's side
    for (const b of screen.getAllByTestId("board")) {
      expect(b).toHaveAttribute("data-orientation", "black");
    }

    // opening the subject panel passes the opponent's exact details
    fireEvent.click(screen.getByRole("button", { name: "Check this player" }));
    const panel = screen.getByTestId("subject-panel");
    expect(panel).toHaveAttribute("data-source", "chesscom");
    expect(panel).toHaveAttribute("data-username", "bob");
    expect(panel).toHaveAttribute("data-rating", "1950");
    expect(panel).toHaveAttribute("data-has-open", "yes");

    fireEvent.click(within(panel).getByRole("button", { name: "panel-open-game" }));
    expect(onOpenOther).toHaveBeenCalledWith(55);
    expect(screen.queryByTestId("subject-panel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Check this player" }));
    fireEvent.click(within(screen.getByTestId("subject-panel"))
      .getByRole("button", { name: "panel-close" }));
    expect(screen.queryByTestId("subject-panel")).toBeNull();
    expect(onOpenOther).toHaveBeenCalledTimes(1);
  });

  test("subject-check button reflects checking/ready store state and omits open-game without callback", async () => {
    await loaded({ onOpenOther: undefined });
    const btn = () => screen.getByRole("button", { name: /Check this player|Check in progress|Report ready/ });

    setSubjectState({
      jobId: 42, source: "chesscom", username: "bob", status: "running", ready: false,
    });
    expect(btn()).toHaveAttribute("aria-label", "Check in progress…");
    expect(btn()).toHaveAttribute("title", "Check in progress…");

    setSubjectState({
      jobId: 42, source: "chesscom", username: "bob", status: "complete", ready: true,
    });
    expect(btn()).toHaveAttribute("aria-label", "Report ready — click to view");

    setSubjectState(null);
    fireEvent.click(btn());
    const panel = screen.getByTestId("subject-panel");
    expect(panel).toHaveAttribute("data-has-open", "no");
    expect(within(panel).queryByRole("button", { name: "panel-open-game" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "panel-close" }));
    expect(screen.queryByTestId("subject-panel")).toBeNull();
  });

  test("player headings render each player's flag and nothing when country is missing", async () => {
    const first = await loaded();
    const fr = first.container.querySelector(".fi-fr")!;
    const us = first.container.querySelector(".fi-us")!;
    expect(fr).toHaveAttribute("title", "France");
    expect(us).toHaveAttribute("title", "United States");
    expect(fr.closest("div")).toHaveTextContent("Alice");
    expect(us.closest("div")).toHaveTextContent("Bob");
    first.unmount();

    h.analysis.mockResolvedValue(analysis({
      players: {
        white: { name: "Alice", rating: 1800, is_self: true },
        black: { name: "Bob", rating: 1900, source: "chesscom", handle: "bob" },
      },
    }));
    const second = await loaded();
    expect(second.container.querySelector(".fi")).toBeNull();
    expect(screen.getAllByText("Alice").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Bob").length).toBeGreaterThan(0);
  });
});

describe("GamePage coach debrief", () => {
  test("generate and redo call api.coach with exact args and render debrief markdown", async () => {
    h.coach.mockResolvedValueOnce(DEBRIEF).mockResolvedValueOnce(DEBRIEF_REDO);
    await loaded();

    expect(screen.getByText("No game-level debrief yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect(await screen.findByText("Game flow")).toBeInTheDocument();
    expect(h.coach).toHaveBeenCalledWith(12, false);
    expect(screen.getByText(/chat-model-x · 02\/01\/2025/)).toBeInTheDocument();

    // markdown ply chips: valid ply is a button, stale ply stays prose
    expect(screen.getByRole("button", { name: "ply 2" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ply 99" })).toBeNull();
    expect(screen.getByText(/Stale ply 99\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "redo" }));
    await waitFor(() => expect(h.coach).toHaveBeenCalledWith(12, true));
    expect(await screen.findByText("No title take.")).toBeInTheDocument();
    expect(screen.queryByText("Game flow")).toBeNull();
  });

  test("a quoted engine line in the debrief becomes a Lichess link with position + line", async () => {
    const lineMove = mv({ ply: 0, san: "e4", best_line: "e2e4 e7e5 g1f3 b8c6 f1b5",
      eval: { cp: 30, mate_in: null, before_fen: START_FEN } });
    const db: GameDebrief = {
      ...DEBRIEF, body_md: "La ligne e4 e5 Nf3 Nc6 Bb5 est la meilleure.",
    };
    h.analysis.mockResolvedValue(analysis({
      moves: [lineMove], moments: [], moment_coach: {}, debrief: db,
    }));
    await loaded();
    const link = await screen.findByRole("link", { name: "e4 e5 Nf3 Nc6 Bb5" });
    expect(link).toHaveAttribute("target", "_blank");
    const href = link.getAttribute("href")!;
    expect(href.startsWith("https://lichess.org/paste?pgn=")).toBe(true);
    const pgn = new URL(href).searchParams.get("pgn")!;
    expect(pgn).toContain('[Event "ChessStats engine line"]');
    expect(pgn).toContain(`[FEN "${START_FEN}"]`);
    expect(pgn).toContain("1. e4 e5 2. Nf3 Nc6 3. Bb5 *");
  });

  test("hovering a quoted engine-line link auto-plays the sequence in the preview", async () => {
    const lineMove = mv({ ply: 2, san: "Nf3", best_line: "g1f3 b8c6 b1c3",
      eval: { cp: 30, mate_in: null, before_fen: AFTER_E5 } });
    const db: GameDebrief = {
      ...DEBRIEF, title: null, body_md: "La ligne Nf3 Nc6 Nc3 est jouable.",
    };
    h.analysis.mockResolvedValue(analysis({
      moves: [lineMove], moments: [], moment_coach: {}, debrief: db,
    }));
    await loaded();
    vi.useFakeTimers();

    const link = screen.getByRole("link", { name: "Nf3 Nc6 Nc3" });
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(screen.queryByTestId("line-hover-preview")).toBeNull();
    act(() => { vi.advanceTimersByTime(120); });
    const preview = screen.getByTestId("line-hover-preview");
    // starts on the position before the first quoted move
    expect(preview.textContent).toContain("start position");
    expect(preview.textContent).toContain("0/3");
    // then walks the sequence automatically (450ms start delay, one move each)
    act(() => { vi.advanceTimersByTime(450); });
    expect(preview.textContent).toContain("2.Nf3");
    expect(preview.textContent).toContain("1/3");
    act(() => { vi.advanceTimersByTime(900); });
    expect(preview.textContent).toContain("2…Nc6");
    expect(preview.textContent).toContain("2/3");

    fireEvent.pointerLeave(link);
    expect(screen.queryByTestId("line-hover-preview")).toBeNull();
    vi.useRealTimers();
  });

  test("clicking a quoted engine line opens the animated player with controls and a Lichess link", async () => {
    const lineMove = mv({ ply: 0, san: "e4", best_line: "e2e4 e7e5 g1f3 b8c6 f1b5",
      eval: { cp: 30, mate_in: null, before_fen: START_FEN } });
    const db: GameDebrief = {
      ...DEBRIEF, title: null, body_md: "La ligne e4 e5 Nf3 Nc6 Bb5 est la meilleure.",
    };
    h.analysis.mockResolvedValue(analysis({
      moves: [lineMove], moments: [], moment_coach: {}, debrief: db,
    }));
    await loaded();

    fireEvent.click(screen.getByRole("link", { name: "e4 e5 Nf3 Nc6 Bb5" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("replay the line");
    expect(dialog).toHaveTextContent("start position");
    expect(dialog).toHaveTextContent("0/5");
    expect(within(dialog).getByRole("button", { name: "restart from the start" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "previous move" })).toBeDisabled();

    // jump via the move strip
    fireEvent.click(within(dialog).getByRole("button", { name: /Bb5/ }));
    expect(dialog).toHaveTextContent("5/5");
    expect(within(dialog).getByRole("button", { name: "next move" })).toBeDisabled();

    // the Lichess link stays one click away
    const lich = within(dialog).getByRole("link", { name: "Analyze on Lichess" });
    expect(lich.getAttribute("href")).toContain("https://lichess.org/paste?pgn=");
    expect(lich).toHaveAttribute("target", "_blank");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("SAN moves in the debrief prose preview on hover (played move and plan anchor)", async () => {
    const db: GameDebrief = {
      ...DEBRIEF, title: null, body_md: "Le coup Nf3 est douteux. Ensuite Kc1 à envisager.",
    };
    h.analysis.mockResolvedValue(analysis({ debrief: db }));
    const { container } = await loaded();
    vi.useFakeTimers();

    const played = screen.getByRole("button", { name: "Nf3" });
    expect(played).toHaveAttribute("data-move-kind", "game");
    fireEvent.pointerEnter(played, { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.getByText("click for details")).toBeInTheDocument();
    expect(container.textContent).toContain("2.Nf3");
    fireEvent.pointerLeave(played);
    expect(screen.queryByText("click for details")).toBeNull();

    const plan = screen.getByRole("button", { name: "Kc1" });
    expect(plan).toHaveAttribute("data-move-kind", "plan");
    fireEvent.pointerEnter(plan, { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(120); });
    // real anchor board (after Nf3), clearly labelled as a plan — no invented position
    expect(screen.getByText(/plan move/)).toHaveTextContent("plan move : Kc1");
    expect(screen.getByText("from the position after Nf3")).toBeInTheDocument();
    expect(container.textContent).toContain("2.Nf3");
    fireEvent.pointerLeave(plan);
    expect(screen.queryByText("from the position after Nf3")).toBeNull();
    vi.useRealTimers();
  });

  test("coach prose in a moment explanation links engine lines and previews moves on hover", async () => {
    // regression: moments lacked the debrief/chat link + hover treatment
    const lineMoves = MOVES.map((m) =>
      m.ply === 2 ? { ...m, best_line: "d2d4 e5d4 g1f3" } : m);
    const entry: MomentEntry = {
      ...ENTRY2, title: "Early blunder",
      body_md: "Le coup Nc6 est brillant. La ligne d4 exd4 Nf3 est la meilleure.",
    };
    h.analysis.mockResolvedValue(analysis({
      moves: lineMoves, moment_coach: { 2: entry },
    }));
    await loaded();
    vi.useFakeTimers();

    const link = screen.getByRole("link", { name: "d4 exd4 Nf3" });
    expect(link.getAttribute("href")).toContain("https://lichess.org/paste?pgn=");
    fireEvent.pointerEnter(link, { pointerType: "mouse" });
    expect(screen.queryByTestId("line-hover-preview")).toBeNull();
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.getByTestId("line-hover-preview")).toBeInTheDocument();
    fireEvent.pointerLeave(link);
    expect(screen.queryByTestId("line-hover-preview")).toBeNull();

    const token = screen.getByRole("button", { name: "Nc6" });
    expect(token).toHaveAttribute("data-move-kind", "game");
    fireEvent.pointerEnter(token, { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.getByText("click for details")).toBeInTheDocument();
    expect(document.body.textContent).toContain("2…Nc6");
    fireEvent.pointerLeave(token);
    expect(screen.queryByText("click for details")).toBeNull();
    vi.useRealTimers();
  });

  test("debrief run shows the activity chip with the game number and navigates back to the game", async () => {
    let resolveCoach!: (v: GameDebrief) => void;
    h.coach.mockImplementationOnce(() => new Promise<GameDebrief>((r) => {
      resolveCoach = r;
    }));
    const onNavigate = vi.fn();
    render(
      <LangProvider>
        <ActivityProvider onNavigate={onNavigate}>
          <GamePage gameId={12} user="alice" onBack={() => {}} focusPly={null} />
          <ActivityIndicator />
        </ActivityProvider>
      </LangProvider>,
    );
    await screen.findByRole("heading", { name: "Game #7" });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    const local = await screen.findByTestId("activity-local");
    expect(local).toHaveTextContent("the coach is writing the comment for game #7");
    fireEvent.click(within(local).getByRole("button"));
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });

    await act(async () => { resolveCoach(DEBRIEF); await Promise.resolve(); });
    const toast = await screen.findByTestId("activity-toast");
    expect(toast).toHaveTextContent("debrief ready — game #7");
    fireEvent.click(toast);
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: "game", gameId: 12 });
  });

  test("a debrief ply chip opens PlyPeek; Show on chart closes it and focuses the ply", async () => {
    h.analysis.mockResolvedValue(analysis({ debrief: DEBRIEF }));
    await loaded();

    fireEvent.click(screen.getByRole("button", { name: "ply 2" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: /Position at ply 2/ }))
      .toBeInTheDocument();
    expect(within(dialog).getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(dialog.textContent).toContain("moves to here");
    expect(dialog.textContent).toContain("1. e4 e5 2. Nf3");

    scrollIntoView.mockClear();
    fireEvent.click(within(dialog).getByRole("button", { name: "Show on chart" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("eval-chart")).toHaveAttribute("data-active-ply", "2");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    fireEvent.click(screen.getByRole("button", { name: "ply 2" }));
    const reopened = screen.getByRole("dialog");
    fireEvent.click(within(reopened).getByRole("button", { name: "close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("hovering a ply chip shows PlyHoverPreview after the delay and hides on leave", async () => {
    h.analysis.mockResolvedValue(analysis({ debrief: DEBRIEF }));
    const { container } = await loaded();
    vi.useFakeTimers();

    const chip = screen.getByRole("button", { name: "ply 2" });
    fireEvent.pointerEnter(chip, { pointerType: "mouse" });
    expect(screen.queryByText("click for details")).toBeNull();
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.getByText("click for details")).toBeInTheDocument();
    expect(container.textContent).toContain("2.Nf3");
    expect(screen.getAllByTestId("board")).toHaveLength(3);

    fireEvent.pointerLeave(chip);
    expect(screen.queryByText("click for details")).toBeNull();
    expect(screen.getAllByTestId("board")).toHaveLength(2);
  });

  test("running debrief shows the writing message while the poll picks up moments and debrief", async () => {
    h.analysis.mockResolvedValue(analysis({
      moment_status: "running", moment_coach: { 2: ENTRY2 },
    }));
    h.moments
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue({
        game_id: 12, moments: { 2: ENTRY2, 3: ENTRY3 }, status: "done", error: null,
      });
    h.coachCached.mockResolvedValue(DEBRIEF);

    vi.useFakeTimers();
    renderPage();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(screen.getByRole("heading", { name: "Game #7" })).toBeInTheDocument();
    expect(screen.getByText("the coach is writing the comment for game #7")).toBeInTheDocument();
    expect(screen.getByText("coach is writing the explanations… (1/2)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate" })).toBeNull();

    // first tick: moments throws, caught silently, coachCached skipped
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(h.moments).toHaveBeenCalledTimes(1);
    expect(h.moments).toHaveBeenCalledWith(12);
    expect(h.coachCached).not.toHaveBeenCalled();
    expect(screen.getByText("the coach is writing the comment for game #7")).toBeInTheDocument();

    // second tick: moments land done, coach debrief is picked up
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(h.moments).toHaveBeenCalledTimes(2);
    expect(h.coachCached).toHaveBeenCalledWith(12);
    expect(screen.getByText("Game flow")).toBeInTheDocument();
    expect(screen.getByText("Early blunder")).toBeInTheDocument();
    expect(screen.getByText("Opponent spark")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /redo all/ })).toBeInTheDocument();
    expect(screen.queryByText("coach is writing the explanations… (1/2)")).toBeNull();

    // status is done: the interval is cleared
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(h.moments).toHaveBeenCalledTimes(2);
  });
});

describe("GamePage moments, jumps and chat", () => {
  test("owner filtering, sorting, explain-all and generate failure", async () => {
    const { container } = await loaded();

    expect(screen.getByRole("heading", { name: "Significant moments (2)" }))
      .toBeInTheDocument();
    expect(container.querySelector("#moment-2")).not.toBeNull();
    expect(container.querySelector("#moment-3")).not.toBeNull();
    expect(container.querySelector("#moment-5")).toBeNull();
    expect(screen.getAllByText("No explanation yet for this moment.")).toHaveLength(2);
    // Lichess shortcuts are available on every moment, explained or not
    expect(screen.getAllByRole("button", { name: "Drill in Lichess" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Continue game in Lichess" })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Explain all moments" }));
    await waitFor(() => expect(h.momentsGenerate).toHaveBeenCalledWith(12));
    expect(await screen.findByText("coach is writing the explanations… (0/2)"))
      .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Explain all moments" })).toBeNull();

    // raise the error path separately: generate failure replaces the page with the error
    h.momentsGenerate.mockRejectedValueOnce(new Error("gen down"));
    const second = renderPage();
    await second.findByRole("heading", { name: "Game #7" });
    const btn = second.getAllByRole("button", { name: "Explain all moments" })[0];
    fireEvent.click(btn);
    expect(await second.findByText(/Error: gen down/)).toBeInTheDocument();
    fireEvent.click(second.getByRole("button", { name: "back" }));
    expect(second.onBack).toHaveBeenCalledTimes(1);
  });

  test("failed and done moment statuses show the right controls and stored explanations", async () => {
    h.analysis.mockResolvedValue(analysis({
      moment_status: "failed", moment_coach: { 2: ENTRY2, 3: ENTRY3 },
    }));
    const first = await loaded();
    expect(first.getByText("generation failed — retry")).toBeInTheDocument();
    expect(first.queryByRole("button", { name: "Explain all moments" })).toBeNull();
    expect(first.queryByRole("button", { name: /redo all/ })).toBeNull();
    expect(first.getByText("Early blunder")).toBeInTheDocument();
    expect(first.getByText("Opponent spark")).toBeInTheDocument();
    first.unmount();

    h.analysis.mockResolvedValue(analysis({
      moment_status: "done", moment_coach: { 2: ENTRY2, 3: ENTRY3 },
    }));
    h.momentsGenerate.mockResolvedValue({ game_id: 12, status: "done" });
    const second = await loaded();
    expect(second.queryByText("generation failed — retry")).toBeNull();
    expect(second.queryByRole("button", { name: "Explain all moments" })).toBeNull();
    fireEvent.click(second.getByRole("button", { name: /redo all/ }));
    await waitFor(() => expect(h.momentsGenerate).toHaveBeenCalledWith(12));
  });

  test("no moments shows the empty note, and a moment without a move renders no card", async () => {
    h.analysis.mockResolvedValue(analysis({ moments: [], moment_coach: {} }));
    const empty = await loaded();
    expect(empty.getByText("no significant moments flagged in this game."))
      .toBeInTheDocument();
    expect(empty.queryByRole("button", { name: "Explain all moments" })).toBeNull();
    empty.unmount();

    h.analysis.mockResolvedValue(analysis({
      owner_color: null,
      moments: [{ ply: 99, kind: "blunder" }], moment_coach: {},
    }));
    const orphan = await loaded();
    expect(orphan.getByRole("heading", { name: "Significant moments (1)" }))
      .toBeInTheDocument();
    expect(orphan.queryByTestId("board")).toBeNull();
  });

  test("chart markers, stats counts and moment chips focus plies and seed the chat", async () => {
    const { container } = await loaded();

    // chart marker -> active ply, flash class + scroll to the moment card
    scrollIntoView.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "marker-2" }));
    expect(screen.getByTestId("eval-chart")).toHaveAttribute("data-active-ply", "2");
    const card2 = container.querySelector("#moment-2")!;
    expect(card2).toHaveClass("moment-flash");
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    fireEvent.click(screen.getByRole("button", { name: "marker-2" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    // stats count jump marks the first move of that class on the chart/chat
    fireEvent.click(screen.getByTitle("jump to white's first blunder"));
    expect(screen.getByTestId("eval-chart")).toHaveAttribute("data-active-ply", "2");
    expect(screen.getByPlaceholderText(
      "ask about ply 2… (Enter sends, Shift+Enter newline)",
    )).toBeInTheDocument();

    // Ask the coach seeds the chat textarea and focuses that ply
    fireEvent.click(within(card2 as HTMLElement).getByRole("button", { name: "Ask the coach" }));
    const input = await screen.findByPlaceholderText(
      "ask about ply 2… (Enter sends, Shift+Enter newline)",
    );
    await waitFor(() =>
      expect(input).toHaveValue("why was ply 2 (2.Nf3) a Blunder?"),
    );
    expect(screen.getByText("ply 2 · 2.Nf3")).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  test("deep-linked focusPly reaches the chart and chat; quick question calls chatAsk with exact args", async () => {
    const pending = Promise.withResolvers<{
      game_id: number; reply: string; focus_ply: number | null; model: string;
    }>();
    h.chatAsk.mockReturnValue(pending.promise);
    const { container } = await loaded({ focusPly: 2 });

    expect(screen.getByTestId("eval-chart")).toHaveAttribute("data-active-ply", "2");
    expect(screen.getByText("ply 2 · 2.Nf3")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(
      "ask about ply 2… (Enter sends, Shift+Enter newline)",
    )).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "why was ply 2 a Blunder?" }));
    expect(h.chatAsk).toHaveBeenCalledWith(
      12, "alice", "why was ply 2 a Blunder?", 2,
    );
    expect(container.textContent).toContain("coach is thinking…");

    await act(async () => {
      pending.resolve({
        game_id: 12, reply: "Because **2.Nf3** is loose.", focus_ply: 2, model: "m",
      });
    });
    expect(container.textContent).toContain("Because 2.Nf3 is loose.");
    expect(screen.getByText("about ply 2")).toBeInTheDocument();
  });

  test("owner_color null shows every moment in ply order", async () => {
    h.analysis.mockResolvedValue(analysis({
      owner_color: null,
      moments: [{ ply: 5, kind: "mistake" }, { ply: 2, kind: "blunder" }],
    }));
    const { container } = await loaded();
    expect(screen.getByRole("heading", { name: "Significant moments (2)" }))
      .toBeInTheDocument();
    const cards = [...container.querySelectorAll("[id^='moment-']")].map((e) => e.id);
    expect(cards).toEqual(["moment-2", "moment-5"]);
  });
});
