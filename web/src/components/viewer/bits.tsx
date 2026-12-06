import { type JSX } from "react";
import { LABELS, type Label, type Move } from "@/lib/api";
import { registerFr, useT } from "@/lib/i18n";

// FR names for the move-class badges (identical values to the viewer panels'
// registrations — registerFr is last-wins, so duplicates must agree)
registerFr({
  Blunder: "Gaffe", Mistake: "Erreur", Inaccuracy: "Imprécision",
  Dubious: "Douteux", Good: "Bon", Excellent: "Excellent",
  Best: "Meilleur", Brilliant: "Magnifique",
});

/* Move-class glyph shapes: chess.com's badge icons on a 20×20 box, drawn in
 * currentColor; the chip behind them carries the class color. */
const CLASS_GLYPHS: Record<string, JSX.Element> = {
  brilliant: (
    <g fill="none" strokeWidth="2.2">
      <path d="M6.1 3.9v12.2M9.9 3.9v12.2" />
      <path d="M3.1 6.6l4.6-2.7v3.4l-4.6 2.7zM6.9 6.6l4.6-2.7v3.4l-4.6 2.7z" fill="currentColor" stroke="none" />
    </g>
  ),
  best: (
    <path fill="currentColor" stroke="none" transform="translate(2.5 1.91875) scale(0.625)"
      d="M13.7276 3.44418L15.4874 6.99288C15.7274 7.48687 16.3673 7.9607 16.9073 8.05143L20.0969 8.58575C22.1367 8.92853 22.6167 10.4206 21.1468 11.8925L18.6671 14.3927C18.2471 14.8161 18.0172 15.6327 18.1471 16.2175L18.8571 19.3125C19.417 21.7623 18.1271 22.71 15.9774 21.4296L12.9877 19.6452C12.4478 19.3226 11.5579 19.3226 11.0079 19.6452L8.01827 21.4296C5.8785 22.71 4.57865 21.7522 5.13859 19.3125L5.84851 16.2175C5.97849 15.6327 5.74852 14.8161 5.32856 14.3927L2.84884 11.8925C1.389 10.4206 1.85895 8.92853 3.89872 8.58575L7.08837 8.05143C7.61831 7.9607 8.25824 7.48687 8.49821 6.99288L10.258 3.44418C11.2179 1.51861 12.7777 1.51861 13.7276 3.44418Z" />
  ),
  excellent: (
    <g fill="none" transform="translate(2.5 2.5) scale(0.625)" strokeWidth="3.2">
      <path d="M2 12.5C2 11.3954 2.89543 10.5 4 10.5C5.65685 10.5 7 11.8431 7 13.5V17.5C7 19.1569 5.65685 20.5 4 20.5C2.89543 20.5 2 19.6046 2 18.5V12.5Z" />
      <path d="M15.4787 7.80626L15.2124 8.66634C14.9942 9.37111 14.8851 9.72349 14.969 10.0018C15.0369 10.2269 15.1859 10.421 15.389 10.5487C15.64 10.7065 16.0197 10.7065 16.7791 10.7065H17.1831C19.7532 10.7065 21.0382 10.7065 21.6452 11.4673C21.7145 11.5542 21.7762 11.6467 21.8296 11.7437C22.2965 12.5921 21.7657 13.7351 20.704 16.0211C19.7297 18.1189 19.2425 19.1678 18.338 19.7852C18.2505 19.8449 18.1605 19.9013 18.0683 19.9541C17.116 20.5 15.9362 20.5 13.5764 20.5H13.0646C10.2057 20.5 8.77628 20.5 7.88814 19.6395C7 18.7789 7 17.3939 7 14.6239V13.6503C7 12.1946 7 11.4668 7.25834 10.8006C7.51668 10.1344 8.01135 9.58664 9.00069 8.49112L13.0921 3.96056C13.1947 3.84694 13.246 3.79012 13.2913 3.75075C13.7135 3.38328 14.3652 3.42464 14.7344 3.84235C14.774 3.8871 14.8172 3.94991 14.9036 4.07554C15.0388 4.27205 15.1064 4.37031 15.1654 4.46765C15.6928 5.33913 15.8524 6.37436 15.6108 7.35715C15.5838 7.46692 15.5488 7.5801 15.4787 7.80626Z" />
    </g>
  ),
  good: <path fill="none" transform="translate(2.5 2.5) scale(0.625)" strokeWidth="3.2" d="M5 14L8.5 17.5L19 6.5" />,
  inaccuracy: (
    <g>
      <path d="M5.3 7.3A2.3 2.3 0 1 1 9.23 8.93C8.42 9.74 7.6 9.2 7.6 10.2V11.4M7.6 14.6v0" />
      <path d="M13.6 5V11.4M13.6 14.6v0" />
    </g>
  ),
  mistake: <path d="M7.7 7.3A2.3 2.3 0 1 1 11.63 8.93C10.82 9.74 10 9.2 10 10.2V11.4M10 14.6v0" />,
  blunder: (
    <g>
      <path d="M4.9 6.9A1.9 1.9 0 1 1 8.14 8.24C7.47 8.91 6.8 8.4 6.8 9.4V11.4M6.8 14.6v0" />
      <path d="M11.3 6.9A1.9 1.9 0 1 1 14.54 8.24C13.87 8.91 13.2 8.4 13.2 9.4V11.4M13.2 14.6v0" />
    </g>
  ),
  dubious: <path d="M14.4 10a4.4 4.4 0 1 1-8.8 0 4.4 4.4 0 1 1 8.8 0M6.9 13.1l6.2-6.2" />,
};

/** 14px rounded chip in the label's class color holding the class glyph. */
export function LabelIcon({ label, size = 14 }: { label: Label; size?: number }) {
  const L = LABELS[label];
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} fill="none" aria-hidden="true"
         stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
         style={{ color: L.bg }} className="shrink-0">
      <rect width="20" height="20" rx="5" fill="currentColor" fillOpacity="0.18" stroke="none" />
      {CLASS_GLYPHS[label] ?? CLASS_GLYPHS.dubious}
    </svg>
  );
}

/** small chess.com-style badge chip for one label */
export function LabelChip({ label, glyph = true, className = "" }: {
  label: Label; glyph?: boolean; className?: string;
}) {
  const t = useT();
  const L = LABELS[label];
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold ${className}`}
          style={{ background: L.bg, color: L.fg }}>
      {glyph && <span aria-hidden>{L.glyph}</span>}
      {t(L.name)}
    </span>
  );
}

/** label-colored pawn dot used in dense lists */
export function LabelDot({ label }: { label: Label }) {
  return <span className="inline-block size-2.5 rounded-full ring-1 ring-black/10"
               style={{ background: LABELS[label].bg }} />;
}

/** result glyph for a player card: trophy / half / cross */
export function resultGlyph(result: string | null, color: "white" | "black"): string | null {
  if (!result) return null;
  if (result === "draw") return "½";
  if (result === "white" || result === "black") return result === color ? "🏆" : "✕";
  return null;
}

/** ply is 0-based: ply 0 = 1. white, ply 1 = 1.… black */
export function moveNo(ply: number): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? "." : "…"}`;
}

/** clock of `color` at the current point of the game (its last played move) */
export function lastClock(moves: Move[], idx: number, color: "white" | "black"): number | null {
  for (let i = Math.min(idx, moves.length - 1); i >= 0; i--) {
    if (moves[i].ply % 2 === (color === "white" ? 0 : 1) && moves[i].clock_ms != null)
      return moves[i].clock_ms;   // 0-based ply: white = even
  }
  return null;
}
