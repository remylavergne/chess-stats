import { useCallback, useEffect, useRef, useState } from "react";
import { api, type GameRow, type GamesStats, type RepeatOffender } from "@/lib/api";
import { Close, Search } from "@icon-park/react";
import { Segmented, type SegOpt } from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { FairPlayDot } from "@/components/viewer/FairPlayDot";
import { useSync } from "@/components/SyncIndicator";
import { OpponentWatchBadge } from "@/components/OpponentWatchBadge";
import { Flag } from "@/components/Flag";
import { TimeClassBadge, TimeClassIcon } from "@/components/TimeClassBadge";
import { SiteIcon } from "@/components/SiteIcon";
import { StarIcon } from "@/components/StarToggle";
import { Def, How } from "@/components/How";
import { usePersistentState } from "@/lib/store";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";

const TIME_CLASSES = ["all", "bullet", "blitz", "rapid", "daily", "classical"];
const PAGE = 12;

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // filter chips + segmented labels
  all: "toutes",
  win: "victoire", loss: "défaite", draw: "nulle",
  flagged: "signalées", clean: "sans alerte",
  analyzed: "analysées", "not analyzed": "non analysées",
  debriefed: "commentées", "needs debrief": "à commenter",
  unseen: "non vues", opened: "vues",
  "✓ mark all as seen": "✓ tout marquer comme vu",
  "marking…": "marquage…",
  "mark every game as opened — clean unseen baseline": "marquer toutes les parties comme ouvertes — base propre des non-vues",
  "repeat suspects": "suspects récidivistes",
  "opponents your games flagged (watch or worse) in at least two games — click one to list their games":
    "adversaires que vos parties ont signalés (vigilance ou pire) dans au moins deux parties — cliquez sur un pour lister leurs parties",
  fav: "favoris",
  speed: "cadence", site: "site", result: "résultat", opp: "intégrité",
  engine: "moteur", coach: "coach", seen: "vues",
  type: "type", rated: "classée", unrated: "non classée",
  // game card
  "you have not opened this game yet": "vous n’avez pas encore ouvert cette partie",
  new: "nouvelle",
  "you played {color}": "vous jouiez les {color}",
  white: "blancs", black: "noirs",
  opponent: "adversaire",
  accuracy: "précision",
  pending: "en attente",
  "unknown opening": "ouverture inconnue",
  "lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess":
    "précision formule lichess — la formule lila recalculée localement sur nos évaluations moteur, pas un chiffre publié par lichess",
  "lichess formula": "formule lichess",
  blunders: "gaffes",
  mistakes: "erreurs",
  "no blunders or mistakes": "aucune gaffe ni erreur",
  "no errors": "zéro erreur",
  "{n} plies": "{n} coups",
  "AI debrief ready": "commentaire du coach prêt",
  "{n} coached moments": "{n} moments commentés",
  favorite: "mettre en favori",
  unfavorite: "retirer des favori",
  // search + toolbar
  "opponent / opening…": "adversaire / ouverture…",
  "clear search": "effacer la recherche",
  "✕ clear all": "✕ tout effacer",
  "reset every filter including the time class":
    "réinitialiser tous les filtres, y compris la cadence",
  "fetching…": "récupération…",
  "refresh": "actualiser",
  "fetch new games from chess.com and lichess":
    "récupérer les nouvelles parties depuis chess.com et lichess",
  "{a} of {b} games": "{a} parties sur {b}",
  // stats strip
  "{n} games": "{n} parties",
  W: "V", D: "N", L: "D",
  "games per site (in the current filter)": "parties par site (filtre actuel)",
  score: "score",
  "avg acc": "préc. moy.",
  "avg lichess formula": "moy. formule lichess",
  errors: "erreurs",
  "/game": "/partie",
  "blunders + mistakes per game": "gaffes + erreurs par partie",
  "games you have not opened yet": "parties pas encore ouvertes",
  "games you starred": "parties marquées d’une étoile",
  faved: "en favori",
  // sync line
  "sync running…": "synchro en cours…",
  "auto-sync running…": "synchro auto en cours…",
  "sync failed — hover for the error": "synchro échouée — survolez pour l’erreur",
  "auto-sync failed — hover for the error": "synchro auto échouée — survolez pour l’erreur",
  "last sync": "dernière synchro",
  " · automatic": " · automatique",
  " · {n} new game": " · {n} nouvelle partie",
  " · {n} new games": " · {n} nouvelles parties",
  // PGN termination values (both spellings the feeds emit)
  normal: "fin normale", Normal: "fin normale",
  "time forfeit": "défaite au temps", "Time forfeit": "défaite au temps",
  timeout: "défaite au temps", Timeout: "défaite au temps",
  "mutual agreement": "accord mutuel", "Mutual agreement": "accord mutuel",
  "ended by agreement": "fin par accord", "Ended by agreement": "fin par accord",
  abandoned: "abandon", Abandoned: "abandon",
  stalemate: "pat", Stalemate: "pat",
  "insufficient material": "matériel insuffisant",
  "Insufficient Material": "matériel insuffisant",
  "variation ended": "fin de variante", "Variation ended": "fin de variante",
  "variation end": "fin de variante", "Variation end": "fin de variante",
  repetition: "triple répétition", Repetition: "triple répétition",
  "threefold repetition": "triple répétition", "Threefold repetition": "triple répétition",
  // refresh note
  "fetching new games + analyzing… this can take minutes":
    "récupération des nouvelles parties + analyse… cela peut prendre plusieurs minutes",
  done: "terminé",
  "done — auto-coach queued for the {scoped} most recent new game(s) of {new}":
    "terminé — auto-coach en file pour les {scoped} parties les plus récentes sur {new}",
  "done — AI endpoint unreachable, auto-coach skipped (games are analyzed and stored; retry a refresh or the per-game Debrief)":
    "terminé — point d’accès IA injoignable, auto-coach sauté (parties analysées et enregistrées ; relancez une synchro ou le Debrief par partie)",
  "done — auto-coach off (scope = 0)": "terminé — auto-coach désactivé (périmètre = 0)",
  "refresh failed: {error}": "échec de l’actualisation : {error}",
  // empty states + pager
  "no games match the filters — ✕ clear all to reset":
    "aucune partie ne correspond aux filtres — ✕ tout effacer pour réinitialiser",
  "no games yet — hit refresh to fetch.":
    "aucune partie pour l’instant — cliquez sur actualiser pour récupérer.",
 "your game number (chronological)": "numéro de votre partie (chronologique)",
  "no games in {tc} yet — hit refresh to fetch.":
    "aucune partie en {tc} pour l'instant — cliquez sur actualiser pour récupérer.",
  "prev": "précédent",
  "next": "suivant",
  "of {n}": "sur {n}",
  "({n} total)": "({n} au total)",
  // how-to-read panel
  "every card is one game you own": "chaque carte est une partie qui vous appartient",
  "fetched from chess.com and lichess, then run through your local Stockfish — the labels and numbers on the card come from that analysis, not from the sites.":
    "récupérées depuis chess.com et lichess, puis passées dans votre Stockfish local — les libellés et les chiffres de la carte viennent de cette analyse, pas des sites.",
  "accuracy on the card": "la précision sur la carte",
  "chess.com's 0–100 scale, recomputed here: each move is charged by how much win chance it gave up, the charge is capped so one blunder can't zero a game, and the average decides the number. Calibrated against the site's own published accuracies (typical gap ≈ 4 points). It compares against your own play, not against a grandmaster.":
    "l’échelle 0–100 de chess.com, recalculée ici : chaque coup est pénalisé selon la part de chances de victoire qu’il a abandonnée, la pénalité est plafonnée pour qu’une seule gaffe ne ramène pas la partie à zéro, et la moyenne donne le chiffre. Calibrée sur les précisions publiées par le site (écart typique ≈ 4 points). Elle vous compare à vous-même, pas à un grand maître.",
  "the filter row": "la rangée de filtres",
  "closed / gone narrow by the opponent account watch (Settings): the handle is closed or no longer exists on its site.":
    "fermé / disparu filtrent selon la veille des comptes adverses (Réglages) : le pseudo est fermé ou n’existe plus sur son site.",
  "speed = time class; result / opp / engine / coach / seen / fav all narrow the same loaded list.":
    "cadence = classe de temps ; résultat / intégrité / moteur / coach / vues / favoris restreignent tous la même liste chargée.",
  "is our own fair-play suspicion score (clean → watch → suspicious → highly suspicious), computed here from engine outliers — midgame accuracy vs opponents of similar Elo, share of engine-perfect moves, robotic clock patterns. It's a suspicion signal, never an accusation.":
    "est notre propre indice de suspicion fair-play (sans alerte → vigilance → suspect → très suspect), calculé ici à partir des anomalies du moteur — précision en milieu de partie vs des adversaires d’Elo proche, part de coups parfaits selon le moteur, motifs d’horloge robotiques. C’est un signal de suspicion, jamais une accusation.",
  "tracks whether you have ever opened the game here.":
    "indique si vous avez déjà ouvert la partie ici.",
  "shows only games you starred (★ on the card or on the game page).":
    "n’affiche que les parties marquées d’une étoile (★ sur la carte ou sur la page de partie).",
  "every filter survives a reload": "chaque filtre survit à un rechargement",
  "they live in localStorage; the data itself lives in the SQLite DB — restart the app and nothing is lost.":
    "ils vivent dans localStorage ; les données elles-mêmes vivent dans la base SQLite — relancez l’application et rien n’est perdu.",
});

