// Run: node --test tests/   (npm test)
// Locks the drill PGN (re-settled 2026-12-08): position + engine line travel
// to lichess via /paste?pgn= with both names and ratings; numbering must
// match the full game when the sequence starts mid-game, both sides.
// The continuation PGN (real game from the moment, same route) is locked below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { momentContinuationPgn, momentPuzzlePgn } from "../src/lib/pgn.ts";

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