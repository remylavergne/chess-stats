// Run: npm test (vitest)
// Locks the drill PGN (re-settled 2026-12-08): position + engine line travel
// to lichess via /paste?pgn= with both names and ratings; numbering must
// match the full game when the sequence starts mid-game, both sides.
// The continuation PGN (real game from the moment, same route) is locked below.
import { test } from "vitest";
import assert from "node:assert/strict";
import { gamePgn, momentContinuationPgn, momentPuzzlePgn } from "../src/lib/pgn.ts";

const W = "4k3/8/8/8/8/8/8/4K3 w - -";
const B = "4k3/8/8/8/8/8/8/4K3 b - -";
const PLAYERS = {
  white: { name: "remylavergne", rating: 1800 },
  black: { name: "faakhy", rating: 2100 },
};

test("headers carry names and ratings; mid-game FEN gets the fullmove counter", () => {
  assert.equal(momentPuzzlePgn(W, "e1e2 e8e7", 44, PLAYERS),
    `[Event "ChessStats drill"]\n[White "remylavergne"]\n[Black "faakhy"]\n`
    + `[WhiteElo "1800"]\n[BlackElo "2100"]\n[SetUp "1"]\n[FEN "${W} 0 23"]\n[Result "*"]\n\n`
    + `23. Ke2 Ke7 *\n`);
});

test("black-first mid-game: first move numbered N...; missing names fall back, no Elo tags", () => {
  const pgn = momentPuzzlePgn(B, "e8d7 e1e2", 44, undefined);
  assert.ok(pgn!.includes(`[White "White"]\n[Black "Black"]\n[SetUp "1"]\n[FEN "${B} 0 23"]`));
  assert.ok(pgn!.includes("\n23... Kd7 24. Ke2 *\n"));
  assert.ok(!pgn!.includes("Elo"));
});

test("standard start: counter 1 appended to the 4-field FEN", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
  const pgn = momentPuzzlePgn(fen, "e2e4 e7e5", 0, undefined);
  assert.ok(pgn!.includes(`[FEN "${fen} 0 1"]`));
  assert.ok(pgn!.includes("\n1. e4 e5 *\n"));
});

test("6-field FEN keeps its own counters", () => {
  const fen = "6k1/5pp1/5n1p/p3p3/4P3/2PK1P2/rBP4P/1R6 b - - 0 22";
  const pgn = momentPuzzlePgn(fen, "f6d7", 43, undefined);
  assert.ok(pgn!.includes(`[FEN "${fen}"]`));
  assert.ok(pgn!.includes("\n22... Nd7 *\n"));
});

test("no best line or no legal move: null", () => {
  assert.equal(momentPuzzlePgn(W, null, 0, undefined), null);
  assert.equal(momentPuzzlePgn(W, "z9z9 z9z8", 0, undefined), null);
});

test("line stops at the first illegal token", () => {
  const pgn = momentPuzzlePgn(W, "e1e2 z9z9 e8e7", 0, undefined);
  assert.ok(pgn!.includes("\n1. Ke2 *\n"));
});

test("maxMoves and event override: debrief links keep the whole quoted line", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const line = "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6";
  // default keeps the drill cap of 4 plies
  assert.ok(momentPuzzlePgn(fen, line, 0, PLAYERS)!.includes("\n1. e4 e5 2. Nf3 Nc6 *\n"));
  const pgn = momentPuzzlePgn(fen, line, 0, PLAYERS, 6, "ChessStats engine line");
  assert.ok(pgn!.startsWith('[Event "ChessStats engine line"]\n'));
  assert.ok(pgn!.includes("\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *\n"));
});

test("continuation: real moves from the moment keep game numbering and result", () => {
  const fen = "6k1/5pp1/5n1p/p3p3/4P3/2PK1P2/rBP4P/1R6 b - - 0 22";
  const moves = [
    { ply: 43, san: "Nd7" }, { ply: 44, san: "c4" },
    { ply: 45, san: "Nc5" }, { ply: 46, san: "Kc3" },
  ];
  const pgn = momentContinuationPgn(fen, moves, "black", PLAYERS);
  assert.ok(pgn!.startsWith(
    `[Event "ChessStats game from moment"]\n[White "remylavergne"]\n[Black "faakhy"]\n`
    + `[WhiteElo "1800"]\n[BlackElo "2100"]\n[SetUp "1"]\n[FEN "${fen}"]\n[Result "0-1"]`));
  assert.ok(pgn!.includes("\n22... Nd7 23. c4 Nc5 24. Kc3 0-1\n"));
});

test("continuation: 4-field FEN gets the counter; unknown result stays *; no Elo without players", () => {
  const pgn = momentContinuationPgn(W, [{ ply: 0, san: "e4" }], null, undefined);
  assert.ok(pgn!.includes(`[FEN "${W} 0 1"]`));
  assert.ok(pgn!.includes(`[Result "*"]`));
  assert.ok(pgn!.includes("\n1. e4 *\n"));
  assert.ok(!pgn!.includes("Elo"));
});

