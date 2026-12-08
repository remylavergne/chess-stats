// Run: node --test src/lib/engine.test.ts   (npm test)
// Locks the drill decision (2026-12-07): the engine sequence lives on the
// card as SAN, computed from the moment's before_fen + stored UCI best_line.
// The lichess drill imports position + line via /paste?pgn= (re-settled
// 2026-12-08: user accepted the import-page costs; imports draw White at
// the bottom). A "Sequence in Lichess" button was tried and removed the
// same day before this re-settlement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { engineLineSan } from "../src/lib/engine.ts";

// game 601 ply 19: black to move, line d8f6 d1d2 b8c6 h2h4
const FEN = "rnbqr1k1/ppp2p1p/5NpB/4p3/8/3P4/PPP2PPP/R2QKB1R b KQ -";

test("full line renders as SAN, black-to-move start included", () => {
  assert.deepEqual(engineLineSan(FEN, "d8f6 d1d2 b8c6 h2h4"),
    ["Qxf6", "Qd2", "Nc6", "h4"]);
});

test("line longer than max is cut at 4 moves", () => {
  assert.equal(engineLineSan(FEN, "d8f6 d1d2 b8c6 h2h4 c1g5 e8e7").length, 4);
});

test("missing line or unparseable FEN yields no chip", () => {
  assert.deepEqual(engineLineSan(FEN, null), []);
  assert.deepEqual(engineLineSan("not a fen", "d8f6"), []);
});

test("line stops at the first token illegal in the position", () => {
  // e1c1 cannot castle here: no queenside castling right in the FEN
  assert.deepEqual(engineLineSan(FEN, "d8f6 e1c1"), ["Qxf6"]);
});

test("promotion token keeps its piece", () => {
  const promoFen = "4k3/P7/8/8/8/8/8/4K3 w - - 0 1";
  assert.deepEqual(engineLineSan(promoFen, "a7a8q"), ["a8=Q+"]);
});
