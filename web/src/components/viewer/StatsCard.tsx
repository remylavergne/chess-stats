import { useMemo } from "react";
import {
  LABEL_ORDER, LABELS, type Analysis, type Label,
} from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LabelChip, LabelIcon } from "@/components/viewer/bits";
import { Def, How } from "@/components/How";

function AccuracyCard({ a, color }: {
  a: Analysis; color: "white" | "black";
}) {
  const p = a.players[color];
  const acc = a.accuracy?.[color];
  const lacc = a.lichess_accuracy?.[color];
  const siteAcc = a.site_accuracy?.[color];
  return (
    <Card>
      <CardContent className="pt-4 flex items-baseline gap-3">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
            <span className={`inline-block size-3 rounded-sm ring-1 ring-black/20 ${color === "white" ? "bg-white" : "bg-zinc-900"}`} />
            {p?.name ?? color} {p?.rating ? `(${p.rating})` : ""}
          </div>
          <div className="text-3xl font-bold tabular-nums">{acc != null ? acc.toFixed(0) : "—"}<span className="text-base font-medium text-muted-foreground">%</span></div>
          {lacc != null && <div className="text-xs text-muted-foreground" title="lichess-scale accuracy (same formula lila uses on its own evals)">lichess: {lacc.toFixed(1)}%</div>}
          {siteAcc != null && <div className="text-xs text-muted-foreground" title="accuracy reported by the source site">site: {siteAcc.toFixed(1)}%</div>}
        </div>
      </CardContent>
    </Card>
  );
}

/** Move-quality stats: accuracy, badge counts, per-phase grades.
 * Count numbers jump to the first move of that class on the eval chart. */
