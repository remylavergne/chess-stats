// Run: npm test (vitest)
// The coach debrief quotes engine lines literally ("la ligne Bxb4 Na2 Rxe3
// Nxb4 Rxa3 Rxa3"). Those sequences must become lichess.org/paste links
// carrying the analysis position + the quoted line (same route as the drill
// button), without touching prose that is not an engine line.
import { test } from "vitest";
import assert from "node:assert/strict";
import { findEngineLines, linkEngineLines } from "../src/lib/chessLines.ts";
import type { Move } from "../src/lib/api.ts";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PLAYERS = {
  white: { name: "remylavergne", rating: 1800 },
  black: { name: "L_R13469", rating: 1600 },
};

function move(over: Partial<Move> = {}): Move {
  return {
    ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
    clock_ms: null, is_capture: false, is_castle: false, promotion: null,
    label: "best",
    eval: { cp: 0, mate_in: null, before_fen: START_FEN },
    wc: { before: 0.5, after: 0.5, loss: 0 },
    flags: { sac: false, only: false, found_at_depth: null },
    best_line: "e2e4 e7e5 g1f3 b8c6 f1b5",
    explanation: [],
    ...over,
  };
}

test("matches a quoted best line and builds a lichess paste URL with position + line", () => {
  const md = "Tu joues Ne4 alors que l'engine préfère Bxb4, avec la ligne e4 e5 Nf3 Nc6 Bb5.";
  const moves = [move()];
  const hits = findEngineLines(md, moves, PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "e4 e5 Nf3 Nc6 Bb5");
  assert.equal(hits[0].ply, 0);
  const url = new URL(hits[0].url);
  assert.equal(url.origin + url.pathname, "https://lichess.org/paste");
  const pgn = url.searchParams.get("pgn")!;
  assert.ok(pgn.startsWith('[Event "ChessStats engine line"]'));
  assert.ok(pgn.includes('[White "remylavergne"]'));
  assert.ok(pgn.includes('[Black "L_R13469"]'));
  assert.ok(pgn.includes('[FEN "' + START_FEN + '"]'));
  assert.ok(pgn.includes("1. e4 e5 2. Nf3 Nc6 3. Bb5 *"));
});

test("tolerates move numbers and keeps the matched source text as link label", () => {
  const md = "La ligne 1. e4 1... e5 2. Nf3 2... Nc6 est la meilleure.";
  const hits = findEngineLines(md, [move()], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "1. e4 1... e5 2. Nf3 2... Nc6");
  assert.equal(hits[0].url.startsWith("https://lichess.org/paste?pgn="), true);
});

test("requires at least 3 SAN plies and ignores prose/unknown sequences", () => {
  const two = "La ligne e4 e5 seulement.";
  assert.deepEqual(findEngineLines(two, [move()], PLAYERS), []);
  const other = "Une autre ligne d4 d5 c4 e6.";
  assert.deepEqual(findEngineLines(other, [move()], PLAYERS), []);
  const insideWord = "xe4 e5 Nf3 n'est pas une ligne.";
  assert.deepEqual(findEngineLines(insideWord, [move()], PLAYERS), []);
});

