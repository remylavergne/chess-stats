import { useCallback, useEffect, useState } from "react";
import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import type { MoveRef } from "@/lib/moveRefs";
import { moveNo } from "@/components/viewer/bits";
import { Button } from "@/components/ui/button";
import { registerFr, useT } from "@/lib/i18n";
import {
  ChevronLeft, ChevronRight, ExternalLink, Pause, Play, RotateCcw, X,
} from "lucide-react";

registerFr({
  "replay the line — Ctrl/Cmd+click opens Lichess":
    "rejouer la ligne — Ctrl/Cmd+clic ouvre Lichess",
  "replay the line": "rejouer la ligne",
  "start position": "position de départ",
  "previous move": "coup précédent",
  "next move": "coup suivant",
  "restart from the start": "revenir au début",
  play: "lecture",
  pause: "pause",
  "click to replay": "cliquez pour rejouer",
  "step {i} of {n}": "coup {i} sur {n}",
  "arrows step · Space plays/pauses · Esc closes":
    "flèches : pas à pas · Espace : lecture/pause · Échap : fermer",
});

/** milliseconds between two moves while a line is auto-playing; the first
 * move waits a little less, the last position and the start hold longer so
 * the eye can follow the end of the line (hover preview loops) */
const START_MS = 450;
const STEP_MS = 900;
const HOLD_MS = 1400;

/** 380px card, 360px board + header + move strip + caption + padding */
const PREVIEW_W = 380;
const PREVIEW_H = 480;
const BOARD_W = 360;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

interface Frame {
  fen: string;
  /** the move just played (null at the start position) */
  step: MoveRef | null;
  /** 0 = start position, k = after the k-th quoted move */
  index: number;
}

/** Frame `index` of a line: 0 shows the starting position, k shows the
 * position after the k-th step (so successive FENs differ by one legal move
 * and chessground animates the piece sliding). */
function frameAt(steps: MoveRef[], index: number): Frame {
  if (index <= 0) return { fen: steps[0].beforeFen, step: null, index: 0 };
  const step = steps[Math.min(index, steps.length) - 1];
  return { fen: step.afterFen ?? step.beforeFen, step, index: Math.min(index, steps.length) };
}

function markOf(step: MoveRef): MarkedMove | null {
  if (!step.from || !step.to) return null;
  return { from: step.from as Key, to: step.to as Key, color: "best" };
}

/** ply of a replayed line step (line refs always carry one; the optional
 * field only exists for plan refs) */
function plyOf(step: MoveRef): number {
  return step.ply ?? 0;
}

function viewSide(steps: MoveRef[], ownerColor: "white" | "black" | null) {
  return ownerColor ?? (plyOf(steps[0]) % 2 === 0 ? "white" : "black");
}

/** Move strip with the current move highlighted (clickable when `onPick`). */
function MoveStrip({ steps, current, onPick }: {
  steps: MoveRef[];
  current: number;
  onPick?: (index: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono text-[11px] leading-relaxed">
      {steps.map((s, i) => {
        const k = i + 1;
        const active = current === k;
        const ply = plyOf(s);
        const label = (
          <>
            {(ply % 2 === 0 || i === 0) && (
              <span className="text-muted-foreground">
                {ply % 2 === 0 ? `${ply / 2 + 1}. ` : `${moveNo(ply)} `}
              </span>
            )}
            {s.san}
          </>
        );
        const cls = active
          ? "rounded bg-primary/15 px-1 font-semibold text-primary"
          : "rounded px-1 hover:bg-muted";
        return onPick ? (
          <button key={i} type="button" onClick={() => onPick(k)}
                  aria-pressed={active} className={cls}>
            {label}
          </button>
        ) : (
          <span key={i} className={cls}>{label}</span>
        );
      })}
    </div>
  );
}

/** Floating miniature played while hovering an engine-line link: replays the
 * quoted sequence automatically (one move at a time, looping) on a
 * chessground board — the future FENs differ by one legal move, so the piece
 * slides instead of jumping. No pointer events: the link underneath stays
 * hoverable, a click opens the full player. */
export function LineHoverPreview({ steps, ownerColor, anchor }: {
  steps: MoveRef[];
  ownerColor: "white" | "black" | null;
  anchor: DOMRect;
}) {
  const t = useT();
  const n = steps.length;
  const reduced = prefersReducedMotion();
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (reduced || n === 0) return;
    let cur = 0;
    let timer: number;
    const next = () => {
      cur = cur >= n ? 0 : cur + 1;
      setIdx(cur);
      // hold at the start position and at the final position so the eye
      // catches the whole line before it loops
      timer = window.setTimeout(next, cur === 0 || cur >= n ? HOLD_MS : STEP_MS);
    };
    timer = window.setTimeout(next, START_MS);
    return () => window.clearTimeout(timer);
  }, [n, reduced]);

  if (!n) return null;

  // reduced motion: static board on the first move's before-position + arrow
  const f: Frame = reduced
    ? { fen: steps[0].beforeFen, step: steps[0], index: 1 }
    : frameAt(steps, idx);
  const marks = f.step && (reduced || f.index > 0) ? markOf(f.step) : null;
  const view = viewSide(steps, ownerColor);
  const shown = f.step;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - PREVIEW_W / 2, vw - PREVIEW_W - 8));
  const below = anchor.bottom + 10;
  const top = below + PREVIEW_H <= vh - 8 ? below : Math.max(8, anchor.top - PREVIEW_H - 10);

  return (
    <div className="pointer-events-none fixed z-40" style={{ left, top, width: PREVIEW_W }}
         aria-hidden data-testid="line-hover-preview">
      <div className="rounded-lg border bg-card p-2 shadow-clay">
        <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span className="truncate font-semibold">
            {shown ? (
              <>
                {moveNo(plyOf(shown))}{shown.san}
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {t("ply {ply}", { ply: plyOf(shown) })}
                </span>
              </>
            ) : (
              <span className="font-normal text-muted-foreground">{t("start position")}</span>
            )}
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {f.index}/{n}
          </span>
        </div>
        <div className="mx-auto" style={{ width: BOARD_W }}>
          <Board fen={f.fen} orientation={view} marks={marks} />
        </div>
        <div className="mt-1">
          <MoveStrip steps={steps} current={f.index} />
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
          <span className="truncate">{t("click to replay")}</span>
          <span className="shrink-0">Lichess ⏎</span>
        </div>
      </div>
    </div>
  );
}

