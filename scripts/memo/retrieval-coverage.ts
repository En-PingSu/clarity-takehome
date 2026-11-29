/**
 * Label-free retrieval diagnostic for the MeMo experiment (no model calls, no answer key).
 * For every deal of a split and every policy check of B's plan, it runs the plan step's
 * own query and limit through B's clause search and through the reflection search, and
 * reports which of the plan's "sections that usually decide this" each one delivers as
 * clause text, and how many noise items the noise setting adds. Aggregates only.
 *
 *   npx tsx scripts/memo/retrieval-coverage.ts --split dev [--noise 4] [--per-check] [--hybrid]
 */
import { join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, HYBRID, KEYWORD } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { ReflectionSearch } from "../../src/prototypes/proto-b/reflections.js";
import { loadReflections } from "../../src/prototypes/proto-b/reflections-file.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";

const { flags } = parseArgs();
const split = String(flags.split ?? "dev") as "dev" | "visible-test";
const noise = Number(flags.noise ?? 4);
const world = loadWorld();
const mig = { migrationsDir: join(REPO_ROOT, "migrations") };
// --hybrid: the hybrid clause search (off in B by default; realism.md, iteration 10), for comparison.
const cs = await ClauseSearch.load(openNodeDb(":memory:", mig), world, flags.hybrid ? HYBRID : KEYWORD);
const rs = await ReflectionSearch.load(openNodeDb(":memory:", mig), world, loadReflections().reflections);

const tot = { checks: 0, decide: 0, clauseHit: 0, reflHit: 0, reflPlainHit: 0, clauseSections: 0, reflSections: 0, reflItems: 0, reflOnlyOneClause: 0, noiseClauses: 0, noiseRefl: 0 };
const perType = new Map<string, { checks: number; decide: number; clauseHit: number; reflHit: number }>();
for (const d of loadSplits()[split].deals) {
  const plan = buildPlan(world, `deal:${d}`, world.manifest.as_of_date);
  for (const c of plan.checks) {
    if (!c.policy_query) continue;
    const limit = Math.max(3, c.policy_sections.length);
    const clauseSecs = new Set((await cs.search(plan.issuer_id, c.policy_query, limit)).map((h) => h.section));
    const refl = await rs.search(plan.issuer_id, c.policy_query, limit);
    const reflSecs = new Set(refl.flatMap((h) => h.sources));
    const plainSecs = new Set((await rs.search(plan.issuer_id, c.policy_query, limit, "issuer", false)).flatMap((h) => h.sources));
    const decide = c.policy_sections;
    const t = perType.get(c.id) ?? { checks: 0, decide: 0, clauseHit: 0, reflHit: 0 };
    t.checks++; t.decide += decide.length; t.clauseHit += decide.filter((s) => clauseSecs.has(s)).length; t.reflHit += decide.filter((s) => reflSecs.has(s)).length;
    perType.set(c.id, t);
    tot.checks++; tot.decide += decide.length;
    tot.clauseHit += decide.filter((s) => clauseSecs.has(s)).length; tot.reflHit += decide.filter((s) => reflSecs.has(s)).length;
    tot.reflPlainHit += decide.filter((s) => plainSecs.has(s)).length;
    tot.clauseSections += clauseSecs.size; tot.reflSections += reflSecs.size; tot.reflItems += refl.length;
    if (reflSecs.size <= 1) tot.reflOnlyOneClause++;
    tot.noiseClauses += (await cs.search(plan.issuer_id, c.policy_query, noise, "others")).length;
    tot.noiseRefl += (await rs.search(plan.issuer_id, c.policy_query, noise, "others")).length;
  }
}
console.log(JSON.stringify({ split, noise, ...tot,
  decide_recall_clauses: +(tot.clauseHit / tot.decide).toFixed(3), decide_recall_reflections: +(tot.reflHit / tot.decide).toFixed(3), decide_recall_reflections_plain_topk: +(tot.reflPlainHit / tot.decide).toFixed(3),
  mean_clause_sections: +(tot.clauseSections / tot.checks).toFixed(2), mean_reflection_source_sections: +(tot.reflSections / tot.checks).toFixed(2),
  ...(flags["per-check"] ? { per_check: Object.fromEntries(perType) } : {}) }, null, 1));
