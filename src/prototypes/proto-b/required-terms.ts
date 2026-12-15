/**
 * The Deal Monitor agent's required-terms check for policy-clause answers (off by default).
 *
 * The agent cites the right clause far more often than its answer states every term of that clause
 * (docs/evaluation/realism.md, "The terms rubric"). This check gives the model a short checklist of the
 * terms an answer to one kind of check must state, and code checks that the final answer covers each
 * one before it is accepted; an answer that leaves one out gets one more attempt, told which terms are
 * missing (the same shape as the verifier's retry).
 *
 * The checklist is written once per check kind, from what that kind of clause generally contains. It is
 * never written per question, and never from the answer key, the terms rubric or any question's labels.
 * A term the agreement does not state is covered by saying so (not_stated), so the check never pushes the
 * model to invent a term or cite an unrelated section to fill one.
 *
 * Off by default: the clause test (scripts/realism/real-rules-eval.ts) turns it on with --required-terms,
 * on its structured answer. The agent's deal loop (core.ts) does not read it, so its synthetic plan
 * checks are unchanged. Measured in docs/evaluation/required-terms.md.
 */

/** The kinds of policy-clause check the agent answers. */
export type ClauseKind = "rofr" | "assignment" | "change_of_control" | "cosale";

export interface RequiredTerm {
  /** Short id the answer names in `covers` (or in not_stated). */
  id: string;
  /** What the answer must state, in words. */
  what: string;
  /** The term is a period: the entry covering it must give its length (`period`) and what starts it (`starts`). */
  period?: true;
}

/** The checklist per check kind. General contract anatomy, written by the builder; nothing from any question or key. */
export const REQUIRED_TERMS: Record<ClauseKind, RequiredTerm[]> = {
  rofr: [
    { id: "holder", what: "who holds the right (each holder, in order, if there is more than one)" },
    { id: "scope", what: "what it covers: which transfers, sales or shares, and any limit or exclusion" },
    { id: "notice", what: "the notice that starts it: who must give it, and what it must contain" },
    { id: "periods", what: "each period in the process (to exercise, for any later holder, to complete the sale after the right lapses): its length and what starts it", period: true },
  ],
  assignment: [
    { id: "consent", what: "whether an assignment needs consent, whose, and any standard for giving it (for example, not to be unreasonably withheld)" },
    { id: "exceptions", what: "assignments allowed without that consent (for example to an affiliate or a successor), and their conditions" },
    { id: "consequence", what: "what follows an assignment that breaks the clause" },
  ],
  change_of_control: [
    { id: "trigger", what: "what counts as a change of control: the events, and any ownership threshold" },
    { id: "consequence", what: "what follows it: consent needed, a right to terminate, a deemed assignment, a payment or another effect" },
    { id: "notice", what: "any notice that must be given, and any deadline or period that runs" },
  ],
  cosale: [
    { id: "holder", what: "who holds the co-sale right" },
    { id: "trigger", what: "which sales, by whom, set it off" },
    { id: "share", what: "how much each holder may sell alongside (the pro rata share or formula)" },
    { id: "period", what: "the period to elect to join: its length and what starts it", period: true },
  ],
};

export const isClauseKind = (k: string): k is ClauseKind => Object.hasOwn(REQUIRED_TERMS, k);

/** The checklist as the model sees it, in the question's first message. */
export function requiredTermsText(kind: ClauseKind): string {
  return [
    "## Terms your answer must state (this kind of question)",
    ...REQUIRED_TERMS[kind].map((t) => `- ${t.id}: ${t.what}${t.period ? " (a period entry with period and starts)" : ""}`),
    "Name the ids each terms entry states in its covers. If the agreement's text does not state one, list it in not_stated with a short note; do not cite an unrelated section to fill it.",
  ].join("\n");
}

