/**
 * Retrieval round, post-hoc arm P2 (retrieval only): a pointwise Haiku reranker over BM25's top 30,
 * from the literature scan's experiment 3 (analyse, then judge: ACORD, JudgeRank). Added after A2's
 * retrieval-only result; outside the pre-registered adopt rule. Its gate (from the scan): strictly
 * more tune hit@3 than BM25 and no loss of synthetic deciding sections.
 *
 *   CLARITY_REALISM_DIR=<round data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/retrieval-round-pointwise.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { ApiUsage } from "../../src/obs/pricing.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, KEYWORD, type ClauseHit } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { gitSha, parseArgs } from "../lib/common.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { realismDir } from "./lib.js";
import { CapReached, OUT_DIR, RERANK_MODEL, ledgerSpend, loadCorpus, mcnemarExact, reserveRound } from "./retrieval-round-lib.js";
import { DEPTH, order, setClient, stats } from "./retrieval-round-pointwise-lib.js";

const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
if (!apiKey) { console.error("needs CLARITY_ENV_FILE"); process.exit(2); }
setClient(new Anthropic({ apiKey }));
const shared = await reserveRound("retrieval-round-pointwise", parseArgs().flags["monthly-cap-usd"]);

const { questions, search, halfOf } = await loadCorpus();
const rows: { qid: string; half: string; kind: string; bm25_rank: number | null; p2_rank: number | null; p2_top3: string[] }[] = [];
const rankOf = (o: string[], exp: string[]) => { const i = o.findIndex((s) => exp.includes(s)); return i < 0 ? null : i + 1; };
const synthetic: Record<string, unknown> = {};
try {
  for (const q of questions.filter((x) => x.expected.length)) {
    const bm = (await search.bm25(q.issuer_id, q.query, DEPTH)).map((h) => h.section);
    const p2 = (await order(search, q.issuer_id, q.question, q.query, { qid: q.qid })).ids;
    rows.push({ qid: q.qid, half: halfOf(q.qid), kind: q.kind, bm25_rank: rankOf(bm, q.expected), p2_rank: rankOf(p2, q.expected), p2_top3: p2.slice(0, 3) });
  }
  const syn = loadWorld();
  const ss = await ClauseSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), syn, KEYWORD);
  for (const split of ["dev", "visible-test"] as const) {
    let tot = 0, bmHit = 0, pHit = 0;
    const lost: string[] = [];
    for (const d of loadSplits()[split].deals) {
      const plan = buildPlan(syn, `deal:${d}`, syn.manifest.as_of_date);
      for (const c of plan.checks) {
        if (!c.policy_query) continue;
        const n = Math.max(3, c.policy_sections.length);
        const bm = new Set((await ss.search(plan.issuer_id, c.policy_query, n)).map((h) => h.section));
        const p2 = new Set((await order(ss, plan.issuer_id, c.title, c.policy_query, { deal: d, check: c.id })).ids.slice(0, n));
        for (const s of c.policy_sections) { tot++; if (bm.has(s)) bmHit++; if (p2.has(s)) pHit++; if (bm.has(s) && !p2.has(s)) lost.push(`${d}/${c.id}/${s}`); }
      }
    }
    synthetic[split] = { deciding_sections: tot, bm25: bmHit, p2: pHit, p2_lost: lost };
    console.log(`${split}: deciding sections BM25 ${bmHit}/${tot}, P2 ${pHit}/${tot}`);
  }
} catch (e) {
  await shared.settle();
  if (e instanceof CapReached) { console.error(`stopped at the cap: ${e.message}`); process.exit(3); }
  throw e;
}
await shared.settle();
const hit = (rs: typeof rows, k: "bm25_rank" | "p2_rank", n: number) => rs.filter((r) => r[k] !== null && r[k]! <= n).length;
const table = (["all", "tune", "test"] as const).map((g) => {
  const rs = g === "all" ? rows : rows.filter((r) => r.half === g);
  const b = rs.filter((r) => (r.p2_rank ?? 99) <= 3 && !((r.bm25_rank ?? 99) <= 3)).length, c = rs.filter((r) => !((r.p2_rank ?? 99) <= 3) && (r.bm25_rank ?? 99) <= 3).length;
  return { group: g, n: rs.length, bm25: { hit1: hit(rs, "bm25_rank", 1), hit3: hit(rs, "bm25_rank", 3), hit5: hit(rs, "bm25_rank", 5) }, p2: { hit1: hit(rs, "p2_rank", 1), hit3: hit(rs, "p2_rank", 3), hit5: hit(rs, "p2_rank", 5) }, mcnemar_hit3: { only_p2: b, only_bm25: c, p: mcnemarExact(b, c) } };
});
for (const t of table) console.log(JSON.stringify(t));
console.log(`calls ${stats.calls}, failures ${stats.failures}; round spend $${ledgerSpend().toFixed(4)}`);
writeFileSync(join(OUT_DIR, "pointwise-retrieval.json"), `${JSON.stringify({ schema: "clarity-retrieval-round-pointwise/v1", post_hoc: true, git_sha: gitSha(), depth: DEPTH, model: RERANK_MODEL, calls: stats.calls, failures: stats.failures, table, synthetic, rows }, null, 1)}\n`);
