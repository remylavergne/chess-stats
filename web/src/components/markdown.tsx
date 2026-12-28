import { Grid3x3 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { splitPlyRefs } from "@/lib/plies";
import type { MoveRef } from "@/lib/moveRefs";

/** the coach prose is plain markdown written by our own server — enough for
 * headings / bold / lists / paragraphs / http(s) links without pulling a
 * markdown lib.
 * With `onPly`, every "ply N" / "plies N, M …" reference becomes a clickable
 * chip (skipped for plies `canLinkPly` rejects, so dead references stay text).
 * `onPlyPreview` fires on mouse-hover over a chip, `onPlyPreviewEnd` when the
 * pointer leaves it (the game page shows a miniature board there).
 * `lineSteps` maps engine-line link URLs (`lichess.org/paste?pgn=…`) to their
 * replayed move sequence: hovering such a link previews (and auto-plays) the
 * line from its starting position; a plain click plays it in the overlay
 * player (Ctrl/Cmd/Shift+click keeps the native Lichess link).
 * `moveRefs` maps `move:<n>` links (built by `annotateSanMoves`) to SAN move
 * references: hovering the token previews its position, clicking opens it. */
export function Md({ md, onPly, canLinkPly, onPlyPreview, onPlyPreviewEnd, lineSteps,
  moveRefs, onMovePreview, onMovePreviewEnd, onMoveClick, onLinePreview, onLinePlay }: {
  md: string;
  onPly?: (ply: number) => void;
  canLinkPly?: (ply: number) => boolean;
  onPlyPreview?: (ply: number, rect: DOMRect) => void;
  onPlyPreviewEnd?: () => void;
  lineSteps?: Map<string, MoveRef[]>;
  moveRefs?: Map<string, MoveRef>;
  onMovePreview?: (ref: MoveRef, rect: DOMRect) => void;
  onMovePreviewEnd?: () => void;
  onMoveClick?: (ref: MoveRef) => void;
  onLinePreview?: (steps: MoveRef[], rect: DOMRect) => void;
  onLinePlay?: (steps: MoveRef[], url: string) => void;
}) {
  const t = useT();
  const inl = (s: string) =>
    inline(s, onPly, canLinkPly, t("show this position"), onPlyPreview, onPlyPreviewEnd,
      { lineSteps, moveRefs, onMovePreview, onMovePreviewEnd, onMoveClick,
        onLinePreview, onLinePlay, lineTitle: t("replay the line — Ctrl/Cmd+click opens Lichess") });
  const lines = md.split("\n");
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (list.length) {
      out.push(<ul key={`l${k}`} className="list-disc pl-5 space-y-1 my-2">
        {list.map((li, i) => <li key={i}>{inl(li.replace(/^[-*]\s+/, ""))}</li>)}
      </ul>);
      list = [];
    }
  };
  lines.forEach((ln, k) => {
    const t2 = ln.trim();
    if (/^[-*]\s+/.test(t2)) { list.push(t2); return; }
    flush(k);
    if (!t2) return;
    if (t2.startsWith("###")) out.push(<h3 key={k} className="font-semibold mt-4 mb-1">{inl(t2.slice(4))}</h3>);
    else if (t2.startsWith("##")) out.push(<h2 key={k} className="text-lg font-bold mt-5 mb-2 text-foreground">{inl(t2.slice(3))}</h2>);
    else if (t2.startsWith("#")) out.push(<h1 key={k} className="text-xl font-bold mt-5 mb-2">{inl(t2.slice(2))}</h1>);
    else out.push(<p key={k} className="my-1.5 leading-relaxed">{inl(t2)}</p>);
  });
  flush(lines.length);
  return <div className="text-sm">{out}</div>;
}

const MD_LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;

export interface InlineOpts {
  lineSteps?: Map<string, MoveRef[]>;
  moveRefs?: Map<string, MoveRef>;
  onMovePreview?: (ref: MoveRef, rect: DOMRect) => void;
  onMovePreviewEnd?: () => void;
  onMoveClick?: (ref: MoveRef) => void;
  onLinePreview?: (steps: MoveRef[], rect: DOMRect) => void;
  onLinePlay?: (steps: MoveRef[], url: string) => void;
  /** tooltip on engine-line links */
  lineTitle?: string;
}

