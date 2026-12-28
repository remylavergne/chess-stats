import { Chess } from "chess.js";
import type { Analysis, Move } from "./api";
import { findEngineLines, type EngineLineMatch } from "./chessLines";

/** A single SAN move mention in coach prose, resolved to something the game
 * page can preview on hover:
 * - `game`: a move actually played in this game (actual ply, full Move);
 * - `line`: a step of an engine line quoted in the same text (position
 *   computed with chess.js from the move's `before_fen` + `best_line`);
 * - `plan`: a hypothetical move (Kc1, Kb1, Td1…) that exists in neither — it
 *   is previewed on the anchor position (the position after the last
 *   resolved move before it), never on an invented board, with its
 *   destination square highlighted. */
export interface MoveRef {
  kind: "game" | "line" | "plan";
  /** SAN (English) for game/line; the token as written for a plan */
  san: string;
  /** FEN before the move (plan: position after the anchor move) */
  beforeFen: string;
  /** FEN after the move (plan: null) */
  afterFen: string | null;
  /** ply in the game's numbering (plan: null) */
  ply: number | null;
  from: string | null;
  to: string | null;
  /** plan only: SAN of the anchor move (e.g. "Kxd1") */
  anchorLabel?: string;
}

const FR_FROM_EN: Record<string, string> = { K: "R", Q: "D", R: "T", B: "F", N: "C" };

/** English SAN → French algebraic notation (R roi, D dame, T tour, F fou,
 * C cavalier), including promotion pieces; pawn/castling SAN unchanged. */
function frenchSan(san: string): string {
  return san
    .replace(/^[KQRBN]/, (c) => FR_FROM_EN[c] ?? c)
    .replace(/=([QRBN])/g, (_, c: string) => "=" + (FR_FROM_EN[c] ?? c));
}

const HAS_PIECE = /^[KQRBNTDCF]/;

/** destination square of a SAN token ("Kc1" → "c1", "exd5+" → "d5"); null for
 * castling or unparseable tokens */
