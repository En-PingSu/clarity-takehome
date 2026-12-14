/**
 * Router round, measures, tests and the adopt rule (docs/evaluation/router-round-prereg.md, sections 5 and 6).
 * Reads eval/realism/router-round/cite-<tag>.json (or its .stopped file), the held-out key and rubric, the
 * judge cache and, for the gate, synthetic.json. No model call, except with --judge: then the terms code
 * cannot decide go to the existing Haiku judge (rubric-judge.ts's prompt and parser), through the round's
 * guard, and the verdicts are cached in eval/realism/router-round/judge-cache.json.
 *
 *   npx tsx scripts/realism/router-round-report.ts --tag main            # writes eval/realism/router-round/summary-main.json
 *   CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<env> npx tsx scripts/realism/router-round-report.ts --tag main --judge
 *   npx tsx scripts/realism/router-round-report.ts --tag smoke           # the smoke check: measures only, no verdict
 *   npx tsx scripts/realism/router-round-report.ts --tag main --with main-s2   # amendment 1: the whole router, secondary
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { B_MODEL } from "../../src/prototypes/proto-b/agent.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";
import { HELDOUT_REPO_DIR } from "./heldout/lib.js";
import type { HeldoutRow } from "./heldout/corpus.js";
import { completeSets, quantile } from "./retrieval-round-lib.js";
import { gradeProse, type Judge, type JudgeAsk, type RubricRow } from "./rubric-lib.js";
import { grade, passes, settledLabel, yesReadingLabel, type CiteRecord } from "./settled-key-lib.js";
import { agreementBlocks, coldUsd, holm, signFlipExact, signTest } from "./router-round-lib.js";

export const OUT_DIR = join(REPO_ROOT, "eval/realism/router-round");
export const JUDGE_CACHE = join(OUT_DIR, "judge-cache.json");
type Verdict = { field: number | null; why: string; model: string; at: string };

export type Rec = CiteRecord & {
  qid: string; arm: string; route: string; draw: number; half: string; kind: string; positive: boolean; summary: string | null;
  ms: number; usd: number; sonnet_usd: number; rerank_usd: number; rerank_fills: number; rerank_errors: number; turns: number; searches: number; retried: boolean;
  none_check: unknown; outcome: string; first_turn: { cache_read: number; cache_write: number } | null; issuer_id?: string;
  cited: { section: string; faithful: boolean; correct: boolean; quote: string }[];
};

/** One record graded: citations on the settled key (strict and clause), terms on the rubric (prose). */
export type Graded = { rec: Rec; grade: string; strict: boolean; clause: boolean; correctNone: boolean; complete: boolean | null; stated: number; of: number; undecided: string[]; offLabel: number; unfaithful: number; yesStrict: boolean | null; coldUsd: number };

