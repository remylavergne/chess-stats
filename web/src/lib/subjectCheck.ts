import { useSyncExternalStore } from "react";
import { api, ApiError } from "@/lib/api";

/** A subject check (fetch + engine analysis of one player's recent games)
 *  runs as a background job. This tiny module-level store tracks the last
 *  launched check and polls its job until it finishes — closing the dialog
 *  does NOT stop the check: the page keeps showing a spinner on the player's
 *  shield while it runs, and reopening the shield attaches to the same job
 *  instead of launching a duplicate. */

export interface SubjectCheckCursor {
  fetched?: number;
  new_games?: number;
  analyzed?: number;
  cancelled?: boolean;
}

export type SubjectCheckStatus = "queued" | "running" | "complete"
  | "failed" | "cancelled";

export interface ActiveSubjectCheck {
  jobId: number;
  source: string;
  username: string;
  rating: number | null;
  limit: number;
  status: SubjectCheckStatus;
  cursor: SubjectCheckCursor | null;
  error: string | null;
  /** true when the job completed and its report was not opened yet — the
   *  shield shows a dot until the dialog acknowledges it */
  ready: boolean;
}

const VALID_STATUSES: SubjectCheckStatus[] = [
  "queued", "running", "complete", "failed", "cancelled",
];

let state: ActiveSubjectCheck | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;          // bumped on every track/clear: stale polls bail
const listeners = new Set<() => void>();

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
const snapshot = () => state;
const emit = () => { for (const fn of listeners) fn(); };

/** Reactive view of the tracked check (null before any check this session). */
export function useSubjectCheck(): ActiveSubjectCheck | null {
  return useSyncExternalStore(subscribe, snapshot);
}

export function getSubjectCheck(): ActiveSubjectCheck | null {
  return state;
}

/** True while `source`/`username` matches the in-flight check. */
export function isCheckRunning(state: ActiveSubjectCheck | null,
                                source: string,
                                username: string | null | undefined): boolean {
  return !!state
    && (state.status === "queued" || state.status === "running")
    && state.source === source
    && !!username
    && state.username.toLowerCase() === username.toLowerCase();
}

/** True when the last completed check for this player still has an unseen
 *  report (background check finished while the dialog was closed). */
export function isCheckReady(state: ActiveSubjectCheck | null,
                             source: string,
                             username: string | null | undefined): boolean {
  return !!state
    && state.ready
    && state.status === "complete"
    && state.source === source
    && !!username
    && state.username.toLowerCase() === username.toLowerCase();
}

/** The dialog opened the report: clear the "ready" dot for that job. */
export function acknowledgeSubjectCheck(jobId: number): void {
  if (!state || state.jobId !== jobId || !state.ready) return;
  state = { ...state, ready: false };
  emit();
}

function parseCursor(raw: string | null): SubjectCheckCursor | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SubjectCheckCursor;
  } catch {
    return null;
  }
}

/** Follow a job (fresh or reused): poll it until a terminal status. The
 *  polling loop lives here, not in the dialog, so it keeps running after the
 *  dialog closes until the job ends. */
export function trackSubjectCheck(init: {
  jobId: number; source: string; username: string;
  rating: number | null; limit: number;
}): void {
  const token = ++generation;
  clearTimeout(timer);
  state = { ...init, status: "queued", cursor: null, error: null, ready: false };
  emit();
  const poll = async () => {
    if (token !== generation) return;
    const cur = state;
    if (!cur) return;
    try {
      const job = await api.job(cur.jobId);
      if (token !== generation) return;
      const raw = job.status as SubjectCheckStatus;
      const status = VALID_STATUSES.includes(raw) ? raw : cur.status;
      state = {
        ...cur,
        status,
        cursor: parseCursor(job.cursor) ?? cur.cursor,
        error: job.error,
        ready: status === "complete" ? true : cur.ready,
      };
      emit();
      if (status === "queued" || status === "running") {
        timer = setTimeout(poll, status === "running" ? 1500 : 800);
      }
    } catch (e) {
      if (token !== generation) return;
      // the job is gone (deleted DB / reset): stop polling, show the error
      if (e instanceof ApiError && e.status === 404) {
        state = { ...cur, status: "failed", error: e.message };
        emit();
        return;
      }
      timer = setTimeout(poll, 2500);   // transient poll failure
    }
  };
  timer = setTimeout(poll, 500);
}

/** Ask the tracked job to stop (server-side flag; the job ends `cancelled`). */
export function cancelSubjectCheck(jobId: number): Promise<unknown> {
  return api.subjectCancel(jobId);
}
