import { useId, useState } from "react";
import { type Analysis, type FairPlay, type FairPlayLevel, type FairPlaySignal } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import {
  FAIR_PLAY_DOT,
  FAIR_PLAY_LEVEL_TITLE,
  SIGNAL_GLOSSARY,
  SIGNAL_NAME,
} from "@/components/viewer/FairPlayDot";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";

registerFr({
  "Fair-play analysis": "Analyse fair-play",
  "show or hide the fair-play breakdown": "afficher ou masquer le détail fair-play",
  "Same signals and thresholds applied to both sides of this game — a clue to read, never a proof.":
    "Les mêmes signaux et seuils appliqués aux deux camps de cette partie — un indice à lire, jamais une preuve.",
  Signal: "Signal",
  you: "vous",
  opponent: "adversaire",
  white: "blancs",
  black: "noirs",
  "in range": "dans la norme",
  isolated: "isolé",
  "no flags": "sans alerte",
  "worth a second look": "à regarder",
  suspicious: "suspect",
  "highly suspicious": "très suspect",
  "not enough data": "données insuffisantes",
  "Nothing stands out: no signal is above the thresholds for this rating band. The play looks normal for this level.":
    "Rien ne ressort : aucun signal ne dépasse les seuils de cette bande de rating. Le jeu est dans la norme pour ce niveau.",
  "No flag: {n} signal(s) sit above their individual threshold ({names}), but they do not meet the quality-evidence bar — isolated timing or move-shape outliers do not make a suspicious pattern.":
    "Aucune alerte : {n} signal(aux) dépasse(nt) son (leur) seuil individuel ({names}), mais pas la barre de preuves de qualité — des anomalies isolées de temps ou de forme ne forment pas un motif suspect.",
  "Not enough contested moves to judge this side — one game is a small sample.":
    "Pas assez de coups contestés pour juger ce côté — une seule partie reste un petit échantillon.",
  "No signal above the threshold is recorded for this side.":
    "Aucun signal au-dessus du seuil n’est enregistré pour ce côté.",
  "The other indicators are within the normal range.":
    "Les autres indicateurs restent dans la norme.",
  "Fast-perfect burst: {value} engine-perfect moves in a row, each in under 2.5 s — only the top {tail}% of similar-rated players do that.":
    "Rafale de coups parfaits rapides : {value} coups parfaits du moteur à la suite, chacun en moins de 2,5 s — seuls les {tail} % les plus rapides des joueurs de niveau similaire font cela.",
  "Midgame accuracy: {value}, above {pct}% of players in the same rating band.":
    "Précision en milieu de partie : {value}, au-dessus de {pct} % des joueurs de la même bande de rating.",
  "Engine-perfect moves: {value} of contested moves matched the engine's best move, putting the player in the top {tail}% of the band.":
    "Coups parfaits moteur : {value} des coups contestés correspondent au meilleur coup du moteur, ce qui place le joueur dans le haut de la bande (top {tail} %).",
  "Maia-3 agreement: {value} of contested moves were the move Maia-3 expects at this rating, in the top {tail}% of the band.":
    "Accord Maia-3 : {value} des coups contestés sont le coup attendu par Maia-3 à ce rating, dans le haut de la bande (top {tail} %).",
  "Clock flatness: time spent per move is unusually regular (CV {value}) — in the flattest {tail}% of the band.":
    "Platitude de l’horloge : le temps passé par coup est anormalement régulier (CV {value}) — dans les {tail} % les plus réguliers de la bande.",
  "Thinking time vs difficulty: the time spent barely follows how hard the position is (ρ {value}), in the top {tail}% of the reference pool.":
    "Temps de réflexion vs difficulté : le temps passé suit peu la difficulté de la position (ρ {value}), dans le haut du bassin de référence (top {tail} %).",
  "Engine-line deviations: {value} of imperfect moves still stayed inside the engine's top-3 lines, in the top {tail}% of the band.":
    "Imprécisions encore dans les lignes moteur : {value} des coups imparfaits restent dans les trois meilleures lignes du moteur, dans le haut de la bande (top {tail} %).",
  "Rating plausibility: {value} — above the absolute ceiling for ratings under 600.":
    "Plausibilité du rating : {value} — au-dessus du plafond absolu des ratings sous 600.",
  "Unrecognised signal {name}: {value} ({verdict}).":
    "Signal inconnu {name} : {value} ({verdict}).",
  "Loose pass: {level}": "Vérification souple : {level}",
  "Reference: ±{width} Elo around {center} · {slots} sides":
    "Référence : ±{width} Elo autour de {center} · {slots} côtés",
  "Each signal is compared with a pool of similar-rated players (±300 Elo, same time control when the band has enough of them). A p95 percentile means the player sits in the top of that band (5% above); an isolated timing or move-shape outlier stays clear — a non-clear verdict needs quality evidence (accuracy, perfect rate, Maia agreement or rating plausibility), alone or combined with supporting signals. The strict pass drives the coloured dot; the loose pass is shown only when it differs. One game proves nothing — this is a lead, not an accusation.":
    "Chaque signal est comparé à un bassin de joueurs de niveau similaire (±300 Elo, même cadence quand la bande en compte assez). Un percentile p95 signifie que le joueur est dans le haut de sa bande (5 % au-dessus) ; une anomalie isolée de temps ou de forme reste sans alerte — un verdict non clair demande des preuves de qualité (précision, coups parfaits, accord Maia ou plausibilité du rating), seules ou combinées à des signaux de soutien. Le verdict strict pilote le point coloré ; la vérification souple est affichée seulement si elle diffère. Une seule partie ne prouve rien — c’est un signal d’enquête, pas une accusation.",
});

