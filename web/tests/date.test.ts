// Locks the date formatting rule (user, 2026-12-12): dates render DD/MM/YYYY
// regardless of UI language; only the time part follows the locale.
import { expect, test } from "vitest";
import { formatDate, formatDateTime } from "../src/lib/date.ts";

test("formatDate renders day-first zero-padded, independent of TZ locale", () => {
  expect(formatDate(new Date(2026, 4, 29))).toBe("29/05/2026");
  expect(formatDate(new Date(2026, 0, 3))).toBe("03/01/2026");
  expect(formatDate(new Date(2026, 11, 31))).toBe("31/12/2026");
});

test("formatDate accepts timestamps and date strings", () => {
  const d = new Date(2026, 4, 29, 12);
  expect(formatDate(d.getTime())).toBe("29/05/2026");
  expect(formatDate(d.toISOString())).toBe("29/05/2026");
});

test("formatDateTime keeps DD/MM/YYYY then the locale time", () => {
  const d = new Date(2026, 4, 29, 14, 5, 9);
  expect(formatDateTime(d, "fr-FR")).toBe(
    `29/05/2026, ${d.toLocaleTimeString("fr-FR")}`);
  expect(formatDateTime(d, "en-US")).toBe(
    `29/05/2026, ${d.toLocaleTimeString("en-US")}`);
  expect(formatDateTime(d, "fr-FR").startsWith("29/05/2026, ")).toBe(true);
});
