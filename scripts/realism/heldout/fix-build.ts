/**
 * Builds the corrected facts (rubric v2) and key v2 from eval/realism/heldout/fix/facts.src
 * (docs/evaluation/heldout-fix-prereg.md, section 3), checked against the frozen key, rubric and corpus.
 * No model call. The frozen key.json and rubric.json are not touched.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix-build.ts            # validate only, print problems
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix-build.ts --write    # write facts.json, key-v2.json, FIX.sha256
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/fix-build.ts --check    # exits 1 unless the written files re-derive
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import { loadHeldoutCorpus, loadKey } from "./corpus.js";
import { FIX_FACTS_SCHEMA, FIX_KEY_SCHEMA, FIX_VERSION, keyV2, kindOf, parseFactsSource, validateRows, type FixRow } from "./fix-lib.js";
import { HELDOUT_REPO_DIR, sha256 } from "./lib.js";

export const FIX_DIR = join(HELDOUT_REPO_DIR, "fix");
export const FACTS_SRC = join(FIX_DIR, "facts.src");

/** The measured positives of the frozen key (splits A and B): every one needs a corrected row. */
export function measuredPositives(): string[] {
  return loadKey().filter((k) => k.grade === "positive" && k.half !== "smoke").map((k) => k.qid);
}

export function build(): { rows: FixRow[]; problems: string[]; files: Record<string, string> } {
  const src = readFileSync(FACTS_SRC, "utf8");
  const rows = parseFactsSource(src);
  const frozen = loadKey();
  const key = new Map(frozen.map((k) => [k.qid, k]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: { qid: string; terms: { id: string; graded: boolean }[] }[] }).questions.map((r) => [r.qid, r]));
  const { policies } = loadHeldoutCorpus();
  const secs = new Map(policies.map((p) => [p.issuer_id, new Set(p.sections.map((s) => s.section))]));
  const problems = validateRows(rows, key, rubric, (qid) => secs.get(qid.split("-").slice(0, 2).join("-")) ?? new Set(), measuredPositives());
  const v2 = keyV2(frozen, rows);
  const j = (x: unknown) => `${JSON.stringify(x, null, 1)}\n`;
  const facts = {
    schema: FIX_FACTS_SCHEMA, version: FIX_VERSION,
    about: "Corrected atomic facts for the held-out set's measured positives and the rows whose verdict moved (docs/evaluation/heldout-fix-prereg.md, section 3). Built from facts.src by fix-build.ts. A graded fact is what a complete answer states; an optional fact is listed with why it is not graded.",
    source_sha256: sha256(src),
    counts: {
      rows: rows.length, positive: rows.filter((r) => r.verdict === "positive").length, none: rows.filter((r) => r.verdict === "none").length,
      scope_disputed: rows.filter((r) => r.verdict === "scope_disputed").length, facts: rows.reduce((a, r) => a + r.facts.length, 0),
      graded: rows.reduce((a, r) => a + r.facts.filter((f) => f.graded).length, 0), reread: rows.filter((r) => r.reread).length,
    },
    questions: rows.map((r) => ({ qid: r.qid, kind: kindOf(r.qid), verdict: r.verdict, reread: r.reread, parties: r.parties, facts: r.facts, dropped_frozen_terms: r.drops, changes: r.changes })),
  };
  const keyFile = {
    schema: FIX_KEY_SCHEMA, version: FIX_VERSION,
    about: "Key v2: the frozen settled key with the corrected verdicts, required groups and accepted sections (docs/evaluation/heldout-fix-prereg.md, section 3.3). `required` is the union of the groups; settled strict reads `required` and `accepted` as before; `required_groups` is for the all-groups measure.",
    counts: { questions: v2.length, positive: v2.filter((k) => k.grade === "positive").length, none: v2.filter((k) => k.grade === "none").length, scope_disputed: v2.filter((k) => k.grade === "scope_disputed").length, changed: v2.filter((k) => k.fix.changed).length },
    questions: v2,
  };
  const files: Record<string, string> = { "facts.json": j(facts), "key-v2.json": j(keyFile) };
  files["FIX.sha256"] = `${sha256(src)}  facts.src\n${Object.entries(files).map(([n, t]) => `${sha256(t)}  ${n}`).join("\n")}\n`;
  return { rows, problems, files };
}

function main() {
  const { flags } = parseArgs();
  const { rows, problems, files } = build();
  for (const p of problems) console.error(p);
  const graded = rows.reduce((a, r) => a + r.facts.filter((f) => f.graded).length, 0);
  console.log(`rows ${rows.length}; facts ${rows.reduce((a, r) => a + r.facts.length, 0)} (${graded} graded); problems ${problems.length}`);
  if (flags.check) {
    let bad = problems.length;
    for (const [n, t] of Object.entries(files)) {
      const p = join(FIX_DIR, n);
      if (!existsSync(p)) { console.error(`${n} is missing`); bad++; } else if (readFileSync(p, "utf8") !== t) { console.error(`${n} does not re-derive from facts.src`); bad++; }
    }
    if (bad) process.exit(1);
    console.log("facts.json, key-v2.json and FIX.sha256 re-derive from facts.src");
    return;
  }
  if (flags.write) {
    if (problems.length) { console.error("not written: fix the problems first"); process.exit(1); }
    for (const [n, t] of Object.entries(files)) writeFileSync(join(FIX_DIR, n), t);
    console.log(`wrote ${Object.keys(files).join(", ")}`);
  } else if (problems.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
