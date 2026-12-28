import { Chess } from "chess.js";
import type { Analysis, Move } from "./api";
import { momentPuzzlePgn } from "./pgn";

/** A quoted engine line must have at least this many SAN plies to be linked
 * (3 avoids matching the odd 1-2 move fragment that is just prose) and we
 * read at most 8 from the stored best line. */
const MIN_PLIES = 3;
const MAX_PLIES = 8;

export interface EngineLineMatch {
  start: number;
  end: number;
  /** exact source text matched (SAN, optionally with move numbers) */
  text: string;
  /** lichess.org/paste prefilled with position + line (or bare position) */
  url: string;
  /** game ply of the FIRST quoted move: its before-position is the hover
   * preview and the paste PGN's starting position */
  ply: number;
  /** full FEN before the first quoted move (after replaying any unquoted
   * prefix of the best line) */
  beforeFen: string;
  /** ply of the move whose stored best line contains the quoted slice */
  sourcePly: number;
  /** UCI moves of the quoted slice (aligned with `sans`) */
  ucis: string[];
  /** SAN moves of the quoted slice */
  sans: string[];
}

interface Line {
  ply: number;
  beforeFen: string;
  ucis: string[];
  sans: string[];
  /** fens[i] = position before move i (fens[0] = normalised beforeFen) */
  fens: string[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Match `sans` in order, separated by spaces/tabs, tolerating optional
 * move numbers ("12... ") before any ply. Never crosses a newline. */
function pattern(sans: string[]): RegExp {
  const body = sans.map((s, i) =>
    (i === 0 ? "(?:\\d+\\.{1,3}[ \\t]*)?" : "[ \\t]+(?:\\d+\\.{1,3}[ \\t]*)?")
    + esc(s)).join("");
  return new RegExp(body, "g");
}

const isWord = (ch: string) => /[A-Za-z0-9]/.test(ch);

/** Replay a stored best line (UCI) from the move's before-FEN, keeping SAN,
 * UCI and the position before each move so a quoted slice (e.g. the
 * continuation after the engine's first move) starts at the right FEN. */
function replayLine(ply: number, beforeFen: string, bestLine: string): Line | null {
  let chess: Chess;
  try {
    chess = new Chess(beforeFen);
  } catch {
    return null;
  }
  const ucis: string[] = [];
  const sans: string[] = [];
  const fens: string[] = [chess.fen()];
  for (const tok of bestLine.trim().split(/\s+/)) {
    if (ucis.length >= MAX_PLIES || tok.length < 4) break;
    try {
      const mv = chess.move({
        from: tok.slice(0, 2), to: tok.slice(2, 4),
        promotion: tok.length > 4 ? tok[4] : undefined,
      });
      ucis.push(tok);
      sans.push(mv.san);
      fens.push(chess.fen());
    } catch {
      break;
    }
  }
  if (sans.length < MIN_PLIES) return null;
  return { ply, beforeFen, ucis, sans, fens };
}

/** FEN tag for the paste PGN at slice start `i`: the raw before-FEN for the
 * line's prefix (a 4-field position FEN keeps the move counter appended from
 * the ply, as before); for a continuation, the replayed FEN, stripped back to
 * 4 fields when the source FEN had none so `momentPuzzlePgn` numbers it from
 * the slice's start ply. */
function sliceFen(line: Line, i: number): string {
  if (i === 0) return line.beforeFen;
  const fen = line.fens[i];
  return line.beforeFen.split(" ").length < 6
    ? fen.split(" ").slice(0, 4).join(" ")
    : fen;
}

/** Find the engine lines the coach quotes literally in prose (e.g. "la
 * ligne Bxb4 Na2 Rxe3 Nxb4 Rxa3 Rxa3"): contiguous sequences of >= 3 SAN
 * plies taken from a move's stored `best_line` (the prefix or any later
 * slice — the coach often quotes the best move in one sentence and its
 * continuation in the next), matched against the analysis positions.
 * Longest match wins when two lines share a prefix; overlapping spans are
 * dropped. Each match carries a lichess.org/paste URL prefilled with the
 * position before its first move + the quoted moves (same route as the
 * drill button); bare position URL when no legal move parses. */
export function findEngineLines(md: string, moves: Move[],
                                players?: Analysis["players"]): EngineLineMatch[] {
  const lines: Line[] = [];
  for (const m of moves) {
    if (!m.best_line || !m.eval?.before_fen) continue;
    const line = replayLine(m.ply, m.eval.before_fen, m.best_line);
    if (line) lines.push(line);
  }
  // inside backtick code spans the markdown renderer prints code, never a
  // link — skip those so the replacement does not leak "[…](…)" as text
  const codeSpans: { start: number; end: number }[] = [];
  for (const cm of md.matchAll(/`[^`]+`/g)) {
    const cs = cm.index ?? 0;
    codeSpans.push({ start: cs, end: cs + cm[0].length });
  }
  const found: EngineLineMatch[] = [];
  for (const line of lines) {
    for (let i = 0; i + MIN_PLIES <= line.sans.length; i++) {
      // the first SAN of the slice must appear in the prose at all
      if (!md.includes(line.sans[i])) continue;
      for (let k = Math.min(MAX_PLIES, line.sans.length - i); k >= MIN_PLIES; k--) {
        const re = pattern(line.sans.slice(i, i + k));
        let m: RegExpExecArray | null;
        while ((m = re.exec(md))) {
          const start = m.index;
          const end = start + m[0].length;
          if ((start > 0 && isWord(md[start - 1]))
              || (end < md.length && isWord(md[end]))) continue;
          if (codeSpans.some((c) => start < c.end && c.start < end)) continue;
          const ucis = line.ucis.slice(i, i + k);
          const beforeFen = line.fens[i];
          const startPly = line.ply + i;
          const pgn = momentPuzzlePgn(sliceFen(line, i), ucis.join(" "), startPly,
                                      players, k, "ChessStats engine line");
          const url = pgn
            ? `https://lichess.org/paste?pgn=${
                encodeURIComponent(pgn).replace(/[()]/g, (c) => c === "(" ? "%28" : "%29")}`
            : `https://lichess.org/analysis/standard/${beforeFen.replace(/ /g, "_")}`;
          found.push({ start, end, text: m[0], url, ply: startPly, beforeFen,
                       sourcePly: line.ply, ucis, sans: line.sans.slice(i, i + k) });
        }
      }
    }
  }
  found.sort((a, b) => (a.start - b.start) || (b.end - b.start) - (a.end - a.start));
  const out: EngineLineMatch[] = [];
  for (const f of found) {
    if (out.some((o) => f.start < o.end && o.start < f.end)) continue;
    out.push(f);
  }
  return out;
}

/** Rewrite markdown prose so every quoted engine line becomes a markdown
 * link to lichess.org (position + line). Leaves text untouched otherwise. */
export function linkEngineLines(md: string, moves: Move[],
                                players?: Analysis["players"]): string {
  const hits = findEngineLines(md, moves, players);
  if (!hits.length) return md;
  let out = "";
  let at = 0;
  for (const h of hits) {
    out += md.slice(at, h.start) + `[${h.text}](${h.url})`;
    at = h.end;
  }
  return out + md.slice(at);
}
