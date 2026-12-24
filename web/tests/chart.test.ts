// Locks the eval-series graph math: white-POV conversion (black-to-move
// evals flip sign), mate saturation, carry-forward on missing evals, and
// the phase band runs.
import { expect, test } from "vitest";
import { evalSeries, KIND_COLOR, KIND_NAME, phaseBands } from "../src/components/viewer/chart.ts";
import { LABELS, type Label, type Move } from "../src/lib/api.ts";

function mv(over: {
  ply?: number; cp?: number | null; mate?: number | null; stm?: "w" | "b";
  phase?: "opening" | "middlegame" | "endgame";
} = {}) {
  const stm = over.stm ?? "w";
  const m = {
    ply: over.ply ?? 1,
    san: "e4",
    label: "good" as Label,
    phase: over.phase,
    eval: {
      cp: over.cp === undefined ? 25 : over.cp,
      mate_in: over.mate === undefined ? null : over.mate,
      before_fen: `8/8/8/8/8/8/8/8 ${stm} - - 0 1`,
    },
  };
  return m as unknown as Move;
}

test("white-to-move cp is white-POV, black-to-move cp flips sign", () => {
  const s = evalSeries([
    mv({ ply: 1, stm: "w", cp: 120 }),
    mv({ ply: 2, stm: "b", cp: 120 }),
    mv({ ply: 3, stm: "b", cp: -80 }),
  ]);
  expect(s.map((p) => p.cp)).toEqual([120, -120, 80]);
  expect(s.map((p) => [p.up, p.down])).toEqual([[120, 0], [0, -120], [80, 0]]);
});

test("mate saturates at ±3000 in white POV, sign follows mate_in and side", () => {
  const s = evalSeries([
    mv({ ply: 1, stm: "w", cp: null, mate: 3 }),
    mv({ ply: 2, stm: "w", cp: null, mate: -2 }),
    mv({ ply: 3, stm: "b", cp: null, mate: 2 }),
    mv({ ply: 4, stm: "b", cp: null, mate: -2 }),
  ]);
  expect(s.map((p) => p.cp)).toEqual([3000, -3000, -3000, 3000]);
});

test("missing eval carries the previous cp forward (starts at 0)", () => {
  const s = evalSeries([
    mv({ ply: 1, cp: null }),
    mv({ ply: 2, cp: 150 }),
    mv({ ply: 3, cp: null }),
    mv({ ply: 4, cp: null }),
  ]);
  expect(s.map((p) => p.cp)).toEqual([0, 150, 150, 150]);
});

test("series keeps ply, san, label and phase", () => {
  const s = evalSeries([mv({ ply: 7, cp: 10, phase: "endgame" })]);
  expect(s[0]).toMatchObject({
    ply: 7, cp: 10, san: "e4", label: "good", phase: "endgame",
    up: 10, down: 0,
  });
});

test("phaseBands merges contiguous runs and defaults missing phase to middlegame", () => {
  const s = evalSeries([
    mv({ ply: 1, phase: "opening" }),
    mv({ ply: 2, phase: "opening" }),
    mv({ ply: 3, phase: undefined }),
    mv({ ply: 4, phase: undefined }),
    mv({ ply: 5, phase: "endgame" }),
    mv({ ply: 6, phase: "middlegame" }),
  ]);
  expect(phaseBands(s)).toEqual([
    { phase: "opening", x1: 1, x2: 2 },
    { phase: "middlegame", x1: 3, x2: 4 },
    { phase: "endgame", x1: 5, x2: 5 },
    { phase: "middlegame", x1: 6, x2: 6 },
  ]);
  expect(phaseBands([])).toEqual([]);
});

test("moment kinds have both a color and a display name", () => {
  for (const k of ["blunder", "mistake", "missed_win", "brilliant"] as const) {
    expect(KIND_COLOR[k]).toMatch(/^#[0-9a-f]{6}$/i);
    expect(KIND_NAME[k].length).toBeGreaterThan(0);
  }
});

test("moment kinds pin exact colors and names; shared labels match the badge palette", () => {
  expect(KIND_COLOR).toEqual({
    blunder: "#c0392b",
    mistake: "#e8722c",
    missed_win: "#d8b91c",
    brilliant: "#149fbf",
  });
  expect(KIND_NAME).toEqual({
    blunder: "Blunder",
    mistake: "Mistake",
    missed_win: "Missed win",
    brilliant: "Brilliant",
  });
  // Chart moments and label badges describe the same events, so the shared
  // kinds must use the exact same hex as LABELS.<label>.bg.
  expect(KIND_COLOR.blunder).toBe(LABELS.blunder.bg);
  expect(KIND_COLOR.mistake).toBe(LABELS.mistake.bg);
  expect(KIND_COLOR.brilliant).toBe(LABELS.brilliant.bg);
});
