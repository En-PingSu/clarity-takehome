/**
 * Graph experiment, round 2, retrieval only (no model calls here): the variants frozen in
 * docs/evaluation/graph-experiment.md entry 3, each against a same-size BM25 control, on the
 * tune half, the test half and all 63 questions.
 *
 *   CLARITY_REALISM_DIR=/outside/repo CLARITY_GRAPH_DIR=/outside/repo/graph npx tsx scripts/graph/graph-eval-r2.ts --half tune   # tune only, kept outside the repo
 *   CLARITY_REALISM_DIR=/outside/repo CLARITY_GRAPH_DIR=/outside/repo/graph npx tsx scripts/graph/graph-eval-r2.ts               # all halves, eval/graph/graph-retrieval-r2.json
 *
 * Variants (all start from B's ClauseSearch top 3, `fts3`):
 *   parts-cap3    round 1's one hop plus next_part links between /pN parts, at most 3 added (capByQuery)
 *   whole         each top-3 hit replaced by its whole section (base and every part)
 *   terms-cap3    defined terms whose name matches the question; their defining and using sections, at most 3
 *   rights-cap3   the model-built rights / triggers whose name matches the question; their sections, at most 3
 *   hop1cap3      round 1's capped variant, for reference on the halves
 *   ftsK:<v>      control: FTS5 top 3 + the number of sections <v> added for that question
 * Gate (frozen): a variant earns a citation run only with strictly more id hits than its control on tune.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeQuote } from "../../src/findings/evidence.js";
import type { ModelEdge } from "../../src/graph/round2.js";
import { GRAPH_VARIANTS, Round2Retriever } from "../../src/graph/round2-retriever.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import type { IssuerPolicy } from "../../src/world/types.js";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR, realismDir } from "../realism/lib.js";
import type { Question } from "../realism/build-real-rules.js";
import { graphDir } from "./build-rights.js";

const { flags } = parseArgs();
const ONLY_HALF = typeof flags.half === "string" ? flags.half : null;
const dir = join(realismDir(), "real-rules");
const policies = JSON.parse(readFileSync(join(dir, "policies.json"), "utf8")) as IssuerPolicy[];
const questions = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as Question[];
const splitPath = join(REALISM_REPO_DIR, "real-rules-split.json");
if (!existsSync(splitPath)) throw new Error(`round 2 needs the tune/test split at ${splitPath}`);
const split = JSON.parse(readFileSync(splitPath, "utf8")) as { tune: { questions: string[] }; test: { questions: string[] } };
const halfOf = (qid: string) => (split.tune.questions.includes(qid) ? "tune" : split.test.questions.includes(qid) ? "test" : "none");
const rightsFile = JSON.parse(readFileSync(join(graphDir(), "rights-edges.json"), "utf8")) as { run_id: string; model: string; edges: ModelEdge[] };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

// ---- the frozen variants (src/graph/round2-retriever.ts) ----------------------------------------------------
const retriever = await Round2Retriever.create(policies, rightsFile.edges);
const textOf = new Map(policies.flatMap((p) => p.sections.map((s) => [`${p.issuer_id}#${s.section}`, s.text] as const)));
const needles = (q: Question) => q.excerpts.map((e) => normalizeQuote(e.text.replace(/\.\.\.$/, "")).slice(0, 100)).filter((n) => n.length >= 20);
const textHit = (q: Question, ss: string[]) => needles(q).some((n) => ss.some((s) => normalizeQuote(textOf.get(`${q.issuer_id}#${s}`) ?? "").includes(n)));
interface Cell { sections: string[]; added: number; chars: number; id_hit: boolean; text_hit: boolean; position: number | null }
interface PerQ { qid: string; half: string; source: string; kind: string; positive: boolean; fts_rank: number | null; matched_terms: string[]; matched_rights: string[]; parts_sql_equals_cypher: boolean; cells: Record<string, Cell> }
const perQ: PerQ[] = [];
for (const q of questions) {
  const r = await retriever.sets(q.issuer_id, q.question, q.query);
  const cell = (ss: string[], added: number): Cell => {
    const pos = ss.findIndex((s) => q.expected.includes(s));
    return { sections: ss, added, chars: ss.reduce((a, s) => a + (textOf.get(`${q.issuer_id}#${s}`)?.length ?? 0), 0), id_hit: pos >= 0, text_hit: q.expected.length ? textHit(q, ss) : false, position: pos >= 0 ? pos + 1 : null };
  };
  const cells: Record<string, Cell> = { fts3: cell(r.top3, 0) };
  for (const v of GRAPH_VARIANTS) {
    const added = Math.max(0, r.sets[v].length - 3);
    cells[v] = cell(r.sets[v], added);
    cells[`ftsK:${v}`] = cell(r.controls[v], added);
  }
  const fr = r.ranking.findIndex((x) => q.expected.includes(x.section));
  perQ.push({ qid: q.qid, half: halfOf(q.qid), source: q.source, kind: q.kind, positive: q.expected.length > 0, fts_rank: fr >= 0 ? fr + 1 : null, matched_terms: r.matched_terms, matched_rights: r.matched_rights, parts_sql_equals_cypher: r.parts_sql_equals_cypher, cells });
}
const nextPartEdges = retriever.partGraphs.reduce((a, g) => a + g.stats.edges.next_part, 0);
await retriever.close();

// ---- summaries --------------------------------------------------------------------------------------------
const NAMES = ["fts3", ...GRAPH_VARIANTS.flatMap((v) => [v, `ftsK:${v}`])];
const halves = ONLY_HALF ? [ONLY_HALF] : ["tune", "test", "all"];
const inHalf = (h: string) => (r: PerQ) => h === "all" || r.half === h;
const summary = Object.fromEntries(halves.map((h) => {
  const pos = perQ.filter((r) => r.positive && inHalf(h)(r));
  const neg = perQ.filter((r) => !r.positive && inHalf(h)(r));
  return [h, {
    positives: pos.length, negatives: neg.length,
    variants: Object.fromEntries(NAMES.map((v) => [v, {
      id_hit: pos.filter((r) => r.cells[v].id_hit).length, text_hit: pos.filter((r) => r.cells[v].text_hit).length,
      mean_sections: r3(pos.reduce((a, r) => a + r.cells[v].sections.length, 0) / (pos.length || 1)),
      mean_chars: Math.round(pos.reduce((a, r) => a + r.cells[v].chars, 0) / (pos.length || 1)),
      negatives_mean_added: r3(neg.reduce((a, r) => a + r.cells[v].added, 0) / (neg.length || 1)),
    }])),
    against_control: Object.fromEntries(GRAPH_VARIANTS.map((v) => [v, {
      variant_only: pos.filter((r) => r.cells[v].id_hit && !r.cells[`ftsK:${v}`].id_hit).map((r) => ({ qid: r.qid, fts_rank: r.fts_rank, position: r.cells[v].position })),
      control_only: pos.filter((r) => !r.cells[v].id_hit && r.cells[`ftsK:${v}`].id_hit).map((r) => ({ qid: r.qid, fts_rank: r.fts_rank, position: r.cells[`ftsK:${v}`].position })),
    }])),
    against_fts3: Object.fromEntries(NAMES.filter((v) => v !== "fts3").map((v) => [v, {
      improved: pos.filter((r) => !r.cells.fts3.id_hit && r.cells[v].id_hit).map((r) => ({ qid: r.qid, fts_rank: r.fts_rank, position: r.cells[v].position })),
      regressed: pos.filter((r) => r.cells.fts3.id_hit && !r.cells[v].id_hit).map((r) => ({ qid: r.qid, fts_rank: r.fts_rank })),
    }])),
  }];
}));
type Sum = { variants: Record<string, { id_hit: number }> };
const tuneSum = summary.tune as Sum | undefined;
const gate = tuneSum ? Object.fromEntries(GRAPH_VARIANTS.filter((v) => v !== "hop1cap3").map((v) => [v, { tune_variant: tuneSum.variants[v].id_hit, tune_control: tuneSum.variants[`ftsK:${v}`].id_hit, passes: tuneSum.variants[v].id_hit > tuneSum.variants[`ftsK:${v}`].id_hit }])) : null;
const out = {
  schema: "clarity-graph-retrieval-r2/v1",
  note: "Round 2, retrieval only. Variants, controls and gate frozen in docs/evaluation/graph-experiment.md entry 3 before any round-2 result. hop1cap3 is round 1's variant, shown on the halves for reference.",
  split: { file: "eval/realism/real-rules-split.json", tune: split.tune.questions.length, test: split.test.questions.length },
  halves_reported: halves,
  model_layer: { run_id: rightsFile.run_id, model: rightsFile.model, edges: rightsFile.edges.length, origin: "model" },
  graph: { next_part_edges: nextPartEdges },
  checks: { parts_one_hop_sql_equals_cypher: `${perQ.filter((r) => r.parts_sql_equals_cypher).length} of ${perQ.length}` },
  gate, summary,
  per_question: perQ.filter((r) => halves.includes("all") || halves.includes(r.half)).map(({ cells, ...r }) => ({ ...r, cells: Object.fromEntries(Object.entries(cells).map(([k, c]) => [k, { n: c.sections.length, chars: c.chars, id_hit: c.id_hit, text_hit: c.text_hit, position: c.position }])) })),
};
const target = ONLY_HALF ? join(graphDir(), `graph-retrieval-r2-${ONLY_HALF}.json`) : join(REPO_ROOT, "eval/graph/graph-retrieval-r2.json");
mkdirSync(join(REPO_ROOT, "eval/graph"), { recursive: true });
writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`);
for (const h of halves) {
  const s = summary[h] as { positives: number; variants: Record<string, { id_hit: number; text_hit: number; mean_sections: number; mean_chars: number; negatives_mean_added: number }>; against_control: Record<string, unknown> };
  console.log(`\n[${h}] positives ${s.positives}\n| Variant | id hit | text hit | sections | chars | added on negatives |\n|---|---|---|---|---|---|`);
  for (const v of NAMES) console.log(`| ${v} | ${s.variants[v].id_hit} | ${s.variants[v].text_hit} | ${s.variants[v].mean_sections} | ${s.variants[v].mean_chars} | ${s.variants[v].negatives_mean_added} |`);
  console.log("against control:", JSON.stringify(s.against_control));
}
console.log("\ngate:", JSON.stringify(gate), "\nchecks:", JSON.stringify(out.checks), "next_part edges:", out.graph.next_part_edges);
