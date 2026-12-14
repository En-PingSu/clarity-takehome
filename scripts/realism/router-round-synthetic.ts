/**
 * Router round, the synthetic gate (docs/evaluation/router-round-prereg.md, sections 5.3 and 6, condition 6):
 * on the synthetic dev and visible-test plan checks, how many deciding sections the router's plan-step
 * retrieval delivers against BM25's (B today), in 3 fresh rerank draws. The router sends the ROFR-family
 * checks (rofr_watch, rofr_deadline_record, post_rofr_window) through A2 (BM25 top 20 reranked by Haiku,
 * keep max(3, deciding sections), as retrieval-round-retrieval.ts did) and keeps BM25 for every other
 * check. A sensitivity also sends issuer_restrictions (T9) through A2. Retrieval only: no Sonnet call.
 *
 *   CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/router-round-synthetic.ts
 *
 * Writes eval/realism/router-round/synthetic.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, KEYWORD } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { gitSha } from "../lib/common.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { realismDir } from "./lib.js";
import { CapReached, Reranker } from "./retrieval-round-lib.js";
import { SYNTHETIC_A2_CHECKS, guard, openRound, record, refusalRetrying, roundSpend } from "./router-round-lib.js";

export const DRAWS = 3;
const SENSITIVITY_A2_CHECKS = [...SYNTHETIC_A2_CHECKS, "issuer_restrictions"];

type SplitResult = { checks: number; routed_checks: number; deciding_sections: number; bm25: number; router: number; lost: string[]; gained: string[]; rerank_errors: number; filled: number };

/** The gate for one draw: the router delivers at least BM25's deciding sections on every split. */
export const drawPasses = (r: Record<string, SplitResult>) => Object.values(r).every((s) => s.router >= s.bm25);

async function main() {
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
  const haiku = refusalRetrying(new Anthropic({ apiKey, maxRetries: 0 }));
  const syn = loadWorld();
  const synSearch = await ClauseSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), syn, KEYWORD);
  const round = await openRound("router-round-synthetic");
  const out: Record<string, unknown> = {};
  let stopped: string | null = null;
  try {
    for (let d = 1; d <= DRAWS; d++) {
      const rr = new Reranker(haiku, synSearch, `synthetic-rerank-d${d}`, { file: join(realismDir(), `synthetic-rerank-d${d}.json`), guard: (m, c, t, w) => guard(m, c, t, w), record: (e) => record(e) });
      const run = async (routed: readonly string[]) => {
        const res: Record<string, SplitResult> = {};
        for (const split of ["dev", "visible-test"] as const) {
          const s: SplitResult = { checks: 0, routed_checks: 0, deciding_sections: 0, bm25: 0, router: 0, lost: [], gained: [], rerank_errors: 0, filled: 0 };
          for (const deal of loadSplits()[split].deals) {
            const plan = buildPlan(syn, `deal:${deal}`, syn.manifest.as_of_date);
            for (const c of plan.checks) {
              if (!c.policy_query) continue;
              s.checks++;
              const n = Math.max(3, c.policy_sections.length);
              const bm = new Set((await synSearch.search(plan.issuer_id, c.policy_query, n)).map((h) => h.section));
              let router = bm;
              if (routed.includes(c.id)) {
                s.routed_checks++;
                const r = await rr.rerank(plan.issuer_id, c.title, c.policy_query, n, { deal, check: c.id, draw: d });
                if (r.error && !r.error.startsWith("pool no larger")) s.rerank_errors++;
                s.filled += r.filled;
                router = new Set(r.hits.map((h) => h.section));
              }
              for (const sec of c.policy_sections) {
                s.deciding_sections++;
                if (bm.has(sec)) s.bm25++;
                if (router.has(sec)) s.router++;
                if (bm.has(sec) && !router.has(sec)) s.lost.push(`${deal}/${c.id}/${sec}`);
                if (!bm.has(sec) && router.has(sec)) s.gained.push(`${deal}/${c.id}/${sec}`);
              }
            }
          }
          res[split] = s;
        }
        return res;
      };
      const registered = await run(SYNTHETIC_A2_CHECKS);
      const sensitivity = await run(SENSITIVITY_A2_CHECKS);
      out[`d${d}`] = { registered, passes: drawPasses(registered), sensitivity_t9_to_a2: sensitivity, sensitivity_passes: drawPasses(sensitivity) };
      for (const [name, r] of [["registered", registered], ["with T9", sensitivity]] as const) console.log(`d${d} ${name}: ${Object.entries(r).map(([k, s]) => `${k} BM25 ${s.bm25}/${s.deciding_sections}, router ${s.router} (lost ${s.lost.length}, gained ${s.gained.length}, errors ${s.rerank_errors})`).join("; ")}`);
    }
  } catch (e) {
    if (!(e instanceof CapReached)) throw e;
    stopped = e.message;
  } finally {
    const spent = await round.finish();
    console.log(`this invocation $${spent.toFixed(4)}, round $${roundSpend().toFixed(4)}`);
  }
  const draws = Object.values(out) as { passes: boolean }[];
  const gate = { passes: !stopped && draws.length === DRAWS && draws.every((x) => x.passes), rule: "condition 6: in each of 3 fresh rerank draws, the router's deciding sections delivered are at least BM25's on dev and on visible-test" };
  mkdirSync(join(REPO_ROOT, "eval/realism/router-round"), { recursive: true });
  const file = join(REPO_ROOT, "eval/realism/router-round/synthetic.json");
  writeFileSync(file, `${JSON.stringify({ schema: "clarity-router-round-synthetic/v1", git_sha: gitSha(), routed_checks: SYNTHETIC_A2_CHECKS, sensitivity_routed_checks: SENSITIVITY_A2_CHECKS, stopped, gate, draws: out }, null, 1)}\n`);
  console.log(`gate ${gate.passes ? "passes" : "fails"}; wrote ${file}`);
  if (stopped) process.exit(3);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
