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
 * move. The FEN side is the side to move at `ply0`; White always opens the
 * game, so the start side follows from its parity. Fullmove counter comes
 * from the FEN when present, else is derived from the ply — a mid-game start
 * (ply0 > 0) keeps the full game's move numbers. */
function sanTokens(sans: { ply: number; san: string }[], fen: string, ply0 = 0): string[] {
  const fields = fen.split(" ");
  const whiteFirst = (fields[1] !== "b") === (ply0 % 2 === 0);
  // Black's moves live on odd plies in a White-first game, even plies in a
  // Black-to-move start; the printed number is 1 + (Black moves before the
  // ply), shifted so the FEN fullmove counter (when present) lands on ply0.
  const beta = whiteFirst ? 1 : 0;
  const fenFull = parseInt(fields[5], 10);
  const offset = Number.isNaN(fenFull) ? 1 : fenFull - Math.floor((ply0 + 1 - beta) / 2);
  const out: string[] = [];
  for (const m of sans) {
    const whiteMove = (m.ply % 2 === 0) === whiteFirst;
    const moveNo = offset + Math.floor((m.ply + 1 - beta) / 2);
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

/** Drill PGN: the moment's position plus the engine's best reply (up to 4
 * moves, SAN, the game's own numbering) with both players' names and
 * ratings, so lichess shows them on the board. Travels via lichess' native
 * `/paste?pgn=` prefill — the only move-carrying route without the
 * forbidden extension. lichess numbers From-Position replays from the FEN's
 * fullmove counter, so a 4-field position FEN gets the counter appended
 * from the ply. Returns null when no legal move parses — the caller falls
 * back to the bare position URL. */
export function momentPuzzlePgn(beforeFen: string, bestLineUci: string | null, ply: number,
  players?: Analysis["players"], maxMoves = 4,
  event = "ChessStats drill"): string | null {
  if (!bestLineUci) return null;
  const c = new Chess(beforeFen);
  const sans: { ply: number; san: string }[] = [];
  for (const tok of bestLineUci.trim().split(/\s+/).slice(0, maxMoves)) {
    if (tok.length < 4) break;
    try {
      const mv = c.move({
        from: tok.slice(0, 2), to: tok.slice(2, 4),
        promotion: tok.length > 4 ? tok[4] : undefined,
      });
      sans.push({ ply: ply + sans.length, san: mv.san });
    } catch { break; }
  }
  if (!sans.length) return null;
  const fields = beforeFen.split(" ");
  const tag = fields.length < 6 ? `${beforeFen} 0 ${Math.floor(ply / 2) + 1}` : beforeFen;
  const head = [`[Event "${event}"]`,
    `[White "${players?.white?.name ?? "White"}"]`,
    `[Black "${players?.black?.name ?? "Black"}"]`];
  if (players?.white?.rating != null) head.push(`[WhiteElo "${players.white.rating}"]`);
  if (players?.black?.rating != null) head.push(`[BlackElo "${players.black.rating}"]`);
  head.push(`[SetUp "1"]`, `[FEN "${tag}"]`, `[Result "*"]`);
  return [...head, "", `${wrap(sanTokens(sans, beforeFen, ply))} *`, ""].join("\n");
}

/** Continuation PGN: the moment's position plus the moves actually played
 * from there to the end of the game — real SAN, the game's own numbering,
 * the real result — with both players' names and ratings. The "what really
 * happened after the mistake" counterpart to the drill's engine best line;
 * same /paste?pgn= route. Returns null when there is no move to replay. */
export function momentContinuationPgn(beforeFen: string, moves: { ply: number; san: string }[],
  result: string | null, players?: Analysis["players"]): string | null {
  if (!moves.length) return null;
  const fields = beforeFen.split(" ");
  const tag = fields.length < 6 ? `${beforeFen} 0 ${Math.floor(moves[0].ply / 2) + 1}` : beforeFen;
  const head = [`[Event "ChessStats game from moment"]`,
    `[White "${players?.white?.name ?? "White"}"]`,
    `[Black "${players?.black?.name ?? "Black"}"]`];
  if (players?.white?.rating != null) head.push(`[WhiteElo "${players.white.rating}"]`);
  if (players?.black?.rating != null) head.push(`[BlackElo "${players.black.rating}"]`);
  const resultTok = RESULT[result ?? ""] ?? "*";
  head.push(`[SetUp "1"]`, `[FEN "${tag}"]`, `[Result "${resultTok}"]`);
  return [...head, "", `${wrap(sanTokens(moves, beforeFen, moves[0].ply))} ${resultTok}`, ""].join("\n");
}
