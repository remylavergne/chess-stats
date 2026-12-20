import { useEffect } from "react";
import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import { LABELS, clockText, type Analysis, type Move } from "@/lib/api";
import { engineLineSan } from "@/lib/engine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { moveNo } from "@/components/viewer/bits";
import { registerFr, useT } from "@/lib/i18n";
import { X } from "lucide-react";

// panel-local FR entries (shared keys live in GamePage/MomentCard)
registerFr({
  "Position at ply {ply}": "Position au coup {ply}",
  "show this position": "voir cette position",
  "Show on chart": "Voir sur le graphe",
  "engine preferred:": "le moteur préférait :",
});

/** first square pair of a UCI token ('e2e4' -> [from,to]) */
function uciSq(line: string | null): [Key, Key] | null {
  const tok = line?.split(" ")[0];
  if (!tok || tok.length < 4) return null;
  return [tok.slice(0, 2) as Key, tok.slice(2, 4) as Key];
}

/** Overlay shown when a "ply N" reference in the coach prose is clicked:
 * the position before that move (board + played move + engine best arrow),
 * the engine's line, and links to see it on the chart or on Lichess. */
export function PlyPeek({ move, ownerColor, players, onClose, onShowOnChart }: {
  move: Move;
  ownerColor: "white" | "black" | null;
  players: Analysis["players"] | undefined;
  onClose: () => void;
  onShowOnChart: (ply: number) => void;
}) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const mover: "white" | "black" = move.ply % 2 === 0 ? "white" : "black";
  // same orientation rule as the moment cards: the account's side at the bottom
  const view: "white" | "black" = ownerColor ?? mover;
  const best = uciSq(move.best_line);
  const marks: MarkedMove = {
    from: move.from as Key, to: move.to as Key, color: move.label,
    bestFrom: best?.[0], bestTo: best?.[1],
  };
  const lossPct = Math.round(100 * (move.wc.loss ?? 0));
  const line = engineLineSan(move.eval.before_fen, move.best_line);
  const isYou = ownerColor != null && mover === ownerColor;
  const whoName = isYou ? t("you") : (players?.[mover]?.name ?? t(mover));

  function openOnLichess() {
    window.open(
      `https://lichess.org/analysis/standard/${move.eval.before_fen.replace(/ /g, "_")}`,
      "_blank", "noopener");
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 sm:p-8"
         onClick={onClose}>
      <div className="w-full max-w-xl rounded-xl border bg-card shadow-clay"
           role="dialog" aria-modal="true"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {t("Position at ply {ply}", { ply: move.ply })}
            <span className="ml-2 font-normal text-muted-foreground">
              {moveNo(move.ply)}{move.san}
            </span>
          </h2>
          <button className="rounded p-1 hover:bg-muted" onClick={onClose}
                  aria-label={t("close")} title={t("close")}>
            <X className="size-4" />
          </button>
        </div>

        <div className="grid gap-4 p-4 md:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <div className="mx-auto w-full max-w-[280px]">
              <Board fen={move.eval.before_fen} orientation={view} marks={marks} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1"><i className="inline-block h-1 w-4 rounded" style={{ background: LABELS[move.label]?.bg }} /> {moveNo(move.ply)}{move.san}</span>
              {line.length > 0 && (
                <span className="flex items-center gap-1">
                  <i className="inline-block h-1 w-4 rounded bg-[#2f8f4e]/60" /> {t("engine:")} {line.join(" ")}
                </span>
              )}
            </div>
          </div>

          <div className="min-w-0 flex flex-col gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {LABELS[move.label] && (
                <span className="inline-flex items-center rounded px-2 py-0.5 text-xs font-bold"
                      style={{ background: LABELS[move.label].bg, color: LABELS[move.label].fg }}>
                  {t(LABELS[move.label].name)}
                </span>
              )}
              <span className="font-medium">{whoName}{isYou ? "" : ` (${t(mover)})`}</span>
              {move.phase && <span className="text-xs text-muted-foreground">{t(move.phase)}</span>}
            </div>

            <div className="text-xs tabular-nums text-muted-foreground">
              {t("win {before} → {after}%", { before: Math.round(100 * move.wc.before), after: Math.round(100 * move.wc.after) })}
              {lossPct > 0 && <> (−{lossPct}%)</>}
            </div>

            {move.clock_ms != null && (
              <div>
                <Badge variant="outline" className="text-[11px]">⏱ {t("{clock} left", { clock: clockText(move.clock_ms) })}</Badge>
              </div>
            )}

            {line.length > 0 && (
              <div className="text-xs">
                <span className="text-muted-foreground">{t("engine preferred:")} </span>
                <span className="font-medium">{line.join(" ")}</span>
              </div>
            )}

            <div className="mt-1 text-[11px] text-muted-foreground">
              {t("arrow: engine best · red/orange/yellow: played move")}
            </div>

            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <Button size="sm" variant="outline" onClick={openOnLichess}>
                {t("Analyze on Lichess ↗")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onShowOnChart(move.ply)}>
                {t("Show on chart")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
