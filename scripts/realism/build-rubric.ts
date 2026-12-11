/**
 * Builds the terms rubric (eval/realism/real-rules-rubric-v1.json) for the 53 graded positives of the
 * settled key, from the terms authored in rubric-terms.ts and the two blind readings, and checks a
 * committed rubric against its own provenance. No model calls.
 *
 *   npx tsx scripts/realism/build-rubric.ts --audit <corrected-labels.json> --second <labels.json>
 *   npx tsx scripts/realism/build-rubric.ts --check
 *
 * The file keeps, per question, the words each reader gave (the audit's facts and period, the second
 * reader's key terms), so --check re-derives every term from the file and rubric-terms.ts alone:
 * - every excerpt a term quotes occurs in that reader's words (the second reader's under the section it names);
 * - a term is graded when both readers name it and one of its sections is in a required clause of the
 *   settled key (the same clause, or a sub-section of it); otherwise it is optional and not graded;
 * - every period term's statement and both readers' excerpts that state a length give that length.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { REALISM_REPO_DIR } from "./lib.js";
import { SETTLED_KEY_PATH } from "./build-settled-key.js";
import { RUBRIC_SCHEMA, RUBRIC_VERSION, durations, sameDuration, type RubricRow, type Term, type TermSpec } from "./rubric-lib.js";
import { TERMS } from "./rubric-terms.js";
import { underClause, type SettledRow } from "./settled-key-lib.js";

export const RUBRIC_PATH = join(REALISM_REPO_DIR, "real-rules-rubric-v1.json");

export type Readings = { audit: { facts: string; period: string }; second: { section_id: string; term: string }[] };
export type RubricFileRow = RubricRow & { readings: Readings };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Problems with one term's provenance against the readings (empty when it is sound). */
export function provenanceProblems(qid: string, spec: TermSpec, r: Readings): string[] {
  const p: string[] = [];
  if (spec.audit !== null && !squash(`${r.audit.facts} ${r.audit.period}`).includes(squash(spec.audit))) p.push(`${qid}/${spec.id}: the audit's excerpt is not in its facts or period: ${JSON.stringify(spec.audit)}`);
  if (spec.second !== null && !r.second.some((k) => k.section_id === spec.second!.section && squash(k.term).includes(squash(spec.second!.excerpt)))) p.push(`${qid}/${spec.id}: the second reader's excerpt is not in its key term for ${spec.second.section}: ${JSON.stringify(spec.second.excerpt)}`);
  if (!spec.audit && !spec.second) p.push(`${qid}/${spec.id}: no reader names it`);
  if (spec.period && spec.match) p.push(`${qid}/${spec.id}: a period term is matched by its length, not by keywords`);
  if (!spec.period && !spec.match?.length) p.push(`${qid}/${spec.id}: no way to match it`);
  if (spec.period) {
    for (const [who, text] of [["statement", spec.statement], ["audit", spec.audit], ["second", spec.second?.excerpt]] as const) {
      if (!text) continue;
      const ds = durations(text);
      if (ds.length && !ds.some((d) => sameDuration(d, spec.period!))) p.push(`${qid}/${spec.id}: the ${who} states ${ds.map((d) => d.raw).join(", ")}, not ${spec.period.n} ${spec.period.unit}`);
      if (who === "statement" && !ds.length) p.push(`${qid}/${spec.id}: the statement gives no length`);
    }
  }
  return p;
}

/** The graded flag and its reason, from the two readers and the settled key's required sections. */
export function gradedOf(spec: TermSpec, required: string[]): { graded: boolean; why_optional: string | null } {
  if (!spec.audit || !spec.second) return { graded: false, why_optional: `only the ${spec.audit ? "audit" : "second reader"} names it` };
  if (!spec.sections.some((s) => required.some((r) => underClause(s, r)))) return { graded: false, why_optional: `both readers name it, outside the required clauses (${required.join(", ")})` };
  return { graded: true, why_optional: null };
}

export function buildRows(key: { questions: SettledRow[] }, readings: Map<string, Readings>): { rows: RubricFileRow[]; problems: string[] } {
  const problems: string[] = [];
  const positives = key.questions.filter((r) => r.grade === "positive");
  for (const qid of Object.keys(TERMS)) if (!positives.some((r) => r.qid === qid)) problems.push(`${qid}: terms for a question that is not a graded positive of the settled key`);
  const rows = positives.map((row) => {
    const specs = TERMS[row.qid] ?? [];
    const r = readings.get(row.qid);
    if (!specs.length) problems.push(`${row.qid}: no terms`);
    if (!r) { problems.push(`${row.qid}: no readings`); return null; }
    const ids = new Set<string>();
    const terms: Term[] = specs.map((s) => {
      if (ids.has(s.id)) problems.push(`${row.qid}/${s.id}: duplicate id`);
      ids.add(s.id);
      problems.push(...provenanceProblems(row.qid, s, r));
      return { ...s, ...gradedOf(s, row.required) };
    });
    if (specs.length && !terms.some((x) => x.graded)) problems.push(`${row.qid}: no graded term`);
    return { qid: row.qid, half: row.half, kind: row.kind, required: row.required, terms, readings: r };
  }).filter((x): x is RubricFileRow => x !== null);
  return { rows, problems };
}

