import { useEffect, useState } from "react";
import { usePersistentState } from "@/lib/store";
import { api, type Report } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Md } from "@/components/markdown";

const DAY_OPTS = [7, 30, 90];

export function CoachPage({ user }: { user: string }) {
  const [rep, setRep] = useState<Report | null>(null);
  const [days, setDays] = usePersistentState("chessstats.coach.days", 30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api.reportLatest().then(setRep).catch(() => {}); }, []);

  async function generate() {
    setBusy(true); setErr(null);
    try {
      setRep(await api.reportGenerate(user, days));
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">Coach — your last {days} days</h1>
        <p className="text-sm text-muted-foreground mt-1">
          A periodic form report: results, rating, accuracy and your worst moves
          <em> in the selected window</em>, judged by the engine and narrated by
          Qwen Flash. This is the time axis — the Patterns page covers the
          timeless one (which situation types hurt you across all games). Every
          claim traces to the stored stats snapshot fed to the model.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="window" value={String(days)}
                   onChange={(v) => setDays(Number(v))}
                   options={DAY_OPTS.map((d) => ({ v: String(d), label: `${d}d` }))} />
        <Button onClick={generate} disabled={busy}>
          {busy ? "analyzing…" : rep ? "↻ regenerate" : "Generate report"}
        </Button>
        {rep && !busy && (
          <span className="ml-auto text-xs text-muted-foreground">
            {rep.model} · {new Date(rep.created_utc).toLocaleString()}
          </span>
        )}
      </div>
      {err && <p className="text-sm text-destructive">{err}</p>}
      <How storeKey="chessstats.how.coach">
        <Def term="what the model sees">a stats snapshot for the window you picked: results, rating and
          accuracy (this window vs the one before), your best/worst situation patterns and openings,
          phase and clock breakdowns, and your costliest window blunders with the engine's
          alternatives — never raw move lists; the writing model is whatever you configured in
          Settings.</Def>
        <Def term="regenerating">writes a fresh report from the current snapshot; the stored one is
          replaced. The window you generate with is baked into the saved report's period.</Def>
      </How>
      {rep ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{rep.title ?? "Coach report"}</CardTitle>
            <p className="text-xs text-muted-foreground">
              period {new Date(rep.period_start_utc).toLocaleDateString()} →{" "}
              {new Date(rep.period_end_utc).toLocaleDateString()}
            </p>
          </CardHeader>
          <CardContent>
            <Md md={rep.report_md} />
          </CardContent>
        </Card>
      ) : !busy && !err && (
        <p className="text-sm text-muted-foreground">
          no report yet — pick a window and generate. Takes about a minute.
        </p>
      )}
    </div>
  );
}
