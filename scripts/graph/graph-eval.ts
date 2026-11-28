/**
 * Graph experiment, retrieval only (no model calls, $0): does following one hop of the
 * code-built link graph from B's top 3 put the labelled clause in front of the model
 * more often than B's FTS5 search alone, and at what prompt size and latency?
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/graph/graph-eval.ts [--split <real-rules-split.json>] [--reps 20]
 *
 * Inputs: the 31 segmented real agreements and the 63 questions built by
 * scripts/realism/build-real-rules.ts (outside the repo), the 12 synthetic policies
 * (data/world), and B's committed citation results (eval/realism/real-rules-results*.json)
 * for the retrieval-miss / reading-miss table.
 *
 * Variants, fixed before the first run (docs/evaluation/graph-experiment.md):
 *   fts3          B's ClauseSearch top 3 (B's default limit): the baseline
 *   hop1          fts3 plus every one-hop neighbour of the 3 hits
 *   hop1cap3      fts3 plus at most 3 neighbours (query-matching first)
 *   ftsK:hop1     control: FTS top (3 + the number hop1 added), per question
 *   ftsK:cap3     control: FTS top (3 + the number hop1cap3 added), per question
 * A control answers "would simply taking more BM25 hits, at the same prompt size, do as well?"
 *
 * Two hit layers per question:
 *   id hit    a labelled section id is in the returned set;
 *   text hit  the labelled text (the committed excerpt of each labelled span, first 100
 *             normalized characters) is inside a returned section's text, whatever its id.
 *
 * Writes eval/graph/graph-retrieval.json and prints the tables for the doc.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { normalizeQuote } from "../../src/findings/evidence.js";
import { buildPolicyGraph, verifyEdges, type PolicyGraph } from "../../src/graph/extract.js";
import { capByQuery, dedupe, fullRanking } from "../../src/graph/expand.js";
import { GraphDb } from "../../src/graph/graph-db.js";
import { loadLinks, oneHop, reachable, type Neighbour } from "../../src/graph/link-table.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch } from "../../src/prototypes/proto-b/clause-search.js";
import { REPO_ROOT, loadWorldData } from "../../src/world/load-node.js";
import type { IssuerPolicy, WorldData } from "../../src/world/types.js";
import { World } from "../../src/world/world.js";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR, realismDir } from "../realism/lib.js";
import type { Question } from "../realism/build-real-rules.js";

const { flags } = parseArgs();
const REPS = Number(flags.reps ?? 20);
const OUT_DIR = join(REPO_ROOT, "eval/graph");
const dir = join(realismDir(), "real-rules");
const policies = JSON.parse(readFileSync(join(dir, "policies.json"), "utf8")) as IssuerPolicy[];
const questions = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as Question[];
const synthetic = loadWorldData().policies;

// ---- split (the other worker's tune/test halves, when present) ---------------------------
const splitPath = typeof flags.split === "string" ? flags.split : join(REALISM_REPO_DIR, "real-rules-split.json");
const split = existsSync(splitPath) ? (JSON.parse(readFileSync(splitPath, "utf8")) as { tune: { questions: string[] }; test: { questions: string[] } }) : null;
const halfOf = (qid: string) => (split ? (split.tune.questions.includes(qid) ? "tune" : split.test.questions.includes(qid) ? "test" : "none") : "all");

// ---- timing helpers -------------------------------------------------------------------------
const pctl = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const r3 = (x: number) => Math.round(x * 1000) / 1000;
async function timeIt<T>(f: () => Promise<T>): Promise<[T, number]> { const t = performance.now(); const v = await f(); return [v, performance.now() - t]; }

// ---- 1. build the graphs (code only) --------------------------------------------------------
function buildAll(ps: IssuerPolicy[]) {
  const times: number[] = [];
  let graphs: PolicyGraph[] = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); graphs = ps.map((p) => buildPolicyGraph(p)); times.push(performance.now() - t); }
  const bad = graphs.flatMap((g, i) => verifyEdges(ps[i], g.edges));
  const sum = (f: (g: PolicyGraph) => number) => graphs.reduce((a, g) => a + f(g), 0);
  const edges = sum((g) => g.edges.length);
  return {
    graphs,
    stats: {
      documents: ps.length, sections: sum((g) => g.stats.sections), terms: sum((g) => g.stats.terms), edges,
      by_kind: Object.fromEntries((["contains", "defines", "uses", "refers", "amends"] as const).map((k) => [k, sum((g) => g.stats.edges[k])])),
      edges_per_document: { mean: r3(edges / ps.length), min: Math.min(...graphs.map((g) => g.edges.length)), max: Math.max(...graphs.map((g) => g.edges.length)) },
      edges_per_section: r3(edges / sum((g) => g.stats.sections)),
      cross_references: { resolved: sum((g) => g.stats.edges.refers + g.stats.edges.amends), unresolved: sum((g) => g.stats.unresolved_refs), external_skipped: sum((g) => g.stats.external_refs) },
      resolution: Object.fromEntries(["exact", "ancestor", "group", "inner"].map((h) => [h, graphs.flatMap((g) => g.edges).filter((e) => e.resolved === h).length])),
      model_edges: 0,
      quote_rejected_at_build: sum((g) => g.stats.rejected_quotes),
      quote_recheck_failures: bad.length,
      build_ms_median_of_5: r3(pctl(times, 0.5)),
    },
  };
}
const syn = buildAll(synthetic);
const real = buildAll(policies);

// ---- 2. the two stores ------------------------------------------------------------------------
const world = new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "real-rules" }, playbook: "", issuers: [], policies, parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [] } as unknown as WorldData);
const db = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
const search = await ClauseSearch.load(db, world);
const [linkRows, linkLoadMs] = await timeIt(() => loadLinks(db, real.graphs));
const [gdb, gdbLoadMs] = await timeIt(() => GraphDb.create(real.graphs));
const gdbCount = await gdb.count();

// ---- 3. committed citation outcomes (strict rule, scripts/realism/report.ts) --------------------
interface Cite { qid: string; positive: boolean; correct: number; citations: number; outcome: string; searches?: number }
const readCites = (f: string) => (JSON.parse(readFileSync(join(REALISM_REPO_DIR, f), "utf8")) as { citation: Cite[] }).citation;
const cuadFull = readCites("real-rules-results.json");
const cuadRetry = readCites("real-rules-results-retry.json");
const cites = new Map<string, Cite>([...cuadFull.map((r) => cuadRetry.find((x) => x.qid === r.qid) ?? r), ...readCites("real-rules-results-edgar.json")].map((r) => [r.qid, r]));
const strictFound = (r: Cite | undefined) => Boolean(r && r.positive && r.correct > 0 && r.correct >= r.citations - r.correct);

// ---- 4. per question --------------------------------------------------------------------------
type VariantName = "fts3" | "hop1" | "hop1cap3" | "ftsK:hop1" | "ftsK:cap3";
const VARIANTS: VariantName[] = ["fts3", "hop1", "hop1cap3", "ftsK:hop1", "ftsK:cap3"];
const textOf = new Map(policies.flatMap((p) => p.sections.map((s) => [`${p.issuer_id}#${s.section}`, s.text] as const)));
const needles = (q: Question) => q.excerpts.map((e) => normalizeQuote(e.text.replace(/\.\.\.$/, "")).slice(0, 100)).filter((n) => n.length >= 20);
const textHit = (q: Question, sections: string[]) => needles(q).some((n) => sections.some((s) => normalizeQuote(textOf.get(`${q.issuer_id}#${s}`) ?? "").includes(n)));

interface PerQ {
  qid: string; half: string; source: string; kind: string; positive: boolean; expected: string[];
  fts_rank: number | null; cited_strict: boolean | null; needles_found_in_policy: boolean | null;
  variants: Record<VariantName, { sections: string[]; chars: number; id_hit: boolean; text_hit: boolean; label_position: number | null; label_via: string | null }>;
  neighbours: number; sql_equals_cypher: boolean;
  /** Diagnostic only (never used to retrieve): fewest hops from a top-3 hit to a labelled section in the undirected section graph. */
  label_hops: number | null;
  ball: { r1: number; r2: number; r3: number };
}
/** Undirected section adjacency per document: contains / refers / amends both ways, and definer <-> user of a term. */
const adjacency = new Map<string, Map<string, Set<string>>>();
for (const g of real.graphs) {
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { if (a === b) return; (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b); (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a); };
  const definers = new Map<string, string[]>();
  for (const e of g.edges) if (e.kind === "defines") definers.set(e.dst, [...(definers.get(e.dst) ?? []), e.src]);
  for (const e of g.edges) {
    if (e.kind === "uses") for (const d of definers.get(e.dst) ?? []) link(e.src, d);
    else if (e.kind !== "defines") link(e.src, e.dst);
  }
  adjacency.set(g.issuer_id, adj);
}
/** Size of the undirected ball of radius r around the start set (start excluded): the prompt cost of an r-hop expansion with every edge kind. */
function ballSize(issuer: string, start: string[], r: number): number {
  const adj = adjacency.get(issuer)!;
  const seen = new Set(start);
  let frontier = new Set(start);
  for (let d = 0; d < r; d++) {
    const next = new Set<string>();
    for (const s of frontier) for (const n of adj.get(s) ?? []) if (!seen.has(n)) { seen.add(n); next.add(n); }
    frontier = next;
  }
  return seen.size - new Set(start).size;
}
function labelHops(issuer: string, start: string[], targets: string[], max = 6): number | null {
  const adj = adjacency.get(issuer)!;
  let frontier = new Set(start);
  const seen = new Set(start);
  for (let d = 0; d <= max; d++) {
    if ([...frontier].some((s) => targets.includes(s))) return d;
    const next = new Set<string>();
    for (const s of frontier) for (const n of adj.get(s) ?? []) if (!seen.has(n)) { seen.add(n); next.add(n); }
    frontier = next;
  }
  return null;
}
const perQ: PerQ[] = [];
const lat = { fts: [] as number[], sql_hop: [] as number[], cypher_hop: [] as number[] };
for (const q of questions) {
  const top3 = (await search.search(q.issuer_id, q.query, 3)).map((h) => h.section);
  const ranking = await fullRanking(db, q.issuer_id, q.query);
  if (ranking.slice(0, 3).map((r) => r.section).join() !== top3.join()) throw new Error(`${q.qid}: full ranking disagrees with ClauseSearch's top 3`);
  const doc = `policy:${q.issuer_id}`;
  const sqlN = await oneHop(db, doc, top3);
  const cyN = await gdb.oneHop(doc, top3);
  const same = JSON.stringify(sqlN) === JSON.stringify(cyN);
  for (let i = 0; i < REPS; i++) {
    lat.fts.push((await timeIt(() => search.search(q.issuer_id, q.query, 3)))[1]);
    lat.sql_hop.push((await timeIt(() => oneHop(db, doc, top3)))[1]);
    lat.cypher_hop.push((await timeIt(() => gdb.oneHop(doc, top3)))[1]);
  }
  const all = dedupe(sqlN);
  const cap = capByQuery(sqlN, ranking, 3);
  const rankAll = ranking.map((r) => r.section);
  const viaOf = new Map<string, Neighbour>(all.map((n) => [n.section, n]));
  const sets: Record<VariantName, string[]> = {
    fts3: top3,
    hop1: [...top3, ...all.map((n) => n.section)],
    hop1cap3: [...top3, ...cap.map((n) => n.section)],
    "ftsK:hop1": rankAll.slice(0, 3 + all.length),
    "ftsK:cap3": rankAll.slice(0, 3 + cap.length),
  };
  const ftsRank = rankAll.findIndex((s) => q.expected.includes(s));
  const variants = Object.fromEntries(VARIANTS.map((v) => {
    const ss = sets[v];
    const pos = ss.findIndex((s) => q.expected.includes(s));
    const isHop = v === "hop1" || v === "hop1cap3";
    return [v, {
      sections: ss, chars: ss.reduce((a, s) => a + (textOf.get(`${q.issuer_id}#${s}`)?.length ?? 0), 0),
      id_hit: pos >= 0, text_hit: q.expected.length ? textHit(q, ss) : false, label_position: pos >= 0 ? pos + 1 : null,
      label_via: pos >= 3 && isHop ? `${viaOf.get(ss[pos])!.via} from ${viaOf.get(ss[pos])!.from}` : pos >= 0 && pos < 3 ? "fts" : null,
    }];
  })) as PerQ["variants"];
  perQ.push({
    qid: q.qid, half: halfOf(q.qid), source: q.source, kind: q.kind, positive: q.expected.length > 0, expected: q.expected,
    fts_rank: ftsRank >= 0 ? ftsRank + 1 : null, cited_strict: q.expected.length ? strictFound(cites.get(q.qid)) : null,
    needles_found_in_policy: q.expected.length ? textHit(q, policies.find((p) => p.issuer_id === q.issuer_id)!.sections.map((s) => s.section)) : null,
    variants, neighbours: all.length, sql_equals_cypher: same,
    label_hops: q.expected.length ? labelHops(q.issuer_id, top3, q.expected) : null,
    ball: { r1: ballSize(q.issuer_id, top3, 1), r2: ballSize(q.issuer_id, top3, 2), r3: ballSize(q.issuer_id, top3, 3) },
  });
}

