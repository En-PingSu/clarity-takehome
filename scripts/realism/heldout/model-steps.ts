/**
 * The two model steps after the readings (docs/evaluation/heldout-prereg.md), fixed before any labelling:
 * - the adjudicator settles the questions the mechanical rule cannot (R3). It is a third model, neither
 *   reader's (claude-fable-5-2), and sees the question, the two readings as "Reader 1" and "Reader 2" in a
 *   seeded random order, every section heading, and the full text of every section either reader named. It may
 *   choose only among sections a reader named.
 * - the term merger links the two readers' terms for each settled positive into rubric terms with keyword
 *   groups (claude-sonnet-5-5). It decides nothing about grading: settle-lib.ts's gradeTerm checks every term
 *   in code, and only a term both readers state, in a required clause, with keywords both readers' wording
 *   carries, is graded.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { IssuerPolicy } from "../../../src/world/types.js";
import { rng, seedOf } from "../lib.js";
import type { Reading } from "./settle-lib.js";
import { namedSections } from "./settle-lib.js";
import { sha256 } from "./lib.js";

export const ADJUDICATOR_MODEL = "claude-fable-5-2";
export const MERGER_MODEL = "claude-sonnet-5-5";
export const STEP_MAX_TOKENS = 8_000;

export const ADJUDICATE_SYSTEM = `You settle one disagreement between two independent readers of a contract. Both read the whole agreement and answered the same question for an answer key, and their readings disagree. You see the question, both readings (in no particular order), the headings of all sections, and the full text of every section either reader named.

Decide one of:
- "positive": the agreement answers the question as worded. Give "required": the operative sections a complete answer must rest on, chosen only from the sections shown in full (the sections a reader named). Include every continuation part that holds operative words, and every copy of the same clause.
- "none": nothing in the agreement answers the question as worded.
- "disputed": the answer depends on how a word of the question is read, or the text is too unclear to settle. Disputed questions are reported apart and never graded, so choose this rather than guess.

Judge the question as worded, from the text shown. Give a one or two sentence reason that names the deciding words.`;

export const ADJUDICATE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["decision", "required", "reason"],
  properties: { decision: { type: "string", enum: ["positive", "none", "disputed"] }, required: { type: "array", items: { type: "string" } }, reason: { type: "string" } },
} as const;

export const MERGE_SYSTEM = `You build the rubric for one question about a contract from two independent readers' lists of the facts ("terms") a complete answer states. The answer key's required sections are given. Link the readers' terms that state the same fact, and write one rubric term for each distinct fact.

For each rubric term give:
- id: a short kebab-case id, unique in this question;
- kind: holder, period, trigger, limit, consent, exception or consequence;
- statement: the fact in one short plain sentence;
- sections: the section ids that state it;
- from_1 and from_2: the indices of Reader 1's and Reader 2's terms that state this same fact (an empty list when a reader does not state it). Link terms only when they state the same fact: the same party, the same length of time from the same start, the same scope.
- period: for a period, {"n", "unit", "from"}: the length and unit both readers give, and "from" keyword groups for what starts it, or null when they do not say the same start; null for other kinds.
- match: for any kind but period, keyword groups; null for a period.

Keyword groups are a list of groups; each group is a list of alternatives; a text states the fact when it contains at least one alternative of every group. Alternatives are regular-expression fragments matched from the start of a word, case ignored, so "assign" matches "assignment" and "assignable". Write one to three groups that name the distinctive part of the fact (who, what, which consequence), with several alternatives per group for paraphrase (stems, synonyms, the party's name and its role). Both readers' own wording of the fact must carry the groups. Do not put filler words, section numbers or lengths of time in groups. Escape regular-expression characters you mean literally.

List every distinct fact either reader states, including facts only one reader states.`;

const GROUPS = { anyOf: [{ type: "null" }, { type: "array", items: { type: "array", items: { type: "string" } } }] };
export const MERGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["terms"],
  properties: {
    terms: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["id", "kind", "statement", "sections", "from_1", "from_2", "period", "match"],
        properties: {
          id: { type: "string" }, kind: { type: "string", enum: ["holder", "period", "trigger", "limit", "consent", "exception", "consequence"] },
          statement: { type: "string" }, sections: { type: "array", items: { type: "string" } },
          from_1: { type: "array", items: { type: "integer" } }, from_2: { type: "array", items: { type: "integer" } },
          period: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["n", "unit", "from"], properties: { n: { type: "number" }, unit: { type: "string", enum: ["day", "business_day", "trading_day", "week", "month", "year", "hour"] }, from: GROUPS } }] },
          match: GROUPS,
        },
      },
    },
  },
} as const;

export const STEPS_SHA256 = sha256(ADJUDICATE_SYSTEM + JSON.stringify(ADJUDICATE_SCHEMA) + MERGE_SYSTEM + JSON.stringify(MERGE_SCHEMA));

/** Whether reader A is shown as "Reader 1" for this question (seeded, so the order is fixed and recorded). */
export const aFirst = (qid: string) => rng(seedOf(`heldout-order:${qid}`))() < 0.5;

