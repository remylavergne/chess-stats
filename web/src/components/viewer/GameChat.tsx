import { useEffect, useRef, useState } from "react";
import { api, type ChatTurn, type Move } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Md } from "@/components/markdown";
import { LABELS } from "@/lib/api";
import { moveNo } from "@/components/viewer/bits";

/** Conversational GM coach about this game: one thread per game, every
 *  question scoped to the move currently under the cursor (focusPly).
 *  `seed` (from a moment card's "Ask the coach") prefills the textarea with
 *  the question about that move; the tick lets the same moment seed twice. */
export function GameChat({ gameId, user, focusPly, moves, seed }: {
  gameId: number; user: string; focusPly: number | null; moves: Move[];
  seed: { ply: number; text: string; tick: number } | null;
}) {
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSeed = useRef(0);

  useEffect(() => {
    if (seed && seed.tick !== lastSeed.current) {
      lastSeed.current = seed.tick;
      setInput(seed.text);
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
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, pending]);

  const focusMove = focusPly != null
    ? moves.find((m) => m.ply === focusPly) ?? null : null;

  async function send(question: string) {
    const q = question.trim();
    if (!q || pending) return;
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
      const r = await api.chatAsk(gameId, user, q, focusPly);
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
        `why was ply ${focusPly} a ${LABELS[focusMove.label]?.name ?? focusMove.label}?`,
        "what was the winning idea here?",
        "how does this compare to my other games?",
      ]
    : [];

  return (
    <Card id="game-chat" className="scroll-mt-20">
      <CardHeader className="pb-2 flex-row flex-wrap items-center gap-2">
        <CardTitle className="text-sm">Ask the coach about this game</CardTitle>
        {focusPly != null && (
          <Badge variant="secondary" className="text-[11px] tabular-nums">
            ply {focusPly} · {focusMove ? `${moveNo(focusPly)}${focusMove.san}` : "?"}
          </Badge>
        )}
        {messages.length > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto"
                  onClick={clearThread} disabled={pending}>
            clear thread
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {messages.length === 0 && !pending && (
          <p className="text-sm text-muted-foreground">
            The coach sees this game's engine facts plus your whole history —
            profile, error profile, repertoire and habit clusters. Ask about
            the position you are looking at.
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
        {messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""}>
            <div className={
              m.role === "user"
                ? "max-w-[85%] rounded-lg bg-secondary px-3 py-2 text-sm whitespace-pre-wrap"
                : "max-w-full"
            }>
              {m.role === "coach" ? (
                <>
                  <Md md={m.content} />
                  {m.focus_ply != null && (
                    <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                      about ply {m.focus_ply}
                    </div>
                  )}
                </>
              ) : m.content}
            </div>
          </div>
        ))}
        {pending && (
          <p className="text-sm text-muted-foreground animate-pulse">
            coach is thinking…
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
              ? `ask about ply ${focusPly}… (Enter sends, Shift+Enter newline)`
              : "ask about this game… (Enter sends, Shift+Enter newline)"}
            className="flex-1 min-w-0 resize-y rounded-md border bg-background px-3 py-2 text-sm"
          />
          <Button type="submit" size="sm" disabled={pending || !input.trim()}>
            send
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
