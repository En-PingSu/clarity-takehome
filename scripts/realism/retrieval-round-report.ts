/**
 * Retrieval round: measures, paired tests and the pre-registered adopt rule, from the committed
 * records (eval/realism/retrieval-round/cite.json and retrieval.json). No model calls.
 * Also the post-hoc Self-Route composite (SR-none): C0's record, or A1's where C0 answered "none".
 *
 *   npx tsx scripts/realism/retrieval-round-report.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT_DIR, mcnemarExact, quantile } from "./retrieval-round-lib.js";

type Rec = { qid: string; arm: string; half: string; kind: string; positive: boolean; found: boolean | null; citations: number; correct: number; false_citations: number; off_label: number; strict_found: boolean; outcome: string; usd: number; sonnet_usd: number; rerank_usd: number; ms: number; first_shown_hit: boolean | null; first_message_chars: number; retried: boolean; searches: number; turns: number; none_check: unknown; rerank_fills?: number; cited_sections: string[]; expected_sections: string[] };
const cite = JSON.parse(readFileSync(join(OUT_DIR, "cite.json"), "utf8")) as { results: Rec[]; round_spend_usd: number };
const retrieval = JSON.parse(readFileSync(join(OUT_DIR, "retrieval.json"), "utf8"));
// A2's first-message reranks ran in the retrieval-only pass (cached, then reused by the citation run):
// add each one's cost and wall time back to its A2 record from the round ledger.
const ledger = readFileSync(join(OUT_DIR, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { step: string; qid?: string; cost_usd: number; ms: number });
const firstRerank = new Map(ledger.filter((l) => l.step === "a2-rerank-retrieval" && l.qid).map((l) => [l.qid!, l]));
for (const r of cite.results) if (r.arm === "A2") { const f = firstRerank.get(r.qid); if (f) { r.usd += f.cost_usd; r.rerank_usd += f.cost_usd; r.ms += f.ms; } }
const by = (arm: string) => new Map(cite.results.filter((r) => r.arm === arm).map((r) => [r.qid, r]));
const C0 = by("C0"), A1 = by("A1"), A2 = by("A2");
// Post hoc P2 (pointwise Haiku rerank over BM25's top 30), its own invocation, paired with the same C0 records.
const p2File = join(OUT_DIR, "cite-p2.json");
const P2 = existsSync(p2File) ? new Map((JSON.parse(readFileSync(p2File, "utf8")).results as Rec[]).map((r) => [r.qid, r])) : null;
// P2's first-message judgements ran in the retrieval-only probe (8 calls at a time, then cached): add their
// cost back, and their wall time as the sum over each batch of 8 of its slowest call (an estimate).
if (P2) {
  const probe = ledger.filter((l) => l.step === "p2-pointwise" && l.qid);
  for (const r of P2.values()) {
    const ls = probe.filter((l) => l.qid === r.qid);
    if (!ls.length) continue;
    r.usd += ls.reduce((a, l) => a + l.cost_usd, 0);
    r.rerank_usd += ls.reduce((a, l) => a + l.cost_usd, 0);
    for (let i = 0; i < ls.length; i += 8) r.ms += Math.max(...ls.slice(i, i + 8).map((l) => l.ms));
  }
}
const saidNone = (r: Rec) => r.found === false || r.citations === 0;
// Post hoc P1, Self-Route on B's own "none": C0, and A1 where C0's final answer was none.
type Routed = Rec & { routed: boolean };
const SR = new Map<string, Routed>([...C0].map(([qid, r]): [string, Routed] => {
  if (!saidNone(r)) return [qid, { ...r, arm: "SR-none", routed: false }];
  const a = A1.get(qid)!;
  return [qid, { ...a, arm: "SR-none", routed: true, usd: r.usd + a.usd, ms: r.ms + a.ms }];
}));
const arms: [string, Map<string, Rec>][] = [["C0", C0], ["A1", A1], ["A2", A2], ["SR-none (post hoc)", SR], ...(P2 ? [["P2 (post hoc)", P2] as [string, Map<string, Rec>]] : [])];
const qids = [...C0.keys()];
for (const [n, m] of arms) if (m.size !== qids.length || qids.some((q) => !m.has(q))) throw new Error(`arm ${n} is not complete: ${m.size} of ${qids.length}`);

const right = (r: Rec) => (r.positive ? r.strict_found : r.outcome === "correct_none");
function summarize(m: Map<string, Rec>, half: "all" | "tune" | "test") {
  const rs = [...m.values()].filter((r) => half === "all" || r.half === half);
  const pos = rs.filter((r) => r.positive), neg = rs.filter((r) => !r.positive);
  const cits = rs.reduce((a, r) => a + r.citations, 0), onLabel = pos.reduce((a, r) => a + r.correct, 0);
  const grid = { hit_right: 0, hit_wrong: 0, miss_right: 0, miss_wrong: 0 };
  for (const r of pos) grid[`${r.first_shown_hit ? "hit" : "miss"}_${r.strict_found ? "right" : "wrong"}` as keyof typeof grid]++;
  return {
    positives: pos.length, found_and_cited: pos.filter((r) => r.strict_found).length, found_any: pos.filter((r) => r.outcome === "found_and_cited").length,
    negatives: neg.length, correct_none: neg.filter((r) => r.outcome === "correct_none").length,
    citations: cits, on_label: onLabel, off_label: pos.reduce((a, r) => a + r.off_label, 0), false_citations: rs.reduce((a, r) => a + r.false_citations, 0),
    citation_precision: cits ? Math.round((onLabel / cits) * 1000) / 10 : null, label_shown_first: pos.filter((r) => r.first_shown_hit).length, grid,
    retried: rs.filter((r) => r.retried).length, none_checks: rs.filter((r) => r.none_check).length, searches_per_q: Math.round((rs.reduce((a, r) => a + r.searches, 0) / rs.length) * 100) / 100,
    first_message_chars_mean: Math.round(rs.reduce((a, r) => a + r.first_message_chars, 0) / rs.length),
    usd_per_q: Math.round((rs.reduce((a, r) => a + r.usd, 0) / rs.length) * 1e5) / 1e5, usd_total: Math.round(rs.reduce((a, r) => a + r.usd, 0) * 1e4) / 1e4,
    p50_s: Math.round(quantile(rs.map((r) => r.ms), 0.5) / 100) / 10, p95_s: Math.round(quantile(rs.map((r) => r.ms), 0.95) / 100) / 10,
    routed: "routed" in (rs[0] ?? {}) ? rs.filter((r) => (r as Rec & { routed: boolean }).routed).length : undefined,
  };
}
const summary: Record<string, Record<string, ReturnType<typeof summarize>>> = {};
for (const [n, m] of arms) summary[n] = { all: summarize(m, "all"), tune: summarize(m, "tune"), test: summarize(m, "test") };

function paired(a: Map<string, Rec>, b: Map<string, Rec>, half: "all" | "test") {
  const ids = qids.filter((q) => a.get(q)!.positive && (half === "all" || a.get(q)!.half === half));
  const onlyA = ids.filter((q) => a.get(q)!.strict_found && !b.get(q)!.strict_found);
  const onlyB = ids.filter((q) => !a.get(q)!.strict_found && b.get(q)!.strict_found);
  return { n: ids.length, only_arm: onlyA.length, only_control: onlyB.length, p: Math.round(mcnemarExact(onlyA.length, onlyB.length) * 10000) / 10000, arm_wins: onlyA, control_wins: onlyB };
}
const tests: Record<string, unknown> = {};
for (const [n, m] of arms.slice(1)) tests[`${n} vs C0`] = { all58: paired(m, C0, "all"), test28: paired(m, C0, "test") };
tests["A1 vs A2"] = { all58: paired(A1, A2, "all"), test28: paired(A1, A2, "test") };
// Holm across the two pre-registered arms on all 58.
const pA1 = (tests["A1 vs C0"] as { all58: { p: number } }).all58.p, pA2 = (tests["A2 vs C0"] as { all58: { p: number } }).all58.p;
const [lo, hi] = pA1 <= pA2 ? [["A1", pA1], ["A2", pA2]] as const : [["A2", pA2], ["A1", pA1]] as const;
const holm = { [lo[0]]: Math.min(1, lo[1] * 2), [hi[0]]: Math.min(1, Math.max(lo[1] * 2, hi[1])) };

// Pre-registered adopt rule.
const syn = retrieval.synthetic as Record<string, { bm25: number; a2: number }>;
function adopt(arm: "A1" | "A2") {
  const s = summary[arm], c = summary.C0;
  const t = (tests[`${arm} vs C0`] as { all58: ReturnType<typeof paired> }).all58;
  const conds = {
    "1_all58_more_and_p_lt_0.05": s.all.found_and_cited > c.all.found_and_cited && t.p < 0.05,
    "2_test_no_fewer": s.test.found_and_cited >= c.test.found_and_cited,
    "3_false_citations_and_none": s.all.false_citations <= c.all.false_citations && s.all.correct_none >= c.all.correct_none,
    "4_synthetic_deciding_sections": arm === "A1" ? true : syn.dev.a2 >= syn.dev.bm25 && syn["visible-test"].a2 >= syn["visible-test"].bm25,
    "5_cost_le_3x_and_p95_lt_30s": s.all.usd_per_q <= 3 * c.all.usd_per_q && s.all.p95_s < 30,
  };
  const all = Object.values(conds).every(Boolean);
  const better = s.all.found_and_cited > c.all.found_and_cited && conds["2_test_no_fewer"];
  return { conds, verdict: all ? "adopt into B" : better ? "keep as an answer for the panel" : "drop" };
}
const verdicts = { A1: adopt("A1"), A2: adopt("A2") };

const out = { schema: "clarity-retrieval-round-summary/v1", round_spend_usd: cite.round_spend_usd, summary, tests, holm_all58: holm, verdicts,
  sr_none_routed_qids: [...SR.values()].filter((r) => r.routed).map((r) => r.qid),
  per_question: qids.map((q) => ({ qid: q, half: C0.get(q)!.half, kind: C0.get(q)!.kind, positive: C0.get(q)!.positive, ...Object.fromEntries(arms.map(([n, m]) => [n.split(" ")[0], right(m.get(q)!) ? "right" : m.get(q)!.outcome])) })) };
writeFileSync(join(OUT_DIR, "summary.json"), `${JSON.stringify(out, null, 1)}\n`);

const row = (n: string, h: "all" | "tune" | "test") => { const s = summary[n][h]; return `| ${n} | ${h} | ${s.found_and_cited} of ${s.positives} (any: ${s.found_any}) | ${s.correct_none} of ${s.negatives} | ${s.false_citations} | ${s.off_label} | ${s.citation_precision}% | ${s.label_shown_first} | ${s.first_message_chars_mean} | $${s.usd_per_q.toFixed(4)} | ${s.p50_s} / ${s.p95_s} s |`; };
console.log("| Arm | Half | Found and cited | Correct none | False cits | Off-label | Precision | Label shown first | First msg chars | Cost / q | p50 / p95 |\n|---|---|---|---|---|---|---|---|---|---|---|");
for (const [n] of arms) for (const h of ["all", "tune", "test"] as const) console.log(row(n, h));
console.log(JSON.stringify({ tests, holm, verdicts }, null, 1));
console.log(Object.fromEntries(arms.map(([n]) => [n, summary[n].all.grid])));