// ---- 5. hop depth: reachable set and latency, both stores ---------------------------------------
const depth: Record<string, unknown>[] = [];
for (const d of [1, 2, 3, 4]) {
  const sizes: number[] = [];
  const tSql: number[] = [];
  const tCy: number[] = [];
  let agree = 0;
  for (const q of questions) {
    const top3 = (await search.search(q.issuer_id, q.query, 3)).map((h) => h.section);
    const doc = `policy:${q.issuer_id}`;
    const [a, ta] = await timeIt(() => reachable(db, doc, top3, d));
    const [b, tb] = await timeIt(() => gdb.reachable(doc, top3, d));
    if (JSON.stringify(a) === JSON.stringify(b)) agree++;
    sizes.push(a.length); tSql.push(ta); tCy.push(tb);
  }
  depth.push({ depth: d, reachable_mean: r3(sizes.reduce((x, y) => x + y, 0) / sizes.length), reachable_max: Math.max(...sizes), sql_p50_ms: r3(pctl(tSql, 0.5)), sql_p95_ms: r3(pctl(tSql, 0.95)), cypher_p50_ms: r3(pctl(tCy, 0.5)), cypher_p95_ms: r3(pctl(tCy, 0.95)), stores_agree: `${agree} of ${questions.length}` });
}
await gdb.close();

