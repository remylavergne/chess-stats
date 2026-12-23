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
  "Maia-3 agreement at rating": "Accord avec Maia-3 au rating",
  "Clock flatness": "Platitude de l’horloge",
  "Fast perfect-move bursts": "Rafales de coups parfaits rapides",
  "Thinking time vs position difficulty": "Temps de réflexion vs difficulté de la position",
  "Imperfections still engine moves": "Imperfections encore dans les lignes moteur",
  "Rating plausibility": "Plausibilité du rating",
  mild: "léger",
  strong: "fort",
  "reference pool {n} games": "bassin de référence de {n} parties",
  "loose pass": "vérification souple",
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

export const SIGNAL_NAME: Record<string, string> = {
  midgame_accuracy: "Midgame accuracy vs pool",
  perfect_rate: "Engine-perfect moves",
  maia_agreement: "Maia-3 agreement at rating",
  flat_clock: "Clock flatness",
  fast_perfect_burst: "Fast perfect-move bursts",
  timing_vs_difficulty: "Thinking time vs position difficulty",
  engine_line_deviation: "Imperfections still engine moves",
  rating_plausibility: "Rating plausibility",
};

/** Coloured dot + tooltip explaining the engine-derived suspicion signals.
 * `fp` is the full per-game payload (game page); `level` alone works for the
 * list cards where only the verdict is shipped. The optional `fpLoose` /
 * `levelLoose` add a discreet secondary dot when the loose pass reaches a
 * different verdict; the tooltip then details both passes. */
export function FairPlayDot({ fp, fpLoose, level, levelLoose }: {
  fp?: FairPlay | null; fpLoose?: FairPlay | null;
  level?: FairPlayLevel | null; levelLoose?: FairPlayLevel | null;
}) {
  const t = useT();
  const locale = useLocale();
  const lvl = fp?.level ?? level ?? null;
  const lvlLoose = fpLoose?.level ?? levelLoose ?? null;
  if (!lvl) return null;
  const differs = lvlLoose != null && lvlLoose !== lvl;
  const sigList = (f: FairPlay) => (
    <ul className="mt-1 space-y-0.5">
      {f.signals.map((s) => (
        <li key={s.key}>
          {s.key in SIGNAL_NAME ? t(SIGNAL_NAME[s.key]) : s.key}: {
            s.value != null && s.percentile != null
              ? `${s.value.toLocaleString(locale)} · p${s.percentile}`
              : s.value != null
                ? s.value.toLocaleString(locale)
                : "—"
          }
          {s.ceiling_acc != null && (
            <span className="text-muted-foreground"> · ≤ {s.ceiling_acc}</span>
          )}
          {s.verdict !== "normal" && (
            <span className="text-[var(--warning)]"> · {t(s.verdict)}</span>
          )}
        </li>
      ))}
    </ul>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center gap-1">
          <span
            className={`inline-block size-2.5 shrink-0 rounded-full ${DOT[lvl]}`}
            aria-label={t(TITLE[lvl])}
          />
          {differs && (
            <span
              className={`inline-block size-1.5 shrink-0 rounded-full opacity-60 ${DOT[lvlLoose!]}`}
              aria-label={`${t(TITLE[lvlLoose!])} — ${t("loose pass")}`}
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-90">
        <div className="font-semibold">{t(TITLE[lvl])}</div>
        {fp?.reason && <div className="mt-1">{fp.reason}</div>}
        {fp && !fp.reason && sigList(fp)}
        {fp && (
          <div className="mt-1.5 text-[10px] text-muted-foreground">
            {fp.caveats[0]} · {t("reference pool {n} games", { n: fp.reference.slots.toLocaleString(locale) })}
          </div>
        )}
        {differs && (
          <div className="mt-1.5 border-t border-foreground/10 pt-1.5">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
              {t("loose pass")}
            </div>
            <div className="text-xs">{t(TITLE[lvlLoose!])}</div>
            {fpLoose && !fpLoose.reason && sigList(fpLoose)}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}