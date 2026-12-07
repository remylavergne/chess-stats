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

/** Vertical mirror of a FEN (flip the rank order + swap piece colors): an
 * equivalent position where the mover/owner side plays White. Castling and
 * en-passant squares swap sides with it. */
function mirrorFen(fen: string): string | null {
  const f = fen.split(" ");
  if (f.length < 4) return null;
  const rows = f[0].split("/").reverse().map((row) =>
    row.replace(/[a-z]/gi, (p) => (p === p.toLowerCase() ? p.toUpperCase() : p.toLowerCase())));
  const side = f[1] === "w" ? "b" : "b" === f[1] ? "w" : f[1];
  const has = (c: string) => f[2].includes(c);
  const castle = has("q") || has("k") || has("Q") || has("K")
    ? [has("q") ? "K" : "", has("k") ? "Q" : "", has("Q") ? "k" : "", has("K") ? "q" : ""].join("")
    : "-";
  const ep = f[3] === "-" ? "-" : `${f[3][0]}${9 - parseInt(f[3][1], 10)}`;
  return [rows.join("/"), side, castle, ep, f[4] ?? "1", f[5] ?? "1"].join(" ");
}

/** same mirror applied to a UCI move line: files stay, ranks reflect (r → 9-r) */
function mirrorUciLine(line: string): string {
  return line.split(/\s+/).map((t) => t.replace(/[1-8]/g, (r) => String(9 - Number(r)))).join(" ");
}

/**
 * Drill PGN for one moment: position BEFORE the moment's move, continuation =
 * the engine line (FEN header + moves; imports fine through lichess /paste).
 * null when the engine line can't be replayed from the position.
 * lichess /paste (the cc2l handoff) imports a game, and a game board always
 * shows White at the bottom — so for a black-owned account (`mirror`) the
 * whole puzzle is color-mirrored: the position is equivalent, the engine line
 * maps to it exactly, and the account's pieces always land at the bottom.
 * (The old bug was a rank-mirror WITHOUT the color swap — a mirrored board
 * with swapped pieces; this one is a true color flip of the position.)
 */
export function momentPuzzlePgn(beforeFen: string, bestLineUci: string | null, ply: number,
  players?: Analysis["players"], mirror = false): string | null {
  if (!bestLineUci) return null;
  const fen = mirror ? mirrorFen(beforeFen) : beforeFen;
  if (!fen) return null;
  const line = mirror ? mirrorUciLine(bestLineUci) : bestLineUci;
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
