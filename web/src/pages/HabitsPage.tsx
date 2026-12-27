import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api, LABELS,
  type HabitCluster, type PatternsOverview, type PatternsSummary, type PatternReport,
} from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile } from "@/components/StatTile";
import { Segmented, type SegOpt } from "@/components/Segmented";
import { Def, How } from "@/components/How";
import { Board } from "@/components/Board";
import { Md } from "@/components/markdown";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDate, formatDateTime } from "@/lib/date";
import { usePersistentState } from "@/lib/store";
import { AlertTriangle, ArrowRight, Clock, Layers, LayoutGrid, RefreshCw } from "lucide-react";
import { useActivity } from "@/components/ActivityIndicator";

type Tx = (en: string, vars?: Record<string, string | number>) => string;

const MINI = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"] as const;

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // engine label names (same values as the viewer components; last-wins merge)
  Blunder: "Gaffe", Mistake: "Erreur", Inaccuracy: "Imprécision",
  Dubious: "Douteux", Good: "Bon", Excellent: "Excellent",
  Best: "Meilleur", Brilliant: "Magnifique",
  // error-share strip (LabelBar tooltips)
  "{total} moves": "{total} coups",
  "{label}: {n}": "{label} : {n}",
  // coach pattern report — empty state
  "Coach's pattern diagnosis": "Le diagnostic du coach sur vos habitudes",
  "The configured chat model reads the stats below — every cluster's accuracy, error rate and the engine alternatives to your worst moves — and writes where your mistakes come from and how to drill them. One analysis over all your analyzed games; takes about a minute.":
    "Le modèle de chat configuré lit les statistiques ci-dessous — pour chaque groupe, la précision, le taux d’erreur et les alternatives du moteur à vos pires coups — puis écrit d’où viennent vos erreurs et comment les travailler. Une seule analyse sur toutes vos parties analysées ; environ une minute.",
  "analyzing patterns…": "analyse des habitudes…",
  "patterns report ready": "rapport sur les habitudes prêt",
  "Generate deep analysis": "Lancer l’analyse approfondie",
  // coach pattern report — stored report
  "Pattern report": "Rapport d’habitudes",
  "clusters or games changed since — regenerate": "groupes ou parties modifiés depuis — régénérer",
  "analyzing…": "analyse…",
  "redo": "refaire",
  // page header
  "Patterns — where your mistakes live": "Habitudes — où vivent vos erreurs",
  "Every position you reached is fingerprinted (material, hanging pieces, pins, forks, pawn structure, king safety, phase) and grouped into recurring situation types by a deterministic clustering pass. The numbers below come straight from the engine labels; only the prose diagnosis is written by the configured chat model.":
    "Chaque position que vous avez atteinte est encodée (matériel, pièces en prise, clouages, fourchettes, structure de pions, sécurité du roi, phase) puis regroupée en types de situation récurrents par un passage de regroupement déterministe. Les chiffres ci-dessous viennent directement des étiquettes du moteur ; seul le diagnostic en prose est écrit par le modèle de chat configuré.",
  "loading patterns…": "chargement des habitudes…",
  // KPI tiles
  "situation types": "types de situation",
  "positions clustered": "positions regroupées",
  "error rate — your moves": "taux d'erreur — vos coups",
  "last grouping": "dernier regroupage",
  "{n} of {m} of your moves in clusters": "{n} de vos {m} coups dans les groupes",
  "blunders + mistakes, all your moves": "gaffes + erreurs, tous vos coups",
  "up to date": "à jour",
  "{n} games since the grouping": "{n} parties depuis le regroupage",
  "{n} game since the grouping": "{n} partie depuis le regroupage",
  // coverage / re-fit
  "{n} games played since the last grouping are not included.":
    "{n} parties jouées depuis le dernier regroupage ne sont pas incluses.",
  "{n} game played since the last grouping is not included.":
    "{n} partie jouée depuis le dernier regroupage n'est pas incluse.",
  "last grouping attempt failed: {e}": "dernière tentative de regroupage échouée : {e}",
  "Re-fit now": "Regrouper maintenant",
  "Run grouping": "Lancer le regroupage",
  "re-fitting…": "regroupage…",
  "re-fit is taking longer than expected — try again later":
    "le regroupage prend plus de temps que prévu — réessayez plus tard",
  "Embeddings are disabled in Settings — patterns cannot be re-fitted.":
    "Les embeddings sont désactivés dans les réglages — impossible de regrouper.",
  "no pattern clusters yet — analyze your games and run the grouping.":
    "aucun groupe d'habitudes pour l'instant — analysez vos parties puis lancez le regroupage.",
  // sort control
  "sort": "tri",
  "by damage": "par dégâts",
  "by error rate": "par taux d'erreur",
  "by volume": "par volume",
  // how to read this
  "one card per situation type": "une carte par type de situation",
  "the clustering pass groups positions that feel alike — same kind of middlegame, same pawn structure, same tactic motifs present — so a weakness is tied to a TYPE of position, not to one random game.":
    "le regroupement réunit les positions qui se ressemblent — même genre de milieu de jeu, même structure de pions, mêmes motifs tactiques présents — ainsi une faiblesse est liée à un TYPE de position, pas à une partie prise au hasard.",
  "the coloured strip": "la bande colorée",
  "every move you made in those positions, by engine label — the same colours as everywhere in the app (red blunder → green best). How thick the red end is is the cluster's error profile.":
    "chacun de vos coups dans ces positions, classé par l’étiquette du moteur — les mêmes couleurs que partout dans l’application (gaffe en rouge → meilleur coup en vert). L’épaisseur du côté rouge, c’est le profil d’erreur du groupe.",
  "N here vs X% overall": "N ici vs X % en moyenne",
  "your blunder+mistake share inside this type versus your average across all types. Red means you are genuinely worse in these positions — that is a training target; green means you handle this type at least as well as an average position of yours.":
    "votre part de gaffes+erreurs dans ce type comparée à votre moyenne sur tous les types. Rouge : vous êtes réellement plus faible dans ces positions — c’est une cible d’entraînement ; vert : vous gérez ce type au moins aussi bien qu’une position moyenne chez vous.",
  "the little boards": "les petits échiquiers",
  "real moments from your own games in this cluster — click one to open that game at the engine view.":
    "de vrais moments de vos propres parties dans ce groupe — cliquez sur l’un pour ouvrir cette partie dans la vue moteur.",
  "damage = total win-chance points lost inside this type — the sort that matches the coach's weakness order.":
    "dégâts = total des points de chance de gain perdus dans ce type — le tri qui correspond à l'ordre des faiblesses du coach.",
  // cluster cards
  "{positions} positions · {moves} of your moves": "{positions} positions · {moves} de vos coups",
  "{big} big errors — {big_rate}% here vs {baseline}% overall":
    "{big} grosses erreurs — {big_rate} % ici vs {baseline} % en moyenne",
  "{acc}% accuracy": "{acc} % de précision",
  "damage {n}": "dégâts {n}",
  "open game {id}": "ouvrir la partie {id}",
  "game {id} · move {n}": "partie {id} · coup {n}",
  // cluster -> drill bridge
  "Drill this pattern": "Entraîner ce motif",
  "put this cluster's worst positions at the front of your drill queue":
    "mettre les pires positions de ce groupe en tête de votre file de drill",
  "{n} positions in your drill queue": "{n} positions dans votre file de drill",
  "open drills": "ouvrir les drills",
  "no drillable position in this cluster": "aucune position entraînable dans ce groupe",
  "could not queue for drills — try again": "impossible de mettre en file — réessayez",
});

