import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { registerFr, useT } from "@/lib/i18n";
import { POKE_EVENT } from "@/components/ActivityIndicator";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";

/**
 * Global reference-sample build tracker: one chip, docked bottom-right next
 * to the sync badge, visible on every screen while the Lichess reference
 * build (`job kind=reference_build`) is queued or running. The build can
 * take hours, so the chip survives navigation and reloads by re-reading
 * GET /api/fairplay/reference/status on mount (the server owns the state).
 *
 * Percentage comes from the job cursor: structured `percent` when the
 * backend sent it, else parsed from the "batch 4/48" progress message (so
 * a job started by an older backend still shows its %). Before the first
 * batch (download / sampling) the chip shows the raw progress message with
 * a spinner and no fake percentage.
 *
 * On completion it toasts once (ready / failed) and auto-dismisses after 8 s.
 */

registerFr({
  "reference sample {percent}%": "échantillon de référence {percent} %",
  "reference sample build": "construction de l’échantillon de référence",
  "batch {done}/{total}": "lot {done}/{total}",
  "reference sample ready": "échantillon de référence prêt",
  "reference sample failed: {error}":
    "échantillon de référence : échec de la construction ({error})",
  "open reference settings": "ouvrir les réglages de référence",
  "dismiss": "fermer",
});

export interface BuildCursor {
  message: string | null;
  percent: number | null;
  batch: number | null;
  batches: number | null;
}

const EMPTY_CURSOR: BuildCursor = {
  message: null, percent: null, batch: null, batches: null,
};

/** Parse a reference_build job cursor into message + structured progress. */
export function parseBuildCursor(cursor: string | null | undefined): BuildCursor {
  if (!cursor) return EMPTY_CURSOR;
  try {
    const v = JSON.parse(cursor) as Record<string, unknown>;
    const message = typeof v.message === "string" ? v.message : null;
    let batch = typeof v.batch === "number" && Number.isFinite(v.batch)
      ? v.batch : null;
    let batches = typeof v.batches === "number" && Number.isFinite(v.batches)
      ? v.batches : null;
    let percent = typeof v.percent === "number" && Number.isFinite(v.percent)
      ? Math.max(0, Math.min(100, Math.round(v.percent))) : null;
    if (message) {
      const m = /batch (\d+)\/(\d+)/.exec(message);
      if (m) {
        batch ??= Number(m[1]);
        batches ??= Number(m[2]);
        if (percent == null && batches) {
          percent = Math.round((100 * (batch ?? 0)) / batches);
        }
      }
    }
    return { message, percent, batch, batches };
  } catch {
    return EMPTY_CURSOR;
  }
}

interface ActiveBuild { jobId: number; cursor: BuildCursor }
interface BuildToast { ok: boolean; message: string }

export function ReferenceBuildIndicator({ onOpenSettings }: {
  onOpenSettings: () => void;
}) {
  const t = useT();
  const [active, setActive] = useState<ActiveBuild | null>(null);
  const [toast, setToast] = useState<BuildToast | null>(null);

  const tRef = useRef(t); tRef.current = t;
  const activeRef = useRef(false);              // drives the poll delay
  const watchedJobId = useRef<number | null>(null);
  const notifiedJobId = useRef<number | null>(null);
  const pollRef = useRef<(() => void) | undefined>(undefined);

  // the activity provider pokes global status trackers when a job starts
  // (Settings build / ReferencePrompt): poll now instead of waiting for the
  // idle timer
  useEffect(() => {
    const onPoke = () => pollRef.current?.();
    window.addEventListener(POKE_EVENT, onPoke);
    return () => window.removeEventListener(POKE_EVENT, onPoke);
  }, []);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const tick = async () => {
      window.clearTimeout(timer);
      if (stop) return;
      if (document.hidden) { timer = window.setTimeout(tick, 15_000); return; }
      try {
        const s = await api.referenceStatus();
        if (stop) return;
        const job = s?.active_job ?? null;
        const wasActive = activeRef.current;
        const prevJobId = watchedJobId.current;
        if (job) {
          activeRef.current = true;
          watchedJobId.current = job.job_id;
          setActive({ jobId: job.job_id, cursor: parseBuildCursor(job.cursor) });
        } else {
          activeRef.current = false;
          setActive(null);
          if (wasActive && prevJobId != null
              && notifiedJobId.current !== prevJobId) {
            notifiedJobId.current = prevJobId;
            watchedJobId.current = null;
            try {
              const j = await api.job(prevJobId);
              if (stop) return;
              const tt = tRef.current;
              setToast(j.status === "complete"
                ? { ok: true, message: tt("reference sample ready") }
                : { ok: false, message: tt("reference sample failed: {error}",
                    { error: j.error ?? "unknown error" }) });
            } catch { /* lost completion poll — no toast */ }
          }
        }
      } catch { /* transient poll failure — retry on the next tick */ }
      timer = window.setTimeout(tick, activeRef.current ? 2_000 : 60_000);
    };
    pollRef.current = tick;
    tick();
    const onVis = () => { if (!document.hidden) pollRef.current?.(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop = true; window.clearTimeout(timer); pollRef.current = undefined;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 8_000);
    return () => window.clearTimeout(h);
  }, [toast]);

  const cur = active?.cursor ?? EMPTY_CURSOR;
  const { message, percent, batch, batches } = cur;
  return (
    <>
      {active && (
        <div role="status" aria-live="polite" data-testid="reference-build-chip"
             className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                        rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                        ring-1 ring-foreground/10">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          <button type="button" onClick={onOpenSettings}
                  title={t("open reference settings")}
                  className="flex min-w-0 flex-1 flex-col items-start text-left cursor-pointer">
            <span className="text-foreground">
              {percent != null
                ? t("reference sample {percent}%", { percent })
                : t("reference sample build")}
            </span>
            {percent != null && batch != null && batches != null && (
              <span className="text-xs text-muted-foreground">
                {t("batch {done}/{total}", { done: batch, total: batches })}
              </span>
            )}
            {percent == null && message && (
              <span className="max-w-[16rem] truncate text-xs text-muted-foreground">
                {message}
              </span>
            )}
            {percent != null && (
              <span className="mt-1 block h-1 w-32 max-w-full overflow-hidden
                               rounded-full bg-muted" aria-hidden="true">
                <span className="block h-full bg-primary transition-[width]"
                      style={{ width: `${percent}%` }} />
              </span>
            )}
          </button>
        </div>
      )}
      {toast && (
        <div role="status" aria-live="polite"
             className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                        rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                        ring-1 ring-foreground/10">
          {toast.ok
            ? <Check className="size-4 shrink-0 text-success" />
            : <AlertTriangle className="size-4 shrink-0"
                             style={{ color: "var(--error)" }} />}
          <span className="flex-1 text-foreground">{toast.message}</span>
          <button type="button" aria-label={t("dismiss")}
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={() => setToast(null)}>
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
