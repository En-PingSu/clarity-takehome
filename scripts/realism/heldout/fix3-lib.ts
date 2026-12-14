/**
 * Key v3 and rubric v3 for the held-out set (docs/evaluation/heldout-keyfix-prereg.md, sections 3 and 4).
 *
 * The source, eval/realism/heldout/fix3/facts.src, has key v2's format (fix-lib.ts) plus two lines per question:
 *
 *   context: 20.1, preamble/p12     sections citable as background: on-label for legacy strict, never a group
 *   retire: preamble/p14            frozen accepted sections a controlling clause overrides: off-label, and a
 *                                   faithful citation of one fails operative coverage
 *
 * Key v3 does not union the frozen accepted list into a row. A positive row's accepted list is its groups,
 * `accept:` and `context:`; every frozen accepted section must be placed in one of those or in `retire:`
 * (checkRowsV3), so nothing is dropped silently. Key v2 (fix-lib.ts, eval/realism/heldout/fix/) is untouched.
 */
import type { HeldoutRow } from "./corpus.js";
import { parseFactsSource, type FixRow } from "./fix-lib.js";

export const FIX3_FACTS_SCHEMA = "clarity-heldout-facts/v3";
export const FIX3_KEY_SCHEMA = "clarity-heldout-key/v3";
export const FIX3_VERSION = "heldout-keyfix-v1";

export type FixRowV3 = FixRow & { context: string[]; retire: string[] };

const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/**
 * Parses facts.src (v3): `context:` and `retire:` lines are read here and blanked (as comments, so line
 * numbers hold) before fix-lib.ts's parser reads the rest. Throws on a context or retire line before the first question.
 */
export function parseFactsSourceV3(text: string): FixRowV3[] {
  const extra = new Map<string, { context: string[]; retire: string[] }>();
  let cur: string | null = null;
  const lines = text.split("\n").map((line, i) => {
    const head = /^# (HO-C\d{2}-(?:rofr|assignment|change_of_control))$/.exec(line.trimEnd());
    if (head) { cur = head[1]; if (!extra.has(cur)) extra.set(cur, { context: [], retire: [] }); return line; }
    const m = /^(context|retire):\s*(.*)$/.exec(line.trimEnd());
    if (!m) return line;
    if (!cur) throw new Error(`facts.src line ${i + 1}: ${m[1]} before the first "# <qid>" line`);
    extra.get(cur)![m[1] as "context" | "retire"].push(...splitList(m[2]));
    return `// ${line}`;
  });
  return parseFactsSource(lines.join("\n")).map((r) => ({ ...r, ...(extra.get(r.qid) ?? { context: [], retire: [] }) }));
}

/**
 * The key v3 checks (prereg section 3.1), on positive rows. Returns every problem; an empty list passes.
 */
export function checkRowsV3(rows: FixRowV3[], frozenKey: Map<string, HeldoutRow>): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (r.verdict !== "positive") {
      if (r.context.length || r.retire.length) out.push(`${r.qid}: a ${r.verdict} row has context or retire lines`);
      continue;
    }
    const k = frozenKey.get(r.qid);
    const groups = r.groups ?? (k ? [[...k.required]] : []);
    const inGroups = new Set(groups.flat());
    const graded = r.facts.filter((f) => f.graded);
    const named = new Set(graded.flatMap((f) => f.sections));
    for (const s of inGroups) if (!named.has(s)) out.push(`${r.qid}: group section ${s} is named by no graded fact`);
    for (const f of graded) if (!f.sections.some((s) => inGroups.has(s))) out.push(`${r.qid}: graded fact ${f.id} names no section in a required group`);
    const sets: [string, string[]][] = [["group", [...inGroups]], ["accept", r.accept], ["context", r.context], ["retire", r.retire]];
    for (let i = 0; i < sets.length; i++) {
      const seen = new Set<string>();
      for (const s of sets[i][1]) { if (seen.has(s)) out.push(`${r.qid}: ${s} repeats in ${sets[i][0]}`); seen.add(s); }
      for (let j = i + 1; j < sets.length; j++) for (const s of sets[i][1]) if (sets[j][1].includes(s)) out.push(`${r.qid}: ${s} is in both ${sets[i][0]} and ${sets[j][0]}`);
    }
    const placed = new Set([...inGroups, ...r.accept, ...r.context, ...r.retire]);
    for (const s of k?.accepted ?? []) if (!placed.has(s)) out.push(`${r.qid}: frozen accepted section ${s} is not placed (group, accept, context or retire)`);
    for (const s of r.retire) if (!(k?.accepted ?? []).includes(s)) out.push(`${r.qid}: retired section ${s} is not in the frozen accepted list`);
  }
  return out;
}

export type KeyV3Row = HeldoutRow & { required_groups: string[][]; context: string[]; retired: string[]; fix: { changed: boolean; reasons: string[] } };

/** Key v3: the frozen row, with key v3's verdict, groups and accepted list where a v3 row gives them (no union with the frozen accepted list). */
export function keyV3(frozen: HeldoutRow[], rows: FixRowV3[]): KeyV3Row[] {
  const byQ = new Map<string, FixRowV3>();
  for (const r of rows) { if (byQ.has(r.qid)) throw new Error(`${r.qid}: two key v3 rows`); byQ.set(r.qid, r); }
  const uniq = (xs: string[]) => [...new Set(xs)];
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
  return frozen.map((k) => {
    const r = byQ.get(k.qid);
    const base: KeyV3Row = { ...k, required_groups: k.grade === "positive" ? [[...k.required]] : [], context: [], retired: [], fix: { changed: false, reasons: [] } };
    if (!r) return base;
    const reasons = [...r.changes];
    if (r.verdict === "none") return { ...k, grade: "none", required: [], accepted: [], required_groups: [], context: [], retired: [], fix: { changed: k.grade !== "none", reasons } };
    if (r.verdict === "scope_disputed") {
      const yes = uniq([...(k.yes_reading ?? []), ...k.accepted, ...(r.groups ?? []).flat(), ...r.accept]);
      return { ...k, grade: "scope_disputed", required: [], accepted: [], yes_reading: yes, required_groups: [], context: [], retired: [], fix: { changed: k.grade !== "scope_disputed", reasons } };
    }
    const groups = r.groups ?? [[...k.required]];
    const required = uniq(groups.flat());
    const accepted = uniq([...required, ...r.accept, ...r.context]);
    const changed = k.grade !== "positive" || !same(required, k.required) || !same(accepted, k.accepted) || groups.length > 1 || r.retire.length > 0;
    return { ...k, grade: "positive", required, accepted, required_groups: groups, context: [...r.context], retired: [...r.retire], fix: { changed, reasons } };
  });
}

/**
 * Operative coverage (prereg section 3.2): legacy strict on key v3, a faithful citation in every required
 * group, and no faithful citation of a retired section. `strict` is the record's legacy strict result on key v3.
 */
export function operativeCoverage(strict: boolean, faithful: string[], row: Pick<KeyV3Row, "required_groups" | "retired">): boolean {
  if (!strict) return false;
  if (!row.required_groups.length || !row.required_groups.every((g) => g.some((s) => faithful.includes(s)))) return false;
  return !faithful.some((s) => row.retired.includes(s));
}
