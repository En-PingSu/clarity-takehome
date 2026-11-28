/**
 * Retrieval-only comparison of fusion designs for B's hybrid search (realism.md, iteration 10).
 * No model calls, no answer key: the real tune half's labelled sections (hit@k of the fixed first
 * query; for a union, hit@5 is "among the 3 + 2 sections shown") and, on the synthetic dev split,
 * how many of each plan check's deciding sections the plan-step search delivers.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/fusion-probe.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, type SearchOptions } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { World } from "../../src/world/world.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import type { WorldData } from "../../src/world/types.js";
import { realismDir } from "./lib.js";
import { SPLIT_FILE } from "./split.js";

const mig = { migrationsDir: join(REPO_ROOT, "migrations") };
const R = realismDir();
const policies = JSON.parse(readFileSync(join(R, "real-rules/policies.json"), "utf8"));
const split = JSON.parse(readFileSync(SPLIT_FILE, "utf8"));
const qs: { qid: string; issuer_id: string; query: string; expected: string[] }[] = JSON.parse(readFileSync(join(R, "real-rules/questions.json"), "utf8")).filter((q: { qid: string; expected: string[] }) => split.tune.questions.includes(q.qid) && q.expected.length);
const rw = new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "x" }, playbook: "", issuers: [], policies, parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [] } as unknown as WorldData);
const syn = loadWorld();
const configs: [string, SearchOptions][] = [["rrf k1", { hybrid: true, fusion: "rrf", rrfK: 1 }], ["rrf k5", { hybrid: true, fusion: "rrf", rrfK: 5 }], ["rrf k10", { hybrid: true, fusion: "rrf", rrfK: 10 }], ["rrf k1 w0.5", { hybrid: true, fusion: "rrf", rrfK: 1, altWeight: 0.5 }], ["rrf k5 w0.5", { hybrid: true, fusion: "rrf", rrfK: 5, altWeight: 0.5 }], ["union +1", { hybrid: true, fusion: "union", extra: 1 }], ["union +2", { hybrid: true, fusion: "union", extra: 2 }], ["keyword", { hybrid: false }], ["rrf w1", { hybrid: true, fusion: "rrf" }], ["rrf w0.5", { hybrid: true, fusion: "rrf", altWeight: 0.5 }], ["rrf w0.3", { hybrid: true, fusion: "rrf", altWeight: 0.3 }], ["rrf new-terms w1", { hybrid: true, fusion: "rrf", altOnlyNewTerms: true }], ["rrf new-terms w0.5", { hybrid: true, fusion: "rrf", altOnlyNewTerms: true, altWeight: 0.5 }]];
for (const [name, opts] of configs) {
  const rs = await ClauseSearch.load(openNodeDb(":memory:", mig), rw, opts);
  let h1 = 0, h3 = 0, h5 = 0;
  for (const q of qs) {
    const hits = (await rs.search(q.issuer_id, q.query, opts.fusion === "union" ? 3 : 8)).map((h) => h.section);
    const i = hits.findIndex((x) => q.expected.includes(x));
    if (i === 0) h1++; if (i >= 0 && i < 3) h3++; if (i >= 0 && i < 5) h5++;
  }
  const ss = await ClauseSearch.load(openNodeDb(":memory:", mig), syn, opts);
  let hit = 0, tot = 0;
  for (const d of loadSplits().dev.deals) {
    const plan = buildPlan(syn, "deal:" + d, syn.manifest.as_of_date);
    for (const c of plan.checks) {
      if (!c.policy_query) continue;
      const got = new Set((await ss.search(plan.issuer_id, c.policy_query, Math.max(3, c.policy_sections.length))).map((h) => h.section));
      tot += c.policy_sections.length; hit += c.policy_sections.filter((s) => got.has(s)).length;
    }
  }
  console.log(name.padEnd(20), "real tune hit@1", h1, "hit@3", h3, "hit@5", h5, "| dev deciding sections", hit + "/" + tot);
}
