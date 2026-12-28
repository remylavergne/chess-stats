import { useEffect, useRef } from "react";
import { Chessground } from "chessground";
import type { Api } from "chessground/api";
import type { Config } from "chessground/config";
import type { Key } from "chessground/types";
import type { DrawShape } from "chessground/draw";
import "chessground/assets/chessground.base.css";
import "chessground/assets/chessground.brown.css";
import "chessground/assets/chessground.cburnett.css";

/** Names registered in drawable.brushes below — chessground resolves
 * d.brushes[name] and a hex here crashes syncDefs mid-redraw. */
export type BrushName =
  | "green" | "red" | "blue" | "yellow"
  | "blunder" | "mistake" | "inaccuracy" | "dubious"
  | "good" | "excellent" | "best" | "brilliant" | "suggestion";

export interface MarkedMove {
  from: Key; to: Key; color: BrushName;   // played move, label color
  bestFrom?: Key; bestTo?: Key;           // engine suggestion, translucent green
}

/** Chessground board (view-only): one position + arrow marks. With onMove +
 * dests it becomes interactive: only moves present in dests are draggable
 * (chessground free:true would allow illegal drags that the replay layer
 * silently rejects — confusing dead drops). */
export function Board({ fen, orientation, marks, onMove, dests, interactive = true, sync = 0, movableColor, lastMove, hideCoords = false, planSquare = null }: {
  fen: string;
  orientation: "white" | "black";
  marks: MarkedMove | null;
  onMove?: (from: Key, to: Key) => void;
  dests?: Map<Key, Key[]>;
  interactive?: boolean;
  sync?: number;   // bump to force a full board re-sync (e.g. after a failed POST)
  movableColor?: "white" | "black";  // only these pieces can be lifted
  /** highlight a single destination square (hover preview of a hypothetical
   * plan move — the board stays the real anchor position) */
  planSquare?: Key | null;
  // tints these two squares (chessground's last-move highlight): used for
  // the OPPONENT's move that produced the position — the threat/cause the
  // decision is about. Omit the key to leave chessground's own highlight
  // (set on userMove) alone — its merge only touches lastMove when present.
  lastMove?: [Key, Key];
  /** thumbnails: hide the square coordinates (unreadable on a 64–96px board) */
  hideCoords?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const ground = useRef<Api | null>(null);
  const cb = useRef(onMove);
  cb.current = onMove;

  useEffect(() => {
    const el = ref.current!;
    // chessground deep-merges config: passing `movable: undefined` explicitly
    // wipes its defaults and crashes state.movable.* — omit the key instead.
    const cfg: Config = {
      fen, orientation,
      viewOnly: !onMove,
      ...(lastMove && { lastMove }),
      // default coords render OUTSIDE the board box (ranks left:-20px, files
      // bottom:-4px) and get clipped by the aspect-square wrapper; on-squares
      // coords anchor inside the edge squares so they align on every size
      coordinates: !hideCoords,
      coordinatesOnSquares: !hideCoords,
      events: {
        move: (from, to) => {
          // chessground ignores this return value and applies the move to
          // its own visual state; the replay's set({fen}) re-syncs it
          cb.current?.(from, to);
        },
      },
      highlight: { lastMove: true, check: true },
      drawable: {
        visible: true,
        brushes: {
          // DrawBrushes requires the four defaults; map them to the palette
          green:      { key: "green",      color: "#2f8f4e", opacity: 0.85, lineWidth: 3.5 },
          red:        { key: "red",        color: "#c0392b", opacity: 0.85, lineWidth: 3.5 },
          blue:       { key: "blue",       color: "#149fbf", opacity: 0.9,  lineWidth: 4 },
          yellow:     { key: "yellow",     color: "#d8b91c", opacity: 0.85, lineWidth: 3.5 },
          // chess.com label language (D-19 palette)
          blunder:    { key: "blunder",    color: "#c0392b", opacity: 0.85, lineWidth: 3.5 },
          mistake:    { key: "mistake",    color: "#e8722c", opacity: 0.85, lineWidth: 3.5 },
          inaccuracy: { key: "inaccuracy", color: "#e3c11c", opacity: 0.85, lineWidth: 3.5 },
          dubious:    { key: "dubious",    color: "#8f6f1f", opacity: 0.85, lineWidth: 3.5 },
          good:       { key: "good",       color: "#3f9d5a", opacity: 0.85, lineWidth: 3.5 },
          excellent:  { key: "excellent",  color: "#2f8f4e", opacity: 0.85, lineWidth: 3.5 },
          best:       { key: "best",       color: "#1f7a3d", opacity: 0.85, lineWidth: 3.5 },
          brilliant:  { key: "brilliant",  color: "#149fbf", opacity: 0.9,  lineWidth: 4 },
          suggestion: { key: "suggestion", color: "#2f8f4e", opacity: 0.35, lineWidth: 2.5 },
        },
      },
    };
    if (onMove) cfg.movable = { free: false, dests: dests ?? new Map(), showDests: true, ...(movableColor && { color: movableColor }) };
    ground.current = Chessground(el, cfg);
    return () => ground.current?.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One state sync, not three: chessground's userMove applies played moves to
  // its own state (turnColor flips, movable.dests -> undefined), so re-syncing
  // fen alone leaves the board on the wrong side to move with no legal drops
  // (dead drags after a failed attempt). `sync` bumps to force a re-sync even
  // when fen/dests are referentially unchanged.
  useEffect(() => {
    const cfg: Config = { fen, orientation, viewOnly: !onMove || !interactive };
    if (lastMove) cfg.lastMove = lastMove;
    if (onMove) {
      cfg.turnColor = fen.split(" ")[1] === "w" ? "white" : "black";
      // configure() overrides (not merges) movable.dests; dests change with
      // every replayed position (chess.js recomputes them)
      cfg.movable = { free: false, showDests: true, dests: dests ?? new Map(), ...(movableColor && { color: movableColor }) };
    }
    ground.current?.set(cfg);
  }, [fen, orientation, dests, interactive, onMove, sync, movableColor, lastMove]);

  useEffect(() => {
    const g = ground.current;
    if (!g) return;
    const shapes: DrawShape[] = [];
    if (marks) {
      if (marks.bestFrom && marks.bestTo &&
          `${marks.bestFrom}${marks.bestTo}` !== `${marks.from}${marks.to}`) {
        shapes.push({ orig: marks.bestFrom, dest: marks.bestTo, brush: "suggestion" });
      }
      shapes.push({ orig: marks.from, dest: marks.to, brush: marks.color });
    }
    if (planSquare) shapes.push({ orig: planSquare, brush: "suggestion" });
    g.setAutoShapes(shapes);
  }, [marks, planSquare]);

  // the `opp-move` class re-tints chessground's last-move highlight to red
  // (see index.css) — only while WE drive the highlight (opponent's setup
  // move); once it's the player's own move, the default yellow returns
  return <div ref={ref} className={"cg-wrap w-full aspect-square" + (lastMove ? " opp-move" : "")} />;
}
