import { useEffect, useState } from "react";
import { usePersistentState } from "@/lib/store";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  CartesianGrid, Cell, ReferenceLine, LineChart, Line,
} from "recharts";
import { api, LABELS, type DeepAnalysis, type Label } from "@/lib/api";
import { TimeClassIcon } from "@/components/TimeClassBadge";
import { Segmented, type SegOpt } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile } from "@/components/StatTile";
import { Def, How } from "@/components/How";
import { registerFr, useT } from "@/lib/i18n";
import {
  Activity, ArrowLeftRight, CircleCheck, Equal, Flame, Gauge, HeartCrack,
  HeartPulse, Lock, Minus, Scale, Target, TrendingDown, TrendingUp, Zap,
} from "lucide-react";

// the t() callback, for module-level option builders called from a component
type Tx = (en: string, vars?: Record<string, string | number>) => string;

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  "Deep analysis": "Analyse approfondie",
  // summary strip
  "avg win chance": "prob. de victoire moy.",
  "material at close": "matériel à la clôture",
  "pawns ahead on average": "pions d'avance en moyenne",
  "pawns behind on average": "pions de retard en moyenne",
  "engine agreement": "accord avec le moteur",
  "recent form": "forme récente",
  improving: "en hausse", declining: "en baisse", flat: "stable",
  "{v} pts / 30 days": "{v} pts / 30 jours",
  // section titles + subtitles
  "material by phase": "matériel par phase",
  "average material balance in pawns — opening · middlegame · endgame":
    "solde matériel moyen en pions — ouverture · milieu · finale",
  "move quality": "qualité des coups",
  "your moves, labelled by the engine": "vos coups, étiquetés par le moteur",
  "eval profile": "profil d'évaluation",
  "win-probability clarity and the psychology of the game":
    "clarté de la probabilité de victoire et psychologie de partie",
  "where errors concentrate": "où les erreurs se concentrent",
  "blunders, mistakes and inaccuracies by game phase":
    "gaffes, erreurs et imprécisions par phase de partie",
  "decisive moments": "moments décisifs",
  "the swings that decided your games — click any one to open it and watch its move-by-move eval curve":
    "les bascules qui ont décidé vos parties — cliquez pour l'ouvrir et voir sa courbe d'évaluation coup par coup",
  "top openings": "ouvertures principales",
  // shared glossary reused verbatim
  opening: "ouverture", middlegame: "milieu de partie", endgame: "finale",
  blunder: "gaffe", mistake: "erreur", inaccuracy: "imprécision",
  good: "bon", excellent: "excellent", best: "meilleur", brilliant: "magnifique",
  dubious: "douteux", games: "parties", plies: "coups",
  // tiles + lists
  "clear positions": "positions claires",
  balanced: "équilibré",
  chokes: "lâchées",
  comebacks: "remontées",
  "{n} per loss": "{n} par défaite", "{n} per win": "{n} par victoire", "{n} times": "{n} fois",
  "big swings / game": "grands sauts / partie",
  volatility: "volatilité",
  "engine top choice": "premier choix moteur",
  forced: "forcé",
  "avg gap to 2nd best": "écart moy. au 2e meilleur",
  "cost of a": "coût d'une",
  "worst material drops": "pires pertes de matériel",
  "worst errors": "pires erreurs",
  "played": "joué", "engine": "moteur",
  acc: "préc.", score: "score", "err/game": "err/partie",
  "no games in this window": "aucune partie sur cette période",
  "window": "période", "time window": "période",
  "share of all your moves where you played Stockfish's top choice.": "part de vos coups où vous avez joué le premier choix de Stockfish.",
  "{n} games": "{n} parties",
  "{n} games · {p} plies": "{n} parties · {p} coups",
  "{n} days": "{n} jours",
  "move {n}": "coup {n}",
  "click to open the game and its eval curve": "cliquer pour ouvrir la partie et sa courbe d'évaluation",
  "wins": "victoires",
});

