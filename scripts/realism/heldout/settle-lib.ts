/**
 * The held-out set's settlement rules (docs/evaluation/heldout-prereg.md), as pure functions: checking a
 * reading against its agreement, labelling every duplicate clause, the mechanical settlement of two
 * readings, applying an adjudication, the graded-term rule and the agreement measures. Fixed before any
 * labelling call. The rows it makes have the settled key's shape (grade, required, accepted), so
 * settled-key-lib.ts's grade() and settledLabel() grade a citation record against them unchanged.
 */
import type { IssuerPolicy } from "../../../src/world/types.js";
import { addressMap } from "../../../src/prototypes/proto-b/addresses.js";
import { carries, durations, sameDuration, type Groups, type Unit } from "../rubric-lib.js";
import { quoteIn } from "../segment.js";
import { clauseOf, underClause } from "../settled-key-lib.js";

export type Verdict = "yes" | "none" | "ambiguous";
export type RawTerm = { kind: string; statement: string; section: string; quote: string; period: { n: number; unit: Unit; starts: string } | null };
export type RawReading = {
  qid: string; verdict: Verdict; required: string[]; acceptable: string[]; scope: string[];
  not_answering: { section: string; why: string }[]; terms: RawTerm[]; ambiguity: string | null; note: string;
};
export type CheckedTerm = RawTerm & { index: number; quote_ok: boolean; period_ok: boolean | null; in_tiers: boolean };
export type Repair = { field: string; from: string; to: string; how: "own clause number" | "part of an index section" | "quote location" };
export type Reading = Omit<RawReading, "terms"> & { terms: CheckedTerm[]; problems: string[]; duplicates_added: string[]; repaired: Repair[] };

// ---- address repair (amendment 1) ------------------------------------------------------------------

/**
 * Amendment 1 (docs/evaluation/heldout-prereg.md): a reader's section id that is not in the index is mapped to
 * the index section it means, by the repo's own address rule (proto-b/addresses.ts, the map B's verifier hints
 * use), before the checks. Applied the same way to both readers; it reads only the policy text.
 * - Tiers and terms: an id that is the agreement's own clause number, printed as a heading in exactly one index
 *   section (outside the preamble and its table of contents), becomes that section; "X/pN" where the index has
 *   X but not X/pN becomes X.
 * - Terms only: a term whose quote is not verbatim in its (mapped) section but is verbatim in exactly one index
 *   section moves to that section.
 * Anything else is left as it was (the checks then drop it).
 */
export function repairAddresses(r: RawReading, p: IssuerPolicy): { reading: RawReading; repaired: Repair[] } {
  const ids = new Set(p.sections.map((s) => s.section));
  const byNumber = addressMap(p).byNumber;
  const repaired: Repair[] = [];
  const map = (id: string, field: string): string => {
    if (ids.has(id)) return id;
    const base = id.replace(/\/p\d+$/, "");
    if (base !== id && ids.has(base)) { repaired.push({ field, from: id, to: base, how: "part of an index section" }); return base; }
    const own = byNumber.get(base.replace(/\.$/, "").replace(/^(?:section|article|clause)\s+/i, "")) ?? [];
    if (own.length === 1) { repaired.push({ field, from: id, to: own[0], how: "own clause number" }); return own[0]; }
    return id;
  };
  const tier = (xs: string[], field: string) => xs.map((x) => map(x, field));
  const textOf = new Map(p.sections.map((s) => [s.section, s.text]));
  const terms = r.terms.map((t, i) => {
    let section = map(t.section, `term ${i}`);
    const text = textOf.get(section);
    if (!(text !== undefined && quoteIn(t.quote, text))) {
      const holders = p.sections.filter((s) => quoteIn(t.quote, s.text)).map((s) => s.section);
      if (holders.length === 1 && holders[0] !== section) { repaired.push({ field: `term ${i}`, from: section, to: holders[0], how: "quote location" }); section = holders[0]; }
    }
    return { ...t, section };
  });
  return {
    reading: {
      ...r, required: tier(r.required, "required"), acceptable: tier(r.acceptable, "acceptable"), scope: tier(r.scope, "scope"),
      not_answering: r.not_answering.map((n) => ({ ...n, section: map(n.section, "not_answering") })), terms,
    },
    repaired,
  };
}

const uniq = (xs: string[]) => [...new Set(xs)];

/**
 * Checks one reading against its agreement. Unknown section ids are dropped (and listed in problems). A
 * section named in several tiers keeps the first of required, acceptable, scope, not_answering. Every term
 * is checked: its quote verbatim in its section (the shared normalisation, at least 20 characters), its
 * section in the reader's required or acceptable tier, and a period's length stated in its quote or section.
 */
