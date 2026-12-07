import { type ReactNode } from "react";
import { useT } from "@/lib/i18n";

/** one filter group rendered as a single segmented pill control — the app's
    standard for mutually-exclusive pickers (games toolbar, dashboard windows,
    nav). Style must stay identical to the games-list toolbar. */
export type SegOpt = {
  v: string; label: string; icon?: ReactNode; title?: string; badge?: number;
  badgeTitle?: string;
};

export function Segmented({ label, value, onChange, options }: {
  label?: string; value: string; onChange: (v: string) => void; options: SegOpt[];
}) {
  const t = useT();
  return (
    <span className="flex items-center gap-1.5" role="group" aria-label={label}>
      {label && (
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      )}
      <span className="inline-flex flex-wrap items-center justify-center gap-x-0.5 rounded-lg border bg-muted/50 p-0.5">
        {options.map((o) => (
          <button key={o.v} title={o.title ?? o.label} onClick={() => onChange(o.v)}
                  aria-pressed={value === o.v}
                  className={`flex h-8 sm:h-6 items-center gap-1 rounded-[7px] px-2 text-xs transition-colors cursor-pointer ${
                    value === o.v
                      ? "bg-background text-foreground font-medium shadow-sm"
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
