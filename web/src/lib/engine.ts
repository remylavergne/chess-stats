import { Chess } from "chess.js";

/** Engine best lines arrive as UCI tokens ('d8f6 d1d2 …'); the board card
 * shows them as readable SAN. Replays at most `max` tokens from `fen` and
 * stops at the first illegal/unknown token (stored lines can outrun the
 * position the eval was taken on). Returns [] when there is no line. */
export function engineLineSan(fen: string, line: string | null, max = 4): string[] {
  if (!line) return [];
  let c: Chess;
  try {
    c = new Chess(fen);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const tok of line.trim().split(/\s+/)) {
    if (out.length >= max || tok.length < 4) break;
    try {
      out.push(c.move({
        from: tok.slice(0, 2),
        to: tok.slice(2, 4),
        promotion: tok.length > 4 ? tok[4] : undefined,
      }).san);
    } catch {
      break;
    }
  }
  return out;
}