const TC = ["all", "bullet", "blitz", "rapid"];
const PHASES = ["opening", "middlegame", "endgame"];
const windowOpts = (t: Tx): SegOpt[] => [0, 1, 3, 6].map((m) => ({
  v: String(m), label: m === 0 ? t("all") : `${m}m`, title: t("time window"),
}));
const speedOpts = (t: Tx): SegOpt[] => TC.map((c) => ({
  v: c, label: t(c), icon: <TimeClassIcon timeClass={c} size={12} />,
}));
const LABEL_ORDER: Label[] =
  ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"];

const tooltipStyle = {
  background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8,
} as const;

export function DeepAnalysisPage({ user, onOpen }: {
  user: string; onOpen: (id: number) => void;
}) {
  const t = useT();
  const [da, setDa] = useState<DeepAnalysis | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [months, setMonths] = usePersistentState("chessstats.deep.months", 0);
  const [tc, setTc] = usePersistentState("chessstats.deep.tc", "all");

  useEffect(() => {
    let stop = false;
    api.deepAnalysis(user, months, tc === "all" ? undefined : tc)
      .then((d) => { if (!stop) { setDa(d); setErr(null); } })
      .catch((e) => { if (!stop) setErr(String(e)); });
    return () => { stop = true; };
  }, [user, months, tc]);

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold">{t("Deep analysis")}</h1>
          <p className="text-xs text-muted-foreground">
            {da ? t("{n} games · {p} plies", {
              n: da.material.games, p: da.material.plies,
            }) : t("Deep analysis")}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Segmented label={t("window")} value={String(months)}
                     onChange={(v) => setMonths(Number(v))} options={windowOpts(t)} />
          <Segmented value={tc} onChange={setTc} options={speedOpts(t)} />
        </div>
      </div>

      {err && (
        <Card><CardContent className="pt-4 text-sm text-destructive">{err}</CardContent></Card>
      )}
      {!da && !err && (
        <Card><CardContent className="pt-4 text-sm text-muted-foreground">…</CardContent></Card>
      )}

      {da && da.material.games === 0 && (
        <Card><CardContent className="pt-4 text-sm text-muted-foreground">
          {t("no games in this window")}
        </CardContent></Card>
      )}

      {da && da.material.games > 0 && (
        <>
          {/* ── summary strip ── */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatTile label={t("avg win chance")} Icon={Gauge} color="var(--chart-1)"
                  value={da.eval_curve.avg_wc != null ? `${Math.round(da.eval_curve.avg_wc * 100)} %` : "—"}
                  sub={da.eval_curve.volatility != null
                    ? t("volatility") + " " + da.eval_curve.volatility.toFixed(3) : undefined} />
            <StatTile label={t("material at close")} Icon={Scale} color="var(--chart-2)"
                  value={da.material.avg_closing_balance != null
                    ? `${da.material.avg_closing_balance > 0 ? "+" : ""}${da.material.avg_closing_balance.toFixed(2)}`
                    : "—"}
                  tone={da.material.avg_closing_balance != null
                    ? (da.material.avg_closing_balance >= 0 ? "var(--success)" : "var(--error)") : undefined}
                  sub={da.material.avg_closing_balance != null
                    ? t(da.material.avg_closing_balance >= 0
                        ? "pawns ahead on average" : "pawns behind on average") : undefined} />
            <StatTile label={t("engine agreement")} Icon={Target} color="var(--chart-4)"
                  value={da.alternatives.engine_top_rate != null ? `${da.alternatives.engine_top_rate.toFixed(1)} %` : "—"}
                  sub={da.alternatives.forced_pct != null
                    ? t("forced") + " " + da.alternatives.forced_pct.toFixed(1) + " %" : undefined} />
            <StatTile label={t("recent form")}
                  Icon={da.form.trend.direction === "improving" ? TrendingUp
                    : da.form.trend.direction === "declining" ? TrendingDown : Minus}
                  color={da.form.trend.direction === "improving" ? "var(--success)"
                    : da.form.trend.direction === "declining" ? "var(--error)" : "var(--muted-foreground)"}
                  value={da.form.trend.direction === "improving" ? "↗ " + t("improving")
                    : da.form.trend.direction === "declining" ? "↘ " + t("declining")
                    : "→ " + t("flat")}
                  tone={da.form.trend.direction === "improving" ? "var(--success)"
                    : da.form.trend.direction === "declining" ? "var(--error)" : undefined}
                  sub={da.form.trend.slope_per_30d != null
                    ? t("{v} pts / 30 days", { v: da.form.trend.slope_per_30d.toFixed(2) }) : undefined} />
          </div>

          <How storeKey="chessstats.deep.how.overview">
            <Def term={t("Deep analysis")}>{t("the swings that decided your games — click any one to open it and watch its move-by-move eval curve")}</Def>
            <Def term={t("engine agreement")}>{t("share of all your moves where you played Stockfish's top choice.")}</Def>
          </How>

          {/* ── material by phase ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("material by phase")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("average material balance in pawns — opening · middlegame · endgame")}
              </p>
            </CardHeader>
            <CardContent className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={PHASES.flatMap((ph) => {
                  const p = da.material.by_phase.find((x) => x.phase === ph);
                  return p ? [{ phase: t(ph), balance: p.avg_balance }] : [];
                })} margin={{ top: 5, right: 10, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="phase" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <ReferenceLine y={0} stroke="var(--border)" />
                  <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--foreground)" }} />
                  <Bar dataKey="balance">
                    {PHASES.map((ph, i) => {
                      const p = da.material.by_phase.find((x) => x.phase === ph);
                      return <Cell key={i} fill={p && p.avg_balance >= 0
                        ? "var(--success)" : "var(--error)"} />;
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
            {da.material.worst_drops.length > 0 && (
              <CardContent className="pt-0">
                <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">
                  {t("worst material drops")}
                </p>
                <div className="flex flex-col">
                  {da.material.worst_drops.map((d) => (
                    <button key={`${d.game_id}-${d.ply}`} onClick={() => onOpen(d.game_id)}
                            title={t("click to open the game and its eval curve")}
                            className="flex items-center gap-2 w-full text-left px-2 py-1 rounded-md hover:bg-muted/60 transition-colors cursor-pointer text-sm">
                      <span className="font-mono text-xs text-muted-foreground shrink-0">
                        {t("move {n}", { n: d.move_no })} {d.san}
                      </span>
                      <span className="flex-1 text-muted-foreground">{t(d.phase)}</span>
                      <span className="font-mono font-semibold" style={{ color: "var(--error)" }}>
                        {d.drop}
                      </span>
                      <span className="text-xs" style={{ color: LABELS[d.label]?.bg }}>
                        {LABELS[d.label] ? t(LABELS[d.label].name) : d.label}
                      </span>
                    </button>
                  ))}
                </div>
              </CardContent>
            )}
          </Card>

          {/* ── move quality ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("move quality")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("your moves, labelled by the engine")} · {da.alternatives.moves} {t("plies")}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {/* label distribution bar */}
              <div>
                <div className="flex h-5 w-full overflow-hidden rounded-md">
                  {LABEL_ORDER.map((l) => {
                    const n = da.alternatives.label_counts[l] ?? 0;
                    if (n === 0) return null;
                    const pct = (100 * n) / da.alternatives.moves;
                    return <div key={l} title={`${t(LABELS[l].name)}: ${n}`}
                                style={{ width: `${pct}%`, background: LABELS[l].bg }} />;
                  })}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs">
                  {LABEL_ORDER.map((l) => {
                    const n = da.alternatives.label_counts[l] ?? 0;
                    if (n === 0) return null;
                    return (
                      <span key={l} className="flex items-center gap-1.5">
                        <span className="inline-block h-2.5 w-2.5 rounded-sm"
                              style={{ background: LABELS[l].bg }} />
                        <span className="text-muted-foreground">{t(LABELS[l].name)}</span>
                        <span className="font-medium">{n}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <StatTile label={t("engine top choice")} Icon={Target} color="var(--chart-1)"
                      value={da.alternatives.engine_top_rate != null ? `${da.alternatives.engine_top_rate.toFixed(1)} %` : "—"} />
                <StatTile label={t("forced")} Icon={Lock} color="var(--chart-3)"
                      value={da.alternatives.forced_pct != null ? `${da.alternatives.forced_pct.toFixed(1)} %` : "—"} />
                <StatTile label={t("avg gap to 2nd best")} Icon={ArrowLeftRight} color="var(--chart-2)"
                      value={da.alternatives.alt_gap_avg_cp != null ? `${da.alternatives.alt_gap_avg_cp.toFixed(0)} cp` : "—"} />
                <StatTile label={t("cost of a") + " " + t("blunder").toLowerCase()} Icon={Flame} color="var(--error)"
                      value={da.alternatives.error_cost.blunder
                        ? `−${da.alternatives.error_cost.blunder.avg_wc_loss.toFixed(3)} pv` : "—"}
                      sub={da.alternatives.error_cost.blunder
                        ? t("{n} times", { n: da.alternatives.error_cost.blunder.count }) : undefined} />
              </div>
              {da.alternatives.worst_errors.length > 0 && (
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">
                    {t("worst errors")}
                  </p>
                  <div className="flex flex-col">
                    {da.alternatives.worst_errors.map((w) => (
                      <button key={`${w.game_id}-${w.ply}`} onClick={() => onOpen(w.game_id)}
                              title={t("click to open the game and its eval curve")}
                              className="flex items-center gap-2 w-full text-left px-2 py-1 rounded-md hover:bg-muted/60 transition-colors cursor-pointer text-sm">
                        <span className="font-mono text-xs text-muted-foreground w-14">
                          {t("move {n}", { n: w.move_no })}
                        </span>
                        <span className="font-medium">{w.played_san}</span>
                        <span className="text-xs" style={{ color: LABELS[w.label]?.bg }}>
                          {LABELS[w.label] ? t(LABELS[w.label].name) : w.label}
                        </span>
                        <span className="flex-1" />
                        {w.engine_best?.engine_best_san && (
                          <span className="text-xs text-muted-foreground">
                            {t("engine")}: {w.engine_best.engine_best_san}
                          </span>
                        )}
                        <span className="font-mono font-semibold" style={{ color: "var(--error)" }}>
                          −{(w.wc_loss * 100).toFixed(1)} pv
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── recent form ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("recent form")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("score")} / {t("acc")} — {t("{n} days", { n: 30 })} · {t("{n} days", { n: 90 })} · {t("{n} days", { n: 180 })}
              </p>
            </CardHeader>
            <CardContent className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={da.form.windows.map((w) => ({
                  days: w.days, score: w.score_pct, accuracy: w.accuracy,
                }))} margin={{ top: 5, right: 10, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="days" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                         tickFormatter={(d: number) => `${d} j`} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--foreground)" }}
                           labelFormatter={(d) => t("{n} days", { n: Number(d) })} />
                  <Line type="monotone" dataKey="score" name={t("score")}
                        stroke="var(--primary)" strokeWidth={2} dot />
                  <Line type="monotone" dataKey="accuracy" name={t("acc")}
                        stroke="var(--success)" strokeWidth={2} dot />
                </LineChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* ── eval profile ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("eval profile")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("win-probability clarity and the psychology of the game")}
              </p>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <StatTile label={t("clear positions")} Icon={CircleCheck} color="var(--chart-1)"
                      value={da.eval_curve.clear_pct != null ? `${da.eval_curve.clear_pct.toFixed(0)} %` : "—"} />
                <StatTile label={t("balanced")} Icon={Equal} color="var(--chart-2)"
                      value={da.eval_curve.balanced_pct != null ? `${da.eval_curve.balanced_pct.toFixed(0)} %` : "—"} />
                <StatTile label={t("volatility")} Icon={Activity} color="var(--chart-4)"
                      value={da.eval_curve.volatility != null ? da.eval_curve.volatility.toFixed(3) : "—"} />
                <StatTile label={t("chokes")} Icon={HeartCrack} color="var(--error)"
                      value={String(da.eval_curve.chokes)}
                      sub={da.eval_curve.chokes_per_loss != null
                        ? t("{n} per loss", { n: da.eval_curve.chokes_per_loss.toFixed(2) }) : undefined}
                      tone="var(--error)" />
                <StatTile label={t("comebacks")} Icon={HeartPulse} color="var(--success)"
                      value={String(da.eval_curve.comebacks)}
                      sub={da.eval_curve.comebacks_per_win != null
                        ? t("{n} per win", { n: da.eval_curve.comebacks_per_win.toFixed(2) }) : undefined}
                      tone="var(--success)" />
                <StatTile label={t("big swings / game")} Icon={Zap} color="var(--chart-5)"
                      value={da.eval_curve.big_swings_per_game != null
                        ? da.eval_curve.big_swings_per_game.toFixed(2) : "—"} />
              </div>
            </CardContent>
          </Card>

          {/* ── error concentration ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("where errors concentrate")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("blunders, mistakes and inaccuracies by game phase")}
              </p>
            </CardHeader>
            <CardContent className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={PHASES.flatMap((ph) => {
                  const rows = da.context.error_shape.by_phase.filter((r) => r.phase === ph);
                  if (rows.length === 0) return [];
                  const row: Record<string, string | number> = { phase: t(ph) };
                  (["blunder", "mistake", "inaccuracy"] as const).forEach((l) => {
                    row[l] = rows.find((r) => r.label === l)?.n ?? 0;
                  });
                  return [row];
                })} margin={{ top: 5, right: 10, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="phase" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--foreground)" }} />
                  <Bar dataKey="blunder" stackId="a" name={t("blunder")} fill={LABELS.blunder.bg} />
                  <Bar dataKey="mistake" stackId="a" name={t("mistake")} fill={LABELS.mistake.bg} />
                  <Bar dataKey="inaccuracy" stackId="a" name={t("inaccuracy")} fill={LABELS.inaccuracy.bg} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* ── decisive moments ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("decisive moments")}</CardTitle>
              <p className="text-xs text-muted-foreground">
                {t("the swings that decided your games — click any one to open it and watch its move-by-move eval curve")}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col">
              {da.context.turning_points.length === 0 && (
                <p className="text-sm text-muted-foreground">{t("no games in this window")}</p>
              )}
              {da.context.turning_points.map((tp) => (
                <button key={`${tp.game_id}-${tp.ply}`} onClick={() => onOpen(tp.game_id)}
                        title={t("click to open the game and its eval curve")}
                        className="flex items-center gap-2 w-full text-left px-2 py-1.5 rounded-md hover:bg-muted/60 transition-colors cursor-pointer text-sm">
                  <span className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ background: LABELS[tp.label]?.bg ?? "var(--muted-foreground)" }} />
                  <span className="font-mono text-xs text-muted-foreground w-14">
                    {t("move {n}", { n: tp.move_no })}
                  </span>
                  <span className="font-medium">{tp.san}</span>
                  <span className="text-xs text-muted-foreground">
                    {tp.opening ?? tp.eco ?? ""}
                  </span>
                  <span className="flex-1" />
                  <span className="font-mono font-semibold" style={{ color: "var(--error)" }}>
                    −{tp.wc_loss_pct.toFixed(0)} pv
                  </span>
                </button>
              ))}
            </CardContent>
          </Card>

          {/* ── top openings ── */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("top openings")}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col">
              {da.context.top_openings.map((o) => (
                <div key={`${o.eco}-${o.name}`}
                     className="flex items-center gap-3 py-1.5 text-sm border-b last:border-0">
                  <span className="font-mono text-xs text-muted-foreground w-10 shrink-0">{o.eco}</span>
                  <span className="flex-1 truncate">{o.name}</span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {t("{n} games", { n: o.games })}
                  </span>
                  <span className="w-16 text-right shrink-0"
                        style={{ color: o.score_pct >= 50 ? "var(--success)" : "var(--error)" }}>
                    {o.score_pct.toFixed(0)} %
                  </span>
                  <span className="w-16 text-right text-xs text-muted-foreground shrink-0">
                    {t("acc")} {o.accuracy.toFixed(1)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}