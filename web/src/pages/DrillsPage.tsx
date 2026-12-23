import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import type { Key } from "chessground/types";
import { api, LABELS, type DrillAttemptResult, type DrillItem, type DrillStats } from "@/lib/api";
import { usePersistentState } from "@/lib/store";
import { playGameOver, playVerdict, primeAudio, setSoundsEnabled } from "@/lib/sound";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Def, How } from "@/components/How";
import { Board, type MarkedMove } from "@/components/Board";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { engineLineSan } from "@/lib/engine";

type Tx = (en: string, vars?: Record<string, string | number>) => string;

registerFr({
  // next-review / scheduling lines
  "mastered · back in a month": "maîtrisé · retour dans un mois",
  "back in {n} day": "retour dans {n} jour",
  "back in {n} days": "retour dans {n} jours",
  "back in {n} min": "retour dans {n} min",
  "scheduled in {n}d": "prévu dans {n} j",
  "scheduled in {n}h": "prévu dans {n} h",
  "scheduled in {n}m": "prévu dans {n} min",
  // drill card header
  position: "position",
  "move {n} · you played {san} ({label})": "coup {n} · vous avez joué {san} ({label})",
  "only your pieces can be dragged": "seules vos pièces peuvent être déplacées",
  "you play {color}": "vous jouez les {color}",
  white: "blancs", black: "noirs",
  "one-ply miss": "manque à 1 ply",
  "the engine's move was a one-ply sight — you only had to see it":
    "le coup du moteur ne voyait qu'un ply — il suffisait de le voir",
  "time on this position": "temps passé sur cette position",
  "solved in {s}s": "résolu en {s} s",
  // adaptive climb hints + pattern-focus chip
  "instant solve — skipped a rung": "résolution instantanée — un palier sauté",
  "slow solve — rung held, same interval again": "résolution lente — cran maintenu, même intervalle",
  "pattern focus": "motif ciblé",
  "pulled to the front of the deck by the Drill this pattern button on the Patterns page":
    "remonté en tête de la file par le bouton Entraîner ce motif sur la page Habitudes",
  " · avg {s}s": " · moy. {s} s",
  " · solved in avg {s}s": " · résolution en moy. {s} s",
  redo: "refaire",
  "next drill": "suivant",
  skip: "passer",
  // engine labels (same values as the viewer components; last-wins merge)
  Blunder: "Gaffe", Mistake: "Erreur", Inaccuracy: "Imprécision", Dubious: "Douteux",
  Good: "Bon", Excellent: "Excellent", Best: "Meilleur", Brilliant: "Magnifique",
  // verdict copy
  "That's the move. Redo it once more to lock it in, or take the next drill.":
    "C’est le coup. Refaites-le une fois pour l’ancrer, ou passez à l’entraînement suivant.",
  "Answer shown — redo it from memory, or take the next drill.":
    "Réponse affichée — refaites-le de mémoire, ou passez à l’entraînement suivant.",
  "Not it — but I won't flash the answer: redo the position and try to find it yourself, or reveal it.":
    "Non — mais je ne montre pas la réponse : refaites la position et cherchez par vous-même, ou révélez-la.",
  "Your move. Find the engine's choice — you had it in the game, and lost it.":
    "À vous de jouer. Trouvez le coup du moteur — vous l’aviez en partie, et vous l’avez perdu.",
  "try the position again (practice, schedule unchanged)":
    "réessayez la position (exercice, planning inchangé)",
  " — exactly the engine's move": " — exactement le coup du moteur",
  "engine:": "moteur :",
  "· you lost {pct}% win chance": "· vous avez perdu {pct} % de chances de victoire",
  "show the engine's move on the board": "afficher le coup du moteur sur l’échiquier",
  "show answer": "afficher la réponse",
  "practice · schedule unchanged": "exercice · planning inchangé",
  "{san} is what you played in the game — this spot will come back in 10 minutes.":
    "{san} est ce que vous avez joué en partie — cette position reviendra dans 10 minutes.",
  "grading with stockfish…": "notation par Stockfish…",
  // sidebar: streak card
  day: "jour", days: "jours",
  " · best {n}": " · record {n}",
  "last 14 days": "14 derniers jours",
  "{day}: {d} drill{p}, {h} hit{p2}": "{day} : {d} entraînement{p} · {h} réussite{p2}",
  "{n} today ({h} hit{p2})": "{n} aujourd’hui ({h} réussite{p2})",
  "today still open": "rien de validé aujourd’hui",
  "no drill streak yet": "pas encore de série d’entraînements",
  " · last 14 d: ": " · 14 derniers j : ",
  "{n} active": "{n} actif{p}",
  // sidebar: deck card
  deck: "paquet",
  "due now": "à faire maintenant",
  "never drilled": "jamais travaillé",
  "one-ply misses": "manques à 1 ply",
  mastered: "maîtrisés",
  "this session": "cette séance",
  "drilled all-time": "travaillés au total",
  "— hits / misses": "— réussis / manqués",
  // how-to-read panel
  "what a drill is": "ce qu’est un entraînement",
  "every position here is your own blunder or mistake from an analyzed game: the board replays up to the moment you went wrong, and you play the move the engine wanted. New games you analyze feed the deck automatically.":
    "chaque position ici est une de vos propres gaffes ou erreurs d’une partie analysée : l’échiquier rejoue jusqu’au moment où vous vous êtes trompé, et vous jouez le coup voulu par le moteur. Les nouvelles parties que vous analysez alimentent le paquet automatiquement.",
  "the schedule": "le planning",
  "spaced repetition: a hit pushes a position further out (10 min → 1 day → 3 days → 1 week → 2 weeks → a month), a miss sends it back to 10 minutes. A month out counts as mastered — it only resurfaces when the deck is otherwise empty.":
    "répétition espacée : une réussite éloigne la position (10 min → 1 jour → 3 jours → 1 semaine → 2 semaines → un mois), un manque la ramène à 10 minutes. Un mois d’écart compte comme maîtrisé — elle ne revient que quand le paquet est vide.",
  "positions where the right move was one ply deep and you still missed it — pattern blindness, the most trainable kind.":
    "positions où le bon coup ne voyait qu’un ply et que vous avez quand même manqué — cécité de motif, le plus travaillable de tous.",
  "what counts": "ce qui compte",
  "only your first try on a card moves the schedule; replays after the verdict are free practice. The streak counts days with at least one graded try — it only breaks if a full day passes with none.":
    "seule votre première tentative sur une carte déplace le planning ; les rejoués après le verdict sont de l’exercice libre. La série compte les jours avec au moins une tentative notée — elle ne se brise que si une journée entière passe sans aucune.",
  // page chrome
  "loading drill deck…": "chargement du paquet d’entraînements…",
  "deck done — {n} drill{p} this session.":
    "paquet terminé — {n} entraînement{p} cette séance.",
  "no positions due right now.": "aucune position à faire pour le moment.",
  "{n} scheduled from today will come back later; new games you analyze add fresh ones automatically.":
    "{n} positions prévues aujourd’hui reviendront plus tard ; les nouvelles parties que vous analysez en ajoutent de nouvelles automatiquement.",
  "reload deck": "recharger le paquet",
  "verdict chimes + the game-end song (ordinary piece moves stay silent)":
    "sons de verdict + la chanson de fin de partie (les coups de pièces ordinaires restent silencieux)",
  "🔊 sounds on": "🔊 sons activés",
  "🔇 sounds off": "🔇 sons désactivés",
  "queued for later today: ": "en attente pour plus tard aujourd’hui : ",
  "game {id}": "partie {id}",
});

