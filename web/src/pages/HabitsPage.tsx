import { useCallback, useEffect, useState } from "react";
import { api, LABELS, type HabitCluster, type PatternReport } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Board } from "@/components/Board";
import { Md } from "@/components/markdown";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDateTime } from "@/lib/date";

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
  "Generate deep analysis": "Lancer l’analyse approfondie",
  // coach pattern report — stored report
  "Pattern report": "Rapport d’habitudes",
  "patterns re-fitted since — regenerate": "regroupage des habitudes depuis — régénérer",
  "analyzing…": "analyse…",
  "↻ redo": "↻ refaire",
  // page header
  "Patterns — where your mistakes live": "Habitudes — où vivent vos erreurs",
  "Every position you reached is fingerprinted (material, hanging pieces, pins, forks, pawn structure, king safety, phase) and grouped into recurring situation types by a deterministic clustering pass. The numbers below come straight from the engine labels; only the prose diagnosis is written by the configured chat model.":
    "Chaque position que vous avez atteinte est encodée (matériel, pièces en prise, clouages, fourchettes, structure de pions, sécurité du roi, phase) puis regroupée en types de situation récurrents par un passage de regroupement déterministe. Les chiffres ci-dessous viennent directement des étiquettes du moteur ; seul le diagnostic en prose est écrit par le modèle de chat configuré.",
  " · {n} situation types over {p} of your positions · {b}% of moves end in a blunder or mistake overall":
    " · {n} types de situation sur {p} de vos positions · {b} % de vos coups finissent en gaffe ou erreur, en moyenne",
  "loading patterns…": "chargement des habitudes…",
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
  // cluster cards
  "{positions} positions · {moves} of your moves": "{positions} positions · {moves} de vos coups",
  "{big} big errors — {big_rate}% here vs {baseline}% overall":
    "{big} grosses erreurs — {big_rate} % ici vs {baseline} % en moyenne",
  "open game {id}": "ouvrir la partie {id}",
  "game {id} · move {n}": "partie {id} · coup {n}",
  // cluster -> drill bridge
  "Drill this pattern": "Entraîner ce motif",
  "put this cluster's worst positions at the front of your drill queue":
    "mettre les pires positions de ce groupe en tête de votre file de drill",
  "{n} positions in your drill queue — open the Drills tab":
    "{n} positions dans votre file de drill — ouvrez l'onglet Drills",
  "no drillable position in this cluster": "aucune position entraînable dans ce groupe",
  "could not queue for drills — try again": "impossible de mettre en file — réessayez",
});

function rateColor(rate: number, baseline: number): string {
  const rel = rate - baseline;
  if (rel > 5) return "var(--error)";
  if (rel > 0) return "var(--warning)";
  return "var(--success)";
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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function generate(regenerate: boolean) {
    setBusy(true); setErr(null);
    try { onGenerated(await api.patternReportGenerate(user, regenerate)); }
    catch (e) { setErr(String(e)); }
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
              {t("patterns re-fitted since — regenerate")}
            </span>
          )}
          <Button size="sm" variant="outline" className="ml-auto"
                  onClick={() => generate(true)} disabled={busy}>
            {busy ? t("analyzing…") : t("↻ redo")}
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


function ClusterDrillButton({ user, samples }: {
  user: string; samples: HabitCluster["samples"] }) {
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
    return <span className="text-xs" style={{ color: "var(--success)" }}>
      {done > 0
        ? t("{n} positions in your drill queue — open the Drills tab", { n: done })
        : t("no drillable position in this cluster")}
    </span>;
  }
  return <Button size="sm" variant="outline" onClick={drill} disabled={busy}
                 title={t("put this cluster's worst positions at the front of your drill queue")}>
    {t("Drill this pattern")}
  </Button>;
}


