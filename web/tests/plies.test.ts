// Run: npm test (vitest)
// Locks the coach-prose ply tokenizer: "ply 19" / "ply24" / "plies 41, 63 and
// 83" become clickable chips while ordinary words stay plain text.
import { test } from "vitest";
import assert from "node:assert/strict";
import { splitPlyRefs } from "../src/lib/plies.ts";

const chips = (s: string) =>
  splitPlyRefs(s).filter((p) => p.kind === "ply").map((p) => `${p.ply}:${p.label}`);

test("single reference with and without space, any case", () => {
  assert.deepEqual(chips("At ply 19, d4 gave up about 12% win chance"), ["19:ply 19"]);
  assert.deepEqual(chips("At ply41, b6 gave up 19.4%"), ["41:ply41"]);
  assert.deepEqual(chips("Ply25 was the blunder"), ["25:Ply25"]);
});

test("numbered moves keep the surrounding text intact", () => {
  const parts = splitPlyRefs("At ply 19, d4 was a mistake.");
  assert.deepEqual(parts, [
    { kind: "text", text: "At " },
    { kind: "ply", ply: 19, label: "ply 19" },
    { kind: "text", text: ", d4 was a mistake." },
  ]);
});

test("list form 'plies 41, 63 and 83' yields one chip per number, separators kept", () => {
  const parts = splitPlyRefs("game the engine wanted at plies 41, 63 and 83 today");
  assert.deepEqual(parts.filter((p) => p.kind === "ply"), [
    { kind: "ply", ply: 41, label: "41" },
    { kind: "ply", ply: 63, label: "63" },
    { kind: "ply", ply: 83, label: "83" },
  ]);
  assert.equal(parts.map((p) => p.kind === "text" ? p.text : "§").join(""),
    "game the engine wanted at plies §, § and § today");
});

test("lists with 'et' and oxford comma", () => {
  assert.deepEqual(chips("plies 41, 63, and 83"), ["41:41", "63:63", "83:83"]);
  assert.deepEqual(chips("plies 41 et 63"), ["41:41", "63:63"]);
});

test("two separate references separated by words stay separate", () => {
  assert.deepEqual(chips("Use the ply 50 and ply 80 positions"), ["50:ply 50", "80:ply 80"]);
});

test("ranges 'ply 5–6' and 'ply 5-6' yield one chip per ply, dash kept as text", () => {
  assert.deepEqual(chips("dès ply 5–6 (Qxd1+ Kxd1)"), ["5:5", "6:6"]);
  const parts = splitPlyRefs("ply 5-6");
  assert.equal(parts.map((p) => p.kind === "text" ? p.text : "§").join(""), "ply §-§");
  assert.deepEqual(chips("PLY 12 – 14 then ply 20"), ["12:12", "14:14", "20:ply 20"]);
});

test("words containing 'ply' are not matched", () => {
  assert.deepEqual(splitPlyRefs("supply 5 apply 3 reply 7 plywood"), [
    { kind: "text", text: "supply 5 apply 3 reply 7 plywood" },
  ]);
});

test("text without references comes back as one text piece", () => {
  assert.deepEqual(splitPlyRefs("no moves here"), [{ kind: "text", text: "no moves here" }]);
});