export function gradeRecords(recs: Rec[], key: Map<string, HeldoutRow>, rubric: Map<string, RubricRow>, judge?: Judge, asks?: JudgeAsk[]): Graded[] {
  // A1's agreement block: the largest turn-1 cache write among the question's A1 draws (agreementBlocks).
  const block = agreementBlocks(recs);
  return recs.map((r) => {
    const row = key.get(r.qid);
    if (!row) throw new Error(`${r.qid} has no key row`);
    const faithful = r.cited.filter((c) => c.faithful).map((c) => c.section);
    const unfaithful = r.cited.filter((c) => !c.faithful).length;
    const cold = r.route === "A1" && r.first_turn ? coldUsd(B_MODEL, r.usd, r.first_turn.cache_write, block.get(r.qid) ?? 0) : r.usd;
    if (row.grade === "scope_disputed") {
      const y = passes(grade(r, yesReadingLabel(row), "strict"), true);
      return { rec: r, grade: row.grade, strict: false, clause: false, correctNone: r.answered && r.found === false && r.cited.length === 0, complete: null, stated: 0, of: 0, undecided: [], offLabel: 0, unfaithful, yesStrict: y, coldUsd: cold };
    }
    const label = settledLabel(row);
    const strict = passes(grade(r, label, "strict"), label.positive);
    const clause = passes(grade(r, label, "clause"), label.positive);
    if (!label.positive) return { rec: r, grade: row.grade, strict: false, clause: false, correctNone: strict, complete: null, stated: 0, of: 0, undecided: [], offLabel: 0, unfaithful, yesStrict: null, coldUsd: cold };
    const rr = rubric.get(r.qid);
    if (!rr) throw new Error(`${r.qid} is a positive with no rubric row`);
    const p = gradeProse(rr, r.summary, judge, asks);
    return { rec: r, grade: row.grade, strict, clause, correctNone: false, complete: p.complete, stated: p.stated, of: p.graded, undecided: p.undecided, offLabel: faithful.filter((s) => !label.accepted.includes(s)).length, unfaithful, yesStrict: null, coldUsd: cold };
  });
}

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Per-arm measures over a set of graded records. */
export function measures(gs: Graded[]) {
  const pos = gs.filter((g) => g.grade === "positive"), neg = gs.filter((g) => g.grade === "none");
  const ms = gs.map((g) => g.rec.ms);
  return {
    records: gs.length,
    positives: { draws: pos.length, terms_complete: pos.filter((g) => g.complete).length, terms_stated: sum(pos.map((g) => g.stated)), terms_of: sum(pos.map((g) => g.of)), terms_undecided: sum(pos.map((g) => g.undecided.length)), strict: pos.filter((g) => g.strict).length, clause: pos.filter((g) => g.clause).length, off_label: sum(pos.map((g) => g.offLabel)) },
    none: { draws: neg.length, correct_none: neg.filter((g) => g.correctNone).length },
    unfaithful_citations: sum(gs.map((g) => g.unfaithful)),
    usd_per_question: gs.length ? r6(sum(gs.map((g) => g.rec.usd)) / gs.length) : null,
    cold_usd_per_question: gs.length ? r6(sum(gs.map((g) => g.coldUsd)) / gs.length) : null,
    usd_total: r4(sum(gs.map((g) => g.rec.usd))),
    p50_s: gs.length ? Math.round(quantile(ms, 0.5) / 100) / 10 : null, p95_s: gs.length ? Math.round(quantile(ms, 0.95) / 100) / 10 : null,
    turns: sum(gs.map((g) => g.rec.turns)), searches: sum(gs.map((g) => g.rec.searches)), none_checks: gs.filter((g) => g.rec.none_check).length, retried: gs.filter((g) => g.rec.retried).length,
    rerank_fills: sum(gs.map((g) => g.rec.rerank_fills ?? 0)), rerank_errors: sum(gs.map((g) => g.rec.rerank_errors ?? 0)),
    malformed: gs.filter((g) => g.rec.outcome === "malformed").length, no_answer: gs.filter((g) => g.rec.outcome === "no_answer").length,
    routes: Object.fromEntries([...new Set(gs.map((g) => g.rec.route))].map((x) => [x, gs.filter((g) => g.rec.route === x).length])),
  };
}

/** Per-question paired differences (router minus control) in the number of draws that pass `pick`. */
export function paired(gs: Graded[], qids: string[], pick: (g: Graded) => boolean, a = "R", b = "C0"): { qid: string; a: number; b: number; d: number }[] {
  return qids.map((q) => {
    const k = (arm: string) => gs.filter((g) => g.rec.qid === q && g.rec.arm === arm && pick(g)).length;
    return { qid: q, a: k(a), b: k(b), d: k(a) - k(b) };
  });
}
export function testsOf(rows: { d: number }[]) {
  const f = signFlipExact(rows.map((x) => x.d)), s = signTest(rows.map((x) => x.d));
  return { n: rows.length, sum_d: f.sum, nonzero: f.nonzero, signflip_p: f.p, sign: { router_more: s.plus, control_more: s.minus, p: s.p } };
}

