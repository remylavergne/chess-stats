import { type FairPlay, type FairPlayLevel } from "@/lib/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { registerFr, useLocale, useT } from "@/lib/i18n";

// panel-local FR entries (TITLE/SIGNAL_NAME stay English constants; t() is
// applied at the render sites). Wording matches the fair-play glossary used
// on the games list: clear → sans alerte, watch → vigilance, etc.
registerFr({
  "Fair play: no flags": "Fair-play : aucune alerte",
  "Fair play: worth a second look": "Fair-play : à regarder de plus près",
  "Fair play: suspicious pattern": "Fair-play : motif suspect",
  "Fair play: highly suspicious pattern": "Fair-play : motif très suspect",
  "Fair play: not enough data to judge": "Fair-play : pas assez de données pour juger",
  "Midgame accuracy vs pool": "Précision en milieu de partie vs bassin",
  "Engine-perfect moves": "Coups parfaits selon le moteur",
  "Clock flatness": "Platitude de l’horloge",
  "Fast perfect-move bursts": "Rafales de coups parfaits rapides",
  "Thinking time vs position difficulty": "Temps de réflexion vs difficulté de la position",
  "Imperfections still engine moves": "Imperfections encore dans les lignes moteur",
  mild: "léger",
  strong: "fort",
  "reference pool {n} games": "bassin de référence de {n} parties",
});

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
  timing_vs_difficulty: "Thinking time vs position difficulty",
  engine_line_deviation: "Imperfections still engine moves",
};

/** Coloured dot + tooltip explaining the engine-derived suspicion signals.
 * `fp` is the full per-game payload (game page); `level` alone works for the
 * list cards where only the verdict is shipped. */
export function FairPlayDot({ fp, level }: {
  fp?: FairPlay | null; level?: FairPlayLevel | null;
}) {
  const t = useT();
  const locale = useLocale();
  const lvl = fp?.level ?? level ?? null;
  if (!lvl) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={`inline-block size-2.5 shrink-0 rounded-full ${DOT[lvl]}`}
          aria-label={t(TITLE[lvl])}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-90">
        <div className="font-semibold">{t(TITLE[lvl])}</div>
        {fp?.reason && <div className="mt-1">{fp.reason}</div>}
        {fp && !fp.reason && (
          <ul className="mt-1 space-y-0.5">
            {fp.signals.map((s) => (
              <li key={s.key}>
                {s.key in SIGNAL_NAME ? t(SIGNAL_NAME[s.key]) : s.key}: {
                  s.value != null && s.percentile != null
                    ? `${s.value.toLocaleString(locale)} · p${s.percentile}`
                    : s.value != null
                      ? s.value.toLocaleString(locale)
                      : "—"
                }
                {s.verdict !== "normal" && (
                  <span className="text-[var(--warning)]"> · {t(s.verdict)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {fp && (
          <div className="mt-1.5 text-[10px] text-muted-foreground">
            {fp.caveats[0]} · {t("reference pool {n} games", { n: fp.reference.slots.toLocaleString(locale) })}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
