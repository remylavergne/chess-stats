import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Analysis, type ChatTurn, type Move } from "@/lib/api";
import { findEngineLines, linkEngineLines } from "@/lib/chessLines";
import { annotateSanMoves, lineSequences, type MoveRef } from "@/lib/moveRefs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Md } from "@/components/markdown";
import { LABELS } from "@/lib/api";
import { moveNo } from "@/components/viewer/bits";
import { registerFr, useT } from "@/lib/i18n";
import { useActivity } from "@/components/ActivityIndicator";

// panel-local FR entries (chat message content itself stays as stored —
// the server writes the coach's replies in the interface language)
registerFr({
  "why was ply {ply} a {label}?": "pourquoi le coup {ply} est-il classé {label} ?",
  "what was the winning idea here?": "quelle était l’idée gagnante ici ?",
  "how does this compare to my other games?":
    "comment cela se compare-t-il à mes autres parties ?",
  "Ask the coach about this game": "Interroger le coach sur cette partie",
  "ply {ply} · {move}": "coup {ply} · {move}",
  "clear thread": "effacer la conversation",
  "The coach sees this game's engine facts plus your whole history — profile, error profile, repertoire and habit clusters. Ask about the position you are looking at.":
    "le coach connaît les faits du moteur sur cette partie ainsi que tout votre historique — profil, profil d’erreurs, répertoire et grappes d’habitudes. Posez une question sur la position que vous regardez.",
  "about ply {ply}": "à propos du coup {ply}",
  "coach is thinking…": "le coach réfléchit…",
  "the coach is writing a reply…": "le coach rédige sa réponse…",
  "the coach replied": "le coach a répondu",
  "ask about ply {ply}… (Enter sends, Shift+Enter newline)":
    "posez une question sur le coup {ply}… (Entrée envoie, Maj+Entrée : saut de ligne)",
  "ask about this game… (Enter sends, Shift+Enter newline)":
    "posez une question sur cette partie… (Entrée envoie, Maj+Entrée : saut de ligne)",
  send: "envoyer",
  // label names in quick-question seeds (same values as the other viewer
  // panels; registerFr is last-wins so duplicates must agree)
  Inaccuracy: "Imprécision", Dubious: "Douteux", Good: "Bon",
  Excellent: "Excellent", Best: "Meilleur", Brilliant: "Magnifique",
  Mistake: "Erreur", Blunder: "Gaffe",
});

/** Conversational GM coach about this game: one thread per game, every
 *  question scoped to the move currently under the cursor (focusPly).
 *  `seed` (from a moment card's "Ask the coach") prefills the textarea with
 *  the question about that move; the tick lets the same moment seed twice. */
