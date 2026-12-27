import { useCallback, useEffect, useRef, useState } from "react";
import { api, type SubjectReport } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { StatTile } from "@/components/StatTile";
import { FairPlayDot, SIGNAL_NAME } from "@/components/viewer/FairPlayDot";
import { SiteIcon } from "@/components/SiteIcon";
import { registerFr, useT } from "@/lib/i18n";
import { formatDate } from "@/lib/date";
import { acknowledgeSubjectCheck, cancelSubjectCheck, getSubjectCheck,
         trackSubjectCheck, useSubjectCheck } from "@/lib/subjectCheck";
import { useActivity } from "@/components/ActivityIndicator";
import { ClipboardCheck, ListChecks, Percent, TriangleAlert, X, Loader2, RefreshCw, Star } from "lucide-react";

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
  "1 flagged game": "1 partie signalée",
  "{n} flagged games": "{n} parties signalées",
  "decision": "décision",
  "Report ready — click to view": "Rapport prêt — cliquer pour voir",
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
  "☆ standout — a game beyond the top 5% of the rating band (midgame accuracy or perfect rate); not a suspicion signal":
    "☆ marquante — une partie au-delà du top 5 % de la bande de rating (précision milieu ou coups parfaits) ; pas un signal de suspicion",
  "outstanding: {why}": "marquante : {why}",
  "standout": "marquante",
  "midgame accuracy {value}% ≥ {cut}% (top 5% of the ±{width} Elo band)":
    "précision milieu {value} % ≥ {cut} % (top 5 % de la bande ±{width} Elo)",
  "perfect rate {value}% ≥ {cut}% (top 5% of the ±{width} Elo band)":
    "coups parfaits {value} % ≥ {cut} % (top 5 % de la bande ±{width} Elo)",
  "no games found for this player": "aucune partie trouvée pour ce joueur",
  "not analyzed yet": "pas encore analysée",
  "open game": "ouvrir la partie",
  "The reference pool is your library plus a Lichess sample (500 games per 200-Elo band from 400 up) — a subject outside the sampled range is judged on clock/burst signals only. Results are statistical anomalies, never proof; preparation and sandbagging look identical.":
    "Le pool de référence est ta bibliothèque plus un échantillon Lichess (500 parties par bande de 200 Elo dès 400) — un joueur hors de la plage échantillonnée n'est jugé que sur les signaux horloge/rafale. Les résultats sont des anomalies statistiques, jamais des preuves ; la préparation et le sandbagging sont identiques.",
  "close": "fermer",
  "re-check": "re-vérifier",
  "check failed: {error}": "vérification échouée : {error}",
  "{n} game(s) fetched": "{n} partie(s) récupérée(s)",
  "Stop": "Arrêter",
  "Retry": "Réessayer",
  "Check cancelled.": "Vérification annulée.",
  "Check in progress…": "Vérification en cours…",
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
 * engine analysis of the player's recent games), follow the job through the
 * shared subjectCheck store (which keeps polling after the dialog closes),
 * then show the aggregated report. Opened from the game page's player card
 * or the fair-play page. Reopening the shield of a player whose check is
 * still running attaches to that job; a check that finished this session
 * replays its report without a new fetch. `onOpenGame` lets a per-game row
 * jump to the game view. */
