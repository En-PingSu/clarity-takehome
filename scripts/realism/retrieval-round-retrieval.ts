/**
 * Retrieval round, step 1: retrieval only (docs/evaluation/retrieval-round-prereg.md).
 * hit@1/3/5 of the labelled section on the 58 real-agreement positives for BM25 (B today),
 * A2 (BM25 top 20 reranked by Haiku) and A2b (the same pool reranked by a local cross-encoder),
 * by half; and, on the synthetic dev and visible-test plan checks, how many deciding sections
 * the plan-step search delivers for BM25 and A2. No Sonnet call.
 *
 *   CLARITY_REALISM_DIR=<round data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/retrieval-round-retrieval.ts [--xenc <dir with @huggingface/transformers>]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, KEYWORD } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { gitSha, parseArgs } from "../lib/common.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { CapReached, OUT_DIR, PULL_DEPTH, Reranker, ledgerSpend, loadCorpus, mcnemarExact, reserveRound } from "./retrieval-round-lib.js";

const { flags } = parseArgs();
const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
const client = apiKey ? new Anthropic({ apiKey }) : null;
// Without a key the reranks come from the cache only, so there is nothing to reserve.
const shared = client ? await reserveRound("retrieval-round-retrieval", flags["monthly-cap-usd"]) : { settle: async () => {} };
const { questions, search, halfOf, world } = await loadCorpus();
const reranker = new Reranker(client, search, "a2-rerank-retrieval");

// Optional A2b: a local cross-encoder (retrieval only).
type Scorer = (query: string, docs: string[]) => Promise<number[]>;
let xenc: Scorer | null = null;
if (typeof flags.xenc === "string") {
  const tf = await import(join(flags.xenc, "node_modules/@huggingface/transformers/dist/transformers.node.mjs"));
  tf.env.cacheDir = join(flags.xenc, "models");
  const id = "cross-encoder/ms-marco-MiniLM-L6-v2";
  const tok = await tf.AutoTokenizer.from_pretrained(id);
  const model = await tf.AutoModelForSequenceClassification.from_pretrained(id, { dtype: "fp32" });
  xenc = async (query, docs) => {
    const out: number[] = [];
    for (let i = 0; i < docs.length; i += 8) {
      const batch = docs.slice(i, i + 8);
      const inputs = tok(new Array(batch.length).fill(query), { text_pair: batch, padding: true, truncation: true, max_length: 512 });
      const { logits } = await model(inputs);
      out.push(...Array.from(logits.data as Float32Array));
    }
    return out;
  };
}

const rankOf = (order: string[], expected: string[]) => { const i = order.findIndex((s) => expected.includes(s)); return i < 0 ? null : i + 1; };
interface Row { qid: string; half: string; kind: string; source: string; positive: boolean; bm25_rank: number | null; a2_rank: number | null; a2b_rank: number | null; bm25_top3: string[]; a2_top3: string[]; a2b_top3: string[] | null; a2_filled: number; a2_error: string | null; pool: number; label_in_pool: boolean; bm25_top3_chars: number; a2_top3_chars: number }
const rows: Row[] = [];
try {
  for (const q of questions) {
    const pool = await search.bm25(q.issuer_id, q.query, PULL_DEPTH);
    const bm = pool.map((h) => h.section);
    const a2 = await reranker.order(q.issuer_id, q.question, q.query, 3, { qid: q.qid });
    const a2top = (await reranker.rerank(q.issuer_id, q.question, q.query, 3)).hits;
    let a2b: string[] | null = null;
    if (xenc) {
      const s = await xenc(q.question, pool.map((h) => `${h.heading}\n${h.text}`));
      a2b = pool.map((h, i) => ({ sec: h.section, s: s[i] })).sort((a, b) => b.s - a.s).map((x) => x.sec);
    }
    const chars = (secs: string[]) => secs.reduce((a, s) => a + (world.sectionText(`policy:${q.issuer_id}`, s)?.length ?? 0), 0);
    rows.push({ qid: q.qid, half: halfOf(q.qid), kind: q.kind, source: q.source, positive: q.expected.length > 0, bm25_rank: rankOf(bm, q.expected), a2_rank: rankOf(a2, q.expected), a2b_rank: a2b ? rankOf(a2b, q.expected) : null,
      bm25_top3: bm.slice(0, 3), a2_top3: a2top.map((h) => h.section), a2b_top3: a2b ? a2b.slice(0, 3) : null, a2_filled: (await reranker.rerank(q.issuer_id, q.question, q.query, 3)).filled, a2_error: (await reranker.rerank(q.issuer_id, q.question, q.query, 3)).error,
      pool: pool.length, label_in_pool: rankOf(bm, q.expected) !== null, bm25_top3_chars: chars(bm.slice(0, 3)), a2_top3_chars: chars(a2top.map((h) => h.section)) });
  }
} catch (e) {
  await shared.settle();
  if (e instanceof CapReached) { console.error(`stopped at the cap: ${e.message}`); process.exit(3); }
  throw e;
}

const hit = (rs: Row[], key: "bm25_rank" | "a2_rank" | "a2b_rank", k: number) => rs.filter((r) => r[key] !== null && r[key]! <= k).length;
const table: Record<string, unknown>[] = [];
const pos = rows.filter((r) => r.positive);
for (const [name, rs] of [["all", pos], ["tune", pos.filter((r) => r.half === "tune")], ["test", pos.filter((r) => r.half === "test")], ...["rofr", "assignment", "change_of_control", "cosale"].map((k) => [k, pos.filter((r) => r.kind === k)])] as [string, Row[]][]) {
  const t: Record<string, unknown> = { group: name, n: rs.length, label_in_pool20: rs.filter((r) => r.label_in_pool).length };
  for (const key of (xenc ? ["bm25_rank", "a2_rank", "a2b_rank"] : ["bm25_rank", "a2_rank"]) as ("bm25_rank" | "a2_rank" | "a2b_rank")[]) t[key.replace("_rank", "")] = { hit1: hit(rs, key, 1), hit3: hit(rs, key, 3), hit5: hit(rs, key, 5) };
  const top3 = (key: "a2_rank" | "a2b_rank") => { const b = rs.filter((r) => (r[key] ?? 99) <= 3 && !((r.bm25_rank ?? 99) <= 3)).length; const c = rs.filter((r) => !((r[key] ?? 99) <= 3) && (r.bm25_rank ?? 99) <= 3).length; return { only_arm: b, only_bm25: c, p: mcnemarExact(b, c) }; };
  t.mcnemar_hit3_a2_vs_bm25 = top3("a2_rank");
  if (xenc) t.mcnemar_hit3_a2b_vs_bm25 = top3("a2b_rank");
  table.push(t);
}
for (const t of table) console.log(JSON.stringify(t));
const charsMean = (k: "bm25_top3_chars" | "a2_top3_chars") => Math.round(rows.reduce((a, r) => a + r[k], 0) / rows.length);
console.log(`mean characters in the first 3 sections: BM25 ${charsMean("bm25_top3_chars")}, A2 ${charsMean("a2_top3_chars")}; A2 fills ${rows.reduce((a, r) => a + r.a2_filled, 0)}, errors ${rows.filter((r) => r.a2_error).length}`);

// ---- synthetic deciding sections --------------------------------------------------------
const syn = loadWorld();
const synSearch = await ClauseSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), syn, KEYWORD);
const synRerank = new Reranker(client, synSearch, "a2-rerank-synthetic");
const synthetic: Record<string, unknown> = {};
try {
  for (const split of ["dev", "visible-test"] as const) {
    let tot = 0, bmHit = 0, a2Hit = 0, checks = 0;
    const lost: string[] = [], gained: string[] = [];
    for (const d of loadSplits()[split].deals) {
      const plan = buildPlan(syn, `deal:${d}`, syn.manifest.as_of_date);
      for (const c of plan.checks) {
        if (!c.policy_query) continue;
        checks++;
        const n = Math.max(3, c.policy_sections.length);
        const bm = new Set((await synSearch.search(plan.issuer_id, c.policy_query, n)).map((h) => h.section));
        const a2 = new Set((await synRerank.rerank(plan.issuer_id, c.title, c.policy_query, n, { deal: d, check: c.id })).hits.map((h) => h.section));
        for (const s of c.policy_sections) {
          tot++;
          if (bm.has(s)) bmHit++;
          if (a2.has(s)) a2Hit++;
          if (bm.has(s) && !a2.has(s)) lost.push(`${d}/${c.id}/${s}`);
          if (!bm.has(s) && a2.has(s)) gained.push(`${d}/${c.id}/${s}`);
        }
      }
    }
    synthetic[split] = { checks, deciding_sections: tot, bm25: bmHit, a2: a2Hit, a2_lost: lost, a2_gained: gained };
    console.log(`${split}: ${checks} checks; deciding sections delivered BM25 ${bmHit}/${tot}, A2 ${a2Hit}/${tot}; lost ${lost.length}, gained ${gained.length}`);
  }
} catch (e) {
  await shared.settle();
  if (e instanceof CapReached) { console.error(`stopped at the cap: ${e.message}`); process.exit(3); }
  throw e;
}

await shared.settle();
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "retrieval.json"), `${JSON.stringify({ schema: "clarity-retrieval-round-retrieval/v1", git_sha: gitSha(), pull_depth: PULL_DEPTH, cross_encoder: xenc ? "cross-encoder/ms-marco-MiniLM-L6-v2 (fp32, max 512 tokens)" : null, round_spend_usd: Math.round(ledgerSpend() * 1e4) / 1e4, table, synthetic, rows }, null, 1)}\n`);
console.log(`round spend so far $${ledgerSpend().toFixed(4)}`);
