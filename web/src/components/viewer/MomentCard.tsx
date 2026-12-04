import { Board, type MarkedMove } from "@/components/Board";
import type { Key } from "chessground/types";
import { LABELS, clockText, type Analysis, type MomentEntry, type MomentMark, type Move } from "@/lib/api";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Md } from "@/components/markdown";
import { KIND_COLOR, KIND_NAME } from "@/components/viewer/chart";
import { moveNo } from "@/components/viewer/bits";
import { momentPuzzlePgn } from "@/lib/pgn";

/** first square pair of a UCI token ('e2e4' -> [from,to]) */
function uciSq(line: string | null): [Key, Key] | null {
  const tok = line?.split(" ")[0];
  if (!tok || tok.length < 4) return null;
  return [tok.slice(0, 2) as Key, tok.slice(2, 4) as Key];
}

/** One significant moment: static board + arrows + LLM explanation. */
export function MomentCard({ mark, move, entry, ownerColor, players, onExplain, onAsk }: {
  mark: MomentMark; move: Move; entry: MomentEntry | null;
  ownerColor: "white" | "black" | null;
  players: Analysis["players"] | undefined;
  onExplain: (ply: number) => void;
  onAsk: (ply: number, seed: string) => void;
}) {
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
  const clockLow = move.clock_ms != null && move.clock_ms < 30_000;
  // who made this moment: "you" for the account side, else the player's name
  const isYou = ownerColor != null && mover === ownerColor;
  const whoName = isYou ? "you" : (players?.[mover]?.name ?? mover);

  function importPuzzle() {
    const pgn = momentPuzzlePgn(move.eval.before_fen, move.best_line, move.ply, players, ownerColor);
    if (!pgn) return;
    // cc2l fragment handoff (chess-to-lichess extension): imports with
    // computer analysis already requested
    window.open(`https://lichess.org/paste#cc2l=${encodeURIComponent(pgn)}`,
      "_blank", "noopener");
  }

  return (
    <Card id={`moment-${mark.ply}`} className="scroll-mt-20">
      <CardContent className="pt-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold"
                style={{ background: KIND_COLOR[mark.kind], color: "#fff" }}>
            {KIND_NAME[mark.kind]}
          </span>
          <span className="font-semibold">{moveNo(move.ply)}{move.san}</span>
          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${isYou ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
            {whoName}{isYou ? "" : ` (${mover})`}
          </span>
          <span className="text-xs text-muted-foreground">{move.phase ?? "—"}</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            win {Math.round(100 * move.wc.before)} → {Math.round(100 * move.wc.after)}%{lossPct > 0 && <> (−{lossPct}%)</>}
          </span>
          {clockLow && <Badge variant="outline" className="text-[11px] border-warning text-warning">⏱ {clockText(move.clock_ms!)} left</Badge>}
          {LABELS[move.label] && <span className="text-[11px] text-muted-foreground">label: {LABELS[move.label].name}</span>}
        </div>

        <div className="grid gap-4 md:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <div className="mx-auto w-full max-w-[280px]">
              <Board fen={move.eval.before_fen} orientation={view} marks={marks} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1"><i className="inline-block h-1 w-4 rounded" style={{ background: LABELS[move.label]?.bg }} /> {moveNo(move.ply)}{move.san}</span>
              {best && (
                <span className="flex items-center gap-1"><i className="inline-block h-1 w-4 rounded bg-[#2f8f4e]/60" /> engine: {move.best_line ? move.best_line.split(" ")[0] : ""}</span>
              )}
            </div>
          </div>

          <div className="min-w-0">
            {entry ? (
              <>
                {entry.title && <h3 className="text-base font-semibold leading-snug">{entry.title}</h3>}
                <Md md={entry.body_md} />
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1"><i className="inline-block h-2 w-4 rounded bg-[#2f8f4e]/70" /> arrow: engine best · red/orange/yellow: played move</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={importPuzzle}
                          disabled={!move.best_line}
                          title="open the engine line as a lichess drill">
                    Drill in Lichess
                  </Button>
                  <Button size="sm" variant="outline"
                          title="jump to the chat with this move as the question's focus"
                          onClick={() => onAsk(mark.ply,
                            `why was ply ${mark.ply} (${moveNo(move.ply)}${move.san}) a ` +
                            `${LABELS[move.label]?.name ?? move.label}?`)}>
                    Ask the coach
                  </Button>
                  {move.pattern && <span className="self-center text-xs text-muted-foreground">recurring pattern: {move.pattern[1]}</span>}
                  <span className="ml-auto self-center text-[11px] text-muted-foreground">
                    ⟳ {new Date(entry.updated_utc).toLocaleString()} · {entry.model}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex h-full flex-col justify-center gap-2 text-sm text-muted-foreground">
                <p>No explanation yet for this moment.</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onExplain(mark.ply)}>Coach this game's moments</Button>
                  <Button size="sm" variant="outline"
                          title="jump to the chat with this move as the question's focus"
                          onClick={() => onAsk(mark.ply,
                            `why was ply ${mark.ply} (${moveNo(move.ply)}${move.san}) a ` +
                            `${LABELS[move.label]?.name ?? move.label}?`)}>
                    Ask the coach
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
