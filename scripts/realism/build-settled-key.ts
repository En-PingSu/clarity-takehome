/**
 * Builds the settled answer key (eval/realism/real-rules-settled-key-v1.json) from two blind readings of
 * the 63 real-agreement questions, and checks a committed key against its own provenance. No model calls.
 *
 *   npx tsx scripts/realism/build-settled-key.ts --audit <corrected-labels.json> --second <labels.json>
 *   npx tsx scripts/realism/build-settled-key.ts --check
 *
 * The two readings stay outside the repo; the key keeps every section each reader named, so --check
 * re-derives every settled row from the file alone. The committed key (real-rules-questions.json) is read,
 * never written.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { REALISM_REPO_DIR } from "./lib.js";
import { SETTLED_KEY_SCHEMA, SETTLED_KEY_VERSION, settle, type Decisions, type Reading, type SettledRow } from "./settled-key-lib.js";

export const SETTLED_KEY_PATH = join(REALISM_REPO_DIR, "real-rules-settled-key-v1.json");

/** The author's settlement of 2026-12-11: the decisions no mechanical rule makes. */
export const DECISIONS: Decisions = {
  scope_disputed: {
    "REAL-C01-rofr": "both readers find no right of first refusal, first offer or first negotiation over a sale or transfer; the committed CUAD label holds put, call and breach options and a consent rule, CUAD's broader Rofr/Rofo/Rofn category",
    "REAL-C05-assignment": "both readers find no rule on assigning the agreement in the filed amendment; the committed CUAD label voids a sale that breaks the first-refusal right, and the base distributor agreement is not in the filing",
    "REAL-C03-change_of_control": "the readers disagree: the audit finds no clause on a party's own change of control (the committed label, a termination right when an investor's unit-holders sell out, answers only if \"its stock\" means stock a party holds); the second reader answers yes from a merger's effect on registration (12.6/p11)",
    "REAL-C02-rofr": "the second reader calls it ambiguous: Article 6 is a first-negotiation right on proposed property joint ventures and 4.1 a subscription right on new securities, and whether either is a right \"over a sale or transfer\" depends on the reading; the audit answers yes (Article 6)",
    "REAL-C08-rofr": "the second reader calls it ambiguous: 3.5 is a first-negotiation right before a new product licence, a transfer only if granting a licence counts as one; the audit answers yes (3.5); both periods are redacted",
  },
  graded_despite_ambiguity: {
    "REAL-C13-rofr": {
      note: "the second reader calls it ambiguous only because 12.03 states two periods; both readers require 12.03, and the author keeps it with both periods as terms",
      terms: [
        "AIRSOPURE may match a bona fide offer for the Center and franchise, or the franchisee's stock, within 15 days after receipt of written notice of its terms (12.03)",
        "the same clause also refers to a 30-day period of nonexercise before a third-party sale may proceed (12.03); a complete answer states both periods",
      ],
    },
  },
};

type Committed = { qid: string; source: string; kind: string; expected: string[] };
type AuditRow = { qid: string; status: string; committed: string[]; required_one_of: string[]; accept: string[]; scope_reading: string[]; blind: boolean; revision?: string };
type SecondRow = { qid: string; answers: string; required: string[]; also_acceptable: string[] };

