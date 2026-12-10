import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";

/** one filter group rendered as a single segmented pill control — the app's
    standard for mutually-exclusive pickers (games toolbar, dashboard windows,
    nav). Style must stay identical to the games-list toolbar. The active pill
    slides between options instead of jumping. */
export type SegOpt = {
  v: string; label: string; icon?: ReactNode; title?: string; badge?: number;
  badgeTitle?: string;
};

type Pill = { x: number; y: number; w: number; h: number };

export function Segmented({ label, value, onChange, options }: {
  label?: string; value: string; onChange: (v: string) => void; options: SegOpt[];
}) {
  const t = useT();
  const boxRef = useRef<HTMLSpanElement>(null);
  const btnRefs = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState<Pill | null>(null);
  const [slid, setSlid] = useState(false);

  const measure = useCallback(() => {
    const box = boxRef.current;
    const btn = btnRefs.current.get(value);
    if (!box || !btn) { setPill(null); return; }
    const b = box.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    // hidden subtree (display:none ancestor): no pill rather than one at (0,0).
    // left-0/top-0 anchor to the padding box, so subtract the border (clientLeft/Top).
    const next = r.width > 0
      ? { x: r.left - b.left - box.clientLeft, y: r.top - b.top - box.clientTop, w: r.width, h: r.height } : null;
    setPill((p) => (p && next && p.x === next.x && p.y === next.y && p.w === next.w && p.h === next.h)
      ? p : next);
  }, [value]);

  useLayoutEffect(() => { measure(); }, [measure, options]);

  // re-measure on any layout shift: language switch, font load, badge counts, wrapping
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(box);
    for (const el of btnRefs.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [measure, options]);

  // enable the slide transition only once the pill is first placed, so it never
  // flies in from (0,0) on mount
  useLayoutEffect(() => {
    if (pill && !slid) setSlid(true);
  }, [pill, slid]);

  return (
    <span className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-1.5" role="group" aria-label={label}>
      {label && (
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      )}
      <span ref={boxRef}
            className="relative inline-flex flex-wrap items-center justify-center gap-x-0.5 rounded-lg border bg-muted/50 p-0.5">
        {pill && (
          <span aria-hidden
                className={`pointer-events-none absolute left-0 top-0 rounded-[7px] bg-background shadow-sm ${
                  slid ? "transition-[transform,width,height] duration-200 ease-out motion-reduce:transition-none" : ""}`}
                style={{ transform: `translate3d(${pill.x}px, ${pill.y}px, 0)`, width: pill.w, height: pill.h }} />
        )}
        {options.map((o) => (
          <button key={o.v} title={o.title ?? o.label}
                  ref={(el) => { if (el) btnRefs.current.set(o.v, el); else btnRefs.current.delete(o.v); }}
                  onClick={() => onChange(o.v)}
                  aria-pressed={value === o.v}
                  className={`relative flex h-8 sm:h-6 items-center gap-1 rounded-[7px] px-2 text-xs transition-colors cursor-pointer ${
                    value === o.v
                      ? "text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"}`}>
            {o.icon}{o.label}
            {o.badge != null && o.badge > 0 && value !== o.v && (
              <span className="rounded-full bg-emerald-600 text-white text-[10px] leading-none px-1.5 py-0.5"
                    title={o.badgeTitle ?? t("{count} scheduled", { count: o.badge })}>{o.badge}</span>
            )}
          </button>
        ))}
      </span>
    </span>
  );
}

/** multi-select soft chips (dashboard skill axes): on = tinted primary pill,
    off = muted; matches the tinted chips on the redesigned game cards. */
export function ToggleSet({ label, values, onChange, options }: {
  label?: string; values: string[]; onChange: (v: string[]) => void; options: SegOpt[];
}) {
  return (
    <span className="flex items-center gap-1.5 flex-wrap" role="group" aria-label={label}>
      {label && (
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      )}
      {options.map((o) => {
        const on = values.includes(o.v);
        return (
          <button key={o.v} title={o.title ?? o.label} onClick={() => onChange(
                    on ? values.filter((v) => v !== o.v) : [...values, o.v])}
                  aria-pressed={on}
                  className="rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    background: on ? "color-mix(in oklab, var(--primary) 14%, transparent)" : "var(--muted)",
                    color: on ? "var(--foreground)" : "var(--muted-foreground)",
                  }}>
            {o.label}
          </button>
        );
      })}
    </span>
  );
}
