import {
  createContext, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { api, type SyncStatus } from "@/lib/api";
import { registerFr, useT } from "@/lib/i18n";
import { Loader2, Check, AlertTriangle, X } from "lucide-react";

/**
 * Global sync status: one tracker for the latest `fetch` job — the manual
 * ↻ refresh AND the server auto-sync — surfaced app-wide so a refresh keeps
 * running (and stays visible) while the user navigates anywhere.
 *
 * Backend already reports everything via GET /api/sync/status (latest fetch
 * job: status, auto flag, new_games, error); this only polls it and reacts.
 * Two pieces of UI, both fixed bottom-right and mutually exclusive in time:
 *   - a small "syncing…" chip while a job is queued/running;
 *   - a completion toast (✓ N new games / ✗ failed) that auto-dismisses and,
 *     on click, jumps to the games list.
 *
 * Polling is adaptive: ~2 s while a job is active, ~10 s idle (to catch an
 * auto-sync starting), paused-ish (15 s) when the tab is hidden. The raw
 * latest status lives in a ref; only derived UI state is stored, so an idle
 * poll never re-renders consumers. `notifyStarted` lets the refresh button
 * light the chip up instantly instead of waiting for the next idle poll.
 */

registerFr({
  "syncing games…": "synchro des parties…",
  "auto-sync running…": "synchro auto en cours…",
  "sync complete": "synchro terminée",
  "{n} new game": "{n} nouvelle partie",
  "{n} new games": "{n} nouvelles parties",
  "sync failed: {error}": "synchro échouée : {error}",
  "go to games": "aller aux parties",
  "dismiss": "fermer",
});

interface Toast { ok: boolean; message: string; navigate: boolean }

interface SyncCtxValue {
  active: boolean;                    // a fetch job is queued/running now
  auto: boolean;                      // that job was started by the server loop
  lastCompleted: SyncStatus | null;   // newest finished job (history strip)
  doneJobId: number | null;           // bumped on each completion (reload hook)
  toast: Toast | null;
  notifyStarted: (jobId: number) => void;
  reportError: (message: string) => void;
  dismissToast: () => void;
}

const SyncCtx = createContext<SyncCtxValue | null>(null);

export function useSync(): SyncCtxValue {
  const c = useContext(SyncCtx);
  if (!c) throw new Error("useSync must be used inside <SyncProvider>");
  return c;
}

export function SyncProvider({ children, onDoneClick, extra }: {
  children: ReactNode;
  onDoneClick: () => void;            // navigate to the games list
  extra?: ReactNode;                  // extra docked status above the chips
}) {
  const t = useT();
  const [active, setActive] = useState(false);
  const [auto, setAuto] = useState(false);
  const [lastCompleted, setLastCompleted] = useState<SyncStatus | null>(null);
  const [doneJobId, setDoneJobId] = useState<number | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  const tRef = useRef(t); tRef.current = t;
  const activeRef = useRef(false);              // drives the poll delay
  const seenActiveJobId = useRef<number | null>(null);  // job we watched run
  const notifiedJobId = useRef<number | null>(null);    // job we already toasted
  const completedJobId = useRef<number | null>(null);   // job in lastCompleted
  const pollRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const tick = async () => {
      window.clearTimeout(timer);
      if (stop) return;
      if (document.hidden) { timer = window.setTimeout(tick, 15_000); return; }
      try {
        const s = await api.syncStatus();
        if (stop) return;
        const isActive = s != null && (s.status === "queued" || s.status === "running");
        activeRef.current = isActive;
        setActive(isActive);                 // same primitive => React bails out
        setAuto(s?.auto ?? false);
        if (isActive && s) seenActiveJobId.current = s.job_id;
        if (s && (s.status === "complete" || s.status === "failed")) {
          if (completedJobId.current !== s.job_id) {
            completedJobId.current = s.job_id;
            setLastCompleted(s);
          }
          // only toast a job we actually watched run, once
          if (s.job_id === seenActiveJobId.current && notifiedJobId.current !== s.job_id) {
            notifiedJobId.current = s.job_id;
            setDoneJobId(s.job_id);
            const tt = tRef.current;
            setToast(s.status === "complete"
              ? { ok: true, navigate: true, message:
                  s.new_games != null && s.new_games > 0
                    ? (s.new_games === 1
                        ? tt("{n} new game", { n: s.new_games })
                        : tt("{n} new games", { n: s.new_games }))
                    : tt("sync complete") }
              : { ok: false, navigate: true,
                  message: tt("sync failed: {error}", { error: s.error ?? "unknown error" }) });
          }
        }
      } catch { /* transient poll failure — retry on the next tick */ }
      timer = window.setTimeout(tick, activeRef.current ? 2_000 : 10_000);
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

  const notifyStarted = (jobId: number) => {
    seenActiveJobId.current = jobId;
    activeRef.current = true;
    pollRef.current?.();               // poll now so the chip lights up at once
  };
  const reportError = (message: string) =>
    setToast({ ok: false, navigate: false, message });
  const dismissToast = () => setToast(null);

  return (
    <SyncCtx.Provider value={{ active, auto, lastCompleted, doneJobId, toast,
                               notifyStarted, reportError, dismissToast }}>
      {children}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2">
        {extra}
        <SyncChip />
        <SyncToast onDoneClick={onDoneClick} />
      </div>
    </SyncCtx.Provider>
  );
}

function SyncChip() {
  const { active, auto } = useSync();
  const t = useT();
  if (!active) return null;
  return (
    <div className="flex items-center gap-2 rounded-full
                    bg-card px-3 py-1.5 text-sm shadow-clay ring-1 ring-foreground/10"
         role="status" aria-live="polite">
      <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      <span className="text-foreground">
        {auto ? t("auto-sync running…") : t("syncing games…")}
      </span>
    </div>
  );
}

function SyncToast({ onDoneClick }: { onDoneClick: () => void }) {
  const { toast, dismissToast } = useSync();
  const t = useT();
  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(dismissToast, 8_000);
    return () => window.clearTimeout(h);
  }, [toast, dismissToast]);
  if (!toast) return null;
  const click = () => { if (toast.navigate) onDoneClick(); dismissToast(); };
  return (
    <div className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                    rounded-xl bg-card px-3 py-2 text-sm shadow-clay ring-1 ring-foreground/10"
         role={toast.navigate ? "button" : undefined}
         tabIndex={toast.navigate ? 0 : undefined}
         onClick={toast.navigate ? click : undefined}
         onKeyDown={toast.navigate ? (e) => {
           if (e.key === "Enter" || e.key === " ") { e.preventDefault(); click(); }
         } : undefined}
         title={toast.navigate ? t("go to games") : undefined}
         style={toast.navigate ? { cursor: "pointer" } : undefined}>
      {toast.ok
        ? <Check className="size-4 shrink-0 text-success" />
        : <AlertTriangle className="size-4 shrink-0" style={{ color: "var(--error)" }} />}
      <span className="flex-1 text-foreground">{toast.message}</span>
      <button type="button" aria-label={t("dismiss")}
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
              onClick={(e) => { e.stopPropagation(); dismissToast(); }}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}