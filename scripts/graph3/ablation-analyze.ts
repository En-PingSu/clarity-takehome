/**
 * Scores the ablation (docs/evaluation/ownership-ablation-prereg.md), $0. Round 3's scorer
 * (score.ts, unchanged), the per-arm measures, the detector agreement, the token check, exact
 * two-sided McNemar tests for H1 to H4 (Holm-adjusted) and the secondary comparisons against round
 * 3's archived arms (eval/graph/round3/decisions.jsonl, read as r3:<arm>), then the attribution rule.
 *
 * Writes $ABL_DIR/analysis-<split>.json and never overwrites an earlier one. The test split must be
 * complete (every test case, every arm, once) unless --partial is given, which restricts the
 * comparison to the cases every arm answered and marks the output partial. The dev split is the smoke:
 * scored for a harness check only.
 *
 *   ABL_DIR=... npx tsx scripts/graph3/ablation-analyze.ts [--split test] [--partial]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../lib/common.js";
import { ABL_ARMS, SMOKE_ARMS, tokKey, type TokMatch } from "./ablation.js";
import { R3_RECORDS, archivedInputTokens, loadRound } from "./ablation-tokens.js";
import { Retrievers } from "./lib.js";
import { Scorer, TEST_ARMS, VOTING_UNIT_POSITIVES, holm, mcnemar, validatePairs, wrongReason, type Judged, type Row } from "./score.js";

type ARow = Row & { input_tokens?: number; output_tokens?: number };

/** H1 to H4 (pre-registered): [first, second, what it tests]. */
export const PRIMARY: [string, string, string][] = [
  ["graph-rerun", "graph-noline", "H1, the line, code edges"],
  ["graph-noline", "bm25-tok", "H2, the units at equal tokens, code edges"],
  ["graph-llm-rerun", "graph-llm-noline", "H3, the line, Haiku edges"],
  ["graph-llm-noline", "bm25-tok-llm", "H4, the units at equal tokens, Haiku edges"],
];
export const SECONDARY: [string, string, string][] = [
  ["graph-rerun", "bm25-tok", "round 3's adopt comparison at matched tokens, one session"],
  ["bm25-tok", "r3:bm25", "more BM25 context by itself"],
  ["graph-llm-noline", "graph-noline", "edge quality without the line"],
  ["graph-rerun", "r3:graph", "one more draw, code graph"],
  ["graph-llm-rerun", "r3:graph-llm", "one more draw, Haiku graph"],
  ["graph-noline", "r3:graph", "no line against the archived graph arm"],
  ["graph-noline", "r3:bm25", "no line against the archived unit-matched BM25"],
  ["graph-llm-noline", "r3:graph-llm", "no line against the archived Haiku graph arm"],
  ["graph-llm-noline", "r3:bm25-llmk", "no line against the archived unit-matched BM25 (Haiku size)"],
  ["bm25-tok", "r3:graph", "token-matched BM25 against the archived graph arm"],
  ["bm25-tok", "r3:bm25", "token-matched against unit-matched BM25"],
  ["bm25-tok-llm", "r3:graph-llm", "token-matched BM25 against the archived Haiku graph arm"],
  ["bm25-tok-llm", "r3:bm25-llmk", "token-matched against unit-matched BM25 (Haiku size)"],
];

type Test = { only_first: number; only_second: number; p: number; p_sci: string };

/** The pre-registered attribution rule for one edge set, from the line test and the units test (Holm p). */
export function attribution(line: Test & { p_holm: number }, units: Test & { p_holm: number }): string {
  const lineSig = line.p_holm < 0.05, unitsSig = units.p_holm < 0.05;
  const lineHelps = line.only_first > line.only_second, unitsHelp = units.only_first > units.only_second;
  const notes: string[] = [];
  if (lineSig && !lineHelps) notes.push("the line hurts (significant)");
  if (unitsSig && !unitsHelp) notes.push("BM25 at equal tokens beats the graph's units (significant)");
  if (notes.length) return notes.join("; ");
  if (lineSig && !unitsSig) return "the path line drives the win";
  if (!lineSig && unitsSig) return "the graph-chosen units drive the win";
  if (lineSig && unitsSig) return "both contribute";
  return "not separated at n = 60";
}

