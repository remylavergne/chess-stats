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
import { ShieldAlert } from "lucide-react";

registerFr({
  "Fair-play analysis": "Analyse fair-play",
  "Same signals and thresholds applied to both sides of this game — a clue to read, never a proof.":
    "Les mêmes signaux et seuils appliqués aux deux camps de cette partie — un indice à lire, jamais une preuve.",
  Signal: "Signal",
  you: "vous",
  opponent: "adversaire",
  white: "blancs",
  black: "noirs",
  "in range": "dans la norme",
  "no flags": "sans alerte",
  "worth a second look": "à regarder",
  suspicious: "suspect",
  "highly suspicious": "très suspect",
  "not enough data": "données insuffisantes",
  "No signal is above its threshold — everything sits in the normal range.":
    "Aucun signal ne dépasse son seuil — tout est dans la norme.",
  "Not enough moves or data to judge this side.":
    "Pas assez de coups ou de données pour juger ce côté.",
  "Verdict “{level}”: {signals}. Other signals are in the normal range.":
    "Verdict « {level} » : {signals}. Les autres signaux restent dans la norme.",
  "Verdict “{level}”: {signals}.": "Verdict « {level} » : {signals}.",
  "Verdict “{level}”.": "Verdict « {level} ».",
  "Loose pass: {level}": "Vérification souple : {level}",
  "Reference: ±{width} Elo around {center} · {slots} sides":
    "Référence : ±{width} Elo autour de {center} · {slots} côtés",
  "Each signal is compared with a pool of similar-rated players (±300 Elo). A p95 percentile means the player sits in the top of that band (5% above); only a signal outside the normal range moves the verdict to “worth a second look” or worse. The strict pass drives the coloured dot; the loose pass is shown only when it differs. One game proves nothing — this is a lead, not an accusation.":
    "Chaque signal est comparé à un bassin de joueurs de niveau similaire (±300 Elo). Un percentile p95 signifie que le joueur est dans le haut de sa bande (5 % au-dessus) ; seul un signal qui sort de la norme fait passer le verdict à « à regarder » ou plus. Le verdict strict pilote le point coloré ; la vérification souple est affichée seulement si elle diffère. Une seule partie ne prouve rien — c’est un signal d’enquête, pas une accusation.",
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
  if (fp.level === "unknown") return t("Not enough moves or data to judge this side.");
  const level = t(LEVEL_SHORT[fp.level]);
  const firing = fp.signals.filter((s) => s.verdict !== "normal");
  if (firing.length === 0) {
    if (fp.level === "clear") {
      return t("No signal is above its threshold — everything sits in the normal range.");
    }
    return t("Verdict “{level}”.", { level });
  }
  const details = firing.map((s) => {
    const value = formatSignalValue(s.key, s, locale);
    const pct = s.percentile != null ? ` p${s.percentile}` : "";
    return `${signalLabel(t, s.key)} ${value}${pct} (${t(s.verdict)})`;
  }).join("; ");
  if (firing.length < fp.signals.length) {
    return t(
      "Verdict “{level}”: {signals}. Other signals are in the normal range.",
      { level, signals: details },
    );
  }
  return t("Verdict “{level}”: {signals}.", { level, signals: details });
}

function signalVerdictClass(verdict: FairPlaySignal["verdict"]): string {
  if (verdict === "strong") return "bg-[var(--error)]/10 text-[var(--error)]";
  if (verdict === "mild") return "bg-[var(--warning)]/15 text-[var(--warning)]";
  return "text-muted-foreground";
}

function signalVerdictLabel(
  t: (key: string) => string,
  verdict: FairPlaySignal["verdict"],
): string {
  return verdict === "normal" ? t("in range") : t(verdict);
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

  return (
    <Card data-testid="fair-play-breakdown">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <ShieldAlert className="size-4 text-muted-foreground" aria-hidden />
          {t("Fair-play analysis")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
                e.fp.signals.some((s) => s.key === key && s.verdict !== "normal"));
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
                            <span className={`rounded px-1 py-0.5 text-[10px] font-medium ${signalVerdictClass(s.verdict)}`}>
                              {signalVerdictLabel(t, s.verdict)}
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
            {t("Each signal is compared with a pool of similar-rated players (±300 Elo). A p95 percentile means the player sits in the top of that band (5% above); only a signal outside the normal range moves the verdict to “worth a second look” or worse. The strict pass drives the coloured dot; the loose pass is shown only when it differs. One game proves nothing — this is a lead, not an accusation.")}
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
    </Card>
  );
}