export function HabitsPage({ user, onOpen }: { user: string; onOpen: (id: number) => void }) {
  const t = useT();
  const locale = useLocale();
  const [clusters, setClusters] = useState<HabitCluster[] | null>(null);
  const [report, setReport] = useState<PatternReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.habits(user).then(setClusters).catch((e) => setError(String(e)));
    api.patternReport(user).then(setReport).catch(() => {});
  }, [user]);

  useEffect(() => { load(); }, [load]);

  // overall blunder+mistake share across all clustered moves: the reference
  // the per-cluster rates are compared against
  const baseline = clusters && clusters.length
    ? 100 * clusters.reduce((s, c) => s + c.big, 0) / Math.max(1, clusters.reduce((s, c) => s + c.moves, 0))
    : 0;

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Patterns — where your mistakes live")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("Every position you reached is fingerprinted (material, hanging pieces, pins, forks, pawn structure, king safety, phase) and grouped into recurring situation types by a deterministic clustering pass. The numbers below come straight from the engine labels; only the prose diagnosis is written by the configured chat model.")}
          {clusters && t(" · {n} situation types over {p} of your positions · {b}% of moves end in a blunder or mistake overall", {
            n: clusters.length,
            p: clusters.reduce((s, c) => s + c.positions, 0),
            b: baseline.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
          })}
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!clusters && !error && <p className="text-sm text-muted-foreground">{t("loading patterns…")}</p>}

      {clusters && (
        <How storeKey="chessstats.how.patterns">
          <Def term="one card per situation type">{t("the clustering pass groups positions that feel alike — same kind of middlegame, same pawn structure, same tactic motifs present — so a weakness is tied to a TYPE of position, not to one random game.")}</Def>
          <Def term="the coloured strip">{t("every move you made in those positions, by engine label — the same colours as everywhere in the app (red blunder → green best). How thick the red end is is the cluster's error profile.")}</Def>
          <Def term="N here vs X% overall">{t("your blunder+mistake share inside this type versus your average across all types. Red means you are genuinely worse in these positions — that is a training target; green means you handle this type at least as well as an average position of yours.")}</Def>
          <Def term="the little boards">{t("real moments from your own games in this cluster — click one to open that game at the engine view.")}</Def>
        </How>
      )}

      {clusters && <PatternReportCard user={user} report={report} onGenerated={setReport} />}

      {clusters && clusters.map((c, rank) => (
        <Card key={c.cluster_id}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-baseline gap-3 text-base flex-wrap">
              <span className="text-sm font-mono text-muted-foreground">#{rank + 1}</span>
              <span>{c.tagline}</span>
              <span className="text-sm font-normal text-muted-foreground">
                {t("{positions} positions · {moves} of your moves", { positions: c.positions, moves: c.moves })}
              </span>
              <span className="ml-auto text-sm" style={{ color: rateColor(c.big_rate, baseline) }}>
                {t("{big} big errors — {big_rate}% here vs {baseline}% overall", {
                  big: c.big, big_rate: c.big_rate,
                  baseline: baseline.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
                })}
              </span>
              {c.samples.length > 0 && (
                <ClusterDrillButton user={user} samples={c.samples} />
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <LabelBar labels={c.labels} />
            {c.samples.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {c.samples.map((s) => {
                  const side = s.fen.split(" ")[1];
                  return (
                    <button key={`${s.game_id}-${s.ply}`} onClick={() => onOpen(s.game_id)}
                            className="text-left rounded-xl border bg-card p-2 flex flex-col gap-1
                                       transition-[transform,box-shadow,border-color] duration-150
                                       hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/5 hover:border-primary/40"
                            title={t("open game {id}", { id: s.game_id })}>
                      <Board fen={s.fen} orientation={side === "w" ? "white" : "black"} marks={null} />
                      <span className="flex items-center gap-1 text-xs">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={{ background: LABELS[s.label].bg, color: LABELS[s.label].fg }}>
                          {s.san}
                        </span>
                        <span className="text-muted-foreground">{t("game {id} · move {n}", { id: s.game_id, n: Math.floor(s.ply / 2) + 1 })}</span>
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
