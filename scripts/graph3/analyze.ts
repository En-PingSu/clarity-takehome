/**
 * Round 3, scoring the decision run on the slice (docs/evaluation/graph-round3-prereg.md, "Measures"):
 * the scorer in scripts/graph3/score.ts (evidence and citations bound to each decision's own prompt,
 * quote-checked; the rule checked; quote-only, see there), the METRICS.md measures, the false-clear
 * rate, cost and latency, and exact two-sided McNemar tests between arms, Holm-adjusted across the
 * two registered comparisons.
 *
 * Writes $R3_DIR/rescore-<split>.json. It never overwrites the archived decisions-<split>.json, which
 * the original scorer wrote before these checks were added.
 *
 * The test split is checked against the full manifest: every test case, every arm in TEST_ARMS. A
 * comparison of fewer arms, or the dev split, needs --partial and an explicit --arms list, and the
 * output says it is partial.
 *
 *   R3_DIR=... npx tsx scripts/graph3/analyze.ts [--split test]
 *   R3_DIR=... npx tsx scripts/graph3/analyze.ts --split dev --partial --arms base,bm25,graph,graph-llm
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../lib/common.js";
import type { Fixture } from "./fixture.js";
import { Scorer, TEST_ARMS, VOTING_UNIT_POSITIVES, holm, mcnemar, validatePairs, wrongReason, type Row } from "./score.js";

const { flags } = parseArgs();
const split = String(flags.split ?? "test");
const dir = process.env.R3_DIR!;
const fx = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture;
const scorer = new Scorer(fx);
const caseOf = scorer.caseOf;
const partial = Boolean(flags.partial);
if ((partial || split !== "test") && !flags.arms) { console.error("a partial comparison (--partial, or any split but test) needs --arms a,b,..."); process.exit(2); }
if (split !== "test" && !partial) { console.error(`the ${split} split is a partial comparison: pass --partial and --arms`); process.exit(2); }
const arms: string[] = partial ? String(flags.arms).split(",") : [...TEST_ARMS];
const mode = partial ? "partial" : "full";
const rows = readFileSync(join(dir, "decisions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row).filter((r) => r.split === split && (!partial || arms.includes(r.arm)));
const judge = (r: Row) => scorer.judge(r);
validatePairs(rows, { arms, cases: partial ? undefined : fx.cases.filter((c) => c.split === "test").map((c) => c.case_id) });

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; };
const byArm: Record<string, ReturnType<typeof judge>[]> = {};
const summary: Record<string, unknown> = {};
for (const a of arms) {
  const js = rows.filter((r) => r.arm === a).map(judge);
  byArm[a] = js;
  const pos = js.filter((j) => j.c.truth === "issue");
  const clean = js.filter((j) => j.c.truth === "clean");
  const flags = js.filter((j) => j.flagged);
  const matched = pos.filter((j) => j.matched).length;
  const ff = js.filter((j) => j.falseFlag).length;
  const allCits = flags.flatMap((j) => j.cits);
  const rs = rows.filter((r) => r.arm === a);
  summary[a] = {
    cases: js.length, positives: pos.length, clean: clean.length,
    matched, recall: `${matched} of ${pos.length}`,
    false_flags: ff, false_flags_on_clean: clean.filter((j) => j.flagged).length, unsupported_on_positives: pos.filter((j) => j.falseFlag).length,
    net_score: Number(Math.max(0, (3 * matched - ff) / (3 * pos.length)).toFixed(4)),
    precision: flags.length ? Number((matched / flags.length).toFixed(4)) : null,
    false_alarms_per_clean: Number((clean.filter((j) => j.flagged).length / clean.length).toFixed(4)),
    false_clear: `${pos.filter((j) => j.falseClear).length} of ${pos.length}`,
    evidence_validity: `${flags.filter((j) => j.evOk).length} of ${flags.length}`,
    rule_on_flags: `${flags.filter((j) => j.ruleOk).length} of ${flags.length}`,
    citation_accuracy: `${pos.filter((j) => j.flagged && j.goldCits >= 1).length} of ${pos.length}`,
    citation_precision: "",
    no_decision: js.filter((j) => j.noDecision).length, unscored: `${js.filter((j) => j.unscored).length} of ${js.length}`, nudged: rs.filter((r) => r.nudged).length,
    correct: `${js.filter((j) => j.correct).length} of ${js.length}`,
    cost_total_usd: Number(rs.reduce((x, r) => x + r.usd, 0).toFixed(4)), cost_per_case_usd: Number((rs.reduce((x, r) => x + r.usd, 0) / rs.length).toFixed(5)),
    latency_ms_p50: Math.round(pct(rs.map((r) => r.ms), 50)), latency_ms_p95: Math.round(pct(rs.map((r) => r.ms), 95)),
    by_kind: Object.fromEntries([...new Set(js.map((j) => j.c.kind))].map((k) => { const kj = js.filter((j) => j.c.kind === k); return [k, `${kj.filter((j) => j.correct).length}/${kj.length}`]; })),
  };
  // Citation precision: citations on the gold section of the case's label, over every citation on a flag.
  const goldAll = flags.reduce((x, j) => x + j.goldCits, 0);
  (summary[a] as Record<string, unknown>).citation_precision = `${goldAll} of ${allCits.length}`;
}
const ids = [...new Set(rows.map((r) => r.case_id))].sort();
const vec = (a: string, f: (j: ReturnType<typeof judge>) => boolean) => ids.map((id) => { const j = byArm[a]?.find((x) => x.c.case_id === id); return j ? f(j) : false; });
const pairs: [string, string][] = [["graph", "base"], ["graph", "bm25"], ["graph-llm", "base"], ["graph-llm", "bm25"], ["graph-llm", "bm25-llmk"], ["graph-llm", "graph"], ["bm25", "base"]];
const tests = Object.fromEntries(pairs.filter(([x, y]) => byArm[x] && byArm[y]).map(([x, y]) => [`${x} vs ${y}`, {
  correctness: mcnemar(vec(x, (j) => j.correct), vec(y, (j) => j.correct)),
  false_clear_on_positives: mcnemar(ids.filter((id) => caseOf.get(id)!.truth === "issue").map((id) => !byArm[x].find((j) => j.c.case_id === id)!.falseClear), ids.filter((id) => caseOf.get(id)!.truth === "issue").map((id) => !byArm[y].find((j) => j.c.case_id === id)!.falseClear)),
}]));
// Holm across the two registered comparisons (correctness, graph against base and against bm25).
const registered = ["graph vs base", "graph vs bm25"].filter((k) => k in tests);
const adjusted = holm(registered.map((k) => (tests[k] as { correctness: { p: number } }).correctness.p));
const holmOut = Object.fromEntries(registered.map((k, i) => [k, { p_holm: adjusted[i], p_holm_sci: adjusted[i].toExponential(4) }]));
// Post hoc sensitivity: false clears with the voting-unit positives left out (score.ts, VOTING_UNIT_POSITIVES).
const kept = (j: ReturnType<typeof judge>) => j.c.truth === "issue" && !VOTING_UNIT_POSITIVES.includes(j.c.case_id);
const sensitivity = {
  note: "post hoc: positives whose deciding holding is in voting units left out",
  excluded: VOTING_UNIT_POSITIVES.filter((id) => caseOf.get(id)?.split === split),
  false_clear: Object.fromEntries(arms.map((a) => { const ks = byArm[a].filter(kept); return [a, `${ks.filter((j) => j.falseClear).length} of ${ks.length}`]; })),
  excluded_flagged: Object.fromEntries(arms.map((a) => [a, `${byArm[a].filter((j) => VOTING_UNIT_POSITIVES.includes(j.c.case_id) && j.flagged).length} of ${byArm[a].filter((j) => VOTING_UNIT_POSITIVES.includes(j.c.case_id)).length}`])),
};
const wrong = Object.fromEntries(arms.map((a) => [a, byArm[a].filter((j) => !j.correct).map((j) => `${j.c.case_id} ${j.c.kind} ${wrongReason(j)}`)]));
const out = {
  schema: "clarity-graph-r3-rescore/v1", split, mode, arms,
  unscored_rule: "a row without a valid decision (none, a verdict other than issue or clear, or evidence or citations that are not lists of objects with string fields) is unscored with its reason (in wrong) and counts as a failure; summary.unscored gives the count over the arm's cases",
  checks: "evidence and citations from the decision's own prompt units, quote-checked; the rule must be the case's; quote-only: the evidence is not checked to establish the deciding relationship",
  summary, mcnemar: tests, holm: holmOut, sensitivity_voting_units: sensitivity, wrong,
};
writeFileSync(join(dir, `rescore-${split}.json`), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 1));
