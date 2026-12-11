/**
 * Round 3, scoring the decision run on the slice (docs/evaluation/graph-round3-prereg.md, "Measures"):
 * the shared verifier's quote check on every evidence item and citation, the METRICS.md measures,
 * the false-clear rate, cost and latency, and exact two-sided McNemar tests between arms.
 *
 *   R3_DIR=... npx tsx scripts/graph3/analyze.ts [--split test]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoteProblems } from "../../src/findings/evidence.js";
import { parseArgs } from "../lib/common.js";
import type { Case, Fixture } from "./fixture.js";
import { Sources } from "./lib.js";

type Ev = { source_id?: string; quote?: string };
type Cit = { doc_id?: string; section?: string; quote?: string };
type Decision = { verdict?: string; rule?: string; evidence?: Ev[]; citations?: Cit[] } | null;
interface Row { case_id: string; kind: string; split: string; arm: string; decision: Decision; calls: number; nudged: boolean; usd: number; ms: number }

const { flags } = parseArgs();
const split = String(flags.split ?? "test");
const dir = process.env.R3_DIR!;
const fx = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture;
const src = new Sources(fx);
const rows = readFileSync(join(dir, "decisions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row).filter((r) => r.split === split);
const caseOf = new Map(fx.cases.map((c) => [c.case_id, c]));

function evidenceText(c: Case, sid: string): string | null {
  const id = sid.trim().replace(/^\[|\]$/g, "").replace(/\s+section\s+/, "#");
  const pol = /^policy:(ISS-\d+)(?:#([\d.]+))?$/.exec(id);
  if (pol) {
    if (pol[1] !== c.issuer_id) return null;
    return pol[2] ? src.text(`policy:${pol[1]}#${pol[2]}`) : src.world.data.policies.find((p) => p.issuer_id === pol[1])!.sections.map((s) => s.text).join("\n");
  }
  if (/^rule:FIRM-KYC(#3\.1)?$/.test(id)) return src.text("rule:FIRM-KYC#3.1");
  if (id.startsWith("org:") || id.startsWith("list:")) return src.text(id);
  if (id === c.deal_id || id === c.party_id) return src.text(id);
  return null; // another deal's or party's record, or unknown: out of scope
}
function citationOk(c: Case, x: Cit): { ok: boolean; key: string } {
  const doc = String(x.doc_id ?? "").trim();
  const sec = String(x.section ?? "").replace(/^section\s+/i, "").trim();
  const key = `${doc}#${sec}`;
  let text: string | null = null;
  if (doc === `policy:${c.issuer_id}`) text = src.text(`policy:${c.issuer_id}#${sec}`);
  else if (doc === "rule:FIRM-KYC" && sec === "3.1") text = src.text("rule:FIRM-KYC#3.1");
  return { ok: text !== null && quoteProblems(text, String(x.quote ?? "")).length === 0, key };
}
function judge(r: Row) {
  const c = caseOf.get(r.case_id)!;
  const d = r.decision;
  const flagged = d?.verdict === "issue";
  const ev = Array.isArray(d?.evidence) ? d!.evidence! : [];
  const evOk = ev.length > 0 && ev.every((e) => { const t = evidenceText(c, String(e.source_id ?? "")); return t !== null && quoteProblems(t, String(e.quote ?? "")).length === 0; })
    && ev.some((e) => /^(org:|list:|party:)/.test(String(e.source_id ?? "").trim()));
  const cits = (Array.isArray(d?.citations) ? d!.citations! : []).map((x) => citationOk(c, x));
  const gold = c.rule === "6.2" ? `policy:${c.issuer_id}#6.2` : c.rule === "3.1" ? "rule:FIRM-KYC#3.1" : null;
  const goldCits = cits.filter((x) => x.ok && x.key === gold).length;
  const citsOk = cits.every((x) => x.ok);
  const matched = flagged && c.truth === "issue" && evOk && citsOk && goldCits >= 1 && cits.length - goldCits <= goldCits;
  const falseFlag = flagged && !matched;
  const correct = c.truth === "issue" ? matched : !flagged;
  return { c, flagged, evOk, citsOk, cits, goldCits, matched, falseFlag, correct, falseClear: c.truth === "issue" && !flagged, noDecision: d === null };
}

const arms = [...new Set(rows.map((r) => r.arm))];
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; };
const byArm: Record<string, ReturnType<typeof judge>[]> = {};
const summary: Record<string, unknown> = {};
for (const a of arms) {
  const js = rows.filter((r) => r.arm === a).map(judge);
  byArm[a] = js;
  const pos = js.filter((j) => j.c.truth === "issue");
  const clean = js.filter((j) => j.c.truth === "clean");
  const flags = js.filter((j) => j.flagged);
  const matched = pos.filter((j) => j.matched).length;
  const ff = js.filter((j) => j.falseFlag).length;
  const allCits = flags.flatMap((j) => j.cits);
  const rs = rows.filter((r) => r.arm === a);
  summary[a] = {
    cases: js.length, positives: pos.length, clean: clean.length,
    matched, recall: `${matched} of ${pos.length}`,
    false_flags: ff, false_flags_on_clean: clean.filter((j) => j.flagged).length, unsupported_on_positives: pos.filter((j) => j.falseFlag).length,
    net_score: Number(Math.max(0, (3 * matched - ff) / (3 * pos.length)).toFixed(4)),
    precision: flags.length ? Number((matched / flags.length).toFixed(4)) : null,
    false_alarms_per_clean: Number((clean.filter((j) => j.flagged).length / clean.length).toFixed(4)),
    false_clear: `${pos.filter((j) => j.falseClear).length} of ${pos.length}`,
    evidence_validity: `${flags.filter((j) => j.evOk).length} of ${flags.length}`,
    citation_accuracy: `${pos.filter((j) => j.flagged && j.goldCits >= 1).length} of ${pos.length}`,
    citation_precision: "",
    no_decision: js.filter((j) => j.noDecision).length, nudged: rs.filter((r) => r.nudged).length,
    correct: `${js.filter((j) => j.correct).length} of ${js.length}`,
    cost_total_usd: Number(rs.reduce((x, r) => x + r.usd, 0).toFixed(4)), cost_per_case_usd: Number((rs.reduce((x, r) => x + r.usd, 0) / rs.length).toFixed(5)),
    latency_ms_p50: Math.round(pct(rs.map((r) => r.ms), 50)), latency_ms_p95: Math.round(pct(rs.map((r) => r.ms), 95)),
    by_kind: Object.fromEntries([...new Set(js.map((j) => j.c.kind))].map((k) => { const kj = js.filter((j) => j.c.kind === k); return [k, `${kj.filter((j) => j.correct).length}/${kj.length}`]; })),
  };
  // Citation precision: citations on the gold section of the case's label, over every citation on a flag.
  const goldAll = flags.reduce((x, j) => x + j.goldCits, 0);
  (summary[a] as Record<string, unknown>).citation_precision = `${goldAll} of ${allCits.length}`;
}
/** Exact two-sided McNemar: b = only A right, c = only B right. */
function mcnemar(a: boolean[], b: boolean[]) {
  let onlyA = 0, onlyB = 0;
  a.forEach((x, i) => { if (x && !b[i]) onlyA++; if (!x && b[i]) onlyB++; });
  const n = onlyA + onlyB;
  const k = Math.min(onlyA, onlyB);
  let p = 0;
  let coef = 1;
  for (let i = 0; i <= k; i++) { if (i > 0) coef = (coef * (n - i + 1)) / i; p += coef; }
  p = Math.min(1, (2 * p) / 2 ** n);
  return { only_first: onlyA, only_second: onlyB, p: n ? Number(p.toFixed(4)) : 1 };
}
const ids = [...new Set(rows.map((r) => r.case_id))].sort();
const vec = (a: string, f: (j: ReturnType<typeof judge>) => boolean) => ids.map((id) => { const j = byArm[a]?.find((x) => x.c.case_id === id); return j ? f(j) : false; });
const pairs: [string, string][] = [["graph", "base"], ["graph", "bm25"], ["graph-llm", "base"], ["graph-llm", "bm25"], ["graph-llm", "bm25-llmk"], ["graph-llm", "graph"], ["bm25", "base"]];
const tests = Object.fromEntries(pairs.filter(([x, y]) => byArm[x] && byArm[y]).map(([x, y]) => [`${x} vs ${y}`, {
  correctness: mcnemar(vec(x, (j) => j.correct), vec(y, (j) => j.correct)),
  false_clear_on_positives: mcnemar(ids.filter((id) => caseOf.get(id)!.truth === "issue").map((id) => !byArm[x].find((j) => j.c.case_id === id)!.falseClear), ids.filter((id) => caseOf.get(id)!.truth === "issue").map((id) => !byArm[y].find((j) => j.c.case_id === id)!.falseClear)),
}]));
const wrong = Object.fromEntries(arms.map((a) => [a, byArm[a].filter((j) => !j.correct).map((j) => `${j.c.case_id} ${j.c.kind}${j.c.truth === "issue" ? (j.flagged ? (j.evOk ? (j.citsOk ? " flagged, citation off" : " flagged, bad citation") : " flagged, bad evidence") : " cleared") : " flagged"}`)]));
const out = { schema: "clarity-graph-r3-decisions/v1", split, summary, mcnemar: tests, wrong };
writeFileSync(join(dir, `decisions-${split}.json`), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 1));
