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

/** Full-game evaluation chart: phase bands, per-move quality ticks,
 * clickable significant-moment markers. */
export function EvalChart({ a, moments, activePly, onMoment }: {
  a: Analysis;
  moments: MomentMark[]; activePly: number | null;
  onMoment: (ply: number) => void;
}) {
  const series = evalSeries(a.moves);
  const bands = phaseBands(series);
  const byPly = new Map(moments.map((m) => [m.ply, m]));

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Evaluation — click a marker to jump to its explanation</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-64 cursor-crosshair rounded bg-[var(--chart-surface)]">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: -14 }}>
              <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" />
              {bands.map((b, i) => (
                <ReferenceArea key={`b${i}`} x1={b.x1} x2={b.x2} fill="var(--foreground)"
                               fillOpacity={b.phase === "opening" ? 0.04 : b.phase === "endgame" ? 0.07 : 0.015} />
              ))}
              <XAxis dataKey="ply" type="number" domain={[series[0]?.ply ?? 0, series[series.length - 1]?.ply ?? 0]}
                     tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} tickLine={false}
                     interval="preserveStartEnd" minTickGap={40} />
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
                        {Math.abs(d.cp) >= 3000 ? "mate" : `${(d.cp / 100).toFixed(1)}`} (white POV)
                      </span>
                      {mark && <div className="mt-0.5 font-semibold" style={{ color: KIND_COLOR[mark.kind] }}>{KIND_NAME[mark.kind]} — click for coach</div>}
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
          <span>white ↑ · black ↓ · shaded bands: opening / middlegame / endgame</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.blunder }} /> blunder</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.missed_win }} /> missed win</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.mistake }} /> mistake</span>
          <span className="flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: KIND_COLOR.brilliant }} /> brilliant</span>
        </div>
        <div className="mt-2">
          <How storeKey="chessstats.how.chart">
            <Def term="the line">Stockfish's evaluation after every move, in pawns, from White's side
              (+1 = a pawn up for White). The fill above the line is White's share, below is Black's —
              lichess-style. Ticks stop at ±6 but the scale runs to ±15 pawns; beyond that — and for
              forced mates — the line flattens against the edges.</Def>
            <Def term="tiny dots on the zero line">one per move, coloured by its quality label — a
              yellow/red cluster is where the game was decided.</Def>
            <Def term="big dots">significant moments — click one to jump to its explanation below.</Def>
            <Def term="phase bands">not move numbers: a position is opening while both sides still have
              most pieces (28+ on the board), endgame below 16 pieces.</Def>
          </How>
        </div>
      </CardContent>
    </Card>
  );
}