/** Full replay dialog opened by clicking a quoted engine-line link: animated
 * chessground board + play/pause, previous/next, clickable move strip,
 * keyboard (Space toggles play, arrows step, Home restarts, Escape closes)
 * and a direct "Analyze on Lichess" link. Auto-plays once on open and stops
 * at the end of the line. */
export function LinePeek({ steps, url, ownerColor, onClose }: {
  steps: MoveRef[];
  url: string;
  ownerColor: "white" | "black" | null;
  onClose: () => void;
}) {
  const t = useT();
  const n = steps.length;
  const reduced = prefersReducedMotion();
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(!reduced);

  const go = useCallback((k: number) => {
    setPlaying(false);
    setIdx(Math.max(0, Math.min(n, k)));
  }, [n]);
  const stepBy = useCallback((delta: number) => {
    setPlaying(false);
    setIdx((i) => Math.max(0, Math.min(n, i + delta)));
  }, [n]);
  const togglePlay = useCallback(() => {
    if (playing) { setPlaying(false); return; }
    if (idx >= n) setIdx(0);
    setPlaying(true);
  }, [playing, idx, n]);

  // auto-play: start position first, then one move every STEP_MS, stop at end
  useEffect(() => {
    if (!playing) return;
    if (idx >= n) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setIdx((i) => i + 1), idx === 0 ? START_MS : STEP_MS);
    return () => window.clearTimeout(timer);
  }, [playing, idx, n]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); stepBy(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepBy(1); }
      else if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if (e.key === "Home") { e.preventDefault(); go(0); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, stepBy, togglePlay, go]);

  if (!n) return null;

  const f = frameAt(steps, idx);
  const marks = f.step ? markOf(f.step) : null;
  const view = viewSide(steps, ownerColor);
  const shownIdx = f.index;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 sm:p-8"
         onClick={onClose} data-testid="line-peek">
      <div className="w-full max-w-xl rounded-xl border bg-card shadow-clay"
           role="dialog" aria-modal="true" aria-label={t("replay the line")}
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {t("replay the line")}
            <span className="ml-2 font-normal text-muted-foreground">
              {f.step ? `${moveNo(plyOf(f.step))}${f.step.san}` : t("start position")}
            </span>
          </h2>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {shownIdx}/{n}
          </span>
          <button className="rounded p-1 hover:bg-muted" onClick={onClose}
                  aria-label={t("close")} title={t("close")}>
            <X className="size-4" />
          </button>
        </div>

        <div className="grid gap-4 p-4 md:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <div className="mx-auto w-full max-w-[280px]">
              <Board fen={f.fen} orientation={view} marks={marks} />
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {t("arrow: engine best · red/orange/yellow: played move")}
            </div>
          </div>

          <div className="min-w-0 flex flex-col gap-3 text-sm">
            <div className="rounded-md bg-muted/50 px-2 py-1">
              <MoveStrip steps={steps} current={shownIdx} onPick={(k) => go(k)} />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="icon-sm" variant="outline" onClick={() => go(0)}
                      aria-label={t("restart from the start")} title={t("restart from the start")}
                      disabled={shownIdx === 0}>
                <RotateCcw />
              </Button>
              <Button size="icon-sm" variant="outline" onClick={() => stepBy(-1)}
                      aria-label={t("previous move")} title={t("previous move")}
                      disabled={shownIdx === 0}>
                <ChevronLeft />
              </Button>
              <Button size="icon-sm" variant="default" onClick={togglePlay}
                      aria-label={playing ? t("pause") : t("play")}
                      title={playing ? t("pause") : t("play")}>
                {playing ? <Pause /> : <Play />}
              </Button>
              <Button size="icon-sm" variant="outline" onClick={() => stepBy(1)}
                      aria-label={t("next move")} title={t("next move")}
                      disabled={shownIdx >= n}>
                <ChevronRight />
              </Button>
              <span className="ml-1 text-xs tabular-nums text-muted-foreground">
                {t("step {i} of {n}", { i: shownIdx, n })}
              </span>
            </div>

            <div className="text-[11px] text-muted-foreground">
              {t("arrows step · Space plays/pauses · Esc closes")}
            </div>

            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <Button asChild size="sm" variant="outline">
                <a href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  {t("Analyze on Lichess")}
                </a>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
