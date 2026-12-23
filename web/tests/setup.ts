import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// RTL auto-cleanup relies on a global afterEach; vitest runs without globals.
afterEach(() => {
  cleanup();
  // jsdom only: node env has no localStorage (and Node's experimental global
  // warns when touched)
  if (typeof window !== "undefined") localStorage.clear();
});