function committedQuestions(): { qs: Committed[]; halfOf: (qid: string) => string } {
  const qs = (JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-questions.json"), "utf8")) as { questions: Committed[] }).questions;
  const split = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-split.json"), "utf8")) as { tune: { questions: string[] }; test: { questions: string[] } };
  const halfOf = (qid: string) => (split.test.questions.includes(qid) ? "test" : split.tune.questions.includes(qid) ? "tune" : "none");
  return { qs, halfOf };
}

export function auditReading(a: AuditRow): SettledRow["readings"]["audit"] {
  const r: SettledRow["readings"]["audit"] = {
    verdict: a.required_one_of.length ? "yes" : "none", required: a.required_one_of, acceptable: a.accept.filter((s) => !a.required_one_of.includes(s)),
    scope: a.scope_reading, status: a.status, blind: a.blind,
  };
  if (a.revision) r.revision = a.revision;
  return r;
}
export function secondReading(b: SecondRow): Reading {
  const verdict = b.answers === "yes" ? "yes" : b.answers === "none as worded" ? "none" : b.answers === "ambiguous" ? "ambiguous" : null;
  if (!verdict) throw new Error(`${b.qid}: unknown verdict ${JSON.stringify(b.answers)}`);
  return { verdict, required: b.required, acceptable: b.also_acceptable, scope: [] };
}

export function buildKey(rows: SettledRow[]) {
  const n = (g: SettledRow["grade"]) => rows.filter((r) => r.grade === g).length;
  return {
    schema: SETTLED_KEY_SCHEMA,
    version: SETTLED_KEY_VERSION,
    settled_on: "2026-12-11",
    about:
      "The settled answer key for the 63 real-agreement questions, beside the committed key (real-rules-questions.json), which is unchanged. " +
      "Two readers labelled every question blind to every agent answer, from the question and the agreement text: the question audit (`audit`) and a second, independent labeller from a different model family (`second`). " +
      "Both readers are models, not lawyers. The audit's one revision made after it read agent records is marked blind: false (REAL-C11-change_of_control, 8.2.2/p2 made acceptable). " +
      "Each row keeps both readings, the rule applied and the grade. Grading: docs/evaluation/realism.md, \"The settled answer key\"; scripts/realism/settled-key-rescore.ts.",
    rules: {
      positive: "required = the sections both readers require; a positive passes when a faithful citation names a required section and the citations of accepted sections are not outnumbered by the others (scoreOutcome). accepted = any section either reader requires or accepts; a section only in the audit's scope tier, which neither reader requires or accepts, is not accepted",
      none: "both readers find no answer to the question as worded: a correct answer says none and cites nothing",
      scope_disputed: "the author's list of questions whose answer depends on how the question's scope is read: reported apart, never in the graded totals",
      terms: "terms are what a complete answer states; this key grades citations only and does not grade terms",
    },
    counts: { questions: rows.length, readers_agree: rows.filter((r) => r.readers_agree).length, positive: n("positive"), none: n("none"), scope_disputed: n("scope_disputed") },
    questions: rows,
  };
}

/** Re-derives every settled row from the readings the key file holds, and returns the differences. */
export function checkKey(key: ReturnType<typeof buildKey>): string[] {
  const problems: string[] = [];
  const { qs, halfOf } = committedQuestions();
  if (key.questions.length !== qs.length) problems.push(`${key.questions.length} rows for ${qs.length} committed questions`);
  for (const q of qs) {
    const row = key.questions.find((r) => r.qid === q.qid);
    if (!row) { problems.push(`${q.qid}: no row`); continue; }
    if (JSON.stringify(row.committed) !== JSON.stringify(q.expected)) problems.push(`${q.qid}: committed sections differ from real-rules-questions.json`);
    const again = settle({ qid: q.qid, half: halfOf(q.qid), source: q.source, kind: q.kind, committed: q.expected }, row.readings.audit, row.readings.second, DECISIONS);
    if (JSON.stringify(again) !== JSON.stringify(row)) problems.push(`${q.qid}: the row does not match the settlement rule applied to its own readings`);
  }
  const fresh = buildKey(key.questions);
  if (JSON.stringify(fresh.counts) !== JSON.stringify(key.counts)) problems.push(`counts ${JSON.stringify(key.counts)} should be ${JSON.stringify(fresh.counts)}`);
  return problems;
}

function main() {
  const { values } = parseArgs({ options: { audit: { type: "string" }, second: { type: "string" }, check: { type: "boolean" }, out: { type: "string" } } });
  const out = values.out ?? SETTLED_KEY_PATH;
  if (values.check) {
    const problems = checkKey(JSON.parse(readFileSync(out, "utf8")));
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log(`${out}: every row matches the settlement rule applied to its own readings`);
    return;
  }
  if (!values.audit || !values.second) throw new Error("--audit <corrected-labels.json> and --second <labels.json> are required (or --check)");
  const audit = new Map((JSON.parse(readFileSync(values.audit, "utf8")) as { questions: AuditRow[] }).questions.map((a) => [a.qid, a]));
  const second = new Map((JSON.parse(readFileSync(values.second, "utf8")) as SecondRow[]).map((b) => [b.qid, b]));
  const { qs, halfOf } = committedQuestions();
  if (audit.size !== qs.length || second.size !== qs.length) throw new Error(`readings cover ${audit.size} and ${second.size} questions, not ${qs.length}`);
  for (const qid of [...Object.keys(DECISIONS.scope_disputed), ...Object.keys(DECISIONS.graded_despite_ambiguity)]) if (!qs.some((q) => q.qid === qid)) throw new Error(`decision for unknown question ${qid}`);
  const rows = qs.map((q) => {
    const a = audit.get(q.qid), b = second.get(q.qid);
    if (!a || !b) throw new Error(`${q.qid}: missing from a reading`);
    if ([...a.committed].sort().join() !== [...q.expected].sort().join()) throw new Error(`${q.qid}: the audit's committed sections differ from real-rules-questions.json`);
    return settle({ qid: q.qid, half: halfOf(q.qid), source: q.source, kind: q.kind, committed: q.expected }, auditReading(a), secondReading(b), DECISIONS);
  });
  const key = buildKey(rows);
  writeFileSync(out, `${JSON.stringify(key, null, 1)}\n`);
  console.log(`${out}: ${JSON.stringify(key.counts)}`);
  for (const r of rows.filter((x) => !x.readers_agree)) console.log(`  differ ${r.qid}: ${r.disagreement} -> ${r.grade}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
