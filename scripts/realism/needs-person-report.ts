/**
 * The "needs a person" round's measures (docs/evaluation/needs-person-prereg.md), offline (no model calls).
 *
 * Grades every draw of the NP arm (eval/realism/needs-person/cite-<tag>.json, written by
 * miss-analysis-cite.ts --arms NP --out needs-person) under the settled key through needs-person-lib.ts,
 * and, for comparison, the miss analysis's three recorded C0 draws (eval/realism/miss-analysis/cite-main.json:
 * the same harness, rules and model, without the third answer) under the same grading.
 *
 * Reported per draw and pooled: settled strict and clause-level passes (53 positives, 5 "none"), the
 * escalation rate on those 58 (needs_person on a graded question: never a pass), needs_person on the 5
 * scope-disputed questions (correct there), every escalation with its reason, and cost per question.
 * A run the cap stopped is reported on its complete draws only, and says so.
 *
 *   npx tsx scripts/realism/needs-person-report.ts [--tag main]      # writes eval/realism/needs-person/summary-<tag>.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../lib/common.js";
import { SETTLED_KEY_PATH, checkKey } from "./build-settled-key.js";
import { REALISM_REPO_DIR } from "./lib.js";
import { gradeNp, summarizeNp, type NpRecord, type NpSummary } from "./needs-person-lib.js";
import type { SettledRow } from "./settled-key-lib.js";

type Rec = NpRecord & { arm: string; draw: number; usd: number; ms: number; summary: string | null };
const { flags } = parseArgs();
const tag = typeof flags.tag === "string" ? flags.tag : "main";
const dir = join(REALISM_REPO_DIR, "needs-person");
const stoppedFile = join(dir, `cite-${tag}.stopped.json`), fullFile = join(dir, `cite-${tag}.json`);
if (existsSync(stoppedFile) && existsSync(fullFile)) throw new Error(`both ${fullFile} and ${stoppedFile} exist; move the older aside`);
const runFile = existsSync(fullFile) ? fullFile : stoppedFile;
const run = JSON.parse(readFileSync(runFile, "utf8")) as { draws: number; arms: string[]; stopped_before: string | null; results: Rec[]; np_rule?: string };
if (run.arms.join() !== "NP") throw new Error(`expected an NP-only run, got arms ${run.arms.join(",")}`);

const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };
const problems = checkKey(key as Parameters<typeof checkKey>[0]);
if (problems.length) throw new Error(`the settled key does not match its own provenance:\n${problems.join("\n")}`);
const rows = key.questions;

const short = (qid: string) => qid.replace(/^REAL-/, "");
const drawsOf = (recs: Rec[], arm: string, n: number) => Array.from({ length: n }, (_, i) => ({ draw: i + 1, records: recs.filter((r) => r.arm === arm && r.draw === i + 1) }));
const complete = (records: Rec[]) => records.length === rows.length && rows.every((row) => records.some((r) => r.qid === row.qid));

const npDraws = drawsOf(run.results, "NP", run.draws);
const incomplete = npDraws.filter((d) => !complete(d.records)).map((d) => d.draw);
if (incomplete.length && !run.stopped_before) throw new Error(`the run did not stop, but draw(s) ${incomplete.join(", ")} are incomplete`);
const npKept = npDraws.filter((d) => complete(d.records));
const ma = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "miss-analysis", "cite-main.json"), "utf8")) as { results: Rec[] };
const c0Draws = drawsOf(ma.results, "C0", 3);

const summarize = (ds: { draw: number; records: Rec[] }[]) => ds.map((d) => ({ draw: d.draw, ...summarizeNp(d.records, rows), usd: d.records.reduce((a, r) => a + r.usd, 0) }));
const np = summarize(npKept), c0 = summarize(c0Draws);
type S = NpSummary & { draw: number; usd: number };
const pool = (xs: S[]) => ({
  draws: xs.length,
  positives_strict: xs.reduce((a, x) => a + x.positives_strict.pass, 0), positives_clause: xs.reduce((a, x) => a + x.positives_clause.pass, 0), positives_of: xs.reduce((a, x) => a + x.positives_strict.of, 0),
  none: xs.reduce((a, x) => a + x.none.pass, 0), none_of: xs.reduce((a, x) => a + x.none.of, 0),
  escalations: xs.reduce((a, x) => a + x.escalations.all, 0), escalations_of: xs.reduce((a, x) => a + x.escalations.of, 0),
  escalation_rate_by_draw: xs.map((x) => Math.round(x.escalations.rate * 1e4) / 1e4),
  disputed_needs_person: xs.reduce((a, x) => a + x.disputed.pass, 0), disputed_of: xs.reduce((a, x) => a + x.disputed.of, 0),
  all_strict: xs.reduce((a, x) => a + x.all_strict.pass, 0), all_of: xs.reduce((a, x) => a + x.all_strict.of, 0),
  usd_per_question: xs.length ? Math.round((xs.reduce((a, x) => a + x.usd, 0) / (xs.length * rows.length)) * 1e5) / 1e5 : null,
});

// Every handoff, graded or disputed, with its reason, and how often each question was handed off.
const handoffs = npKept.flatMap((d) => d.records.filter((r) => r.needs_person).map((r) => {
  const row = rows.find((x) => x.qid === r.qid)!;
  return { qid: short(r.qid), draw: d.draw, grade: row.grade, verdict: gradeNp(r, row, "strict").verdict, reason: r.needs_person!.reason, considered: r.needs_person!.considered, considered_unknown: r.needs_person!.considered_unknown };
}));
const perQuestion = rows.map((row) => {
  const recs = npKept.map((d) => d.records.find((r) => r.qid === row.qid)!);
  return { qid: short(row.qid), grade: row.grade, needs_person: recs.filter((r) => r.needs_person).length, strict_pass: recs.filter((r) => gradeNp(r, row, "strict").verdict === "pass").length, draws: recs.length };
}).filter((q) => q.needs_person || (q.grade !== "scope_disputed" && q.strict_pass < q.draws));
// The disputed questions' answers in C0's recorded draws, for the side by side.
const c0Disputed = Object.fromEntries(rows.filter((r) => r.grade === "scope_disputed").map((row) => [short(row.qid), c0.map((x) => x.disputed.answers[short(row.qid)])]));

const out = {
  schema: "clarity-needs-person-summary/v1", key_version: key.version, tag, run_file: runFile.replace(`${REALISM_REPO_DIR}/`, ""), np_rule: run.np_rule ?? null,
  stopped_before: run.stopped_before, draws_kept: npKept.map((d) => d.draw), draws_dropped: incomplete,
  note: "Settled key. Positives of 53 and \"none\" of 5 (the 58 graded questions); a needs_person answer on one of them is an escalation, never a pass. On the 5 scope-disputed questions needs_person is the correct answer. all_strict = graded strict passes + disputed needs_person, of 63. C0 is the miss analysis's three recorded draws (same harness, rules and model, no third answer).",
  pooled: { NP: pool(np), C0: pool(c0) },
  by_draw: { NP: np, C0: c0 },
  c0_disputed_answers: c0Disputed,
  handoffs, per_question: perQuestion,
};
writeFileSync(join(dir, `summary-${tag}.json`), `${JSON.stringify(out, null, 1)}\n`);

const line = (name: string, x: S) => `${name.padEnd(6)} d${x.draw}  strict ${x.positives_strict.pass}/53 + ${x.none.pass}/5  clause ${x.positives_clause.pass}/53  escalated ${x.escalations.all}/58 (${(x.escalations.rate * 100).toFixed(1)}%: ${x.escalations.qids.join(", ") || "-"})  disputed needs_person ${x.disputed.pass}/5  all ${x.all_strict.pass}/63  $${x.usd.toFixed(3)}`;
for (const x of np) console.log(line("NP", x));
for (const x of c0) console.log(line("C0", x));
console.log(`\npooled NP: ${JSON.stringify(out.pooled.NP)}\npooled C0: ${JSON.stringify(out.pooled.C0)}`);
if (incomplete.length) console.log(`\nthe run stopped at the cap before ${run.stopped_before}; incomplete draw(s) ${incomplete.join(", ")} dropped`);
console.log(`\nhandoffs (${handoffs.length}):`);
for (const h of handoffs) console.log(`  ${h.qid.padEnd(26)} d${h.draw} ${h.grade.padEnd(14)} ${h.verdict.padEnd(9)} [${h.considered.join(", ")}] ${h.reason}`);
console.log(`\nwrote ${join(dir, `summary-${tag}.json`)}`);