function rateColor(rate: number, baseline: number): string {
  const rel = rate - baseline;
  if (rel > 5) return "var(--error)";
  if (rel > 0) return "var(--warning)";
  return "var(--success)";
}

function sortOpts(t: Tx): SegOpt[] {
  return [
    { v: "damage", label: t("by damage"), title: t("damage = total win-chance points lost inside this type — the sort that matches the coach's weakness order.") },
    { v: "rate", label: t("by error rate") },
    { v: "volume", label: t("by volume") },
  ];
}

function LabelBar({ labels }: { labels: Record<string, number> }) {
  const t = useT();
  const total = MINI.reduce((s, l) => s + (labels[l] ?? 0), 0);
  return (
    <div className="flex h-2 rounded overflow-hidden bg-border" title={t("{total} moves", { total })}>
      {MINI.map((l) => {
        const n = labels[l] ?? 0;
        if (!n) return null;
        return (
          <div key={l} style={{ width: `${(100 * n) / total}%`, background: LABELS[l].bg }}
               title={t("{label}: {n}", { label: t(LABELS[l].name), n })} />
        );
      })}
    </div>
  );
}

function PatternReportCard({ user, report, onGenerated }: {
  user: string; report: PatternReport | null; onGenerated: (r: PatternReport) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function generate(regenerate: boolean) {
    setBusy(true); setErr(null);
    try {
      const r = await activity.run({
        label: t("analyzing patterns…"),
        done: t("patterns report ready"),
        target: { kind: "tab", tab: "patterns" },
      }, () => api.patternReportGenerate(user, regenerate));
      onGenerated(r);
    } catch (e) { setErr(String(e)); }
    finally { setBusy(false); }
  }

  if (!report) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Coach's pattern diagnosis")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {t("The configured chat model reads the stats below — every cluster's accuracy, error rate and the engine alternatives to your worst moves — and writes where your mistakes come from and how to drill them. One analysis over all your analyzed games; takes about a minute.")}
          </p>
          {err && <p className="text-sm" style={{ color: "var(--error)" }}>{err}</p>}
          <div><Button size="sm" onClick={() => generate(false)} disabled={busy}>
            {busy ? t("analyzing patterns…") : t("Generate deep analysis")}
          </Button></div>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card className={report.stale ? "ring-1 ring-[var(--warning)]" : ""}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 flex-wrap text-base">
          <span>{report.title ?? t("Pattern report")}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {report.model} · {formatDateTime(report.updated_utc, locale)}
          </span>
          {report.stale && (
            <span className="text-xs font-normal" style={{ color: "var(--warning)" }}>
              {t("clusters or games changed since — regenerate")}
            </span>
          )}
          <Button size="sm" variant="outline" className="ml-auto"
                  onClick={() => generate(true)} disabled={busy}>
            {busy ? t("analyzing…") : <><RefreshCw />{t("redo")}</>}
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {err && <p className="text-sm mb-2" style={{ color: "var(--error)" }}>{err}</p>}
        <Md md={report.body_md} />
      </CardContent>
    </Card>
  );
}


