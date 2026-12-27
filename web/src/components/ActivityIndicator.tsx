import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type ReactNode,
} from "react";
import {
  api, type ActivityJob, type ActivityMoment, type ActivityRecent,
} from "@/lib/api";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { AlertTriangle, Bell, Check, Loader2, X } from "lucide-react";

/**
 * Global activity tracker for long-running work, docked bottom-right beside
 * the sync chip and the reference-build chip (rendered through SyncProvider's
 * dock slot), plus the header bell menu listing running and recent events.
 * Two sources:
 *   - server state: GET /api/activity/active lists queued/running work that
 *     survives navigation and reloads — coach moment generation
 *     (coach_request, with live done/total progress) and the tracked job
 *     kinds (habit_fit, subject_check, opponent_sweep, country_sweep) — plus
 *     `recent`, the newest finished events for the bell;
 *   - local blocking calls: `useActivity().run({ label, done, target }, fn)`
 *     wraps an in-flight request so the chip shows at once even if the user
 *     switches tab; the finished event feeds the bell too. `target`
 *     ({kind:"game"|"settings"|"tab"}) makes the chip, toast and bell row
 *     clickable to come back to the page (or game) it belongs to.
 * A finished item raises a ✓/✗ toast once (8 s) — jobs and moments are
 * re-read from their own endpoint to tell success from failure.
 */

registerFr({
  "coach moments — game #{n}": "moments du coach — partie #{n}",
  "coach moments ready — game #{n}": "moments du coach prêts — partie #{n}",
  "coach moments failed: {error}": "moments du coach : échec ({error})",
  "fitting habits…": "ajustement des habitudes…",
  "habits updated": "habitudes mises à jour",
  "habits fit failed: {error}": "ajustement des habitudes : échec ({error})",
  "checking opponent {name}…": "vérification de {name}…",
  "subject check finished": "vérification du joueur terminée",
  "subject check failed: {error}": "vérification du joueur : échec ({error})",
  "checking opponent accounts…": "vérification des comptes adverses…",
  "opponent check finished": "vérification des comptes adverses terminée",
  "opponent check failed: {error}":
    "vérification des comptes adverses : échec ({error})",
  "fetching opponent flags…": "récupération des drapeaux des adversaires…",
  "opponent flags fetched": "drapeaux des adversaires récupérés",
  "flags fetch failed: {error}": "récupération des drapeaux : échec ({error})",
  "background task": "tâche de fond",
  "failed: {error}": "échec : {error}",
  "dismiss": "fermer",
  "activity": "activité",
  "in progress": "en cours",
  "recent": "récents",
  "nothing running": "rien en cours",
  "no activity yet": "aucune activité pour l’instant",
});

type TFunc = (en: string, vars?: Record<string, string | number>) => string;

/** Where a chip, toast or bell row takes the user when clicked. */
export type ActivityTarget =
  | { kind: "game"; gameId: number }
  | { kind: "settings"; section?: string | null }
  | { kind: "tab"; tab: "coach" | "patterns" | "openings" | "fairplay" | "games" };

export interface RunOptions {
  label: string;          // chip text while pending (caller-translated)
  done?: string;          // toast on success (defaults to label)
  target?: ActivityTarget; // click returns to the page/game it belongs to
}

interface SeenMoment { kind: "moment"; item: ActivityMoment }
interface SeenJob { kind: "job"; item: ActivityJob }
type Seen = SeenMoment | SeenJob;

interface LocalOp { id: number; label: string; at: number; target?: ActivityTarget }
export interface SessionEvent {
  id: number; at: number; ok: boolean; message: string;
  target?: ActivityTarget;
}
interface Toast { ok: boolean; message: string; target?: ActivityTarget }

interface ActivityCtxValue {
  run: <T>(opts: RunOptions, fn: () => Promise<T>) => Promise<T>;
  poke: () => void;                 // poll now (after starting a server job)
  navigate: (target: ActivityTarget) => void;
  local: LocalOp[];
  moments: ActivityMoment[];
  jobs: ActivityJob[];
  recent: ActivityRecent[];
  sessionEvents: SessionEvent[];
  toast: Toast | null;
  dismissToast: () => void;
}

