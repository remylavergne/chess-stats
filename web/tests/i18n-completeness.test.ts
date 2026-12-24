// Static i18n coverage: every literal t("…") call must have a French
// translation in the base dictionary or a registerFr({…}) block, and every
// {placeholder} used by a call must be supplied (and present in the FR
// string). Catches the "forgot to register the new string" regression that
// only shows up in French, never in the English-default tests.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const SRC_DIR = join(import.meta.dirname, "..", "src");

interface LiteralCall {
  key: string;
  file: string;
  varsKeys: string[] | null;
  hasSpread: boolean;
}

interface FrEntry {
  key: string;
  value: string;
  file: string;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Remove block and line comments without eating `//` in URL strings. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(?<!:)\/\/[^\n]*/g, "");
}

function decodeJsString(raw: string): string {
  return raw
    .replace(/\\(['"`\\])/g, "$1")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** Advance past a quoted string starting at s[i] (which is the quote). */
function skipString(s: string, i: number): number {
  const q = s[i];
  i++;
  while (i < s.length) {
    if (s[i] === "\\") { i += 2; continue; }
    if (s[i] === q) return i + 1;
    i++;
  }
  return i;
}

/** Index of the brace/paren matching the one at s[open]. */
function matchDelimiter(s: string, open: number, opening = "{", closing = "}"): number {
  let depth = 0;
  let i = open;
  while (i < s.length) {
    const c = s[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(s, i); continue; }
    if (c === "/" && s[i + 1] === "/") { while (i < s.length && s[i] !== "\n") i++; continue; }
    if (c === "/" && s[i + 1] === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === opening) depth++;
    else if (c === closing) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return s.length - 1;
}

function skipWsAndComments(s: string, i: number): number {
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s[i] === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (s[i] === "/" && s[i + 1] === "*") {
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

/** Parse the top-level entries of an object literal body (with braces). */
function parseObjectEntries(body: string): { key: string; value: string | null }[] {
  const inner = body.slice(1, -1);
  const entries: { key: string; value: string | null }[] = [];
  let i = 0;
  while (i < inner.length) {
    i = skipWsAndComments(inner, i);
    if (i >= inner.length) break;
    if (inner[i] === ",") { i++; continue; }
    if (inner.startsWith("...", i)) {
      // spread — skip to the next top-level comma
      i += 3;
      while (i < inner.length && inner[i] !== ",") {
        if (inner[i] === '"' || inner[i] === "'" || inner[i] === "`") { i = skipString(inner, i); continue; }
        i++;
      }
      entries.push({ key: "", value: null });
      continue;
    }
    let key: string;
    if (inner[i] === '"' || inner[i] === "'" || inner[i] === "`") {
      const end = skipString(inner, i);
      key = decodeJsString(inner.slice(i + 1, end - 1));
      i = end;
    } else {
      const start = i;
      while (i < inner.length && /[A-Za-z0-9_$]/.test(inner[i])) i++;
      key = inner.slice(start, i);
    }
    i = skipWsAndComments(inner, i);
    if (inner[i] !== ":") {
      // shorthand / method: capture identifier key, skip value
      entries.push({ key, value: key });
      while (i < inner.length && inner[i] !== ",") {
        if (inner[i] === '"' || inner[i] === "'" || inner[i] === "`") { i = skipString(inner, i); continue; }
        if (inner[i] === "{" || inner[i] === "(" || inner[i] === "[") {
          const close = inner[i] === "{" ? "}" : inner[i] === "(" ? ")" : "]";
          i = matchDelimiter(inner, i, inner[i], close) + 1;
          continue;
        }
        i++;
      }
      continue;
    }
    i++;
    i = skipWsAndComments(inner, i);
    let value: string | null;
    if (inner[i] === '"' || inner[i] === "'") {
      const end = skipString(inner, i);
      value = decodeJsString(inner.slice(i + 1, end - 1));
      i = end;
    } else if (inner[i] === "`") {
      const end = skipString(inner, i);
      value = decodeJsString(inner.slice(i + 1, end - 1));
      i = end;
    } else {
      // non-literal expression: mark as null
      value = null;
      let depth = 0;
      while (i < inner.length) {
        const c = inner[i];
        if (c === '"' || c === "'" || c === "`") { i = skipString(inner, i); continue; }
        if (c === "{" || c === "(" || c === "[") depth++;
        if (c === "}" || c === ")" || c === "]") depth--;
        if (c === "," && depth === 0) break;
        i++;
      }
    }
    entries.push({ key, value });
    i = skipWsAndComments(inner, i);
    if (inner[i] === ",") i++;
  }
  return entries;
}

/** Keys of an object-literal vars argument ({ n, count: x }). */
function parseVarsKeys(arg: string): { keys: string[]; hasSpread: boolean } | null {
  const s = arg.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  let keys: string[] = [];
  let hasSpread = false;
  for (const { key, value } of parseObjectEntries(s)) {
    if (value === null && key === "") hasSpread = true;
    else if (key) keys.push(key);
  }
  return { keys, hasSpread };
}

/** Split top-level call args (comma-aware, string-aware). */
function splitArgs(argList: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < argList.length) {
    const c = argList[i];
    if (c === '"' || c === "'" || c === "`") { i = skipString(argList, i); continue; }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      args.push(argList.slice(start, i));
      start = i + 1;
    }
    i++;
  }
  args.push(argList.slice(start));
  return args.map((a) => a.trim()).filter(Boolean);
}

function firstStringLiteral(arg: string): string | null {
  const s = arg.trim();
  if (s[0] === '"' || s[0] === "'") {
    const end = skipString(s, 0);
    if (end === s.length) return decodeJsString(s.slice(1, -1));
    return null;
  }
  if (s[0] === "`") {
    const end = skipString(s, 0);
    if (end !== s.length) return null;
    const body = s.slice(1, -1);
    if (body.includes("${")) return null;
    return decodeJsString(body);
  }
  return null;
}

const files = sourceFiles(SRC_DIR);
const entries = new Map<string, FrEntry>();
const conflicts: { key: string; first: FrEntry; again: FrEntry }[] = [];

function addEntry(entry: FrEntry) {
  const prev = entries.get(entry.key);
  if (prev && prev.value !== entry.value) {
    conflicts.push({ key: entry.key, first: prev, again: entry });
  }
  if (!prev) entries.set(entry.key, entry);
}

const calls: LiteralCall[] = [];

for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const rel = file.replace(SRC_DIR + "/", "src/");

  if (file.endsWith("lib/i18n.tsx")) {
    const marker = "const FR: Record<string, string> =";
    const idx = raw.indexOf(marker);
    if (idx >= 0) {
      const open = raw.indexOf("{", idx);
      const body = raw.slice(open, matchDelimiter(raw, open) + 1);
      for (const e of parseObjectEntries(body)) {
        if (e.value != null) addEntry({ key: e.key, value: e.value, file: rel });
      }
    }
  }

  for (let idx = raw.indexOf("registerFr(", 0); idx !== -1; idx = raw.indexOf("registerFr(", idx + 11)) {
    let i = skipWsAndComments(raw, idx + "registerFr(".length);
    if (raw[i] !== "{") continue;
    const end = matchDelimiter(raw, i);
    const body = raw.slice(i, end + 1);
    for (const e of parseObjectEntries(body)) {
      if (e.value == null) addEntry({ key: e.key, value: "<non-literal>", file: rel });
      else addEntry({ key: e.key, value: e.value, file: rel });
    }
  }

  const code = stripComments(raw);
  const re = /(?<![\w.$])t\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const open = code.indexOf("(", m.index + m[0].lastIndexOf("t"));
    const close = matchDelimiter(code, open, "(", ")");
    const args = splitArgs(code.slice(open + 1, close));
    if (args.length === 0) continue;
    const key = firstStringLiteral(args[0]);
    if (key == null) continue;
    let varsKeys: string[] | null = null;
    let hasSpread = false;
    if (args.length >= 2) {
      const vars = parseVarsKeys(args[1]);
      if (vars) { varsKeys = vars.keys; hasSpread = vars.hasSpread; }
    }
    calls.push({ key, file: rel, varsKeys, hasSpread });
  }
}

function placeholders(s: string): string[] {
  return [...new Set([...s.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]))];
}

describe("i18n completeness", () => {
  test("scanner sees the app strings (sanity)", () => {
    // guards against a broken glob / regex silently passing everything
    expect(files.length).toBeGreaterThan(40);
    expect(entries.size).toBeGreaterThan(900);
    expect(calls.length).toBeGreaterThan(900);
  });

  test("every literal t() key has a French translation", () => {
    const missing = new Map<string, Set<string>>();
    for (const call of calls) {
      if (!entries.has(call.key)) {
        if (!missing.has(call.key)) missing.set(call.key, new Set());
        missing.get(call.key)!.add(call.file);
      }
    }
    const report = [...missing].map(([k, fs]) => `${JSON.stringify(k)} (${[...fs].join(", ")})`);
    expect(report).toEqual([]);
  });

  test("every registered French value is a non-empty string", () => {
    const bad = [...entries.values()]
      .filter((e) => !e.value || e.value.includes("<non-literal>"))
      .map((e) => `${e.key} in ${e.file} -> ${JSON.stringify(e.value)}`);
    expect(bad).toEqual([]);
  });

  test("no conflicting FR values registered for the same English key", () => {
    // registerFr is last-wins: two modules claiming one English literal with
    // different French makes the translation depend on import order.
    const report = conflicts.map(
      (c) => `${JSON.stringify(c.key)}: ${c.first.file}=${JSON.stringify(c.first.value)}` +
        ` vs ${c.again.file}=${JSON.stringify(c.again.value)}`);
    expect(report).toEqual([]);
  });

  test("t() placeholders are supplied at the call site and covered by the FR string", () => {
    const problems: string[] = [];
    for (const call of calls) {
      const fr = entries.get(call.key)?.value ?? call.key;
      const needed = new Set([...placeholders(call.key), ...placeholders(fr)]);
      if (call.hasSpread) continue; // dynamic vars unknown statically
      const supplied = new Set(call.varsKeys ?? []);
      const absent = [...needed].filter((p) => !supplied.has(p));
      if (absent.length > 0) {
        problems.push(
          `${call.file}: t(${JSON.stringify(call.key)}) needs {${absent.join("}, {")}}` +
          ` but call supplies ${call.varsKeys === null ? "no vars" : `{${call.varsKeys.join(", ")}}`}` +
          ` (FR: ${JSON.stringify(fr)})`);
      }
    }
    expect(problems).toEqual([]);
  });
});
