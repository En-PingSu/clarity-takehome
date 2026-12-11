/**
 * The settled answer key for the 63 real-agreement questions (docs/evaluation/realism.md, "The settled
 * answer key"): the settlement rule that turns two blind readings into one key, and the grading of a
 * saved citation record under it. The committed key (eval/realism/real-rules-questions.json, CUAD's
 * lawyer spans and the builder's EDGAR labels) is never edited; the settled key is a separate, versioned
 * file (eval/realism/real-rules-settled-key-v1.json).
 *
 * Every grade goes through the repo's one scoring rule, scoreOutcome (retrieval-round-lib.ts). This file
 * only decides which of a record's citations count as on-label (`correct`) and how many citations there
 * are (`citations`); scoreOutcome decides the outcome.
 */
import { scoreOutcome } from "./retrieval-round-lib.js";

export const SETTLED_KEY_SCHEMA = "clarity-realism-settled-key/v1";
export const SETTLED_KEY_VERSION = "settled-v1";

/** One reader's judgement of one question, in the shared shape. */
export type Reading = {
  /** "yes": a section answers the question as worded; "none": nothing does; "ambiguous": the answer turns on how the question is read. */
  verdict: "yes" | "none" | "ambiguous";
  /** The sections the reader needs to state the answer. */
  required: string[];
  /** Sections the reader accepts as a citation but does not need (continuations, definitions, parallel forms). */
  acceptable: string[];
  /** Sections that answer only under a broader reading of the question (the first reader's scope tier). */
  scope: string[];
};

/** The author's settlement decisions that no mechanical rule makes. */
export type Decisions = {
  /** Questions graded apart, with the reason the scope is disputed. */
  scope_disputed: Record<string, string>;
  /** Questions a reader called ambiguous that the author settled as graded positives, with the terms a complete answer states. */
  graded_despite_ambiguity: Record<string, { terms: string[]; note: string }>;
};

export type SettledRow = {
  qid: string;
  half: string;
  source: string;
  kind: string;
  /** How the question is graded: a positive (cite a required section), a "none" (cite nothing), or scope-disputed (reported apart). */
  grade: "positive" | "none" | "scope_disputed";
  /** At least one of these must be cited faithfully for a positive to pass. Empty unless grade is positive. */
  required: string[];
  /** Citations of these sections count as on-label. Includes `required`. Empty unless grade is positive. */
  accepted: string[];
  /** Scope-disputed questions only: every section any reading names for the broader ("yes") reading, used only for the separate report. */
  yes_reading?: string[];
  /** Terms a complete answer states, where the settlement names them. Not graded by this key (citations only). */
  terms?: string[];
  /** The rule that produced this row, in words. */
  rule: string;
  /** Whether the two readings agree (each reader's required sections acceptable to the other, and the same verdict). */
  readers_agree: boolean;
  /** Why they do not agree, when they do not. */
  disagreement: string | null;
  /** The committed key's sections for this question (unchanged; kept here for the side-by-side). */
  committed: string[];
  readings: { audit: Reading & { status: string; blind: boolean; revision?: string }; second: Reading };
};

const uniq = (xs: string[]) => [...new Set(xs)];
const acceptOf = (r: Reading) => uniq([...r.required, ...r.acceptable]);

/**
 * Whether two readings agree, the comparison the settlement started from: the same verdict, every section
 * one reader requires is one the other accepts (required or acceptable), and the other way round.
 */
export function compareReadings(a: Reading, b: Reading): { agree: boolean; disagreement: string | null } {
  if (a.verdict !== b.verdict) return { agree: false, disagreement: `verdict: audit ${a.verdict}, second reader ${b.verdict}` };
  const bNotInA = b.required.filter((s) => !acceptOf(a).includes(s));
  const aNotInB = a.required.filter((s) => !acceptOf(b).includes(s));
  if (!bNotInA.length && !aNotInB.length) return { agree: true, disagreement: null };
  const parts = [];
  if (bNotInA.length) parts.push(`second reader requires ${bNotInA.join(", ")}, which the audit does not accept`);
  if (aNotInB.length) parts.push(`audit requires ${aNotInB.join(", ")}, which the second reader does not accept`);
  return { agree: false, disagreement: `sections: ${parts.join("; ")}` };
}

/**
 * The settlement rule, for one question.
 * - Scope-disputed (the author's list): graded apart; no required or accepted sections.
 * - Both readers find no answer: a "none" question.
 * - Otherwise both readers must name required sections (an "ambiguous" verdict only when the author settled
 *   the question as graded): required = the sections both readers require; accepted = every section either
 *   reader requires or accepts. A section only in a reader's scope tier, which neither reader requires or
 *   accepts, is not accepted; one the other reader accepts is.
 * Anything else has no settlement and throws.
 */
export function settle(
  q: { qid: string; half: string; source: string; kind: string; committed: string[] },
  audit: SettledRow["readings"]["audit"],
  second: Reading,
  d: Decisions,
): SettledRow {
  const cmp = compareReadings(audit, second);
  const base = { qid: q.qid, half: q.half, source: q.source, kind: q.kind, readers_agree: cmp.agree, disagreement: cmp.disagreement, committed: q.committed, readings: { audit, second } };
  if (d.scope_disputed[q.qid]) {
    const yes = uniq([...acceptOf(audit), ...audit.scope, ...acceptOf(second), ...second.scope]);
    return { ...base, grade: "scope_disputed", required: [], accepted: [], yes_reading: yes, rule: `scope-disputed, reported apart: ${d.scope_disputed[q.qid]}` };
  }
  if (audit.verdict === "none" && second.verdict === "none") {
    return { ...base, grade: "none", required: [], accepted: [], rule: "none: both readers find no answer to the question as worded" };
  }
  const graded = d.graded_despite_ambiguity[q.qid];
  for (const [who, r] of [["audit", audit], ["second reader", second]] as const) {
    if (r.verdict === "none") throw new Error(`${q.qid}: the ${who} finds no answer and the other reader does, but the question is not in the scope-disputed list`);
    if (r.verdict === "ambiguous" && !graded) throw new Error(`${q.qid}: the ${who} calls it ambiguous and the author has not settled it`);
  }
  const required = audit.required.filter((s) => second.required.includes(s));
  if (!required.length) throw new Error(`${q.qid}: the two readers require no section in common`);
  const accepted = uniq([...required, ...acceptOf(audit), ...acceptOf(second)]);
  const rule = "required = the sections both readers require (cite at least one); accepted = any section either reader requires or accepts";
  return graded
    ? { ...base, grade: "positive", required, accepted, terms: graded.terms, rule: `${rule}; graded although a reader called it ambiguous: ${graded.note}` }
    : { ...base, grade: "positive", required, accepted, rule };
}

