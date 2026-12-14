/**
 * Builds rubric v3 and key v3 from eval/realism/heldout/fix3/facts.src (docs/evaluation/heldout-keyfix-prereg.md,
 * sections 3 and 4), checked against the frozen key, rubric and corpus with key v2's checks plus key v3's own
 * (fix3-lib.ts checkRowsV3). No model call. Key v2 and the frozen files are not touched.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix3-build.ts            # validate only, print problems
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix3-build.ts --write    # write facts.json, key-v3.json, FIX.sha256
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix3-build.ts --check    # exits 1 unless the written files re-derive
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import { loadHeldoutCorpus, loadKey } from "./corpus.js";
import { measuredPositives } from "./fix-build.js";
import { kindOf, validateRows } from "./fix-lib.js";
import { FIX3_FACTS_SCHEMA, FIX3_KEY_SCHEMA, FIX3_VERSION, checkRowsV3, keyV3, parseFactsSourceV3, type FixRowV3 } from "./fix3-lib.js";
import { HELDOUT_REPO_DIR, sha256 } from "./lib.js";

export const FIX3_DIR = join(HELDOUT_REPO_DIR, "fix3");
export const FACTS3_SRC = join(FIX3_DIR, "facts.src");

export function build3(): { rows: FixRowV3[]; problems: string[]; files: Record<string, string> } {
  const src = readFileSync(FACTS3_SRC, "utf8");
  const rows = parseFactsSourceV3(src);
  const frozen = loadKey();
  const key = new Map(frozen.map((k) => [k.qid, k]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: { qid: string; terms: { id: string; graded: boolean }[] }[] }).questions.map((r) => [r.qid, r]));
  const { policies } = loadHeldoutCorpus();
  const secs = new Map(policies.map((p) => [p.issuer_id, new Set(p.sections.map((s) => s.section))]));
  const secsOf = (qid: string) => secs.get(qid.split("-").slice(0, 2).join("-")) ?? new Set<string>();
  const problems = validateRows(rows, key, rubric, secsOf, measuredPositives());
  for (const r of rows) for (const s of [...r.context, ...r.retire]) if (!secsOf(r.qid).has(s)) problems.push(`${r.qid}: section ${s} is not in the agreement`);
  problems.push(...checkRowsV3(rows, key));
  const v3 = keyV3(frozen, rows);
  const j = (x: unknown) => `${JSON.stringify(x, null, 1)}\n`;
  const facts = {
    schema: FIX3_FACTS_SCHEMA, version: FIX3_VERSION,
    about: "Rubric v3: key v2's atomic facts with the edits of docs/evaluation/heldout-keyfix-prereg.md, section 3.3. Built from fix3/facts.src by fix3-build.ts. Square brackets mark context (section 5 of the pre-registration); a graded fact is what a complete answer states.",
    source_sha256: sha256(src),
    counts: {
      rows: rows.length, positive: rows.filter((r) => r.verdict === "positive").length, none: rows.filter((r) => r.verdict === "none").length,
      scope_disputed: rows.filter((r) => r.verdict === "scope_disputed").length, facts: rows.reduce((a, r) => a + r.facts.length, 0),
      graded: rows.reduce((a, r) => a + r.facts.filter((f) => f.graded).length, 0),
    },
    questions: rows.map((r) => ({ qid: r.qid, kind: kindOf(r.qid), verdict: r.verdict, reread: r.reread, parties: r.parties, facts: r.facts, dropped_frozen_terms: r.drops, changes: r.changes })),
  };
  const keyFile = {
    schema: FIX3_KEY_SCHEMA, version: FIX3_VERSION,
    about: "Key v3 (docs/evaluation/heldout-keyfix-prereg.md, section 3): no union with the frozen accepted list. `required` is the union of `required_groups`; `accepted` is the groups, the accepted and the context sections; `context` never satisfies a group; a faithful citation of a `retired` section fails operative coverage.",
    counts: { questions: v3.length, positive: v3.filter((k) => k.grade === "positive").length, none: v3.filter((k) => k.grade === "none").length, scope_disputed: v3.filter((k) => k.grade === "scope_disputed").length, changed: v3.filter((k) => k.fix.changed).length, retired: v3.reduce((a, k) => a + k.retired.length, 0) },
    questions: v3,
  };
  const files: Record<string, string> = { "facts.json": j(facts), "key-v3.json": j(keyFile) };
  files["FIX.sha256"] = `${sha256(src)}  facts.src\n${Object.entries(files).map(([n, t]) => `${sha256(t)}  ${n}`).join("\n")}\n`;
  return { rows, problems, files };
}

function main() {
  const { flags } = parseArgs();
  const { rows, problems, files } = build3();
  for (const p of problems) console.error(p);
  const graded = rows.reduce((a, r) => a + r.facts.filter((f) => f.graded).length, 0);
  console.log(`rows ${rows.length}; facts ${rows.reduce((a, r) => a + r.facts.length, 0)} (${graded} graded); problems ${problems.length}`);
  if (flags.check) {
    let bad = problems.length;
    for (const [n, t] of Object.entries(files)) {
      const p = join(FIX3_DIR, n);
      if (!existsSync(p)) { console.error(`${n} is missing`); bad++; } else if (readFileSync(p, "utf8") !== t) { console.error(`${n} does not re-derive from facts.src`); bad++; }
    }
    if (bad) process.exit(1);
    console.log("facts.json, key-v3.json and FIX.sha256 re-derive from facts.src");
    return;
  }
  if (flags.write) {
    if (problems.length) { console.error("not written: fix the problems first"); process.exit(1); }
    for (const [n, t] of Object.entries(files)) writeFileSync(join(FIX3_DIR, n), t);
    console.log(`wrote ${Object.keys(files).join(", ")}`);
  } else if (problems.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
