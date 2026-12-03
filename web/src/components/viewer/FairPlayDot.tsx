import { type FairPlay, type FairPlayLevel } from "@/lib/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const DOT: Record<FairPlayLevel, string> = {
  clear: "bg-[var(--success)]",
  watch: "bg-[var(--warning)]",
  suspicious: "bg-[var(--error)]",
  highly_suspicious: "bg-[var(--error)] ring-2 ring-[var(--error)]/40",
  unknown: "bg-muted-foreground/40",
};

const TITLE: Record<FairPlayLevel, string> = {
  clear: "Fair play: no flags",
  watch: "Fair play: worth a second look",
  suspicious: "Fair play: suspicious pattern",
  highly_suspicious: "Fair play: highly suspicious pattern",
  unknown: "Fair play: not enough data to judge",
};

const SIGNAL_NAME: Record<string, string> = {
  midgame_accuracy: "Midgame accuracy vs pool",
  perfect_rate: "Engine-perfect moves",
  flat_clock: "Clock flatness",
  fast_perfect_burst: "Fast perfect-move bursts",
};

/** Coloured dot + tooltip explaining the engine-derived suspicion signals.
 * `fp` is the full per-game payload (game page); `level` alone works for the
 * list cards where only the verdict is shipped. */
export function FairPlayDot({ fp, level }: {
  fp?: FairPlay | null; level?: FairPlayLevel | null;
}) {
  const lvl = fp?.level ?? level ?? null;
  if (!lvl) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={`inline-block size-2.5 shrink-0 rounded-full ${DOT[lvl]}`}
          aria-label={TITLE[lvl]}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-90">
        <div className="font-semibold">{TITLE[lvl]}</div>
        {fp?.reason && <div className="mt-1">{fp.reason}</div>}
        {fp && !fp.reason && (
          <ul className="mt-1 space-y-0.5">
            {fp.signals.map((s) => (
              <li key={s.key}>
                {SIGNAL_NAME[s.key] ?? s.key}: {
                  s.value != null && s.percentile != null
                    ? `${s.value} · p${s.percentile}`
                    : s.value != null
                      ? String(s.value)
                      : "—"
                }
                {s.verdict !== "normal" && (
                  <span className="text-[var(--warning)]"> · {s.verdict}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {fp && (
          <div className="mt-1.5 text-[10px] text-muted-foreground">
            {fp.caveats[0]} · reference pool {fp.reference.slots} games
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
