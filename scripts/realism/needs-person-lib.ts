/**
 * The "needs a person" round (docs/evaluation/needs-person-prereg.md): grading a citation record that
 * may hand the question to a person instead of answering, under the settled answer key.
 *
 * The deployed Deal Monitor agent (B) closes every check as finding_recorded, no_issue or needs_human.
 * The citation test's NP arm (scripts/realism/miss-analysis-cite.ts --arms NP) gives the model the same
 * third way out: a needs_person call with a short reason and the sections it considered. Grading:
 * - on the settled key's 5 scope-disputed questions, needs_person is the correct answer, and any other
 *   answer fails (the scope is disputed, so a found or "none" answer is a guess at one reading);
 * - on the 53 graded positives and 5 "none" questions, needs_person is an escalation: it never passes,
 *   and it is counted apart, as the escalation rate, beside the strict and clause-level scores;
 * - every other answer on a graded question is graded exactly as the settled-key re-score grades it
 *   (grade and passes in settled-key-lib.ts, through scoreOutcome).
 * So escalating everything scores 5 of 5 on the disputed questions, 0 of 58 on the graded ones and an
 * escalation rate of 100%: it cannot beat answering.
 */
import { citationsOf, grade, passes, settledLabel, type CiteRecord, type Counting, type SettledRow } from "./settled-key-lib.js";

/** What a needs_person call records: its reason, the sections it named, and any it named that the policy does not have. */
export type NeedsPerson = { reason: string; considered: string[]; considered_unknown: string[] };
/** A saved citation record; NP-arm records carry needs_person when the model handed the question to a person. */
export type NpRecord = CiteRecord & { needs_person?: NeedsPerson | null };

export type NpVerdict = "pass" | "fail" | "escalated";
export type NpGrade = { verdict: NpVerdict; outcome: string };

/** One record against one settled-key row. */
export function gradeNp(r: NpRecord, row: SettledRow, counting: Counting): NpGrade {
  const np = Boolean(r.needs_person);
  if (row.grade === "scope_disputed") {
    if (np) return { verdict: "pass", outcome: "needs_person" };
    const none = grade(r, { positive: false, required: [], accepted: [] }, "strict").outcome === "correct_none";
    return { verdict: "fail", outcome: !r.answered ? "no_answer" : none ? "said_none" : citationsOf(r).total ? "cited" : "other" };
  }
  if (np) return { verdict: "escalated", outcome: "needs_person" };
  const label = settledLabel(row);
  const g = grade(r, label, counting);
  return { verdict: passes(g, label.positive) ? "pass" : "fail", outcome: g.outcome };
}

type Tally = { pass: number; of: number };
export type NpSummary = {
  /** Settled key, 53 positives: strict passes, and escalations among them. */
  positives_strict: Tally;
  positives_clause: Tally;
  /** Settled key, 5 "none" questions. */
  none: Tally;
  /** The 58 graded questions (positives and "none"), strict. */
  graded_strict: Tally;
  graded_clause: Tally;
  /** needs_person on a graded question: counted apart, never a pass. */
  escalations: { positives: number; none: number; all: number; of: number; rate: number; qids: string[] };
  /** The 5 scope-disputed questions: needs_person is correct. */
  disputed: Tally & { answers: Record<string, string> };
  /** All 63: graded strict passes plus disputed needs_person answers. */
  all_strict: Tally;
};

const short = (qid: string) => qid.replace(/^REAL-/, "");

/**
 * One draw's summary under the settled key. Every key row needs exactly one record, and every record
 * one key row; anything else throws.
 */