export function main() {
  const { flags } = parseArgs();
  const base = typeof flags.tag === "string" ? flags.tag : "main";
  // --with <tag>: amendment 1's whole-router analysis, stage 1 and stage 2 together; secondary, never an adopt verdict.
  const extra = typeof flags.with === "string" ? flags.with : null;
  const tag = extra ? `${base}+${extra}` : base;
  type Run = { questions: string[]; arms: string[]; draws: number; stopped_before: string | null; split: string; scope: string | null; results: Rec[] };
  const load = (t: string): { run: Run; file: string } => {
    const full = join(OUT_DIR, `cite-${t}.json`), stopped = join(OUT_DIR, `cite-${t}.stopped.json`);
    const file = existsSync(full) ? full : stopped;
    return { run: JSON.parse(readFileSync(file, "utf8")) as Run, file };
  };
  const first = load(base);
  let run = first.run, runFile = first.file;
  if (extra) {
    const second = load(extra);
    if (second.run.draws !== run.draws || second.run.arms.join() !== run.arms.join()) throw new Error("--with: the two runs differ in arms or draws");
    if (second.run.questions.some((q) => run.questions.includes(q))) throw new Error("--with: the two runs share a question");
    if (run.stopped_before !== null) throw new Error("--with: stage 1 did not finish");
    run = { ...second.run, questions: [...run.questions, ...second.run.questions], scope: `${run.scope}+${second.run.scope}`, results: [...run.results, ...second.run.results] };
    runFile = `${first.file} + ${second.file}`;
  }
  const keyRows = (JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "key.json"), "utf8")) as { questions: HeldoutRow[] }).questions;
  const key = new Map(keyRows.map((r) => [r.qid, r]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: RubricRow[] }).questions.map((r) => [r.qid, r]));
  const draws = Array.from({ length: run.draws }, (_, i) => i + 1);
  const sets = completeSets(run.results, run.questions, run.arms, draws, run.stopped_before !== null);
  if (sets.refuse) throw new Error(`the run's records are not a complete paired set: ${sets.refuse}`);
  const kept = new Set(sets.kept);
  const recs = run.results.filter((r) => kept.has(r.qid));
  const cache: Record<string, Verdict> = existsSync(JUDGE_CACHE) ? (JSON.parse(readFileSync(JUDGE_CACHE, "utf8")).verdicts as Record<string, Verdict>) : {};
  const judge: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);
  const asks: JudgeAsk[] = [];
  const gs = gradeRecords(recs, key, rubric, judge, asks);
  const pending = [...new Map(asks.map((a) => [a.key, a])).values()];

  const byArm = (arm: string, f: (g: Graded) => boolean = () => true) => gs.filter((g) => g.rec.arm === arm && f(g));
  const kinds = ["rofr", "assignment", "change_of_control"];
  const measuredQ = (g: Graded) => g.grade !== "scope_disputed";
  const table: Record<string, Record<string, unknown>> = {};
  for (const arm of run.arms) {
    table[arm] = { overall: measures(byArm(arm, measuredQ)) };
    for (const k of kinds) table[arm][k] = measures(byArm(arm, (g) => measuredQ(g) && g.rec.kind === k));
    for (const h of [...new Set(gs.map((g) => g.rec.half))]) table[arm][`half_${h}`] = measures(byArm(arm, (g) => measuredQ(g) && g.rec.half === h));
    table[arm].per_draw_terms_complete = draws.map((d) => byArm(arm, (g) => g.grade === "positive" && g.rec.draw === d && Boolean(g.complete)).length);
    table[arm].per_draw_strict = draws.map((d) => byArm(arm, (g) => g.grade === "positive" && g.rec.draw === d && g.strict).length);
  }

  const positives = sets.kept.filter((q) => key.get(q)!.grade === "positive");
  const nones = sets.kept.filter((q) => key.get(q)!.grade === "none");
  const disputed = sets.kept.filter((q) => key.get(q)!.grade === "scope_disputed");
  const hasPair = run.arms.includes("R") && run.arms.includes("C0");
  let tests: Record<string, unknown> | null = null, verdict: Record<string, unknown> | null = null;
  if (hasPair) {
    const complete = paired(gs, positives, (g) => Boolean(g.complete));
    const primary = testsOf(complete);
    const perKind = kinds.map((k) => ({ kind: k, ...testsOf(complete.filter((x) => key.get(x.qid)!.kind === k)) }));
    const adj = holm(perKind.map((x) => x.signflip_p));
    const issuerOf = (q: string) => q.replace(/-(rofr|assignment|change_of_control)$/, "");
    const agreements = [...new Set(complete.map((x) => issuerOf(x.qid)))].map((i) => ({ issuer: i, d: sum(complete.filter((x) => issuerOf(x.qid) === i).map((x) => x.d)) }));
    const strict = paired(gs, positives, (g) => g.strict);
    const clause = paired(gs, positives, (g) => g.clause);
    const none = paired(gs, nones, (g) => g.correctNone);
    tests = {
      primary_terms_complete: { population: `${positives.length} graded positives`, ...primary },
      terms_complete_by_kind: perKind.map((x, i) => ({ ...x, holm_p: adj[i] })),
      terms_complete_agreement_level: { agreements: agreements.length, ...testsOf(agreements) },
      terms_complete_by_half: Object.fromEntries(["A", "B", "smoke"].map((h) => [h, complete.filter((x) => key.get(x.qid)!.half === h)]).filter(([, xs]) => (xs as unknown[]).length).map(([h, xs]) => [h, testsOf(xs as { d: number }[])])),
      settled_strict: testsOf(strict),
      settled_clause: testsOf(clause),
      correct_none: testsOf(none),
      per_question: complete.map((x, i) => ({ ...x, strict_d: strict[i].d })),
    };
    const R = table.R.overall as ReturnType<typeof measures>, C = table.C0.overall as ReturnType<typeof measures>;
    const synFile = join(OUT_DIR, "synthetic.json");
    const syn = existsSync(synFile) ? (JSON.parse(readFileSync(synFile, "utf8")) as { gate: { passes: boolean } }).gate : null;
    const cond = {
      "1_primary": { pass: primary.sum_d > 0 && primary.signflip_p < 0.05, detail: `sum d ${primary.sum_d}, exact sign-flip p ${primary.signflip_p.toPrecision(3)}; complete draws R ${R.positives.terms_complete} vs C0 ${C.positives.terms_complete} of ${R.positives.draws}` },
      "2_no_citation_loss": { pass: !(Number((tests.settled_strict as ReturnType<typeof testsOf>).sum_d) < 0 && (tests.settled_strict as ReturnType<typeof testsOf>).signflip_p < 0.05), detail: `settled strict R ${R.positives.strict} vs C0 ${C.positives.strict}; sign-flip p ${(tests.settled_strict as ReturnType<typeof testsOf>).signflip_p.toPrecision(3)}` },
      "3_no_invented_none": { pass: R.none.correct_none >= C.none.correct_none - 3, detail: `correct none R ${R.none.correct_none} vs C0 ${C.none.correct_none} of ${R.none.draws}` },
      "4_no_new_false_citations": { pass: R.unfaithful_citations <= C.unfaithful_citations + 3, detail: `unfaithful citations R ${R.unfaithful_citations} vs C0 ${C.unfaithful_citations}` },
      "5_cost_latency": { pass: R.cold_usd_per_question! <= 3 * C.usd_per_question! && R.p95_s! < 30, detail: `cold $/question R ${R.cold_usd_per_question} (measured ${R.usd_per_question}) vs C0 ${C.usd_per_question} = ${(R.cold_usd_per_question! / C.usd_per_question!).toFixed(2)}x; p95 R ${R.p95_s} s, C0 ${C.p95_s} s` },
      "6_synthetic_gate": { pass: syn ? syn.passes : null, detail: syn ? "eval/realism/router-round/synthetic.json" : "not run" },
    };
    const all = Object.values(cond).map((c) => c.pass);
    verdict = {
      conditions: cond,
      verdict: run.split === "smoke" ? "smoke: not measured" : extra ? `secondary (amendment 1, whole router): ${all.every((x) => x === true) ? "would clear all six; a candidate for a confirmatory round at most" : cond["1_primary"].pass ? "content gain, gate failed" : "no clear win"}` : all.every((x) => x === true) ? "adopt candidate" : cond["1_primary"].pass ? `content gain, gate failed (${Object.entries(cond).filter(([, c]) => c.pass !== true).map(([k]) => k).join(", ")})` : "no clear win",
    };
  }
  const disputedRows = disputed.map((q) => ({
    qid: q, yes_reading: key.get(q)!.yes_reading ?? [],
    by_arm: Object.fromEntries(run.arms.map((arm) => [arm, byArm(arm, (g) => g.rec.qid === q).sort((a, b) => a.rec.draw - b.rec.draw).map((g) => ({ draw: g.rec.draw, route: g.rec.route, found: g.rec.found, cited: g.rec.cited.filter((c) => c.faithful).map((c) => c.section), passes_yes_reading: g.yesStrict, summary: g.rec.summary }))])),
  }));
  const out = {
    schema: "clarity-router-round-summary/v1", tag, run_file: runFile.replaceAll(`${REPO_ROOT}/`, ""), split: run.split, scope: run.scope, stopped_before: run.stopped_before,
    kept_questions: sets.kept.length, dropped_questions: sets.dropped, population: { graded_positives: positives.length, none: nones.length, disputed: disputed.length },
    judge: { cached_verdicts_used: Object.keys(cache).length, undecided_pending: pending.length },
    measures: table, tests, adopt_rule: verdict, disputed: disputedRows,
  };
  return { out, pending, cache, gs, tag };
}

