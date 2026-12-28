import { useEffect, useMemo, useRef, useState } from "react";
import {
  api, clockText, type Analysis, type GameDebrief, type MomentEntry, type Move,
} from "@/lib/api";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Badge } from "@/components/ui/badge";
import { TimeClassBadge } from "@/components/TimeClassBadge";
import { SiteIcon } from "@/components/SiteIcon";
import { StarIcon } from "@/components/StarToggle";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Md } from "@/components/markdown";
import { EvalChart } from "@/components/viewer/EvalChart";
import { MomentCard } from "@/components/viewer/MomentCard";
import { GameChat } from "@/components/viewer/GameChat";
import { PlyPeek, PlyHoverPreview } from "@/components/viewer/PlyPeek";
import { LineHoverPreview, LinePeek } from "@/components/viewer/LinePlayer";
import { StatsCard } from "@/components/viewer/StatsCard";
import { ShareCardPreview } from "@/components/viewer/ShareCard";
import { Def, How } from "@/components/How";
import { resultGlyph } from "@/components/viewer/bits";
import { FairPlayDot } from "@/components/viewer/FairPlayDot";
import { FairPlayBreakdown } from "@/components/viewer/FairPlayBreakdown";
import { SubjectCheckPanel } from "@/components/viewer/SubjectCheckPanel";
import { ActivityBell, useActivity } from "@/components/ActivityIndicator";
import { OpponentWatchBadge } from "@/components/OpponentWatchBadge";
import { Flag } from "@/components/Flag";
import { ArrowLeft, ArrowUp, Check, Copy, Download, ExternalLink, ImageDown, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import { isCheckReady, isCheckRunning, useSubjectCheck } from "@/lib/subjectCheck";
import { gamePgn } from "@/lib/pgn";
import { findEngineLines, linkEngineLines } from "@/lib/chessLines";
import { annotateSanMoves, lineSequences, type MoveRef } from "@/lib/moveRefs";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDate, formatDateTime } from "@/lib/date";

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // player cards
  "open online profile": "ouvrir le profil en ligne",
  "Check this player": "Vérifier ce joueur",
  white: "blancs", black: "noirs",
  "{clock} left": "il reste {clock}",
  // header
  back: "retour",
  "loading game…": "chargement de la partie…",
  "Game #{n}": "Partie #{n}",
  "the original game on {site}": "la partie originale sur {site}",
  "View on {site}": "Voir sur {site}",
  favorite: "mettre en favori",
  unfavorite: "retirer des favori",
  "Analyze on Lichess": "Analyser sur Lichess",
  "opens lichess.org/paste prefilled with this game — one click on Import game for the full replay with engine analysis":
    "ouvre lichess.org/paste pré-rempli avec cette partie — un clic sur Importer la partie pour la rejouer avec analyse moteur",
  "PGN": "PGN",
  "save this game as a PGN file (importable on chess.com / lichess)":
    "enregistrer cette partie en fichier PGN (importable sur chess.com / lichess)",
  "copy PGN": "copier le PGN",
  "copy the PGN to the clipboard": "copier le PGN dans le presse-papier",
  "copied!": "copié !",
  "no moves in this game": "aucun coup dans cette partie",
  // PGN termination values (same keys/values as GamesPage; last-wins merge)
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
  // coach's take
  "Coach's take": "L’œil du coach",
  "redo": "refaire",
  "the coach is writing the comment for game #{n}":
    "le coach écrit le commentaire de la partie {n}",
  "debrief ready — game #{n}": "commentaire prêt — partie #{n}",
  "No game-level debrief yet.": "Pas encore de commentaire de partie.",
  Generate: "Générer",
  "what the coach sees": "ce que voit le coach",
  "the local engine pass only: your errors with their win-chance swings, the moment list, phase and clock stats. No LLM ever looks at raw play outside this summary; the writing itself is done by the model configured in Settings.":
    "uniquement la passe du moteur local : vos erreurs avec leurs variations de chances de victoire, la liste des moments, les statistiques de phase et d’horloge. Aucun LLM ne examine jamais les coups bruts en dehors de ce résumé ; la rédaction est faite par le modèle configuré dans les réglages.",
  "model · date": "modèle · date",
  "which local model wrote it and when. redo re-runs it (the model is creative — wording changes between runs, the underlying numbers don't).":
    "quel modèle local l’a écrit et quand. refaire le relance (le modèle est créatif — la formulation change entre les exécutions, les chiffres sous-jacents non).",
  "Back to top": "Retour en haut",
  // move quality + moments
  "Move quality": "Qualité des coups",
  "Significant moments ({n})": "Moments clés ({n})",
  "coach is writing the explanations… ({a}/{b})":
    "le coach rédige les explications… ({a}/{b})",
  "generation failed — retry": "échec de la génération — réessayez",
  "Explain all moments": "Expliquer tous les moments",
  "redo all": "tout refaire",
  "no significant moments flagged in this game.":
    "aucun moment marquant repéré dans cette partie.",
  "what makes a moment": "ce qui fait un moment",
  "every blunder, every brilliant move, and every missed win — you were winning (≥65%) and threw away ≥6 points of win chance without blundering. If the list is long, the worst mistakes fill the remaining slots (max 12), so the games' real turning points always make it.":
    "chaque gaffe, chaque coup brillant et chaque victoire manquée — vous étiez gagnant (≥65 %) et vous avez jeté ≥6 points de chances de victoire sans commettre de gaffe. Si la liste est longue, les pires erreurs remplissent les places restantes (max 12), donc les vrais tournants de la partie y passent toujours.",
  "win X → Y%": "victoire X → Y %",
  "your winning probability before and after the move, straight from the engine evaluation. The board shows your move in its label colour and the engine's best move as a green arrow.":
    "votre probabilité de victoire avant et après le coup, directement issue de l’évaluation du moteur. L’échiquier affiche votre coup dans la couleur de son libellé et le meilleur coup du moteur par une flèche verte.",
  explanations: "explications",
  "written by the local coach model on request (Explain all moments); they are stored per game, redo regenerates them. Opponent errors keep only the engine facts — explanations cover your moments and opponent brilliants.":
    "rédigées par le modèle coach local à la demande (Expliquer tous les moments) ; elles sont stockées par partie, refaire les régénère. Les erreurs de l’adversaire ne gardent que les faits du moteur — les explications couvrent vos moments et les coups brillants de l’adversaire.",
});

