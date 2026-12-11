/**
 * The terms rubric for the real-agreement questions (docs/evaluation/realism.md, "The terms rubric"): what
 * a complete answer states, beside the settled key's citation grade. This file holds the shapes, the
 * duration normaliser and the grader. The terms themselves are in rubric-terms.ts; the versioned key is
 * eval/realism/real-rules-rubric-v1.json (build-rubric.ts).
 *
 * Grading is in code. A gold term is matched field by field against an answer's structured `terms`:
 * - a period term matches a field whose stated duration normalises to the same length and unit
 *   ("one hundred and eighty (180) days" is 180 days; business days are not calendar days), and, where
 *   the rubric grades what starts the period, whose wording names that trigger;
 * - any other term matches a field whose wording carries every keyword group of the term.
 * A matched field must carry a faithful citation (the quote verbatim in the cited section). Where code
 * cannot decide (a period of the right length whose trigger is worded differently, a term no field's
 * keywords match although a field cites one of the term's sections, a limit whose keyword has a negation
 * or broadening near it, or a flipped consent qualifier, see broadens), the grader asks a model judge, whose calls are cached and
 * spot-checked; without a judge those terms stay undecided and count as not stated.
 *
 * Saved runs have no structured terms, only a short prose summary (asked for under 40 words, often longer). gradeProse grades the same
 * terms against that prose in code: a period counts as stated when its duration and, where graded, a
 * trigger keyword appear in the summary. A limit with a negation or broadening near its keyword, or a
 * flipped consent qualifier, goes to the judge (the summary shown as one field); without a verdict it is undecided, reported apart from missing.
 * It shows what the prose says, not what the agent knew.
 */
import { underClause } from "./settled-key-lib.js";

export const RUBRIC_SCHEMA = "clarity-realism-rubric/v1";
export const RUBRIC_VERSION = "rubric-v1.3";

export type Unit = "day" | "business_day" | "trading_day" | "week" | "month" | "year" | "hour";
export type Duration = { n: number; unit: Unit; raw: string };

export type TermKind = "holder" | "period" | "trigger" | "limit" | "consent" | "exception" | "consequence";

/** Keyword groups: every group must have at least one alternative in the text. Alternatives are regular-expression fragments matched from a word start, case ignored. */
export type Groups = string[][];

/** One term as authored (rubric-terms.ts), with the readers' words it comes from. */
export type TermSpec = {
  /** Short id, unique within the question. */
  id: string;
  kind: TermKind;
  /** What a complete answer states, in words. */
  statement: string;
  /** The sections that state it (as the second reader names them, or the audit where only it names one). */
  sections: string[];
  /** Period terms: the length and unit, and (only where both readers name it) keyword groups for what starts the period. */
  period?: { n: number; unit: Unit; from?: Groups };
  /** Other terms: keyword groups a field (or the prose) must carry. */
  match?: Groups;
  /** The audit's words for this term (an excerpt of its facts or period), or null when it does not name it. */
  audit: string | null;
  /** The second reader's words for this term (an excerpt of one of its key terms, and that term's section), or null. */
  second: { section: string; excerpt: string } | null;
};

/** One term as the versioned rubric file holds it. */
export type Term = TermSpec & {
  /** Graded: both readers name it, and it sits in a required clause of the settled key. Otherwise optional, listed but not graded. */
  graded: boolean;
  why_optional: string | null;
};

export type RubricRow = { qid: string; half: string; kind: string; required: string[]; terms: Term[] };

// ---- the duration normaliser ---------------------------------------------------------------------

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const NUMBER_WORD = `(?:${[...Object.keys(SMALL), "hundred", "thousand", "a"].join("|")})`;
const WORDS = `${NUMBER_WORD}(?:(?:\\s+|-)(?:and(?:\\s+|-))?${NUMBER_WORD})*`;
const DURATION_RE = new RegExp(
  `(?<![\\d,.])\\b(\\d{1,3}(?:,\\d{3})+|\\d+|${WORDS})(?:\\s*-?\\s*\\(\\s*(\\d{1,3}(?:,\\d{3})+|\\d+)\\s*-?\\s*\\))?[\\s-]*(?:(?:more|further|additional|consecutive|full|extra)[\\s-]+)?(?:(calendar|business|working|trading)[\\s-]*)?(day|week|month|year|hour)s?\\b`,
  "gi",
);

