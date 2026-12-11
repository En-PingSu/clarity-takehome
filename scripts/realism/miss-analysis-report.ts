/**
 * Miss analysis round, measures and tests for the citation run (docs/evaluation/miss-analysis-prereg.md).
 * No model calls. Reads eval/realism/miss-analysis/cite-<tag>.json and the corpus, writes
 * eval/realism/miss-analysis/summary-<tag>.json and prints the tables.
 *
 * Every record is re-scored with scoreOutcome (retrieval-round-lib.ts): strict credit needs
 * `found: true`, and a correct "none" needs an explicit valid negative answer. A run the cap stopped
 * (the runner writes cite-<tag>.stopped.json, with stopped_before set) is reported on the questions that
 * have every draw of both arms, and the summary names the stop and the questions dropped, as the
 * pre-registered stopping rule says (prereg section 8). A run that did not stop must be complete, and
 * repeated or unexpected records are refused (completeSets in retrieval-round-lib.ts).
 *
 * Retired check, kept as registered: the terms rubric (rubric-lib.ts, docs/evaluation/realism.md) replaces
 * periodOk in the headline numbers on 2026-12-11. Its known gap: the period check passes an answer when each period it
 * states appears somewhere in the labelled or cited text. It credits an answer that omits the initial
 * exercise period but states a later window (Pretzel Time, REAL-C06-rofr), treats business, calendar
 * and unqualified days alike, accepts uncited label text, and does not parse "one hundred and eighty-
 * (180-) days". docs/evaluation/miss-analysis.md, section 3.2, gives the corrected counts.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/miss-analysis-report.ts [--tag main] [--control C0] [--arm D1]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";
import { completeSets, loadCorpus, looseFound, mcnemarExact, quantile, scoreOutcome } from "./retrieval-round-lib.js";

const { flags } = parseArgs();
const tag = typeof flags.tag === "string" ? flags.tag : "main";
const CONTROL = typeof flags.control === "string" ? flags.control : "C0";
const ARM = typeof flags.arm === "string" ? flags.arm : "D1";
const DIR = join(REPO_ROOT, "eval/realism/miss-analysis");
// A complete run writes cite-<tag>.json (and removes any stale stopped file); a run the cap stopped writes cite-<tag>.stopped.json.
const completeFile = join(DIR, `cite-${tag}.json`), stoppedFile = join(DIR, `cite-${tag}.stopped.json`);
if (existsSync(completeFile) && existsSync(stoppedFile)) { console.error(`refusing: both ${completeFile} and ${stoppedFile} exist; a later run with tag ${tag} stopped at the cap, so move one of them aside`); process.exit(3); }
const runFile = existsSync(completeFile) ? completeFile : stoppedFile;
const run = JSON.parse(readFileSync(runFile, "utf8")) as { results: Rec[]; draws: number; arms: string[]; half: string | null; stopped_before: string | null };
const { questions, world, halfOf } = await loadCorpus();
const qById = new Map(questions.map((q) => [q.qid, q]));

interface Cit { section: string; faithful: boolean; correct: boolean; quote: string }
interface Rec { qid: string; arm: string; draw: number; half: string; kind: string; positive: boolean; answered: boolean; found: boolean | null; strict_found: boolean; citations: number; faithful: number; correct: number; false_citations: number; off_label: number; usd: number; ms: number; cited: Cit[]; summary: string | null; outcome: string; expected_sections: string[]; searches: number; turns: number; retried: boolean; none_check: unknown }

/** Pre-registered lists (prereg section 3): the five questions every arm and draw has missed, and the seven that pass in some draws only. */
export const STABLE = ["REAL-C01-rofr", "REAL-C03-change_of_control", "REAL-C05-assignment", "REAL-C07-change_of_control", "REAL-C11-change_of_control"];
export const FLAKY = ["REAL-C05-change_of_control", "REAL-C06-change_of_control", "REAL-C06-rofr", "REAL-C08-change_of_control", "REAL-C10-assignment", "REAL-C12-change_of_control", "REAL-E03-rofr"];