// ---- 6. summaries --------------------------------------------------------------------------------
const pos = perQ.filter((r) => r.positive);
const halves = split ? ["tune", "test", "all"] : ["all"];
const inHalf = (h: string) => (r: PerQ) => h === "all" || r.half === h;
const groupKeys = [...new Set(pos.map((r) => `${r.source}/${r.kind}`))].sort();
const summary = Object.fromEntries(halves.map((h) => {
  const rs = pos.filter(inHalf(h));
  const row = (xs: PerQ[]) => Object.fromEntries(VARIANTS.map((v) => [v, {
    id_hit: xs.filter((r) => r.variants[v].id_hit).length, text_hit: xs.filter((r) => r.variants[v].text_hit).length,
    mean_sections: r3(xs.reduce((a, r) => a + r.variants[v].sections.length, 0) / (xs.length || 1)),
    mean_chars: Math.round(xs.reduce((a, r) => a + r.variants[v].chars, 0) / (xs.length || 1)),
  }]));
  return [h, { questions: rs.length, all: row(rs), by_group: Object.fromEntries(groupKeys.map((g) => [g, { questions: rs.filter((r) => `${r.source}/${r.kind}` === g).length, ...row(rs.filter((r) => `${r.source}/${r.kind}` === g)) }])) }];
}));
const twoByTwo = Object.fromEntries(VARIANTS.map((v) => {
  const cell = (inSet: boolean, cited: boolean) => pos.filter((r) => r.variants[v].id_hit === inSet && r.cited_strict === cited).map((r) => r.qid);
  return [v, { in_set_cited: cell(true, true).length, in_set_not_cited: cell(true, false), not_in_set_cited: cell(false, true), not_in_set_not_cited: cell(false, false) }];
}));
const flips = Object.fromEntries((["hop1", "hop1cap3", "ftsK:hop1", "ftsK:cap3"] as VariantName[]).map((v) => [v, {
  improved: pos.filter((r) => !r.variants.fts3.id_hit && r.variants[v].id_hit).map((r) => ({ qid: r.qid, half: r.half, fts_rank: r.fts_rank, position: r.variants[v].label_position, via: r.variants[v].label_via, added: r.variants[v].sections.length - 3 })),
  regressed: pos.filter((r) => r.variants.fts3.id_hit && !r.variants[v].id_hit).map((r) => ({ qid: r.qid, fts_rank: r.fts_rank })),
}]));
const labelHopsHist = Object.fromEntries([...new Set(pos.map((r) => String(r.label_hops)))].sort().map((h) => [h, pos.filter((r) => String(r.label_hops) === h).map((r) => r.qid)]));
const negatives = perQ.filter((r) => !r.positive).map((r) => ({ qid: r.qid, added_hop1: r.variants.hop1.sections.length - 3, added_cap3: r.variants.hop1cap3.sections.length - 3 }));
const latency = Object.fromEntries(Object.entries(lat).map(([k, xs]) => [k, { n: xs.length, p50_ms: r3(pctl(xs, 0.5)), p95_ms: r3(pctl(xs, 0.95)), max_ms: r3(Math.max(...xs)) }]));