function when(ms: number | null, locale: string): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

/** my POV result: win / loss / draw / "" */
function myResult(g: GameRow): "win" | "loss" | "draw" | "" {
  if (!g.my_color) return "";
  if (g.result === "draw") return "draw";
  const iWon = (g.result === "white" && g.my_color === "white")
    || (g.result === "black" && g.my_color === "black");
  return iWon ? "win" : "loss";
}

const RESULT_COLOR: Record<string, string> = {
  win: "var(--success)", loss: "var(--error)", draw: "var(--muted-foreground)",
};

function accColor(acc: number | null): string | undefined {
  if (acc == null) return undefined;
  if (acc >= 75) return "var(--success)";
  if (acc >= 55) return "var(--primary)";
  if (acc >= 40) return "var(--warning)";
  return "var(--error)";
}

/** PGN termination values: a known subset gets the FR label, anything else
 * (site-specific free text) is shown as it arrived. */
function terminationText(tr: (en: string) => string, raw: string | null): string {
  if (!raw) return "";
  return tr(raw.replace(/_/g, " "));
}

function GameCard({ g, onOpen, onFav }: {
  g: GameRow; onOpen: (id: number) => void; onFav: (id: number) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const res = myResult(g);
  const oppRating = g.my_color === "white" ? g.black_rating : g.white_rating;
  const oppName = g.my_color === "white" ? g.black : g.white;
  const accent = res ? RESULT_COLOR[res] : "var(--border)";
  const analyzed = g.accuracy != null;
  return (
    <div className="group relative min-w-0">
      <button onClick={() => onOpen(g.id)}
        className="text-left w-full rounded-2xl border bg-card p-3.5 flex flex-col gap-2.5
                   cursor-pointer transition-[transform,box-shadow,border-color] duration-150
                   hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/5 hover:border-primary/40">
        {/* meta strip: speed, date, freshness —— result */}
        <div className="flex items-center gap-2">
          <SiteIcon site={g.source} className="size-4" />
          <TimeClassBadge timeClass={g.time_class} timeControl={g.time_control}
                          className="text-[10px] px-1.5 py-0" />
          {g.rated === 0 && (
            <span title={t("unrated")}
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground ring-1 ring-border">
              {t("unrated")}
            </span>
          )}
          <span className="text-[11px] text-muted-foreground tabular-nums">{when(g.end_utc ?? g.start_utc, locale)}</span>
          {g.my_game_no != null && (
            <span title={t("your game number (chronological)")}
                  className="text-[11px] text-muted-foreground/80 tabular-nums">#{g.my_game_no}</span>
          )}
          {g.last_opened_utc == null && (
            <span title={t("you have not opened this game yet")}
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                  style={{ background: "color-mix(in oklab, var(--success) 16%, transparent)",
                           color: "var(--success)" }}>{t("new")}</span>
          )}
          <span className="ml-auto mr-6 shrink-0 flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: accent }} />
            <span className="text-[11px] font-bold uppercase tracking-widest"
                  style={{ color: res ? accent : "var(--muted-foreground)" }}>{res ? t(res) : "—"}</span>
          </span>
        </div>

        {/* hero line: who you faced —— how you scored */}
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <span className={`h-3.5 w-3.5 shrink-0 rounded-full border shadow-sm ${
              g.my_color === "white" ? "bg-white border-slate-400" : "bg-slate-900 border-slate-700"}`}
              title={t("you played {color}", { color: t(g.my_color ?? "?") })} />
            <Flag code={g.opp_country} className="h-3.5 w-[18px]" />
            <span className="min-w-0 truncate text-[15px] font-semibold leading-tight">
              {oppName ?? t("opponent")}
            </span>
            {oppRating != null && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{oppRating}</span>
            )}
            <OpponentWatchBadge status={g.opponent_watch_status} site={g.source} />
            {g.fair_play_level && <FairPlayDot level={g.fair_play_level} levelLoose={g.fair_play_level_loose} />}
          </span>
          <span className="ml-auto shrink-0 text-right leading-none">
            {analyzed ? (
              <>
                <span className="block text-[22px] font-bold tabular-nums"
                      style={{ color: accColor(g.accuracy) }}>{g.accuracy!.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</span>
                <span className="text-[9px] uppercase tracking-[0.14em] text-muted-foreground">{t("accuracy")}</span>
              </>
            ) : (
              <>
                <span className="block text-[22px] font-bold leading-none text-muted-foreground/40">—</span>
                <span className="text-[9px] uppercase tracking-[0.14em] text-muted-foreground">{t("pending")}</span>
              </>
            )}
          </span>
        </div>

        {/* opening */}
        <div className="flex items-center gap-2 -mt-0.5 text-xs">
          {g.opening_eco && (
            <span title={g.opening_name ?? ""}
                  className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              {g.opening_eco}
            </span>
          )}
          <span className="min-w-0 truncate text-muted-foreground">{g.opening_name ?? t("unknown opening")}</span>
        </div>

        {/* secondary metrics as soft chips */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {g.lichess_accuracy != null && (
            <span title={t("lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess")}
                  className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
              {t("lichess formula")} {g.lichess_accuracy.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
            </span>
          )}
          {!!g.blunders && (
            <span title={t("blunders")} className="rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                  style={{ background: "color-mix(in oklab, var(--error) 14%, transparent)",
                           color: "var(--error)" }}>?? {g.blunders}</span>
          )}
          {!!g.mistakes && (
            <span title={t("mistakes")} className="rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                  style={{ background: "color-mix(in oklab, #e8722c 16%, transparent)", color: "#e8722c" }}>?! {g.mistakes}</span>
          )}
          {analyzed && !g.blunders && !g.mistakes && (
            <span title={t("no blunders or mistakes")} className="rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                  style={{ background: "color-mix(in oklab, var(--success) 14%, transparent)",
                           color: "var(--success)" }}>{t("no errors")}</span>
          )}
        </div>

        {/* footer meta */}
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground border-t pt-2">
          <span className="tabular-nums">{t("{n} plies", { n: g.plies ?? 0 })}</span>
          {g.termination && <span className="min-w-0 truncate">{terminationText(t, g.termination)}</span>}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {!!g.debriefed && (
              <span title={t("AI debrief ready")}
                    className="rounded-md bg-sky-500/12 px-1.5 py-0.5 text-sky-600 dark:text-sky-400">🧠</span>
            )}
            {!!g.moments && (
              <span title={t("{n} coached moments", { n: g.moments })}
                    className="rounded-md bg-violet-500/12 px-1.5 py-0.5 font-medium text-violet-600 dark:text-violet-400">✦ {g.moments}</span>
            )}
          </span>
        </div>
      </button>
      <button title={g.favorited ? t("unfavorite") : t("favorite")} aria-pressed={!!g.favorited}
              onClick={() => onFav(g.id)}
              className="absolute right-2.5 top-2.5 z-10 rounded-md p-1 text-muted-foreground
                         transition-transform hover:scale-110 hover:text-amber-500 cursor-pointer
                         group-hover:text-foreground">
        <StarIcon on={!!g.favorited} />
      </button>
    </div>
  );
}

