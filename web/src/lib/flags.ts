/** Country-flag code logic shared by the Flag component and the share card
 * PNG (canvas cannot render CSS: it needs the flag SVG per code).
 *
 * Codes are ISO 3166-1 alpha-2 as shipped by the sites (chess.com country URL
 * / lichess profile.flag). flag-icons ships the 4x3 SVGs; a code outside its
 * set would render an empty box, so the supported list is explicit. */

export const ISO2 = /^[A-Za-z]{2}$/;

// two-letter codes shipped by flag-icons (4x3 set, v7.9.0)
const SUPPORTED = new Set(
  ("ADAEAFAGAIALAMAOAQARASATAUAWAXAZBABBBDBEBFBGBHBIBJBLBMBNBOBQBRBSBTBVBWBYBZCACCCDCFCGCHCICK" +
   "CLCMCNCOCPCRCUCVCWCXCYCZDEDGDJDKDMDODZECEEEGEHERESETEUFIFJFKFMFOFRGAGBGDGEGFGGGHGIGLGMGNGP" +
   "GQGRGSGTGUGWGYHKHMHNHRHTHUICIDIEILIMINIOIQIRISITJEJMJOJPKEKGKHKIKMKNKPKRKWKYKZLALBLCLILKLR" +
   "LSLTLULVLVLYMAMCMDMEMFMGMHMKMLMMMNMOMPMQMRMSMTMUMVMWMXMYMZNANCNENFNGNINLNONPNRNUNZOMPAPCPEPF" +
   "PGPHPKPLPMPNPRPSPTPWPYQARERORSRURWSASBSCSDSESGSHSISJSKSLSMSNSOSRSSSTSVSXSYSZTCTDTFTGTHTJTK" +
   "TLTMTNTOTRTTTVTWTZUAUGUMUNUSUYUZVAVCVEVGVIVNVUWFWSXKXXYEYTZAZMZW")
    .match(/.{2}/g) ?? []);

// codes with no ISO-2 flag of their own: chess.com uses XW for Wales
// (flag-icons ships gb-wls), XG for Galicia and XX for International
export const SPECIAL: Record<string, { fi?: string; badge?: string;
                                        name: Record<string, string> }> = {
  XW: { fi: "gb-wls", name: { en: "Wales", fr: "Pays de Galles" } },
  XG: { badge: "XG", name: { en: "Galicia", fr: "Galice" } },
  XX: { badge: "INT", name: { en: "International", fr: "International" } },
};

/** The flag-icons class suffix for a country code ("be", "gb-wls") or null
 * when the code has no flag SVG (missing, invalid, or a text badge). */
export function flagFi(code?: string | null): string | null {
  if (!code || !ISO2.test(code)) return null;
  const upper = code.toUpperCase();
  const special = SPECIAL[upper];
  if (special) return special.fi ?? null;
  return SUPPORTED.has(upper) ? upper.toLowerCase() : null;
}

/** The text badge for codes with no flag SVG ("XG", "INT") — null otherwise. */
export function flagBadge(code?: string | null): string | null {
  if (!code || !ISO2.test(code)) return null;
  return SPECIAL[code.toUpperCase()]?.badge ?? null;
}

/** Localized country name for an ISO 3166-1 alpha-2 code (falls back to the
 * raw code when Intl does not know it). */
export function countryName(code: string, locale: string): string {
  const upper = code.toUpperCase();
  const special = SPECIAL[upper];
  // callers pass BCP-47 tags ("fr-FR" from useLocale); the specials are
  // keyed by bare language ("fr", "en")
  if (special) return special.name[locale] ?? special.name[locale.split("-")[0]] ?? special.name.en ?? upper;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(upper) ?? upper;
  } catch {
    return upper;
  }
}
