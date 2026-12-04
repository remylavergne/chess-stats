import { useEffect, useMemo, useState, type ReactNode } from "react";
import { usePersistentState } from "@/lib/store";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  BarChart, Bar, CartesianGrid, Cell, ReferenceArea, ReferenceLine,
  RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
} from "recharts";
import { api, LABELS, type Overview, type TrendPoint, type RatingTrend, type RepRow, type ErrorProfile, type Label, type TurningPoint, type SkillAxes, type Progress, type OpeningCoach, type Cascades, type RatingLeakage, type OpeningBook } from "@/lib/api";
import { KIND_COLOR } from "@/components/viewer/chart";
import { TimeClassIcon } from "@/components/TimeClassBadge";
import { Segmented, ToggleSet, type SegOpt } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Button } from "@/components/ui/button";
import { Tooltip as UiTooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Table, TableBody, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";

const TC = ["all", "bullet", "blitz", "rapid"];
const WINDOW_OPTS: SegOpt[] = [0, 1, 3, 6].map((m) => ({
  v: String(m), label: m === 0 ? "all" : `${m}m`, title: "time window",
}));
const SPEED_OPTS: SegOpt[] = TC.map((t) => ({
  v: t, label: t, icon: <TimeClassIcon timeClass={t} size={12} />,
}));
// line palette for multi-axis charts (theme-agnostic, matches KIND colors + accents)
const SER = ["var(--error)", "var(--warning)", "var(--primary)", "var(--success)", "#149fbf", "#8f6f1f", "#e8722c"];
const AXES_ON_DEFAULT = ["tactics", "consistency", "conversion"];
// the user only plays rapid/blitz/bullet — daily games are noise, dropped
// from every rating aggregate (points, estimates, peaks) via the API
const RATING_EXCLUDE = ["daily"];

function monthKey(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
}

function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return new Date(Number(y), Number(m) - 1, 1)
    .toLocaleDateString(undefined, { month: "short", year: "2-digit" });
}

