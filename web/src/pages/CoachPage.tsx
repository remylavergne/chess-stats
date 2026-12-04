import { useEffect, useState } from "react";
import { usePersistentState } from "@/lib/store";
import { api, type Report } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Md } from "@/components/markdown";
import { registerFr, useLocale, useT } from "@/lib/i18n";

const DAY_OPTS = [7, 30, 90];

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // page header
  "Coach — your last {days} days": "Coach — vos {days} derniers jours",
  // split around the <em>, matching the three JSX text nodes
  "A periodic form report: results, rating, accuracy and your worst moves":
    "Un rapport régulier sur votre forme : résultats, Elo, précision et vos pires coups",
  " in the selected window": " sur la période choisie",
  ", judged by the engine and narrated by Qwen Flash. This is the time axis — the Patterns page covers the timeless one (which situation types hurt you across all games). Every claim traces to the stored stats snapshot fed to the model.":
    ", jugés par le moteur et racontés par Qwen Flash. C’est l’axe temporel — la page Habitudes couvre l’axe intemporel (quels types de situation vous pénalisent sur toutes vos parties). Chaque affirmation renvoie à l’instantané de stats stocké transmis au modèle.",
  window: "période",
  "analyzing…": "analyse…",
  "↻ regenerate": "↻ régénérer",
  "Generate report": "Générer le rapport",
  // how to read this
  "what the model sees": "ce que voit le modèle",
  "a stats snapshot for the window you picked: results, rating and accuracy (this window vs the one before), your best/worst situation patterns and openings, phase and clock breakdowns, and your costliest window blunders with the engine's alternatives — never raw move lists; the writing model is whatever you configured in Settings.":
    "un instantané de stats sur la période que vous avez choisie : résultats, Elo et précision (cette période vs la précédente), vos meilleurs/pires schémas de situation et ouvertures, les répartitions par phase et par cadence, et les gaffes qui vous ont le plus coûté sur la période avec les alternatives du moteur — jamais de listes brutes de coups ; le modèle de rédaction est celui que vous avez réglé dans Réglages.",
  regenerating: "régénérer",
  "writes a fresh report from the current snapshot; the stored one is replaced. The window you generate with is baked into the saved report's period.":
    "écrit un rapport neuf à partir de l’instantané actuel ; le rapport stocké est remplacé. La période choisie au moment de la génération est gravée dans la période du rapport sauvegardé.",
  // stored report card
  "Coach report": "Rapport du coach",
  "period {from} → {to}": "période {from} → {to}",
  // empty state
  "no report yet — pick a window and generate. Takes about a minute.":
    "pas encore de rapport — choisissez une période puis générez. Environ une minute.",
});

export function CoachPage({ user }: { user: string }) {
  const t = useT();
  const locale = useLocale();
  const [rep, setRep] = useState<Report | null>(null);
  const [days, setDays] = usePersistentState("chessstats.coach.days", 30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api.reportLatest(user).then(setRep).catch(() => {}); }, [user]);

  async function generate() {
    setBusy(true); setErr(null);
    try {
      setRep(await api.reportGenerate(user, days));
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Coach — your last {days} days", { days })}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("A periodic form report: results, rating, accuracy and your worst moves")}
          <em>{t(" in the selected window")}</em>{t(", judged by the engine and narrated by Qwen Flash. This is the time axis — the Patterns page covers the timeless one (which situation types hurt you across all games). Every claim traces to the stored stats snapshot fed to the model.")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label={t("window")} value={String(days)}
                   onChange={(v) => setDays(Number(v))}
                   options={DAY_OPTS.map((d) => ({ v: String(d), label: `${d}d` }))} />
        <Button onClick={generate} disabled={busy}>
          {busy ? t("analyzing…") : rep ? t("↻ regenerate") : t("Generate report")}
        </Button>
        {rep && !busy && (
          <span className="ml-auto text-xs text-muted-foreground">
            {rep.model} · {new Date(rep.created_utc).toLocaleString(locale)}
          </span>
        )}
      </div>
      {err && <p className="text-sm text-destructive">{err}</p>}
      <How storeKey="chessstats.how.coach">
        <Def term="what the model sees">{t("a stats snapshot for the window you picked: results, rating and accuracy (this window vs the one before), your best/worst situation patterns and openings, phase and clock breakdowns, and your costliest window blunders with the engine's alternatives — never raw move lists; the writing model is whatever you configured in Settings.")}</Def>
        <Def term="regenerating">{t("writes a fresh report from the current snapshot; the stored one is replaced. The window you generate with is baked into the saved report's period.")}</Def>
      </How>
      {rep ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{rep.title ?? t("Coach report")}</CardTitle>
            <p className="text-xs text-muted-foreground">
              {t("period {from} → {to}", {
                from: new Date(rep.period_start_utc).toLocaleDateString(locale),
                to: new Date(rep.period_end_utc).toLocaleDateString(locale),
              })}
            </p>
          </CardHeader>
          <CardContent>
            <Md md={rep.report_md} />
          </CardContent>
        </Card>
      ) : !busy && !err && (
        <p className="text-sm text-muted-foreground">
          {t("no report yet — pick a window and generate. Takes about a minute.")}
        </p>
      )}
    </div>
  );
}
