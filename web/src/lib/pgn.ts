import { Chess } from "chess.js";
import type { Analysis } from "./api";

/** chess.com/lichess PGN tag: bullet/blitz/rapid/classical + base+incr. */
function timeControl(a: Analysis): string | null {
  if (!a.time_class) return null;
  const tc = a.time_control ?? "";
  const m = /^(\d+)(?:\+(\d+))?$/.exec(tc);
  if (m) return `${a.time_class}+${(+m[1] / 60).toFixed(0)}+${m[2] ?? 0}`;
  // daily games carry the raw moves/period form (chess.com "1/259200")
  if (/^\d+\/\d+$/.test(tc)) return tc;
  return a.time_class;
}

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

/** full game PGN (lichess /paste import + the game-page export); SANs
 * validated by replaying. */
export function gamePgn(a: Analysis): string {
  const c = new Chess(a.start_fen);
  const played: { ply: number; san: string }[] = [];
  for (const m of a.moves) {
    try { c.move(m.san); } catch { break; }
    played.push({ ply: m.ply, san: m.san });
  }
  const head = [
    `[Event "ChessStats game ${a.game_id}"]`,
    `[Site "${a.url ?? (a.source === "lichess" ? "lichess.org" : "chess.com")}"]`,
  ];
  if (a.start_utc) {
    const d = new Date(a.start_utc);
    head.push(`[UTCDate "${d.toISOString().slice(0, 10)}"]`,
              `[UTCTime "${d.toISOString().slice(11, 19)}"]`);
  }
  const tc = timeControl(a);
  if (tc) head.push(`[TimeControl "${tc}"]`);
  if (a.rated != null) head.push(`[Round "${a.rated ? "rated" : "casual"}"]`);
  head.push(`[White "${a.players.white?.name ?? "White"}"]`,
            `[Black "${a.players.black?.name ?? "Black"}"]`);
  const result = RESULT[a.result ?? ""] ?? "*";
  head.push(`[Result "${result}"]`);
  if (a.opening?.eco && a.opening?.name) {
    head.push(`[ECO "${a.opening.eco}"]`, `[Opening "${a.opening.name}"]`);
  }
  if (a.start_fen !== START_FEN) {
    head.push(`[SetUp "1"]`, `[FEN "${a.start_fen}"]`);
  }
  return `${head.join("\n")}\n\n${wrap(sanTokens(played, a.start_fen))} ${result}\n`;
}

/**
 * Drill PGN for one moment: position BEFORE the moment's move, continuation =
 * the engine line (FEN header + moves; imports fine through lichess /paste).
 * null when the engine line can't be replayed from the position.
 * The position and the line are exported EXACTLY as played — true colors,
 * true squares. lichess draws an imported game with White at the bottom no
 * matter who is to move (it has no orientation setting for imports): when
 * the account plays Black, pressing space (or the ⟲ button) on lichess
 * flips the board to the account's side. The position itself is never
 * touched (the old color-mirror made pieces change color — a bug, not a
 * orientation trick).
 */
export function momentPuzzlePgn(beforeFen: string, bestLineUci: string | null, ply: number,
  players?: Analysis["players"]): string | null {
  if (!bestLineUci) return null;
  const fen = beforeFen;
  const line = bestLineUci;
  const c = new Chess(fen);
  const sans: { ply: number; san: string }[] = [];
  for (const tok of line.split(" ").slice(0, 4)) {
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
