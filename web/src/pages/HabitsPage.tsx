import { useCallback, useEffect, useState } from "react";
import { api, LABELS, type HabitCluster, type PatternReport } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Board } from "@/components/Board";
import { Md } from "@/components/markdown";

const MINI = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"] as const;

function rateColor(rate: number, baseline: number): string {
  const rel = rate - baseline;
  if (rel > 5) return "var(--error)";
  if (rel > 0) return "var(--warning)";
  return "var(--success)";
}

function LabelBar({ labels }: { labels: Record<string, number> }) {
  const total = MINI.reduce((s, l) => s + (labels[l] ?? 0), 0);
  return (
    <div className="flex h-2 rounded overflow-hidden bg-border" title={`${total} moves`}>
      {MINI.map((l) => {
        const n = labels[l] ?? 0;
        if (!n) return null;
        return (
          <div key={l} style={{ width: `${(100 * n) / total}%`, background: LABELS[l].bg }}
               title={`${LABELS[l].name}: ${n}`} />
        );
      })}
    </div>
  );
}

function PatternReportCard({ user, report, onGenerated }: {
  user: string; report: PatternReport | null; onGenerated: (r: PatternReport) => void;
}) {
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
          <CardTitle className="text-base">Coach's pattern diagnosis</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Qwen Flash reads the stats below — every cluster's accuracy, error rate and
            the engine alternatives to your worst moves — and writes where your
            mistakes come from and how to drill them. One analysis over all
            {` your analyzed games`}; takes about a minute.
          </p>
          {err && <p className="text-sm" style={{ color: "var(--error)" }}>{err}</p>}
          <div><Button size="sm" onClick={() => generate(false)} disabled={busy}>
            {busy ? "analyzing patterns…" : "Generate deep analysis"}
          </Button></div>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card className={report.stale ? "ring-1 ring-[var(--warning)]" : ""}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 flex-wrap text-base">
          <span>{report.title ?? "Pattern report"}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {report.model} · {new Date(report.updated_utc).toLocaleString()}
          </span>
          {report.stale && (
            <span className="text-xs font-normal" style={{ color: "var(--warning)" }}>
              patterns re-fitted since — regenerate
            </span>
          )}
          <Button size="sm" variant="outline" className="ml-auto"
                  onClick={() => generate(true)} disabled={busy}>
            {busy ? "analyzing…" : "↻ redo"}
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

export function HabitsPage({ user, onOpen }: { user: string; onOpen: (id: number) => void }) {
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
        <h1 className="text-lg font-semibold">Patterns — where your mistakes live</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Every position you reached is fingerprinted (material, hanging pieces, pins,
          forks, pawn structure, king safety, phase) and grouped into recurring situation
          types by a deterministic clustering pass. The numbers below come straight from
          the engine labels; only the prose diagnosis is written by Qwen Flash.
          {clusters && ` · ${clusters.length} situation types over ${clusters.reduce((s, c) => s + c.positions, 0)} of your positions · ${baseline.toFixed(1)}% of moves end in a blunder or mistake overall`}
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!clusters && !error && <p className="text-sm text-muted-foreground">loading patterns…</p>}

      {clusters && (
        <How storeKey="chessstats.how.patterns">
          <Def term="one card per situation type">the clustering pass groups positions that feel alike —
            same kind of middlegame, same pawn structure, same tactic motifs present — so a weakness is
            tied to a TYPE of position, not to one random game.</Def>
          <Def term="the coloured strip">every move you made in those positions, by engine label — the
            same colours as everywhere in the app (red blunder → green best). How thick the red end is is
            the cluster's error profile.</Def>
          <Def term="N here vs X% overall">your blunder+mistake share inside this type versus your average
            across all types. Red means you are genuinely worse in these positions — that is a training
            target; green means you handle this type at least as well as an average position of yours.</Def>
          <Def term="the little boards">real moments from your own games in this cluster — click one to
            open that game at the engine view.</Def>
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
                {c.positions} positions · {c.moves} of your moves
              </span>
              <span className="ml-auto text-sm" style={{ color: rateColor(c.big_rate, baseline) }}>
                {c.big} big errors — {c.big_rate}% here vs {baseline.toFixed(1)}% overall
              </span>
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
                            title={`open game ${s.game_id}`}>
                      <Board fen={s.fen} orientation={side === "w" ? "white" : "black"} marks={null} />
                      <span className="flex items-center gap-1 text-xs">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={{ background: LABELS[s.label].bg, color: LABELS[s.label].fg }}>
                          {s.san}
                        </span>
                        <span className="text-muted-foreground">game {s.game_id} · move {Math.floor(s.ply / 2) + 1}</span>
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
