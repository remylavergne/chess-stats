import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type ReactNode,
} from "react";
import { api, type Lang } from "@/lib/api";

/**
 * Minimal i18n: one FR/EN interface+coach language (the `language` setting).
 * `t("english literal")` looks the literal up in FR and falls back to the
 * literal itself, so an untranslated string degrades to English instead of
 * breaking, and `t("…")` greps straight back to its call sites. Generated
 * coach prose is NOT run through t() — the server writes it in the same
 * language (see llm_config / coach.py).
 */

const LS_KEY = "chessstats.lang";

// FR dictionary, keyed by the exact English literal used in t("…").
// Interpolation keys use {placeholders} substituted after lookup. Shared
// (nav, chrome, verbs) entries live here; each page registers its own block
// from its own module with registerFr so translations stay next to the call
// sites and files never collide. Same key registered twice: last wins, so
// page blocks reuse the shared glossary wording below verbatim.
const FR: Record<string, string> = {
  // nav + shell
  games: "parties",
  dashboard: "tableau de bord",
  patterns: "habitudes",
  openings: "ouvertures",
  drills: "entraînements",
  coach: "coach",
  settings: "réglages",
  stats: "stats",
  "⚙": "⚙",
  // shared glossary — reuse these exact words in page blocks
  cancel: "annuler",
  back: "retour",
  close: "fermer",
  save: "enregistrer",
  apply: "appliquer",
  copy: "copier",
  copied: "copié",
  clear: "effacer",
  "loading…": "chargement…",
  analyze: "analyser",
  refresh: "actualiser",
  sync: "synchroniser",
  regenerate: "régénérer",
  "how to read this": "comment lire ceci",
  "switch account": "changer de compte",
};

/** merge page-local FR entries (called at page-module top level). */
export function registerFr(dict: Record<string, string>): void {
  Object.assign(FR, dict);
}

function lookup(lang: Lang, en: string,
                vars?: Record<string, string | number>): string {
  let s = lang === "fr" ? (FR[en] ?? en) : en;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  }
  return s;
}

interface LangCtxValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  setAccount: (a: string | null) => void;
}

const LangCtx = createContext<LangCtxValue>({ lang: "en", setLang: () => {}, setAccount: () => {} });

/** Wraps the app; must sit above anything calling useT/useLang. The language
 * comes from GET /settings (source of truth, works before login) mirrored to
 * localStorage so the next load never flashes the wrong language. The UI
 * language is the SIGNED-IN ACCOUNT's effective language: App calls
 * setAccount on every switch, which re-pulls /settings?account=… . */
export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(
    () => (localStorage.getItem(LS_KEY) === "fr" ? "fr" : "en"));
  const accountRef = useRef<string | null>(null);

  const apply = useCallback((l: Lang) => {
    const v: Lang = l === "fr" ? "fr" : "en";
    localStorage.setItem(LS_KEY, v);
    setLangState(v);
  }, []);

  const pull = useCallback(() => {
    api.settings(accountRef.current ?? undefined)
      .then((r) => apply(r.settings.language))
      .catch(() => {});          // offline: keep the localStorage mirror
  }, [apply]);

  const setAccount = useCallback((a: string | null) => {
    if (a === accountRef.current) return;
    accountRef.current = a;
    pull();
  }, [pull]);

  // first pull comes from App's effect calling setAccount(user) (the
  // signed-in handle, or null on the login screen) — no bare mount pull:
  // it would race that and clobber a per-account language with the global one.

  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  return <LangCtx.Provider value={{ lang, setLang: apply, setAccount }}>{children}</LangCtx.Provider>;
}

export function useLang(): LangCtxValue {
  return useContext(LangCtx);
}

/** t(en) → the French string when lang=fr, else en; t(en, vars) substitutes
 * {name} placeholders in either language. */
export function useT() {
  const { lang } = useLang();
  return useCallback(
    (en: string, vars?: Record<string, string | number>) => lookup(lang, en, vars),
    [lang]);
}

/** BCP-47 tag for Intl / toLocaleString calls: dates render month and day
 * names in the interface language. */
export function useLocale(): string {
  return useLang().lang === "fr" ? "fr-FR" : "en-US";
}