function Term({ label, tip, value }: { label: string; tip: string; value: ReactNode }) {
  return (
    <div className="flex flex-col">
      <UiTooltip>
        <TooltipTrigger asChild>
          <span className="text-xs uppercase tracking-wide text-muted-foreground underline decoration-dotted underline-offset-4 cursor-help">
            {label}
          </span>
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </UiTooltip>
      <span className="font-medium">{value}</span>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4 flex flex-col gap-0.5">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold">{value}</span>
        {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
      </CardContent>
    </Card>
  );
}

// week-over-week: current 7-day window vs the previous one, anchored on the
// newest game. errors_per_game is lower-is-better (hence the sign flip).
const DELTA_SPEC: { k: string; label: string; unit: string; higherBetter: boolean }[] = [
  { k: "accuracy", label: "accuracy", unit: "", higherBetter: true },
  { k: "lichess_accuracy", label: "lich acc", unit: "", higherBetter: true },
  { k: "errors_per_game", label: "errors/game", unit: "", higherBetter: false },
  { k: "depth1_per_game", label: "one-ply misses/game", unit: "", higherBetter: false },
  { k: "score_pct", label: "score", unit: "%", higherBetter: true },
];

function ProgressCard({ prog }: { prog: Progress }) {
  const { current, previous, delta } = prog;
  if (!current || !previous || !delta) return null;
  const fmtDate = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const win = `${fmtDate(current.from_utc)}–${fmtDate(current.to_utc)}`;
  const prevWin = `${fmtDate(previous.from_utc)}–${fmtDate(previous.to_utc)}`;
  return (
    <Card>
      <CardContent className="p-3 flex items-center gap-4 flex-wrap text-sm">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">
          this week vs last
        </span>
        <span className="text-xs text-muted-foreground -ml-2">
          (last 7 days with games vs the 7 before)
        </span>
        {DELTA_SPEC.map(({ k, label, unit, higherBetter }) => {
          const d = delta[k];
          if (d == null) return null;
          const good = higherBetter ? d > 0 : d < 0;
          const color = d === 0 ? "var(--muted-foreground)"
            : good ? "var(--success)" : "var(--error)";
          const sign = d > 0 ? "+" : "";
          return (
            <span key={k} title={`${label}: ${(current as Record<string, unknown>)[k] ?? "—"} now vs ${(previous as Record<string, unknown>)[k] ?? "—"} (${prevWin})`}
                  className="flex items-baseline gap-1">
              <span className="font-mono font-bold" style={{ color }}>
                {sign}{d.toFixed(1)}{unit}
              </span>
              <span className="text-xs text-muted-foreground">{label}</span>
            </span>
          );
        })}
        <span className="ml-auto text-xs text-muted-foreground">
          {win}: {current.games} games ({previous.games} {prevWin})
        </span>
      </CardContent>
    </Card>
  );
}

export function DashboardPage({ user, onOpen }: { user: string; onOpen: (id: number) => void }) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [rating, setRating] = useState<RatingTrend | null>(null);
  const [elo3m, setElo3m] = useState<RatingTrend | null>(null);
  const [rep, setRep] = useState<RepRow[]>([]);
  const [err, setErr] = useState<ErrorProfile | null>(null);
  const [tp, setTp] = useState<TurningPoint[]>([]);
  const [axes, setAxes] = useState<SkillAxes | null>(null);
  const [prog, setProg] = useState<Progress | null>(null);
  const [ocoach, setOcoach] = useState<OpeningCoach | null>(null);
  const [tilt, setTilt] = useState<Cascades | null>(null);
  const [leak, setLeak] = useState<RatingLeakage | null>(null);
  const [book, setBook] = useState<OpeningBook | null>(null);
  // view filters survive a refresh (localStorage-mirrored)
  const [axesOn, setAxesOn] = usePersistentState("chessstats.dash.axes", AXES_ON_DEFAULT);
  const [tc, setTc] = usePersistentState("chessstats.dash.tc", "rapid");
  const [eloCl, setEloCl] = usePersistentState("chessstats.dash.elo_class", "rapid");
  const [months, setMonths] = usePersistentState("chessstats.dash.months", 0);
  const [err2, setErr2] = useState<string | null>(null);

  useEffect(() => {
    api.overview(user).then(setOv).catch((e) => setErr2(String(e)));
    api.openings(user, 15).then(setRep).catch(() => {});
    api.errors(user).then(setErr).catch(() => {});
    api.skillAxes(user).then(setAxes).catch(() => {});
    api.openingCoach(user).then(setOcoach).catch(() => {});
  }, [user]);
  useEffect(() => {
    api.ratingTrend(user, 3, eloCl === "all" ? undefined : eloCl, RATING_EXCLUDE).then(setElo3m).catch(() => {});
  }, [user, eloCl]);
  useEffect(() => {
    api.accuracyTrend(user, months, tc === "all" ? undefined : tc).then(setTrend).catch(() => {});
    api.ratingTrend(user, months, tc === "all" ? undefined : tc, RATING_EXCLUDE).then(setRating).catch(() => {});
    api.turningPoints(user, months, tc === "all" ? undefined : tc, 24).then(setTp).catch(() => {});
    api.progress(user, tc === "all" ? undefined : tc).then(setProg).catch(() => {});
    api.cascades(user, months, tc === "all" ? undefined : tc).then(setTilt).catch(() => {});
    api.ratingLeakage(user, months, tc === "all" ? undefined : tc).then(setLeak).catch(() => {});
    api.book(user, months, 5, tc === "all" ? undefined : tc).then(setBook).catch(() => {});
  }, [user, months, tc]);

  // monthly accuracy for SELF (one point per calendar month, avg of games)
  const monthly = useMemo(() => {
    const byMonth = new Map<string, { acc: number[]; lacc: number[]; n: number }>();
    for (const t of trend) {
      const k = monthKey(t.start_utc);
      const e = byMonth.get(k) ?? { acc: [], lacc: [], n: 0 };
      e.acc.push(t.accuracy); e.n += 1;
      if (t.lichess_accuracy != null) e.lacc.push(t.lichess_accuracy);
      byMonth.set(k, e);
    }
    return [...byMonth.entries()].map(([month, v]) => ({
      month, accuracy: +(v.acc.reduce((a, b) => a + b, 0) / v.acc.length).toFixed(1),
      lichess_accuracy: v.lacc.length
        ? +(v.lacc.reduce((a, b) => a + b, 0) / v.lacc.length).toFixed(1) : undefined,
      games: v.n,
    }));
  }, [trend]);

  const labelOrder = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"] as Label[];
  const taxonomy = labelOrder
    .map((l) => ({ label: l, name: LABELS[l].name, n: ov?.label_counts[l] ?? 0, fill: LABELS[l].bg }))
    .filter((x) => x.n > 0);

  const clock = err?.by_clock.filter((b) => b.bucket !== "no_clock") ?? [];
  const stage = err?.by_game_stage.map((s) => ({
    ...s, name: `${Math.floor(s.start_ply / 2) + 1}–${Math.floor(s.start_ply / 2) + 10}`,
  })) ?? [];

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      {/* headline stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Stat label="games" value={String(ov?.games ?? "—")}
              sub={ov ? `${ov.wins}W ${ov.draws}D ${ov.losses}L · ${ov.score_pct}%` : undefined} />
        <Stat label="rating" value={ov ? String(Math.max(ov.ratings.white ?? 0, ov.ratings.black ?? 0) || "—") : "—"}
              sub={ov ? Object.entries(ov.ratings).map(([c, r]) => `${c} ${r}`).join(" · ") : undefined} />
        <Stat label="accuracy" value={ov
              ? (((ov.accuracy.white ?? 0) + (ov.accuracy.black ?? 0)) / 2).toFixed(1) : "—"}
              sub={ov ? `white ${ov.accuracy.white} · black ${ov.accuracy.black}` : undefined} />
        <Stat label="accuracy (lichess)" value={ov?.lichess_accuracy
              ? (((ov.lichess_accuracy.white ?? 0) + (ov.lichess_accuracy.black ?? 0)) / 2).toFixed(1) : "—"}
              sub={ov?.lichess_accuracy ? `white ${ov.lichess_accuracy.white} · black ${ov.lichess_accuracy.black}` : "not computed"} />
        <Stat label="blunders+mistakes / game" value={ov ? String(ov.big_errors_per_game) : "—"} />
        <Stat label="best move %" value={ov ? `${(100 * ((ov.label_counts.best ?? 0) + (ov.label_counts.brilliant ?? 0)) / Object.values(ov.label_counts).reduce((a, b) => a + b, 0)).toFixed(1)}%` : "—"} />
      </div>

      <How storeKey="chessstats.how.head">
        <Def term="the whole page follows these filters">speed + window narrow every card below; the
          window counts your last N months of games, not calendar months.</Def>
        <Def term="accuracy / accuracy (lichess)">your average game — White and Black counted equally —
          computed locally from the engine pass; open any game and its "how to read this" for the exact
          formula.</Def>
        <Def term="best move %">share of all your moves where you played Stockfish's top choice.</Def>
        <Def term="blunders+mistakes / game">big errors only (inaccuracies excluded), per game.</Def>
        <Def term="rating">what chess.com had posted for you as of your latest imported game — the
          "real elo" card below is the modelled number.</Def>
      </How>

      {(tc !== "rapid" || months !== 0 || eloCl !== "rapid"
        || JSON.stringify(axesOn) !== JSON.stringify(AXES_ON_DEFAULT)) && (
        <div className="flex justify-end -mt-1">
          <Button size="sm" variant="ghost" className="h-7 text-xs px-2"
                  title="reset time class, window, elo class and skill axes to their defaults"
                  onClick={() => { setTc("rapid"); setMonths(0); setEloCl("rapid"); setAxesOn(AXES_ON_DEFAULT); }}>
            ✕ reset view
          </Button>
        </div>
      )}

      {prog && <ProgressCard prog={prog} />}

      {/* our own real-elo estimate: rated games, rolling last 3 months */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">real elo — {eloCl}, last 3 months</CardTitle>
          <div className="flex items-center gap-3 flex-wrap">
            <Segmented value={eloCl} onChange={setEloCl}
                       options={(["rapid", "blitz", "bullet", "all"] as const).map((c) => ({
                         v: c, label: c, icon: <TimeClassIcon timeClass={c} size={12} />,
                       }))} />
            <span className="text-xs text-muted-foreground">rolling window</span>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-x-8 gap-y-3">
          {(() => {
            const e = elo3m ? elo3m.estimates.all : null;
            if (!elo3m || !e || e.ml_elo == null)
              return <p className="text-sm text-muted-foreground">no rated {eloCl} games in this window</p>;
            const pts = elo3m.points;
            const withOpp = pts.filter((p) => p.opp_rating != null);
            const wins = withOpp.filter((p) => p.result === "win").length;
            const draws = withOpp.filter((p) => p.result === "draw").length;
            const oppAvg = withOpp.reduce((a, p) => a + p.opp_rating!, 0) / (withOpp.length || 1);
            const posted = pts[pts.length - 1]?.my_rating;
            const peak = elo3m.peaks?.[eloCl] ?? elo3m.peaks?.all;
            return (
              <>
                <UiTooltip>
                  <TooltipTrigger asChild>
                    <div className="flex flex-col cursor-help">
                      <span className="text-4xl font-semibold" style={{ color: "var(--primary)" }}>{Math.round(e.ml_elo)}</span>
                      <span className="text-xs text-muted-foreground">
                        best estimate{e.ci95 ? ` · probably between ${e.ci95[0]} and ${e.ci95[1]}` : ""}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    Our own rating for you, computed from who you faced and what you scored
                    — chess.com's number is not an input. It answers: "what rating would let you
                    expect to score exactly the {e.score_pct}% you actually scored against these
                    opponents?" The 95% interval is how precise that answer is — wide means few games.
                  </TooltipContent>
                </UiTooltip>
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  <Term label="elo replay" value={e.final_running_elo ?? "—"}
                        tip="We re-played your last 3 months game by game with a standard Elo calculator (K=20: each game moves the number up to ~20 points). It tracks how the results would have moved a rating starting from your first posted rating." />
                  <Term label="performance" value={Math.round(oppAvg + 400 * (e.score_pct / 100 - 0.5))}
                        tip="A classic chess 'performance rating': average opponent rating, shifted by how well you scored against them. Score 50% → it equals the opponent average; +10% adds ~40 points." />
                  <Term label="chess.com now" value={posted ?? "—"}
                        tip="The rating chess.com itself shows for you today (from your most recent ingested game)." />
                  <Term label="peak" value={peak ? `${peak.rating} · ${new Date(peak.start_utc).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : "—"}
                        tip={`Your all-time highest chess.com ${eloCl === "all" ? "" : eloCl + " "}rating seen in your imported games. Not windowed — your whole history counts, even outside these 3 months.`} />
                  <Term label="last 3 months" value={`${e.n} games · ${wins}W ${draws}D ${e.n - wins - draws}L vs avg ${Math.round(oppAvg)}`}
                        tip="Every rated game of this type from the last 3 months (a rolling window — it re-computes each time you open the dashboard), the average rating of the opponents you faced." />
                </div>
              </>
            );
          })()}
        </CardContent>
        {elo3m?.peaks && Object.keys(elo3m.peaks).length > 0 && (
          <CardContent className="pt-0 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span className="uppercase tracking-wide">all-time peaks by game type:</span>
            {Object.entries(elo3m.peaks)
              .filter(([cl]) => cl !== "all")
              .sort((a, b) => b[1].rating - a[1].rating)
              .map(([cl, p]) => (
                <span key={cl}>
                  {cl} <span className="font-medium text-foreground">{p.rating}</span>
                  {" · "}{new Date(p.start_utc).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              ))}
          </CardContent>
        )}
      </Card>

      {/* rating: posted vs our own Elo model */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <div className="flex items-center gap-3">
            <CardTitle className="text-base">rating — posted vs our Elo model</CardTitle>
            {rating && (() => {
              const cl = tc === "all" ? "all" : tc;
              const e = rating.estimates[cl] ?? rating.estimates.all;
              const fit = rating.accuracy_fit;
              return (
                <span className="text-xs text-muted-foreground">
                  ML {e?.ml_elo ?? "—"}{e?.ci95 ? ` (${e.ci95[0]}–${e.ci95[1]})` : ""}
                  {fit.implied_elo ? ` · accuracy-implied ${fit.implied_elo}` : ""}
                </span>
              );
            })()}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label="window" value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={WINDOW_OPTS} />
            <Segmented value={tc} onChange={setTc} options={SPEED_OPTS} />
          </div>
        </CardHeader>
        <CardContent className="h-56 sm:h-64">
          {!rating || rating.points.length === 0
            ? <p className="text-sm text-muted-foreground">no games in window</p> : (
            <ResponsiveContainer width="100%" height="100%">
              {(() => {
                const e = rating.estimates[tc === "all" ? "all" : tc] ?? rating.estimates.all;
                const ci = e?.ci95 ?? null;
                const ml = e?.ml_elo ?? null;
                const band = ci != null && ml != null;
                const ys = rating.points.flatMap(p => [p.my_rating, p.running_elo, p.opp_rating]).filter((v): v is number => v != null);
                if (ci) ys.push(ci[0], ci[1]);
                const yLo = Math.floor(Math.min(...ys) / 25) * 25 - 25;
                const yHi = Math.ceil(Math.max(...ys) / 25) * 25 + 25;
                return (
                  <LineChart data={rating.points} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="start_utc" scale="time" type="number" domain={["dataMin", "dataMax"]}
                           minTickGap={28}
                           tickFormatter={(ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", year: "2-digit" })}
                           tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <YAxis domain={[yLo, yHi]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    {band && <>
                      <ReferenceArea y1={ci[0]} y2={ci[1]}
                                     fill="var(--primary)" fillOpacity={0.08} stroke="none" />
                      <ReferenceLine y={ci[0]} stroke="var(--primary)" strokeDasharray="2 4" strokeOpacity={0.5} />
                      <ReferenceLine y={ci[1]} stroke="var(--primary)" strokeDasharray="2 4" strokeOpacity={0.5} />
                      <ReferenceLine y={ml} stroke="var(--primary)" strokeWidth={1.5} strokeDasharray="6 4"
                                     label={{ value: `ML ${ml}`, position: "insideTopRight", fontSize: 11, fill: "var(--primary)" }} />
                    </>}
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             labelFormatter={(ms) => new Date(Number(ms)).toLocaleDateString()} />
                    <Line type="monotone" dataKey="my_rating" name="chess.com" stroke="var(--muted-foreground)" strokeWidth={1.5} dot={false} connectNulls />
                    <Line type="monotone" dataKey="running_elo" name="our Elo" stroke="var(--primary)" strokeWidth={2} dot={false} connectNulls />
                  </LineChart>
                );
              })()}
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.rating">
            <Def term="grey line">the rating chess.com posted after each of your games.</Def>
            <Def term="coloured line">our Elo replay: starting from your first posted rating, every game
              is re-scored (K=20) against the opponent ratings from the same games. It should hug the
              posted line — where they split, the site adjusted something outside your games, or a game
              was rated oddly.</Def>
            <Def term="dashed band">the range your true strength probably sits in given only these
              games; it narrows as you play more.</Def>
            <Def term="accuracy-implied">the rating your accuracy level typically corresponds to at this
              field of opponents — fitted over all your games, not just the window.</Def>
          </How>
        </CardContent>
      </Card>

      {/* skill profile: radar of your average game (0 = your worst game on
          that axis, 100 = your best) + monthly trend of each weakness */}
      {axes && axes.axes.length > 0 && (() => {
        const radar = axes.axes.map((a) => {
          const spread = Math.abs(a.worst - a.best);
          const score = spread < 1e-9 ? 100
            : (a.higher_better
                ? (100 * (a.avg - a.worst) / spread)
                : (100 * (a.worst - a.avg) / spread));
          return { axis: a.name, score: Math.round(score),
                   avg: a.avg, best: a.best, hint: a.hint };
        });
        return (
          <div className="grid lg:grid-cols-5 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader className="py-3">
                <CardTitle className="text-base">skill profile — {axes.games} games</CardTitle>
                <p className="text-xs text-muted-foreground">
                  your average game, each axis rescaled between your own worst (0) and best (100) game
                </p>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <RadarChart data={radar} outerRadius="70%">
                    <PolarGrid stroke="var(--border)" />
                    <PolarAngleAxis dataKey="axis" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <PolarRadiusAxis domain={[0, 100]} tickCount={3} angle={90}
                                     tick={{ fontSize: 9, fill: "var(--muted-foreground)" }} />
                    <Radar dataKey="score" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.35} />
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             formatter={(v, _n, p) => [`${v}/100 · avg ${p.payload.avg} · best ${p.payload.best}`, ""]}
                             />
                  </RadarChart>
                </ResponsiveContainer>
              </CardContent>
              <CardContent className="pt-0">
                <How storeKey="chessstats.how.radar">
                  <Def term="each axis">one measurable habit (hover the chips on the right card for exact
                    definitions): how often you blunder, how often the engine's best move was one ply
                    away and you still missed it, how well you convert winning positions, etc.</Def>
                  <Def term="the scale">0–100 between your OWN games, not other players: 0 is your worst
                    game in the window on that axis, 100 your best. A flat spot is your weakest habit;
                    the raw averages sit in the tooltip.</Def>
                </How>
              </CardContent>
            </Card>
            <Card className="lg:col-span-3">
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
                <CardTitle className="text-base">is it improving? monthly averages per skill</CardTitle>
                <ToggleSet values={axesOn} onChange={setAxesOn}
                           options={axes.axes.filter((a) => !a.higher_better)
                             .map((a) => ({ v: a.key, label: a.name, title: a.hint }))} />
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={axes.history} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="month" tickFormatter={monthLabel}
                           tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                           tickFormatter={(v) => `${v}/100`} />
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             labelFormatter={(m) => `${monthLabel(String(m))} · ${axes.history.find(h => h.month === m)?.games ?? 0} games`} />
                    {axes.axes.filter((a) => axesOn.includes(a.key)).map((a, i) => (
                      <Line key={a.key} type="monotone" dataKey={a.key} name={a.name}
                            stroke={SER[i % SER.length]} strokeWidth={2} dot={{ r: 2 }}
                            connectNulls strokeDasharray={a.higher_better ? "4 3" : undefined} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
              <CardContent className="pt-0 text-xs text-muted-foreground">
                lower = better for these; a line bending down = the weakness is shrinking
              </CardContent>
            </Card>
          </div>
        );
      })()}

      {/* the hall of shame: costliest moves in the window, click to drill */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">turning points — your costliest moves</CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label="window" value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={WINDOW_OPTS} />
            <Segmented value={tc} onChange={setTc} options={SPEED_OPTS} />
          </div>
        </CardHeader>
        <CardContent>
          {tp.length === 0
            ? <p className="text-sm text-muted-foreground">no errors in window</p> : (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2">
              {tp.map((t) => (
                <button key={`${t.game_id}-${t.ply}`} onClick={() => onOpen(t.game_id)}
                        className="group text-left rounded-xl border bg-card px-3 py-2.5 flex flex-col gap-1.5
                                   transition-[transform,box-shadow,border-color] duration-150
                                   hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/5 hover:border-primary/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold"
                          style={{ color: KIND_COLOR[t.kind] }}>
                      <span className="w-2 h-2 rounded-full inline-block"
                            style={{ background: KIND_COLOR[t.kind] }} />
                      {t.kind === "missed_win" ? "missed win" : t.kind}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {new Date(t.start_utc).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </span>
                  </div>
                  <div className="text-sm">
                    <span className="text-muted-foreground">{t.move_no}.</span>
                    <span className="font-semibold">{t.san}</span>
                    <span className="text-xs text-muted-foreground"> — {t.wc_before * 100 | 0}% → {t.wc_after * 100 | 0}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden flex">
                    <span className="block h-full" style={{
                      width: `${Math.max(2, t.wc_after * 100)}%`,
                      background: KIND_COLOR[t.kind],
                    }} />
                  </div>
                  <div className="text-xs text-muted-foreground truncate">
                    {t.eco ? `${t.eco} ${t.opening}` : `${t.time_class} · −${t.wc_loss_pct}% win chance`}
                  </div>
                </button>
              ))}
            </div>
          )}
        </CardContent>
        <CardContent className="pt-0 text-xs text-muted-foreground">
          every blunder/mistake plus quiet moves that gave up a winning position ("missed win") —
          sorted by win chance lost; click a card to open the coach view of that game
        </CardContent>
      </Card>

      {/* accuracy over time */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">accuracy over time</CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label="window" value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={WINDOW_OPTS} />
            <Segmented value={tc} onChange={setTc} options={SPEED_OPTS} />
          </div>
        </CardHeader>
        <CardContent className="h-64">
          {monthly.length === 0 ? <p className="text-sm text-muted-foreground">no games in window</p> : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthly} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }} />
                <Line type="monotone" dataKey="accuracy" stroke="var(--primary)" strokeWidth={2} dot={{ r: 3 }} />
                <Line type="monotone" dataKey="lichess_accuracy" stroke="var(--c2, #22c55e)" strokeWidth={2} dot={{ r: 3 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.acctime">
            <Def term="one point per month">the mean accuracy of the games you played that month —
              a quiet month still gets its point; months with few games bounce more.</Def>
            <Def term="two lines">same games, two scoring formulas (chess.com-style vs lichess-style);
              they move together — a trend you see in both is real.</Def>
          </How>
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-2 gap-4">
        {/* error taxonomy */}
        <Card>
          <CardHeader className="py-3"><CardTitle className="text-base">move quality distribution</CardTitle></CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={taxonomy} layout="vertical" margin={{ left: 30, right: 20 }}>
                <XAxis type="number" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis type="category" dataKey="name" width={70} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }} />
                <Bar dataKey="n" radius={4}>
                  {taxonomy.map((t, i) => <Cell key={i} fill={t.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
          <CardContent className="pt-0">
            <How storeKey="chessstats.how.taxonomy">
              <Def term="what's counted">every single move of every game in the window, bucketed by the
                engine label it earned (green = the engine agreed, red/orange = it didn't). Counts, not
                percentages — a long window just makes every bar longer.</Def>
              <Def term="why it matters">the shape of the pile is the diagnosis: a tall excellent/good
                column with a fat blunder spike means solid play that occasionally collapses; a wide
                inaccuracy base means small leaks all game.</Def>
            </How>
          </CardContent>
        </Card>

        {/* clock pressure */}
        <Card>
          <CardHeader className="py-3"><CardTitle className="text-base">error rate under clock pressure</CardTitle></CardHeader>
          <CardContent className="h-56">
            {clock.length === 0 ? <p className="text-sm text-muted-foreground">no clock data</p> : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={clock} margin={{ left: -15, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                           labelStyle={{ color: "var(--foreground)" }}
                           formatter={(v) => [`${(Number(v) * 100).toFixed(1)}%`, "big errors/ply"]} />
                  <Bar dataKey="error_rate" fill="var(--warning)" radius={4} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
          <CardContent className="pt-0">
            <How storeKey="chessstats.how.clock">
              <Def term="the bars">your error rate per speed of play: of all the moves you made with that
                much clock left, how big a share were blunders or mistakes. Buckets: under 10 s, 10–30 s,
                over 30 s.</Def>
              <Def term="reading it">only real if one bucket is clearly higher than the others — a flat
                set means your errors are about position difficulty, not the clock.</Def>
            </How>
          </CardContent>
        </Card>
      </div>

      {/* where in the game the damage happens (phase, not piece) */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">big errors by game phase</CardTitle>
          <p className="text-xs text-muted-foreground">
            phases are counted by material, not move number: opening while 28+ pieces are on the board,
            endgame below 16 · red = blunder, orange = mistake
          </p>
        </CardHeader>
        <CardContent className="h-48">
          {(() => {
            const phases = ["opening", "middlegame", "endgame"]
              .map((ph) => ({
                phase: ph,
                blunder: err?.by_phase.filter((e) => e.phase === ph && e.label === "blunder").reduce((a, b) => a + b.n, 0) ?? 0,
                mistake: err?.by_phase.filter((e) => e.phase === ph && e.label === "mistake").reduce((a, b) => a + b.n, 0) ?? 0,
              }))
              .filter((r) => r.blunder + r.mistake > 0);
            if (phases.length === 0) return <p className="text-sm text-muted-foreground">no data</p>;
            return (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={phases} margin={{ left: -15, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="phase" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                           labelStyle={{ color: "var(--foreground)" }} />
                  <Bar dataKey="blunder" stackId="e" fill="#c0392b" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="mistake" stackId="e" fill="#e8722c" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            );
          })()}
        </CardContent>
      </Card>

      {/* repertoire */}
      <Card>
        <CardHeader className="py-3"><CardTitle className="text-base">repertoire (as played)</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>eco</TableHead><TableHead>opening</TableHead>
                <TableHead className="text-right">games</TableHead>
                <TableHead className="text-right">score</TableHead>
                <TableHead className="text-right" title="chess.com-style accuracy">acc</TableHead>
                <TableHead className="text-right" title="lichess-scale accuracy">lichess</TableHead>
                <TableHead className="text-right">err/game</TableHead>
                <TableHead className="text-right">leaves book</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.map((r) => (
                <TableRow key={`${r.eco}-${r.name}`}>
                  <td className="font-mono text-xs">{r.eco}</td>
                  <td className="max-w-72 truncate">{r.name}</td>
                  <td className="text-right">{r.games}<span className="text-muted-foreground text-xs"> ({r.as_white}W/{r.as_black}B)</span></td>
                  <td className="text-right" style={{ color: r.score_pct >= 55 ? "var(--success)" : r.score_pct < 45 ? "var(--error)" : undefined }}>
                    {r.score_pct}%</td>
                  <td className="text-right">{r.accuracy}</td>
                  <td className="text-right">{r.lichess_accuracy ?? "—"}</td>
                  <td className="text-right">{r.errors_per_game}</td>
                  <td className="text-right text-muted-foreground">
                    {r.avg_deviation_ply == null ? "in book" : `ply ${Math.ceil(r.avg_deviation_ply)}`}</td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="sm:hidden mt-1 text-[11px] text-muted-foreground">↔ swipe the table sideways for the rest of the columns</p>
          <div className="mt-2">
            <How storeKey="chessstats.how.rep">
              <Def term="one row per opening">games you actually reached it in, as White and Black
                split; score = points per game (win 100 / draw 50).</Def>
              <Def term="acc · lichess">your average accuracy in just this line, on each scale.</Def>
              <Def term="err/game">blunders+mistakes per game here — compare across rows to find the
                openings where you actually lose points.</Def>
              <Def term="leaves book">the move number where your games usually stop following the
                named theory line — "in book" means you never left it inside the book's depth. Where
                you leave theory is where your real repertoire starts.</Def>
            </How>
          </div>
        </CardContent>
      </Card>

      {/* where you first go wrong per opening line */}
      {ocoach && ocoach.lines.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">opening coach — first thing you get wrong</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>eco</TableHead><TableHead>opening</TableHead>
                  <TableHead className="text-right">games</TableHead>
                  <TableHead className="text-right">go wrong</TableHead>
                  <TableHead className="text-center" title="the move you repeat getting wrong here">repeat error</TableHead>
                  <TableHead className="text-center" title="the engine's move instead">instead</TableHead>
                  <TableHead className="text-right">avg loss</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ocoach.lines.map((l) => (
                  <TableRow key={`${l.eco}-${l.name}`}>
                    <td className="font-mono text-xs">{l.eco}</td>
                    <td className="max-w-64 truncate">{l.name}</td>
                    <td className="text-right">{l.games}</td>
                    <td className="text-right" style={{ color: l.wrong_pct >= 50 ? "var(--error)" : undefined }}>
                      {l.wrong_pct}%
                    </td>
                    <td className="text-center font-mono text-xs">
                      {l.repeat ? (
                        <span title={`move ${Math.floor(l.repeat.ply / 2) + 1}: you played ${l.repeat.san} ${l.repeat.count}× (${l.repeat.from_sq}→${l.repeat.to_sq})`}>
                          {l.repeat.san} <span className="text-muted-foreground">×{l.repeat.count}</span>
                        </span>
                      ) : "—"}
                    </td>
                    <td className="text-center font-mono text-xs" style={{ color: "var(--success)" }}>
                      {l.repeat?.best_san ?? "—"}
                    </td>
                    <td className="text-right">
                      {l.repeat ? `${(l.repeat.avg_wc_loss * 100).toFixed(0)}%` : "—"}
                    </td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="sm:hidden mt-1 text-[11px] text-muted-foreground">↔ swipe the table sideways for the rest of the columns</p>
            <div className="mt-2">
              <How storeKey="chessstats.how.ocoach">
                <Def term="go wrong">share of your games in this line where you committed at least one
                  blunder or mistake (inaccuracies don't count as going wrong).</Def>
                <Def term="repeat error · ×n">the exact move you keep playing wrong here, and how many
                  games you've now played it wrong — a repeated one-move mistake is pure memory, not
                  tactics: fix it once.</Def>
                <Def term="instead">what the engine wants in that spot; avg loss = how much win chance
                  the wrong move costs on average.</Def>
              </How>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              lines with ≥{ocoach.min_games} games, ranked by how often you repeat the same first error.
            </p>
          </CardContent>
        </Card>
      )}

      {/* personal opening book: what you actually play, engine-corrected */}
      {book && book.lines.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">
              opening book — what I actually play (first {Math.floor(book.horizon_ply / 2)} moves)
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {book.lines.slice(0, 6).map((l) => (
              <div key={`${l.eco}:${l.color}:${l.name}`} className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono">{l.eco}</span>
                  <span className="font-medium">{l.name}</span>
                  <span className="text-muted-foreground">({l.color})</span>
                  <span className="text-muted-foreground">{l.games} games</span>
                  {l.fixes > 0 && (
                    <span className="rounded bg-amber-500/20 px-1 text-amber-500"
                          title="a move you almost always play here is a blunder/mistake — the book plays the engine's move instead">
                      {l.fixes} fix
                    </span>
                  )}
                  <span className="ml-auto font-mono"
                        title="share of your games in this line that followed the book moves">
                    {l.compliance_pct}%
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 items-center">
                  {l.moves.map((m) => (
                    <span key={m.ply}
                          className={
                            m.kind === "fix"
                              ? "rounded bg-amber-500/20 text-amber-500 px-1 font-mono text-[11px]"
                              : "rounded border border-border px-1 font-mono text-[11px]"
                          }
                          title={m.kind === "fix"
                            ? `across ALL your openings you play ${m.san} here in ${m.all_of} games and ${m.all_err} of them are mistakes — instead: ${m.rec_san}${m.of > m.all_of ? ` (in this line: ${m.played}/${m.of})` : ""}`
                            : `you play ${m.san} in ${m.follows}/${m.of} of these games`}>
                      {m.ply}.{m.kind === "fix" ? `${m.san}→${m.rec_san}` : m.san}
                    </span>
                  ))}
                  <span className="flex-1 h-1.5 rounded bg-border overflow-hidden"
                        title={`book compliance ${l.compliance_pct}%`}>
                    <span className="block h-full"
                          style={{ width: `${l.compliance_pct ?? 0}%`,
                                   background: "var(--success)" }} />
                  </span>
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground mt-2">
              your modal move per position across ≥{book.min_games}-game lines;{" "}
              <span className="text-amber-500">amber</span> = a position you
              reached at least twice (counted across all your openings), where
              your usual move there is a mistake or blunder over half the time
              — the arrow shows the engine's move instead. Lines with a fix
              first, then worst compliance.
            </p>
          </CardContent>
        </Card>
      )}

      {/* tilt + rating leakage: what one error costs, where points leak */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {tilt && tilt.after_error_rate != null && (
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">error cascades — my errors cluster</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <div className="flex items-baseline gap-3">
                <span className="text-3xl font-semibold" style={{ color: "var(--error)" }}>
                  {tilt.after_error_rate}%
                </span>
                <span className="text-sm text-muted-foreground">
                  of your errors are followed by another of your errors within the
                  next 2 moves — vs {tilt.after_clean_rate}% after a clean move
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                ×{tilt.ratio} clustering right after a mistake or blunder. Mixed
                signal: partly tilt, partly the position genuinely getting
                sharper after a blunder — but the next move after an error is
                where to be most careful. ({tilt.error_moves} error moves,
                {tilt.clean_moves} clean moves in this window)
              </p>
            </CardContent>
          </Card>
        )}
        {leak && leak.bands.length > 0 && (
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">rating leakage — score vs expectation</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>opponent</TableHead>
                    <TableHead className="text-right">games</TableHead>
                    <TableHead className="text-right">score</TableHead>
                    <TableHead className="text-right">expected</TableHead>
                    <TableHead className="text-right">±</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leak.bands.map((b) => (
                    <TableRow key={b.band}>
                      <td className="text-xs">{b.band}</td>
                      <td className="text-right">{b.games}</td>
                      <td className="text-right">{b.score_pct}%</td>
                      <td className="text-right text-muted-foreground">{b.expected_pct}%</td>
                      <td className="text-right"
                          style={{ color: b.delta < -3 ? "var(--error)" : b.delta > 3 ? "var(--success)" : undefined }}>
                        {b.delta > 0 ? "+" : ""}{b.delta}
                      </td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-2">
                standard Elo expectation from the rating gap (K-free: pure
                pre-game odds). A big negative on "vs weaker" = points leaking to
                games you should convert. ({leak.rated_games} rated games)
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* errors across game progression */}
      <Card>
        <CardHeader className="py-3"><CardTitle className="text-base">avg win-chance loss across the game (move 1 → end)</CardTitle></CardHeader>
        <CardContent className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={stage} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="name" minTickGap={24} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                       labelStyle={{ color: "var(--foreground)" }} />
              <Line type="monotone" dataKey="avg_wc_loss" stroke="var(--error)" strokeWidth={2} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.stage">
            <Def term="the line">averaged over all your games in the window: how much win chance you
              give up per move in each 10-move stretch. Move numbers, not phases — every game is stretched
              onto the same axis, so short games only reach the left part.</Def>
            <Def term="reading it">a hump late in the line = the tiredness/endgame pattern; a spike at
              move 1–8 is an opening-memory hole. Flat and low = the damage isn't concentrated anywhere.</Def>
          </How>
        </CardContent>
      </Card>
      {err2 && <p className="text-sm text-destructive">{err2}</p>}
    </div>
  );
}