function destination(token: string): string | null {
  const clean = token.replace(/[!?]+$/, "").replace(/[+#]+$/, "");
  if (/^[O0]-[O0]/.test(clean)) return null;
  const m = /([a-h][1-8])(?:=[QRBNTDCF])?$/.exec(clean);
  return m ? m[1] : null;
}

const SAN_TOKEN = new RegExp(
  [
    "[O0]-[O0](?:-[O0])?[+#]?[!?]{0,2}",
    "[KQRBNTDCF][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBNTDCF])?[+#]?[!?]{0,2}",
    "(?:[a-h]x)?[a-h][1-8](?:=[QRBNTDCF])?[+#]?[!?]{0,2}",
  ].join("|"),
  "g",
);

function protectedRanges(md: string): [number, number][] {
  const out: [number, number][] = [];
  for (const re of [/`[^`]+`/g, /\[[^\]]+\]\([^)]+\)/g]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(md))) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** Rewrite SAN move mentions in the prose as `[token](move:<n>)` links and
 * return the url → MoveRef map the markdown renderer resolves them with.
 * Skips code spans and existing markdown links (engine-line links already
 * carry their own hover preview). Only tokens that resolve to a stored
 * position (game move / quoted engine line) or that look like a piece move
 * anchored on a previously resolved position become links; bare squares
 * ("le roi sur b1") and unknown words stay plain text. */
export function annotateSanMoves(md: string, moves: Move[],
                                players?: Analysis["players"]): { md: string; refs: Map<string, MoveRef> } {
  const candidates = new Map<string, MoveRef[]>();
  const push = (ref: MoveRef) => {
    for (const v of new Set([ref.san, frenchSan(ref.san)])) {
      const arr = candidates.get(v) ?? [];
      if (!arr.some((r) => r.kind === ref.kind && r.ply === ref.ply && r.beforeFen === ref.beforeFen))
        arr.push(ref);
      candidates.set(v, arr);
    }
  };

  // 1) engine lines quoted in this very text: replay them with chess.js to
  //    know every step's exact position, from the mistake's own position up
  //    to the end of the quoted slice (a quote of the move alone or of its
  //    continuation both resolve; steps past the quote stay unregistered so
  //    they never shadow a played move with the same SAN)
  for (const hit of findEngineLines(md, moves, players)) {
    const src = moves.find((m) => m.ply === hit.sourcePly);
    if (!src?.best_line || !src.eval?.before_fen) continue;
    let chess: Chess;
    try { chess = new Chess(src.eval.before_fen); } catch { continue; }
    const ucis = src.best_line.split(" ").filter(Boolean);
    const end = (hit.ply - hit.sourcePly) + hit.ucis.length;
    for (let i = 0; i < Math.min(ucis.length, end); i++) {
      const beforeFen = chess.fen();
      let mv;
      try { mv = chess.move(ucis[i]); } catch { break; }
      push({
        kind: "line", san: mv.san, beforeFen, afterFen: chess.fen(),
        ply: hit.sourcePly + i, from: mv.from, to: mv.to,
      });
    }
  }

  // 2) moves actually played in the game
  moves.forEach((m, idx) => {
    if (!m.eval?.before_fen) return;
    let afterFen: string | null = moves[idx + 1]?.eval?.before_fen ?? null;
    if (!afterFen) {
      try {
        const c = new Chess(m.eval.before_fen);
        c.move(m.uci);
        afterFen = c.fen();
      } catch { afterFen = null; }
    }
    push({
      kind: "game", san: m.san, beforeFen: m.eval.before_fen, afterFen,
      ply: m.ply, from: m.from, to: m.to,
    });
  });

  // one spelling can be two different moves across notations ("Rc1" is the
  // English rook and the French king): leave ambiguous spellings plain
  for (const [k, arr] of [...candidates]) {
    if (new Set(arr.map((r) => r.san)).size > 1) candidates.delete(k);
  }

  const ranges = protectedRanges(md);
  const cursor = new Map<string, number>();
  const refs = new Map<string, MoveRef>();
  let anchor: MoveRef | null = null;
  let out = "";
  let last = 0;
  let idx = 0;
  SAN_TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SAN_TOKEN.exec(md))) {
    const tok = m[0];
    const start = m.index;
    const end = start + tok.length;
    if (start > 0 && /[A-Za-z0-9]/.test(md[start - 1])) continue;
    if (end < md.length && /[A-Za-z0-9]/.test(md[end])) continue;
    if (ranges.some(([s, e]) => start < e && s < end)) continue;

    const key = tok.replace(/[!?]+$/, "").replace(/0/g, "O");
    const arr = candidates.get(key);
    let ref: MoveRef | null = null;
    if (arr && arr.length) {
      const n = cursor.get(key) ?? 0;
      cursor.set(key, n + 1);
      ref = arr[Math.min(n, arr.length - 1)];
      anchor = ref;
    } else if (anchor?.afterFen && (HAS_PIECE.test(key) || key.includes("x") || key.includes("="))) {
      // hypothetical plan move: anchor on the real position after the last
      // resolved move (never invent a position); bare squares stay plain
      ref = {
        kind: "plan", san: key, beforeFen: anchor.afterFen, afterFen: null,
        ply: null, from: null, to: destination(key), anchorLabel: anchor.san,
      };
    }
    if (!ref) continue;
    const id = `move:${idx++}`;
    refs.set(id, ref);
    out += md.slice(last, start) + `[${tok}](${id})`;
    last = end;
  }
  if (!last) return { md, refs };
  out += md.slice(last);
  return { md: out, refs };
}

/** Replay every quoted engine-line link into the full ordered list of its
 * steps (position before/after each move, SAN, ply, from/to). Used by the
 * markdown renderer for the hover preview (first step = the line's starting
 * position) and by the animated line player (the whole sequence, looping).
 * Works for a quoted prefix and for a quoted continuation after an unquoted
 * part of the best line — positions come from replaying the line, never from
 * looking a game ply up. */
export function lineSequences(hits: EngineLineMatch[]): Map<string, MoveRef[]> {
  const out = new Map<string, MoveRef[]>();
  for (const hit of hits) {
    let chess: Chess;
    try { chess = new Chess(hit.beforeFen); } catch { continue; }
    const steps: MoveRef[] = [];
    for (let i = 0; i < hit.ucis.length; i++) {
      const beforeFen = chess.fen();
      let mv;
      try { mv = chess.move(hit.ucis[i]); } catch { break; }
      steps.push({
        kind: "line", san: mv.san, beforeFen, afterFen: chess.fen(),
        ply: hit.ply + i, from: mv.from, to: mv.to,
      });
    }
    if (steps.length) out.set(hit.url, steps);
  }
  return out;
}
