import { useLocale } from "@/lib/i18n";
import { countryName, flagBadge, flagFi } from "@/lib/flags";

export { countryName };

/** Country flag rendered as a bundled SVG (flag-icons): a plain emoji flag
 * falls back to two letters on Windows, so the SVGs keep every browser on
 * the same picture. Codes with no flag SVG get a tiny text badge; nothing
 * renders when the code is missing. */
export function Flag({ code, className }: {
  code?: string | null; className?: string;
}) {
  const locale = useLocale();
  const badge = flagBadge(code);
  if (badge) {
    const title = countryName(code!, locale);
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-[2px] bg-muted px-1 text-[9px] font-semibold leading-none text-muted-foreground ring-1 ring-black/10 ${className ?? "h-3.5"}`}
        title={title} aria-label={title} role="img">
        {badge}
      </span>
    );
  }
  const fi = flagFi(code);
  if (!fi) return null;
  const title = countryName(code!, locale);
  return (
    <span
      className={`fi fi-${fi} inline-block shrink-0 rounded-[2px] ring-1 ring-black/10 ${className ?? "h-3 w-4"}`}
      title={title}
      aria-label={title}
      role="img"
    />
  );
}

/** The bundled flag SVG as a URL (the flag-icons CSS background-image data
 * URL, read off a probe element) — for canvas drawing (the share card PNG).
 * Null when the code has no flag SVG. */
export function flagImageSrc(code?: string | null): string | null {
  const fi = flagFi(code);
  if (!fi || typeof document === "undefined") return null;
  const probe = document.createElement("span");
  probe.className = `fi fi-${fi}`;
  probe.style.cssText = "position:fixed;left:-9999px;top:0;width:16px;height:12px";
  document.body.appendChild(probe);
  const bg = getComputedStyle(probe).backgroundImage.trim();
  probe.remove();
  if (!bg.startsWith("url(")) return null;
  let src = bg.slice(4, -1).trim();
  if ((src.startsWith('"') && src.endsWith('"'))
    || (src.startsWith("'") && src.endsWith("'"))) src = src.slice(1, -1);
  return src || null;
}