/** The pre-registered size rule: bm25-tok has no more false clears than r3:graph and its test against graph-rerun is not significant. */
export function sizeExplains(bm25TokFalseClears: number, r3GraphFalseClears: number, vsGraphRerun: Test): boolean {
  return bm25TokFalseClears <= r3GraphFalseClears && vsGraphRerun.p >= 0.05;
}

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0; };
const mean = (a: number[]) => (a.length ? Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(2)) : null);

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags } = parseArgs();
  const dir = process.env.ABL_DIR!;
  const split = String(flags.split ?? "test");
  const partial = Boolean(flags.partial);
  const outPath = join(dir, `analysis-${split}${partial ? "-partial" : ""}.json`);
  if (existsSync(outPath)) { console.error(`${outPath} exists; the analysis is written once`); process.exit(2); }
  const { fx, llm } = loadRound(dir);
  const scorer = new Scorer(fx);
  const R = await Retrievers.create(scorer.src, llm);
  const read = (p: string) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ARow);
  const mine = read(join(dir, "decisions.jsonl")).filter((r) => r.split === split);
  const detector = (id: string, edges: "code" | "llm") => { const c = scorer.caseOf.get(id)!; return (edges === "code" ? R.graph : R.graphLlm!).query(c).kind === "none" ? "clear" : "issue"; };

  if (split === "dev") {
    validatePairs(mine, { arms: SMOKE_ARMS });
    const rows = mine.map((r) => { const j = scorer.judge(r); return { case_id: r.case_id, kind: r.kind, arm: r.arm, verdict: (r.decision as { verdict?: string } | null)?.verdict ?? null, correct: j.correct, why: j.correct ? null : wrongReason(j), nudged: r.nudged, input_tokens: r.input_tokens, usd: r.usd, ms: r.ms }; });
    const out = { schema: "clarity-graph-r3-ablation-analysis/v1", split, mode: "smoke: a harness check, not scored for any hypothesis", rows };
    writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out, null, 1));
    process.exit(0);
  }

  const testIds = fx.cases.filter((c) => c.split === "test").map((c) => c.case_id).sort();
  const answeredByAll = testIds.filter((id) => ABL_ARMS.every((a) => mine.some((r) => r.arm === a && r.case_id === id)));
  const ids = partial ? answeredByAll : testIds;
  const mineIn = mine.filter((r) => ids.includes(r.case_id));
  validatePairs(mineIn, { arms: ABL_ARMS, cases: ids });
  const archivedTok = archivedInputTokens();
  const r3 = read(join(R3_RECORDS, "decisions.jsonl")).filter((r) => r.split === "test").map((r) => ({ ...r, arm: `r3:${r.arm}`, input_tokens: archivedTok.get(tokKey(r.case_id, r.arm)) }));
  validatePairs(r3, { arms: TEST_ARMS.map((a) => `r3:${a}`), cases: testIds });
  const rows = [...mineIn, ...r3.filter((r) => ids.includes(r.case_id))];
  const arms = [...ABL_ARMS, ...TEST_ARMS.map((a) => `r3:${a}`)];
  const byArm: Record<string, Judged[]> = {};
  const rowOf = new Map(rows.map((r) => [`${r.arm}|${r.case_id}`, r]));
  const summary: Record<string, unknown> = {};
  const departures: Record<string, string[]> = {};
  for (const a of arms) {
    const rs = ids.map((id) => rowOf.get(`${a}|${id}`)!);
    const js = rs.map((r) => scorer.judge(r));
    byArm[a] = js;
    const pos = js.filter((j) => j.c.truth === "issue");
    const clean = js.filter((j) => j.c.truth === "clean");
    const flagsA = js.filter((j) => j.flagged);
    const matched = pos.filter((j) => j.matched).length;
    const ff = js.filter((j) => j.falseFlag).length;
    const verdictOf = (r: ARow) => (r.decision as { verdict?: string } | null)?.verdict ?? null;
    const agree = (edges: "code" | "llm") => rs.filter((r) => verdictOf(r) === detector(r.case_id, edges)).length;
    const edges: "code" | "llm" = /llm/.test(a) ? "llm" : "code";
    departures[a] = rs.filter((r) => verdictOf(r) !== detector(r.case_id, edges)).map((r) => { const j = js.find((x) => x.c.case_id === r.case_id)!; return `${r.case_id} ${r.kind}: model ${verdictOf(r)}, ${edges} detector ${detector(r.case_id, edges)}, ${j.correct ? "right" : "wrong"}`; });
    const goldAll = flagsA.reduce((x, j) => x + j.goldCits, 0);
    summary[a] = {
      cases: js.length, positives: pos.length,
      false_clear: pos.filter((j) => j.falseClear).length,
      false_flags: ff, false_flags_on_clean: clean.filter((j) => j.flagged).length, unsupported_on_positives: pos.filter((j) => j.falseFlag).length,
      correct: js.filter((j) => j.correct).length, matched,
      net_score: Number(Math.max(0, (3 * matched - ff) / (3 * pos.length)).toFixed(4)),
      precision: flagsA.length ? `${matched} of ${flagsA.length}` : null,
      evidence_validity: `${flagsA.filter((j) => j.evOk).length} of ${flagsA.length}`,
      citation_accuracy: `${pos.filter((j) => j.flagged && j.goldCits >= 1).length} of ${pos.length}`,
      citation_precision: `${goldAll} of ${flagsA.reduce((x, j) => x + j.cits.length, 0)}`,
      unscored: js.filter((j) => j.unscored).length, nudged: rs.filter((r) => r.nudged).length,
      agree_code_detector: `${agree("code")} of ${rs.length}`, agree_llm_detector: `${agree("llm")} of ${rs.length}`,
      cost_total_usd: Number(rs.reduce((x, r) => x + r.usd, 0).toFixed(4)), cost_per_case_usd: Number((rs.reduce((x, r) => x + r.usd, 0) / rs.length).toFixed(5)),
      latency_ms_p50: Math.round(pct(rs.map((r) => r.ms), 50)), latency_ms_p95: Math.round(pct(rs.map((r) => r.ms), 95)),
      input_tokens_mean: mean(rs.filter((r) => typeof r.input_tokens === "number" && !r.nudged).map((r) => r.input_tokens!)),
      by_kind: Object.fromEntries([...new Set(js.map((j) => j.c.kind))].map((k) => { const kj = js.filter((j) => j.c.kind === k); return [k, `${kj.filter((j) => j.correct).length}/${kj.length}`]; })),
    };
  }
  const posIds = ids.filter((id) => scorer.caseOf.get(id)!.truth === "issue");
  const jOf = (a: string, id: string) => byArm[a].find((j) => j.c.case_id === id)!;
  const test = (x: string, y: string) => ({
    correctness: mcnemar(ids.map((id) => jOf(x, id).correct), ids.map((id) => jOf(y, id).correct)),
    false_clear_on_positives: mcnemar(posIds.map((id) => !jOf(x, id).falseClear), posIds.map((id) => !jOf(y, id).falseClear)),
  });
  const primaryTests = PRIMARY.map(([x, y, what]) => ({ name: `${x} vs ${y}`, what, ...test(x, y) }));
  const adj = holm(primaryTests.map((t) => t.correctness.p));
  const primary = primaryTests.map((t, i) => ({ ...t, correctness: { ...t.correctness, p_holm: adj[i], p_holm_sci: adj[i].toExponential(4) } }));
  const secondary = SECONDARY.map(([x, y, what]) => ({ name: `${x} vs ${y}`, what, ...test(x, y) }));
  const fc = (a: string) => (summary[a] as { false_clear: number }).false_clear;
  const verdicts = {
    code_edges: attribution(primary[0].correctness, primary[1].correctness),
    haiku_edges: attribution(primary[2].correctness, primary[3].correctness),
    size_explains_round3_win: sizeExplains(fc("bm25-tok"), fc("r3:graph"), secondary[0].correctness),
  };
  // Token check: the BM25 arms' billed input tokens against their targets and against the graph arms'.
  const tok = new Map((JSON.parse(readFileSync(join(dir, "tokmatch.json"), "utf8")) as { matches: TokMatch[] }).matches.map((m) => [tokKey(m.case_id, m.ref), m]));
  const tokenCheck = Object.fromEntries((["bm25-tok", "bm25-tok-llm"] as const).map((arm) => {
    const ref = arm === "bm25-tok" ? "graph" : "graph-llm";
    const rs = ids.map((id) => rowOf.get(`${arm}|${id}`)!).filter((r) => !r.nudged);
    const vsTarget = rs.map((r) => r.input_tokens! - tok.get(tokKey(r.case_id, ref))!.target);
    const vsRerun = rs.map((r) => r.input_tokens! - (rowOf.get(`${ref}-rerun|${r.case_id}`)?.input_tokens ?? NaN));
    const vsNoline = rs.map((r) => r.input_tokens! - (rowOf.get(`${ref}-noline|${r.case_id}`)?.input_tokens ?? NaN));
    return [arm, {
      rows: rs.length, billed_equals_counted: rs.filter((r) => r.input_tokens === tok.get(tokKey(r.case_id, ref))!.tokens).length,
      over_reference_mean: mean(vsTarget), over_reference_min: Math.min(...vsTarget), over_reference_max: Math.max(...vsTarget),
      over_rerun_mean: mean(vsRerun.filter(Number.isFinite)), over_noline_mean: mean(vsNoline.filter(Number.isFinite)), over_noline_min: Math.min(...vsNoline.filter(Number.isFinite)),
    }];
  }));
  const kept = (a: string) => byArm[a].filter((j) => j.c.truth === "issue" && !VOTING_UNIT_POSITIVES.includes(j.c.case_id));
  const sensitivity = { note: "post hoc in round 3, pre-registered here: positives whose deciding holding is in voting units left out", false_clear: Object.fromEntries(arms.map((a) => [a, `${kept(a).filter((j) => j.falseClear).length} of ${kept(a).length}`])) };
  const wrong = Object.fromEntries(arms.map((a) => [a, byArm[a].filter((j) => !j.correct).map((j) => `${j.c.case_id} ${j.c.kind} ${wrongReason(j)}`)]));
  const out = {
    schema: "clarity-graph-r3-ablation-analysis/v1", split, mode: partial ? "partial" : "full", cases: ids.length, arms,
    checks: "round 3's scorer, unchanged: evidence and citations from the decision's own prompt units, quote-checked; the rule checked; quote-only",
    summary, primary, holm_family: PRIMARY.map(([x, y]) => `${x} vs ${y}`), secondary, verdicts, token_check: tokenCheck, sensitivity_voting_units: sensitivity, departures_from_detector: departures, wrong,
  };
  writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify({ summary, primary, verdicts, token_check: tokenCheck }, null, 1));
}