const out = {
  schema: "clarity-graph-retrieval/v1",
  note: "Retrieval only, no model calls. Latencies are in-process on one laptop (Apple silicon, Node), measured warm, and are machine-dependent.",
  split: split ? { file: splitPath.replace(`${REPO_ROOT}/`, ""), tune: split.tune.questions.length, test: split.test.questions.length } : "none: all 63 questions reported together (no tune/test split on main yet)",
  graph_db: { package: "@ladybugdb/core", version: JSON.parse(readFileSync(join(REPO_ROOT, "node_modules/@ladybugdb/core/package.json"), "utf8")).version, nodes: gdbCount.nodes, edges: gdbCount.edges },
  build: {
    synthetic: syn.stats, real: real.stats,
    load_ms: { link_table: r3(linkLoadMs), graph_db: r3(gdbLoadMs) }, link_rows: linkRows,
  },
  checks: {
    sql_equals_cypher_one_hop: `${perQ.filter((r) => r.sql_equals_cypher).length} of ${perQ.length}`,
    labelled_text_found_in_policy: `${pos.filter((r) => r.needles_found_in_policy).length} of ${pos.length}`,
  },
  latency_per_query: latency,
  hop_depth: depth,
  summary, two_by_two: twoByTwo, flips, negatives,
  label_hops_from_top3: { note: "Diagnostic only: fewest hops from a top-3 hit to a labelled section, undirected, all edge kinds (null: not within 6).", by_hops: Object.fromEntries(Object.entries(labelHopsHist).map(([h, qs]) => [h, h === "0" ? qs.length : qs])),
    undirected_ball_sections: Object.fromEntries((["r1", "r2", "r3"] as const).map((k) => [k, { mean: r3(perQ.reduce((a, r) => a + r.ball[k], 0) / perQ.length), p95: pctl(perQ.map((r) => r.ball[k]), 0.95), max: Math.max(...perQ.map((r) => r.ball[k])) }])) },
  per_question: perQ.map(({ variants, ...r }) => ({ ...r, variants: Object.fromEntries(Object.entries(variants).map(([k, v]) => [k, { n: v.sections.length, chars: v.chars, id_hit: v.id_hit, text_hit: v.text_hit, label_position: v.label_position, label_via: v.label_via }])) })),
};
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, typeof flags.out === "string" ? flags.out : "graph-retrieval.json"), `${JSON.stringify(out, null, 2)}\n`);