function nextIntervalText(t: Tx, min: number): string {
  if (min >= 43200) return t("mastered · back in a month");
  if (min >= 1440) {
    const n = Math.round(min / 1440);
    return t(n >= 2 ? "back in {n} days" : "back in {n} day", { n });
  }
  return t("back in {n} min", { n: min });
}

function scheduledText(t: Tx, min: number): string {
  if (min >= 1440) return t("scheduled in {n}d", { n: Math.ceil(min / 1440) });
  if (min >= 60) return t("scheduled in {n}h", { n: Math.ceil(min / 60) });
  return t("scheduled in {n}m", { n: min });
}

/** Interactive training board: replay your own blunder, play the right move. */
function DrillCard({ user, item, onDone, onExit }: {
  user: string; item: DrillItem;
  onDone: () => void; onExit: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const game = useRef(new Chess(item.before_fen));
  const [fen, setFen] = useState(item.before_fen);
  const [result, setResult] = useState<DrillAttemptResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // first attempt on this card moves the SRS schedule; replays after the
  // verdict (answer arrow already visible) grade as practice, schedule frozen
  const graded = useRef(false);
  const [practiced, setPracticed] = useState(false);
  // after a MISS the engine's arrow + SAN stay hidden until the player asks:
  // showing them makes the free redo a copy-the-arrow exercise, not recall
  const [revealed, setRevealed] = useState(false);
  const [sync, setSync] = useState(0);
  // solve clock: from card mount to the graded drop (chess.com-style puzzle
  // timing); only the first graded try is timed — replays are practice
  const startedAt = useRef(Date.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (result) return;                    // verdict landed: clock stops
    const tick = () => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [result]);

  // legal moves for the current replayed position; feeds chessground's
  // movable.dests so illegal drags never even start (dots mark the options)
  const dests = useMemo<Map<Key, Key[]>>(() => {
    const m = new Map<Key, Key[]>();
    // while the graded POST is in flight the optimistic position is the
    // OPPONENT's to move — dots there would invite a second drop that
    // play() ignores anyway
    if (result || busy) return m;
    for (const mv of game.current.moves({ verbose: true })) {
      const l = m.get(mv.from as Key) ?? [];
      l.push(mv.to as Key);
      m.set(mv.from as Key, l);
    }
    return m;
  }, [fen, result, busy]);

  // tint the squares of the opponent's move that produced this position
  // (prev_uci comes from move.ply-1 server-side — a bare FEN carries no
  // move history, chess.js cannot reconstruct it). Only while the board
  // still shows the pre-move position: once you drag (busy → grading →
  // verdict) the prop must go undefined so the tint follows chessground's
  // own userMove highlight (YOUR move) instead of re-asserting the
  // stale opponent one on every set() re-sync.
  const prevMove = useMemo<[Key, Key] | undefined>(() => {
    if (result || busy || !item.prev_uci) return undefined;
    const u = item.prev_uci;
    return [u.slice(0, 2) as Key, u.slice(2, 4) as Key];
  }, [item.prev_uci, result, busy]);

  const marks = useMemo<MarkedMove | null>(() => {
    if (!result) return null;
    const best = result.best_uci;
    return {
      from: result.user_uci.slice(0, 2) as MarkedMove["from"],
      to: result.user_uci.slice(2, 4) as MarkedMove["to"],
      // brush NAME registered in Board.tsx's drawable.brushes — not the hex:
      // chessground resolves d.brushes[brush] and syncDefs crashes on
      // undefined, which aborts the redraw and bricks the NEXT board too
      color: result.verdict,
      // a miss keeps the answer off the board until asked (see `revealed`);
      // on a hit the arrow just repeats the player's own move
      ...(result.hit || revealed
        ? {
            bestFrom: best.slice(0, 2) as MarkedMove["bestFrom"],
            bestTo: best.slice(2, 4) as MarkedMove["bestTo"],
          }
        : {}),
    };
  }, [result, revealed]);
  const line = useMemo<string[]>(() => engineLineSan(item.before_fen, item.engine_line), [item.engine_line, item.before_fen]);

  function redo() {
    // reset the replay: keying the card on move_id would remount the whole
    // board (flash); chessground re-syncs from set({fen}) instead
    game.current = new Chess(item.before_fen);
    setFen(item.before_fen);
    setResult(null); setErr(null);
    // a redo is a fresh recall attempt: drop the revealed answer too, else a
    // second miss silently shows the arrow while claiming it stays hidden
    setRevealed(false);
  }

  async function play(from: string, to: string) {
    if (result || busy) return;
    const uci = from + to; // chessground sends no promotion suffix; server assumes q
    const preFen = fen;
    // validate on a throwaway copy: if the POST fails, the pre-move replay
    // must be restorable so the same move can simply be retried
    let probe: Chess;
    try {
      probe = new Chess(preFen);
      if (!probe.move({ from, to, promotion: "q" })) return;
    } catch { return /* illegal */ }
    // ordinary piece drops are silent; only a move that ends the game sings
    if (probe.isGameOver()) playGameOver();
    setBusy(true); setErr(null);
    // chessground drew the drop into its own state instantly; mirror it in
    // React state NOW. Without this the next render (busy=true) re-applies
    // the OLD fen through Board's sync effect, the piece visibly bounces
    // back home, then jumps to its destination when the verdict lands.
    game.current = probe;
    setFen(probe.fen());
    const practice = graded.current;
    try {
      const r = await api.drillsAttempt(user, item.move_id, uci, practice,
        practice ? undefined : Date.now() - startedAt.current);
      game.current = new Chess(r.after_fen);
      setFen(r.after_fen);
      setResult(r);
      setPracticed(practice);
      playVerdict(r.hit); // the win/lose chime is the drill's only sound —
      // the piece drop itself stays silent
      if (!practice) { graded.current = true; onDone(); }
    } catch (e) {
      setErr(String(e));
      // the server rejected the move: undo the optimistic replay, and bump
      // `sync` so Board re-applies fen/turnColor/dests for a clean retry
      game.current = new Chess(preFen);
      setFen(preFen);
      setSync(s => s + 1);
    }
    finally { setBusy(false); }
  }

  const verdictInfo = result ? LABELS[result.verdict as keyof typeof LABELS] : null;
  const hit = result ? result.hit : false;
  return (
    // w-full: the grid column (not the text) fixes the card width, so the
    // verdict block can never reflow the board; min-h slots below back that up
    <Card className="w-full">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base flex-wrap">
          <span className="font-mono text-sm">{item.eco ?? ""}</span>
          <span>{item.opening ?? t("position")}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {t("move {n} · you played {san} ({label})", {
              n: Math.floor(item.ply / 2) + 1, san: item.played_san,
              label: t(LABELS[item.label].name).toLowerCase() })}
          </span>
          <span
            title={t("only your pieces can be dragged")}
            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
              item.color === "white" ? "bg-zinc-200 text-zinc-900" : "bg-zinc-900 text-zinc-200 border border-white/20"
            }`}>
            {item.color === "white" ? "♙" : "♟"} {t("you play {color}", { color: t(item.color) })}
          </span>
          {item.found_at_depth === 1 && (
            <span title={t("the engine's move was a one-ply sight — you only had to see it")}
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-500">
              {t("one-ply miss")}
            </span>
          )}
          {item.priority && (
            <span title={t("pulled to the front of the deck by the Drill this pattern button on the Patterns page")}
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-500/20 text-violet-500">
              {t("pattern focus")}
            </span>
          )}
          {/* solve clock: ticks while the position is open, freezes with the
              verdict — the graded solve_ms sent to the server matches it */}
          <span title={t("time on this position")}
                className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums bg-muted text-muted-foreground">
            ⏱ {elapsed.toLocaleString(locale)}s
          </span>
            <span className="ml-auto flex items-center gap-2">
              {/* redo keeps its (invisible) slot before a verdict: inserting it
                  later can wrap the title row and jump the whole card.
                  visibility:hidden already drops it from the a11y tree and
                  hit-testing — aria-hidden here would only risk the
                  "aria-hidden on a focused element" warning when redo()
                  clears the verdict while the button still holds focus.
                  sizes are PINNED (same size before/after, min-w fits the
                  longest label): a growing header shifts the board ~8px the
                  moment the verdict appears — the "UI jumped" complaint */}
              <span className={result ? "" : "invisible"}>
                <Button size="sm" variant="outline" onClick={redo} tabIndex={result ? 0 : -1}>{t("redo")}</Button>
              </span>
              {/* inline style, not a Tailwind utility: the dev-server CSS scan
                  dropped the arbitrary ! variant, and the default variant's
                  bg-clip-padding + border won the class conflict anyway */}
              <Button size="sm" variant={hit ? "default" : "outline"} className="min-w-[4.5rem]"
                      onClick={onExit}
                      style={hit ? { backgroundColor: "var(--success)", color: "#fff", borderColor: "transparent" } : undefined}>
                {hit ? t("next drill") : t("skip")}
              </Button>
            </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground min-h-10">
          {result
            ? result.hit
              ? t("That's the move. Redo it once more to lock it in, or take the next drill.")
              : revealed
                ? t("Answer shown — redo it from memory, or take the next drill.")
                : t("Not it — but I won't flash the answer: redo the position and try to find it yourself, or reveal it.")
            : t("Your move. Find the engine's choice — you had it in the game, and lost it.")}
        </p>
        {/* the board is the whole point: fill the (wide) column, but stay
            within the viewport — floor at 34rem so a short window never gets
            a board smaller than the old 36rem card; taller windows scroll */}
        <div className="relative mx-auto w-full" style={{ maxWidth: "min(100%, max(34rem, calc(100vh - 19rem)))" }}>
          <Board fen={fen} orientation={item.color} marks={marks} onMove={play}
                 dests={dests} interactive={!busy && !result} sync={sync}
                 movableColor={item.color} lastMove={prevMove} />
          {/* verdict actions over the board center — the cursor is already
              there after the drag, so no trip to the header buttons (those
              stay, belt-and-braces) */}
          {result && (
            <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
              <div className="pointer-events-auto flex gap-3 rounded-xl border bg-[var(--card)]/95 px-4 py-3 shadow-2xl">
                <Button size="lg" variant="outline" onClick={redo}
                        className="h-11 px-4 sm:px-6 text-sm sm:text-base font-semibold"
                        style={{ backgroundColor: "color-mix(in oklab, var(--warning) 16%, var(--background))",
                                 color: "var(--warning)",
                                 borderColor: "color-mix(in oklab, var(--warning) 60%, transparent)" }}
                        title={t("try the position again (practice, schedule unchanged)")}>
                  {t("redo")}
                </Button>
                <Button size="lg" variant={hit ? "default" : "outline"}
                        onClick={onExit}
                        className="h-11 px-4 sm:px-6 text-sm sm:text-base font-semibold"
                        style={hit ? { backgroundColor: "var(--success)", color: "#fff", borderColor: "transparent" }
                                   : { backgroundColor: "color-mix(in oklab, var(--foreground) 8%, var(--background))",
                                      borderColor: "color-mix(in oklab, var(--foreground) 35%, transparent)" }}>
                  {hit ? t("next drill") : t("skip")}
                </Button>
              </div>
            </div>
          )}
        </div>
        {/* fixed-height status slot: grading line, error, and verdict all
            render here without ever changing the card's size (no reflow
            mid-interaction — that read as "the interface moving") */}
        <div className="flex flex-col gap-2 text-sm min-h-[4.25rem]">
          {busy && <p className="text-muted-foreground">{t("grading with stockfish…")}</p>}
          {err && <p style={{ color: "var(--error)" }}>{err}</p>}
          {result && verdictInfo && (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2 py-0.5 rounded text-xs font-semibold"
                      style={{ background: verdictInfo.bg, color: verdictInfo.fg }}>
                  {t(verdictInfo.name)}{result.verdict === "best" ? t(" — exactly the engine's move") : ""}
                </span>
                {result.verdict !== "best" && (hit || revealed) && (
                  <span className="text-muted-foreground">
                    {t("engine:")} <b>{result.best_san}</b> {line.length > 0 && <> {line.join(" ")}</>} {t("· you lost {pct}% win chance", { pct: (100 * result.wc_loss).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
                  </span>
                )}
                {!hit && !revealed && (
                  <Button size="xs" variant="outline" onClick={() => setRevealed(true)}
                          title={t("show the engine's move on the board")}>
                    {t("show answer")}
                  </Button>
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {!practiced && result.hit && result.solve_ms != null &&
                    t("solved in {s}s", { s: Math.round(result.solve_ms / 1000).toLocaleString(locale) })}
                  {!practiced && result.hit && result.solve_ms != null && " · "}
                  {practiced ? t("practice · schedule unchanged")
                             : nextIntervalText(t, result.interval_min)}
                </span>
              </div>
              {!result.hit && (
                <p className="text-muted-foreground">
                  {t("{san} is what you played in the game — this spot will come back in 10 minutes.", { san: item.played_san })}
                </p>
              )}
              {result.hit && !practiced && result.climb === 2 && (
                <p className="text-xs" style={{ color: "var(--success)" }}>
                  ⚡ {t("instant solve — skipped a rung")}
                </p>
              )}
              {result.hit && !practiced && result.climb === 0 && (
                <p className="text-xs text-muted-foreground">
                  {t("slow solve — rung held, same interval again")}
                </p>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function DrillsPage({ user }: { user: string }) {
  const t = useT();
  const locale = useLocale();
  const [stats, setStats] = useState<DrillStats | null>(null);
  const [items, setItems] = useState<DrillItem[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [doneCount, setDoneCount] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [sound, setSound] = usePersistentState("chessstats.drills.sound", true);
  useEffect(() => { setSoundsEnabled(sound); primeAudio(); }, [sound]);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const [s, q] = await Promise.all([api.drillsStats(user), api.drillsQueue(user, 20)]);
      setStats(s); setItems(q.items); setIdx(0);
    } catch (e) { setErr(String(e)); }
  }, [user]);
  useEffect(() => { load(); }, [load]);

  if (err) {
    return <div className="max-w-6xl mx-auto px-4 py-8 text-sm" style={{ color: "var(--error)" }}>{err}</div>;
  }
  if (!items) {
    return <div className="max-w-6xl mx-auto px-4 py-8 text-sm text-muted-foreground">{t("loading drill deck…")}</div>;
  }

  const fresh = items.filter((it) => !it.scheduled);
  const upcoming = items.filter((it) => it.scheduled);
  const current = fresh[idx];

  const finish = () => {
    setDoneCount((c) => c + 1);
    api.drillsStats(user).then(setStats).catch(() => {});
  };

  return (
    <div className="max-w-6xl mx-auto px-4 py-6">
      {/* stats sidebar left, drill board right: the board is the point, the
          numbers shrink to the margin. Mobile: board first, stats below. */}
      <div className="grid gap-4 items-start lg:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)]">
        <aside className="order-2 lg:order-1 flex flex-col gap-3">
          <Card>
            <CardContent className="py-3 flex flex-col gap-2">
              <div className="flex items-baseline gap-2">
                <span className="text-xl font-semibold">🔥 {(stats?.streak ?? 0).toLocaleString(locale)}</span>
                <span className="text-xs text-muted-foreground">
                  {(stats?.streak ?? 0) === 1 ? t("day") : t("days")}
                  {stats?.longest_streak ? t(" · best {n}", { n: stats.longest_streak }) : ""}
                </span>
              </div>
              <div className="flex items-end gap-[3px] h-7" title={t("last 14 days")}>
                {(stats?.history ?? []).map((d) => (
                  <div key={d.day}
                       title={t("{day}: {d} drill{p}, {h} hit{p2}", {
                         day: new Date(`${d.day}T00:00:00`).toLocaleDateString(locale, { month: "short", day: "numeric" }),
                         d: d.drills.toLocaleString(locale), p: d.drills === 1 ? "" : "s",
                         h: d.hits.toLocaleString(locale), p2: d.hits === 1 ? "" : "s" }) +
                       (d.solve_avg_ms != null
                         ? t(" · avg {s}s", { s: Math.round(d.solve_avg_ms / 1000).toLocaleString(locale) })
                         : "")}
                       className="flex-1 rounded-sm"
                       style={{
                         height: d.drills ? `${Math.min(100, 25 + d.drills * 12)}%` : "15%",
                         background: d.drills ? "var(--success)" : "var(--border)",
                       }} />
                ))}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {(stats?.today_drills ?? 0) > 0
                  ? t("{n} today ({h} hit{p2})", {
                      n: stats!.today_drills.toLocaleString(locale),
                      h: stats!.today_hits.toLocaleString(locale),
                      p2: stats!.today_hits === 1 ? "" : "s" })
                  : stats?.streak ? t("today still open") : t("no drill streak yet")}
                {stats?.today_solve_avg_ms != null &&
                  t(" · solved in avg {s}s", { s: Math.round(stats.today_solve_avg_ms / 1000).toLocaleString(locale) })}
                {t(" · last 14 d: ")}{t("{n} active", { n: (stats?.days_active ?? 0).toLocaleString(locale), p: (stats?.days_active ?? 0) === 1 ? "" : "s" })}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-3 flex flex-col gap-1.5 text-xs">
              <div className="font-medium text-muted-foreground">{t("deck")}</div>
              {[
                [t("due now"), (stats?.due ?? 0).toLocaleString(locale)],
                [t("never drilled"), (stats?.fresh ?? 0).toLocaleString(locale)],
                [t("one-ply misses"), (stats?.depth1 ?? 0).toLocaleString(locale)],
                [t("mastered"), (stats?.mastered ?? 0).toLocaleString(locale)],
                [t("this session"), doneCount.toLocaleString(locale)],
                [t("drilled all-time"), ((stats?.hits ?? 0) + (stats?.misses ?? 0)).toLocaleString(locale)],
                [t("— hits / misses"), `${(stats?.hits ?? 0).toLocaleString(locale)} / ${(stats?.misses ?? 0).toLocaleString(locale)}`],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="font-mono">{v}</span>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-3">
              <How storeKey="chessstats.how.drills">
                <Def term={t("what a drill is")}>{t("every position here is your own blunder or mistake from an analyzed game: the board replays up to the moment you went wrong, and you play the move the engine wanted. New games you analyze feed the deck automatically.")}</Def>
                <Def term={t("the schedule")}>{t("spaced repetition: a hit pushes a position further out (10 min → 1 day → 3 days → 1 week → 2 weeks → a month), a miss sends it back to 10 minutes. A month out counts as mastered — it only resurfaces when the deck is otherwise empty.")}</Def>
                <Def term={t("one-ply misses")}>{t("positions where the right move was one ply deep and you still missed it — pattern blindness, the most trainable kind.")}</Def>
                <Def term={t("what counts")}>{t("only your first try on a card moves the schedule; replays after the verdict are free practice. The streak counts days with at least one graded try — it only breaks if a full day passes with none.")}</Def>
              </How>
            </CardContent>
          </Card>
        </aside>

        <div className="order-1 lg:order-2 flex flex-col gap-3 min-w-0">
      {current ? (
        <DrillCard key={current.move_id} user={user} item={current}
                   onDone={finish} onExit={() => setIdx((i) => i + 1)} />
      ) : (
        <Card>
          <CardContent className="py-6 text-center flex flex-col gap-3">
            <p className="text-sm">
              {doneCount > 0
                ? t("deck done — {n} drill{p} this session.", { n: doneCount.toLocaleString(locale), p: doneCount === 1 ? "" : "s" })
                : t("no positions due right now.")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("{n} scheduled from today will come back later; new games you analyze add fresh ones automatically.", { n: upcoming.length.toLocaleString(locale) })}
            </p>
            <div><Button size="sm" variant="outline" onClick={load}>{t("reload deck")}</Button></div>
          </CardContent>
        </Card>
      )}

          <div className="flex justify-center">
            <Button size="xs" variant="ghost" className="h-8 sm:h-6 text-muted-foreground"
                    onClick={() => setSound(s => !s)}
                    title={t("verdict chimes + the game-end song (ordinary piece moves stay silent)")}>
              {sound ? t("🔊 sounds on") : t("🔇 sounds off")}
            </Button>
          </div>

          {upcoming.length > 0 && (
            <div className="text-xs text-muted-foreground">
              {t("queued for later today: ")}{upcoming.map((it) =>
                `${it.opening ?? it.eco ?? t("game {id}", { id: it.my_game_no ?? it.game_id })} (${scheduledText(t, it.due_in_min ?? 0)})`).join(" · ")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
