import { useMemo } from "react";
import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import { LABELS, clockText, type Analysis, type MomentEntry, type MomentMark, type Move } from "@/lib/api";
import { Card, CardContent } from "@/components/ui/card";
import { engineLineSan } from "@/lib/engine";
import { findEngineLines, linkEngineLines } from "@/lib/chessLines";
import { annotateSanMoves, lineSequences, type MoveRef } from "@/lib/moveRefs";
import { momentContinuationPgn, momentPuzzlePgn } from "@/lib/pgn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Md } from "@/components/markdown";
import { KIND_COLOR, KIND_NAME } from "@/components/viewer/chart";
import { moveNo } from "@/components/viewer/bits";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDateTime } from "@/lib/date";

// panel-local FR entries (label/kind names come from the LABELS/KIND_NAME
// data tables; translated at the render sites via these keys)
registerFr({
  Blunder: "Gaffe", Mistake: "Erreur", "Missed win": "Gain manqué",
  Brilliant: "Magnifique",
  you: "vous",
  white: "blancs", black: "noirs",
  opening: "ouverture", middlegame: "milieu de partie", endgame: "finale",
  "win {before} → {after}%": "gain {before} → {after} %",
  "{clock} left": "il reste {clock}",
  "{clock} on the move": "{clock} sur ce coup",
  "label:": "étiquette :",
  Inaccuracy: "Imprécision", Dubious: "Douteux", Good: "Bon",
  Excellent: "Excellent", Best: "Meilleur",
  "engine:": "moteur :",
  "arrow: engine best · red/orange/yellow: played move":
    "flèche : meilleur coup du moteur · rouge/orange/jaune : coup joué",
  "import this position plus the engine's reply on lichess (prefilled import page — one click on Import game; both names and ratings shown)":
    "importer cette position et la réponse du moteur sur lichess (page d'import pré-remplie — un clic sur Importer la partie ; noms et Elo des deux camps affichés)",
  "best continuation found by the engine": "meilleure suite trouvée par le moteur",
  "Drill in Lichess": "Entraînement sur Lichess",
  "Continue game in Lichess": "Continuer la partie sur Lichess",
  "open lichess prefilled with the real game from this moment — the moves actually played after the mistake — to analyze it in context (the drill carries the engine's best line)":
    "ouvrir lichess pré-rempli avec la vraie partie depuis ce moment — les coups réellement joués après l'erreur — pour l'analyser en contexte (le drill porte la meilleure ligne du moteur)",
  "jump to the chat with this move as the question's focus":
    "aller dans le chat avec ce coup comme cible de la question",
  "Ask the coach": "Demander au coach",
  "why was ply {ply} ({no}{san}) a {label}?":
    "pourquoi {no}{san} (coup {ply}) est-il classé {label} ?",
  "recurring pattern:": "motif récurrent :",
  "No explanation yet for this moment.":
    "Pas encore d’explication pour ce moment.",
  "Coach this game's moments": "Commenter les moments de cette partie",
  "merged with your nearby errors: one explanation for the sequence":
    "fusionné avec tes erreurs proches : une seule explication pour la séquence",
});

/** first square pair of a UCI token ('e2e4' -> [from,to]) */
function uciSq(line: string | null): [Key, Key] | null {
  const tok = line?.split(" ")[0];
  if (!tok || tok.length < 4) return null;
  return [tok.slice(0, 2) as Key, tok.slice(2, 4) as Key];
}

