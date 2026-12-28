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
  "Longest fast-perfect burst": "Plus longue rafale de coups parfaits rapides",
  "Thinking time vs position difficulty": "Temps de réflexion vs difficulté de la position",
  "Imperfections still engine moves": "Imperfections encore dans les lignes moteur",
  "Rating plausibility": "Plausibilité du rating",
  mild: "léger",
  strong: "fort",
  "reference pool {n} games": "bassin de référence de {n} parties",
  "loose pass": "vérification souple",
  "How precisely you play in complex middlegame positions, compared with players of a similar rating. Sitting far above your rating band can mean help.":
    "La précision de jeu en milieu de partie sur des positions complexes, comparée aux joueurs d’un rating similaire. Être très au-dessus de sa bande de rating peut signifier une aide.",
  "The share of moves that are the engine’s absolute best. Humans rarely sustain this level move after move.":
    "La part de coups qui sont le meilleur coup absolu du moteur. Les humains y parviennent rarement coup après coup.",
  "Share of moves that are Maia-3's single most likely move for a player of that rating (a human-move model). A cheater following a move-at-your-rating arrow matches it almost every time; a human matches roughly 2 in 5.":
    "Part des coups qui sont le coup le plus probable de Maia-3 pour un joueur de ce rating (un modèle de coups humains). Un tricheur qui suit une flèche « coup de son niveau » le suit presque à chaque fois ; un humain le retrouve environ 2 fois sur 5.",
  "Time spent per move is unnaturally regular — like a machine. Humans vary their thinking.":
    "Le temps passé par coup est anormalement régulier — comme une machine. Les humains varient leur réflexion.",
  "A run of engine-best moves played in very short time — hard for a human to produce.":
    "Une série de coups parfaits joués en très peu de temps — difficile pour un humain.",
  "Thinking time does not grow with how hard the position is. A human slows down in complex positions; a bot’s delay ignores difficulty.":
    "Le temps de réflexion n’augmente pas avec la difficulté de la position. Un humain ralentit sur les positions complexes ; le délai d’un bot ignore la difficulté.",
  "Imperfect moves that still sit inside the engine’s top candidate lines (MultiPV). Human errors usually leave the engine’s lines.":
    "Des coups imparfaits qui restent dans les meilleures lignes du moteur (MultiPV). Les erreurs humaines sortent généralement des lignes moteur.",
  "Playing far above what the rating should produce — a 400 moving like a 2000. The rating and the quality of play don’t match.":
    "Jouer bien au-dessus de ce que le rating devrait produire — un 400 qui joue comme un 2000. Le rating et la qualité de jeu ne correspondent pas.",
});

export const FAIR_PLAY_DOT: Record<FairPlayLevel, string> = {
  clear: "bg-[var(--success)]",
  watch: "bg-[var(--warning)]",
  suspicious: "bg-[var(--error)]",
  highly_suspicious: "bg-[var(--error)] ring-2 ring-[var(--error)]/40",
  unknown: "bg-muted-foreground/40",
};

export const FAIR_PLAY_LEVEL_TITLE: Record<FairPlayLevel, string> = {
  clear: "Fair play: no flags",
  watch: "Fair play: worth a second look",
  suspicious: "Fair play: suspicious pattern",
  highly_suspicious: "Fair play: highly suspicious pattern",
  unknown: "Fair play: not enough data to judge",
};

export const SIGNAL_GLOSSARY: { key: string; desc: string }[] = [
  { key: "midgame_accuracy",
    desc: "How precisely you play in complex middlegame positions, compared with players of a similar rating. Sitting far above your rating band can mean help." },
  { key: "perfect_rate",
    desc: "The share of moves that are the engine’s absolute best. Humans rarely sustain this level move after move." },
  { key: "maia_agreement",
    desc: "Share of moves that are Maia-3's single most likely move for a player of that rating (a human-move model). A cheater following a move-at-your-rating arrow matches it almost every time; a human matches roughly 2 in 5." },
  { key: "flat_clock",
    desc: "Time spent per move is unnaturally regular — like a machine. Humans vary their thinking." },
  { key: "fast_perfect_burst",
    desc: "A run of engine-best moves played in very short time — hard for a human to produce." },
  { key: "timing_vs_difficulty",
    desc: "Thinking time does not grow with how hard the position is. A human slows down in complex positions; a bot’s delay ignores difficulty." },
  { key: "engine_line_deviation",
    desc: "Imperfect moves that still sit inside the engine’s top candidate lines (MultiPV). Human errors usually leave the engine’s lines." },
  { key: "rating_plausibility",
    desc: "Playing far above what the rating should produce — a 400 moving like a 2000. The rating and the quality of play don’t match." },
];

export const SIGNAL_NAME: Record<string, string> = {
  midgame_accuracy: "Midgame accuracy vs pool",
  perfect_rate: "Engine-perfect moves",
  maia_agreement: "Maia-3 agreement at rating",
  flat_clock: "Clock flatness",
  fast_perfect_burst: "Longest fast-perfect burst",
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
            className={`inline-block size-2.5 shrink-0 rounded-full ${FAIR_PLAY_DOT[lvl]}`}
            aria-label={t(FAIR_PLAY_LEVEL_TITLE[lvl])}
          />
          {differs && (
            <span
              className={`inline-block size-1.5 shrink-0 rounded-full opacity-60 ${FAIR_PLAY_DOT[lvlLoose!]}`}
              aria-label={`${t(FAIR_PLAY_LEVEL_TITLE[lvlLoose!])} — ${t("loose pass")}`}
            />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-90">
        <div className="font-semibold">{t(FAIR_PLAY_LEVEL_TITLE[lvl])}</div>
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
            <div className="text-xs">{t(FAIR_PLAY_LEVEL_TITLE[lvlLoose!])}</div>
            {fpLoose && !fpLoose.reason && sigList(fpLoose)}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}