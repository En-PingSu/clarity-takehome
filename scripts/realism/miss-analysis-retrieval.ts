/**
 * Miss analysis round, X2 retrieval only (docs/evaluation/miss-analysis-prereg.md): BM25 over
 * B's index against BM25 over the same sections indexed under contextual headings
 * (miss-analysis-lib.ts). hit@1/3/5 of the labelled section on the 58 real-agreement positives,
 * by half, for the fixed plan-style query and for the none check's broader query; and the
 * synthetic dev and visible-test deciding sections the plan-step search delivers. No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/miss-analysis-retrieval.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, KEYWORD } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { broaderQuery } from "../../src/prototypes/proto-b/terms.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import type { WorldData } from "../../src/world/types.js";
import { World } from "../../src/world/world.js";
import { gitSha } from "../lib/common.js";
import { contextualHeadings } from "./miss-analysis-lib.js";
import { loadCorpus, mcnemarExact } from "./retrieval-round-lib.js";

const { questions, search, halfOf, policies } = await loadCorpus();
const db = () => openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
const worldOf = (data: Partial<WorldData>) => new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "real-rules" }, playbook: "", issuers: [], policies: [], parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [], ...data } as unknown as WorldData);
const x2 = await ClauseSearch.load(db(), worldOf({ policies: policies.map(contextualHeadings) }), KEYWORD);
const changed = policies.reduce((a, p) => a + contextualHeadings(p).sections.filter((s, i) => s.heading !== p.sections[i].heading).length, 0);

const rankOf = (order: string[], expected: string[]) => { const i = order.findIndex((s) => expected.includes(s)); return i < 0 ? null : i + 1; };
const rows: Record<string, unknown>[] = [];
for (const q of questions) {
  if (!q.expected.length) continue;
  const r: Record<string, unknown> = { qid: q.qid, half: halfOf(q.qid), kind: q.kind };
  for (const [name, query] of [["fixed", q.query], ["broader", broaderQuery(q.query)]] as const) {
    r[`bm25_${name}`] = rankOf((await search.bm25(q.issuer_id, query, 1000)).map((h) => h.section), q.expected);
    r[`x2_${name}`] = rankOf((await x2.bm25(q.issuer_id, query, 1000)).map((h) => h.section), q.expected);
  }
  rows.push(r);
}
const within = (v: unknown, k: number) => typeof v === "number" && v <= k;
const table: Record<string, unknown>[] = [];
for (const [name, rs] of [["all", rows], ["tune", rows.filter((r) => r.half === "tune")], ["test", rows.filter((r) => r.half === "test")], ["change_of_control", rows.filter((r) => r.kind === "change_of_control")]] as const) {
  const t: Record<string, unknown> = { group: name, n: rs.length };
  for (const qn of ["fixed", "broader"]) for (const arm of ["bm25", "x2"]) t[`${arm}_${qn}`] = Object.fromEntries([1, 3, 5].map((k) => [`hit${k}`, rs.filter((r) => within(r[`${arm}_${qn}`], k)).length]));
  const only = (a: string, b: string) => rs.filter((r) => within(r[a], 3) && !within(r[b], 3)).map((r) => r.qid);
  t.hit3_fixed_x2_only = only("x2_fixed", "bm25_fixed");
  t.hit3_fixed_bm25_only = only("bm25_fixed", "x2_fixed");
  t.mcnemar_hit3_fixed = mcnemarExact((t.hit3_fixed_x2_only as string[]).length, (t.hit3_fixed_bm25_only as string[]).length);
  table.push(t);
  console.log(JSON.stringify(t));
}

// Synthetic deciding sections: the plan-step search over the synthetic policies, as B runs it.
const syn = loadWorld();
const synB = await ClauseSearch.load(db(), syn, KEYWORD);
const synX = await ClauseSearch.load(db(), worldOf({ ...syn.data, policies: syn.data.policies.map(contextualHeadings) }), KEYWORD);
const synChanged = syn.data.policies.reduce((a, p) => a + contextualHeadings(p).sections.filter((s, i) => s.heading !== p.sections[i].heading).length, 0);
const synthetic: Record<string, unknown> = {};
for (const split of ["dev", "visible-test"] as const) {
  let tot = 0, bm = 0, xx = 0;
  const lost: string[] = [], gained: string[] = [];
  for (const d of loadSplits()[split].deals) {
    const plan = buildPlan(syn, `deal:${d}`, syn.manifest.as_of_date);
    for (const c of plan.checks) {
      if (!c.policy_query) continue;
      const n = Math.max(3, c.policy_sections.length);
      const a = new Set((await synB.search(plan.issuer_id, c.policy_query, n)).map((h) => h.section));
      const b = new Set((await synX.search(plan.issuer_id, c.policy_query, n)).map((h) => h.section));
      for (const s of c.policy_sections) {
        tot++; if (a.has(s)) bm++; if (b.has(s)) xx++;
        if (a.has(s) && !b.has(s)) lost.push(`${d}/${c.id}/${s}`);
        if (!a.has(s) && b.has(s)) gained.push(`${d}/${c.id}/${s}`);
      }
    }
  }
  synthetic[split] = { deciding_sections: tot, bm25: bm, x2: xx, x2_lost: lost, x2_gained: gained };
  console.log(`${split}: deciding sections BM25 ${bm}/${tot}, X2 ${xx}/${tot}; lost ${lost.length}, gained ${gained.length}`);
}
console.log(`headings changed: real ${changed} of ${policies.reduce((a, p) => a + p.sections.length, 0)}, synthetic ${synChanged}`);
const out = join(REPO_ROOT, "eval/realism/miss-analysis");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "x2-retrieval.json"), `${JSON.stringify({ schema: "clarity-miss-analysis-x2/v1", git_sha: gitSha(), headings_changed: { real: changed, synthetic: synChanged }, table, synthetic, rows }, null, 1)}\n`);