/** One significant moment: static board + arrows + LLM explanation. */
export function MomentCard({ mark, move, entry, ownerColor, players, continuation, gameResult, timeClass, moves, onExplain, onAsk, onPly, canLinkPly, onPlyPreview, onPlyPreviewEnd, onMovePreview, onMoveClick, onLinePreview, onLinePlay }: {
  mark: MomentMark; move: Move; entry: MomentEntry | null;
  ownerColor: "white" | "black" | null;
  timeClass?: string | null;
  players: Analysis["players"] | undefined;
  continuation: Move[];
  gameResult: string | null;
  /** all moves of the game — lets coach prose link engine lines and SAN moves */
  moves?: Move[];
  onExplain: (ply: number) => void;
  onAsk: (ply: number, seed: string) => void;
  onPly?: (ply: number) => void;
  canLinkPly?: (ply: number) => boolean;
  onPlyPreview?: (ply: number, rect: DOMRect) => void;
  onPlyPreviewEnd?: () => void;
  onMovePreview?: (ref: MoveRef, rect: DOMRect) => void;
  onMoveClick?: (ref: MoveRef) => void;
  onLinePreview?: (steps: MoveRef[], rect: DOMRect) => void;
  onLinePlay?: (steps: MoveRef[], url: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const mover: "white" | "black" = move.ply % 2 === 0 ? "white" : "black";
  // always view from the account's side (own pieces at the bottom) so
  // positions read consistently across moments of the same game
  const view: "white" | "black" = ownerColor ?? mover;
  const best = uciSq(move.best_line);
  const marks: MarkedMove = {
    from: move.from as Key, to: move.to as Key, color: move.label,
    bestFrom: best?.[0], bestTo: best?.[1],
  };
  const lossPct = Math.round(100 * (move.wc.loss ?? 0));
  // daily has no running clock: clock_ms is the time SPENT on the move
  const daily = timeClass === "daily";
  const clockLow = !daily && move.clock_ms != null && move.clock_ms < 30_000;
  // who made this moment: "you" for the account side, else the player's name
  const isYou = ownerColor != null && mover === ownerColor;
  const whoName = isYou ? t("you") : (players?.[mover]?.name ?? t(mover));

  // the engine's answer, as readable SAN (shown on the card and sent to
  // lichess by the drill button below). The drill imports position + line
  // through /paste?pgn= — the only move-carrying route without the
  // forbidden extension; imports render White-at-bottom (flip with space/⟲
  // when the account played Black). Bare position URL as the fallback when
  // no legal line parses.
  const line = engineLineSan(move.eval.before_fen, move.best_line);

  function importPuzzle() {
    const pgn = momentPuzzlePgn(move.eval.before_fen, move.best_line, move.ply, players);
    window.open(pgn
      ? `https://lichess.org/paste?pgn=${encodeURIComponent(pgn)}`
      : `https://lichess.org/analysis/standard/${move.eval.before_fen.replace(/ /g, "_")}`,
      "_blank", "noopener");
  }

  // the real game from this moment: what was actually played after the
  // mistake — the counterpart to the drill's engine best line.
  function importContinuation() {
    const pgn = momentContinuationPgn(move.eval.before_fen, continuation, gameResult, players);
    if (pgn) window.open(`https://lichess.org/paste?pgn=${encodeURIComponent(pgn)}`, "_blank", "noopener");
  }

  // coach prose: quoted engine lines become Lichess links, SAN moves become
  // hoverable tokens (same treatment as the debrief and the chat) — needs
  // the whole game to resolve positions and match stored best lines
  const ann = useMemo(() => {
    if (!entry) return { md: "", refs: new Map<string, MoveRef>() };
    const base = moves?.length ? linkEngineLines(entry.body_md, moves, players) : entry.body_md;
    return moves?.length
      ? annotateSanMoves(base, moves, players)
      : { md: base, refs: new Map<string, MoveRef>() };
  }, [entry, moves, players]);
  // URL → replayed moves of each engine line: hovering the link auto-plays
  // the quoted (possibly mid-line) sequence, clicking opens the player
  const lineSteps = useMemo(
    () => lineSequences(entry && moves?.length ? findEngineLines(entry.body_md, moves, players) : []),
    [entry, moves, players]);

  // Lichess shortcuts do not depend on the explanation: they work on any
  // moment (explained or not).
  const lichessButtons = (
    <>
      <Button size="sm" variant="outline" onClick={importPuzzle}
              title={t("import this position plus the engine's reply on lichess (prefilled import page — one click on Import game; both names and ratings shown)")}>
        {t("Drill in Lichess")}
      </Button>
      <Button size="sm" variant="outline" onClick={importContinuation}
              title={t("open lichess prefilled with the real game from this moment — the moves actually played after the mistake — to analyze it in context (the drill carries the engine's best line)")}>
        {t("Continue game in Lichess")}
      </Button>
    </>
  );

  return (
    <Card id={`moment-${mark.ply}`} className="scroll-mt-20">
      <CardContent className="pt-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold"
                style={{ background: KIND_COLOR[mark.kind], color: "#fff" }}>
            {t(KIND_NAME[mark.kind])}
          </span>
          <span className="font-semibold">{moveNo(move.ply)}{move.san}</span>
          <span className="text-xs tabular-nums text-muted-foreground">ply {mark.ply}</span>
          {mark.merged && mark.merged.length > 0 && (
            <span className="text-xs text-muted-foreground"
                  title={t("merged with your nearby errors: one explanation for the sequence")}>
              (+{mark.merged.map((p) => moveNo(p)).join(" +")})
            </span>
          )}
          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${isYou ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
            {whoName}{isYou ? "" : ` (${t(mover)})`}
          </span>
          <span className="text-xs text-muted-foreground">{move.phase ? t(move.phase) : "—"}</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {t("win {before} → {after}%", { before: Math.round(100 * move.wc.before), after: Math.round(100 * move.wc.after) })}{lossPct > 0 && <> (−{lossPct}%)</>}
          </span>
          {move.clock_ms != null && (daily
            ? <span className="text-xs tabular-nums text-muted-foreground">⏱ {t("{clock} on the move", { clock: clockText(move.clock_ms) })}</span>
            : clockLow
              ? <Badge variant="outline" className="text-[11px] border-warning text-warning">⏱ {t("{clock} left", { clock: clockText(move.clock_ms) })}</Badge>
              : <span className="text-xs tabular-nums text-muted-foreground">⏱ {t("{clock} left", { clock: clockText(move.clock_ms) })}</span>)}
          {LABELS[move.label] && <span className="text-[11px] text-muted-foreground">{t("label:")} {t(LABELS[move.label].name)}</span>}
        </div>

        <div className="grid gap-4 md:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <div className="mx-auto w-full max-w-[280px]">
              <Board fen={move.eval.before_fen} orientation={view} marks={marks} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1"><i className="inline-block h-1 w-4 rounded" style={{ background: LABELS[move.label]?.bg }} /> {moveNo(move.ply)}{move.san}</span>
              {line.length > 0 && (
                <span className="flex items-center gap-1" title={t("best continuation found by the engine")}>
                  <i className="inline-block h-1 w-4 rounded bg-[#2f8f4e]/60" /> {t("engine:")} {line.join(" ")}
                </span>
              )}
            </div>
          </div>

          <div className="min-w-0">
            {entry ? (
              <>
                {entry.title && <h3 className="text-base font-semibold leading-snug">{entry.title}</h3>}
                <Md md={ann.md} onPly={onPly} canLinkPly={canLinkPly}
                    onPlyPreview={onPlyPreview} onPlyPreviewEnd={onPlyPreviewEnd}
                    lineSteps={lineSteps} moveRefs={ann.refs}
                    onMovePreview={onMovePreview} onMovePreviewEnd={onPlyPreviewEnd}
                    onMoveClick={onMoveClick}
                    onLinePreview={onLinePreview} onLinePlay={onLinePlay} />
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded bg-[#2f8f4e]/70" /> {t("arrow: engine best · red/orange/yellow: played move")}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {lichessButtons}
                  <Button size="sm" variant="outline"
                          title={t("jump to the chat with this move as the question's focus")}
                          onClick={() => onAsk(mark.ply,
                            t("why was ply {ply} ({no}{san}) a {label}?",
                              { ply: mark.ply, no: moveNo(move.ply), san: move.san,
                                label: t(LABELS[move.label]?.name ?? move.label) }))}>
                    {t("Ask the coach")}
                  </Button>
                  {move.pattern && <span className="self-center text-xs text-muted-foreground">{t("recurring pattern:")} {move.pattern[1]}</span>}
                  <span className="ml-auto self-center text-[11px] text-muted-foreground">
                    ⟳ {formatDateTime(entry.updated_utc, locale)} · {entry.model}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex h-full flex-col justify-center gap-2 text-sm text-muted-foreground">
                <p>{t("No explanation yet for this moment.")}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onExplain(mark.ply)}>{t("Coach this game's moments")}</Button>
                  {lichessButtons}
                  <Button size="sm" variant="outline"
                          title={t("jump to the chat with this move as the question's focus")}
                          onClick={() => onAsk(mark.ply,
                            t("why was ply {ply} ({no}{san}) a {label}?",
                              { ply: mark.ply, no: moveNo(move.ply), san: move.san,
                                label: t(LABELS[move.label]?.name ?? move.label) }))}>
                    {t("Ask the coach")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
