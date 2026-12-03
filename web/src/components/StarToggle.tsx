import { Star } from "@icon-park/react";

/** Shared star glyph: filled amber when on, currentColor outline when off. */
export function StarIcon({ on, size = 15 }: { on: boolean; size?: number }) {
  return <Star theme={on ? "filled" : "outline"} size={size}
               fill={on ? "#f59e0b" : "currentColor"} />;
}