export function inline(s: string, onPly?: (ply: number) => void,
                       canLinkPly?: (ply: number) => boolean,
                       plyTitle?: string,
                       onPlyPreview?: (ply: number, rect: DOMRect) => void,
                       onPlyPreviewEnd?: () => void,
                       opts: InlineOpts = {}): React.ReactNode {
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).filter(Boolean);
  return parts.map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**")) {
      // recurse so ply chips, code and links inside bold still render
      return (
        <strong key={i}>
          {inline(p.slice(2, -2), onPly, canLinkPly, plyTitle, onPlyPreview, onPlyPreviewEnd, opts)}
        </strong>
      );
    }
    if (p.startsWith("`"))
      return <code key={i} className="font-mono bg-muted px-1 rounded text-[13px]">{p.slice(1, -1)}</code>;
    const lm = MD_LINK.exec(p);
    if (lm) {
      const [, label, url] = lm;
      // SAN move token produced by annotateSanMoves
      const ref = opts.moveRefs?.get(url);
      if (ref) {
        return (
          <button key={i} type="button"
                  onClick={() => opts.onMoveClick?.(ref)}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse")
                      opts.onMovePreview?.(ref, e.currentTarget.getBoundingClientRect());
                  }}
                  onPointerLeave={opts.onMovePreviewEnd}
                  title={plyTitle}
                  data-move-kind={ref.kind}
                  className="mx-0.5 inline rounded-sm border-b border-dotted border-primary/70 align-baseline font-medium text-primary hover:bg-primary/10 cursor-help">
            {label}
          </button>
        );
      }
      // only external http(s) targets: never execute javascript:/data: URLs
      if (!/^https?:\/\//i.test(url)) return p;
      const steps = opts.lineSteps?.get(url);
      const hasLine = !!steps?.length;
      return (
        <a key={i} href={url} target="_blank" rel="noopener noreferrer"
           title={hasLine ? opts.lineTitle : undefined}
           onPointerEnter={hasLine ? (e) => {
             if (e.pointerType === "mouse")
               opts.onLinePreview?.(steps!, e.currentTarget.getBoundingClientRect());
           } : undefined}
           onPointerLeave={hasLine ? (opts.onMovePreviewEnd ?? onPlyPreviewEnd) : undefined}
           onClick={hasLine && opts.onLinePlay ? (e) => {
             // plain left click replays the line in place; modified clicks
             // (new tab, download…) keep the native Lichess link
             if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
               e.preventDefault();
               opts.onLinePlay?.(steps!, url);
             }
           } : undefined}
           className="font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
          {label}
        </a>
      );
    }
    return onPly ? <PlyLinked key={i} text={p} onPly={onPly} canLinkPly={canLinkPly} title={plyTitle}
                             onPreview={onPlyPreview} onPreviewEnd={onPlyPreviewEnd} />
      : p;
  });
}

/** plain text run with optional inline "ply N" chips */
function PlyLinked({ text, onPly, canLinkPly, title, onPreview, onPreviewEnd }: {
  text: string; onPly: (ply: number) => void;
  canLinkPly?: (ply: number) => boolean; title?: string;
  onPreview?: (ply: number, rect: DOMRect) => void;
  onPreviewEnd?: () => void;
}) {
  const pieces = splitPlyRefs(text);
  if (pieces.length === 1 && pieces[0].kind === "text") return text;
  return pieces.map((pc, j) => {
    if (pc.kind === "text") return pc.text;
    if (canLinkPly && !canLinkPly(pc.ply)) return pc.label;
    return (
      <button key={j} type="button"
              onClick={() => onPly(pc.ply)}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse")
                  onPreview?.(pc.ply, e.currentTarget.getBoundingClientRect());
              }}
              onPointerLeave={onPreviewEnd}
              title={title}
              className="mx-0.5 inline-flex items-baseline gap-0.5 rounded bg-primary/10 px-1 align-baseline text-[0.95em] font-medium text-primary hover:bg-primary/20 cursor-pointer">
        <Grid3x3 className="size-3 shrink-0 self-center" aria-hidden />
        {pc.label}
      </button>
    );
  });
}
