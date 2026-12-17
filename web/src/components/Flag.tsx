import { useLocale } from "@/lib/i18n";

const ISO2 = /^[A-Za-z]{2}$/;

// two-letter codes shipped by flag-icons (4x3 set, v7.9.0): a code outside
// this list and SPECIAL would otherwise render an empty box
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
const SPECIAL: Record<string, { fi?: string; badge?: string;
                                name: Record<string, string> }> = {
  XW: { fi: "gb-wls", name: { en: "Wales", fr: "Pays de Galles" } },
  XG: { badge: "XG", name: { en: "Galicia", fr: "Galice" } },
  XX: { badge: "INT", name: { en: "International", fr: "International" } },
};

/** Localized country name for an ISO 3166-1 alpha-2 code (falls back to the
 * raw code when Intl does not know it). */
export function countryName(code: string, locale: string): string {
  const upper = code.toUpperCase();
  const special = SPECIAL[upper];
  if (special) return special.name[locale] ?? special.name.en ?? upper;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(upper) ?? upper;
  } catch {
    return upper;
  }
}

/** Country flag rendered as a bundled SVG (flag-icons): a plain emoji flag
 * falls back to two letters on Windows, so the SVGs keep every browser on
 * the same picture. Codes with no flag SVG get a tiny text badge; nothing
 * renders when the code is missing. */
export function Flag({ code, className }: {
  code?: string | null; className?: string;
}) {
  const locale = useLocale();
  if (!code || !ISO2.test(code)) return null;
  const upper = code.toUpperCase();
  const title = countryName(upper, locale);
  const special = SPECIAL[upper];
  if (special?.badge) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-[2px] bg-muted px-1 text-[9px] font-semibold leading-none text-muted-foreground ring-1 ring-black/10 ${className ?? "h-3.5"}`}
        title={title} aria-label={title} role="img">
        {special.badge}
      </span>
    );
  }
  if (!special && !SUPPORTED.has(upper)) return null;
  const fi = special?.fi ?? upper.toLowerCase();
  return (
    <span
      className={`fi fi-${fi} inline-block shrink-0 rounded-[2px] ring-1 ring-black/10 ${className ?? "h-3 w-4"}`}
      title={title}
      aria-label={title}
      role="img"
    />
  );
}
