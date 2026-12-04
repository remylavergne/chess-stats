import { Chess } from "chess.js";
import type { Analysis } from "./api";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const RESULT: Record<string, string> = {
  white: "1-0", black: "0-1", draw: "1/2-1/2",
};

function wrap(tokens: string[], width = 76): string {
  const lines: string[] = [];
  let line = "";
  for (const t of tokens) {
    if (line.length + t.length + 1 > width) { lines.push(line); line = t; }
    else line = line ? `${line} ${t}` : t;
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

/** PGN move tokens for a sequence of moves starting at `fen` at global ply
 * `ply0` (0-based: ply 0 = the game's first move). Standard numbering: "N."
 * before every White move; a Black-to-move start gets "N..." before the first
 * move. Fullmove counter comes from the FEN when present, else from ply0
 * (stored position FENs omit the counters). */
function sanTokens(sans: { ply: number; san: string }[], fen: string, ply0 = 0): string[] {
  const fields = fen.split(" ");
  const whiteFirst = fields[1] !== "b";
  const fullmove = parseInt(fields[5], 10) || Math.floor(ply0 / 2) + 1;
  const out: string[] = [];
  for (const m of sans) {
    const whiteMove = (m.ply % 2 === 0) === whiteFirst;
    const moveNo = fullmove + (whiteFirst ? Math.floor(m.ply / 2) : Math.ceil(m.ply / 2));
    if (whiteMove) out.push(`${moveNo}.`);
    else if (!out.length) out.push(`${moveNo}...`);
    out.push(m.san);
  }
  return out;
}

/** full game PGN (lichess /paste import); SANs validated by replaying. */
export function gamePgn(a: Analysis): string {
  const c = new Chess(a.start_fen);
  const played: { ply: number; san: string }[] = [];
  for (const m of a.moves) {
    try { c.move(m.san); } catch { break; }
    played.push({ ply: m.ply, san: m.san });
  }
  const head = [
    `[Event "ChessStats game ${a.game_id}"]`,
    `[White "${a.players.white?.name ?? "White"}"]`,
    `[Black "${a.players.black?.name ?? "Black"}"]`,
    `[Result "${RESULT[a.result ?? ""] ?? "*"}"]`,
  ];
  if (a.start_fen !== START_FEN) {
    head.splice(3, 0, `[SetUp "1"]`, `[FEN "${a.start_fen}"]`);
  }
  return `${head.join("\n")}\n\n${wrap(sanTokens(played, a.start_fen))} ${RESULT[a.result ?? ""] ?? "*"}\n`;
}

/**
 * Drill PGN for one moment: position BEFORE the moment's move, continuation =
 * the engine line (FEN header + moves; imports fine through lichess /paste).
 * null when the engine line can't be replayed from the position.
 * The position is imported EXACTLY as played — lichess's puzzle mode orients
 * the board to the side to move on its own, so no color-swap is needed (and
 * the old rank-mirror turned the game into a mirrored board with swapped
 * piece colors).
 */
export function momentPuzzlePgn(beforeFen: string, bestLineUci: string | null, ply: number,
  players?: Analysis["players"]): string | null {
  if (!bestLineUci) return null;
  const fen = beforeFen;
  const c = new Chess(fen);
  const sans: { ply: number; san: string }[] = [];
  for (const tok of bestLineUci.split(" ").slice(0, 4)) {
    if (tok.length < 4) break;
    try {
      const mv = c.move({
        from: tok.slice(0, 2), to: tok.slice(2, 4),
        promotion: tok.length > 4 ? tok[4] : undefined,
      });
      sans.push({ ply: sans.length, san: mv.san });
    } catch { break; }
  }
  if (!sans.length) return null;
  return [
    `[Event "ChessStats drill"]`,
    `[White "${players?.white?.name ?? "White"}"]`,
    `[Black "${players?.black?.name ?? "Black"}"]`,
    `[SetUp "1"]`,
    `[FEN "${fen}"]`,
    `[Result "*"]`,
    "",
    `${wrap(sanTokens(sans, fen, ply))} *`,
    "",
  ].join("\n");
}
