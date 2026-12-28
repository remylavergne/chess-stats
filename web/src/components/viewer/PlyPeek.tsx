import { useEffect } from "react";
import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import { LABELS, clockText, type Analysis, type Move } from "@/lib/api";
import { engineLineSan } from "@/lib/engine";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { moveNo } from "@/components/viewer/bits";
import { registerFr, useT } from "@/lib/i18n";
import { ExternalLink, X } from "lucide-react";

// panel-local FR entries (shared keys live in GamePage/MomentCard)
registerFr({
  "Position at ply {ply}": "Position au coup {ply}",
  "{clock} on the move": "{clock} sur ce coup",
  "show this position": "voir cette position",
  "Show on chart": "Voir sur le graphe",
  "engine preferred:": "le moteur préférait :",
  "ply {ply}": "coup {ply}",
  "click for details": "cliquez pour le détail",
  "Open game": "Ouvrir la partie",
  "Analyze on Lichess": "Analyser sur Lichess",
  "moves to here": "coups jusqu'ici",
  "plan move": "coup de plan",
  "from the position after {move}": "depuis la position après {move}",
});

/** first square pair of a UCI token ('e2e4' -> [from,to]) */
function uciSq(line: string | null): [Key, Key] | null {
  const tok = line?.split(" ")[0];
  if (!tok || tok.length < 4) return null;
  return [tok.slice(0, 2) as Key, tok.slice(2, 4) as Key];
}

// 360px board + header + caption + padding + border
const PREVIEW_W = 380;
const PREVIEW_H = 420;
const BOARD_W = 360;

/** Board shown while hovering a "ply N" chip (or an opening-coach repeat
 * error): same position, marks and orientation as the click overlay, no
 * pointer events so the chip stays hoverable. Positioned below the chip, or
 * above when there is no room. */
export function PlyHoverPreview({ move, ownerColor, players, anchor, plan }: {
  move: Move;
  ownerColor: "white" | "black" | null;
  players: Analysis["players"] | undefined;
  anchor: DOMRect;
  /** hypothetical plan move: show the anchor position (no invented board)
   * with its destination square highlighted */
  plan?: { san: string; square: string | null; anchorLabel: string };
}) {
  const previewW = PREVIEW_W;
  const previewH = PREVIEW_H;
  const boardW = BOARD_W;
  const t = useT();
  const mover: "white" | "black" = move.ply % 2 === 0 ? "white" : "black";
  const view: "white" | "black" = ownerColor ?? mover;
  const best = uciSq(move.best_line);
  const marks: MarkedMove = {
    from: move.from as Key, to: move.to as Key, color: move.label,
    bestFrom: best?.[0], bestTo: best?.[1],
  };
  const planSq = plan?.square && /^[a-h][1-8]$/.test(plan.square) ? plan.square as Key : null;
  const lossPct = plan ? 0 : Math.round(100 * (move.wc.loss ?? 0));
  const isYou = ownerColor != null && mover === ownerColor;
  const whoName = isYou ? t("you") : (players?.[mover]?.name ?? t(mover));

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - previewW / 2, vw - previewW - 8));
  const below = anchor.bottom + 10;
  const top = below + previewH <= vh - 8 ? below : Math.max(8, anchor.top - previewH - 10);

  return (
    <div className="pointer-events-none fixed z-40" style={{ left, top, width: previewW }}
         aria-hidden>
      <div className="rounded-lg border bg-card p-2 shadow-clay">
        <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span className="truncate font-semibold">
            {plan ? (
              <>{t("plan move")} : {plan.san}</>
            ) : (
              <>
                {moveNo(move.ply)}{move.san}
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {t("ply {ply}", { ply: move.ply })}
                </span>
              </>
            )}
          </span>
          {lossPct > 0 && <span className="shrink-0 tabular-nums text-muted-foreground">−{lossPct}%</span>}
        </div>
        <div className="mx-auto" style={{ width: boardW }}>
          <Board fen={move.eval.before_fen} orientation={view}
                 marks={plan ? null : marks} planSquare={planSq} />
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
          {plan ? (
            <span className="truncate">{t("from the position after {move}", { move: plan.anchorLabel })}</span>
          ) : (
            <>
              <span className="flex min-w-0 items-center gap-1">
                {LABELS[move.label] && (
                  <i className="inline-block size-1.5 shrink-0 rounded-full"
                     style={{ background: LABELS[move.label].bg }} />
                )}
                <span className="truncate">{whoName}</span>
              </span>
              <span className="shrink-0">{t("click for details")}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Overlay shown when a "ply N" reference in the coach prose is clicked:
 * the position before that move (board + played move + engine best arrow),
 * the engine's line, and links to see it on the chart or on Lichess. */
export function PlyPeek({ move, ownerColor, players, sequence, timeClass, onOpenGame, onClose, onShowOnChart }: {
  move: Move;
  ownerColor: "white" | "black" | null;
  timeClass?: string | null;
  players: Analysis["players"] | undefined;
  /** SAN moves from move 1 up to this move (optional: shows how you got here) */
  sequence?: { ply: number; san: string }[];
  /** when set, an "Open game" button is shown (used outside the game page) */
  onOpenGame?: () => void;
  onClose: () => void;
  /** when set, a "Show on chart" button is shown (game page only) */
  onShowOnChart?: (ply: number) => void;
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
  const daily = timeClass === "daily";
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
            {sequence && sequence.length > 0 && (
              <div className="rounded-md bg-muted/50 px-2 py-1 text-[11px] leading-relaxed">
                <div className="text-muted-foreground">{t("moves to here")}</div>
                <div className="max-h-24 overflow-y-auto font-mono text-foreground/90">
                  {sequence.map((s, i) => (
                    <span key={s.ply}>
                      {s.ply % 2 === 0 && (
                        <span className="text-muted-foreground">{s.ply / 2 + 1}. </span>
                      )}
                      <span className={i === sequence.length - 1
                        ? "rounded bg-[var(--error)]/10 px-0.5 font-semibold"
                        : undefined}>{s.san}</span>{" "}
                    </span>
                  ))}
                </div>
              </div>
            )}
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
                {daily
                  ? <span className="text-xs tabular-nums text-muted-foreground">⏱ {t("{clock} on the move", { clock: clockText(move.clock_ms) })}</span>
                  : <Badge variant="outline" className="text-[11px]">⏱ {t("{clock} left", { clock: clockText(move.clock_ms) })}</Badge>}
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
              {onOpenGame && (
                <Button size="sm" variant="outline" onClick={onOpenGame}>
                  {t("Open game")}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={openOnLichess}>
                <ExternalLink />
                {t("Analyze on Lichess")}
              </Button>
              {onShowOnChart && (
                <Button size="sm" variant="outline" onClick={() => onShowOnChart(move.ply)}>
                  {t("Show on chart")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