test("prefers the longest prefix when two moves share a line", () => {
  const md = "Ligne e4 e5 Nf3 Nc6 Bb5 confirmée.";
  const shorter = move({ ply: 0, best_line: "e2e4 e7e5 g1f3" });
  const longer = move({ ply: 2, best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" });
  const hits = findEngineLines(md, [shorter, longer], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "e4 e5 Nf3 Nc6 Bb5");
  assert.equal(hits[0].ply, 2);
});

test("linkEngineLines rewrites only the quoted line and leaves surrounding prose", () => {
  const md = "Le coach écrit : la ligne e4 e5 Nf3 Nc6 Bb5. Rien d'autre.";
  const out = linkEngineLines(md, [move()], PLAYERS);
  assert.ok(out.startsWith("Le coach écrit : la ligne [e4 e5 Nf3 Nc6 Bb5](https://lichess.org/paste?pgn="));
  assert.ok(out.endsWith("). Rien d'autre."));
  // no match: text unchanged
  assert.equal(linkEngineLines("Rien à lier ici.", [move()], PLAYERS), "Rien à lier ici.");
});

test("game 716 regression: the exact quoted 6-ply line is linked", () => {
  const fen716 = "r3r1k1/1pp1bppp/p1q2n2/3p4/1P1P4/P1N1Q2P/2P2PP1/R1B2RK1 b - -";
  const mv716 = move({
    ply: 27, san: "Ne4", label: "blunder",
    eval: { cp: 0, mate_in: null, before_fen: fen716 },
    best_line: "e7b4 c3a2 e8e3 a2b4 e3a3 a1a3 c6c4",
  });
  const md = "tu joues Ne4 alors que l'engine préfère Bxb4, avec la ligne "
    + "Bxb4 Na2 Rxe3 Nxb4 Rxa3 Rxa3. Tu laisses donc passer la meilleure continuation.";
  const hits = findEngineLines(md, [mv716], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Bxb4 Na2 Rxe3 Nxb4 Rxa3 Rxa3");
  const pgn = new URL(hits[0].url).searchParams.get("pgn")!;
  assert.ok(pgn.includes('[FEN "' + fen716 + ' 0 14"]'));
  assert.ok(pgn.includes("14... Bxb4 15. Na2 Rxe3 16. Nxb4 Rxa3 17. Rxa3 *"));
});

test("a move without best_line or with an unparseable line is ignored", () => {
  const noLine = move({ best_line: null });
  const bad = move({ best_line: "z9z9 z9z8 z9z7" });
  const md = "Ligne e4 e5 Nf3.";
  assert.deepEqual(findEngineLines(md, [noLine, bad], PLAYERS), []);
});

test("engine lines inside backtick code spans stay untouched (chat replies use code for SAN)", () => {
  const md = "La ligne `e4 e5 Nf3 Nc6 Bb5` est en code ; la ligne e4 e5 Nf3 Nc6 Bb5 est en prose.";
  const moves = [move()];
  const hits = findEngineLines(md, moves, PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].start, md.lastIndexOf("e4 e5 Nf3 Nc6 Bb5"));
  const out = linkEngineLines(md, moves, PLAYERS);
  assert.ok(out.startsWith("La ligne `e4 e5 Nf3 Nc6 Bb5` est en code ; la ligne [e4 e5 Nf3 Nc6 Bb5]("));
});

test("matches a quoted continuation (mid-line slice) and starts the paste PGN after the leading moves", () => {
  const md = "Le meilleur coup était e4 ; après e5 Nf3 Nc6 Bb5, la ligne tient.";
  const hits = findEngineLines(md, [move()], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "e5 Nf3 Nc6 Bb5");
  assert.equal(hits[0].ply, 1);
  assert.equal(hits[0].sourcePly, 0);
  assert.deepEqual(hits[0].sans, ["e5", "Nf3", "Nc6", "Bb5"]);
  assert.equal(hits[0].beforeFen, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  const pgn = new URL(hits[0].url).searchParams.get("pgn")!;
  assert.ok(pgn.includes('[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]'));
  assert.ok(pgn.includes("1... e5 2. Nf3 Nc6 3. Bb5 *"));
  // linkEngineLines wraps the whole continuation as ONE link, never the lone best move
  const out = linkEngineLines(md, [move()], PLAYERS);
  assert.ok(out.includes("[e5 Nf3 Nc6 Bb5](https://lichess.org/paste?pgn="));
  assert.ok(!out.includes("[e4]("));
});

test("matches a middle slice at its own starting ply and keeps the game numbering", () => {
  const md = "Ensuite Nf3 Nc6 Bb5 est la ligne.";
  const hits = findEngineLines(md, [move()], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Nf3 Nc6 Bb5");
  assert.equal(hits[0].ply, 2);
  const pgn = new URL(hits[0].url).searchParams.get("pgn")!;
  assert.ok(pgn.includes("2. Nf3 Nc6 3. Bb5 *"));
});

test("game 718 regression: a continuation of a 4-field position line is one link from the after-prefix position", () => {
  const fen718 = "r4rk1/1ppq1ppp/2nbb3/p2P4/P1P1p2N/1P2P1P1/7P/RNBQ1RK1 b - -";
  const mv718 = move({
    ply: 29, san: "Bg4", label: "blunder",
    eval: { cp: 0, mate_in: null, before_fen: fen718 },
    best_line: "d6e5 b1d2 e5a1 c1a3 f8e8 d1a1",
  });
  const md = "Le meilleur coup était Be5 : le fou vise la tour a1 ; après Nd2 Bxa1 Ba3 Rfe8 Qxa1, vous gagnez la qualité.";
  const hits = findEngineLines(md, [mv718], PLAYERS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "Nd2 Bxa1 Ba3 Rfe8 Qxa1");
  assert.equal(hits[0].ply, 30);
  assert.equal(hits[0].sourcePly, 29);
  assert.equal(hits[0].beforeFen, "r4rk1/1ppq1ppp/2n1b3/p2Pb3/P1P1p2N/1P2P1P1/7P/RNBQ1RK1 w - - 1 2");
  const pgn = new URL(hits[0].url).searchParams.get("pgn")!;
  // 4-field source FEN → the slice start ply restores the fullmove counter
  assert.ok(pgn.includes('[FEN "r4rk1/1ppq1ppp/2n1b3/p2Pb3/P1P1p2N/1P2P1P1/7P/RNBQ1RK1 w - - 0 16"]'));
  assert.ok(pgn.includes("16. Nd2 Bxa1 17. Ba3 Rfe8 18. Qxa1 *"));
  const out = linkEngineLines(md, [mv718], PLAYERS);
  assert.ok(out.includes("[Nd2 Bxa1 Ba3 Rfe8 Qxa1](https://lichess.org/paste?pgn="));
  assert.ok(!out.includes("[Be5]("));
});

