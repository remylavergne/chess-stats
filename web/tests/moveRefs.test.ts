import { describe, expect, test } from "vitest";
import type { Move } from "@/lib/api";
import { findEngineLines, linkEngineLines } from "@/lib/chessLines";
import { annotateSanMoves, lineSequences, type MoveRef } from "@/lib/moveRefs";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
// chess.js drops the en-passant target when no pawn can capture there
const AFTER_E4_NORM = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const AFTER_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";
// chess.js normalises the en-passant square away when no capture is available
const AFTER_E5_NORM = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const AFTER_NF3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
const AFTER_NC6 = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";

function mv(over: Partial<Move>): Move {
  return {
    ply: 0, san: "e4", uci: "e2e4", from: "e2", to: "e4", piece: "p",
    clock_ms: null, is_capture: false, is_castle: false, promotion: null,
    label: "best",
    eval: { cp: 0, mate_in: null, before_fen: START },
    wc: { before: 0.5, after: 0.5, loss: 0 },
    flags: { sac: false, only: false, found_at_depth: null },
    best_line: null, explanation: [],
    ...over,
  };
}

const MOVES: Move[] = [
  mv({ ply: 0, san: "e4", uci: "e2e4", eval: { cp: 0, mate_in: null, before_fen: START } }),
  mv({ ply: 1, san: "e5", uci: "e7e5", from: "e7", to: "e5",
       eval: { cp: 0, mate_in: null, before_fen: AFTER_E4 } }),
  mv({ ply: 2, san: "Nf3", uci: "g1f3", from: "g1", to: "f3", piece: "n",
       eval: { cp: 0, mate_in: null, before_fen: AFTER_E5 },
       best_line: "g1f3 b8c6 b1c3" }),
  mv({ ply: 3, san: "Nc6", uci: "b8c6", from: "b8", to: "c6", piece: "n",
       eval: { cp: 0, mate_in: null, before_fen: AFTER_NF3 } }),
];

const values = (refs: Map<string, MoveRef>) => [...refs.entries()];