// ---- 7. print ----------------------------------------------------------------------------------------
console.log(`graphs: synthetic ${JSON.stringify(syn.stats.by_kind)} (${syn.stats.edges} edges, ${syn.stats.build_ms_median_of_5} ms); real ${JSON.stringify(real.stats.by_kind)} (${real.stats.edges} edges, ${real.stats.build_ms_median_of_5} ms)`);
console.log(`load: link table ${r3(linkLoadMs)} ms (${linkRows} rows), graph db ${r3(gdbLoadMs)} ms (${gdbCount.nodes} nodes, ${gdbCount.edges} edges); checks ${JSON.stringify(out.checks)}`);
for (const h of halves) {
  const s = summary[h] as { questions: number; all: Record<string, { id_hit: number; text_hit: number; mean_sections: number; mean_chars: number }>; by_group: Record<string, Record<string, unknown>> };
  console.log(`\n[${h}] positives ${s.questions}\n| Variant | id hit | text hit | sections (mean) | chars (mean) |\n|---|---|---|---|---|`);
  for (const v of VARIANTS) console.log(`| ${v} | ${s.all[v].id_hit} | ${s.all[v].text_hit} | ${s.all[v].mean_sections} | ${s.all[v].mean_chars} |`);
  console.log(`\n| Group | n | ${VARIANTS.join(" | ")} |\n|---|---|${VARIANTS.map(() => "---").join("|")}|`);
  for (const [g, row] of Object.entries(s.by_group)) console.log(`| ${g} | ${row.questions} | ${VARIANTS.map((v) => (row[v] as { id_hit: number }).id_hit).join(" | ")} |`);
}
console.log("\nflips vs fts3:", JSON.stringify(flips, null, 1));
console.log("\n2x2:", JSON.stringify(twoByTwo, null, 1));
console.log("\nlatency:", JSON.stringify(latency), "\ndepth:", JSON.stringify(depth, null, 1));
console.log("\nlabel hops from top 3:", JSON.stringify(out.label_hops_from_top3));
console.log("\nnegatives:", JSON.stringify(negatives));
