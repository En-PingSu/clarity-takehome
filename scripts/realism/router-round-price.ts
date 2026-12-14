/**
 * Router round, re-pricing after the smoke run (docs/evaluation/router-round-prereg.md, section 7): the main
 * run's price for each scope, from the smoke records' mean cost per question by kind and route (A1 at its
 * cold cost), times 3 draws, times 1.15; and the largest scope that fits within the cap less the spend so
 * far less US$1.00. No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/router-round-price.ts [--stage 2]
 *
 * --stage 2 prices amendment 1's second stage (s2, then s2-positives) against what is left after stage 1.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "../lib/common.js";
import { join } from "node:path";
import { B_MODEL } from "../../src/prototypes/proto-b/agent.js";
import { loadKey } from "./heldout/corpus.js";
import { SCOPES, STAGE2_SCOPES, agreementBlocks, coldUsd, population, roundSpend, routeOf, routerCapUsd } from "./router-round-lib.js";
import { OUT_DIR } from "./router-round-report.js";

export const DRAWS = 3, MARGIN = 1.15, KEEP_BACK_USD = 1.0;

type R = { qid: string; arm: string; route: string; kind: string; usd: number; first_turn: { cache_read: number; cache_write: number } | null };

/** Mean cost per question by "arm route kind" (C0 under the control arm, the routed arm under R); A1 at its cold cost. */
export function meanCosts(recs: R[]): Map<string, number> {
  const block = agreementBlocks(recs);
  const acc = new Map<string, number[]>();
  for (const r of recs) {
    const k = `${r.arm} ${r.route} ${r.kind}`;
    const usd = r.route === "A1" && r.first_turn ? coldUsd(B_MODEL, r.usd, r.first_turn.cache_write, block.get(r.qid) ?? 0) : r.usd;
    acc.set(k, [...(acc.get(k) ?? []), usd]);
  }
  return new Map([...acc].map(([k, xs]) => [k, xs.reduce((a, x) => a + x, 0) / xs.length]));
}

export function price(qids: string[], kindOf: (q: string) => string, mean: Map<string, number>): number {
  let usd = 0;
  for (const q of qids) {
    const k = kindOf(q);
    for (const [arm, route] of [["C0", "C0"], ["R", routeOf(k)]]) {
      const m = mean.get(`${arm} ${route} ${k}`);
      if (m === undefined) throw new Error(`no smoke cost for ${arm} ${route} ${k}`);
      usd += m;
    }
  }
  return usd * DRAWS * MARGIN;
}

function main() {
  const { flags } = parseArgs();
  const stage2 = flags.stage === "2";
  const smoke = JSON.parse(readFileSync(join(OUT_DIR, "cite-smoke.json"), "utf8")) as { results: R[] };
  const mean = meanCosts(smoke.results);
  const rows = loadKey();
  const kindOf = (q: string) => rows.find((r) => r.qid === q)!.kind;
  const spent = roundSpend();
  const budget = routerCapUsd() - spent - KEEP_BACK_USD;
  const scopes = (stage2 ? STAGE2_SCOPES : SCOPES).map((s) => { const qs = population(rows, s); const usd = price(qs, kindOf, mean); return { scope: s, questions: qs.length, price_usd: Math.round(usd * 100) / 100, fits: usd <= budget }; });
  const chosen = scopes.find((s) => s.fits)?.scope ?? null;
  const out = { schema: "clarity-router-round-price/v1", stage: stage2 ? 2 : 1, rule: stage2 ? "amendment 1: smoke mean cost per question by kind and route x 3 draws x 1.15; run the first of s2, s2-positives that fits within the cap less the spend so far less $1.00" : "smoke mean cost per question by kind and route (A1 cold) x 3 draws x 1.15; run the first scope, in the order full, no-disputed, coc, that fits within the cap less the spend so far less $1.00", spent_usd: Math.round(spent * 1e4) / 1e4, budget_usd: Math.round(budget * 100) / 100, mean_cost_per_question: Object.fromEntries([...mean].map(([k, v]) => [k, Math.round(v * 1e5) / 1e5])), scopes, chosen };
  writeFileSync(join(OUT_DIR, stage2 ? "price-stage2.json" : "price.json"), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify(out, null, 1));
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