/** Public player page for the scraped source (pgn imports have none). */
function profileUrl(source: string, name: string): string | null {
  if (source === "chesscom") return `https://www.chess.com/member/${encodeURIComponent(name)}`;
  if (source === "lichess") return `https://lichess.org/@/${encodeURIComponent(name)}`;
  return null;
}

/** chess.com-style header card for one side */
function PlayerCard({ a, color, linked, onCheck }: {
  a: Analysis; color: "white" | "black"; linked?: boolean;
  onCheck?: (source: string, username: string, rating: number | null) => void;
}) {
  const t = useT();
  // unconditional hook call (a card can switch between games, and pgn
  // imports have no source handle — the hook count must not vary)
  const activeCheck = useSubjectCheck();
  const p = a.players[color];
  const glyph = resultGlyph(a.result, color);
  // the subject-check button targets the OPPONENT side only, and only when
  // the site handle is known (pgn imports have none)
  const canCheck = !p?.is_self && !!p?.source && !!p?.handle && !!onCheck;
  // a check for this player still running (kept alive in the shared store
  // when the dialog closes) → the shield becomes a spinner; a finished
  // check whose report was not opened yet → a green dot on the shield
  const checking = !!p?.source && isCheckRunning(activeCheck, p.source, p.handle);
  const ready = !!p?.source && isCheckReady(activeCheck, p.source, p.handle);
  const fair = a.fair_play?.side === color
    ? { fp: a.fair_play, loose: a.fair_play_loose }
    : a.fair_play_self?.side === color
      ? { fp: a.fair_play_self, loose: a.fair_play_self_loose }
      : null;
  const clock = (() => {
    for (let i = a.moves.length - 1; i >= 0; i--) {
      if (a.moves[i].ply % 2 === (color === "white" ? 0 : 1) && a.moves[i].clock_ms != null)
        return a.moves[i].clock_ms;
    }
    return null;
  })();
  return (
    <div className="flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2">
      <span className={`inline-block size-4 rounded-sm ring-1 ring-black/20 ${color === "white" ? "bg-white" : "bg-zinc-900"}`} />
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <Flag code={p?.country} className="h-3.5 w-[18px]" />
          <span className="min-w-0 truncate">
            {p?.name && linked && profileUrl(a.source, p.name) ? (
              <a href={profileUrl(a.source, p.name)!} target="_blank" rel="noopener noreferrer"
                 title={t("open online profile")}
                 className="inline-flex items-center gap-0.5 hover:underline decoration-dotted underline-offset-2">
                {p.name}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            ) : (p?.name ?? t(color))}
            {p?.watch_status && (
              <span className="ml-1.5 align-middle inline-block">
                <OpponentWatchBadge status={p.watch_status} site={a.source} />
              </span>
            )}
          </span>
          {fair && (
            <span className="shrink-0"><FairPlayDot fp={fair.fp} fpLoose={fair.loose} /></span>
          )}
          {canCheck && (
            <button className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => onCheck!(p!.source!, p!.handle!, p!.rating ?? null)}
                    aria-label={t(checking
                      ? "Check in progress…"
                      : ready ? "Report ready — click to view" : "Check this player")}
                    title={t(checking
                      ? "Check in progress…"
                      : ready ? "Report ready — click to view" : "Check this player")}>
              {checking
                ? <Loader2 className="size-3.5 animate-spin" />
                : <span className="relative inline-flex">
                    <ShieldCheck className="size-3.5" />
                    {ready && (
                      <span className="absolute -right-1 -top-1 size-1.5 rounded-full bg-[var(--success)]" />
                    )}
                  </span>}
            </button>
          )}
        </div>
        <div className="text-xs text-muted-foreground tabular-nums">
          {p?.rating ?? "—"}{clock != null && a.time_class !== "daily" && <> · {t("{clock} left", { clock: clockText(clock) })}</>}
        </div>
      </div>
      <span className="ml-auto text-lg" aria-hidden>{glyph}</span>
    </div>
  );
}

