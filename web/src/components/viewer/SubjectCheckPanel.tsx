import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SubjectReport } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { FairPlayDot, SIGNAL_NAME } from "@/components/viewer/FairPlayDot";
import { SiteIcon } from "@/components/SiteIcon";
import { registerFr, useT } from "@/lib/i18n";
import { formatDate } from "@/lib/date";
import { X, Loader2, RefreshCw, Star, TriangleAlert } from "lucide-react";

// FR entries for the subject-check overlay (page-local; shared keys live in
// FairPlayDot / the fair-play page).
registerFr({
  "Check this player": "Vérifier ce joueur",
  "Checking {username} — fetching their last {limit} games…":
    "Vérification de {username} — récupération de ses {limit} dernières parties…",
  "Fetching games…": "Récupération des parties…",
  "Analyzing with the engine…": "Analyse moteur en cours…",
  "Subject check — {username}": "Vérification — {username}",
  "Recent games checked": "Parties récentes vérifiées",
  "games analyzed": "parties analysées",
  "Counted decisions": "Décisions comptées",
  "decisions": "décisions",
  "Flagged games": "Parties signalées",
  "expected by chance": "attendues par le hasard",
  "Sample verdict": "Verdict de l'échantillon",
  "clear": "propre",
  "watch": "à surveiller",
  "elevated": "élevé",
  "strong": "fort",
  "insufficient data": "données insuffisantes",
  "Not enough data — {n} counted decisions is below the {min} needed to conclude anything. The check analyzed what it could; run it again when more games are available.":
    "Pas assez de données — {n} décisions comptées est sous le seuil de {min} requis pour conclure quoi que ce soit. La vérification a analysé ce qu'elle a pu ; relance-la quand plus de parties seront disponibles.",
  "Standout games": "Parties marquantes",
  "games beyond the top 5% of the rating band (accuracy or perfect rate) — a burst the sample mean would dilute":
    "parties au-delà du top 5 % de la bande de rating (précision ou coups parfaits) — une flambée que la moyenne diluerait",
  "Consistency": "Cohérence",
  "per-game accuracy spread": "écart de précision inter-parties",
  "lower = steadier play; humans vary, assistance is steady (one-way signal — it never lowers suspicion)":
    "plus bas = jeu plus régulier ; les humains varient, l'aide est régulière (signal à sens unique — il ne fait jamais baisser la suspicion)",
  "Rating band": "Bande de rating",
  "±{width} Elo around {center} ({slots} rated slots in the reference pool)":
    "±{width} Elo autour de {center} ({slots} slots notés dans le pool de référence)",
  "no reliable peer band — clock/burst signals only":
    "pas de bande de pairs fiable — signaux horloge/rafale seulement",
  "Base flag rate": "Taux de signalement de base",
  "of the reference pool's judged games reach watch+ under the same profile":
    "des parties jugées du pool de référence atteignent « à surveiller » ou plus avec le même profil",
  "Per-game verdicts": "Verdicts par partie",
  "no games found for this player": "aucune partie trouvée pour ce joueur",
  "not analyzed yet": "pas encore analysée",
  "open game": "ouvrir la partie",
  "The reference pool is your library plus a Lichess sample (200 games per 200-Elo band from 400 up) — a subject outside the sampled range is judged on clock/burst signals only. Results are statistical anomalies, never proof; preparation and sandbagging look identical.":
    "Le pool de référence est ta bibliothèque plus un échantillon Lichess (200 parties par bande de 200 Elo dès 400) — un joueur hors de la plage échantillonnée n'est jugé que sur les signaux horloge/rafale. Les résultats sont des anomalies statistiques, jamais des preuves ; la préparation et le sandbagging sont identiques.",
  "close": "fermer",
  "re-check": "re-vérifier",
  "check failed: {error}": "vérification échouée : {error}",
  "{n} game(s) fetched": "{n} partie(s) récupérée(s)",
});

const VERDICT_STYLE: Record<string, string> = {
  clear: "bg-[var(--success)]/15 text-[var(--success)]",
  watch: "bg-[var(--warning)]/15 text-[var(--warning)]",
  elevated: "bg-[var(--warning)]/25 text-[var(--warning)]",
  strong: "bg-[var(--error)]/15 text-[var(--error)]",
  insufficient_data: "bg-muted text-muted-foreground",
};

function verdictLabel(verdict: string): string {
  switch (verdict) {
    case "clear": return "clear";
    case "watch": return "watch";
    case "elevated": return "elevated";
    case "strong": return "strong";
    default: return "insufficient data";
  }
}