function ClusterDrillButton({ user, samples, onGoDrills }: {
  user: string; samples: HabitCluster["samples"]; onGoDrills?: () => void }) {
  const t = useT();
  const [done, setDone] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  async function drill() {
    setBusy(true);
    try {
      const r = await api.drillsFocus(user,
        samples.map((s) => ({ game_id: s.game_id, ply: s.ply })));
      setDone(r.boosted);
    } catch {
      setDone(-1);
    } finally {
      setBusy(false);
    }
  }
  if (done === -1) {
    return <span className="text-xs" style={{ color: "var(--error)" }}>
      {t("could not queue for drills — try again")}
    </span>;
  }
  if (done != null) {
    return (
      <span className="flex items-center gap-2 text-xs" style={{ color: "var(--success)" }}>
        {done > 0
          ? t("{n} positions in your drill queue", { n: done })
          : t("no drillable position in this cluster")}
        {done > 0 && onGoDrills && (
          <Button size="sm" variant="outline" onClick={onGoDrills}>
            {t("open drills")}<ArrowRight />
          </Button>
        )}
      </span>
    );
  }
  return <Button size="sm" variant="outline" onClick={drill} disabled={busy}
                 title={t("put this cluster's worst positions at the front of your drill queue")}>
    {t("Drill this pattern")}
  </Button>;
}


