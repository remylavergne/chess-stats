import type { Label, Move, MomentKind } from "@/lib/api";

export interface SeriesPoint {
  ply: number; cp: number;
  /** lichess-style fill: cp clamped to each side of the zero line */
  up: number; down: number;
  san: string; label: Label;
  phase?: "opening" | "middlegame" | "endgame";
}

/** white-POV eval for the graph: mate -> ±3000, missing -> carry previous */
export function evalSeries(moves: Move[]): SeriesPoint[] {
  let carry = 0;
  return moves.map((m) => {
    const stmWhite = m.eval.before_fen.split(" ")[1] === "w";
    let cp: number;
    if (m.eval.cp != null) cp = stmWhite ? m.eval.cp : -m.eval.cp;
    else if (m.eval.mate_in != null) cp = (m.eval.mate_in > 0 ? 3000 : -3000) * (stmWhite ? 1 : -1);
    else cp = carry;
    carry = cp;
    return {
      ply: m.ply, cp, up: Math.max(0, cp), down: Math.min(0, cp),
      san: m.san, label: m.label, phase: m.phase,
    };
  });
}

/** contiguous phase runs for the chart background bands */
export function phaseBands(series: SeriesPoint[]): { phase: string; x1: number; x2: number }[] {
  const out: { phase: string; x1: number; x2: number }[] = [];
  for (const p of series) {
    const ph = p.phase ?? "middlegame";
    const last = out[out.length - 1];
    if (last && last.phase === ph) last.x2 = p.ply;
    else out.push({ phase: ph, x1: p.ply, x2: p.ply });
  }
  return out;
}

export const KIND_COLOR: Record<MomentKind, string> = {
  blunder: "#c0392b",
  mistake: "#e8722c",
  missed_win: "#d8b91c",
  brilliant: "#149fbf",
};

export const KIND_NAME: Record<MomentKind, string> = {
  blunder: "Blunder",
  mistake: "Mistake",
  missed_win: "Missed win",
  brilliant: "Brilliant",
};
