import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceDot,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { LABELS, type Analysis, type FairPlayEvidence, type FairPlayEvidenceMove, type Label, type MomentMark } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tooltip as HoverTooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  KIND_COLOR, KIND_NAME, evalSeries, phaseBands, type SeriesPoint,
} from "@/components/viewer/chart";
import { moveNo } from "@/components/viewer/bits";
import { Def, How } from "@/components/How";
import { registerFr, useT } from "@/lib/i18n";

// panel-local FR entries
registerFr({
  "Evaluation — click a marker to jump to its explanation":
    "Évaluation — cliquez sur un marqueur pour aller à son explication",
  "white ↑ · black ↓ · shaded bands: opening / middlegame / endgame":
    "blancs ↑ · noirs ↓ · bandes ombrées : ouverture / milieu de partie / finale",
  blunder: "gaffe",
  "missed win": "gain manqué",
  mistake: "erreur",
  brilliant: "magnifique",
  Blunder: "Gaffe", Mistake: "Erreur", "Missed win": "Gain manqué",
  Brilliant: "Magnifique",
  mate: "mat",
  "(white POV)": "(côté Blancs)",
  "{kind} — click for coach": "{kind} — cliquez pour le coach",
  // how-to-read panel
  "the line": "la ligne",
  "Stockfish's evaluation after every move, in pawns, from White's side (+1 = a pawn up for White). The fill above the line is White's share, below is Black's — lichess-style. Ticks stop at ±6 but the scale runs to ±15 pawns; beyond that — and for forced mates — the line flattens against the edges.":
    "l’évaluation de Stockfish après chaque coup, en pions, du côté des Blancs (+1 = un pion de plus pour les Blancs). Le remplissage au-dessus de la ligne est la part des Blancs, en dessous celle des Noirs — à la lichess. Les graduations s’arrêtent à ±6 mais l’échelle va jusqu’à ±15 pions ; au-delà — et pour les mats forcés — la ligne s’aplatit contre les bords.",
  "tiny dots on the zero line": "les petits points sur la ligne zéro",
  "one per move, coloured by its quality label — a yellow/red cluster is where the game was decided.":
    "un par coup, coloré selon son étiquette de qualité — un amas jaune/rouge montre où la partie s’est jouée.",
  "big dots": "les gros points",
  "significant moments — click one to jump to its explanation below.":
    "moments marquants — cliquez sur l’un d’eux pour aller à son explication ci-dessous.",
  "phase bands": "les bandes de phases",
  "fair-play evidence": "preuves fair-play",
  "engine-perfect": "parfait moteur",
  "fast perfect": "parfait rapide",
  "Maia top-1": "Maia n°1",
  "engine top-3": "top 3 moteur",
  "fast-perfect bursts": "rafales parfaites rapides",
  "spent {s}s": "passé {s} s",
  "engine margin: {cp} cp": "marge moteur : {cp} cp",
  "Maia top-1: {uci}": "Maia n°1 : {uci}",
  "per-move evidence behind the fair-play score": "preuves par coup derrière le score fair-play",
  "engine top line — within 0.02 win chance of the best move":
    "ligne n°1 du moteur — à 0,02 de chances de victoire du meilleur coup",
  "perfect move played in under 2.5 s": "coup parfait joué en moins de 2,5 s",
  "matches Maia-3's top-1 move at the mover's rating":
    "correspond au n°1 de Maia-3 au rating du joueur",
  "imperfect move still inside the engine's top-3 lines":
    "coup imparfait restant dans le top 3 des lignes moteur",
  "consecutive fast-perfect moves (shaded span)":
    "coups parfaits rapides consécutifs (zone ombrée)",
  "click to show these markers": "cliquer pour afficher ces marqueurs",
  "click to hide these markers": "cliquer pour masquer ces marqueurs",
  "click a point for Lichess": "cliquez sur un point → Lichess",
  you: "vous",
  opponent: "adversaire",
  "fair-play side": "côté fair-play",
  "opens Lichess analysis at the position before the move — the played move is not applied, so you can compare it with the engine lines.":
    "ouvre l’analyse Lichess à la position avant le coup — le coup joué n’est pas appliqué, vous pouvez donc le comparer aux lignes du moteur.",
  "moves in contested middlegame positions that feed the opponent's fair-play signals: engine-perfect (within 0.02 win chance of the top move), fast-perfect (< 2.5 s), Maia-3 top-1 at the mover's rating, and imperfect moves still inside the engine's top-3 lines. Shaded spans mark consecutive fast-perfect bursts. Evidence only — never a verdict.":
    "coups en milieu de partie contestée qui alimentent les signaux fair-play de l’adversaire : parfaits moteur (à 0,02 de chances de victoire du meilleur coup), parfaits rapides (< 2,5 s), n°1 de Maia-3 au rating du joueur, et coups imparfaits restant dans les trois premières lignes du moteur. Les zones ombrées marquent les rafales de coups parfaits rapides. Ce sont des preuves, jamais un verdict.",
  "not move numbers: a position is opening while both sides still have most pieces (28+ on the board), endgame below 16 pieces.":
    "pas des numéros de coups : une position est en ouverture tant que les deux camps ont encore l’essentiel de leurs pièces (28+ sur l’échiquier), en finale en dessous de 16 pièces.",
});