test("continuation: no moves after the moment yields null", () => {
  assert.equal(momentContinuationPgn(W, [], "white", undefined), null);
});

test("gamePgn: headers, time control, result, opening and move tokens", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const a = {
    game_id: 77, source: "chesscom", url: null, start_utc: Date.UTC(2026, 4, 29, 14, 5, 9),
    time_class: "blitz", time_control: "180+2", rated: 1,
    players: { white: { name: "Alice" }, black: { name: "Bob" } },
    result: "white", opening: { eco: "C20", name: "King's Pawn Game" },
    start_fen: fen,
    moves: [{ ply: 0, san: "e4" }, { ply: 1, san: "e5" }, { ply: 2, san: "Nf3" }],
  } as unknown as Parameters<typeof gamePgn>[0];
  const pgn = gamePgn(a);
  assert.ok(pgn.includes(`[Event "ChessStats game 77"]`));
  assert.ok(pgn.includes(`[Site "chess.com"]`));
  assert.ok(pgn.includes(`[UTCDate "2026-05-29"]`));
  assert.ok(pgn.includes(`[UTCTime "14:05:09"]`));
  assert.ok(pgn.includes(`[TimeControl "blitz+3+2"]`));
  assert.ok(pgn.includes(`[Round "rated"]`));
  assert.ok(pgn.includes(`[White "Alice"]`));
  assert.ok(pgn.includes(`[Black "Bob"]`));
  assert.ok(pgn.includes(`[Result "1-0"]`));
  assert.ok(pgn.includes(`[ECO "C20"]`));
  assert.ok(pgn.includes(`[Opening "King's Pawn Game"]`));
  assert.ok(!pgn.includes(`[SetUp`));
  assert.ok(pgn.endsWith("\n\n1. e4 e5 2. Nf3 1-0\n"));
});

test("gamePgn: non-standard start FEN gets SetUp+FEN; lichess URL fallback; raw daily TC", () => {
  const custom = "4k3/8/8/8/8/8/8/4K3 w - - 0 30";
  const a = {
    game_id: 5, source: "lichess", url: "https://lichess.org/abcd", start_utc: null,
    time_class: "daily", time_control: "1/259200", rated: 0,
    players: { white: null, black: null }, result: "draw", opening: null,
    start_fen: custom,
    moves: [{ ply: 0, san: "Ke2" }],
  } as unknown as Parameters<typeof gamePgn>[0];
  const pgn = gamePgn(a);
  assert.ok(pgn.includes(`[Site "https://lichess.org/abcd"]`));
  assert.ok(!pgn.includes("[UTCDate"));
  assert.ok(pgn.includes(`[TimeControl "1/259200"]`));
  assert.ok(pgn.includes(`[Round "casual"]`));
  assert.ok(pgn.includes(`[White "White"]`));
  assert.ok(pgn.includes(`[Black "Black"]`));
  assert.ok(pgn.includes(`[Result "1/2-1/2"]`));
  assert.ok(pgn.includes(`[SetUp "1"]`));
  assert.ok(pgn.includes(`[FEN "${custom}"]`));
  assert.ok(pgn.includes("30. Ke2 1/2-1/2"));
});

test("gamePgn: lichess site fallback, missing time class, invalid move stops the replay", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const a = {
    game_id: 9, source: "lichess", url: null, start_utc: null,
    time_class: "", time_control: null, rated: null,
    players: {}, result: "white", opening: null, start_fen: fen,
    moves: [{ ply: 0, san: "e4" }, { ply: 1, san: "ILegal" }, { ply: 2, san: "Nf3" }],
  } as unknown as Parameters<typeof gamePgn>[0];
  const pgn = gamePgn(a);
  assert.ok(pgn.includes(`[Site "lichess.org"]`));
  assert.ok(!pgn.includes("[TimeControl"));
  assert.ok(!pgn.includes("[Round"));
  assert.ok(pgn.includes(`[White "White"]`));
  assert.ok(pgn.endsWith("1. e4 1-0\n"));
});

test("gamePgn: unknown result falls back to *, seconds TC without increment", () => {
  const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const a = {
    game_id: 3, source: "chesscom", url: null, start_utc: null,
    time_class: "bullet", time_control: "60", rated: 1,
    players: { white: { name: "A" }, black: { name: "B" } },
    result: null, opening: null, start_fen: fen, moves: [],
  } as unknown as Parameters<typeof gamePgn>[0];
  const pgn = gamePgn(a);
  assert.ok(pgn.includes(`[TimeControl "bullet+1+0"]`));
  assert.ok(pgn.includes(`[Result "*"]`));
  assert.ok(pgn.endsWith(" *\n"));
});