/*
 * What the check reads is the model's own labels: which checklist ids an entry says it states, and which ids the
 * answer says the text does not state. Code checks only that every id is accounted for, never that a label is true;
 * the terms rubric (scripts/realism/rubric-lib.ts) grades what the answer states, separately. The reading below is
 * the one the required-terms round measured (docs/evaluation/required-terms.md): lenient about case and punctuation,
 * a list sent as a JSON string is read as that list, and a not_stated item needs no note. Changing what it accepts
 * changes the treatment, so it would need a new experiment.
 */

/** The ids an answer names, read leniently: case, digits, spaces, hyphens and underscores do not matter. */
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z]/g, "");
const listOf = (v: unknown): unknown[] => {
  let x = v;
  if (typeof x === "string") { try { x = JSON.parse(x); } catch { return [x]; } }
  return Array.isArray(x) ? x : x === undefined || x === null ? [] : [x];
};
const filled = (s: unknown) => typeof s === "string" && s.trim() !== "";
const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** One not_stated item as the check read it: its label as sent, the checklist id the label names (null if none) and its note ("" if none). */
export interface NotStatedItem { term: string; id: string | null; note: string }

/**
 * An answer's checklist fields, read once, so the check and the record see the same thing: per terms entry (by its
 * index in the terms array as sent), the covers labels as sent; and each not_stated item, a bare string included.
 */
export function readChecklistFields(kind: ClauseKind, answer: { terms?: unknown; not_stated?: unknown }): { covers: string[][]; not_stated: NotStatedItem[] } {
  const idOf = (label: string) => REQUIRED_TERMS[kind].find((t) => norm(t.id) === norm(label))?.id ?? null;
  return {
    covers: listOf(answer.terms).map((e) => listOf(objectOf(e).covers).map((c) => String(c ?? ""))),
    not_stated: listOf(answer.not_stated).map((n) => {
      const o = n && typeof n === "object" ? (n as Record<string, unknown>) : null;
      const term = String((o ? o.term : n) ?? "");
      return { term, id: idOf(term), note: o && typeof o.note === "string" ? o.note : "" };
    }),
  };
}

/** How one checklist term is accounted for: the entries that name it in covers (a period term only through one with both period and starts), and whether the answer also lists it as not stated. */
export interface TermCoverage { entries: number[]; not_stated: boolean }

/**
 * How an answer covers its checklist, term by term. Both are kept when an answer names a term in covers and also
 * lists it as not stated (for example a later holder's period the text leaves out beside periods it gives).
 */
export function requiredTermsCoverage(kind: ClauseKind, answer: { found?: unknown; terms?: unknown; not_stated?: unknown }): Record<string, TermCoverage> {
  const read = readChecklistFields(kind, answer);
  const entries = listOf(answer.terms).map(objectOf);
  const out: Record<string, TermCoverage> = {};
  for (const t of REQUIRED_TERMS[kind]) {
    out[t.id] = {
      entries: entries.flatMap((e, i) => read.covers[i].some((c) => norm(c) === norm(t.id)) && (!t.period || (filled(e.period) && filled(e.starts))) ? [i] : []),
      not_stated: read.not_stated.some((n) => n.id === t.id),
    };
  }
  return out;
}

/**
 * The checklist terms a found answer neither names in covers nor lists as not stated. A "no such clause" answer
 * (found not true) is not checked: it misses none.
 */
export function missingRequiredTerms(kind: ClauseKind, answer: { found?: unknown; terms?: unknown; not_stated?: unknown }): RequiredTerm[] {
  if (answer.found !== true) return [];
  const cov = requiredTermsCoverage(kind, answer);
  return REQUIRED_TERMS[kind].filter((t) => !cov[t.id].entries.length && !cov[t.id].not_stated);
}

/** The rejection the model reads, naming each missing term (the verifier retry's shape). */
export function requiredTermsMessage(missing: RequiredTerm[]): string {
  return `answer incomplete: the terms list leaves out ${missing.map((t) => `${t.id} (${t.what}${t.period ? "; give it as a period entry with period and starts" : ""})`).join("; ")}. Add a terms entry for each, naming it in covers, with its own verbatim citation, or list it in not_stated if the agreement's text does not state it. One more attempt.`;
}