type EvidenceKind = "perfect" | "fast" | "maia" | "top3";
type EvidenceSide = "self" | "opponent";
const EVIDENCE_COLOR: Record<EvidenceKind, string> = {
  perfect: "var(--success)", fast: "var(--warning)",
  maia: "var(--accent)", top3: "var(--foreground)",
};
const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  perfect: "engine-perfect", fast: "fast perfect",
  maia: "Maia top-1", top3: "engine top-3",
};
const EVIDENCE_HINT: Record<EvidenceKind, string> = {
  perfect: "engine top line — within 0.02 win chance of the best move",
  fast: "perfect move played in under 2.5 s",
  maia: "matches Maia-3's top-1 move at the mover's rating",
  top3: "imperfect move still inside the engine's top-3 lines",
};
const EVIDENCE_PRIORITY: EvidenceKind[] = ["fast", "maia", "top3", "perfect"];

function evidenceKind(m: FairPlayEvidenceMove): EvidenceKind | null {
  if (m.fast_perfect) return "fast";
  if (m.maia_match) return "maia";
  if (!m.perfect && m.in_top3) return "top3";
  if (m.perfect) return "perfect";
  return null;
}

function evidenceLabels(t: (k: string) => string, m: FairPlayEvidenceMove): string[] {
  return [
    m.perfect ? t("engine-perfect") : null,
    m.fast_perfect ? t("fast perfect") : null,
    m.maia_match ? t("Maia top-1") : null,
    !m.perfect && m.in_top3 ? t("engine top-3") : null,
  ].filter((x): x is string => x != null);
}

/** One legend item's counts for both sides (`you · opponent`), with the
 * side whose markers are currently drawn on the chart emphasised. */
function SidePair({ kind, you, opp, active }: {
  kind: EvidenceKind | "burst"; you: number; opp: number; active: EvidenceSide;
}) {
  return (
    <span data-testid={`fp-pair-${kind}`} className="tabular-nums">
      <span data-testid={`fp-pair-you-${kind}`}
            className={active === "self" ? "font-semibold text-foreground" : undefined}>
        {you}
      </span>
      <span aria-hidden="true"> · </span>
      <span data-testid={`fp-pair-opp-${kind}`}
            className={active === "opponent" ? "font-semibold text-foreground" : undefined}>
        {opp}
      </span>
    </span>
  );
}

/** Full-game evaluation chart: phase bands, per-move quality ticks,
 * clickable significant-moment markers. */
