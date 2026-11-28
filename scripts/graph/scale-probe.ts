/**
 * Graph experiment: how the two stores behave as the corpus grows (no model calls).
 * The 31 real agreements' graphs are copied under new doc ids (x1, x5, x25, x100 copies), so
 * the shape of each document stays real while the number of documents, sections and edges
 * grows. For each size: load time, and warm query latency of one-hop expansion and of a
 * 3-hop reachability query from 3 sections of one document, in each store.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/graph/scale-probe.ts [--copies 1,5,25,100]
 *
 * Writes eval/graph/scale-probe.json. Times are one laptop, in-process, and machine-dependent.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPolicyGraph, type PolicyGraph } from "../../src/graph/extract.js";
import { GraphDb } from "../../src/graph/graph-db.js";
import { loadLinks, oneHop, reachable } from "../../src/graph/link-table.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import type { IssuerPolicy } from "../../src/world/types.js";
import { parseArgs } from "../lib/common.js";
import { realismDir } from "../realism/lib.js";

const { flags } = parseArgs();
const copies = String(flags.copies ?? "1,5,25,100").split(",").map(Number);
const policies = JSON.parse(readFileSync(join(realismDir(), "real-rules", "policies.json"), "utf8")) as IssuerPolicy[];
const base = policies.map((p) => buildPolicyGraph(p));
const pctl = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function copy(n: number): PolicyGraph[] {
  const out: PolicyGraph[] = [];
  for (let c = 0; c < n; c++) for (const g of base) {
    const doc = c === 0 ? g.doc_id : `${g.doc_id}-copy${c}`;
    out.push({ ...g, doc_id: doc, issuer_id: c === 0 ? g.issuer_id : `${g.issuer_id}-copy${c}`, edges: g.edges.map((e) => ({ ...e, doc_id: doc })) });
  }
  return out;
}

const rows: Record<string, unknown>[] = [];
for (const n of copies) {
  const graphs = copy(n);
  const edges = graphs.reduce((a, g) => a + g.edges.length, 0);
  const sections = graphs.reduce((a, g) => a + g.sections.length, 0);
  const db = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
  let t = performance.now();
  await loadLinks(db, graphs);
  const sqlLoad = performance.now() - t;
  t = performance.now();
  const gdb = await GraphDb.create(graphs, { bulk: "copy" });
  const gdbLoad = performance.now() - t;
  // The row-by-row Cypher loader, timed only where it finishes in reasonable time.
  let unwindLoad: number | null = null;
  if (n <= 5) { t = performance.now(); await (await GraphDb.create(graphs, { bulk: "unwind" })).close(); unwindLoad = performance.now() - t; }
  // Queries: for each of the original 31 documents, 3 sections from the middle of the document.
  const probes = base.map((g) => ({ doc: g.doc_id, start: g.sections.slice(Math.floor(g.sections.length / 2), Math.floor(g.sections.length / 2) + 3) }));
  const lat = { sql1: [] as number[], cy1: [] as number[], sql3: [] as number[], cy3: [] as number[] };
  for (let rep = 0; rep < 10; rep++) for (const p of probes) {
    t = performance.now(); await oneHop(db, p.doc, p.start); lat.sql1.push(performance.now() - t);
    t = performance.now(); await gdb.oneHop(p.doc, p.start); lat.cy1.push(performance.now() - t);
    t = performance.now(); await reachable(db, p.doc, p.start, 3); lat.sql3.push(performance.now() - t);
    t = performance.now(); await gdb.reachable(p.doc, p.start, 3); lat.cy3.push(performance.now() - t);
  }
  await gdb.close();
  const row = {
    copies: n, documents: graphs.length, sections, edges,
    load_ms: { link_table: r3(sqlLoad), graph_db_copy: r3(gdbLoad), graph_db_unwind: unwindLoad === null ? "not run" : r3(unwindLoad) },
    one_hop_ms: { link_table_p50: r3(pctl(lat.sql1, 0.5)), link_table_p95: r3(pctl(lat.sql1, 0.95)), graph_db_p50: r3(pctl(lat.cy1, 0.5)), graph_db_p95: r3(pctl(lat.cy1, 0.95)) },
    three_hop_ms: { link_table_p50: r3(pctl(lat.sql3, 0.5)), link_table_p95: r3(pctl(lat.sql3, 0.95)), graph_db_p50: r3(pctl(lat.cy3, 0.5)), graph_db_p95: r3(pctl(lat.cy3, 0.95)) },
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
mkdirSync(join(REPO_ROOT, "eval/graph"), { recursive: true });
writeFileSync(join(REPO_ROOT, "eval/graph/scale-probe.json"), `${JSON.stringify({ schema: "clarity-graph-scale-probe/v1", note: "The 31 real agreements' graphs copied under new doc ids. Warm, in-process, one laptop; machine-dependent. 10 repetitions of 31 probes per size.", rows }, null, 2)}\n`);
