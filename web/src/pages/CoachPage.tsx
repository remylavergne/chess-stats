import { useEffect, useState } from "react";
import { usePersistentState } from "@/lib/store";
import { api, type Report, type HistoryItem } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Md } from "@/components/markdown";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDate, formatDateTime } from "@/lib/date";
import { RefreshCw } from "lucide-react";
import { useActivity } from "@/components/ActivityIndicator";

const DAY_OPTS = [7, 30, 90];

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // page header
  "Coach — your last {days} days": "Coach — vos {days} derniers jours",
  // split around the <em>, matching the three JSX text nodes
  "A periodic form report: results, rating, accuracy and your worst moves":
    "Un rapport régulier sur votre forme : résultats, Elo, précision et vos pires coups",
  " in the selected window": " sur la période choisie",
  ", judged by the engine and narrated by the configured chat model. This is the time axis — the Patterns page covers the timeless one (which situation types hurt you across all games). Every claim traces to the stored stats snapshot fed to the model.":
    ", jugés par le moteur et racontés par le modèle de chat configuré. C’est l’axe temporel — la page Habitudes couvre l’axe intemporel (quels types de situation vous pénalisent sur toutes vos parties). Chaque affirmation renvoie à l’instantané de stats stocké transmis au modèle.",
  window: "période",
  "analyzing…": "analyse…",
  "regenerate": "régénérer",
  "Generate report": "Générer le rapport",
  "coach is writing the report…": "le coach rédige le rapport…",
  "coach report ready": "rapport du coach prêt",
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
  // progress + history
  progress: "progression",
  "win rate": "taux de victoires",
  blunders: "gaffes",
  "past reports": "rapports précédents",
  focus: "focus",
  latest: "dernier",
  // empty state
  "no report yet — pick a window and generate. Takes about a minute.":
    "pas encore de rapport — choisissez une période puis générez. Environ une minute.",
  "worst moves in this window": "pires coups de la période",
  blunder: "gaffe",
  mistake: "erreur",
  "engine best:": "meilleur coup :",
  "view game": "voir la partie",
  "analyze moment": "analyser le moment",
});