type Chip = "all" | string;
const FLAG_CHIPS: { v: Chip; label: string }[] = [
  { v: "all", label: "all" },
  { v: "flagged", label: "flagged" },
  { v: "clear", label: "clean" },
  { v: "closed", label: "closed" },
  { v: "gone", label: "gone" },
];
const ANALYSIS_CHIPS: { v: Chip; label: string }[] = [
  { v: "all", label: "all" },
  { v: "analyzed", label: "analyzed" },
  { v: "pending", label: "not analyzed" },
];
const DEBRIEF_CHIPS: { v: Chip; label: string }[] = [
  { v: "all", label: "all" },
  { v: "has", label: "debriefed" },
  { v: "none", label: "needs debrief" },
];
const SEEN_CHIPS: { v: Chip; label: string }[] = [
  { v: "all", label: "all" },
  { v: "new", label: "unseen" },
  { v: "seen", label: "opened" },
];

const dot = (c: string) =>
  <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: c }} />;
const SPEED_OPTS: SegOpt[] = TIME_CLASSES.map((cls) => ({
  v: cls, label: cls, icon: <TimeClassIcon timeClass={cls} size={12} />,
}));
const RESULT_OPTS: SegOpt[] = [
  { v: "all", label: "all" },
  { v: "win", label: "win", icon: dot("var(--success)") },
  { v: "loss", label: "loss", icon: dot("var(--error)") },
  { v: "draw", label: "draw", icon: dot("var(--muted-foreground)") },
];
const FLAG_OPTS: SegOpt[] = FLAG_CHIPS.map((c) => ({
  ...c, icon: c.v === "flagged" ? dot("var(--warning)") : c.v === "clear" ? dot("var(--success)")
    : c.v === "closed" ? dot("var(--error)") : c.v === "gone" ? dot("var(--warning)") : undefined,
}));
const ENGINE_OPTS: SegOpt[] = ANALYSIS_CHIPS;
const COACH_OPTS: SegOpt[] = DEBRIEF_CHIPS;
const SEEN_OPTS: SegOpt[] = SEEN_CHIPS;
const FAV_OPTS: SegOpt[] = [
  { v: "all", label: "all" },
  { v: "fav", label: "fav", icon: <StarIcon on size={12} /> },
];
const SITE_OPTS: SegOpt[] = [
  { v: "all", label: "all" },
  { v: "chesscom", label: "chess.com", icon: <SiteIcon site="chesscom" className="size-3.5" /> },
  { v: "lichess", label: "lichess", icon: <SiteIcon site="lichess" className="size-3.5" /> },
];
const RATED_OPTS: SegOpt[] = [
  { v: "all", label: "all" },
  { v: "rated", label: "rated" },
  { v: "unrated", label: "unrated" },
];

