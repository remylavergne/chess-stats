/** A piece of coach prose: plain text or a clickable "ply N" reference. */
export type PlyPiece =
  | { kind: "text"; text: string }
  | { kind: "ply"; ply: number; label: string };

/** matches "ply 19", "ply24", "plies 41, 63 and 83", ranges "ply 5–6" /
 * "ply 5-6" (case-insensitive). The trailing repetition only fires when a
 * separator is followed directly by a number, so "ply 50 and ply 80" stays
 * two separate single references. */
const PLY_RE = /\b(?:ply|plies)\s*\d+(?:\s*(?:,\s*(?:(?:and|et)\s+)?|(?:and|et)\s+|&\s*|(?:–|-)\s*)\d+)*/gi;

/** Split coach prose into text and ply references. Chips keep the original
 * wording: a lone reference shows "ply 19" (as written, spacing included);
 * inside a list ("plies 41, 63 and 83") each number is its own chip. */
export function splitPlyRefs(s: string): PlyPiece[] {
  const out: PlyPiece[] = [];
  let last = 0;
  for (const m of s.matchAll(PLY_RE)) {
    const start = m.index ?? 0;
    const phrase = m[0];
    if (start > last) out.push({ kind: "text", text: s.slice(last, start) });
    const nums = [...phrase.matchAll(/\d+/g)];
    if (nums.length === 1) {
      out.push({ kind: "ply", ply: Number(nums[0][0]), label: phrase.trim() });
    } else {
      // list: keep separators as text, every number becomes its own chip
      let pos = 0;
      for (const n of nums) {
        const at = n.index ?? 0;
        if (at > pos) out.push({ kind: "text", text: phrase.slice(pos, at) });
        out.push({ kind: "ply", ply: Number(n[0]), label: n[0] });
        pos = at + n[0].length;
      }
      if (pos < phrase.length) out.push({ kind: "text", text: phrase.slice(pos) });
    }
    last = start + phrase.length;
  }
  if (last < s.length) out.push({ kind: "text", text: s.slice(last) });
  return out;
}