/** Default (no provider): run the action inline, nothing rendered. Keeps
 * page-level tests and isolated component renders working unchanged. */
const ActivityCtx = createContext<ActivityCtxValue>({
  run: (_opts, fn) => fn(),
  poke: () => {},
  navigate: () => {},
  local: [],
  moments: [],
  jobs: [],
  recent: [],
  sessionEvents: [],
  toast: null,
  dismissToast: () => {},
});

export function useActivity(): ActivityCtxValue {
  return useContext(ActivityCtx);
}

function jobBusy(t: TFunc, kind: string,
                 params?: Record<string, unknown>): string {
  const name = String(params?.username ?? "").trim();
  switch (kind) {
    case "habit_fit":
      return t("fitting habits…");
    case "subject_check":
      return name
        ? t("checking opponent {name}…", { name })
        : t("background task");
    case "opponent_sweep":
      return t("checking opponent accounts…");
    case "country_sweep":
      return t("fetching opponent flags…");
    default:
      return t("background task");
  }
}

function jobEventText(t: TFunc, kind: string, ok: boolean,
                      error: string | null): string {
  if (kind === "fetch") {
    return ok ? t("sync complete")
      : t("sync failed: {error}", { error: error ?? "unknown error" });
  }
  if (kind === "reference_build") {
    return ok ? t("reference sample ready")
      : t("reference sample failed: {error}", { error: error ?? "unknown error" });
  }
  const err = error ?? "unknown error";
  if (ok) {
    switch (kind) {
      case "habit_fit":
        return t("habits updated");
      case "subject_check":
        return t("subject check finished");
      case "opponent_sweep":
        return t("opponent check finished");
      case "country_sweep":
        return t("opponent flags fetched");
      default:
        return t("background task");
    }
  }
  switch (kind) {
    case "habit_fit":
      return t("habits fit failed: {error}", { error: err });
    case "subject_check":
      return t("subject check failed: {error}", { error: err });
    case "opponent_sweep":
      return t("opponent check failed: {error}", { error: err });
    case "country_sweep":
      return t("flags fetch failed: {error}", { error: err });
    default:
      return t("failed: {error}", { error: err });
  }
}

function jobTarget(kind: string): ActivityTarget | undefined {
  switch (kind) {
    case "habit_fit":
      return { kind: "tab", tab: "patterns" };
    case "subject_check":
      return { kind: "tab", tab: "fairplay" };
    case "opponent_sweep":
    case "country_sweep":
      return { kind: "settings", section: "opponents" };
    case "reference_build":
      return { kind: "settings", section: "reference" };
    case "fetch":
      return { kind: "tab", tab: "games" };
    default:
      return undefined;
  }
}

function recentText(t: TFunc, ev: ActivityRecent): string {
  const ok = ev.status === "complete";
  if (ev.kind === "coach_moments") {
    if (!ok) {
      return t("coach moments failed: {error}",
               { error: ev.error ?? "unknown error" });
    }
    const n = ev.my_game_no ?? ev.game_id ?? 0;
    return t("coach moments ready — game #{n}", { n });
  }
  return jobEventText(t, ev.kind, ok, ev.error);
}

function recentTarget(ev: ActivityRecent): ActivityTarget | undefined {
  if (ev.kind === "coach_moments") {
    return ev.game_id != null ? { kind: "game", gameId: ev.game_id } : undefined;
  }
  return jobTarget(ev.kind);
}