const base = (s: string) => s.replace(/\/p\d+$/, "");
const under = (c: string, l: string) => base(c) === base(l) || base(c).startsWith(`${base(l)}.`);
/** Sensitivity (prereg 4.3): parts of one clause count once, and a sub-section counts with its labelled parent. */
function clauseStrict(r: Rec): boolean {
  if (!r.positive) return false;
  const clauses = new Set(r.cited.filter((c) => c.faithful).map((c) => base(c.section)));
  const on = [...clauses].filter((cl) => r.expected_sections.some((l) => under(cl, l)));
  return on.length > 0 && on.length >= clauses.size - on.length;
}
const WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fifteen: 15, twenty: 20, thirty: 30, "forty-five": 45, sixty: 60, ninety: 90 };
/** Periods a text states, as "n:unit" (d, w, m), from "30 days", "thirty (30) days", "30-day", "three weeks", "20 business days". */
function periods(t: string): Set<string> {
  const out = new Set<string>();
  for (const m of t.toLowerCase().matchAll(/\b(\d{1,3}|[a-z]+(?:-[a-z]+)?)(?:\s*\(\d{1,3}\))?[\s-]+(?:business |calendar )?(day|week|month)s?\b/g)) {
    const v = /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS[m[1]];
    if (v) out.add(`${v}:${m[2][0]}`);
  }
  return out;
}
/** Completeness (prereg 4.2): on ROFR and co-sale positives whose labelled text states a period, the answer states one and every period it states is in the labelled or cited sections. */
function periodOk(r: Rec): boolean | null {
  if (!r.positive || !["rofr", "cosale"].includes(r.kind)) return null;
  const q = qById.get(r.qid)!;
  const doc = `policy:${q.issuer_id}`;
  const labelText = q.expected.map((s) => world.sectionText(doc, s) ?? "").join(" ");
  if (!periods(labelText).size) return null;
  const said = periods(r.summary ?? "");
  if (!said.size) return false;
  const pool = periods(`${labelText} ${r.cited.map((c) => world.sectionText(doc, c.section) ?? "").join(" ")}`);
  return [...said].every((p) => pool.has(p));
}

const arms = [CONTROL, ARM];
const draws = Array.from({ length: run.draws }, (_, i) => i + 1);
// Complete pairs only: every question of the run's half, under both arms, in every draw, exactly once.
const stopped = run.stopped_before ?? null;
const sets = completeSets(run.results.filter((r) => arms.includes(r.arm)), questions.filter((q) => !run.half || halfOf(q.qid) === run.half).map((q) => q.qid), arms, draws, stopped !== null);
if (sets.refuse) { console.error(`refusing: ${sets.refuse}`); process.exit(3); }
if (stopped) console.log(`the ${tag} run stopped at the cap before ${stopped}: reporting ${sets.kept.length} questions with every draw of both arms; dropped ${sets.dropped.length} (${sets.dropped.join(", ")})`);
const keptSet = new Set(sets.kept);
const recs = run.results.filter((r) => arms.includes(r.arm) && keptSet.has(r.qid));
// Re-score every record under one rule, and list the outcomes the rule changed.
const rescored: string[] = [];
for (const r of recs) {
  const s = scoreOutcome(r);
  if (s.strict_found !== r.strict_found || s.outcome !== r.outcome) rescored.push(`${r.qid}/${r.arm}/${r.draw}: ${r.outcome} -> ${s.outcome}`);
  Object.assign(r, s);
}
const pos = (rs: Rec[]) => rs.filter((r) => r.positive);
function measures(rs: Rec[]) {
  const p = pos(rs), neg = rs.filter((r) => !r.positive);
  const faithful = p.reduce((a, r) => a + r.faithful, 0), on = p.reduce((a, r) => a + r.correct, 0);
  const po = p.map(periodOk).filter((x) => x !== null) as boolean[];
  const ms = rs.map((r) => r.ms);
  return {
    records: rs.length, positives: p.length, strict: p.filter((r) => r.strict_found).length, any: p.filter(looseFound).length, clause_level: p.filter(clauseStrict).length,
    strict_tune: p.filter((r) => r.half === "tune" && r.strict_found).length, strict_test: p.filter((r) => r.half === "test" && r.strict_found).length,
    correct_none: neg.filter((r) => r.outcome === "correct_none").length, negatives: neg.length,
    citations: p.reduce((a, r) => a + r.citations, 0), on_label: on, off_label: p.reduce((a, r) => a + r.off_label, 0), false_citations: rs.reduce((a, r) => a + r.false_citations, 0),
    off_label_per_question: Math.round((p.reduce((a, r) => a + r.off_label, 0) / Math.max(1, p.length)) * 1000) / 1000,
    precision: faithful ? Math.round((on / faithful) * 1000) / 10 : null,
    period_ok: po.filter(Boolean).length, period_checked: po.length,
    usd_per_question: Math.round((rs.reduce((a, r) => a + r.usd, 0) / Math.max(1, rs.length)) * 1e4) / 1e4,
    p50_s: Math.round(quantile(ms, 0.5) / 100) / 10, p95_s: Math.round(quantile(ms, 0.95) / 100) / 10,
    searches: rs.reduce((a, r) => a + r.searches, 0), retried: rs.filter((r) => r.retried).length, none_checks: rs.filter((r) => r.none_check).length,
  };
}
const byArm = Object.fromEntries(arms.map((a) => [a, { all: measures(recs.filter((r) => r.arm === a)), ...Object.fromEntries(draws.map((d) => [`draw${d}`, measures(recs.filter((r) => r.arm === a && r.draw === d))])) }]));