/** "one hundred and eighty" -> 180, "twenty-one" -> 21, "a" -> 1, "a thirty" -> 30 (a leading article); null when the words are not a number. */
export function wordsToNumber(s: string): number | null {
  const parts = s.toLowerCase().split(/[\s-]+/).filter((w) => w && w !== "and");
  if (parts.length > 1 && parts[0] === "a") parts.shift();
  if (!parts.length) return null;
  let total = 0, cur = 0;
  for (const w of parts) {
    if (w === "a") { if (parts.length > 1) return null; cur += 1; continue; }
    if (w === "hundred") { cur = (cur || 1) * 100; continue; }
    if (w === "thousand") { total += (cur || 1) * 1000; cur = 0; continue; }
    if (!(w in SMALL)) return null;
    cur += SMALL[w];
  }
  return total + cur;
}

/**
 * Every duration a text states, normalised: "sixty (60) days" and "60-day" are 60 day, "fifteen (15) Business
 * Days" is 15 business_day, "one hundred and eighty- (180-) days" is 180 day, "three weeks" is 3 week,
 * "30 more days" is 30 day.
 * A number in brackets wins over the words before it. Calendar and unqualified days are both "day".
 */
export function durations(text: string): Duration[] {
  const out: Duration[] = [];
  for (const m of text.replace(/ /g, " ").replace(/[\u2010-\u2015]/g, "-").matchAll(DURATION_RE)) {
    const [raw, num, paren, qual, unit] = m;
    const n = paren !== undefined ? Number(paren.replace(/,/g, "")) : /^[\d,]+$/.test(num) ? Number(num.replace(/,/g, "")) : wordsToNumber(num);
    if (n === null || !Number.isFinite(n)) continue;
    const q = qual?.toLowerCase();
    const u = unit.toLowerCase();
    const norm: Unit = u === "day" ? (q === "business" || q === "working" ? "business_day" : q === "trading" ? "trading_day" : "day") : (u as Unit);
    out.push({ n, unit: norm, raw: raw.trim() });
  }
  return out;
}

/** Whether two durations are the same length: the same unit and number, or weeks against days at seven days a week. */
export function sameDuration(a: { n: number; unit: Unit }, b: { n: number; unit: Unit }): boolean {
  if (a.unit === b.unit) return a.n === b.n;
  const days = (d: { n: number; unit: Unit }) => (d.unit === "week" ? d.n * 7 : d.unit === "day" ? d.n : null);
  const x = days(a), y = days(b);
  return x !== null && y !== null && x === y;
}

// ---- keyword groups --------------------------------------------------------------------------------

const groupCache = new Map<string, RegExp>();
const altRe = (alt: string) => {
  let r = groupCache.get(alt);
  if (!r) { r = new RegExp(`(?:^|[^a-z0-9])(?:${alt})`, "i"); groupCache.set(alt, r); }
  return r;
};
/** Normalises text for keyword matching: lower case, curly quotes and dashes made plain, spaces collapsed. */
export const plain = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/\s+/g, " ");
/** Whether a text carries every group (one alternative of each). An empty list of groups always matches. */
export function carries(text: string, groups: Groups | undefined): boolean {
  const t = plain(text);
  return (groups ?? []).every((g) => g.some((alt) => altRe(alt).test(t)));
}