const showReading = (r: Reading) => JSON.stringify({
  verdict: r.verdict, required: r.required, acceptable: r.acceptable, scope: r.scope, not_answering: r.not_answering,
  terms: r.terms.map((t) => ({ kind: t.kind, statement: t.statement, section: t.section, period: t.period })), ambiguity: r.ambiguity, note: r.note,
}, null, 1);

export function adjudicateParams(question: string, p: IssuerPolicy, qid: string, a: Reading, b: Reading): Anthropic.MessageCreateParamsNonStreaming {
  const [r1, r2] = aFirst(qid) ? [a, b] : [b, a];
  const named = new Set(namedSections(a, b));
  const headings = p.sections.map((s) => `[${s.section}] ${s.heading}`).join("\n");
  const full = p.sections.filter((s) => named.has(s.section)).map((s) => `[${s.section}] ${s.heading}\n${s.text}`).join("\n\n");
  const user = `Agreement ${p.issuer_id}: ${p.title}\n\nQuestion (${qid}): ${question}\n\nReader 1:\n${showReading(r1)}\n\nReader 2:\n${showReading(r2)}\n\nAll section headings:\n${headings}\n\nSections a reader named, in full:\n${full || "(none)"}`;
  return {
    model: ADJUDICATOR_MODEL, max_tokens: STEP_MAX_TOKENS, system: ADJUDICATE_SYSTEM, thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: ADJUDICATE_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: user }],
  } as Anthropic.MessageCreateParamsNonStreaming;
}

export function mergeParams(question: string, p: IssuerPolicy, qid: string, required: string[], a: Reading, b: Reading): Anthropic.MessageCreateParamsNonStreaming {
  const [r1, r2] = aFirst(qid) ? [a, b] : [b, a];
  const list = (r: Reading) => r.terms.map((t) => `[${t.index}] (${t.kind}) ${t.statement} | section ${t.section}${t.period ? ` | period ${t.period.n} ${t.period.unit} from ${t.period.starts}` : ""} | quote: "${t.quote}"`).join("\n") || "(no terms)";
  const req = p.sections.filter((s) => required.includes(s.section)).map((s) => `[${s.section}] ${s.heading}\n${s.text}`).join("\n\n");
  const user = `Agreement ${p.issuer_id}: ${p.title}\n\nQuestion (${qid}): ${question}\n\nRequired sections of the answer key: ${required.join(", ")}\n\n${req}\n\nReader 1's terms:\n${list(r1)}\n\nReader 2's terms:\n${list(r2)}`;
  return {
    model: MERGER_MODEL, max_tokens: STEP_MAX_TOKENS, system: MERGE_SYSTEM, thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: MERGE_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: user }],
  } as Anthropic.MessageCreateParamsNonStreaming;
}