export function checkReading(r: RawReading, p: IssuerPolicy): Reading {
  const ids = new Set(p.sections.map((s) => s.section));
  const problems: string[] = [];
  const known = (xs: string[], tier: string) => xs.filter((s) => (ids.has(s) ? true : (problems.push(`${tier}: unknown section ${JSON.stringify(s)}`), false)));
  const seen = new Set<string>();
  const take = (xs: string[]) => uniq(xs).filter((s) => (seen.has(s) ? false : (seen.add(s), true)));
  const required = take(known(r.required, "required"));
  const acceptable = take(known(r.acceptable, "acceptable"));
  const scope = take(known(r.scope, "scope"));
  const naKnown = new Set(known(r.not_answering.map((n) => n.section), "not_answering"));
  const not_answering = r.not_answering.filter((n) => naKnown.has(n.section) && !seen.has(n.section) && (seen.add(n.section), true));
  const textOf = new Map(p.sections.map((s) => [s.section, s.text]));
  const terms = r.terms.map((t, index): CheckedTerm => {
    const text = textOf.get(t.section);
    const quote_ok = text !== undefined && quoteIn(t.quote, text);
    const period_ok = t.period ? [t.quote, text ?? ""].some((x) => durations(x).some((d) => sameDuration(d, t.period!))) : null;
    const in_tiers = required.includes(t.section) || acceptable.includes(t.section);
    if (!text) problems.push(`term ${index}: unknown section ${JSON.stringify(t.section)}`);
    else if (!quote_ok) problems.push(`term ${index}: quote not verbatim in ${t.section}`);
    if (period_ok === false) problems.push(`term ${index}: ${t.period!.n} ${t.period!.unit} not stated in its quote or section`);
    return { ...t, index, quote_ok, period_ok, in_tiers };
  });
  if (r.verdict === "yes" && !required.length) problems.push("verdict yes with no required section");
  if (r.verdict === "none" && required.length) problems.push("verdict none with required sections");
  return { ...r, required, acceptable, scope, not_answering, terms, problems, duplicates_added: [], repaired: [] };
}

// ---- duplicate clauses ----------------------------------------------------------------------------

const words = (t: string) => t.toLowerCase().replace(/^\s*[\w.()/-]{1,12}\s+/, "").match(/[a-z0-9]+/g) ?? [];
function shingle5(t: string): Set<string> {
  const w = words(t);
  const out = new Set<string>();
  for (let i = 0; i + 5 <= w.length; i++) out.add(w.slice(i, i + 5).join(" "));
  return out;
}
export const DUP_MIN_CHARS = 200;
export const DUP_JACCARD = 0.8;

/** Groups of sections in one agreement whose text is a near-copy (5-word shingle Jaccard >= 0.8, at least 200 characters each). */
export function duplicateGroups(p: IssuerPolicy): string[][] {
  const xs = p.sections.filter((s) => s.text.length >= DUP_MIN_CHARS).map((s) => ({ id: s.section, sh: shingle5(s.text) }));
  const parent = new Map(xs.map((x) => [x.id, x.id]));
  const find = (a: string): string => { while (parent.get(a) !== a) a = parent.get(a)!; return a; };
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    const a = xs[i].sh, b = xs[j].sh;
    if (!a.size || !b.size) continue;
    let inter = 0;
    for (const s of a) if (b.has(s)) inter++;
    if (inter / (a.size + b.size - inter) >= DUP_JACCARD) parent.set(find(xs[j].id), find(xs[i].id));
  }
  const groups = new Map<string, string[]>();
  for (const x of xs) groups.set(find(x.id), [...(groups.get(find(x.id)) ?? []), x.id]);
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Labels every duplicate clause: a copy of a section the reader requires or accepts joins the same tier, unless the reader put it in a tier itself. */
export function expandDuplicates(r: Reading, groups: string[][]): Reading {
  const placed = new Set([...r.required, ...r.acceptable, ...r.scope, ...r.not_answering.map((n) => n.section)]);
  const required = [...r.required], acceptable = [...r.acceptable], added: string[] = [];
  for (const g of groups) {
    const tier = g.some((s) => r.required.includes(s)) ? required : g.some((s) => r.acceptable.includes(s)) ? acceptable : null;
    if (!tier) continue;
    for (const s of g) if (!placed.has(s)) { tier.push(s); placed.add(s); added.push(s); }
  }
  return { ...r, required, acceptable, duplicates_added: added };
}

// ---- settlement --------------------------------------------------------------------------------------

