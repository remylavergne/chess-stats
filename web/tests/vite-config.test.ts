import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "vite";

const CONFIG = path.resolve(import.meta.dirname, "../vite.config.ts");

async function loadAllowedHosts(): Promise<unknown> {
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    CONFIG,
  );
  if (!loaded) throw new Error("vite.config.ts did not load");
  return loaded.config.server?.allowedHosts;
}

describe("vite dev server allowedHosts", () => {
  afterEach(() => {
    delete process.env.VITE_ALLOWED_HOSTS;
  });

  it("defaults to no extra hosts (no hardcoded hostname)", async () => {
    delete process.env.VITE_ALLOWED_HOSTS;
    expect(await loadAllowedHosts()).toEqual([]);
  });

  it("reads comma-separated extra hosts from VITE_ALLOWED_HOSTS", async () => {
    process.env.VITE_ALLOWED_HOSTS = " a.tailnet.ts.net , b.example ";
    expect(await loadAllowedHosts()).toEqual(["a.tailnet.ts.net", "b.example"]);
  });
});