function CoverageBanner({ summary, fitting, fitErr, onRefit }: {
  summary: PatternsSummary; fitting: boolean; fitErr: string | null;
  onRefit: () => void;
}) {
  const t = useT();
  if (summary.types > 0 && summary.missing_games === 0 && !summary.embed_error) return null;
  const singular = summary.missing_games === 1;
  return (
    <div className="rounded-xl ring-1 ring-[var(--warning)]/50 bg-[var(--warning)]/10 px-4 py-3 flex items-center gap-3 flex-wrap text-sm">
      <AlertTriangle className="size-4 shrink-0" style={{ color: "var(--warning)" }} />
      <div className="min-w-0 flex-1">
        {summary.types === 0 && (
          <span>{t("no pattern clusters yet — analyze your games and run the grouping.")}</span>
        )}
        {summary.types > 0 && summary.missing_games > 0 && (
          <span>
            {singular
              ? t("{n} game played since the last grouping is not included.", { n: summary.missing_games })
              : t("{n} games played since the last grouping are not included.", { n: summary.missing_games })}
          </span>
        )}
        {summary.embed_error && (
          <span className="block text-xs text-muted-foreground break-all">
            {t("last grouping attempt failed: {e}", { e: summary.embed_error })}
          </span>
        )}
        {fitErr && fitErr !== summary.embed_error && (
          <span className="block text-xs" style={{ color: "var(--error)" }}>{fitErr}</span>
        )}
      </div>
      {summary.embed_url_set ? (
        <Button size="sm" variant="outline" onClick={onRefit} disabled={fitting}>
          {fitting ? t("re-fitting…") : summary.types === 0 ? t("Run grouping") : t("Re-fit now")}
        </Button>
      ) : (
        <span className="text-xs text-muted-foreground">
          {t("Embeddings are disabled in Settings — patterns cannot be re-fitted.")}
        </span>
      )}
    </div>
  );
}


