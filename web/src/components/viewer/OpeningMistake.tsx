import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import type { Label, Move, OpeningCoachRepeat } from "@/lib/api";
import { PlyPeek } from "@/components/viewer/PlyPeek";

/** the side that made the repeated mistake (ply 0 = White's first move) */
export function repeatColor(r: { ply: number }): "white" | "black" {
  return r.ply % 2 === 0 ? "white" : "black";
}

/** arrows for a repeat position: the played mistake + the engine's move */
export function repeatMarks(r: OpeningCoachRepeat): MarkedMove | null {
  if (!r.before_fen) return null;
  const best = r.best_uci && r.best_uci.length >= 4
    ? [r.best_uci.slice(0, 2) as Key, r.best_uci.slice(2, 4) as Key]
    : null;
  return {
    from: r.from_sq as Key, to: r.to_sq as Key,
    color: (r.label ?? "mistake") as MarkedMove["color"],
    bestFrom: best?.[0], bestTo: best?.[1],
  };
}

/** Move-shaped adapter so the shared PlyPeek overlay can show a repeat error */
export function repeatToMove(r: OpeningCoachRepeat): Move {
  return {
    ply: r.ply, san: r.san, uci: `${r.from_sq}${r.to_sq}`,
    from: r.from_sq, to: r.to_sq, piece: "",
    clock_ms: r.clock_ms ?? null, is_capture: false, is_castle: false,
    promotion: null, label: (r.label ?? "mistake") as Label,
    eval: { cp: null, mate_in: null, before_fen: r.before_fen ?? "" },
    wc: { before: r.wc_before ?? 0, after: r.wc_after ?? 0,
          loss: r.wc_loss ?? r.avg_wc_loss },
    flags: { sac: false, only: false, found_at_depth: null },
    best_line: r.best_line ?? r.best_uci ?? null,
    explanation: [],
  };
}

/** Position overlay for a repeated opening error (shared by the dashboard
 * opening-coach table and the openings library). */
export function OpeningRepeatPeek({ repeat, onClose, onOpenGame }: {
  repeat: OpeningCoachRepeat;
  onClose: () => void;
  onOpenGame?: () => void;
}) {
  return (
    <PlyPeek move={repeatToMove(repeat)} ownerColor={repeatColor(repeat)}
             timeClass={repeat.time_class}
             players={undefined} sequence={repeat.sequence}
             onOpenGame={onOpenGame} onClose={onClose} />
  );
}

/** Small board thumbnail for a repeat error: played move in its label
 * colour, engine's best move as a green arrow. */
export function RepeatThumb({ repeat, className }: {
  repeat: OpeningCoachRepeat;
  className?: string;
}) {
  if (!repeat.before_fen) return null;
  return (
    <div className={className}>
      <Board fen={repeat.before_fen} orientation={repeatColor(repeat)}
             marks={repeatMarks(repeat)} hideCoords />
    </div>
  );
}
