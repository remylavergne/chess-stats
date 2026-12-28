import type { Analysis, Move } from "./api";
import { engineLineSan } from "./engine";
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
  /** the move whose engine best line was quoted */
  ply: number;
}

interface Line {
  ply: number;
  beforeFen: string;
  bestLine: string;
  sans: string[];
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

/** Find the engine lines the coach quotes literally in prose (e.g. "la
 * ligne Bxb4 Na2 Rxe3 Nxb4 Rxa3 Rxa3"): sequences of >= 3 SAN plies taken
 * from a move's stored `best_line`, matched against the analysis positions.
 * Longest match wins when two lines share a prefix; overlapping spans are
 * dropped. Each match carries a lichess.org/paste URL prefilled with that
 * position + line (same route as the drill button); bare position URL when
 * no legal move parses. */
export function findEngineLines(md: string, moves: Move[],
                                players?: Analysis["players"]): EngineLineMatch[] {
  const lines: Line[] = [];
  for (const m of moves) {
    if (!m.best_line || !m.eval?.before_fen) continue;
    const sans = engineLineSan(m.eval.before_fen, m.best_line, MAX_PLIES);
    if (sans.length >= MIN_PLIES)
      lines.push({ ply: m.ply, beforeFen: m.eval.before_fen,
                   bestLine: m.best_line, sans });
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
    for (let k = line.sans.length; k >= MIN_PLIES; k--) {
      const re = pattern(line.sans.slice(0, k));
      let m: RegExpExecArray | null;
      while ((m = re.exec(md))) {
        const start = m.index;
        const end = start + m[0].length;
        if ((start > 0 && isWord(md[start - 1]))
            || (end < md.length && isWord(md[end]))) continue;
        if (codeSpans.some((c) => start < c.end && c.start < end)) continue;
        const pgn = momentPuzzlePgn(line.beforeFen, line.bestLine, line.ply,
                                    players, k, "ChessStats engine line");
        const url = pgn
          ? `https://lichess.org/paste?pgn=${
              encodeURIComponent(pgn).replace(/[()]/g, (c) => c === "(" ? "%28" : "%29")}`
          : `https://lichess.org/analysis/standard/${line.beforeFen.replace(/ /g, "_")}`;
        found.push({ start, end, text: m[0], url, ply: line.ply });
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