const NEGATES = /\b(?:un-?vested|non-?vested|vested,? or|whether or not vested)\b/g;
const BROADENS_WHAT_FOLLOWS = /\b(?:not limited to|regardless of)\b/g;
const NEAR_WORDS = 5;
/**
 * Whether a limit term's keywords, where the text carries them, are negated or broadened within a few words in
 * the same sentence (brackets and colons do not end it; "8.3.3" does not either): "vested or unvested", "non-vested" and "whether or not vested" on either side of a keyword,
 * "not limited to" and "regardless of" before one. Code grades such a text neither way: it goes to the judge,
 * whether it broadens the limit ("vested or unvested") or contrasts with it ("not unvested Shares").
 */
export function broadens(term: Pick<Term, "kind" | "match">, text: string): boolean {
  if (flipsQualifier(term, text)) return true;
  if (term.kind !== "limit") return false;
  const alts = (term.match ?? []).flat();
  return plain(text).split(/[.;](?:\s|$)/).some((clause) => {
    const word = (pos: number) => (clause.slice(0, pos).match(/\s+/g) ?? []).length;
    const spans = (re: RegExp) => [...clause.matchAll(re)].map((m) => [word(m.index), word(m.index + m[0].length - 1)] as const);
    const keys = alts.flatMap((alt) => spans(new RegExp(`(?<![a-z0-9])(?:${alt})`, "g")));
    return keys.some(([ks, ke]) =>
      spans(NEGATES).some(([bs, be]) => Math.max(0, bs - ke, ks - be) <= NEAR_WORDS) ||
      spans(BROADENS_WHAT_FOLLOWS).some(([, be]) => ks > be && ks - be <= NEAR_WORDS));
  });
}