// ---- grading a saved record --------------------------------------------------------------------

/** The fields of a saved citation-step record that grading reads (stages, retrieval round and miss analysis files). */
export type CiteRecord = {
  qid: string;
  answered: boolean;
  found: boolean | null;
  raw_citations?: number | null;
  /** Stages and retrieval round: every cited section, in order, with repeats. */
  cited_sections?: string[];
  /** Stages and retrieval round: the citations the verifier rejected. */
  unfaithful?: { section: string }[];
  /** Miss analysis: every citation with its verifier result. */
  cited?: { section: string; faithful: boolean }[];
};

/** A record's faithful cited sections and the sections of the citations the verifier rejected (both with repeats), and its total number of citations. */
export function citationsOf(r: CiteRecord): { faithful: string[]; rejected: string[]; total: number } {
  if (r.cited) return { faithful: r.cited.filter((c) => c.faithful).map((c) => c.section), rejected: r.cited.filter((c) => !c.faithful).map((c) => c.section), total: r.cited.length };
  const all = r.cited_sections ?? [];
  const faithful = [...all];
  const rejected: string[] = [];
  for (const u of r.unfaithful ?? []) {
    const i = faithful.indexOf(u.section);
    if (i >= 0) rejected.push(...faithful.splice(i, 1));
  }
  return { faithful, rejected, total: all.length };
}

/** A section's clause: the section without its part suffix ("14.7/p2" -> "14.7"). */
export const clauseOf = (s: string) => s.replace(/\/p\d+$/, "");
/** Whether a cited section falls in a labelled one at clause level: the same clause, or a sub-section of it ("15.4.1" under "15.4"). */
export const underClause = (cited: string, label: string) => {
  const c = clauseOf(cited), l = clauseOf(label);
  return c === l || c.startsWith(`${l}.`);
};

export type Counting = "strict" | "clause";
export type Label = { positive: boolean; required: string[]; accepted: string[] };

/**
 * Grades one record against one label through scoreOutcome.
 * - strict: every citation event counts, as in the published scores. On-label = a faithful citation of an
 *   accepted section; `correct` is the on-label count when some faithful citation is of a required section,
 *   and 0 otherwise (an answer that cites only accepted, not required, sections did not find the answer).
 * - clause: parts of one clause count once, and a sub-section counts with a labelled parent; the clause
 *   count replaces the citation count. Rejected (unfaithful) citations count once per clause too: a clause
 *   cited only in rejected citations is one off-label clause, and a clause also cited faithfully counts
 *   once, as the faithful citation does.
 * The committed key is the same call with required = accepted = its expected sections.
 */
export function grade(r: CiteRecord, label: Label, counting: Counting): { strict_found: boolean; outcome: string } {
  const { faithful, rejected, total } = citationsOf(r);
  if (counting === "strict") {
    const hit = faithful.some((s) => label.required.includes(s));
    const on = faithful.filter((s) => label.accepted.includes(s)).length;
    return scoreOutcome({ positive: label.positive, answered: r.answered, found: r.found, citations: total, correct: hit ? on : 0, raw_citations: r.raw_citations });
  }
  const clauses = uniq(faithful.map(clauseOf));
  const hit = clauses.some((c) => label.required.some((l) => underClause(c, l)));
  const on = clauses.filter((c) => label.accepted.some((l) => underClause(c, l))).length;
  const rejectedOnly = uniq(rejected.map(clauseOf)).filter((c) => !clauses.includes(c));
  const n = clauses.length + rejectedOnly.length;
  // scoreOutcome's malformed check compares the raw entry count with the scored count; carry that
  // check over to the clause count (a mismatch stays a mismatch, NaN never equals a count).
  const raw = r.raw_citations === undefined ? undefined : r.raw_citations === total ? n : r.raw_citations === null ? null : Number.NaN;
  return scoreOutcome({ positive: label.positive, answered: r.answered, found: r.found, citations: n, correct: hit ? on : 0, raw_citations: raw });
}

/** Whether a graded record passes: a strict found-and-cited on a positive, a correct "none" on a negative. */
export const passes = (g: { strict_found: boolean; outcome: string }, positive: boolean) => (positive ? g.strict_found : g.outcome === "correct_none");

/** The committed key's label for a question. */
export const committedLabel = (expected: string[]): Label => ({ positive: expected.length > 0, required: expected, accepted: expected });
/** The settled key's label for a graded question (positive or none). */
export const settledLabel = (row: SettledRow): Label => ({ positive: row.grade === "positive", required: row.required, accepted: row.accepted });
/** The broader ("yes") reading of a scope-disputed question, for the separate report. */
export const yesReadingLabel = (row: SettledRow): Label => ({ positive: true, required: row.yes_reading ?? [], accepted: row.yes_reading ?? [] });