/** The subject-check overlay: queue the background check (fetch + ingest +
 * engine analysis of the player's recent games), poll the job, then show the
 * aggregated report. Opened from the game page's player card or the
 * fair-play page. `onOpenGame` lets a per-game row jump to the game view. */
export function SubjectCheckPanel({ source, username, rating, limit = 20,
                                    onOpenGame, onClose }: {
  source: string; username: string; rating?: number | null;
  limit?: number; onOpenGame?: (id: number) => void; onClose: () => void;
}) {
  const t = useT();
  const [phase, setPhase] = useState<"starting" | "running" | "done" | "error">("starting");
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ fetched?: number; new_games?: number; analyzed?: number } | null>(null);
  const [report, setReport] = useState<SubjectReport | null>(null);
  const jobId = useRef<number | null>(null);
  const stopped = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // one flow, driven twice: on mount, and by the re-check button (which
  // resets the state and calls start again)
  const start = useCallback(() => {
    stopped.current = false;
    setPhase("starting"); setReport(null); setError(null);
    setCursor(null); jobId.current = null;
    const tick = async () => {
      if (stopped.current || jobId.current == null) return;
      try {
        const job = await api.job(jobId.current);
        if (stopped.current) return;
        if (job.status === "complete") {
          setCursor(job.cursor ? JSON.parse(job.cursor) : null);
          try {
            setReport(await api.subjectReport(source, username, limit));
            setPhase("done");
          } catch (e) {
            // 404 = the player has no games in the DB (the profile was
            // empty or everything was already there un-analyzable)
            setError(e instanceof Error ? e.message : String(e));
            setPhase("error");
          }
          return;
        }
        if (job.status === "failed") {
          setError(job.error ?? "check failed");
          setPhase("error");
          return;
        }
        timer.current = setTimeout(tick, job.status === "running" ? 1500 : 800);
      } catch {
        timer.current = setTimeout(tick, 2500);   // transient poll failure
      }
    };
    (async () => {
      try {
        const r = await api.subjectCheck(source, username, limit);
        if (stopped.current) return;
        jobId.current = r.job_id;
        setPhase("running");
        tick();
      } catch (e) {
        if (stopped.current) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase("error");
      }
    })();
  }, [source, username, limit]);

  useEffect(() => {
    start();
    return () => {
      stopped.current = true;
      clearTimeout(timer.current);
    };
  }, [start]);

  const standoutIds = new Set((report?.standouts ?? []).map((s) => s.game_id));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 sm:p-8"
         onClick={onClose}>
      <div className="w-full max-w-2xl rounded-xl border bg-card shadow-clay"
           onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <SiteIcon site={source} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {t("Subject check — {username}", { username })}
            {rating != null && (
              <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
                {rating}
              </span>
            )}
          </h2>
          <button className="rounded p-1 hover:bg-muted" onClick={onClose}
                  aria-label={t("close")} title={t("close")}>
            <X className="size-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-4 py-3">
          {phase === "starting" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t("Checking {username} — fetching their last {limit} games…",
                 { username, limit })}
            </p>
          )}
          {phase === "running" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {cursor?.fetched != null
                ? t("{n} game(s) fetched", { n: cursor.fetched })
                : t("Fetching games…")}
              {cursor?.analyzed != null && cursor.analyzed > 0 && (
                <> · {t("Analyzing with the engine…")}</>
              )}
            </p>
          )}
          {phase === "error" && (
            <div className="flex items-start gap-2 text-sm text-[var(--error)]">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span>{t("check failed: {error}", { error: error ?? "?" })}</span>
            </div>
          )}
          {phase === "done" && report && (
            <ReportView report={report} standoutIds={standoutIds}
                        onOpenGame={onOpenGame} onRecheck={start} />
          )}
        </div>
      </div>
    </div>
  );
}