export function GameChat({ gameId, user, focusPly, moves, players, seed, onPly, canLinkPly, onPlyPreview, onPlyPreviewEnd, onMovePreview, onMoveClick, onLinePreview, onLinePlay }: {
  gameId: number; user: string; focusPly: number | null; moves: Move[];
  players?: Analysis["players"];
  seed: { ply: number; text: string; tick: number } | null;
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
  const activity = useActivity();
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSeed = useRef(0);
  // auto-scroll only after the user engages the thread this visit; loading
  // a saved thread must not yank the freshly opened game page down to it
  const engaged = useRef(false);
  // same engine-line → Lichess link rewrite as the debrief (memoised so
  // typing in the textarea does not re-scan every reply); each rewritten link
  // remembers the position its quoted sequence starts from for the hover
  // preview, and standalone SAN moves in the prose become hoverable tokens
  const rendered = useMemo(
    () => messages.map((m) => {
      if (m.role !== "coach")
        return { ...m, lineSteps: new Map<string, MoveRef[]>(), moveRefs: new Map<string, MoveRef>() };
      const hits = findEngineLines(m.content, moves, players);
      const linked = linkEngineLines(m.content, moves, players);
      const ann = annotateSanMoves(linked, moves, players);
      return {
        ...m,
        content: ann.md,
        lineSteps: lineSequences(hits),
        moveRefs: ann.refs,
      };
    }),
    [messages, moves, players],
  );

  useEffect(() => {
    if (seed && seed.tick !== lastSeed.current) {
      lastSeed.current = seed.tick;
      setInput(seed.text);
      engaged.current = true;
      inputRef.current?.focus();
    }
  }, [seed]);

  useEffect(() => {
    let live = true;
    setMessages([]);
    api.chatThread(gameId, user)
      .then((r) => { if (live) setMessages(r.messages); })
      .catch(() => { /* transient: an empty thread is a fine fallback */ });
    return () => { live = false; };
  }, [gameId, user]);

  useEffect(() => {
    if (engaged.current) endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, pending]);

  const focusMove = focusPly != null
    ? moves.find((m) => m.ply === focusPly) ?? null : null;

  async function send(question: string) {
    const q = question.trim();
    if (!q || pending) return;
    engaged.current = true;
    setInput("");
    setErr(null);
    setPending(true);
    // show the question right away; the server persists it too, so a reload
    // shows the same state even if the LLM call fails
    setMessages((ms) => [...ms, {
      id: -Date.now(), role: "user", content: q,
      focus_ply: focusPly, created_utc: Date.now(),
    }]);
    try {
      const r = await activity.run({
        label: t("the coach is writing a reply…"),
        done: t("the coach replied"),
        target: { kind: "game", gameId },
      }, () => api.chatAsk(gameId, user, q, focusPly));
      setMessages((ms) => [...ms, {
        id: ms.length + 1, role: "coach", content: r.reply,
        focus_ply: r.focus_ply, created_utc: Date.now(),
      }]);
    } catch (e) {
      setErr(String(e));
    } finally {
      setPending(false);
    }
  }

  async function clearThread() {
    if (pending) return;
    setErr(null);
    try {
      await api.chatClear(gameId, user);
      setMessages([]);
    } catch (e) { setErr(String(e)); }
  }

  const quick = focusPly != null && messages.length === 0 && focusMove
    ? [
        t("why was ply {ply} a {label}?",
          { ply: focusPly, label: t(LABELS[focusMove.label]?.name ?? focusMove.label) }),
        t("what was the winning idea here?"),
        t("how does this compare to my other games?"),
      ]
    : [];

  return (
    <Card id="game-chat" className="scroll-mt-20">
      <CardHeader className="pb-2 flex-row flex-wrap items-center gap-2">
        <CardTitle className="text-sm">{t("Ask the coach about this game")}</CardTitle>
        {focusPly != null && (
          <Badge variant="secondary" className="text-[11px] tabular-nums">
            {t("ply {ply} · {move}", { ply: focusPly, move: focusMove ? `${moveNo(focusPly)}${focusMove.san}` : "?" })}
          </Badge>
        )}
        {messages.length > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto"
                  onClick={clearThread} disabled={pending}>
            {t("clear thread")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {messages.length === 0 && !pending && (
          <p className="text-sm text-muted-foreground">
            {t("The coach sees this game's engine facts plus your whole history — profile, error profile, repertoire and habit clusters. Ask about the position you are looking at.")}
          </p>
        )}
        {quick.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {quick.map((q) => (
              <Button key={q} size="sm" variant="outline" className="text-xs"
                      onClick={() => send(q)}>{q}</Button>
            ))}
          </div>
        )}
        {rendered.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""}>
            <div className={
              m.role === "user"
                ? "max-w-[85%] rounded-lg bg-secondary px-3 py-2 text-sm whitespace-pre-wrap"
                : "max-w-full"
            }>
              {m.role === "coach" ? (
                <>
                  <Md md={m.content} onPly={onPly} canLinkPly={canLinkPly}
                      onPlyPreview={onPlyPreview} onPlyPreviewEnd={onPlyPreviewEnd}
                      lineSteps={m.lineSteps} moveRefs={m.moveRefs}
                      onMovePreview={onMovePreview} onMovePreviewEnd={onPlyPreviewEnd}
                      onMoveClick={onMoveClick}
                      onLinePreview={onLinePreview} onLinePlay={onLinePlay} />
                  {m.focus_ply != null && (
                    <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                      {t("about ply {ply}", { ply: m.focus_ply })}
                    </div>
                  )}
                </>
              ) : m.content}
            </div>
          </div>
        ))}
        {pending && (
          <p className="text-sm text-muted-foreground animate-pulse">
            {t("coach is thinking…")}
          </p>
        )}
        {err && <p className="text-sm text-destructive">{err}</p>}
        <div ref={endRef} />
        <form className="flex items-end gap-2"
              onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            placeholder={focusPly != null
              ? t("ask about ply {ply}… (Enter sends, Shift+Enter newline)", { ply: focusPly })
              : t("ask about this game… (Enter sends, Shift+Enter newline)")}
            className="flex-1 min-w-0 resize-y rounded-md border bg-background px-3 py-2 text-sm"
          />
          <Button type="submit" size="sm" disabled={pending || !input.trim()}>
            {t("send")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