export function ActivityProvider({ children, onNavigate }: {
  children: ReactNode;
  onNavigate?: (target: ActivityTarget) => void;
}) {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const navRef = useRef(onNavigate);
  navRef.current = onNavigate;
  const [local, setLocal] = useState<LocalOp[]>([]);
  const [moments, setMoments] = useState<ActivityMoment[]>([]);
  const [jobs, setJobs] = useState<ActivityJob[]>([]);
  const [recent, setRecent] = useState<ActivityRecent[]>([]);
  const [sessionEvents, setSessionEvents] = useState<SessionEvent[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const seq = useRef(0);
  const seenRef = useRef<Map<string, Seen>>(new Map());
  const activeRef = useRef(false);
  const pollRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 8_000);
    return () => window.clearTimeout(h);
  }, [toast]);

  useEffect(() => {
    let stop = false;
    let timer = 0;

    const resolveGone = async (prev: Map<string, Seen>, cur: Set<string>) => {
      for (const [key, seen] of prev) {
        if (cur.has(key) || stop) continue;
        if (seen.kind === "moment") {
          const m = seen.item;
          try {
            const r = await api.moments(m.game_id);
            if (stop) return;
            const tt = tRef.current;
            const target: ActivityTarget = { kind: "game", gameId: m.game_id };
            if (r.status === "failed") {
              setToast({ ok: false, target, message: tt("coach moments failed: {error}",
                { error: r.error ?? "unknown error" }) });
            } else {
              const n = m.my_game_no ?? m.game_id;
              setToast({ ok: true, target, message: tt("coach moments ready — game #{n}",
                { n }) });
            }
          } catch { /* transient — no toast */ }
        } else {
          const j = seen.item;
          try {
            const r = await api.job(j.job_id);
            if (stop) return;
            const tt = tRef.current;
            const target = jobTarget(j.kind);
            if (r.status === "failed" || r.status === "cancelled") {
              setToast({ ok: false, target,
                message: jobEventText(tt, j.kind, false, r.error ?? r.status) });
            } else if (r.status === "complete") {
              setToast({ ok: true, target,
                message: jobEventText(tt, j.kind, true, null) });
            }
          } catch { /* transient — no toast */ }
        }
      }
    };

    const tick = async () => {
      window.clearTimeout(timer);
      if (stop) return;
      if (document.hidden) { timer = window.setTimeout(tick, 15_000); return; }
      try {
        const s = await api.activityActive();
        if (stop) return;
        const ms = s?.moments ?? [];
        const js = s?.jobs ?? [];
        const rec = s?.recent ?? [];
        const cur = new Map<string, Seen>();
        for (const m of ms) cur.set(`m:${m.game_id}`, { kind: "moment", item: m });
        for (const j of js) cur.set(`j:${j.job_id}`, { kind: "job", item: j });
        const prev = seenRef.current;
        seenRef.current = cur;
        activeRef.current = cur.size > 0;
        setMoments(ms);
        setJobs(js);
        setRecent(rec);
        if (prev.size > 0) void resolveGone(prev, new Set(cur.keys()));
      } catch { /* transient poll failure — retry on the next tick */ }
      timer = window.setTimeout(tick, activeRef.current ? 2_000 : 10_000);
    };
    pollRef.current = tick;
    void tick();
    const onVis = () => { if (!document.hidden) pollRef.current?.(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop = true; window.clearTimeout(timer); pollRef.current = undefined;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const poke = useCallback(() => {
    pollRef.current?.();
    window.dispatchEvent(new Event(POKE_EVENT));
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);
  const navigate = useCallback((target: ActivityTarget) => {
    navRef.current?.(target);
  }, []);

  const run = useCallback(async <T,>(opts: RunOptions,
                                      fn: () => Promise<T>): Promise<T> => {
    const id = ++seq.current;
    setLocal((l) => [...l, { id, label: opts.label, at: Date.now(),
                             target: opts.target }]);
    try {
      const res = await fn();
      setLocal((l) => l.filter((x) => x.id !== id));
      const message = opts.done ?? opts.label;
      setToast({ ok: true, message, target: opts.target });
      setSessionEvents((l) => [...l.slice(-29), {
        id, at: Date.now(), ok: true, message, target: opts.target }]);
      return res;
    } catch (e) {
      setLocal((l) => l.filter((x) => x.id !== id));
      const msg = e instanceof Error ? e.message : String(e);
      const message = tRef.current("failed: {error}", { error: msg });
      setToast({ ok: false, message, target: opts.target });
      setSessionEvents((l) => [...l.slice(-29), {
        id, at: Date.now(), ok: false, message, target: opts.target }]);
      throw e;
    }
  }, []);

  return (
    <ActivityCtx.Provider value={{ run, poke, navigate, local, moments, jobs,
                                  recent, sessionEvents, toast, dismissToast }}>
      {children}
    </ActivityCtx.Provider>
  );
}

/** Chips + toast rendered inside the bottom-right dock (SyncProvider's
 * `extra` slot). Clickable rows navigate through the provider's onNavigate. */
export function ActivityIndicator() {
  const t = useT();
  const { local, moments, jobs, toast, dismissToast, navigate } = useActivity();

  const openToast = () => {
    if (!toast) return;
    if (toast.target) navigate(toast.target);
    dismissToast();
  };

  return (
    <>
      {moments.map((m) => {
        const n = m.my_game_no ?? m.game_id;
        const hasP = m.done != null && m.total != null && m.total > 0;
        const pct = hasP
          ? Math.min(100, Math.max(0, Math.round((m.done! / m.total!) * 100)))
          : null;
        return (
          <div key={`m-${m.game_id}`} role="status" aria-live="polite"
               data-testid={`activity-moment-${m.game_id}`}
               className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                          rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                          ring-1 ring-foreground/10">
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            <button type="button"
                    onClick={() => navigate({ kind: "game", gameId: m.game_id })}
                    className="flex min-w-0 flex-1 flex-col items-start text-left cursor-pointer">
              <span className="text-foreground">
                {t("coach moments — game #{n}", { n })}
              </span>
              {m.total != null && (
                <span className="text-xs text-muted-foreground">
                  {m.done ?? 0}/{m.total}
                </span>
              )}
              {pct != null && (
                <span className="mt-1 block h-1 w-32 max-w-full overflow-hidden
                                 rounded-full bg-muted" aria-hidden="true">
                  <span className="block h-full bg-primary transition-[width]"
                        style={{ width: `${pct}%` }} />
                </span>
              )}
            </button>
          </div>
        );
      })}
      {jobs.map((j) => (
        <div key={`j-${j.job_id}`} role="status" aria-live="polite"
             data-testid={`activity-job-${j.job_id}`}
             className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                        rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                        ring-1 ring-foreground/10">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          <button type="button"
                  onClick={() => { const tg = jobTarget(j.kind); if (tg) navigate(tg); }}
                  className="min-w-0 flex-1 truncate text-left text-foreground cursor-pointer">
            {jobBusy(t, j.kind, j.params)}
          </button>
        </div>
      ))}
      {local.map((op) => (
        <div key={`l-${op.id}`} role="status" aria-live="polite"
             data-testid="activity-local"
             className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                        rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                        ring-1 ring-foreground/10">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          {op.target
            ? <button type="button" onClick={() => navigate(op.target!)}
                      className="min-w-0 flex-1 truncate text-left text-foreground cursor-pointer">
                {op.label}
              </button>
            : <span className="text-foreground">{op.label}</span>}
        </div>
      ))}
      {toast && (
        <div role={toast.target ? "button" : "status"} aria-live="polite"
             data-testid="activity-toast" tabIndex={toast.target ? 0 : undefined}
             onClick={toast.target ? openToast : undefined}
             onKeyDown={toast.target ? (e) => {
               if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openToast(); }
             } : undefined}
             style={toast.target ? { cursor: "pointer" } : undefined}
             className="flex max-w-[calc(100vw-2rem)] items-center gap-2.5
                        rounded-xl bg-card px-3 py-2 text-sm shadow-clay
                        ring-1 ring-foreground/10">
          {toast.ok
            ? <Check className="size-4 shrink-0 text-success" />
            : <AlertTriangle className="size-4 shrink-0"
                             style={{ color: "var(--error)" }} />}
          <span className="flex-1 text-foreground">{toast.message}</span>
          <button type="button" aria-label={t("dismiss")}
                  onClick={(e) => { e.stopPropagation(); dismissToast(); }}
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer">
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}

/** Window event fired by `poke()` so dedicated trackers (ReferenceBuildIndicator)
 * re-poll immediately when a server job starts. */
export const POKE_EVENT = "chessstats:poke-status";

const SEEN_KEY = "chessstats.activity.seenUtc";

interface BellRow { key: string; label: string; at?: number; ok?: boolean;
                    target?: ActivityTarget }

/** Header bell: dropdown listing running work (moments, jobs, local calls)
 * and the newest finished events (server `recent` + this session's run()).
 * A badge counts finished events newer than the last time the menu opened
 * (persisted in localStorage). Rows navigate to their game / tab / settings. */
export function ActivityBell() {
  const t = useT();
  const locale = useLocale();
  const { local, moments, jobs, recent, sessionEvents, navigate } = useActivity();
  const [open, setOpen] = useState(false);
  const [lastSeen, setLastSeen] = useState<number>(() => {
    try { return Number(localStorage.getItem(SEEN_KEY) ?? 0) || 0; }
    catch { return 0; }
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const activeRows: BellRow[] = [
    ...local.map((op) => ({ key: `a-l-${op.id}`, label: op.label, target: op.target })),
    ...moments.map((m) => {
      const n = m.my_game_no ?? m.game_id;
      const prog = m.total != null ? ` · ${m.done ?? 0}/${m.total}` : "";
      return { key: `a-m-${m.game_id}`,
               label: t("coach moments — game #{n}", { n }) + prog,
               target: { kind: "game", gameId: m.game_id } as ActivityTarget };
    }),
    ...jobs.map((j) => ({ key: `a-j-${j.job_id}`,
                          label: jobBusy(t, j.kind, j.params),
                          target: jobTarget(j.kind) })),
  ];

  const doneRows: BellRow[] = [
    ...recent.map((ev) => ({
      key: `r-${ev.kind}-${ev.job_id ?? ev.game_id ?? "x"}-${ev.at}`,
      label: recentText(t, ev),
      at: ev.at ?? 0,
      ok: ev.status === "complete",
      target: recentTarget(ev),
    })),
    ...sessionEvents.map((ev) => ({
      key: `s-${ev.id}`,
      label: ev.message,
      at: ev.at,
      ok: ev.ok,
      target: ev.target,
    })),
  ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

  const unseen = doneRows.filter((r) => (r.at ?? 0) > lastSeen).length;

  const toggle = () => {
    setOpen((o) => {
      const next = !o;
      if (next) {
        const now = Date.now();
        setLastSeen(now);
        try { localStorage.setItem(SEEN_KEY, String(now)); } catch { /* private mode */ }
      }
      return next;
    });
  };

  const openRow = (row: BellRow) => {
    if (!row.target) return;
    navigate(row.target);
    setOpen(false);
  };

  const timeOf = (at?: number) =>
    at ? new Date(at).toLocaleTimeString(locale,
      { hour: "2-digit", minute: "2-digit" }) : "";

  return (
    <div className="relative" ref={wrapRef}>
      <button type="button" onClick={toggle}
              aria-label={t("activity")} title={t("activity")}
              aria-expanded={open} aria-haspopup="menu"
              data-testid="activity-bell"
              className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer">
        <Bell className="size-4" />
        {unseen > 0 && (
          <span data-testid="activity-bell-badge"
                className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] leading-4 text-primary-foreground">
            {unseen > 9 ? "9+" : unseen}
          </span>
        )}
      </button>
      {open && (
        <div role="menu" data-testid="activity-bell-menu"
             className="absolute right-0 z-50 mt-1 max-h-[70vh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border bg-card p-2 text-sm shadow-clay">
          <div className="px-1 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("in progress")}
          </div>
          {activeRows.length === 0 ? (
            <div className="px-1 pb-2 text-xs text-muted-foreground">
              {t("nothing running")}
            </div>
          ) : activeRows.map((r) => (
            <button key={r.key} type="button" role="menuitem"
                    disabled={!r.target}
                    onClick={() => openRow(r)}
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-foreground hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent cursor-pointer">
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
              <span className="min-w-0 flex-1 break-words">{r.label}</span>
            </button>
          ))}
          <div className="px-1 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("recent")}
          </div>
          {doneRows.length === 0 ? (
            <div className="px-1 pb-1 text-xs text-muted-foreground">
              {t("no activity yet")}
            </div>
          ) : doneRows.map((r) => (
            <button key={r.key} type="button" role="menuitem"
                    disabled={!r.target}
                    onClick={() => openRow(r)}
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-foreground hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent cursor-pointer">
              {r.ok
                ? <Check className="size-3.5 shrink-0 text-success" />
                : <AlertTriangle className="size-3.5 shrink-0"
                                 style={{ color: "var(--error)" }} />}
              <span className="min-w-0 flex-1 break-words">{r.label}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {timeOf(r.at)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