/** Per-question pass counts over the draws; the exact sign test on questions whose counts differ (McNemar's test when there is one draw). */
function signTest(half: string | null) {
  const qids = [...new Set(pos(recs).filter((r) => !half || r.half === half).map((r) => r.qid))];
  const count = (q: string, a: string) => recs.filter((r) => r.qid === q && r.arm === a && r.strict_found).length;
  const armBetter = qids.filter((q) => count(q, ARM) > count(q, CONTROL)), ctlBetter = qids.filter((q) => count(q, ARM) < count(q, CONTROL));
  return { questions: qids.length, arm_better: armBetter, control_better: ctlBetter, p: mcnemarExact(armBetter.length, ctlBetter.length) };
}
function mcnemarDraw(d: number, half: string | null) {
  const qids = [...new Set(pos(recs).filter((r) => !half || r.half === half).map((r) => r.qid))];
  const pass = (q: string, a: string) => recs.some((r) => r.qid === q && r.arm === a && r.draw === d && r.strict_found);
  const b = qids.filter((q) => pass(q, ARM) && !pass(q, CONTROL)), c = qids.filter((q) => !pass(q, ARM) && pass(q, CONTROL));
  return { draw: d, arm_only: b, control_only: c, p: mcnemarExact(b.length, c.length) };
}
const tests = { sign_test_test: signTest("test"), sign_test_all: signTest(null), sign_test_tune: signTest("tune"), mcnemar_by_draw_test: draws.map((d) => mcnemarDraw(d, "test")), mcnemar_by_draw_all: draws.map((d) => mcnemarDraw(d, null)) };
const rate = (list: string[]) => Object.fromEntries(list.map((q) => [q, Object.fromEntries(arms.map((a) => [a, `${recs.filter((r) => r.qid === q && r.arm === a && r.strict_found).length}/${recs.filter((r) => r.qid === q && r.arm === a).length}`]))]));
const bands = { stable: rate(STABLE), flaky: rate(FLAKY) };

const A = byArm[ARM].all, C = byArm[CONTROL].all;
/** The adopt rule (prereg 5). Significance is not required; it cannot be reached on this set. */
const adopt = {
  "1 test strict at least the control's": A.strict_test >= C.strict_test,
  "2 all-58 strict at least the control's": A.strict >= C.strict,
  "3 no more false citations, correct none at least the control's": A.false_citations <= C.false_citations && A.correct_none >= C.correct_none,
  "4 off-label citations per question at most the control's": A.off_label_per_question <= C.off_label_per_question,
  "5 period completeness at most 1 below the control's": A.period_ok >= C.period_ok - 1,
  "6 cost at most 1.2x the control's, p95 under 30 s": A.usd_per_question <= 1.2 * C.usd_per_question && A.p95_s < 30,
};
const verdict = Object.values(adopt).every(Boolean) ? "promising: carry to a larger held-out set and a synthetic B run" : "drop";
for (const a of arms) console.log(a, JSON.stringify(byArm[a].all));
console.log(JSON.stringify(tests, null, 1));
console.log(JSON.stringify(bands, null, 1));
console.log(JSON.stringify(adopt, null, 1), verdict);
console.log(`re-scored outcomes: ${rescored.length ? rescored.join("; ") : "none changed"}`);
writeFileSync(join(DIR, `summary-${tag}.json`), `${JSON.stringify({ schema: "clarity-miss-analysis-summary/v1", tag, control: CONTROL, arm: ARM, draws, ...(stopped ? { stopped_before: stopped, questions_kept: sets.kept.length, questions_dropped: sets.dropped } : {}), rescored, by_arm: byArm, tests, bands, adopt, verdict }, null, 1)}\n`);