// Inline sparkline: one polyline over `vals` (oldest→newest), scaled to the
// series' own min/max; null points are skipped. Renders nothing below 2 points.
function Spark({ vals, stroke }: { vals: (number | null)[]; stroke: string }) {
  const pts = vals.filter((v): v is number => v != null);
  if (pts.length < 2) return null;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const W = 132, H = 30, P = 3;
  const step = (W - 2 * P) / (vals.length - 1);
  const path = vals
    .map((v, i) => {
      if (v == null) return null;
      const x = P + i * step;
      const y = H - P - ((v - min) / span) * (H - 2 * P);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .filter((p): p is string => p != null)
    .join(" ");
  return (
    <svg width={W} height={H} aria-hidden="true">
      <polyline points={path} fill="none" stroke={stroke} strokeWidth="1.5"
                strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function CoachPage({ user, onOpen }: {
  user: string; onOpen: (id: number, focusPly?: number | null) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [rep, setRep] = useState<Report | null>(null);
  const [hist, setHist] = useState<HistoryItem[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [days, setDays] = usePersistentState("chessstats.coach.days", 30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.reportLatest(user).then(setRep).catch(() => {});
    api.reportHistory(user).then(setHist).catch(() => {});
  }, [user]);

  async function generate() {
    setBusy(true); setErr(null);
    try {
      const r = await activity.run({
        label: t("coach is writing the report…"),
        done: t("coach report ready"),
        target: { kind: "tab", tab: "coach" },
      }, () => api.reportGenerate(user, days));
      setRep(r);
      setSel(null);
      api.reportHistory(user).then(setHist).catch(() => {});
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  const shown = sel != null ? hist.find((h) => h.id === sel) ?? null : null;
  const shownMd = shown?.report_md ?? rep?.report_md ?? null;
  const periodStart = shown ? shown.period_start_utc : rep?.period_start_utc;
  const periodEnd = shown ? shown.period_end_utc : rep?.period_end_utc;
  const oldestFirst = [...hist].reverse();
  const blunders = shown?.top_blunders ?? rep?.top_blunders ?? [];

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Coach — your last {days} days", { days })}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("A periodic form report: results, rating, accuracy and your worst moves")}
          <em>{t(" in the selected window")}</em>{t(", judged by the engine and narrated by the configured chat model. This is the time axis — the Patterns page covers the timeless one (which situation types hurt you across all games). Every claim traces to the stored stats snapshot fed to the model.")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label={t("window")} value={String(days)}
                   onChange={(v) => setDays(Number(v))}
                   options={DAY_OPTS.map((d) => ({ v: String(d), label: `${d}d` }))} />
        <Button onClick={generate} disabled={busy}>
          {busy ? t("analyzing…") : rep ? <><RefreshCw />{t("regenerate")}</> : t("Generate report")}
        </Button>
        {rep && !busy && (
          <span className="ml-auto text-xs text-muted-foreground">
            {rep.model} · {formatDateTime(rep.created_utc, locale)}
          </span>
        )}
      </div>
      {err && <p className="text-sm text-destructive">{err}</p>}
      <How storeKey="chessstats.how.coach">
        <Def term="what the model sees">{t("a stats snapshot for the window you picked: results, rating and accuracy (this window vs the one before), your best/worst situation patterns and openings, phase and clock breakdowns, and your costliest window blunders with the engine's alternatives — never raw move lists; the writing model is whatever you configured in Settings.")}</Def>
        <Def term="regenerating">{t("writes a fresh report from the current snapshot; the stored one is replaced. The window you generate with is baked into the saved report's period.")}</Def>
      </How>

      {hist.length > 1 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{t("progress")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0 flex flex-wrap gap-8">
            <div className="flex flex-col gap-1">
              <span className="text-xs uppercase tracking-wide text-muted-foreground">{t("win rate")}</span>
              <Spark vals={oldestFirst.map((h) => h.win_rate)} stroke="var(--success)" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs uppercase tracking-wide text-muted-foreground">{t("blunders")}</span>
              <Spark vals={oldestFirst.map((h) => h.blunders)} stroke="var(--warning)" />
            </div>
          </CardContent>
        </Card>
      )}

      {hist.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">{t("past reports")}</span>
          <div className="flex flex-wrap gap-1.5">
            {hist.map((h) => (
              <button key={h.id} onClick={() => setSel(h.id)}
                      className={`rounded-md px-2 py-1 text-xs ring-1 transition-colors ${sel === h.id ? "bg-accent text-accent-foreground ring-transparent" : "ring-foreground/10 hover:bg-muted"}`}>
                {formatDate(h.period_end_utc)}
                {h.win_rate != null && <span className={sel === h.id ? "" : "text-muted-foreground"}> · {h.win_rate}%</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {shownMd ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{(shown?.title ?? rep?.title) ?? t("Coach report")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              {periodStart != null && periodEnd != null && (
                <p className="text-xs text-muted-foreground">
                  {t("period {from} → {to}", {
                    from: formatDate(periodStart),
                    to: formatDate(periodEnd),
                  })}
                </p>
              )}
              {sel != null && (
                <button onClick={() => setSel(null)}
                        className="text-xs underline underline-offset-2 text-muted-foreground hover:text-foreground">
                  {t("latest")}
                </button>
              )}
            </div>
            {shown?.focus && (
              <p className="text-xs">
                <span className="font-semibold">{t("focus")}: </span>
                {shown.focus}
              </p>
            )}
          </CardHeader>
          <CardContent>
            <Md md={shownMd} />
          </CardContent>
        </Card>
      ) : !busy && !err && (
        <p className="text-sm text-muted-foreground">
          {t("no report yet — pick a window and generate. Takes about a minute.")}
        </p>
      )}
      {blunders.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{t("worst moves in this window")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0 flex flex-col gap-2">
            {blunders.map((b, i) => (
              <div key={`${b.game}-${b.ply}-${i}`}
                   className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="font-semibold">{b.san}</span>
                <span className="text-xs text-muted-foreground">
                  {t(b.label)}{b.wc_loss_pct != null && ` · -${b.wc_loss_pct}%`}
                </span>
                {b.engine_best_san && (
                  <span className="text-xs text-muted-foreground">
                    {t("engine best:")} {b.engine_best_san}
                  </span>
                )}
                <span className="ml-auto flex gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => onOpen(b.game)}>
                    {t("view game")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onOpen(b.game, b.ply)}>
                    {t("analyze moment")}
                  </Button>
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}