async function cli() {
  const { flags } = parseArgs();
  let { out, pending, cache, tag } = main();
  if (flags.judge && pending.length) {
    const { judgeAll } = await import("./router-round-judge.js");
    const fresh = await judgeAll(pending);
    Object.assign(cache, fresh);
    writeFileSync(JUDGE_CACHE, `${JSON.stringify({ schema: "clarity-router-round-judge-cache/v1", note: "Haiku judge verdicts on held-out rubric terms code could not decide in the router round's answers (rubric-judge.ts's prompt and parser), keyed by question, term and the exact text shown. field 0 = the summary states the term; null = it does not.", verdicts: Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b))) }, null, 1)}\n`);
    ({ out, pending } = main());
  }
  const file = join(OUT_DIR, `summary-${tag}.json`);
  writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
  const m = out.measures as Record<string, { overall: ReturnType<typeof measures> }>;
  for (const [arm, t] of Object.entries(m)) {
    const o = t.overall;
    console.log(`${arm.padEnd(3)} complete ${o.positives.terms_complete}/${o.positives.draws} terms ${o.positives.terms_stated}/${o.positives.terms_of} (undecided ${o.positives.terms_undecided}) strict ${o.positives.strict} clause ${o.positives.clause} none ${o.none.correct_none}/${o.none.draws} off-label ${o.positives.off_label} unfaithful ${o.unfaithful_citations} $/q ${o.usd_per_question} cold ${o.cold_usd_per_question} p50 ${o.p50_s}s p95 ${o.p95_s}s malformed ${o.malformed} no-answer ${o.no_answer} routes ${JSON.stringify(o.routes)}`);
  }
  if (out.tests) console.log(JSON.stringify((out.tests as Record<string, unknown>).primary_terms_complete));
  if (out.adopt_rule) console.log(JSON.stringify(out.adopt_rule, null, 1));
  if (pending.length) console.log(`${pending.length} judge questions not cached: rerun with --judge (their terms count as not stated)`);
  console.log(`wrote ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await cli();