export function SubjectCheckPanel({ source, username, rating = null, limit = 20,
                                    onOpenGame, onClose }: {
  source: string; username: string; rating?: number | null;
  limit?: number; onOpenGame?: (id: number) => void; onClose: () => void;
}) {
  const t = useT();
  const activity = useActivity();
  const active = useSubjectCheck();
  const mine = active && active.source === source
    && active.username.toLowerCase() === username.toLowerCase() ? active : null;
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<SubjectReport | null>(null);
  const alive = useRef(true);
  const reportFor = useRef<number | null>(null);    // job whose report is loaded
  const launchedKey = useRef<string | null>(null);  // StrictMode double-effect guard

  const launch = useCallback(async () => {
    setStarting(true); setError(null); setReport(null);
    reportFor.current = null;
    try {
      const r = await api.subjectCheck(source, username, limit);
      // track even after unmount: the job keeps running server-side and the
      // page spinner reads the store
      trackSubjectCheck({ jobId: r.job_id, source, username, rating, limit });
      activity.poke();            // light the bottom-right activity chip
      if (!alive.current) return;
      setStarting(false);
    } catch (e) {
      if (!alive.current) return;
      setStarting(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [source, username, limit, rating, activity]);

  const loadReport = useCallback(async (jobId: number) => {
    if (reportFor.current === jobId) return;
    reportFor.current = jobId;
    // opening the report clears the shield's "ready" dot even when the
    // report 404s (check finished with zero fetched games)
    acknowledgeSubjectCheck(jobId);
    try {
      const r = await api.subjectReport(source, username, limit);
      if (!alive.current) return;
      setReport(r);
    } catch (e) {
      if (!alive.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [source, username, limit]);

  // on mount (or subject change): attach to an in-flight / just-finished
  // check for this player; otherwise launch one (the server cancels any
  // other running check and starts this one — no 409 dead-end). The key
  // guard makes React StrictMode's mount→cleanup→mount in dev fire ONE
  // launch, not two.
  useEffect(() => {
    alive.current = true;
    const key = `${source}\u0000${username.toLowerCase()}\u0000${limit}`;
    const fresh = launchedKey.current !== key;
    launchedKey.current = key;
    if (fresh) {
      setStarting(false); setError(null); setReport(null);
      reportFor.current = null;
      const st = getSubjectCheck();
      const same = !!st
        && st.source === source
        && st.username.toLowerCase() === username.toLowerCase()
        && (st.status === "queued" || st.status === "running"
            || st.status === "complete");
      if (!same) void launch();
    }
    return () => { alive.current = false; };
  }, [source, username, limit, launch]);

  // a completed job → fetch its report (also when attaching to a finished
  // check from this session)
  useEffect(() => {
    if (mine?.status === "complete") void loadReport(mine.jobId);
  }, [mine, loadReport]);

  const stop = useCallback(() => {
    if (!mine) return;
    cancelSubjectCheck(mine.jobId).catch(() => { /* next poll shows reality */ });
  }, [mine]);

  const running = starting
    || (mine != null && (mine.status === "queued" || mine.status === "running"));

  const standoutIds = new Set((report?.standouts ?? []).map((s) => s.game_id));
  const retry = (
    <div className="mt-2">
      <Button size="sm" variant="outline" className="h-7 px-2 text-xs"
              onClick={() => void launch()}>
        {t("Retry")}
      </Button>
    </div>
  );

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
          {running && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 shrink-0 animate-spin" />
              <span className="min-w-0 flex-1">
                {starting || !mine?.cursor
                  ? t("Checking {username} — fetching their last {limit} games…",
                      { username, limit })
                  : <>
                      {mine.cursor.fetched != null
                        ? t("{n} game(s) fetched", { n: mine.cursor.fetched })
                        : t("Fetching games…")}
                      {mine.cursor.analyzed != null && mine.cursor.analyzed > 0 && (
                        <> · {t("Analyzing with the engine…")}</>
                      )}
                    </>}
              </span>
              {mine && !starting && (
                <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs"
                        onClick={stop}>
                  {t("Stop")}
                </Button>
              )}
            </div>
          )}
          {!running && mine?.status === "cancelled" && (
            <div className="text-sm text-muted-foreground">
              <p>{t("Check cancelled.")}</p>
              {retry}
            </div>
          )}
          {!running && mine?.status === "failed" && (
            <div className="text-sm text-[var(--error)]">
              <p className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                <span>{t("check failed: {error}", { error: mine.error ?? "?" })}</span>
              </p>
              {retry}
            </div>
          )}
          {error && (
            <div className="text-sm text-[var(--error)]">
              <p className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                <span>{t("check failed: {error}", { error })}</span>
              </p>
              {retry}
            </div>
          )}
          {!running && report && (
            <ReportView report={report} standoutIds={standoutIds}
                        onOpenGame={onOpenGame} onRecheck={() => void launch()} />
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
          {r.flagged === 1
            ? t("1 flagged game")
            : t("{n} flagged games", { n: r.flagged })}
          {" · "}
          {r.expected_by_chance} {t("expected by chance")}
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
        <StatTile size="sm" label={t("Recent games checked")} Icon={ClipboardCheck} color="var(--chart-1)"
              value={`${r.games_analyzed}/${r.games_found}`} />
        <StatTile size="sm" label={t("Counted decisions")} Icon={ListChecks} color="var(--chart-2)"
              value={`${r.decisions}`}
              sub={r.decisions === 1 ? t("decision") : t("decisions")} />
        <StatTile size="sm" label={t("Flagged games")} Icon={TriangleAlert} color="var(--warning)"
              value={`${r.flagged}`} sub={`${t("expected by chance")} ${r.expected_by_chance}`} />
        <StatTile size="sm" label={t("Base flag rate")} Icon={Percent} color="var(--chart-4)"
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
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("Per-game verdicts")}
          </p>
          {r.standouts.length > 0 && (
            <p className="text-right text-[10px] text-muted-foreground">
              {t("☆ standout — a game beyond the top 5% of the rating band (midgame accuracy or perfect rate); not a suspicion signal")}
            </p>
          )}
        </div>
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
                <span className="inline-flex shrink-0" role="img"
                      aria-label={t("standout")}
                      title={t("outstanding: {why}", {
                        why: [
                          r.standout_cut.acc != null && g.midgame_acc != null
                            && g.midgame_acc >= r.standout_cut.acc
                            ? t("midgame accuracy {value}% ≥ {cut}% (top 5% of the ±{width} Elo band)",
                                { value: g.midgame_acc, cut: r.standout_cut.acc,
                                  width: r.band?.width ?? 300 })
                            : null,
                          r.standout_cut.perfect != null && g.perfect_rate != null
                            && g.perfect_rate >= r.standout_cut.perfect
                            ? t("perfect rate {value}% ≥ {cut}% (top 5% of the ±{width} Elo band)",
                                { value: Math.round(g.perfect_rate * 1000) / 10,
                                  cut: Math.round(r.standout_cut.perfect * 1000) / 10,
                                  width: r.band?.width ?? 300 })
                            : null,
                        ].filter(Boolean).join(" · "),
                      })}>
                  <Star className="size-3 text-[var(--warning)]" />
                </span>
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
        {t("The reference pool is your library plus a Lichess sample (500 games per 200-Elo band from 400 up) — a subject outside the sampled range is judged on clock/burst signals only. Results are statistical anomalies, never proof; preparation and sandbagging look identical.")}
      </p>
    </div>
  );
}

