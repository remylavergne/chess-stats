// @vitest-environment jsdom
// Locks usePersistentState: localStorage round-trip, corrupt JSON fallback,
// and quota errors never breaking the UI.
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { usePersistentState } from "../src/lib/store.ts";

test("boots from localStorage and persists updates under its key", () => {
  localStorage.setItem("chessstats.games.seen", JSON.stringify(["filters", 2]));
  const { result } = renderHook(() =>
    usePersistentState<unknown>("chessstats.games.seen", []));
  expect(result.current[0]).toEqual(["filters", 2]);
  act(() => result.current[1](["x"]));
  expect(JSON.parse(localStorage.getItem("chessstats.games.seen")!)).toEqual(["x"]);
});

test("falls back to the initial value when the stored JSON is corrupt", () => {
  localStorage.setItem("chessstats.broken", "{not json");
  const { result } = renderHook(() =>
    usePersistentState("chessstats.broken", { initial: true }));
  expect(result.current[0]).toEqual({ initial: true });
});

test("missing key uses the initial value and writes it on mount", () => {
  const { result } = renderHook(() => usePersistentState("chessstats.fresh", 7));
  expect(result.current[0]).toBe(7);
  expect(localStorage.getItem("chessstats.fresh")).toBe("7");
});

test("localStorage write failure (quota/private mode) is swallowed", () => {
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  const { result } = renderHook(() => usePersistentState("chessstats.q", 1));
  expect(result.current[0]).toBe(1);
  expect(() => act(() => result.current[1](2))).not.toThrow();
  expect(result.current[0]).toBe(2);
  spy.mockRestore();
});