export function buildRubric(key: { version: string; questions: SettledRow[] }, rows: RubricFileRow[]) {
  const all = rows.flatMap((r) => r.terms);
  const byKind = Object.fromEntries([...new Set(all.map((x) => x.kind))].sort().map((k) => [k, { graded: all.filter((x) => x.kind === k && x.graded).length, optional: all.filter((x) => x.kind === k && !x.graded).length }]));
  return {
    schema: RUBRIC_SCHEMA,
    version: RUBRIC_VERSION,
    settled_key_version: key.version,
    written_on: "2026-12-11",
    about:
      "The terms rubric for the 53 graded positives of the settled key (real-rules-settled-key-v1.json): the facts a complete answer states, each period with what starts it, who holds the right, what triggers it, and its limits. " +
      "Written from the same two blind readings as the settled key: each term quotes the words of each reader that names it, and each row keeps both readings. " +
      "A term is graded when both readers name it and it sits in a required clause; a term only one reader names, or one outside the required clauses, is listed as optional and not graded. " +
      "Grading: scripts/realism/rubric-lib.ts; docs/evaluation/realism.md, \"The terms rubric\".",
    rules: {
      graded: "both readers name the term (or plainly the same term), and one of its sections is in a required clause of the settled key (the same clause, or a sub-section)",
      optional: "one reader names it, or both name it outside the required clauses: listed, not graded",
      period: "matched by its normalised length and unit (business days are not calendar days; weeks are seven days); what starts it is graded only where both readers name the trigger",
      other: "matched by keyword groups (each group needs one alternative), or by the model judge where a field citing the term's clause words it differently",
      complete: "a question's terms are complete when every graded term is stated by a field with a faithful citation",
    },
    counts: { questions: rows.length, terms: all.length, graded: all.filter((x) => x.graded).length, optional: all.filter((x) => !x.graded).length, by_kind: byKind },
    questions: rows,
  };
}

const loadKey = () => JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };

/** Re-derives the rubric from rubric-terms.ts and the readings the file holds, and returns the differences. */
export function checkRubric(file: ReturnType<typeof buildRubric>): string[] {
  const key = loadKey();
  const { rows, problems } = buildRows(key, new Map(file.questions.map((q) => [q.qid, q.readings])));
  const fresh = buildRubric(key, rows);
  if (JSON.stringify(fresh) !== JSON.stringify(file)) problems.push("the file differs from the rubric rebuilt from rubric-terms.ts and its own readings");
  return problems;
}

type AuditRow = { qid: string; facts: string; period: string };
type SecondRow = { qid: string; key_terms: { section_id: string; term: string }[] };

function main() {
  const { values } = parseArgs({ options: { audit: { type: "string" }, second: { type: "string" }, check: { type: "boolean" }, out: { type: "string" } } });
  const out = values.out ?? RUBRIC_PATH;
  if (values.check) {
    const problems = checkRubric(JSON.parse(readFileSync(out, "utf8")));
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log(`${out}: every term matches rubric-terms.ts and its readers' words`);
    return;
  }
  if (!values.audit || !values.second) throw new Error("--audit <corrected-labels.json> and --second <labels.json> are required (or --check)");
  const audit = new Map((JSON.parse(readFileSync(values.audit, "utf8")) as { questions: AuditRow[] }).questions.map((a) => [a.qid, a]));
  const second = new Map((JSON.parse(readFileSync(values.second, "utf8")) as SecondRow[]).map((b) => [b.qid, b]));
  const readings = new Map<string, Readings>();
  for (const [qid, a] of audit) {
    const b = second.get(qid);
    if (b) readings.set(qid, { audit: { facts: a.facts, period: a.period }, second: b.key_terms });
  }
  const key = loadKey();
  const { rows, problems } = buildRows(key, readings);
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  const rubric = buildRubric(key, rows);
  writeFileSync(out, `${JSON.stringify(rubric, null, 1)}\n`);
  console.log(`${out}: ${JSON.stringify(rubric.counts)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
