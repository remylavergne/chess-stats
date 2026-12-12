/**
 * Date-formatting helpers.
 *
 * The app renders dates in European order (DD/MM/YYYY) regardless of the
 * interface language — a user decision (2026-12-12). Month-name formats
 * (e.g. "May 29, 2026") keep following the UI language and are NOT handled
 * here; those are the `toLocaleDateString` calls with a `month:` option.
 */

/** Render `d` as DD/MM/YYYY (day-first, zero-padded), independent of locale. */
export function formatDate(d: Date | string | number): string {
  const dt = d instanceof Date ? d : new Date(d);
  const day = String(dt.getDate()).padStart(2, "0");
  const month = String(dt.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${dt.getFullYear()}`;
}

/**
 * Render `d` as "DD/MM/YYYY, <time>": the date part is day-first
 * ({@link formatDate}); the time keeps the interface locale's default
 * format, so only the date ordering changes versus `toLocaleString`.
 */
export function formatDateTime(d: Date | string | number, locale: string): string {
  const dt = d instanceof Date ? d : new Date(d);
  return `${formatDate(dt)}, ${dt.toLocaleTimeString(locale)}`;
}