// Run: npm test (vitest)
// Locks the country-flag code resolution shared by the Flag component (cards,
// game page, opponents) and the share card PNG: ISO 3166-1 alpha-2 codes map
// to flag-icons classes, the chess.com specials to their real flag or text
// badge, and junk/unknown codes to nothing (no empty box, no broken image).
import { test } from "vitest";
import assert from "node:assert/strict";
import { countryName, flagBadge, flagFi } from "../src/lib/flags.ts";

test("valid ISO-2 codes resolve to lowercase flag-icons classes", () => {
  assert.equal(flagFi("be"), "be");
  assert.equal(flagFi("FR"), "fr");
  assert.equal(flagFi("us"), "us");
  assert.equal(flagBadge("BE"), null);
});

test("chess.com specials: Wales has a flag SVG, XG/XX are text badges", () => {
  assert.equal(flagFi("XW"), "gb-wls");
  assert.equal(flagBadge("XW"), null);
  assert.equal(flagFi("XG"), null);
  assert.equal(flagBadge("XG"), "XG");
  assert.equal(flagFi("XX"), null);
  assert.equal(flagBadge("XX"), "INT");
});

test("missing, malformed and unsupported codes render nothing", () => {
  for (const code of [null, undefined, "", "FRA", "zz", "e2", "12"]) {
    assert.equal(flagFi(code), null, String(code));
    assert.equal(flagBadge(code), null, String(code));
  }
});

test("country names resolve in the UI locale (specials included)", () => {
  assert.equal(countryName("BE", "en"), "Belgium");
  assert.equal(countryName("be", "en"), "Belgium");
  assert.equal(countryName("XW", "fr"), "Pays de Galles");
  assert.equal(countryName("XG", "en"), "Galicia");
  assert.equal(countryName("XX", "en"), "International");
});

test("regional locale tags resolve specials by their base language", () => {
  // Flag calls countryName with useLocale() = "fr-FR" / "en-US"
  assert.equal(countryName("XW", "fr-FR"), "Pays de Galles");
  assert.equal(countryName("XG", "en-US"), "Galicia");
  assert.equal(countryName("XX", "fr-FR"), "International");
});

test("XG badge is named Galice in French (bare and regional locale)", () => {
  assert.equal(flagBadge("XG"), "XG");
  assert.equal(countryName("XG", "fr"), "Galice");
  assert.equal(countryName("XG", "fr-FR"), "Galice");
});
