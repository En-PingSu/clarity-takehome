/**
 * Retrieval-only probe of a dense (embedding) retriever for B's hybrid search (realism.md,
 * iteration 10). No model API calls, no answer key beyond the labelled sections' ranks.
 *
 * The embedding model is the Universal Sentence Encoder lite packaged for npm by EnergeticAI
 * (@energetic-ai/embeddings, @energetic-ai/model-embeddings-en 0.2.0, Apache-2.0: the weights
 * ship inside the npm package, so nothing downloads from another host). It is NOT a dependency
 * of this repo: install it outside the repo and point CLARITY_EMBED_DIR there.
 *
 *   mkdir -p /outside/embed && cd /outside/embed && npm init -y && npm install --ignore-scripts \
 *     @energetic-ai/core@0.2.0 @energetic-ai/embeddings@0.2.0 @energetic-ai/model-embeddings-en@0.2.0
 *   CLARITY_REALISM_DIR=/outside/repo CLARITY_EMBED_DIR=/outside/embed npx tsx scripts/realism/dense-probe.ts [tune|test]
 *
 * Compares, on one half's positives: BM25 on the fixed first query; BM25 on the question as
 * written; BM25 on the query in other words (terms.ts); dense (cosine of the question against
 * each section, heading and first 2,000 characters); and their reciprocal rank fusions.
 * Embeddings are cached in $CLARITY_REALISM_DIR/emb-cache.json.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch } from "../../src/prototypes/proto-b/clause-search.js";
import { broaderQuery } from "../../src/prototypes/proto-b/terms.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import type { IssuerPolicy, WorldData } from "../../src/world/types.js";
import { World } from "../../src/world/world.js";
import { realismDir } from "./lib.js";
import { loadSplit } from "./split.js";

const embedDir = process.env.CLARITY_EMBED_DIR;
if (!embedDir) { console.error("set CLARITY_EMBED_DIR to the folder where the EnergeticAI packages are installed (outside the repo)"); process.exit(2); }
const req = createRequire(join(embedDir, "package.json"));
const { initModel } = req("@energetic-ai/embeddings") as { initModel: (s: unknown) => Promise<{ embed(t: string): Promise<number[]> }> };
const { modelSource } = req("@energetic-ai/model-embeddings-en") as { modelSource: unknown };

const R = realismDir();
const half = (process.argv[2] ?? "tune") as "tune" | "test";
const policies = JSON.parse(readFileSync(join(R, "real-rules/policies.json"), "utf8")) as IssuerPolicy[];
const inHalf = new Set(loadSplit()[half].questions);
const qs = (JSON.parse(readFileSync(join(R, "real-rules/questions.json"), "utf8")) as { qid: string; issuer_id: string; kind: string; question: string; query: string; expected: string[] }[])
  .filter((q) => inHalf.has(q.qid) && q.expected.length);
const world = new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "real-rules" }, playbook: "", issuers: [], policies, parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [] } as unknown as WorldData);
const search = await ClauseSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), world, { hybrid: false });
const model = await initModel(modelSource);
const cachePath = join(R, "emb-cache.json");
const cache: Record<string, number[]> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : {};
const emb = async (key: string, text: string) => (cache[key] ??= await model.embed(text.slice(0, 2_000)));
const cos = (a: number[], b: number[]) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return d / Math.sqrt(x * y); };
const rrf = (lists: string[][], k = 60) => { const s = new Map<string, number>(); for (const l of lists) l.forEach((id, i) => s.set(id, (s.get(id) ?? 0) + 1 / (k + i + 1))); return [...s.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id); };
const t0 = Date.now();
const rows: Record<string, string | number | null>[] = [];
for (const q of qs) {
  const p = policies.find((x) => x.issuer_id === q.issuer_id)!;
  const ids = async (text: string) => (await search.search(q.issuer_id, text, 8)).map((h) => h.section);
  const bm = await ids(q.query);
  const bmQ = await ids(q.question);
  const bmX = await ids(broaderQuery(q.query));
  const qe = await emb(`q:${q.question}`, q.question);
  const scored: [string, number][] = [];
  for (const s of p.sections) scored.push([s.section, cos(qe, await emb(`${q.issuer_id}:${s.section}`, `${s.heading}\n${s.text}`))]);
  const dense = scored.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([id]) => id);
  const lists: Record<string, string[]> = { bm25: bm, bm25_question: bmQ, bm25_other_words: bmX, dense, rrf_bm25_other_words: rrf([bm, bmX]), rrf_bm25_dense: rrf([bm, dense]), rrf_all: rrf([bm, bmQ, bmX, dense]) };
  rows.push({ qid: q.qid, ...Object.fromEntries(Object.entries(lists).map(([k, l]) => { const i = l.findIndex((x) => q.expected.includes(x)); return [k, i < 0 ? null : i + 1]; })) });
}
writeFileSync(cachePath, JSON.stringify(cache));
console.log(`${half}: ${rows.length} positives; ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const k of Object.keys(rows[0]).filter((x) => x !== "qid")) {
  const at = (n: number) => rows.filter((r) => typeof r[k] === "number" && (r[k] as number) <= n).length;
  console.log(`${k.padEnd(24)} hit@1 ${at(1)}  hit@3 ${at(3)}  hit@5 ${at(5)}`);
}
