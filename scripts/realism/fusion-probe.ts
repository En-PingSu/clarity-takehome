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
import { ClauseSearch, FUSE_DEPTH, KEYWORD, type ClauseHit, type SearchOptions } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { broaderQuery } from "../../src/prototypes/proto-b/terms.js";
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
/** Reciprocal rank fusion (rejected for B): BM25 on the query and on the query in other words (k, other-words weight, or only the added words), fused by rank. */
interface RrfOptions { rrf: true; k?: number; altWeight?: number; altOnlyNewTerms?: boolean }
const rrfFuse = (lists: ClauseHit[][], k: number, weights: number[]): ClauseHit[] => {
  const by = new Map<string, { h: ClauseHit; s: number; first: number }>();
  lists.forEach((l, li) => l.forEach((h, i) => {
    const key = `${h.doc_id}#${h.section}`;
    const e = by.get(key) ?? { h, s: 0, first: li * 1_000 + i };
    e.s += weights[li] / (k + i + 1);
    by.set(key, e);
  }));
  return [...by.values()].sort((a, b) => b.s - a.s || a.first - b.first).map((e) => ({ ...e.h, score: -e.s }));
};
const rrfSearch = async (cs: ClauseSearch, o: RrfOptions, issuerId: string, query: string, limit: number): Promise<ClauseHit[]> => {
  const n = Math.max(1, Math.min(8, limit));
  const wider = broaderQuery(query);
  if (wider === query) return cs.bm25(issuerId, query, n);
  const alt = o.altOnlyNewTerms ? wider.slice(query.length).trim() : wider;
  return rrfFuse([await cs.bm25(issuerId, query, FUSE_DEPTH), await cs.bm25(issuerId, alt, FUSE_DEPTH)], o.k ?? 60, [1, o.altWeight ?? 1]).slice(0, n);
};
type Config = SearchOptions | RrfOptions;
const configs: [string, Config][] = [["rrf k1", { rrf: true, k: 1 }], ["rrf k5", { rrf: true, k: 5 }], ["rrf k10", { rrf: true, k: 10 }], ["rrf k1 w0.5", { rrf: true, k: 1, altWeight: 0.5 }], ["rrf k5 w0.5", { rrf: true, k: 5, altWeight: 0.5 }], ["union +1", { hybrid: true, extra: 1 }], ["union +2", { hybrid: true, extra: 2 }], ["keyword", { hybrid: false }], ["rrf w1", { rrf: true }], ["rrf w0.5", { rrf: true, altWeight: 0.5 }], ["rrf w0.3", { rrf: true, altWeight: 0.3 }], ["rrf new-terms w1", { rrf: true, altOnlyNewTerms: true }], ["rrf new-terms w0.5", { rrf: true, altOnlyNewTerms: true, altWeight: 0.5 }]];
const searcher = async (w: World, o: Config) => {
  const cs = await ClauseSearch.load(openNodeDb(":memory:", mig), w, "rrf" in o ? KEYWORD : o);
  return (issuerId: string, query: string, limit: number) => ("rrf" in o ? rrfSearch(cs, o, issuerId, query, limit) : cs.search(issuerId, query, limit));
};
for (const [name, opts] of configs) {
  const rs = await searcher(rw, opts);
  let h1 = 0, h3 = 0, h5 = 0;
  for (const q of qs) {
    const hits = (await rs(q.issuer_id, q.query, "hybrid" in opts && opts.hybrid ? 3 : 8)).map((h) => h.section);
    const i = hits.findIndex((x) => q.expected.includes(x));
    if (i === 0) h1++; if (i >= 0 && i < 3) h3++; if (i >= 0 && i < 5) h5++;
  }
  const ss = await searcher(syn, opts);
  let hit = 0, tot = 0;
  for (const d of loadSplits().dev.deals) {
    const plan = buildPlan(syn, "deal:" + d, syn.manifest.as_of_date);
    for (const c of plan.checks) {
      if (!c.policy_query) continue;
      const got = new Set((await ss(plan.issuer_id, c.policy_query, Math.max(3, c.policy_sections.length))).map((h) => h.section));
      tot += c.policy_sections.length; hit += c.policy_sections.filter((s) => got.has(s)).length;
    }
  }
  console.log(name.padEnd(20), "real tune hit@1", h1, "hit@3", h3, "hit@5", h5, "| dev deciding sections", hit + "/" + tot);
}
