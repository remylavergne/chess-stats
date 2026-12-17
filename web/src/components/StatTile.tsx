import type { LucideIcon } from "lucide-react";

/**
 * Canonical stat tile used across the app (Dashboard KPIs, Journey stats,
 * Fair-play levels, Deep analysis, Subject-check dialog). One implementation
 * so every page shows the same card language:
 *   micro-label row (reserved height so values line up across a grid)
 *   → tinted icon circle + bold tabular value
 *   → optional sub-line.
 * `tone` colors the value itself (semantic status); `color` tints the icon.
 * `size="sm"` is the compact variant for the subject-check dialog.
 */
export function StatTile({
  label, value, sub, Icon, color, tone, size = "default",
}: {
  label: string; value: string; sub?: string;
  Icon: LucideIcon; color: string;
  tone?: string;
  size?: "default" | "sm";
}) {
  const compact = size === "sm";
  return (
    <div
      className={`flex h-full flex-col rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10 shadow-clay ${
        compact ? "gap-1 p-2.5" : "gap-2 p-4"
      }`}
    >
      <span
        className={
          compact
            ? "text-[10px] uppercase tracking-wide text-muted-foreground"
            : "flex min-h-[2.5em] items-center text-xs font-semibold uppercase leading-tight tracking-wide text-muted-foreground"
        }
      >
        <span className="min-w-0 break-words">{label}</span>
      </span>
      <div className={`flex items-center ${compact ? "gap-2" : "gap-3"}`}>
        <span
          className={`flex shrink-0 items-center justify-center rounded-full ${
            compact ? "size-6" : "size-8"
          }`}
          style={{
            background: `color-mix(in oklab, ${color} 15%, transparent)`,
            color,
          }}
        >
          <Icon className={compact ? "size-3.5" : "size-4"} strokeWidth={2.25} />
        </span>
        <span
          className={`min-w-0 leading-none tracking-tight tabular-nums ${
            compact ? "text-base font-semibold" : "text-2xl font-bold"
          }`}
          style={tone ? { color: tone } : undefined}
        >
          {value}
        </span>
      </div>
      {sub && (
        <span
          className={
            compact
              ? "text-[10px] leading-tight text-muted-foreground"
              : "text-xs text-muted-foreground"
          }
        >
          {sub}
        </span>
      )}
    </div>
  );
}
