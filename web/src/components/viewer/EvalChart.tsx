import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceDot,
  ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { LABELS, type Analysis, type Label, type MomentMark } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  KIND_COLOR, KIND_NAME, evalSeries, phaseBands,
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
  "the line": "la courbe",
  "Stockfish's evaluation after every move, in pawns, from White's side (+1 = a pawn up for White). The fill above the line is White's share, below is Black's — lichess-style. Ticks stop at ±6 but the scale runs to ±15 pawns; beyond that — and for forced mates — the line flattens against the edges.":
    "l’évaluation de Stockfish après chaque coup, en pions, du côté des Blancs (+1 = un pion de plus pour les Blancs). Le remplissage au-dessus de la courbe est la part des Blancs, en dessous celle des Noirs — à la lichess. Les graduations s’arrêtent à ±6 mais l’échelle va jusqu’à ±15 pions ; au-delà — et pour les mats forcés — la courbe s’aplatit contre les bords.",
  "tiny dots on the zero line": "les petits points sur la ligne zéro",
  "one per move, coloured by its quality label — a yellow/red cluster is where the game was decided.":
    "un par coup, coloré selon son étiquette de qualité — un amas jaune/rouge montre où la partie s’est jouée.",
  "big dots": "les gros points",
  "significant moments — click one to jump to its explanation below.":
    "moments marquants — cliquez sur l’un d’eux pour aller à son explication ci-dessous.",
  "phase bands": "les bandes de phases",
  "not move numbers: a position is opening while both sides still have most pieces (28+ on the board), endgame below 16 pieces.":
    "pas des numéros de coups : une position est en ouverture tant que les deux camps ont encore l’essentiel de leurs pièces (28+ sur l’échiquier), en finale en dessous de 16 pièces.",
});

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
                  return (
                    <div className="rounded-md border bg-popover px-2 py-1 text-xs shadow">
                      <span className="font-semibold" style={{ color: LABELS[d.label].bg }}>{moveNo(d.ply)}{d.san}</span>
                      <span className="ml-2 text-muted-foreground tabular-nums">
                        {Math.abs(d.cp) >= 3000 ? t("mate") : `${(d.cp / 100).toFixed(1)}`} {t("(white POV)")}
                      </span>
                      {mark && <div className="mt-0.5 font-semibold" style={{ color: KIND_COLOR[mark.kind] }}>{t("{kind} — click for coach", { kind: t(KIND_NAME[mark.kind]) })}</div>}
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
              {/* per-move quality ticks along the zero line */}
              {series.map((p) => (
                <ReferenceDot key={`t${p.ply}`} x={p.ply} y={0} r={1.6}
                              fill={LABELS[p.label].bg} stroke="none" />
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
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <span>{t("white ↑ · black ↓ · shaded bands: opening / middlegame / endgame")}</span>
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
          </How>
        </div>
      </CardContent>
    </Card>
  );
}