export function GamesPage({ user, onOpen }: { user: string; onOpen: (id: number) => void }) {
  const t = useT();
  const locale = useLocale();
  // apply t() to a module-level option list at render time (labels only)
  const opts = (list: SegOpt[]): SegOpt[] => list.map((o) => ({ ...o, label: t(o.label) }));
  const [rows, setRows] = useState<GameRow[]>([]);
  const [stats, setStats] = useState<GamesStats | null>(null);
  const [counts, setCounts] = useState({ count: 0, filtered: 0, unseen: 0, faved: 0 });
  // every filter survives a refresh (localStorage-mirrored)
  const [tc, setTc] = usePersistentState("chessstats.games.tc", "all");
  const [result, setResult] = usePersistentState("chessstats.games.result", "all");
  const [flag, setFlag] = usePersistentState("chessstats.games.flag", "all");
  const [analysis, setAnalysis] = usePersistentState("chessstats.games.analysis", "all");
  const [debrief, setDebrief] = usePersistentState("chessstats.games.debrief", "all");
  const [seen, setSeen] = usePersistentState("chessstats.games.seen", "all");
  const [fav, setFav] = usePersistentState("chessstats.games.fav", "all");
  const [site, setSite] = usePersistentState("chessstats.games.site", "all");
  const [rated, setRated] = usePersistentState("chessstats.games.rated", "all");
  const [q, setQ] = usePersistentState("chessstats.games.q", "");
  // debounced copy of the search term — the input stays instant, but fetches
  // use this so typing doesn't fire a library scan per keystroke
  const [qD, setQD] = useState(q);
  const [marking, setMarking] = useState(false);
  const [offset, setOffset] = useState(0);
  const [offenders, setOffenders] = useState<RepeatOffender[]>([]);
  const reqId = useRef(0);
  const { active, lastCompleted, doneJobId, notifyStarted, reportError } = useSync();

  const load = useCallback(() => {
    const f: Record<string, string | number> = { account: user };
    if (tc !== "all") f.time_class = tc;
    if (site !== "all") f.site = site;
    if (result !== "all") f.result = result;
    if (flag !== "all") f.flag = flag;
    if (analysis !== "all") f.analysis = analysis;
    if (debrief !== "all") f.debrief = debrief;
    if (seen !== "all") f.seen = seen;
    if (fav !== "all") f.fav = fav;
    if (rated !== "all") f.rated = rated;
    if (qD) f.q = qD;
    const myId = ++reqId.current;
    api.games({ ...f, limit: PAGE, offset })
      .then((r) => { if (myId === reqId.current) setRows(r); }).catch(() => {});
    api.gamesCount(f)
      .then((c) => { if (myId === reqId.current) setCounts(c); }).catch(() => {});
    api.gamesStats(user, tc === "all" ? undefined : tc).then(setStats).catch(() => {});
  }, [user, tc, site, result, flag, analysis, debrief, seen, fav, rated, qD, offset]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setOffset(0); }, [result, flag, analysis, debrief, seen, fav, site, rated, qD]);
  // debounce: qD lags q by 300 ms so a burst of keystrokes triggers one fetch,
  // not one per character
  useEffect(() => {
    const id = setTimeout(() => setQD(q), 300);
    return () => clearTimeout(id);
  }, [q]);
  useEffect(() => {
    api.repeatOffenders(user).then((r) => setOffenders(r.offenders)).catch(() => {});
  }, [user]);
  // a global sync finished (manual or auto) -> reload so the new games show
  const prevDone = useRef<number | null>(null);
  useEffect(() => {
    if (doneJobId != null && doneJobId !== prevDone.current) load();
    prevDone.current = doneJobId;
  }, [doneJobId, load]);

  async function markAllSeen() {
    setMarking(true);
    try {
      await api.visitAll(user);
      load();
    } catch {
      // transient failure — the button re-enables, the list is unchanged
    } finally {
      setMarking(false);
    }
  }

  const shown = rows;
  const anyFilter = result !== "all" || flag !== "all" || analysis !== "all"
    || debrief !== "all" || seen !== "all" || fav !== "all" || site !== "all"
    || rated !== "all" || q !== "";
  const { unseen, faved } = counts;

  async function refresh() {
    try {
      const { job_id } = await api.refresh(user);
      notifyStarted(job_id);
    } catch (e) {
      reportError(t("refresh failed: {error}", { error: String(e) }));
    }
  }

  async function toggleFav(id: number) {
    const was = rows.find((g) => g.id === id)?.favorited;
    setRows((rs) => rs.map((g) => (g.id === id ? { ...g, favorited: was ? 0 : 1 } : g)));
    try {
      was ? await api.unfavorite(id, user) : await api.favorite(id, user);
    } catch {
      setRows((rs) => rs.map((g) => (g.id === id ? { ...g, favorited: was ?? 0 } : g)));
    }
  }

  return (
    <div className="mx-auto max-w-6xl p-4 flex flex-col gap-4">
      <How storeKey="chessstats.how.games">
        <Def term={t("every card is one game you own")}>{t("fetched from chess.com and lichess, then run through your local Stockfish — the labels and numbers on the card come from that analysis, not from the sites.")}</Def>
        <Def term={t("accuracy on the card")}>{t("chess.com's 0–100 scale, recomputed here: each move is charged by how much win chance it gave up, the charge is capped so one blunder can't zero a game, and the average decides the number. Calibrated against the site's own published accuracies (typical gap ≈ 4 points). It compares against your own play, not against a grandmaster.")}</Def>
        <Def term={t("the filter row")}>{t("speed = time class; result / opp / engine / coach / seen / fav all narrow the same loaded list.")} <b>{t("opp")}</b> {t("is our own fair-play suspicion score (clean → watch → suspicious → highly suspicious), computed here from engine outliers — midgame accuracy vs opponents of similar Elo, share of engine-perfect moves, robotic clock patterns. It's a suspicion signal, never an accusation.")} {t("closed / gone narrow by the opponent account watch (Settings): the handle is closed or no longer exists on its site.")}
          <b>{t("seen")}</b> {t("tracks whether you have ever opened the game here.")}
          <b>{t("fav")}</b> {t("shows only games you starred (★ on the card or on the game page).")}</Def>
        <Def term={t("every filter survives a reload")}>{t("they live in localStorage; the data itself lives in the SQLite DB — restart the app and nothing is lost.")}</Def>
      </How>

      <Card>
        <CardContent className="p-2.5 flex flex-col gap-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative w-full min-w-40 sm:w-56">
              <Search theme="outline" size="13" fill="currentColor"
                      className="absolute left-2 top-1/2 -translate-y-1/2 opacity-50 pointer-events-none" />
              <input value={q} onChange={(e) => setQ(e.target.value)}
                     placeholder={t("opponent / opening…")}
                     className="h-8 w-full rounded-md border bg-background pl-7 pr-7 text-xs" />
              {q && (
                <button title={t("clear search")} onClick={() => setQ("")}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer">
                  <Close theme="outline" size="12" fill="currentColor" />
                </button>
              )}
            </div>
            {(anyFilter || tc !== "all") && (
              <Button size="sm" variant="ghost" className="h-7 text-xs px-2" title={t("reset every filter including the time class")}
                      onClick={() => { setTc("all"); setResult("all"); setFlag("all"); setAnalysis("all"); setDebrief("all"); setSeen("all"); setFav("all"); setSite("all"); setRated("all"); setQ(""); }}>
                {t("✕ clear all")}
              </Button>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              {anyFilter || tc !== "all" ? t("{a} of {b} games", { a: counts.filtered, b: counts.count }) : ""}
            </span>
            <Button size="sm" variant="outline" className="h-7 text-xs px-2.5" title={t("fetch new games from chess.com and lichess")}
                    onClick={refresh} disabled={active}>
              <RefreshCw />{t("refresh")}
            </Button>
          </div>
          <div className="flex items-center gap-x-3 gap-y-2 flex-wrap">
            <Segmented label={t("speed")} value={tc}
                       onChange={(v) => { setTc(v); setOffset(0); }} options={opts(SPEED_OPTS)} />
            <Separator orientation="vertical" className="self-stretch opacity-60 hidden sm:block" />
            <Segmented label={t("site")} value={site} onChange={setSite} options={opts(SITE_OPTS)} />
            <Segmented label={t("type")} value={rated} onChange={setRated} options={opts(RATED_OPTS)} />
            <Segmented label={t("result")} value={result} onChange={setResult} options={opts(RESULT_OPTS)} />
            <Segmented label={t("opp")} value={flag} onChange={setFlag} options={opts(FLAG_OPTS)} />
            <Segmented label={t("engine")} value={analysis} onChange={setAnalysis} options={opts(ENGINE_OPTS)} />
            <Segmented label={t("coach")} value={debrief} onChange={setDebrief} options={opts(COACH_OPTS)} />
            <Segmented label={t("seen")} value={seen} onChange={setSeen} options={opts(SEEN_OPTS)} />
            <Segmented label={t("fav")} value={fav} onChange={setFav} options={opts(FAV_OPTS)} />
          </div>
        </CardContent>
      </Card>

      {stats && stats.games > 0 && (
        <Card>
          <CardContent className="p-3 flex items-center gap-4 flex-wrap text-sm">
            <span className="text-muted-foreground text-xs uppercase tracking-wide">
              {tc === "all" ? t("{n} games", { n: stats.games.toLocaleString(locale) }) : `${stats.games.toLocaleString(locale)} ${t(tc)}`}
            </span>
            {(stats.chesscom_games > 0 || stats.lichess_games > 0) && (
              <span className="flex items-center gap-2 text-xs text-muted-foreground"
                    title={t("games per site (in the current filter)")}>
                {stats.chesscom_games > 0 && (
                  <span className="flex items-center gap-1">
                    <SiteIcon site="chesscom" />{stats.chesscom_games.toLocaleString(locale)}
                  </span>
                )}
                {stats.lichess_games > 0 && (
                  <span className="flex items-center gap-1">
                    <SiteIcon site="lichess" />{stats.lichess_games.toLocaleString(locale)}
                  </span>
                )}
              </span>
            )}
            <span className="flex gap-2 font-mono">
              <span style={{ color: "var(--success)" }}>{stats.wins.toLocaleString(locale)}{t("W")}</span>
              <span className="text-muted-foreground">{stats.draws.toLocaleString(locale)}{t("D")}</span>
              <span style={{ color: "var(--error)" }}>{stats.losses.toLocaleString(locale)}{t("L")}</span>
            </span>
            <span>{t("score")} <b>{stats.score_pct}%</b></span>
            {stats.avg_accuracy != null && (
              <span>{t("avg acc")} <b style={{ color: accColor(stats.avg_accuracy) }}>{stats.avg_accuracy.toLocaleString(locale)}</b></span>
            )}
            {stats.avg_lichess_accuracy != null && (
              <span title={t("lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess")}>{t("avg lichess formula")} <b>{stats.avg_lichess_accuracy.toLocaleString(locale)}</b></span>
            )}
            {stats.errors_per_game != null && (
              <span title={t("blunders + mistakes per game")}>
                {t("errors")} <b style={{ color: stats.errors_per_game > 4 ? "var(--error)" : stats.errors_per_game > 2 ? "var(--warning)" : "var(--success)" }}>{stats.errors_per_game.toLocaleString(locale)}</b>{t("/game")}
              </span>
            )}
            {unseen > 0 && (
              <>
                <button className="cursor-pointer py-1.5 -my-1.5 rounded hover:bg-muted" title={t("games you have not opened yet")}
                        onClick={() => { setSeen("new"); setOffset(0); }}>
                  <b className="text-emerald-500">{unseen.toLocaleString(locale)}</b> {t("unseen")}
                </button>
                <Button size="sm" variant="ghost" className="h-7 text-xs px-2"
                        title={t("mark every game as opened — clean unseen baseline")}
                        onClick={markAllSeen} disabled={marking}>
                  {marking ? t("marking…") : t("✓ mark all as seen")}
                </Button>
              </>
            )}
            {faved > 0 && (
              <button className="cursor-pointer" title={t("games you starred")}
                      onClick={() => { setFav("fav"); setOffset(0); }}>
                <b style={{ color: "#f59e0b" }}>{faved.toLocaleString(locale)}</b> {t("faved")}
              </button>
            )}
          </CardContent>
        </Card>
      )}
      {offenders.length > 0 && (
        <Card>
          <CardContent className="p-3 flex items-center gap-2 flex-wrap text-sm">
            <span className="text-xs uppercase tracking-wide text-muted-foreground"
                  title={t("opponents your games flagged (watch or worse) in at least two games — click one to list their games")}>
              {t("repeat suspects")}
            </span>
            {offenders.slice(0, 8).map((o) => (
              <button key={`${o.source}:${o.username}`}
                      className="cursor-pointer flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-muted"
                      onClick={() => { setQ(o.username); setOffset(0); }}>
                <SiteIcon site={o.source} />
                <span className="font-mono text-xs">{o.username}</span>
                <FairPlayDot level={o.worst_level} />
                <span className="text-xs text-muted-foreground">
                  <b className="text-foreground">{o.flagged}</b>/{o.games}
                </span>
              </button>
            ))}
            {offenders.length > 8 && (
              <span className="text-xs text-muted-foreground">
                +{offenders.length - 8}
              </span>
            )}
          </CardContent>
        </Card>
      )}
      {lastCompleted && (
        <p className="text-xs text-muted-foreground -mt-2">
          {lastCompleted.status === "failed" ? (
            <span style={{ color: "var(--error)" }} title={lastCompleted.error ?? undefined}>
              {lastCompleted.auto ? t("auto-sync failed — hover for the error") : t("sync failed — hover for the error")}
            </span>
          ) : (
            <>{t("last sync")} {lastCompleted.synced_utc &&
              new Date(lastCompleted.synced_utc).toLocaleString(locale,
                { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
              {/* pre-existing jobs have no count in their cursor — omit, don't claim 0 */}
              {lastCompleted.new_games != null
                ? <>{lastCompleted.new_games === 1
                    ? t(" · {n} new game", { n: lastCompleted.new_games })
                    : t(" · {n} new games", { n: lastCompleted.new_games })}</> : ""}
              {lastCompleted.auto ? t(" · automatic") : ""}</>
          )}
        </p>
      )}

      {shown.length === 0 ? (
        <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">
          {anyFilter || tc !== "all" ? t("no games match the filters — ✕ clear all to reset")
            : tc !== "all" ? t("no games in {tc} yet — hit refresh to fetch.", { tc })
              : t("no games yet — hit refresh to fetch.")}
        </CardContent></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {shown.map((g) => <GameCard key={g.id} g={g} onOpen={onOpen} onFav={toggleFav} />)}
        </div>
      )}

      <div className="flex gap-2 justify-center">
        <Button variant="outline" size="sm" disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE))}><ArrowLeft />{t("prev")}</Button>
        <span className="text-sm text-muted-foreground py-1">
          {shown.length ? `${offset + 1}–${offset + shown.length}` : "0"}
          {` ${t("of {n}", { n: counts.filtered })}`}
          {counts.filtered !== counts.count ? ` ${t("({n} total)", { n: counts.count })}` : ""}
        </span>
        <Button variant="outline" size="sm" disabled={offset + PAGE >= counts.filtered}
                onClick={() => setOffset((o) => o + PAGE)}>{t("next")}<ArrowRight /></Button>
      </div>
    </div>
  );
}
