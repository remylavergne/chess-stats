import { useEffect, useState } from "react";
import { api, type ReferenceStatus } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { registerFr, useT } from "@/lib/i18n";
import { useActivity } from "@/components/ActivityIndicator";

registerFr({
  "Lichess reference sample": "Échantillon de référence Lichess",
  "Build the Lichess fair-play sample?":
    "Construire l’échantillon fair-play Lichess ?",
  "Fair-play verdicts compare your games with a human baseline. The Lichess open-database sample adds 500 real-time rated games per 200-Elo band from 400 up, analyzed locally with Stockfish. It is additive — your own games are untouched.":
    "Les verdicts fair-play comparent vos parties à une référence humaine. L’échantillon open-database de Lichess ajoute 500 parties classées en temps réel par tranche de 200 Elo à partir de 400, analysées localement avec Stockfish. Il est additif — vos propres parties ne sont jamais modifiées.",
  "Build the sample": "Construire l’échantillon",
  "Later": "Plus tard",
  "Update the Lichess reference sample?": "Mettre à jour l’échantillon Lichess ?",
  "The current sample holds {perBand} games per band ({month}). A fresh build fetches the latest Lichess monthly dump with {target} games per band; your own games are untouched.":
    "L’échantillon actuel contient {perBand} parties par bande ({month}). Une nouvelle construction télécharge le dernier dump mensuel Lichess avec {target} parties par bande ; vos propres parties ne sont pas modifiées.",
  "The current sample predates the 500-games-per-band target. A fresh build fetches the latest Lichess monthly dump with {target} games per band; your own games are untouched.":
    "L’échantillon actuel est antérieur à la cible de 500 parties par bande. Une nouvelle construction télécharge le dernier dump mensuel Lichess avec {target} parties par bande ; vos propres parties ne sont pas modifiées.",
  "Update the sample": "Mettre à jour l’échantillon",
  "Reference sample build in progress": "Construction de l’échantillon en cours",
  "It runs in the background. You can close this window and follow progress in Settings → Reference pool.":
    "Elle tourne en arrière-plan. Vous pouvez fermer cette fenêtre et suivre la progression dans Réglages → Bassin de référence.",
  "Hide": "Masquer",
  "Starting the reference sample build…": "Démarrage de la construction de l’échantillon…",
  "Progress: {message}": "Progression : {message}",
});

function cursorMessage(cursor: string | null | undefined): string | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(cursor) as { message?: unknown };
    return typeof v.message === "string" ? v.message : null;
  } catch {
    return null;
  }
}

/** First-launch / stale-sample proposal. Shown once automatically when the
 * server has no Lichess reference sample (or a legacy/thin/old one); the
 * user can defer it and still build from Settings later. Never downloads
 * anything before an explicit click. */
export function ReferencePrompt() {
  const t = useT();
  const activity = useActivity();
  const [status, setStatus] = useState<ReferenceStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [job, setJob] = useState<{ status: string; error: string | null; cursor: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = () => api.referenceStatus().then((s) => {
    setStatus(s);
    if (s.active_job) setJobId(s.active_job.job_id);
  }).catch(() => {});

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (jobId == null) return;
    let stop = false;
    const tick = async () => {
      try {
        const j = await api.job(jobId);
        if (stop) return;
        setJob(j);
        if (j.status === "complete" || j.status === "failed") {
          stop = true;
          setJobId(null);
          if (j.status === "failed") {
            setErr(j.error ?? "build failed");
          } else {
            setHidden(true);
          }
          refresh();
        }
      } catch {
        /* a lost poll just retries */
      }
    };
    tick();
    const h = setInterval(tick, 2000);
    return () => { stop = true; clearInterval(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  if (!status || hidden) return null;
  const running = jobId != null;
  const show = running || status.should_prompt || status.should_update;
  if (!show) return null;

  const update = status.should_update && !status.should_prompt;
  const message = cursorMessage(job?.cursor);
  const month = status.month ?? "—";
  const perBand = status.per_band ?? 0;
  const legacy = !status.per_band;

  async function start() {
    setBusy(true); setErr(null);
    try {
      const r = await api.referenceBuild();
      setJobId(r.job_id);
      setJob({ status: r.status, error: null, cursor: null });
      activity.poke();            // ReferenceBuildIndicator polls immediately
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function dismiss() {
    try {
      await api.referenceDismiss(update ? "update" : "first");
      setHidden(true);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <Card role="dialog" aria-modal="true" aria-labelledby="reference-prompt-title"
            className="w-full max-w-lg shadow-clay">
        <CardHeader className="pb-2">
          <CardTitle id="reference-prompt-title" className="text-base">
            {running
              ? t("Reference sample build in progress")
              : update
                ? t("Update the Lichess reference sample?")
                : t("Build the Lichess fair-play sample?")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            {running
              ? t("It runs in the background. You can close this window and follow progress in Settings → Reference pool.")
              : update
                ? legacy
                  ? t("The current sample predates the 500-games-per-band target. A fresh build fetches the latest Lichess monthly dump with {target} games per band; your own games are untouched.",
                      { target: status.target_per_band })
                  : t("The current sample holds {perBand} games per band ({month}). A fresh build fetches the latest Lichess monthly dump with {target} games per band; your own games are untouched.",
                      { perBand, month, target: status.target_per_band })
                : t("Fair-play verdicts compare your games with a human baseline. The Lichess open-database sample adds 500 real-time rated games per 200-Elo band from 400 up, analyzed locally with Stockfish. It is additive — your own games are untouched.")}
          </p>
          {running && (
            <p className="rounded-md bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
              {message
                ? t("Progress: {message}", { message })
                : t("Starting the reference sample build…")}
            </p>
          )}
          {err && <p className="text-xs text-destructive">{err}</p>}
          <div className="flex items-center gap-2 flex-wrap">
            {running ? (
              <Button size="sm" onClick={() => setHidden(true)}>{t("Hide")}</Button>
            ) : (
              <>
                <Button size="sm" onClick={start} disabled={busy}>
                  {busy
                    ? t("Starting the reference sample build…")
                    : update ? t("Update the sample") : t("Build the sample")}
                </Button>
                <Button size="sm" variant="outline" onClick={dismiss} disabled={busy}>
                  {t("Later")}
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
