// @vitest-environment jsdom
// Locks i18n: EN default, FR lookup with fallback to the English literal,
// {placeholders}, registerFr, localStorage mirror, and the per-account pull.
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { ApiModule } from "./helpers/api";

const h = vi.hoisted(() => ({ settings: vi.fn() }));
vi.mock("@/lib/api", async (orig) => {
  const actual = (await orig()) as ApiModule;
  return {
    ...actual,
    api: { ...actual.api, settings: h.settings },
  };
});

import { LangProvider, registerFr, useLang, useLocale, useT } from "../src/lib/i18n.tsx";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = "";
  h.settings.mockReset();
});

const wrapper = ({ children }: { children: ReactNode }) => <LangProvider>{children}</LangProvider>;

describe("i18n", () => {
  test("defaults to English and stays on the literal", () => {
    const { result } = renderHook(() => useT(), { wrapper });
    expect(result.current("games")).toBe("games");
    expect(result.current("unknown key")).toBe("unknown key");
    expect(document.documentElement.lang).toBe("en");
  });

  test("boots FR from localStorage, looks up registered entries, falls back to EN", async () => {
    localStorage.setItem("chessstats.lang", "fr");
    registerFr({ "test new string": "nouvelle chaîne", "hello {name}": "bonjour {name}" });
    const { result } = renderHook(
      () => ({ t: useT(), lang: useLang(), locale: useLocale() }), { wrapper });
    expect(result.current.lang.lang).toBe("fr");
    expect(result.current.locale).toBe("fr-FR");
    expect(result.current.t("games")).toBe("parties");
    expect(result.current.t("test new string")).toBe("nouvelle chaîne");
    expect(result.current.t("untranslated")).toBe("untranslated");
    expect(result.current.t("hello {name}", { name: "Rémy" })).toBe("bonjour Rémy");
    await waitFor(() => expect(document.documentElement.lang).toBe("fr"));
  });

  test("switching language updates lookups and the localStorage mirror", () => {
    const { result } = renderHook(() => ({ t: useT(), lang: useLang() }), { wrapper });
    expect(result.current.t("games")).toBe("games");
    act(() => result.current.lang.setLang("fr"));
    expect(result.current.t("games")).toBe("parties");
    expect(localStorage.getItem("chessstats.lang")).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
    act(() => result.current.lang.setLang("en"));
    expect(result.current.t("games")).toBe("games");
    // invalid language falls back to en rather than breaking
    act(() => result.current.lang.setLang("de" as never));
    expect(result.current.t("games")).toBe("games");
  });

  test("setAccount re-pulls /settings?account=… and applies its language", async () => {
    h.settings.mockResolvedValue({ settings: { language: "fr" } });
    const { result } = renderHook(() => ({ t: useT(), lang: useLang() }), { wrapper });
    act(() => result.current.lang.setAccount("alice"));
    expect(h.settings).toHaveBeenCalledWith("alice");
    await waitFor(() => expect(result.current.t("games")).toBe("parties"));
    expect(localStorage.getItem("chessstats.lang")).toBe("fr");
    // same account again: no duplicate pull
    act(() => result.current.lang.setAccount("alice"));
    expect(h.settings).toHaveBeenCalledTimes(1);
    // another account: pulls with its name
    h.settings.mockResolvedValue({ settings: { language: "en" } });
    act(() => result.current.lang.setAccount("bob"));
    expect(h.settings).toHaveBeenLastCalledWith("bob");
    await waitFor(() => expect(result.current.t("games")).toBe("games"));
  });

  test("offline settings pull keeps the localStorage mirror", async () => {
    localStorage.setItem("chessstats.lang", "fr");
    h.settings.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => ({ t: useT(), lang: useLang() }), { wrapper });
    act(() => result.current.lang.setAccount("alice"));
    await waitFor(() => expect(h.settings).toHaveBeenCalled());
    expect(result.current.t("games")).toBe("parties");
  });

  test("useT outside a provider falls back to the English default context", () => {
    const { result } = renderHook(() => useT());
    expect(result.current("games")).toBe("games");
  });
});