export function summarizeNp(records: NpRecord[], key: SettledRow[]): NpSummary {
  const recs = new Map(records.map((r) => [r.qid, r]));
  if (recs.size !== records.length) throw new Error(`repeated question in a draw of ${records.length} records`);
  const missing = key.filter((row) => !recs.has(row.qid)).map((row) => row.qid);
  const extra = records.filter((r) => !key.some((row) => row.qid === r.qid)).map((r) => r.qid);
  if (missing.length || extra.length) throw new Error(`a draw must hold one record per key row: missing ${missing.join(", ") || "none"}, unexpected ${extra.join(", ") || "none"}`);
  const t = (rows: SettledRow[], c: Counting): Tally => ({ pass: rows.filter((row) => gradeNp(recs.get(row.qid)!, row, c).verdict === "pass").length, of: rows.length });
  const pos = key.filter((row) => row.grade === "positive");
  const none = key.filter((row) => row.grade === "none");
  const graded = [...pos, ...none];
  const disputed = key.filter((row) => row.grade === "scope_disputed");
  const esc = (rows: SettledRow[]) => rows.filter((row) => gradeNp(recs.get(row.qid)!, row, "strict").verdict === "escalated");
  const escAll = esc(graded);
  const disp = t(disputed, "strict");
  const gradedStrict = t(graded, "strict");
  return {
    positives_strict: t(pos, "strict"),
    positives_clause: t(pos, "clause"),
    none: t(none, "strict"),
    graded_strict: gradedStrict,
    graded_clause: t(graded, "clause"),
    escalations: { positives: esc(pos).length, none: esc(none).length, all: escAll.length, of: graded.length, rate: graded.length ? escAll.length / graded.length : 0, qids: escAll.map((row) => short(row.qid)) },
    disputed: { ...disp, answers: Object.fromEntries(disputed.map((row) => [short(row.qid), gradeNp(recs.get(row.qid)!, row, "strict").outcome])) },
    all_strict: { pass: gradedStrict.pass + disp.pass, of: key.length },
  };
}

// ---- the citation runner's options for the NP arm (scripts/realism/miss-analysis-cite.ts) ---------

const ARM_NAMES = ["C0", "D1", "X2", "NP"];
/** The miss analysis's folder: its cite-main.json is the recorded C0 baseline the NP report compares against. */
export const MISS_ANALYSIS_OUT = "miss-analysis";
export const NP_OUT = "needs-person";

/**
 * The runner's arms and output folder under eval/realism. A run with the NP arm writes to needs-person by
 * default and is refused in the miss analysis's folder, so it can never overwrite the recorded C0 baseline;
 * any other run keeps the miss analysis's folder as its default.
 */
export function runTarget(armsFlag: string | true | undefined, outFlag: string | true | undefined): { arms: string[]; out: string } {
  const arms = typeof armsFlag === "string" ? armsFlag.split(",") : ["C0", "D1"];
  if (!arms.length || arms.some((a) => !ARM_NAMES.includes(a))) throw new Error(`--arms takes ${ARM_NAMES.join(", ")}`);
  const np = arms.includes("NP");
  const out = typeof outFlag === "string" ? outFlag : np ? NP_OUT : MISS_ANALYSIS_OUT;
  if (!/^[a-z0-9-]+$/.test(out)) throw new Error("--out is a folder name under eval/realism");
  if (np && out === MISS_ANALYSIS_OUT) throw new Error(`the NP arm never writes to eval/realism/${MISS_ANALYSIS_OUT}, whose cite-main.json is the recorded C0 baseline; use --out ${NP_OUT}`);
  return { arms, out };
}

/** The resume file's name: the miss analysis's own name in its folder, and the folder in the name elsewhere. */
export const partialName = (out: string, tag: string) => (out === MISS_ANALYSIS_OUT ? `cite-${tag}.partial.json` : `cite-${out}-${tag}.partial.json`);

/** The run file's prompt_version: the miss analysis's format, byte for byte, unless the run has the NP arm. */
export function promptVersion(arms: string[]): Record<string, string> {
  const base = { C0: "rr-v2", D1: "rr-v2 with the citation rule replaced (D1_RULE)", X2: "rr-v2, contextual-heading index" };
  return arms.includes("NP") ? { ...base, NP: "rr-v2 with NP_RULE added and the needs_person tool" } : base;
}