const FLIPS_QUALIFIER = /\b(?:may|can|could|might)(?: (?!not\b)[a-z]+)? be unreasonably\b|\bnot\b(?: [a-z,']+){0,5} not (?:be )?unreasonabl/;
/**
 * Whether a term whose keywords include a reasonableness qualifier ("unreasonabl", C08 assignment's
 * "consent not unreasonably withheld") meets text that flips it in the same sentence: "consent may be
 * unreasonably withheld", or a "not" before "not unreasonably". Code grades such a text neither way: it
 * goes to the judge, like a broadened limit (broadens).
 */
export function flipsQualifier(term: Pick<Term, "match">, text: string): boolean {
  if (!(term.match ?? []).flat().includes("unreasonabl")) return false;
  return plain(text).split(/[.;](?:\s|$)/).some((sentence) => /(?<![a-z0-9])(?:unreasonabl|reasonabl|qualified)/.test(sentence) && FLIPS_QUALIFIER.test(sentence));
}

// ---- structured answers ------------------------------------------------------------------------------

/** One structured field of an answer: one fact, with the citation that states it. */
export type AnswerTerm = { kind: string; text: string; period?: string; starts?: string; section: string; quote: string };
/** A structured field after the run's verifier: whether its citation is faithful. */
export type CheckedTerm = AnswerTerm & { faithful: boolean };

export const ANSWER_TERM_KINDS = ["holder", "period", "trigger", "limit", "consent", "exception", "consequence", "other"] as const;

/** The text of a field that grading reads: its statement, its period and what starts it. */
const fieldText = (f: AnswerTerm) => [f.text, f.period, f.starts].filter(Boolean).join(" ");

export type TermGrade = {
  id: string;
  kind: TermKind;
  /** stated: a faithful field states it (code or judge); unsupported: only a field with an unfaithful citation states it; missing: no field does; undecided: code could not decide and no judge call was made. */
  result: "stated" | "unsupported" | "missing" | "undecided";
  by: "code" | "judge" | null;
  field: number | null;
  note?: string;
};

/** A judge question the grader could not settle in code. */
export type JudgeAsk = { key: string; qid: string; term: Term; fields: { index: number; field: AnswerTerm }[]; ask: "trigger" | "term" };
/** A judge's verdict: the index of a field that states the term, or null. */
export type Judge = (a: JudgeAsk) => number | null | undefined;

/** Whether a field's cited section is in one of the term's own clauses: the same clause or a sub-clause of it ("16/p7" for "16/p8"; "15.4.1" for "15.4"; not "12" for "12.3"). */
export function citesTermClause(term: Pick<Term, "sections">, section: string): boolean {
  return term.sections.some((s) => underClause(section.replace(/^section\s+/i, ""), s));
}

/** A stable cache key for a judge question: the question, the term and the exact fields shown. */
export function judgeKey(qid: string, termId: string, ask: string, fields: { index: number; field: AnswerTerm }[]): string {
  const s = JSON.stringify([qid, termId, ask, fields.map((f) => [f.index, f.field.kind, f.field.text, f.field.period ?? "", f.field.starts ?? "", f.field.section])]);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${qid}/${termId}/${ask}/${(h >>> 0).toString(16)}`;
}

/**
 * Grades one gold term against an answer's structured fields.
 * A field states a period term when its duration is the term's (code) and, where the rubric grades the
 * trigger, its wording carries the trigger groups (code) or the judge says it names that trigger. A field
 * states another term when its wording carries the term's groups (code), or, failing that, the judge says
 * one of the fields citing the term's clause states it. A limit field that carries the groups but negates
 * or broadens the limit, or a field that flips the term's consent qualifier (broadens), goes to the judge too. Only fields citing the term's own clause
 * (citesTermClause) are read at all. Faithful fields are tried first.
 */
export function gradeTerm(qid: string, term: Term, fields: CheckedTerm[], judge?: Judge, asks?: JudgeAsk[]): TermGrade {
  // Only a field that cites the term's own clause can state it: a value from another right (an issuance
  // window cited to Article XII for a transfer right in 12.3) is not this term's value.
  const order = fields.map((f, index) => ({ f, index })).filter(({ f }) => citesTermClause(term, f.section)).sort((a, b) => Number(b.f.faithful) - Number(a.f.faithful));
  const done = (index: number, by: "code" | "judge"): TermGrade => ({ id: term.id, kind: term.kind, result: fields[index].faithful ? "stated" : "unsupported", by, field: index });
  const ask = (kind: "trigger" | "term", cands: { f: CheckedTerm; index: number }[]): TermGrade | null => {
    const shown = cands.map(({ f, index }) => ({ index, field: { kind: f.kind, text: f.text, period: f.period, starts: f.starts, section: f.section, quote: f.quote } }));
    const a: JudgeAsk = { key: judgeKey(qid, term.id, kind, shown), qid, term, fields: shown, ask: kind };
    const v = judge?.(a);
    if (v === undefined) { asks?.push(a); return { id: term.id, kind: term.kind, result: "undecided", by: null, field: null, note: `needs the judge (${kind})` }; }
    if (v !== null && cands.some((c) => c.index === v)) return done(v, "judge");
    return null;
  };
  if (term.period) {
    const p = term.period;
    const sameLength = order.filter(({ f }) => durations(fieldText(f)).some((d) => sameDuration(d, p)));
    const byCode = sameLength.find(({ f }) => carries(`${f.starts ?? ""} ${f.text}`, p.from));
    if (byCode) return done(byCode.index, "code");
    if (sameLength.length) return ask("trigger", sameLength) ?? { id: term.id, kind: term.kind, result: "missing", by: "judge", field: null, note: "a field states the length, not the trigger" };
    return { id: term.id, kind: term.kind, result: "missing", by: "code", field: null };
  }
  const hits = order.filter(({ f }) => carries(fieldText(f), term.match));
  const byCode = hits.find(({ f }) => !broadens(term, fieldText(f)));
  if (byCode) return done(byCode.index, "code");
  if (order.length) return ask("term", order) ?? { id: term.id, kind: term.kind, result: "missing", by: "judge", field: null };
  return { id: term.id, kind: term.kind, result: "missing", by: "code", field: null };
}

export type ProseResult = "stated" | "missing" | "undecided";

/**
 * Grades the prose of an answer (saved runs: the summary) against one gold term, in code. A limit whose
 * keyword has a negation or broadening near it, or a term whose consent qualifier is flipped (broadens),
 * goes to the judge (the whole summary shown as one field); without a verdict it is undecided.
 */
export function gradeProseTerm(term: Term, prose: string, judge?: Judge, asks?: JudgeAsk[], qid = ""): ProseResult {
  if (term.period) return durations(prose).some((d) => sameDuration(d, term.period!)) && carries(prose, term.period.from) ? "stated" : "missing";
  if (!carries(prose, term.match)) return "missing";
  if (!broadens(term, prose)) return "stated";
  const fields = [{ index: 0, field: { kind: "prose", text: prose, section: "", quote: "" } }];
  const a: JudgeAsk = { key: judgeKey(qid, term.id, "prose", fields), qid, term, fields, ask: "term" };
  const v = judge?.(a);
  if (v === undefined) { asks?.push(a); return "undecided"; }
  return v === 0 ? "stated" : "missing";
}

export type QuestionTerms = { graded: number; stated: number; complete: boolean; terms: TermGrade[] };

/** Grades every graded term of one question against structured fields. Optional terms are not graded. */
export function gradeStructured(row: RubricRow, fields: CheckedTerm[], judge?: Judge, asks?: JudgeAsk[]): QuestionTerms {
  const terms = row.terms.filter((t) => t.graded).map((t) => gradeTerm(row.qid, t, fields, judge, asks));
  const stated = terms.filter((t) => t.result === "stated").length;
  return { graded: terms.length, stated, complete: stated === terms.length, terms };
}

/** Grades every graded term of one question against prose: missing and undecided terms are listed apart. */
export function gradeProse(row: RubricRow, prose: string | null, judge?: Judge, asks?: JudgeAsk[]): { graded: number; stated: number; complete: boolean; missing: string[]; undecided: string[] } {
  const g = row.terms.filter((t) => t.graded).map((t) => ({ id: t.id, r: gradeProseTerm(t, prose ?? "", judge, asks, row.qid) }));
  const ids = (r: ProseResult) => g.filter((x) => x.r === r).map((x) => x.id);
  const stated = ids("stated").length;
  return { graded: g.length, stated, complete: stated === g.length, missing: ids("missing"), undecided: ids("undecided") };
}

/** The structured fields of an answer, as sent: any non-array or malformed entry is dropped (the run's shape check refuses those before recording). */
export function termsOf(raw: unknown): AnswerTerm[] {
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(v)) return [];
  return v.filter((t) => t && typeof t === "object" && typeof t.text === "string" && typeof t.section === "string" && typeof t.quote === "string")
    .map((t) => ({ kind: String(t.kind ?? "other"), text: t.text, ...(typeof t.period === "string" && t.period ? { period: t.period } : {}), ...(typeof t.starts === "string" && t.starts ? { starts: t.starts } : {}), section: t.section.replace(/^section\s+/i, ""), quote: t.quote }));
}

/** Shape problems of an answer's structured fields (the run's verifier refuses these like a bad citation). */
export function termShapeProblems(raw: unknown, found: unknown): string[] {
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return ["terms must be an array of {kind, text, section, quote}"]; } }
  if (v === undefined || v === null) return found === true ? ["terms is missing: list each fact your answer states, with its citation"] : [];
  if (!Array.isArray(v)) return ["terms must be an array of {kind, text, section, quote}"];
  if (found === true && !v.length) return ["terms is empty: list each fact your answer states, with its citation"];
  const p: string[] = [];
  v.forEach((t, i) => {
    if (!t || typeof t !== "object" || typeof t.text !== "string" || typeof t.section !== "string" || typeof t.quote !== "string") p.push(`term ${i + 1} needs kind, text, section and quote`);
    else if (!(ANSWER_TERM_KINDS as readonly string[]).includes(String(t.kind))) p.push(`term ${i + 1}: kind must be one of ${ANSWER_TERM_KINDS.join(", ")}`);
  });
  return p;
}