export function HabitsPage({ user, onOpen, onGoDrills }: {
  user: string; onOpen: (id: number, focusPly?: number | null) => void;
  onGoDrills?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [ov, setOv] = useState<PatternsOverview | null>(null);
  const [report, setReport] = useState<PatternReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = usePersistentState("chessstats.patterns.sort", "damage");
  const [fitting, setFitting] = useState(false);
  const [fitErr, setFitErr] = useState<string | null>(null);

  const load = useCallback(() => {
    api.patterns(user).then((d) => { setOv(d); setError(null); })
      .catch((e) => setError(String(e)));
    api.patternReport(user).then(setReport).catch(() => {});
  }, [user]);

  useEffect(() => { load(); }, [load]);

  async function refit() {
    setFitting(true); setFitErr(null);
    try {
      const start = await api.habitFit(user);
      activity.poke();            // show the habit_fit chip right away
      for (let i = 0; i < 200; i++) {
        const j = await api.job(start.job_id);
        if (j.status === "complete") { load(); return; }
        if (j.status === "failed" || j.status === "cancelled") {
          setFitErr(j.error || j.status);
          return;
        }
        await new Promise<void>((r) => setTimeout(r, 1500));
      }
      setFitErr(t("re-fit is taking longer than expected — try again later"));
    } catch (e) {
      setFitErr(String(e));
    } finally {
      setFitting(false);
    }
  }

  const clusters = ov?.clusters ?? null;
  const summary = ov?.summary ?? null;
  // one baseline everywhere: the account's own labeled moves (same number
  // the LLM report is given)
  const baseline = summary?.big_rate ?? 0;

  const sorted = useMemo(() => {
    if (!clusters) return [];
    const list = [...clusters];
    if (sort === "rate") list.sort((a, b) => b.big_rate - a.big_rate || b.big - a.big);
    else if (sort === "volume") list.sort((a, b) => b.moves - a.moves);
    else list.sort((a, b) => b.damage - a.damage || b.big_rate - a.big_rate);
    return list;
  }, [clusters, sort]);

  const fmtRate = (v: number) =>
    v.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // DD/MM/YYYY → "08/12" + year "2026": the date tile is half-width on
  // mobile, so the big value stays short and the year moves to the sub-line
  const fitStr = summary?.fit_utc ? formatDate(summary.fit_utc) : null;
  const fitShort = fitStr ? fitStr.slice(0, 5) : "—";
  const fitYear = fitStr ? fitStr.slice(6) : "";

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Patterns — where your mistakes live")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("Every position you reached is fingerprinted (material, hanging pieces, pins, forks, pawn structure, king safety, phase) and grouped into recurring situation types by a deterministic clustering pass. The numbers below come straight from the engine labels; only the prose diagnosis is written by the configured chat model.")}
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!ov && !error && <p className="text-sm text-muted-foreground">{t("loading patterns…")}</p>}

      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatTile label={t("situation types")} value={String(summary.types)}
                    Icon={Layers} color="var(--chart-1)" />
          <StatTile label={t("positions clustered")}
                    value={summary.positions.toLocaleString(locale)}
                    sub={t("{n} of {m} of your moves in clusters", {
                      n: summary.clustered_moves.toLocaleString(locale),
                      m: summary.moves.toLocaleString(locale),
                    })}
                    Icon={LayoutGrid} color="var(--chart-2)" />
          <StatTile label={t("error rate — your moves")} value={`${fmtRate(summary.big_rate)}%`}
                    sub={t("blunders + mistakes, all your moves")}
                    Icon={AlertTriangle} color="var(--chart-4)" />
          <StatTile label={t("last grouping")} value={fitShort}
                    sub={fitYear ? `${fitYear} · ${summary.missing_games > 0
                      ? t(summary.missing_games === 1
                          ? "{n} game since the grouping"
                          : "{n} games since the grouping", { n: summary.missing_games })
                      : t("up to date")}` : ""}
                    tone={summary.missing_games > 0 ? "var(--warning)" : undefined}
                    Icon={Clock} color="var(--chart-3)" />
        </div>
      )}

      {summary && (
        <CoverageBanner summary={summary} fitting={fitting} fitErr={fitErr} onRefit={refit} />
      )}

      {clusters && clusters.length > 0 && (
        <How storeKey="chessstats.how.patterns">
          <Def term="one card per situation type">{t("the clustering pass groups positions that feel alike — same kind of middlegame, same pawn structure, same tactic motifs present — so a weakness is tied to a TYPE of position, not to one random game.")}</Def>
          <Def term="the coloured strip">{t("every move you made in those positions, by engine label — the same colours as everywhere in the app (red blunder → green best). How thick the red end is is the cluster's error profile.")}</Def>
          <Def term="N here vs X% overall">{t("your blunder+mistake share inside this type versus your average across all types. Red means you are genuinely worse in these positions — that is a training target; green means you handle this type at least as well as an average position of yours.")}</Def>
          <Def term="the little boards">{t("real moments from your own games in this cluster — click one to open that game at the engine view.")}</Def>
        </How>
      )}

      {clusters && clusters.length > 0 && (
        <PatternReportCard user={user} report={report} onGenerated={setReport} />
      )}

      {clusters && clusters.length > 0 && (
        <div className="flex items-center justify-end">
          <Segmented label={t("sort")} value={sort} onChange={setSort} options={sortOpts(t)} />
        </div>
      )}

      {sorted.map((c, rank) => (
        <Card key={c.cluster_id}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base flex-wrap">
              <span className="text-sm font-mono text-muted-foreground">#{rank + 1}</span>
              <span>{c.tagline}</span>
              {c.accuracy != null && (
                <span className="text-xs font-normal text-muted-foreground">
                  {t("{acc}% accuracy", { acc: c.accuracy.toFixed(1) })}
                </span>
              )}
            </CardTitle>
            <div className="flex items-center gap-2 flex-wrap text-sm">
              <span className="text-muted-foreground">
                {t("{positions} positions · {moves} of your moves", { positions: c.positions, moves: c.moves })}
              </span>
              <span className="text-muted-foreground">· {t("damage {n}", { n: Math.round(c.damage).toLocaleString(locale) })}</span>
              <span className="ml-auto" style={{ color: rateColor(c.big_rate, baseline) }}>
                {t("{big} big errors — {big_rate}% here vs {baseline}% overall", {
                  big: c.big, big_rate: c.big_rate, baseline: fmtRate(baseline),
                })}
              </span>
              {c.samples.length > 0 && (
                <ClusterDrillButton user={user} samples={c.samples} onGoDrills={onGoDrills} />
              )}
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <LabelBar labels={c.labels} />
            {c.samples.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {c.samples.map((s) => {
                  const side = s.fen.split(" ")[1];
                  return (
                    <button key={`${s.game_id}-${s.ply}`} onClick={() => onOpen(s.game_id, s.ply)}
                            className="text-left rounded-xl border bg-card p-2 flex flex-col gap-1
                                       transition-[transform,box-shadow,border-color] duration-150
                                       hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/5 hover:border-primary/40"
                            title={t("open game {id}", { id: s.my_game_no ?? s.game_id })}>
                      <Board fen={s.fen} orientation={side === "w" ? "white" : "black"} marks={null} />
                      <span className="flex items-center gap-1 text-xs">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={{ background: LABELS[s.label].bg, color: LABELS[s.label].fg }}>
                          {s.san}
                        </span>
                        <span className="text-muted-foreground">{t("game {id} · move {n}", { id: s.my_game_no ?? s.game_id, n: Math.floor(s.ply / 2) + 1 })}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
