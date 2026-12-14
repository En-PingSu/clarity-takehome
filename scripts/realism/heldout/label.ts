/**
 * The two blind readers of the held-out set (docs/evaluation/heldout-prereg.md). Each reader gets one
 * agreement per call: the protocol below as the system prompt, then the agreement's indexed sections and its
 * three questions. Nothing else: no CUAD span, no committed label, no other reader's work, no agent answer.
 * Reader A is claude-sonnet-5-5, reader B claude-opus-5-5, both at effort medium with adaptive thinking and a
 * structured (JSON schema) answer. The prompt and schema are fixed here; their sha256 is in the
 * pre-registration.
 *
 *   CLARITY_REALISM_DIR=... CLARITY_ENV_FILE=... npx tsx scripts/realism/heldout/label.ts --reader a --mode direct --only HO-C03,HO-C51
 *   ... npx tsx scripts/realism/heldout/label.ts --reader a --mode batch [--resume-batch <id>]
 *   ... npx tsx scripts/realism/heldout/label.ts --price          # worst-case and expected price, no call
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { parseArgs } from "../../lib/common.js";
import type { IssuerPolicy } from "../../../src/world/types.js";
import { heldoutDir } from "./build.js";
import { KINDS, sha256 } from "./lib.js";
import { runBatch, runDirect, type Job } from "./runner.js";
import { inputTokenEstimate, worstCase } from "./spend-guard.js";

export const READERS = { a: "claude-sonnet-5-5", b: "claude-opus-5-5" } as const;
export type ReaderId = keyof typeof READERS;
export const LABEL_MAX_TOKENS = 12_000;
export const LABEL_EFFORT = "medium" as const;

export const LABEL_SYSTEM = `You are one of two independent readers building an answer key for questions about contracts. You read one whole agreement, given as indexed sections, and answer three questions about it for the key. Another reader labels the same agreement separately; you will not see each other's work. Use only the agreement text.

The agreement is split into sections. Each section starts with a line "[id] heading". Copy section ids exactly as given (for example "14.7", "14.7/p2", "para-3", "Article XII", "preamble"). An id with "/p2", "/p3" is a continuation part of the same clause.

For each question give:

verdict
- "yes": at least one section answers the question as worded.
- "none": nothing in the agreement answers the question as worded.
- "ambiguous": whether a section answers depends on how a word of the question is read. Say which word and which readings in "ambiguity", and still list the sections each reading would use (required for the reading you find more natural, scope for the broader one).

required: the sections a complete answer must rest on, that is the operative clause or clauses. If the operative text runs across continuation parts, list every part that holds operative words. If the same clause appears more than once (for example in an attached form or exhibit), list every copy. Empty when the verdict is "none".
acceptable: sections a careful reviewer could reasonably cite in support but that are not needed: definitions the operative clause uses, exercise mechanics, notice provisions it relies on, cross-referenced sections.
scope: sections that answer only under a broader reading of the question than its wording.
not_answering: sections that look related but do not answer the question, each with a short reason (for example, a purchase option at a party's own election under the first-refusal question, or a sublicensing clause under the assignment question). List the likely false matches, not every section.
A section appears in at most one of required, acceptable, scope and not_answering.

terms: the facts a complete answer states, one fact per term. Each term has
- kind: "holder" (who holds the right or may act), "period" (a time limit with what starts it), "trigger" (what sets the right or consequence off), "limit" (a restriction of scope, such as only certain shares or only transfers to competitors), "consent" (whose consent or approval is needed, and any standard such as not unreasonably withheld), "exception" (what is carved out, such as assignment to an affiliate or a successor), "consequence" (what follows, such as a right to terminate, voidness, or treatment as an assignment);
- statement: the fact in one short plain sentence;
- section: the id of the section that states it (one of your required or acceptable sections);
- quote: words copied exactly from that section, 20 to 250 characters, that state the fact;
- period: for a period term, {"n": the number, "unit": "day", "business_day", "trading_day", "week", "month", "year" or "hour", "starts": what starts the period, in a few words}; null for other kinds. Calendar days and unqualified days are "day"; business or working days are "business_day".
Give terms only for questions you answer "yes" or "ambiguous". Do not give terms for a "none" answer.

ambiguity: null unless the verdict is "ambiguous", or the text itself is unclear (two periods that conflict, a redacted period, a cross-reference to a section that is not in the agreement); then say what is unclear.
note: one or two sentences on how you read the question for this agreement.

How to read each question:
- First refusal, first offer or first negotiation. Count a right to be offered first, or to match an offer, when another party proposes to sell, transfer or issue an interest. The interest may be shares or other securities, assets or a business, or rights such as a licence, distribution rights or rights to new products or territories that the other party proposes to grant to someone else. Options a party may exercise at its own election (puts, calls, purchase options on termination, death or default) are not included, so list them under not_answering. Give every holder's period and what starts it; if there are several holders or several stages, a term for each.
- Assignment. Answer for each party: may it assign or transfer the agreement, or its interest in it, without the other party's consent? A clause that allows assignment is an answer too ("yes"), as is one that forbids it. Terms state each party's position, its exceptions (affiliates, successors, a sale of the business) and consequences (void, breach). "none" only when the agreement says nothing about assigning or transferring it.
- Change of control. Count what the agreement requires or allows if a party itself undergoes a change of control, a merger, a sale of all or substantially all of its assets, or a transfer of control of its own shares: the other party's consent or notice, a right to terminate, a purchase right, or treatment of the event as an assignment or transfer. A clause that deems a merger or change of control an assignment counts. A clause that expressly addresses assigning or transferring the agreement on a merger, a sale of the business or a change of control (allowing it without consent, or requiring consent) counts; a general assignment clause that mentions none of these does not. Shares a party holds in another company are not covered. Terms state each consequence and who may invoke it.

Be exact and complete; do not guess beyond the text. Answer in the JSON format required, one entry per question, in the order given.`;

const PERIOD = { type: "object", additionalProperties: false, required: ["n", "unit", "starts"], properties: { n: { type: "number" }, unit: { type: "string", enum: ["day", "business_day", "trading_day", "week", "month", "year", "hour"] }, starts: { type: "string" } } };
const IDS = { type: "array", items: { type: "string" } };
export const LABEL_SCHEMA = {
  type: "object", additionalProperties: false, required: ["questions"],
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["qid", "verdict", "required", "acceptable", "scope", "not_answering", "terms", "ambiguity", "note"],
        properties: {
          qid: { type: "string" },
          verdict: { type: "string", enum: ["yes", "none", "ambiguous"] },
          required: IDS, acceptable: IDS, scope: IDS,
          not_answering: { type: "array", items: { type: "object", additionalProperties: false, required: ["section", "why"], properties: { section: { type: "string" }, why: { type: "string" } } } },
          terms: {
            type: "array",
            items: {
              type: "object", additionalProperties: false, required: ["kind", "statement", "section", "quote", "period"],
              properties: {
                kind: { type: "string", enum: ["holder", "period", "trigger", "limit", "consent", "exception", "consequence"] },
                statement: { type: "string" }, section: { type: "string" }, quote: { type: "string" },
                period: { anyOf: [{ type: "null" }, PERIOD] },
              },
            },
          },
          ambiguity: { anyOf: [{ type: "null" }, { type: "string" }] },
          note: { type: "string" },
        },
      },
    },
  },
} as const;

export const PROMPT_SHA256 = sha256(LABEL_SYSTEM + JSON.stringify(LABEL_SCHEMA));

type HQ = { qid: string; issuer_id: string; kind: string; question: string };

export function agreementText(p: IssuerPolicy): string {
  return p.sections.map((s) => `[${s.section}] ${s.heading}\n${s.text}`).join("\n\n");
}

export function labelParams(reader: ReaderId, p: IssuerPolicy, qs: HQ[]): Anthropic.MessageCreateParamsNonStreaming {
  const ordered = KINDS.map((k) => qs.find((q) => q.kind === k)!).filter(Boolean);
  const user = `Agreement ${p.issuer_id}: ${p.title}\n\n<agreement>\n${agreementText(p)}\n</agreement>\n\nQuestions:\n${ordered.map((q, i) => `${i + 1}. qid ${q.qid}: ${q.question}`).join("\n")}`;
  return {
    model: READERS[reader], max_tokens: LABEL_MAX_TOKENS, system: LABEL_SYSTEM,
    thinking: { type: "adaptive" },
    output_config: { effort: LABEL_EFFORT, format: { type: "json_schema", schema: LABEL_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: user }],
  } as Anthropic.MessageCreateParamsNonStreaming;
}

export const readingsDir = (reader: ReaderId) => join(heldoutDir(), "readings", reader);

export function loadSet(): { policies: IssuerPolicy[]; questions: HQ[] } {
  const dir = heldoutDir();
  return { policies: JSON.parse(readFileSync(join(dir, "policies.json"), "utf8")), questions: JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) };
}

export function labelJobs(reader: ReaderId, only?: string[]): Job[] {
  const { policies, questions } = loadSet();
  return policies.filter((p) => !only || only.includes(p.issuer_id)).map((p) => ({
    id: `${reader}:${p.issuer_id}`,
    params: labelParams(reader, p, questions.filter((q) => q.issuer_id === p.issuer_id)),
    out: join(readingsDir(reader), `${p.issuer_id}.json`),
  }));
}

async function main() {
  const { flags } = parseArgs();
  const only = typeof flags.only === "string" ? flags.only.split(",") : undefined;
  if (flags.price) {
    for (const r of ["a", "b"] as ReaderId[]) {
      const jobs = labelJobs(r, only);
      const tokens = jobs.reduce((s, j) => s + inputTokenEstimate(j.params), 0);
      const worstBatch = jobs.reduce((s, j) => s + worstCase(String(j.params.model), j.params, j.params.max_tokens, true), 0);
      const worstDirect = jobs.reduce((s, j) => s + worstCase(String(j.params.model), j.params, j.params.max_tokens, false), 0);
      console.log(`reader ${r} (${READERS[r]}): ${jobs.length} calls, about ${Math.round(tokens)} input tokens; worst case $${worstBatch.toFixed(2)} batch, $${worstDirect.toFixed(2)} direct`);
    }
    console.log(`prompt+schema sha256 ${PROMPT_SHA256}`);
    return;
  }
  const reader = flags.reader;
  if (reader !== "a" && reader !== "b") throw new Error("--reader a|b is required");
  const jobs = labelJobs(reader, only);
  if (flags.mode === "direct") await runDirect(jobs, 3);
  else if (flags.mode === "batch") await runBatch(jobs, `label-${reader}`, typeof flags["resume-batch"] === "string" ? flags["resume-batch"] : undefined);
  else throw new Error("--mode direct|batch is required");
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