const acceptOf = (r: Pick<Reading, "required" | "acceptable">) => uniq([...r.required, ...r.acceptable]);

/** The committed comparison: the same verdict, and each reader's required sections acceptable to the other. */
export function readersAgree(a: Reading, b: Reading): { agree: boolean; disagreement: string | null } {
  if (a.verdict !== b.verdict) return { agree: false, disagreement: `verdict: A ${a.verdict}, B ${b.verdict}` };
  const bNotInA = b.required.filter((s) => !acceptOf(a).includes(s));
  const aNotInB = a.required.filter((s) => !acceptOf(b).includes(s));
  if (!bNotInA.length && !aNotInB.length) return { agree: true, disagreement: null };
  const parts = [];
  if (aNotInB.length) parts.push(`A requires ${aNotInB.join(", ")}, which B does not accept`);
  if (bNotInA.length) parts.push(`B requires ${bNotInA.join(", ")}, which A does not accept`);
  return { agree: false, disagreement: `sections: ${parts.join("; ")}` };
}

export type Mechanical =
  | { grade: "positive"; required: string[]; accepted: string[]; rule: string }
  | { grade: "none"; required: []; accepted: []; rule: string }
  | { grade: "adjudicate"; why: string };

/**
 * The mechanical rule, before any adjudication:
 * - R1: both readers "none" -> a "none" question.
 * - R2: both "yes" -> required = the sections both require; if none in common, the parts of every clause both
 *   require (clause level: "14.7" and "14.7/p2" are one clause); accepted = every section either reader requires
 *   or accepts. A section only in one reader's scope tier is not accepted.
 * - R3: anything else (different verdicts, an "ambiguous", or no common required clause) goes to the adjudicator.
 */
export function mechanical(a: Reading, b: Reading): Mechanical {
  if (a.verdict === "none" && b.verdict === "none") return { grade: "none", required: [], accepted: [], rule: "R1: both readers find no answer to the question as worded" };
  if (a.verdict === "yes" && b.verdict === "yes") {
    let required = a.required.filter((s) => b.required.includes(s));
    let rule = "R2: required = the sections both readers require";
    if (!required.length) {
      const both = new Set(a.required.map(clauseOf).filter((c) => b.required.map(clauseOf).includes(c)));
      required = uniq([...a.required, ...b.required].filter((s) => both.has(clauseOf(s))));
      rule = "R2 (clause level): required = the parts of the clauses both readers require";
    }
    if (required.length) return { grade: "positive", required, accepted: uniq([...required, ...acceptOf(a), ...acceptOf(b)]), rule: `${rule}; accepted = any section either reader requires or accepts` };
    return { grade: "adjudicate", why: "both answer yes but require no clause in common" };
  }
  return { grade: "adjudicate", why: `verdicts differ or are ambiguous: A ${a.verdict}, B ${b.verdict}` };
}

export type Adjudication = { decision: "positive" | "none" | "disputed"; required: string[]; reason: string };

/** Every section either reader named in an answering tier (required, acceptable, scope): the adjudicator chooses only among these. */
export const namedSections = (a: Reading, b: Reading) => uniq([...a.required, ...a.acceptable, ...a.scope, ...b.required, ...b.acceptable, ...b.scope]);

/**
 * Applies an adjudication (R3). positive: its required sections must be ones a reader named (others are
 * dropped; none left makes it disputed); accepted = its required plus every section either reader requires or
 * accepts. none: a "none" question. disputed: reported apart, with every section either reading names.
 */
export function applyAdjudication(a: Reading, b: Reading, adj: Adjudication):
  { grade: "positive"; required: string[]; accepted: string[]; rule: string } | { grade: "none"; required: []; accepted: []; rule: string } | { grade: "scope_disputed"; required: []; accepted: []; yes_reading: string[]; rule: string } {
  const named = namedSections(a, b);
  if (adj.decision === "positive") {
    const required = uniq(adj.required.filter((s) => named.includes(s)));
    if (required.length) return { grade: "positive", required, accepted: uniq([...required, ...acceptOf(a), ...acceptOf(b)]), rule: `R3 adjudicated positive: ${adj.reason}` };
  }
  if (adj.decision === "none") return { grade: "none", required: [], accepted: [], rule: `R3 adjudicated none: ${adj.reason}` };
  return { grade: "scope_disputed", required: [], accepted: [], yes_reading: named, rule: `R3 ${adj.decision === "positive" ? "adjudicated positive with no section a reader named, so disputed" : "adjudicated disputed"}: ${adj.reason}` };
}

// ---- terms ------------------------------------------------------------------------------------------