const LEVEL_SHORT: Record<FairPlayLevel, string> = {
  clear: "no flags",
  watch: "worth a second look",
  suspicious: "suspicious",
  highly_suspicious: "highly suspicious",
  unknown: "not enough data",
};

type Role = "opponent" | "you";

interface SideEntry {
  fp: FairPlay;
  loose: FairPlay | null;
  role: Role;
}

function signalLabel(t: (key: string) => string, key: string): string {
  return key in SIGNAL_NAME ? t(SIGNAL_NAME[key]) : key;
}

function formatNumber(n: number, locale: string, digits = 1): string {
  return n.toLocaleString(locale, { maximumFractionDigits: digits });
}

export function formatSignalValue(
  key: string,
  s: FairPlaySignal,
  locale: string,
): string {
  if (s.value == null) return "—";
  switch (key) {
    case "midgame_accuracy":
      return `${formatNumber(s.value, locale, 1)} %`;
    case "perfect_rate":
    case "maia_agreement":
    case "engine_line_deviation":
      return `${formatNumber(s.value * 100, locale, 1)} %`;
    case "flat_clock":
      return s.value.toLocaleString(locale, {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
    case "fast_perfect_burst":
      return formatNumber(s.value, locale, 0);
    case "timing_vs_difficulty": {
      const formatted = s.value.toLocaleString(locale, {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
      return s.value > 0 ? `+${formatted}` : formatted;
    }
    case "rating_plausibility":
      if (s.ceiling_acc != null) {
        return `${formatNumber(s.value, locale, 1)} % (≤ ${formatNumber(s.ceiling_acc, locale, 1)} %)`;
      }
      if (s.ceiling_perfect != null) {
        return `${formatNumber(s.value * 100, locale, 1)} % (≤ ${formatNumber(s.ceiling_perfect * 100, locale, 1)} %)`;
      }
      return formatNumber(s.value, locale, 1);
    default:
      return formatNumber(s.value, locale, 2);
  }
}

function explainSide(
  fp: FairPlay,
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: string,
): string {
  if (fp.reason) return fp.reason;
  if (fp.level === "unknown") {
    return t("Not enough contested moves to judge this side — one game is a small sample.");
  }
  const firing = fp.signals.filter((s) => s.verdict !== "normal");
  if (firing.length === 0) {
    if (fp.level === "clear") {
      return t("Nothing stands out: no signal is above the thresholds for this rating band. The play looks normal for this level.");
    }
    return t("No signal above the threshold is recorded for this side.");
  }
  if (fp.level === "clear") {
    const names = firing.map((s) => signalLabel(t, s.key)).join(", ");
    return t(
      "No flag: {n} signal(s) sit above their individual threshold ({names}), but they do not meet the quality-evidence bar — isolated timing or move-shape outliers do not make a suspicious pattern.",
      { n: firing.length, names },
    );
  }
  const tail = (s: FairPlaySignal) =>
    s.percentile != null ? String(Math.max(1, 100 - s.percentile)) : "—";
  const reasons = firing.map((s) => {
    const value = formatSignalValue(s.key, s, locale);
    const pct = s.percentile != null ? String(s.percentile) : "—";
    switch (s.key) {
      case "fast_perfect_burst":
        return t(
          "Fast-perfect burst: {value} engine-perfect moves in a row, each in under 2.5 s — only the top {tail}% of similar-rated players do that.",
          { value, tail: tail(s) },
        );
      case "midgame_accuracy":
        return t(
          "Midgame accuracy: {value}, above {pct}% of players in the same rating band.",
          { value, pct },
        );
      case "perfect_rate":
        return t(
          "Engine-perfect moves: {value} of contested moves matched the engine's best move, putting the player in the top {tail}% of the band.",
          { value, tail: tail(s) },
        );
      case "maia_agreement":
        return t(
          "Maia-3 agreement: {value} of contested moves were the move Maia-3 expects at this rating, in the top {tail}% of the band.",
          { value, tail: tail(s) },
        );
      case "flat_clock":
        return t(
          "Clock flatness: time spent per move is unusually regular (CV {value}) — in the flattest {tail}% of the band.",
          { value, tail: tail(s) },
        );
      case "timing_vs_difficulty":
        return t(
          "Thinking time vs difficulty: the time spent barely follows how hard the position is (ρ {value}), in the top {tail}% of the reference pool.",
          { value, tail: tail(s) },
        );
      case "engine_line_deviation":
        return t(
          "Engine-line deviations: {value} of imperfect moves still stayed inside the engine's top-3 lines, in the top {tail}% of the band.",
          { value, tail: tail(s) },
        );
      case "rating_plausibility":
        return t(
          "Rating plausibility: {value} — above the absolute ceiling for ratings under 600.",
          { value },
        );
      default:
        return t("Unrecognised signal {name}: {value} ({verdict}).", {
          name: signalLabel(t, s.key), value, verdict: t(s.verdict),
        });
    }
  }).join(" ");
  if (firing.length < fp.signals.length) {
    return `${reasons} ${t("The other indicators are within the normal range.")}`;
  }
  return reasons;
}

function signalVerdictClass(verdict: FairPlaySignal["verdict"],
                            level: FairPlayLevel): string {
  if (level === "clear") return "text-muted-foreground";
  if (verdict === "strong") return "bg-[var(--error)]/10 text-[var(--error)]";
  if (verdict === "mild") return "bg-[var(--warning)]/15 text-[var(--warning)]";
  return "text-muted-foreground";
}

function signalVerdictLabel(
  t: (key: string) => string,
  verdict: FairPlaySignal["verdict"],
  level: FairPlayLevel,
): string {
  if (verdict === "normal") return t("in range");
  return level === "clear" ? t("isolated") : t(verdict);
}

/** Side-by-side fair-play breakdown for the game detail page: the same
 * signals and thresholds shown on both player cards, plus the plain-language
 * reason behind each verdict. Heuristics only — never an accusation. */
export function FairPlayBreakdown({ a }: { a: Analysis }) {
  const t = useT();
  const locale = useLocale();

  const entries: SideEntry[] = [];
  if (a.fair_play) {
    entries.push({ fp: a.fair_play, loose: a.fair_play_loose ?? null, role: "opponent" });
  }
  if (a.fair_play_self) {
    entries.push({ fp: a.fair_play_self, loose: a.fair_play_self_loose ?? null, role: "you" });
  }
  if (entries.length === 0) return null;

  const roleLabel = (role: Role) => role === "you" ? t("you") : t("opponent");
  const sideLabel = (side: FairPlay["side"]) =>
    side === "white" ? t("white") : side === "black" ? t("black") : null;
  const entryName = (entry: SideEntry) => {
    const side = entry.fp.side;
    const name = side ? a.players[side]?.name : null;
    return name ?? roleLabel(entry.role);
  };
  const shortLabel = (entry: SideEntry) => `${roleLabel(entry.role)} · ${entryName(entry)}`;

  const knownKeys = new Set(SIGNAL_GLOSSARY.map((g) => g.key));
  const signalKeys: string[] = [];
  for (const g of SIGNAL_GLOSSARY) {
    if (entries.some((e) => e.fp.signals.some((s) => s.key === g.key))) {
      signalKeys.push(g.key);
    }
  }
  for (const e of entries) {
    for (const s of e.fp.signals) {
      if (!knownKeys.has(s.key) && !signalKeys.includes(s.key)) signalKeys.push(s.key);
    }
  }
  const hasTwo = entries.length === 2;
  const gridClass = hasTwo
    ? "sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]"
    : "sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]";

  // Collapsed by default when nothing is flagged (strict or loose pass), so
  // a clean game stays compact; a flagged side keeps the full breakdown open.
  const flagged = (fp: FairPlay | null) =>
    fp != null && fp.level !== "clear" && fp.level !== "unknown";
  const defaultOpen = entries.some((e) => flagged(e.fp) || flagged(e.loose));
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();

  return (
    <Card data-testid="fair-play-breakdown">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">
          <button
            type="button"
            data-testid="fp-breakdown-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            title={t("show or hide the fair-play breakdown")}
            onClick={() => setOpen((v) => !v)}
            className="flex w-full items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ShieldAlert className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span>{t("Fair-play analysis")}</span>
            {!open && (
              <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-xs font-normal text-muted-foreground">
                {entries.map((entry) => (
                  <span key={entry.role} className="inline-flex items-center gap-1">
                    <span
                      className={`inline-block size-2 shrink-0 rounded-full ${FAIR_PLAY_DOT[entry.fp.level]}`}
                      aria-hidden
                    />
                    {roleLabel(entry.role)}: {t(LEVEL_SHORT[entry.fp.level])}
                  </span>
                ))}
              </span>
            )}
            {open
              ? <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden />
              : <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          </button>
        </CardTitle>
      </CardHeader>
      {open && (
      <CardContent id={bodyId} className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {t("Same signals and thresholds applied to both sides of this game — a clue to read, never a proof.")}
        </p>

        <div className={`grid gap-2 ${hasTwo ? "sm:grid-cols-2" : ""}`}>
          {entries.map((entry) => {
            const side = sideLabel(entry.fp.side);
            const band = entry.fp.reference.band;
            const looseDiffers = entry.loose != null && entry.loose.level !== entry.fp.level;
            return (
              <div key={entry.role} className="rounded-lg border bg-card/50 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    {roleLabel(entry.role)}
                  </span>
                  <span className="text-sm font-semibold">{entryName(entry)}</span>
                  {side && <span className="text-[11px] text-muted-foreground">({side})</span>}
                  <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium">
                    <span
                      className={`inline-block size-2.5 shrink-0 rounded-full ${FAIR_PLAY_DOT[entry.fp.level]}`}
                      aria-hidden
                    />
                    {t(FAIR_PLAY_LEVEL_TITLE[entry.fp.level])}
                  </span>
                </div>
                <p className="mt-1.5 text-xs">{explainSide(entry.fp, t, locale)}</p>
                {looseDiffers && entry.loose && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {t("Loose pass: {level}", {
                      level: t(LEVEL_SHORT[entry.loose.level]),
                    })}
                  </p>
                )}
                {band && (
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {t("Reference: ±{width} Elo around {center} · {slots} sides", {
                      width: band.width,
                      center: band.center,
                      slots: band.slots.toLocaleString(locale),
                    })}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {signalKeys.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <div className={`hidden px-2 text-[11px] text-muted-foreground sm:grid sm:items-center sm:gap-2 ${gridClass}`}>
              <div>{t("Signal")}</div>
              {entries.map((entry) => (
                <div key={entry.role} className="min-w-0 truncate">
                  {shortLabel(entry)}
                </div>
              ))}
            </div>
            {signalKeys.map((key) => {
              const rowFlagged = entries.some((e) =>
                e.fp.level !== "clear"
                && e.fp.signals.some((s) => s.key === key && s.verdict !== "normal"));
              return (
                <div
                  key={key}
                  data-testid={`fp-signal-${key}`}
                  className={`grid gap-1.5 rounded-md border px-2 py-1.5 sm:items-center sm:gap-2 ${gridClass} ${
                    rowFlagged ? "border-[var(--warning)]/40 bg-[var(--warning)]/5" : ""
                  }`}
                >
                  <div className="text-xs font-medium">{signalLabel(t, key)}</div>
                  {entries.map((entry) => {
                    const s = entry.fp.signals.find((x) => x.key === key);
                    return (
                      <div key={entry.role} className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                        <span className="text-[10px] text-muted-foreground sm:hidden">
                          {shortLabel(entry)}:
                        </span>
                        {s ? (
                          <>
                            <span>{formatSignalValue(key, s, locale)}</span>
                            {s.percentile != null && (
                              <span className="text-muted-foreground">p{s.percentile}</span>
                            )}
                            <span className={`rounded px-1 py-0.5 text-[10px] font-medium ${signalVerdictClass(s.verdict, entry.fp.level)}`}>
                              {signalVerdictLabel(t, s.verdict, entry.fp.level)}
                            </span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}

        <How storeKey="chessstats.how.fairplay">
          <Def term={t("how to read this")}>
            {t("Each signal is compared with a pool of similar-rated players (±300 Elo, same time control when the band has enough of them). A p95 percentile means the player sits in the top of that band (5% above); an isolated timing or move-shape outlier stays clear — a non-clear verdict needs quality evidence (accuracy, perfect rate, Maia agreement or rating plausibility), alone or combined with supporting signals. The strict pass drives the coloured dot; the loose pass is shown only when it differs. One game proves nothing — this is a lead, not an accusation.")}
          </Def>
          {signalKeys.map((key) => {
            const g = SIGNAL_GLOSSARY.find((x) => x.key === key);
            return (
              <Def key={key} term={signalLabel(t, key)}>
                {g ? t(g.desc) : key}
              </Def>
            );
          })}
        </How>
      </CardContent>
      )}
    </Card>
  );
}
