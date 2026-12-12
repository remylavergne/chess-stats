// Bundle-size guard: the entry chunk — what every first visit downloads —
// must stay under SIZE_BUDGET_KB gzipped. Lazy page chunks (React.lazy)
// load on demand and are deliberately excluded. Run after `npm run build`.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const budgetKb = Number(process.env.SIZE_BUDGET_KB ?? 160);

const html = readFileSync(join(root, "dist", "index.html"), "utf8");
const m = html.match(/<script[^>]+src="\/(assets\/index-[^"]+\.js)"/);
if (!m) {
  console.error("check-size: no entry chunk in dist/index.html — run `npm run build` first");
  process.exit(1);
}
const kb = gzipSync(readFileSync(join(root, "dist", m[1]))).length / 1024;
console.log(`entry ${m[1]}: ${kb.toFixed(1)} KB gzip (budget ${budgetKb} KB)`);
if (kb > budgetKb) {
  console.error(
    `OVER BUDGET by ${(kb - budgetKb).toFixed(1)} KB — the initial download grew; ` +
      "split code or raise SIZE_BUDGET_KB deliberately");
  process.exit(1);
}