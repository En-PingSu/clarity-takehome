/**
 * Round 3, retrieval only ($0): every frozen variant on dev and test, plus the code-only
 * detector and the frozen-world census. Writes $R3_DIR/retrieval.json, or retrieval-rerun.json when
 * retrieval.json is already there (the archived result is never overwritten).
 *
 * The oracle checks surface form only: every gold and clearing unit exists, and every true holding's
 * owned record has a line naming both organizations. It does not check that the line states the
 * holding's percentage, direction or kind, nor that the gold units decide the case.
 *
 * Timing: each case's context is built 20 times; ms_p50 and ms_p95 per case are over those 20. The
 * split summary's ms_p50 is the median of the per-case p50s, and its ms_p95 the p95 of the per-case
 * p95s, not the p95 of all requests pooled.
 *
 *   R3_DIR=/path/outside/repo npx tsx scripts/graph3/retrieval.ts [--llm-edges]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fixture } from "./fixture.js";
import { codeEdges, EntityGraph, groupsMet, renderContext, Retrievers, Sources, type Edge, type Variant } from "./lib.js";

const dir = process.env.R3_DIR!;
const fx = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture;
const src = new Sources(fx);
const llmPath = join(dir, "llm-edges.json");
const llm = existsSync(llmPath) ? (JSON.parse(readFileSync(llmPath, "utf8")) as { edges: Edge[] }).edges : null;
const R = await Retrievers.create(src, llm);
const variants: Variant[] = ["base", "bm25", "bm25-2r", "graph", ...(llm ? (["graph-llm", "bm25-llmk"] as Variant[]) : [])];
const ce = codeEdges(src);

// Oracle: every gold and clearing unit exists; every truth holding is rendered in its owned record.
const oracle: string[] = [];
for (const c of fx.cases) for (const u of [...c.gold_groups, ...c.clearing_groups].flat()) if (!src.units.has(u)) oracle.push(`${c.case_id}: missing unit ${u}`);
for (const h of fx.truth) { const o = fx.orgs.find((x) => x.org_id === h.owned)!; const owner = fx.orgs.find((x) => x.org_id === h.owner)!; if (!o.lines.some((l) => l.includes(owner.name.replace(/\.$/, "")) && l.includes(o.name.replace(/\.$/, "")))) oracle.push(`holding ${h.owner}->${h.owned} not rendered`); }

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const rows: Record<string, unknown>[] = [];
for (const c of fx.cases) {
  const row: Record<string, unknown> = { case_id: c.case_id, kind: c.kind, split: c.split, truth: c.truth, rule: c.rule };
  for (const v of variants) {
    const ctx = await R.context(c, v);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) { const t = performance.now(); await R.context(c, v); times.push(performance.now() - t); }
    row[v] = {
      complete: c.truth === "issue" ? groupsMet(c.gold_groups, ctx.units) : null,
      clearing: c.truth === "clean" && c.clearing_groups.length ? groupsMet(c.clearing_groups, ctx.units) : null,
      added: ctx.added.length, chars: renderContext(src, ctx).length, has_62: ctx.units.includes(`policy:${c.issuer_id}#6.2`),
      ms_p50: Number(pct(times, 50).toFixed(3)), ms_p95: Number(pct(times, 95).toFixed(3)),
      ...(ctx.graph ? { verdict: ctx.graph.kind === "none" ? "clear" : "issue", graph_rule: ctx.graph.rule } : {}),
    };
  }
  rows.push(row);
}
type Cell = { complete: boolean | null; clearing: boolean | null; added: number; chars: number; verdict?: string; graph_rule?: string | null; ms_p50: number; ms_p95: number; has_62: boolean };
const summary: Record<string, unknown> = {};
for (const split of ["dev", "test"]) {
  const rs = rows.filter((r) => r.split === split);
  const pos = rs.filter((r) => r.truth === "issue");
  const dec = rs.filter((r) => r.truth === "clean" && fx.cases.find((c) => c.case_id === r.case_id)!.clearing_groups.length);
  const s: Record<string, unknown> = {};
  for (const v of variants) {
    const cell = (r: Record<string, unknown>) => r[v] as Cell;
    s[v] = {
      complete: `${pos.filter((r) => cell(r).complete).length} of ${pos.length}`,
      clearing_present: `${dec.filter((r) => cell(r).clearing).length} of ${dec.length}`,
      mean_added: Number((rs.reduce((a, r) => a + cell(r).added, 0) / rs.length).toFixed(2)),
      mean_chars: Math.round(rs.reduce((a, r) => a + cell(r).chars, 0) / rs.length),
      ms_p50: pct(rs.map((r) => cell(r).ms_p50), 50), ms_p95: pct(rs.map((r) => cell(r).ms_p95), 95),
      by_kind: Object.fromEntries([...new Set(rs.map((r) => r.kind as string))].map((k) => { const kr = rs.filter((r) => r.kind === k); return [k, kr[0].truth === "issue" ? `${kr.filter((r) => cell(r).complete).length}/${kr.length}` : kr.some((r) => cell(r).clearing !== null) ? `clear-ev ${kr.filter((r) => cell(r).clearing).length}/${kr.length}` : "-"]; })),
      ...(v.startsWith("graph") ? {
        detector: {
          tp: pos.filter((r) => cell(r).verdict === "issue" && cell(r).graph_rule === r.rule).length,
          wrong_rule: pos.filter((r) => cell(r).verdict === "issue" && cell(r).graph_rule !== r.rule).length,
          false_clear: pos.filter((r) => cell(r).verdict === "clear").length, positives: pos.length,
          false_flag: rs.filter((r) => r.truth === "clean" && cell(r).verdict === "issue").length, clean: rs.filter((r) => r.truth === "clean").length,
          false_flag_kinds: rs.filter((r) => r.truth === "clean" && cell(r).verdict === "issue").map((r) => `${r.case_id} ${r.kind}`),
          false_clear_kinds: pos.filter((r) => cell(r).verdict === "clear").map((r) => `${r.case_id} ${r.kind}`),
        },
      } : {}),
    };
  }
  summary[split] = s;
}
const g = R.graph;
const out = {
  schema: "clarity-graph-r3-retrieval/v1", oracle_problems: oracle,
  oracle_scope: "surface form: units exist; each true holding's owned record names both organizations on one line",
  timing_note: "summary ms_p50: median of per-case p50s; summary ms_p95: p95 of per-case p95s (20 builds per case)",
  extractor: { code_edges: ce.edges.length, quote_rejected: ce.rejected, unparsed_lines: ce.unparsed, resolved_edges: g.edges.length, unresolved: g.dropped, ...(R.graphLlm ? { llm_edges_resolved: R.graphLlm.edges.length, llm_unresolved: R.graphLlm.dropped } : {}) },
  summary, rows,
};
writeFileSync(join(dir, existsSync(join(dir, "retrieval.json")) ? "retrieval-rerun.json" : "retrieval.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ oracle_problems: oracle.length, extractor: out.extractor, summary }, null, 1));