export function StatsCard({ a, onJump }: {
  a: Analysis; onJump: (ply: number) => void;
}) {
  const labels = LABEL_ORDER.filter((l) => (a.label_counts.white[l] ?? 0) + (a.label_counts.black[l] ?? 0) > 0);
  if (a.label_counts.white.dubious || a.label_counts.black.dubious) labels.push("dubious");
  const phases = ["opening", "middlegame", "endgame"] as const;

  // first move of each (label, side) pair: the jump target for each count
  const firstOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const mv of a.moves) {
      const k = `${mv.label}:${mv.ply % 2 === 0 ? "white" : "black"}`;
      if (!m.has(k)) m.set(k, mv.ply);
    }
    return m;
  }, [a]);

  const count = (l: Label, side: "white" | "black", n: number) => {
    const ply = firstOf.get(`${l}:${side}`);
    if (!n || ply == null) return <span className="w-7 px-1 text-center text-muted-foreground">0</span>;
    return (
      <button onClick={() => onJump(ply)}
              className="min-h-7 w-7 rounded px-1 text-center font-semibold tabular-nums hover:bg-muted"
              style={{ color: LABELS[l].bg }}
              title={`jump to ${side}'s first ${LABELS[l].name.toLowerCase()}`}>
        {n}
      </button>
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <AccuracyCard a={a} color="white" />
        <AccuracyCard a={a} color="black" />
      </div>
      <How storeKey="chessstats.how.acc">
        <Def term="the big number">chess.com-style accuracy. Stockfish compares each of your moves to its
          best; a move is charged in expected-score points by how much win chance it threw away, the charge
          is capped at 1.5 points so one blunder can't sink an otherwise good game, and the average decides
          the score. It grades your decisions, not your calculation depth.</Def>
        <Def term="lichess">the same game scored with lichess' exact formula on our own engine's
          evaluations — use this to line the game up against games you analyse on lichess.</Def>
        <Def term="site">the accuracy chess.com published for this game, from their engine run. Shown to
          cross-check our number: a big gap usually means their engine saw a different best move somewhere.</Def>
      </How>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Move quality</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {labels.length === 0 && <div className="text-xs text-muted-foreground">no labelled moves</div>}
          {labels.map((l) => {
            const w = a.label_counts.white[l] ?? 0, b = a.label_counts.black[l] ?? 0;
            return (
              <div key={l} className="grid grid-cols-[1.15rem_5.6rem_1fr_auto] items-center gap-2 text-sm">
                <LabelIcon label={l} />
                <span className="text-muted-foreground">{LABELS[l].name}</span>
                <span className="flex h-1.5 overflow-hidden rounded-full ring-1 ring-border/50"
                      title={`${w} for White · ${b} for Black`}>
                  <span style={{ flex: w, background: LABELS[l].bg }} />
                  <span style={{ flex: b, background: LABELS[l].bg, opacity: 0.45 }} />
                </span>
                <span className="flex items-center gap-1 text-xs">
                  {count(l, "white", w)}<span className="text-muted-foreground">·</span>{count(l, "black", b)}
                </span>
              </div>
            );
          })}
          <div className="grid grid-cols-[1.15rem_5.6rem_1fr_auto] gap-2 pt-1 text-[11px] text-muted-foreground border-t">
            <span />
            <span className="flex items-center gap-1 min-w-0" title={a.players.white?.name ?? "white"}><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-white shrink-0" /><span className="truncate">{a.players.white?.name ?? "white"}</span></span>
            <span className="flex items-center gap-1 min-w-0" title={a.players.black?.name ?? "black"}><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-zinc-900 shrink-0" /><span className="truncate">{a.players.black?.name ?? "black"}</span></span>
            <span className="flex items-center gap-1" title="first number = White's count · second = Black's">
              <span className="w-7 flex items-center justify-center"><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-white" /></span>
              <span>·</span>
              <span className="w-7 flex items-center justify-center"><span className="inline-block size-2.5 rounded-sm ring-1 ring-black/20 bg-zinc-900" /></span>
            </span>
          </div>
          <div className="pt-1">
            <How storeKey="chessstats.how.labels">
              <Def term="what the labels mean">each move is scored by the expected-score points it gave up
                versus Stockfish's best: ≤0.02 excellent · ≤0.05 good · ≤0.10 inaccuracy · ≤0.20 mistake ·
                anything worse blunder. If you played the engine's move you get best — or brilliant when it
                is a sacrifice that stays winning and only shows up at deep search.</Def>
              <Def term="counts per side">the bar shows who owns those moves: solid = White, faded =
                Black, each sized by its count. Click a number to mark that side's first move of the
                class on the eval chart above. These are the same badges you see on the board and in
                the charts everywhere in the app.</Def>
            </How>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">By phase</CardTitle></CardHeader>
        <CardContent className="space-y-1.5">
          {phases.map((ph) => {
            const wp = a.phases.white[ph], bp = a.phases.black[ph];
            if (!wp && !bp) return null;
            return (
              <div key={ph} className="grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2 text-sm">
                <span className="text-muted-foreground capitalize">{ph}</span>
                <span className="flex items-center gap-1.5 min-w-0">
                  {wp ? <><LabelChip label={wp.grade} glyph={false} /> <em className="text-xs text-muted-foreground not-italic tabular-nums">−{(wp.avg_wc_loss * 100).toFixed(1)}%</em></> : <span className="text-xs text-muted-foreground">—</span>}
                </span>
                <span className="flex items-center gap-1.5 min-w-0">
                  {bp ? <><LabelChip label={bp.grade} glyph={false} /> <em className="text-xs text-muted-foreground not-italic tabular-nums">−{(bp.avg_wc_loss * 100).toFixed(1)}%</em></> : <span className="text-xs text-muted-foreground">—</span>}
                </span>
              </div>
            );
          })}
          <div className="grid grid-cols-[5.5rem_1fr_1fr] gap-2 pt-1 text-[11px] text-muted-foreground border-t">
            <span /><span>{a.players.white?.name ?? "white"}</span><span>{a.players.black?.name ?? "black"}</span>
          </div>
          <div className="pt-1">
            <How storeKey="chessstats.how.phase">
              <Def term="grade">the badge you earned most often in that phase — a summary, not your worst move.</Def>
              <Def term="−x%">average win-chance given up per move in that phase; smaller is better.</Def>
              <Def term="phases">counted by material, not move number: opening while 28+ pieces are on the
                board, middlegame down to 16, endgame below that.</Def>
            </How>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