export function EvalChart({ a, moments, activePly, onMoment }: {
  a: Analysis;
  moments: MomentMark[]; activePly: number | null;
  onMoment: (ply: number) => void;
}) {
  const t = useT();
  const series = evalSeries(a.moves);
  const bands = phaseBands(series);
  const byPly = new Map(moments.map((m) => [m.ply, m]));
  const moveByPly = new Map(a.moves.map((m) => [m.ply, m]));
  const seriesByPly = new Map(series.map((p) => [p.ply, p]));
  function openOnLichess(ply: number) {
    const fen = moveByPly.get(ply)?.eval.before_fen;
    if (!fen) return;
    window.open(`https://lichess.org/analysis/standard/${fen.replace(/ /g, "_")}`,
                "_blank", "noopener");
  }
  const oppEvidence = a.fair_play_evidence ?? null;
  const selfEvidence = a.fair_play_self_evidence ?? null;
  const hasOppEvidence = (oppEvidence?.moves ?? []).some((m) => evidenceKind(m) != null);
  const hasSelfEvidence = (selfEvidence?.moves ?? []).some((m) => evidenceKind(m) != null);
  const hasEvidence = hasOppEvidence || hasSelfEvidence;
  const levelRank = (l?: string | null) =>
    l === "highly_suspicious" ? 3 : l === "suspicious" ? 2 : l === "watch" ? 1 : 0;
  const oppRank = Math.max(levelRank(a.fair_play?.level),
    levelRank(a.fair_play_loose?.level));
  const selfRank = Math.max(levelRank(a.fair_play_self?.level),
    levelRank(a.fair_play_self_loose?.level));
  const defaultSide: EvidenceSide = hasSelfEvidence && (!hasOppEvidence || selfRank > oppRank)
    ? "self" : "opponent";
  const [evidenceSide, setEvidenceSide] = useState<EvidenceSide>(defaultSide);
  const activeSide: EvidenceSide = (evidenceSide === "self" && hasSelfEvidence)
    || (evidenceSide === "opponent" && hasOppEvidence) ? evidenceSide : defaultSide;
  const evidence = activeSide === "self" ? selfEvidence : oppEvidence;
  const evidenceMoves = evidence?.moves ?? [];
  const evidenceByPly = new Map(evidenceMoves.map((m) => [m.ply, m]));
  const countsOf = (ev: FairPlayEvidence | null) => {
    const ms = ev?.moves ?? [];
    return {
      perfect: ms.filter((m) => m.perfect).length,
      fast: ms.filter((m) => m.fast_perfect).length,
      maia: ms.filter((m) => m.maia_match).length,
      top3: ms.filter((m) => !m.perfect && m.in_top3).length,
      bursts: ev?.burst_spans.length ?? 0,
    };
  };
  const selfCounts = countsOf(selfEvidence);
  const oppCounts = countsOf(oppEvidence);
  const bothEvidence = hasSelfEvidence && hasOppEvidence;
  const evidenceCounts: Record<EvidenceKind, number> =
    activeSide === "self" ? selfCounts : oppCounts;
  const defaultShow = hasEvidence && (oppRank > 0 || selfRank > 0);
  const [showEvidence, setShowEvidence] = useState(defaultShow);
  const shownEvidence: { m: FairPlayEvidenceMove; p: SeriesPoint; kind: EvidenceKind }[] =
    (showEvidence ? evidenceMoves : []).flatMap((m) => {
      const p = seriesByPly.get(m.ply);
      const kind = evidenceKind(m);
      return p && kind ? [{ m, p, kind }] : [];
    });

  return (
    <Card id="eval-chart" className="scroll-mt-20">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{t("Evaluation — click a marker to jump to its explanation")}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-64 cursor-crosshair rounded bg-[var(--chart-surface)]">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -14 }}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
              {bands.map((b, i) => (
                <ReferenceArea key={`b${i}`} x1={b.x1} x2={b.x2} fill="var(--foreground)"
                               fillOpacity={b.phase === "opening" ? 0.04 : b.phase === "endgame" ? 0.07 : 0.015} />
              ))}
              {showEvidence && evidence?.burst_spans.map((b, i) => (
                <ReferenceArea key={`burst${i}`} x1={b.from_ply} x2={b.to_ply}
                               fill="var(--warning)" fillOpacity={0.1} />
              ))}
              <XAxis dataKey="ply" type="number" domain={[series[0]?.ply ?? 0, series[series.length - 1]?.ply ?? 0]}
                     tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} tickLine={false}
                     interval="preserveStartEnd" minTickGap={40}
                     tickFormatter={(v: number) => `${Math.floor(v / 2) + 1}`} />
              <YAxis domain={[-1500, 1500]} ticks={[-600, 0, 600]} width={40}
                     tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false}
                     tickFormatter={(v: number) => v === 0 ? "0" : v > 0 ? `+${v / 100}` : `${v / 100}`} />
              <ReferenceLine y={0} stroke="var(--chart-zero)" />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const d = payload[0].payload as { ply: number; cp: number; san: string; label: Label };
                  const mark = byPly.get(d.ply);
                  const ev = showEvidence ? evidenceByPly.get(d.ply) : undefined;
                  const evKind = ev ? evidenceKind(ev) : null;
                  return (
                    <div className="rounded-md border bg-popover px-2 py-1 text-xs shadow">
                      <span className="font-semibold" style={{ color: LABELS[d.label].bg }}>{moveNo(d.ply)}{d.san}</span>
                      <span className="ml-2 text-muted-foreground tabular-nums">
                        {Math.abs(d.cp) >= 3000 ? t("mate") : `${(d.cp / 100).toFixed(1)}`} {t("(white POV)")}
                      </span>
                      {mark && <div className="mt-0.5 font-semibold" style={{ color: KIND_COLOR[mark.kind] }}>{t("{kind} — click for coach", { kind: t(KIND_NAME[mark.kind]) })}</div>}
                      <div className="mt-0.5 text-[10px] text-muted-foreground">
                        {t("click a point for Lichess")}
                      </div>
                      {ev && evKind && (
                        <div className="mt-1 border-t border-foreground/10 pt-1">
                          <div className="font-semibold" style={{ color: EVIDENCE_COLOR[evKind] }}>
                            {evidenceLabels(t, ev).join(" · ")}
                          </div>
                          {ev.spent_ms != null && (
                            <div className="text-[10px] text-muted-foreground">
                              {t("spent {s}s", { s: (ev.spent_ms / 1000).toFixed(1) })}
                              {ev.margin_cp != null && ` · ${t("engine margin: {cp} cp", { cp: ev.margin_cp })}`}
                            </div>
                          )}
                          {ev.maia_top1 && (
                            <div className="text-[10px] text-muted-foreground">
                              {t("Maia top-1: {uci}", { uci: ev.maia_top1 })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                }} />
              {/* lichess-style fill: white above zero, black below, split at every crossing */}
              <Area type="monotone" dataKey="up" baseValue={0} stroke="none"
                    fill="var(--chart-white)" fillOpacity={0.95} dot={false} activeDot={false}
                    animationDuration={300} />
              <Area type="monotone" dataKey="down" baseValue={0} stroke="none"
                    fill="var(--chart-black)" fillOpacity={0.9} dot={false} activeDot={false}
                    animationDuration={300} />
              <Line type="monotone" dataKey="cp" stroke="var(--chart-line)" strokeWidth={1.5}
                    dot={false} activeDot={{ r: 3 }} animationDuration={300} />
              {/* click any move point on the curve (or its zero-line tick) to
                  open Lichess analysis at the position before that move */}
              {series.map((p) => (
                <ReferenceDot key={`ph${p.ply}`} x={p.ply} y={p.cp} r={7}
                              fill="var(--chart-line)" fillOpacity={0} stroke="none"
                              onClick={() => openOnLichess(p.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {/* per-move quality ticks along the zero line */}
              {series.map((p) => (
                <ReferenceDot key={`t${p.ply}`} x={p.ply} y={0} r={1.6}
                              fill={LABELS[p.label].bg} stroke="none"
                              onClick={() => openOnLichess(p.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {/* fair-play evidence: markers on the curve at the move's eval
                  position; transparent r=10 dot is the touch target */}
              {shownEvidence.map(({ m, p, kind }) => (
                <ReferenceDot key={`eh${m.ply}`} x={m.ply} y={p.cp} r={10}
                              fill={EVIDENCE_COLOR[kind]} fillOpacity={0} stroke="none"
                              onClick={() => onMoment(m.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {shownEvidence.map(({ m, p, kind }) => (
                <ReferenceDot key={`em${m.ply}`} x={m.ply} y={p.cp}
                              r={activePly === m.ply ? 6 : 4}
                              fill={EVIDENCE_COLOR[kind]} stroke="var(--background)" strokeWidth={1.5}
                              onClick={() => onMoment(m.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {/* significant moments: big clickable markers; the transparent
                  r=13 dot is the touch hit area (the visible dot alone is an
                  11px target — unusable with a finger) */}
              {moments.map((m) => (
                <ReferenceDot key={`mh${m.ply}`} x={m.ply} y={0} r={13}
                              fill={KIND_COLOR[m.kind]} fillOpacity={0} stroke="none"
                              onClick={() => onMoment(m.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {moments.map((m) => (
                <ReferenceDot key={`m${m.ply}`} x={m.ply} y={0}
                              r={activePly === m.ply ? 8 : 5.5}
                              fill={KIND_COLOR[m.kind]} stroke="var(--background)" strokeWidth={1.5}
                              onClick={() => onMoment(m.ply)}
                              style={{ cursor: "pointer" }} />
              ))}
              {/* seek dot when a move was jumped to from the stats table */}
              {activePly != null && !byPly.has(activePly) && series
                .filter((p) => p.ply === activePly)
                .map((p) => (
                  <ReferenceDot key="seek" x={p.ply} y={0} r={5}
                                fill={LABELS[p.label].bg} stroke="var(--background)" strokeWidth={1.5} />
                ))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        {hasEvidence && (
          <div data-testid="fair-play-legend"
               className="mt-1 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <HoverTooltip>
              <TooltipTrigger asChild>
                <Button size="icon-xs" variant={showEvidence ? "default" : "outline"}
                        className="shrink-0"
                        aria-pressed={showEvidence}
                        aria-label={t("fair-play evidence")}
                        onClick={() => setShowEvidence((v) => !v)}>
                  <ShieldAlert />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-sm">
                <div className="font-semibold">{t("fair-play evidence")}</div>
                <div className="mt-0.5 text-muted-foreground">
                  {t("per-move evidence behind the fair-play score")}
                </div>
                <ul className="mt-1.5 space-y-0.5">
                  {EVIDENCE_PRIORITY.map((k) => (
                    <li key={k} className="flex items-start gap-1.5">
                      <i className="mt-1 size-2 shrink-0 rounded-full"
                         style={{ background: EVIDENCE_COLOR[k] }} />
                      <span><b className="font-medium">{t(EVIDENCE_LABEL[k])} ({evidenceCounts[k]})</b>
                        {" — "}{t(EVIDENCE_HINT[k])}</span>
                    </li>
                  ))}
                  {evidence && evidence.burst_spans.length > 0 && (
                    <li className="flex items-start gap-1.5">
                      <i className="mt-1 h-2 w-3 shrink-0 rounded-sm"
                         style={{ background: "var(--warning)", opacity: 0.25 }} />
                      <span><b className="font-medium">{t("fast-perfect bursts")} ({evidence.burst_spans.length})</b>
                        {" — "}{t("consecutive fast-perfect moves (shaded span)")}</span>
                    </li>
                  )}
                </ul>
                <div className="mt-1.5 text-[10px] text-muted-foreground">
                  {showEvidence ? t("click to hide these markers")
                    : t("click to show these markers")}
                </div>
              </TooltipContent>
            </HoverTooltip>
            {hasOppEvidence && hasSelfEvidence && (
              <span className="inline-flex shrink-0 items-center gap-1" role="group"
                    aria-label={t("fair-play side")}>
                <Button size="xs" variant={activeSide === "self" ? "default" : "outline"}
                        className="h-5 px-1.5 text-[10px]"
                        aria-pressed={activeSide === "self"}
                        onClick={() => setEvidenceSide("self")}>
                  {t("you")}
                </Button>
                <Button size="xs" variant={activeSide === "opponent" ? "default" : "outline"}
                        className="h-5 px-1.5 text-[10px]"
                        aria-pressed={activeSide === "opponent"}
                        onClick={() => setEvidenceSide("opponent")}>
                  {t("opponent")}
                </Button>
              </span>
            )}
            {evidence && (bothEvidence ? (
              <span data-testid="fair-play-counts"
                    className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-[10px] text-muted-foreground/80">
                  {t("you")} · {t("opponent")}
                </span>
                {EVIDENCE_PRIORITY.map((k) => (
                  <span key={k} className="flex items-center gap-1">
                    <i className="size-2 rounded-full" style={{ background: EVIDENCE_COLOR[k] }} />
                    {t(EVIDENCE_LABEL[k])}{" "}
                    <SidePair kind={k} you={selfCounts[k]} opp={oppCounts[k]} active={activeSide} />
                  </span>
                ))}
                {(selfCounts.bursts > 0 || oppCounts.bursts > 0) && (
                  <span className="flex items-center gap-1">
                    <i className="h-2 w-3 rounded-sm" style={{ background: "var(--warning)", opacity: 0.25 }} />
                    {t("fast-perfect bursts")}{" "}
                    <SidePair kind="burst" you={selfCounts.bursts} opp={oppCounts.bursts}
                              active={activeSide} />
                  </span>
                )}
              </span>
            ) : (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {EVIDENCE_PRIORITY.map((k) => (
                  <span key={k} className="flex items-center gap-1">
                    <i className="size-2 rounded-full" style={{ background: EVIDENCE_COLOR[k] }} />
                    {t(EVIDENCE_LABEL[k])} ({evidenceCounts[k]})
                  </span>
                ))}
                {evidence.burst_spans.length > 0 && (
                  <span className="flex items-center gap-1">
                    <i className="h-2 w-3 rounded-sm" style={{ background: "var(--warning)", opacity: 0.25 }} />
                    {t("fast-perfect bursts")} ({evidence.burst_spans.length})
                  </span>
                )}
              </span>
            ))}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <span>{t("white ↑ · black ↓ · shaded bands: opening / middlegame / endgame")}</span>
          <span>{t("click a point for Lichess")}</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.blunder }} /> {t("blunder")}</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.missed_win }} /> {t("missed win")}</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.mistake }} /> {t("mistake")}</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.brilliant }} /> {t("brilliant")}</span>
        </div>
        <div className="mt-2">
          <How storeKey="chessstats.how.chart">
            <Def term="the line">{t("Stockfish's evaluation after every move, in pawns, from White's side (+1 = a pawn up for White). The fill above the line is White's share, below is Black's — lichess-style. Ticks stop at ±6 but the scale runs to ±15 pawns; beyond that — and for forced mates — the line flattens against the edges.")}</Def>
            <Def term="tiny dots on the zero line">{t("one per move, coloured by its quality label — a yellow/red cluster is where the game was decided.")}</Def>
            <Def term="big dots">{t("significant moments — click one to jump to its explanation below.")}</Def>
            <Def term="phase bands">{t("not move numbers: a position is opening while both sides still have most pieces (28+ on the board), endgame below 16 pieces.")}</Def>
            <Def term={t("click a point for Lichess")}>
              {t("opens Lichess analysis at the position before the move — the played move is not applied, so you can compare it with the engine lines.")}
            </Def>
            {hasEvidence && (
              <Def term={t("fair-play evidence")}>
                {t("moves in contested middlegame positions that feed the opponent's fair-play signals: engine-perfect (within 0.02 win chance of the top move), fast-perfect (< 2.5 s), Maia-3 top-1 at the mover's rating, and imperfect moves still inside the engine's top-3 lines. Shaded spans mark consecutive fast-perfect bursts. Evidence only — never a verdict.")}
              </Def>
            )}
          </How>
        </div>
      </CardContent>
    </Card>
  );
}
