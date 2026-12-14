/**
 * Post hoc, descriptive only (not in the pre-registration): for each arm, the test positives split by
 * whether the deciding chain was in the decision's own prompt (every gold group met by its recorded
 * context_units) and whether the model got the case right. It separates a retrieval miss (chain not
 * in context) from a reading miss (chain in context, case still wrong). $0.
 *
 *   ABL_DIR=... npx tsx scripts/graph3/ablation-posthoc.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ABL_ARMS } from "./ablation.js";
import { R3_RECORDS, loadRound } from "./ablation-tokens.js";
import { groupsMet } from "./lib.js";
import { Scorer, TEST_ARMS, type Row } from "./score.js";

const dir = process.env.ABL_DIR!;
const outPath = join(dir, "posthoc-test.json");
if (existsSync(outPath)) { console.error(`${outPath} exists`); process.exit(2); }
const { fx } = loadRound(dir);
const scorer = new Scorer(fx);
const read = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row);
const rows = [
  ...read(join(dir, "decisions.jsonl")).filter((r) => r.split === "test"),
  ...read(join(R3_RECORDS, "decisions.jsonl")).filter((r) => r.split === "test").map((r) => ({ ...r, arm: `r3:${r.arm}` })),
];
const arms = [...ABL_ARMS, ...TEST_ARMS.map((a) => `r3:${a}`)];
const out: Record<string, unknown> = {};
for (const a of arms) {
  const pos = rows.filter((r) => r.arm === a && scorer.caseOf.get(r.case_id)!.truth === "issue");
  const cell = (inCtx: boolean, right: boolean) => pos.filter((r) => groupsMet(scorer.caseOf.get(r.case_id)!.gold_groups, r.context_units ?? []) === inCtx && scorer.judge(r).correct === right);
  out[a] = {
    chain_in_context_right: cell(true, true).length,
    chain_in_context_wrong: cell(true, false).map((r) => `${r.case_id} ${r.kind}`),
    chain_missing_right: cell(false, true).map((r) => `${r.case_id} ${r.kind}`),
    chain_missing_wrong: cell(false, false).length,
  };
}
const record = { schema: "clarity-graph-r3-ablation-posthoc/v1", note: "post hoc, descriptive: test positives by chain in the prompt (gold groups met by context_units) and correctness", arms: out };
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(JSON.stringify(record, null, 1));