/** One merged term as the merger proposes it (model-steps.ts), with the indices of each reader's terms it merges. */
export type MergedTerm = {
  id: string; kind: string; statement: string; sections: string[];
  period: { n: number; unit: Unit; from: Groups | null } | null; match: Groups | null;
  from_a: number[]; from_b: number[];
};
export type RubricTerm = MergedTerm & { graded: boolean; why_optional: string | null };

const termText = (t: RawTerm) => `${t.statement} ${t.quote} ${t.period?.starts ?? ""}`;

/**
 * The graded-term rule (the committed rubric's rule plus code checks):
 * graded when both readers state it (the merge links at least one term of each), one of its sections lies in
 * a required clause of the settled row (underClause), each reader's linked terms include one with a verbatim
 * quote, and
 * - for a period: a linked term of each reader gives the same length and unit; what starts it is graded only
 *   when its keyword groups are carried by both readers' wording (otherwise only the length is graded);
 * - for any other term: its keyword groups are non-empty and carried by a linked term of each reader.
 * Anything else is listed as optional, with the reason.
 */
export function gradeTerm(m: MergedTerm, a: Reading, b: Reading, required: string[]): RubricTerm {
  const ta = m.from_a.map((i) => a.terms[i]).filter(Boolean), tb = m.from_b.map((i) => b.terms[i]).filter(Boolean);
  const optional = (why: string): RubricTerm => ({ ...m, graded: false, why_optional: why });
  if (!ta.length || !tb.length) return optional(`only reader ${ta.length ? "A" : "B"} states it`);
  if (!m.sections.some((s) => required.some((r) => underClause(s, r)))) return optional("its sections are outside the required clauses");
  if (!ta.some((t) => t.quote_ok) || !tb.some((t) => t.quote_ok)) return optional("a reader's linked terms have no verbatim quote");
  if (m.period) {
    const same = (ts: CheckedTerm[]) => ts.some((t) => t.period && sameDuration(t.period, m.period!));
    if (!same(ta) || !same(tb)) return optional("the readers do not give the same length and unit");
    const from = m.period.from && ta.some((t) => carries(termText(t), m.period!.from!)) && tb.some((t) => carries(termText(t), m.period!.from!)) ? m.period.from : null;
    return { ...m, period: { ...m.period, from }, graded: true, why_optional: null };
  }
  if (!m.match || !m.match.length || m.match.some((g) => !g.length)) return optional("no keyword groups");
  if (!ta.some((t) => carries(termText(t), m.match!)) || !tb.some((t) => carries(termText(t), m.match!))) return optional("its keyword groups are not carried by both readers' wording");
  return { ...m, graded: true, why_optional: null };
}

// ---- agreement measures -----------------------------------------------------------------------------

/** Cohen's kappa over paired categorical labels. */
export function cohenKappa(pairs: [string, string][]): number {
  const n = pairs.length;
  if (!n) return NaN;
  const cats = uniq(pairs.flat());
  const po = pairs.filter(([x, y]) => x === y).length / n;
  const pe = cats.reduce((s, c) => s + (pairs.filter(([x]) => x === c).length / n) * (pairs.filter(([, y]) => y === c).length / n), 0);
  return pe === 1 ? 1 : (po - pe) / (1 - pe);
}

export const jaccard = (x: string[], y: string[]) => { const a = new Set(x), b = new Set(y); const i = [...a].filter((s) => b.has(s)).length; const u = new Set([...a, ...b]).size; return u ? i / u : 1; };

/**
 * What stops `settle.ts --check` (held-out review, low finding): a replay passes only on complete input.
 * Failed model steps, pending adjudications or term merges, a repeated question id, and a question count other
 * than the expected one are each a problem; check mode exits non-zero on any of them.
 */
export function checkModeProblems(s: { rows: { q: { qid: string } }[]; pendingAdj: { q: { qid: string } }[]; pendingMerge: { q: { qid: string } }[]; failed: string[] }, expectedQuestions: number): string[] {
  const out: string[] = [];
  for (const f of s.failed) out.push(`failed model step: ${f}`);
  for (const r of s.pendingAdj) out.push(`${r.q.qid}: adjudication pending (its saved output is missing)`);
  for (const r of s.pendingMerge) out.push(`${r.q.qid}: term merge pending (its saved output is missing)`);
  const seen = new Map<string, number>();
  for (const r of s.rows) seen.set(r.q.qid, (seen.get(r.q.qid) ?? 0) + 1);
  for (const [q, n] of seen) if (n > 1) out.push(`${q} appears ${n} times`);
  if (s.rows.length !== expectedQuestions) out.push(`${s.rows.length} questions, expected ${expectedQuestions}`);
  return out;
}