describe("annotateSanMoves", () => {
  test("played moves become hover links in English and French spellings", () => {
    const { md, refs } = annotateSanMoves("Après Nf3, Cf3 était mieux.", MOVES);
    expect(md).toBe("Après [Nf3](move:0), [Cf3](move:1) était mieux.");
    const [a, b] = values(refs).map(([, r]) => r);
    for (const r of [a, b]) {
      expect(r.kind).toBe("game");
      expect(r.ply).toBe(2);
      expect(r.beforeFen).toBe(AFTER_E5);
      expect(r.afterFen).toBe(AFTER_NF3);
      expect(r.to).toBe("f3");
    }
  });

  test("a move number prefix stays text and the SAN part becomes the token", () => {
    const { md } = annotateSanMoves("12.Nf3 est le coup.", MOVES);
    expect(md).toBe("12.[Nf3](move:0) est le coup.");
  });

  test("quoted engine line steps resolve to replayed positions; plans anchor on the last resolved move", () => {
    const md = "Ligne Nf3 Nc6 Nc3. Après Nf3, joue Nc1 puis Td1.";
    const { md: out, refs } = annotateSanMoves(md, MOVES);
    const rs = values(refs).map(([, r]) => r);
    expect(rs.map((r) => r.kind)).toEqual(["line", "line", "line", "game", "plan", "plan"]);
    // line steps: Nf3 → Nc6 → Nc3 replayed from the move's before_fen
    expect(rs[0].beforeFen).toBe(AFTER_E5_NORM);
    expect(rs[0].afterFen).toBe(AFTER_NF3);
    expect(rs[1].beforeFen).toBe(AFTER_NF3);
    expect(rs[2].beforeFen).toBe(AFTER_NC6);
    expect(rs[2].san).toBe("Nc3");
    // plans: anchor position = after Nf3, destination square highlighted
    expect(rs[4]).toMatchObject({ kind: "plan", san: "Nc1", beforeFen: AFTER_NF3,
                                  afterFen: null, to: "c1", anchorLabel: "Nf3" });
    expect(rs[5]).toMatchObject({ kind: "plan", san: "Td1", beforeFen: AFTER_NF3, to: "d1" });
    expect(out).toContain("[Nc1](move:4)");
  });

  test("bare squares, code spans and existing markdown links stay plain", () => {
    const md = "Après Nf3, le roi sur b1. Code `Nf3` et [Nf3](https://example.com).";
    const { md: out, refs } = annotateSanMoves(md, MOVES);
    expect([...refs.values()]).toHaveLength(1);
    expect(out).toBe("Après [Nf3](move:0), le roi sur b1. Code `Nf3` et [Nf3](https://example.com).");
  });

  test("a spelling shared by two different moves stays plain text", () => {
    const moves: Move[] = [
      ...MOVES,
      mv({ ply: 4, san: "Rc1", uci: "a1c1", from: "a1", to: "c1", piece: "r",
           eval: { cp: 0, mate_in: null, before_fen: AFTER_NC6 } }),
      mv({ ply: 5, san: "Kc1", uci: "d1c1", from: "d1", to: "c1", piece: "k",
           eval: { cp: 0, mate_in: null, before_fen: AFTER_NC6 } }),
    ];
    const { md: out, refs } = annotateSanMoves("Joue Rc1 ou Kc1.", moves);
    // "Rc1" is both the English rook and the French king → ambiguous, plain
    expect(out).toBe("Joue Rc1 ou [Kc1](move:0).");
    const r = values(refs)[0][1];
    expect(r).toMatchObject({ kind: "game", ply: 5, san: "Kc1", to: "c1" });
  });

  test("a quoted continuation is ONE engine-line sequence; steps resolve after the line prefix", () => {
    // simple start position: e4's best line is e4 e5 Nf3 Nc6 Bb5, and the
    // coach quotes the best move ("e4") and the continuation separately
    const withLine: Move[] = [
      mv({ ply: 0, san: "e4", uci: "e2e4", eval: { cp: 0, mate_in: null, before_fen: START },
           best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" }),
      ...MOVES.slice(1, 3), // e5 (ply 1), Nf3 (ply 2)
    ];
    const raw = "Le meilleur coup était e4 ; après e5 Nf3 Nc6, la ligne tient.";
    const hits = findEngineLines(raw, withLine);
    expect(hits).toHaveLength(1);
    expect(hits[0].sans).toEqual(["e5", "Nf3", "Nc6"]);
    expect(hits[0].ply).toBe(1);

    // the replayed sequence starts after e4, on the quoted e5, and chains the
    // positions (the animated player walks these frames move by move)
    const seq = lineSequences(hits).get(hits[0].url)!;
    expect(seq).toHaveLength(3);
    expect(seq[0]).toMatchObject({
      kind: "line", san: "e5", ply: 1, beforeFen: AFTER_E4_NORM,
      afterFen: AFTER_E5_NORM, from: "e7", to: "e5",
    });
    expect(seq[1]).toMatchObject({ san: "Nf3", ply: 2, beforeFen: AFTER_E5_NORM });
    expect(seq[2]).toMatchObject({ san: "Nc6", ply: 3, beforeFen: AFTER_NF3 });

    // linkified prose (as the components render it): the whole continuation
    // is one link, no separate move tokens inside it
    const { md, refs } = annotateSanMoves(linkEngineLines(raw, withLine), withLine);
    expect(md).toContain(`[e5 Nf3 Nc6](${hits[0].url})`);
    expect(md).not.toContain("[e5](move:");
    expect(md).not.toContain("[Nf3](move:");
    expect(md).not.toContain("[Nc6](move:");
    // the isolated best move resolves to the best line's first step, from
    // the mistake's own position
    const list = values(refs).map(([, r]) => r);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "line", san: "e4", ply: 0, beforeFen: START });
  });

  test("quoted continuation steps (unlinked prose) replay from the position after the prefix", () => {
    const withLine: Move[] = [
      mv({ ply: 0, san: "e4", uci: "e2e4", eval: { cp: 0, mate_in: null, before_fen: START },
           best_line: "e2e4 e7e5 g1f3 b8c6 f1b5" }),
      ...MOVES.slice(1, 3),
    ];
    const { refs } = annotateSanMoves("Après e5 Nf3 Nc6, les Blancs développent.", withLine);
    const rs = values(refs).map(([, r]) => r);
    expect(rs.map((r) => r.kind)).toEqual(["line", "line", "line"]);
    expect(rs.map((r) => r.ply)).toEqual([1, 2, 3]);
    expect(rs[0].beforeFen).toBe(AFTER_E4_NORM);
    expect(rs[0].afterFen).toBe(AFTER_E5_NORM);
    expect(rs[1].beforeFen).toBe(AFTER_E5_NORM);
    expect(rs[2].beforeFen).toBe(AFTER_NF3);
  });

  test("line steps past the quoted slice do not shadow a played move", () => {
    // game: 1.e4 e5 2.Nf3 Nc6 3.Bb5; the best line of 1.e4 continues with
    // Bb5 too, but the prose quotes the slice "e5 Nf3 Nc6" — the played Bb5
    // stays a game move, not a line step
    const moves: Move[] = [
      mv({ ply: 0, san: "e4", uci: "e2e4", eval: { cp: 0, mate_in: null, before_fen: START },
           best_line: "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4" }),
      ...MOVES.slice(1, 4), // e5 (ply 1), Nf3 (ply 2), Nc6 (ply 3)
      mv({ ply: 4, san: "Bb5", uci: "f1b5", from: "f1", to: "b5", piece: "b",
           eval: { cp: 0, mate_in: null, before_fen: AFTER_NC6 } }),
    ];
    const { refs } = annotateSanMoves("Après e5 Nf3 Nc6, le Bb5 joué était bon.", moves);
    const rs = values(refs).map(([, r]) => r);
    expect(rs.map((r) => `${r.kind}:${r.san}:${r.ply}`)).toEqual([
      "line:e5:1", "line:Nf3:2", "line:Nc6:3", "game:Bb5:4",
    ]);
  });

  test("lineSequences skips an unparseable start position instead of throwing", () => {
    const map = lineSequences([{
      start: 0, end: 5, text: "x", url: "u", ply: 1, beforeFen: "not a fen",
      sourcePly: 0, ucis: ["e7e5"], sans: ["e5"],
    }]);
    expect(map.size).toBe(0);
  });
});
