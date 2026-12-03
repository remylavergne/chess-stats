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

/** color-swap a FEN: rank-mirror the board AND swap piece colors — the same
 * game from the other side (files preserved, kingside castling stays
 * kingside; turn, castle rights and the ep square flip with it). */
function flipFen(fen: string): string {
  const fields = fen.split(" ");
  const [board, turn, castle = "-", ep = "-"] = fields;
  const swapped = board.split("/").reverse().join("/")
    .replace(/[a-zA-Z]/g, (p) => p === p.toLowerCase() ? p.toUpperCase() : p.toLowerCase());
  // emit castle rights in canonical "KQkq" order (lichess/chess.js validate it)
  const cast = "KQkq".split("")
    .filter((c) => castle.includes(/[A-Z]/.test(c) ? c.toLowerCase() : c.toUpperCase()))
    .join("");
  // stored position FENs omit the half/full counters — keep them omitted, so
  // sanTokens falls back to ply-based numbering exactly like the unflipped path
  return [
    swapped,
    turn === "w" ? "b" : "w",
    cast || "-",
    ep === "-" ? "-" : `${ep[0]}${9 - Number(ep[1])}`,
    ...fields.slice(4),
  ].join(" ");
}

/** UCI token in the rank-mirrored position ('g8f6' -> 'g1f3'). */
const flipToken = (tok: string) =>
  tok.length >= 4 ? `${tok[0]}${9 - Number(tok[1])}${tok[2]}${9 - Number(tok[3])}${tok.slice(4)}` : tok;

/**
 * Drill PGN for one moment: position BEFORE the moment's move, continuation =
 * the engine line (FEN header + moves; imports fine through lichess /paste).
 * null when the engine line can't be replayed from the position.
 * lichess /paste always puts the PGN's White at the bottom, so when the
 * account played Black the whole puzzle is color-swapped (same game from the
 * other side) and the account's pieces import at the bottom as White.
 */
export function momentPuzzlePgn(beforeFen: string, bestLineUci: string | null, ply: number,
  players?: Analysis["players"], youColor?: "white" | "black" | null): string | null {
  if (!bestLineUci) return null;
  const flip = youColor === "black";
  const fen = flip ? flipFen(beforeFen) : beforeFen;
  const c = new Chess(fen);
  const sans: { ply: number; san: string }[] = [];
  for (const raw of bestLineUci.split(" ").slice(0, 4)) {
    const tok = flip ? flipToken(raw) : raw;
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
  const white = flip ? players?.black?.name : players?.white?.name;
  const black = flip ? players?.white?.name : players?.black?.name;
  return [
    `[Event "ChessStats drill"]`,
    `[White "${white ?? "White"}"]`,
    `[Black "${black ?? "Black"}"]`,
    `[SetUp "1"]`,
    `[FEN "${fen}"]`,
    `[Result "*"]`,
    "",
    `${wrap(sanTokens(sans, fen, ply))} *`,
    "",
  ].join("\n");
}
