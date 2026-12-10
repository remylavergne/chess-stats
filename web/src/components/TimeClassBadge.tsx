import { type ComponentType } from "react";
import { Calendar, Fire, Hourglass, Lightning, Stopwatch } from "@icon-park/react";
import { Badge } from "@/components/ui/badge";

/** fancy two-tone icons per time class — colour + shape read at a glance */
export const ICONS: Record<string, ComponentType<any>> = {
  ultraBullet: Lightning,
  bullet: Fire,
  blitz: Lightning,
  rapid: Stopwatch,
  classical: Hourglass,
  daily: Calendar,
};

export const FILLS: Record<string, [string, string]> = {
  ultraBullet: ["#f97316", "#fbbf24"],
  bullet: ["#dc2626", "#f97316"],
  blitz: ["#f59e0b", "#fde68a"],
  rapid: ["#2563eb", "#93c5fd"],
  classical: ["#7c3aed", "#c4b5fd"],
  daily: ["#059669", "#6ee7b7"],
};

/** chess.com daily period (seconds) -> largest clean unit: "3 days", "12 hours" */
function humanDuration(secs: number): string {
  const units: [number, string][] = [[86400, "day"], [3600, "hour"], [60, "minute"]];
  for (const [size, name] of units) {
    if (secs >= size && secs % size === 0) {
      const n = secs / size;
      return `${n} ${name}${n > 1 ? "s" : ""}`;
    }
  }
  return `${secs} seconds`;
}

/** "900+10" -> "15+10", "600" -> "10+0"; daily "1/259200" -> "3 days" */
export function tcLabel(tc: string | null): string {
  if (!tc) return "";
  // chess.com daily games carry "moves/period_seconds", e.g. "1/259200" = 1 move per 3 days
  const dm = /^(\d+)\/(\d+)$/.exec(tc);
  if (dm) {
    const period = humanDuration(Number(dm[2]));
    return Number(dm[1]) === 1 ? period : `${dm[1]} moves / ${period}`;
  }
  const [base, inc = "0"] = tc.split("+");
  const secs = Number(base);
  if (!Number.isFinite(secs)) return tc;
  const mins = secs / 60;
  const b = Number.isInteger(mins) ? String(mins) : String(secs);
  return `${b}+${inc}`;
}

/** bare icon for filter chips etc.; null for pseudo-classes like "all" */
export function TimeClassIcon({ timeClass, size = 12 }: { timeClass: string; size?: number }) {
  const Icon = ICONS[timeClass];
  if (!Icon) return null;
  return <Icon theme="two-tone" size={size} fill={FILLS[timeClass] ?? ["#64748b", "#cbd5e1"]} />;
}

export function TimeClassBadge({ timeClass, timeControl, className }: {
  timeClass: string;
  timeControl: string | null;
  className?: string;
}) {
  const Icon = ICONS[timeClass] ?? Hourglass;
  const fill = FILLS[timeClass] ?? ["#64748b", "#cbd5e1"];
  return (
    <Badge variant="secondary" className={className}
           title={`${timeClass}${timeControl ? " · " + tcLabel(timeControl) : ""}`}>
      <Icon theme="two-tone" size="12" fill={fill} />
      {timeClass} {tcLabel(timeControl)}
    </Badge>
  );
}