export function GamePage({ gameId, user, onBack, focusPly, onOpenOther }: {
  gameId: number; user: string; onBack: () => void; focusPly?: number | null;
  /** jump to another game (the subject panel's per-game rows) */
  onOpenOther?: (id: number) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [a, setA] = useState<Analysis | null>(null);
  const [debrief, setDebrief] = useState<GameDebrief | null>(null);
  const [moments, setMoments] = useState<Record<number, MomentEntry>>({});
  const [status, setStatus] = useState<Analysis["moment_status"]>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activePly, setActivePly] = useState<number | null>(null);
  const [peekPly, setPeekPly] = useState<number | null>(null);
  const [hoverMove, setHoverMove] = useState<{
    move: Move;
    plan?: { san: string; square: string | null; anchorLabel: string };
    rect: DOMRect;
  } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  // animated engine-line preview (hover) and full player (click)
  const [hoverLine, setHoverLine] = useState<{ steps: MoveRef[]; rect: DOMRect } | null>(null);
  const [playLine, setPlayLine] = useState<{ steps: MoveRef[]; url: string } | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [pgnCopied, setPgnCopied] = useState(false);
  const [subject, setSubject] = useState<{ source: string; username: string; rating: number | null } | null>(null);
  const poll = useRef<number | null>(null);

  useEffect(() => {
    setA(null); setErr(null); setActivePly(null);
    api.analysis(gameId, user).then((data) => {
      setA(data);
      setDebrief(data.debrief);
      setMoments(data.moment_coach);
      setStatus(data.moment_status);
      // deep-link from a list page (e.g. a coach blunder row): mark the
      // requested move on the chart once the analysis lands
      if (focusPly != null) setActivePly(focusPly);
    }).catch((e) => setErr(String(e)));
  }, [gameId, user, focusPly]);

  // poll while a moment job (manual or the auto-coach worker) is running;
  // each tick also picks up the debrief the worker writes first
  useEffect(() => {
    if (status !== "queued" && status !== "running") return;
    poll.current = window.setInterval(async () => {
      try {
        const r = await api.moments(gameId);
        setMoments(r.moments);
        setStatus(r.status);
        // the auto-coach worker writes the debrief before the moments: pick
        // it up as soon as it lands instead of waiting for a page reload
        const cd = await api.coachCached(gameId);
        if (cd) setDebrief((d) => d ?? cd);
      } catch { /* transient */ }
    }, 2000);
    return () => { if (poll.current) window.clearInterval(poll.current); };
  }, [status, gameId, a]);

  const moveByPly = useMemo(
    () => new Map((a?.moves ?? []).map((m) => [m.ply, m])), [a]);
  // quote an engine line in the debrief ("la ligne Bxb4 Na2 Rxe3 …") → link
  // it to lichess.org with that position + line prefilled
  const debriefAnn = useMemo(() => {
    if (!debrief || !a) return { md: "", refs: new Map<string, MoveRef>() };
    return annotateSanMoves(linkEngineLines(debrief.body_md, a.moves, a.players), a.moves, a.players);
  }, [debrief, a]);
  const debriefMd = debriefAnn.md;
  // link URL → replayed moves of the engine line: hovering auto-plays the
  // quoted sequence, clicking opens the player overlay
  const debriefLineSteps = useMemo(
    () => lineSequences(debrief && a ? findEngineLines(debrief.body_md, a.moves, a.players) : []),
    [debrief, a]);

  function downloadPgn() {
    if (!a) return;
    const url = URL.createObjectURL(new Blob([gamePgn(a)], { type: "application/x-chess-pgn" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `chessstats-game-${a.my_game_no ?? a.game_id}.pgn`;
    // Firefox ignores clicks on detached anchors; Safari can race an
    // immediate revoke — append, click, remove, revoke after the handoff
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyPgn() {
    if (!a) return;
    try {
      await navigator.clipboard.writeText(gamePgn(a));
      setPgnCopied(true);
      setTimeout(() => setPgnCopied(false), 1500);
    } catch { /* clipboard blocked (no permission): the download button remains */ }
  }

  function openInLichess() {
    if (!a) return;
    // /paste?pgn= natively prefills lichess' import form (probe 2026-12-08,
    // no extension): one click on "Import game" lands on the full replay
    // with engine analysis
    window.open(`https://lichess.org/paste?pgn=${encodeURIComponent(gamePgn(a))}`,
      "_blank", "noopener");
  }

  async function generateMoments() {
    try {
      const r = await api.momentsGenerate(gameId);
      setStatus((r.status as Analysis["moment_status"]) ?? "queued");
      activity.poke();          // light the bottom-right activity chip at once
    } catch (e) { setErr(String(e)); }
  }

  function focusMoment(ply: number) {
    setActivePly(ply);
    const el = document.getElementById(`moment-${ply}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    // flash the card pale green so it's obvious which explanation the dot
    // targeted; removing + reflowing + re-adding restarts the animation
    // even when the same dot is clicked twice
    if (el) {
      el.classList.remove("moment-flash");
      void el.offsetWidth;
      el.classList.add("moment-flash");
    }
  }

  // jump to a move chosen from the move-quality table: mark it on the chart
  // (the chart sits right above the table, so no scroll needed) and flash
  // the marker by bumping its radius via activePly
  function jumpToMove(ply: number) {
    setActivePly(ply);
  }

  // "ply N" chips in the coach prose: open the position overlay; plies not
  // in this game stay plain text (canLinkPly rejects them before rendering)
  function openPlyPeek(ply: number) {
    if (moveByPly.has(ply)) {
      endPlyPreview();
      setPeekPly(ply);
    }
  }
  // hovering a "ply N" chip shows a miniature board (small delay so sweeping
  // the mouse across chips does not flash), leaving hides it
  function previewPly(ply: number, rect: DOMRect) {
    const move = moveByPly.get(ply);
    if (!move) return;
    clearTimeout(hoverTimer.current ?? undefined);
    hoverTimer.current = window.setTimeout(() => { setHoverLine(null); setHoverMove({ move, rect }); }, 120);
  }
  // a SAN move token in the coach prose: played move (cached Move), engine
  // line step (position recomputed by chess.js), or plan (anchor board)
  function previewMoveRef(ref: MoveRef, rect: DOMRect) {
    let move: Move | undefined;
    if (ref.kind === "game" && ref.ply != null) move = moveByPly.get(ref.ply);
    if (!move) {
      if (!ref.beforeFen) return;
      move = {
        ply: ref.ply ?? 0,
        san: ref.san,
        uci: ref.from && ref.to ? `${ref.from}${ref.to}` : "",
        from: ref.from ?? "a1", to: ref.to ?? "a1",
        piece: "p", clock_ms: null, is_capture: false, is_castle: false, promotion: null,
        label: "best",
        eval: { cp: null, mate_in: null, before_fen: ref.beforeFen },
        wc: { before: 0.5, after: 0.5, loss: 0 },
        flags: { sac: false, only: false, found_at_depth: null },
        best_line: null, explanation: [],
      };
    }
    const plan = ref.kind === "plan"
      ? { san: ref.san, square: ref.to, anchorLabel: ref.anchorLabel ?? "" }
      : undefined;
    clearTimeout(hoverTimer.current ?? undefined);
    hoverTimer.current = window.setTimeout(() => { setHoverLine(null); setHoverMove({ move, plan, rect }); }, 120);
  }
  // hovering an engine-line link: auto-playing miniature board of the line
  function previewLine(steps: MoveRef[], rect: DOMRect) {
    if (!steps.length) return;
    clearTimeout(hoverTimer.current ?? undefined);
    hoverTimer.current = window.setTimeout(() => { setHoverMove(null); setHoverLine({ steps, rect }); }, 120);
  }
  // plain click on an engine-line link: replay it in the overlay player
  function openLinePlay(steps: MoveRef[], url: string) {
    endPlyPreview();
    setPlayLine({ steps, url });
  }
  function openMoveRef(ref: MoveRef) {
    if (ref.kind === "game" && ref.ply != null) openPlyPeek(ref.ply);
  }
  function endPlyPreview() {
    clearTimeout(hoverTimer.current ?? undefined);
    hoverTimer.current = null;
    setHoverMove(null);
    setHoverLine(null);
  }
  function showPlyOnChart(ply: number) {
    setPeekPly(null);
    setActivePly(ply);
    document.getElementById("eval-chart")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // floating "back to top" button once the page is scrolled past the hero
  const [showTop, setShowTop] = useState(false);
  useEffect(() => {
    const onScroll = () => { setShowTop(window.scrollY > 600); setHoverMove(null); setHoverLine(null); };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      clearTimeout(hoverTimer.current ?? undefined);
    };
  }, []);

  // "Ask the coach" on a moment card: focus that ply, prefill the chat
  // question and scroll to the chat card (the tick re-fires even when the
  // same moment is clicked twice)
  const [chatSeed, setChatSeed] = useState<{ ply: number; text: string; tick: number } | null>(null);
  function askAbout(ply: number, text: string) {
    setActivePly(ply);
    setChatSeed({ ply, text, tick: Date.now() });
    document.getElementById("game-chat")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  if (err) return <div className="p-8 text-destructive">{err} <Button onClick={onBack}>{t("back")}</Button></div>;
  if (!a) return <div className="p-8 text-muted-foreground">{t("loading game…")}</div>;

  const sortedMoments = [...a.moments].sort((x, y) => x.ply - y.ply);
  // the list shows your own moments + opponent brilliants (the narrated
  // subset); opponent errors stay chart markers only — clicking their dot
  // no longer scrolls to a row, the chat can still be asked about them
  const shown = a.owner_color == null ? sortedMoments
    : sortedMoments.filter((m) =>
        (m.ply % 2 === 0 ? "white" : "black") === a.owner_color
        || m.kind === "brilliant");
  const running = status === "queued" || status === "running";

  return (
    <div className="mx-auto max-w-6xl p-4 flex flex-col gap-4">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft />{t("games")}</Button>
        <h1 className="text-lg font-semibold">{t("Game #{n}", { n: a.my_game_no ?? a.game_id })}</h1>
        <SiteIcon site={a.source} className="size-5" />
        <TimeClassBadge timeClass={a.time_class} timeControl={a.time_control} />
        {a.start_utc && (
          <span className="text-xs text-muted-foreground"
                title={formatDateTime(a.start_utc, locale)}>
            {new Date(a.start_utc).toLocaleDateString(locale,
              { year: "numeric", month: "short", day: "numeric" })}
          </span>
        )}
        {a.opening && <Badge variant="secondary">{a.opening.eco} · {a.opening.name}</Badge>}
        {a.termination && <span className="text-xs text-muted-foreground">{t(a.termination.replace(/_/g, " "))}</span>}
        <Button size="sm" variant="ghost" className="ml-auto"
                title={a.favorited ? t("unfavorite") : t("favorite")}
                aria-pressed={a.favorited}
                onClick={async () => {
                  setA((prev) => prev && { ...prev, favorited: !prev.favorited });
                  try {
                    a.favorited ? await api.unfavorite(gameId, user) : await api.favorite(gameId, user);
                  } catch {
                    setA((prev) => prev && { ...prev, favorited: !prev.favorited });
                  }
                }}>
          <StarIcon on={!!a.favorited} size={16} />
        </Button>
        <ActivityBell />
      </div>

      {/* action row (second line): two joined clusters - open/analyze,
          export PGN - then the standalone share card */}
      <div className="flex flex-wrap items-center gap-2 -mt-2">
        <ButtonGroup>
          {a.url && (
            <Button size="sm" variant="outline" asChild>
              <a href={a.url} target="_blank" rel="noopener"
                 title={t("the original game on {site}", { site: a.source === "lichess" ? "lichess" : "chess.com" })}>
                <ExternalLink />
                {t("View on {site}", { site: a.source === "lichess" ? "lichess" : "chess.com" })}
              </a>
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={openInLichess}
                  title={t("opens lichess.org/paste prefilled with this game — one click on Import game for the full replay with engine analysis")}>
            <ExternalLink />
            {t("Analyze on Lichess")}
          </Button>
        </ButtonGroup>
        <ButtonGroup>
          <Button size="sm" variant="outline" onClick={downloadPgn}
                  title={t("save this game as a PGN file (importable on chess.com / lichess)")}>
            <Download />
            {t("PGN")}
          </Button>
          <Button size="sm" variant="outline" onClick={copyPgn}
                  title={t("copy the PGN to the clipboard")}>
            {pgnCopied ? <Check /> : <Copy />}
            {pgnCopied ? t("copied!") : t("copy PGN")}
          </Button>
        </ButtonGroup>
        <Button size="sm" variant="outline" aria-pressed={shareOpen}
                title={t("draw a shareable image of this game")}
                onClick={() => setShareOpen((v) => !v)}>
          {shareOpen ? <X /> : <ImageDown />}
          {t("Share card")}
        </Button>
      </div>

      {shareOpen && <ShareCardPreview a={a} />}

      <div className="grid gap-3 sm:grid-cols-2">
        <PlayerCard a={a} color={a.owner_color === "black" ? "black" : "white"}
                    onCheck={(source, username, rating) => setSubject({ source, username, rating })} />
        <PlayerCard a={a} color={a.owner_color === "black" ? "white" : "black"} linked
                    onCheck={(source, username, rating) => setSubject({ source, username, rating })} />
      </div>

      {/* the eval chart */}
      {a.moves.length > 0 ? (
        <EvalChart a={a} moments={a.moments} activePly={activePly} onMoment={focusMoment} />
      ) : (
        <Card><CardContent className="pt-4 text-sm text-muted-foreground italic">{t("no moves in this game")}</CardContent></Card>
      )}

      <FairPlayBreakdown a={a} />

      {/* coach's take */}
      <Card>
        <CardHeader className="pb-2 flex-row items-center gap-2">
          <CardTitle className="text-sm">{t("Coach's take")}</CardTitle>
          {debrief && <span className="text-[11px] text-muted-foreground">{debrief.model} · {formatDate(debrief.updated_utc)}</span>}
          <div className="ml-auto flex gap-2">
            {debrief && (
              <Button size="sm" variant="outline" onClick={async () => {
                try {
                  const n = a?.my_game_no ?? gameId;
                  const d = await activity.run({
                    label: t("the coach is writing the comment for game #{n}", { n }),
                    done: t("debrief ready — game #{n}", { n }),
                    target: { kind: "game", gameId },
                  }, () => api.coach(gameId, true));
                  setDebrief(d);
                } catch (e) { setErr(String(e)); }
              }}><RefreshCw />{t("redo")}</Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {debrief ? (
            <>
              {debrief.title && <h2 className="text-base font-semibold mb-1">{debrief.title}</h2>}
              <Md md={debriefMd} onPly={openPlyPeek} canLinkPly={(p) => moveByPly.has(p)}
                  onPlyPreview={previewPly} onPlyPreviewEnd={endPlyPreview}
                  lineSteps={debriefLineSteps} moveRefs={debriefAnn.refs}
                  onMovePreview={previewMoveRef} onMovePreviewEnd={endPlyPreview}
                  onMoveClick={openMoveRef}
                  onLinePreview={previewLine} onLinePlay={openLinePlay} />
            </>
          ) : running ? (
            <p className="text-sm text-muted-foreground animate-pulse">
              {t("the coach is writing the comment for game #{n}",
                 { n: a.my_game_no ?? a.game_id })}
            </p>
          ) : (
            <div className="flex items-center gap-3">
              <p className="text-sm text-muted-foreground">{t("No game-level debrief yet.")}</p>
              <Button size="sm" onClick={async () => {
                try {
                  const n = a?.my_game_no ?? gameId;
                  const d = await activity.run({
                    label: t("the coach is writing the comment for game #{n}", { n }),
                    done: t("debrief ready — game #{n}", { n }),
                    target: { kind: "game", gameId },
                  }, () => api.coach(gameId, false));
                  setDebrief(d);
                } catch (e) { setErr(String(e)); }
              }}>{t("Generate")}</Button>
            </div>
          )}
          <div className="mt-3">
            <How storeKey="chessstats.how.debrief">
              <Def term={t("what the coach sees")}>{t("the local engine pass only: your errors with their win-chance swings, the moment list, phase and clock stats. No LLM ever looks at raw play outside this summary; the writing itself is done by the model configured in Settings.")}</Def>
              <Def term={t("model · date")}>{t("which local model wrote it and when. redo re-runs it (the model is creative — wording changes between runs, the underlying numbers don't).")}</Def>
            </How>
          </div>
        </CardContent>
      </Card>

      {/* quality stats */}
      <h2 className="text-base font-semibold pt-2">{t("Move quality")}</h2>
      <StatsCard a={a} onJump={jumpToMove} />

      {/* significant moments */}
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold">{t("Significant moments ({n})", { n: shown.length })}</h2>
        {running && <span className="text-sm text-muted-foreground animate-pulse">{t("coach is writing the explanations… ({a}/{b})", { a: Object.keys(moments).length, b: shown.length })}</span>}
        {status === "failed" && <span className="text-sm text-destructive">{t("generation failed — retry")}</span>}
        {!running && shown.length > 0 && Object.keys(moments).length < shown.length && (
          <Button size="sm" onClick={generateMoments}>{t("Explain all moments")}</Button>
        )}
        {status === "done" && Object.keys(moments).length > 0 && (
          <Button size="sm" variant="outline" onClick={generateMoments}><RefreshCw />{t("redo all")}</Button>
        )}
      </div>
      {shown.length === 0 && a.moves.length > 0 && (
        <div className="text-sm text-muted-foreground">{t("no significant moments flagged in this game.")}</div>
      )}
      <How storeKey="chessstats.how.moments">
        <Def term={t("what makes a moment")}>{t("every blunder, every brilliant move, and every missed win — you were winning (≥65%) and threw away ≥6 points of win chance without blundering. If the list is long, the worst mistakes fill the remaining slots (max 12), so the games' real turning points always make it.")}</Def>
        <Def term={t("win X → Y%")}>{t("your winning probability before and after the move, straight from the engine evaluation. The board shows your move in its label colour and the engine's best move as a green arrow.")}</Def>
        <Def term={t("explanations")}>{t("written by the local coach model on request (Explain all moments); they are stored per game, redo regenerates them. Opponent errors keep only the engine facts — explanations cover your moments and opponent brilliants.")}</Def>
      </How>
      <div className="flex flex-col gap-4">
        {shown.map((m) => {
          const mv = moveByPly.get(m.ply);
          if (!mv) return null;
          return (
            <MomentCard key={m.ply} mark={m} move={mv}
                        entry={moments[m.ply] ?? null}
                        ownerColor={a.owner_color}
                        timeClass={a.time_class}
                        players={a.players}
                        continuation={a.moves.filter(x => x.ply >= mv.ply)}
                        gameResult={a.result}
                        moves={a.moves}
                        onExplain={generateMoments}
                        onAsk={askAbout}
                        onPly={openPlyPeek}
                        canLinkPly={(p) => moveByPly.has(p)}
                        onPlyPreview={previewPly} onPlyPreviewEnd={endPlyPreview}
                        onMovePreview={previewMoveRef}
                        onMoveClick={openMoveRef}
                        onLinePreview={previewLine} onLinePlay={openLinePlay} />
          );
        })}
      </div>

      {/* conversational coach: one thread per game, scoped to the move the
          chart marker / move-table jump last selected (activePly) */}
      {a.moves.length > 0 && (
        <GameChat gameId={gameId} user={user} focusPly={activePly} moves={a.moves}
                  players={a.players}
                  seed={chatSeed}
                  onPly={openPlyPeek} canLinkPly={(p) => moveByPly.has(p)}
                  onPlyPreview={previewPly} onPlyPreviewEnd={endPlyPreview}
                  onMovePreview={previewMoveRef} onMoveClick={openMoveRef}
                  onLinePreview={previewLine} onLinePlay={openLinePlay} />
      )}

      {/* miniature position preview while hovering a "ply N" chip or a SAN move */}
      {peekPly == null && playLine == null && hoverMove && (
        <PlyHoverPreview move={hoverMove.move} plan={hoverMove.plan}
                         ownerColor={a.owner_color}
                         players={a.players}
                         anchor={hoverMove.rect} />
      )}

      {/* auto-playing miniature board while hovering a quoted engine line */}
      {peekPly == null && playLine == null && hoverLine && (
        <LineHoverPreview steps={hoverLine.steps} ownerColor={a.owner_color}
                          anchor={hoverLine.rect} />
      )}

      {/* full animated line player opened by clicking a quoted engine line */}
      {playLine && (
        <LinePeek steps={playLine.steps} url={playLine.url}
                  ownerColor={a.owner_color} onClose={() => setPlayLine(null)} />
      )}

      {/* position overlay opened from a "ply N" chip in the coach prose */}
      {peekPly != null && moveByPly.get(peekPly) && (
        <PlyPeek move={moveByPly.get(peekPly)!}
                 ownerColor={a.owner_color}
                 timeClass={a.time_class}
                 players={a.players}
                 sequence={a.moves.filter((m) => m.ply <= peekPly)
                   .map((m) => ({ ply: m.ply, san: m.san }))}
                 onClose={() => setPeekPly(null)}
                 onShowOnChart={showPlyOnChart} />
      )}

      {/* fair-play subject check overlay (opponent side only) */}
      {subject && (
        <SubjectCheckPanel source={subject.source} username={subject.username}
                           rating={subject.rating}
                           onOpenGame={onOpenOther
                             ? (id) => { setSubject(null); onOpenOther(id); }
                             : undefined}
                           onClose={() => setSubject(null)} />
      )}

      {showTop && (
        <button type="button"
                onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                aria-label={t("Back to top")} title={t("Back to top")}
                className="fixed bottom-20 right-4 z-40 flex size-9 items-center justify-center rounded-full border bg-card text-foreground shadow-md hover:bg-muted">
          <ArrowUp className="size-4" />
        </button>
      )}
    </div>
  );
}