function ReportView({ report, standoutIds, onOpenGame, onRecheck }: {
  report: SubjectReport; standoutIds: Set<number>;
  onOpenGame?: (id: number) => void; onRecheck: () => void;
}) {
  const t = useT();
  const r = report;
  return (
    <div className="flex flex-col gap-4 text-sm">
      {/* verdict banner */}
      <div className="flex items-center gap-3">
        <span className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${VERDICT_STYLE[r.verdict] ?? VERDICT_STYLE.insufficient_data}`}>
          {t(verdictLabel(r.verdict))}
        </span>
        <span className="text-xs text-muted-foreground">
          {r.flagged} {t("Flagged games")} · {r.expected_by_chance} {t("expected by chance")}
        </span>
        <Button size="sm" variant="outline" className="ml-auto h-7 px-2 text-xs"
                onClick={onRecheck} title={t("re-check")}>
          <RefreshCw className="size-3.5" />
        </Button>
      </div>

      {!r.enough_data && (
        <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          {t("Not enough data — {n} counted decisions is below the {min} needed to conclude anything. The check analyzed what it could; run it again when more games are available.",
             { n: r.decisions, min: r.min_decisions })}
        </p>
      )}

      {/* stats grid */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t("Recent games checked")}
              value={`${r.games_analyzed}/${r.games_found}`} />
        <Stat label={t("Counted decisions")}
              value={`${r.decisions}`} sub={t("decisions")} />
        <Stat label={t("Flagged games")}
              value={`${r.flagged}`} sub={`${t("expected by chance")} ${r.expected_by_chance}`} />
        <Stat label={t("Base flag rate")}
              value={`${Math.round(r.base_rate * 100)}%`}
              sub={t("of the reference pool's judged games reach watch+ under the same profile")} />
      </div>

      {/* band + consistency */}
      <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        <p>
          <b className="text-foreground">{t("Rating band")}:</b>{" "}
          {r.band
            ? t("±{width} Elo around {center} ({slots} rated slots in the reference pool)",
                { width: r.band.width, center: r.band.center, slots: r.band.slots })
            : t("no reliable peer band — clock/burst signals only")}
        </p>
        {r.consistency && (
          <p>
            <b className="text-foreground">{t("Consistency")}:</b>{" "}
            ±{r.consistency.stddev_acc} {t("per-game accuracy spread")}
            {" "}({r.consistency.min_acc}–{r.consistency.max_acc})
            {" · "}{t("lower = steadier play; humans vary, assistance is steady (one-way signal — it never lowers suspicion)")}
          </p>
        )}
      </div>

      {/* standouts */}
      {r.standouts.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("Standout games")} — {t("games beyond the top 5% of the rating band (accuracy or perfect rate) — a burst the sample mean would dilute")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {r.standouts.map((s) => (
              <button key={s.game_id}
                      className="flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs hover:bg-muted"
                      onClick={() => onOpenGame?.(s.game_id)}
                      title={t("open game")}>
                <Star className="size-3 text-[var(--warning)]" />#{s.game_id}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* per-game rows */}
      <div>
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Per-game verdicts")}
        </p>
        {r.per_game.length === 0 && (
          <p className="text-xs text-muted-foreground">{t("no games found for this player")}</p>
        )}
        <ul className="flex flex-col gap-1">
          {r.per_game.map((g) => (
            <li key={g.game_id}
                className="flex items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/60">
              <button className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline"
                      onClick={() => onOpenGame?.(g.game_id)}>
                {g.start_utc ? formatDate(g.start_utc) : `#${g.game_id}`}
                {" · "}{g.color === "white" ? "W" : "B"}
                {g.rating != null && ` · ${g.rating}`}
                {g.time_class && ` · ${g.time_class}`}
              </button>
              {standoutIds.has(g.game_id) && (
                <Star className="size-3 shrink-0 text-[var(--warning)]" />
              )}
              {g.analyzed ? (
                <>
                  <FairPlayDot level={g.level ?? "unknown"} />
                  <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
                    {g.qual_moves} mv
                  </span>
                  {g.signals.length > 0 && (
                    <span className="hidden shrink-0 gap-1 sm:flex">
                      {g.signals.slice(0, 2).map((s) => (
                        <span key={s.key} className="rounded bg-muted px-1 py-0.5 text-[10px]">
                          {SIGNAL_NAME[s.key] ? t(SIGNAL_NAME[s.key]) : s.key}
                        </span>
                      ))}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-[10px] text-muted-foreground">{t("not analyzed yet")}</span>
              )}
            </li>
          ))}
        </ul>
      </div>

      <p className="text-[10px] leading-relaxed text-muted-foreground">
        {t("The reference pool is your library plus a Lichess sample (200 games per 200-Elo band from 400 up) — a subject outside the sampled range is judged on clock/burst signals only. Results are statistical anomalies, never proof; preparation and sandbagging look identical.")}
      </p>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border px-2.5 py-1.5">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-base font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-[10px] leading-tight text-muted-foreground">{sub}</div>}
    </div>
  );
}