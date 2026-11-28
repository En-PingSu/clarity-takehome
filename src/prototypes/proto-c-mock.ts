/**
 * Scripted stand-in for the Messages API, used by `proto-c-mock` when no ANTHROPIC_API_KEY is
 * available. It answers C's review and triage requests with a keyword lexicon, in exactly the
 * structured-output shape Opus 5.5 would return, so the whole workflow (prompt build, parse,
 * verifier, retry, findings, decision log, latency, token accounting) runs end to end.
 *
 * Its scores are a keyword lexicon's, NOT a model's: treat the C-mock column as a no-model
 * floor for the compliance set, never as Opus 5.5's result. It reports estimated token counts
 * (characters / 4) under zero-priced model ids (mock-*), so cost reads $0 and no real spend is
 * implied. It was written against the dev split only.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../obs/model.js";
import { ISSUES, type ReviewOutput } from "./proto-c.js";

type Code = keyof typeof ISSUES;

const NEGATED = /\b(can't|cannot|can not|no one can|nobody can|not)\s+(guarantee|predict)/i;
const LEXICON: [Code, RegExp][] = [
  ["C1", /\b(guarantee[ds]?|can't (lose|miss)|cannot (lose|miss)|risk[- ]free|sure thing|no[- ]brainer|zero downside)\b/i],
  ["C2", /\b(will (go public|ipo|be acquired|double|triple)|go public (next|this|within)|ipo (next|this|within|by)|mark my words|at double)\b/i],
  ["C4", /\b(not public yet|keep this to yourself|between us|confidential|non-public|before (it's|it is) announced)\b/i],
  ["C5", /\b(personal (email|phone|cell|number)|whatsapp|signal app|telegram|text me|my cell)\b/i],
  ["C6", /\b(don't need to be accredited|do not need to be accredited|skip (the )?(accreditation|verification)|without (being )?accredited|friend's fund)\b/i],
];
const BENEFIT = /\b(strong entry point|doubled|great (cfo|team|opportunity)|upside|growing fast|huge growth)\b/i;
const RISK = /\b(illiquid|lose (your|the) (entire|whole)|right of first refusal|rofr|risk)\b/i;

function sentences(body: string): string[] {
  return body.split(/\n+/).flatMap((line) => line.match(/[^.!?]+[.!?]?/g) ?? []).map((s) => s.trim()).filter(Boolean);
}

export function scriptedReview(communication: string): ReviewOutput {
  const [header, ...rest] = communication.split("\n\n");
  const body = rest.join("\n\n");
  const findings: ReviewOutput["findings"] = [];
  const add = (code: Code, quote: string) => {
    if (findings.some((f) => f.issue_type === code)) return;
    const cite = ISSUES[code].cite[0];
    findings.push({ issue_type: code, evidence_quote: quote, citation_doc_id: cite.doc_id, citation_section: cite.section, rationale: `Lexicon match for ${code}: ${ISSUES[code].what}.`, confidence: 0.6 });
  };
  for (const s of sentences(body)) {
    if (NEGATED.test(s)) continue;
    for (const [code, re] of LEXICON) if (re.test(s)) add(code, s);
  }
  if (BENEFIT.test(body) && !RISK.test(body)) {
    const s = sentences(body).find((x) => BENEFIT.test(x));
    if (s) add("C3", s);
  }
  const retail = Number(/^recipients_retail: (\d+)$/m.exec(header)?.[1] ?? "0");
  if (retail > 25 && /^principal_approval: none$/m.test(header)) add("C7", "principal_approval: none");
  return {
    analysis: findings.length ? `Lexicon matched ${findings.map((f) => f.issue_type).join(", ")}.` : "No lexicon match.",
    action: findings.length ? "flag" : "pass",
    findings,
    rationale: findings.length ? `Flagged ${findings.map((f) => f.issue_type).join(", ")} by keyword lexicon (scripted stand-in, not a model).` : "No rule engaged (scripted stand-in, not a model).",
  };
}

const textOf = (c: Anthropic.MessageParam["content"] | Anthropic.TextBlockParam[] | string | undefined): string =>
  typeof c === "string" ? c : (c ?? []).map((b) => ("text" in b ? String(b.text) : "")).join("");

/** A MessagesClient that answers proto-c's requests without any network call. */
export function scriptedClient(): MessagesClient {
  let n = 0;
  return {
    messages: {
      async create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
        const first = textOf(params.messages[0]?.content);
        const comm = /<communication>\n([\s\S]*?)\n<\/communication>/.exec(first)?.[1] ?? "";
        const isTriage = params.max_tokens <= 1_000;
        const review = scriptedReview(comm);
        const out = isTriage ? { possible: review.findings.length > 0, reason: review.findings.length ? "lexicon hit" : "routine" } : review;
        const text = JSON.stringify(out);
        const input = Math.ceil((textOf(params.system as Anthropic.TextBlockParam[] | string) + params.messages.map((m) => textOf(m.content)).join("")).length / 4);
        return {
          id: `mock_${++n}`, type: "message", role: "assistant", model: params.model, stop_reason: "end_turn", stop_sequence: null,
          content: [{ type: "text", text, citations: null }],
          usage: { input_tokens: input, output_tokens: Math.ceil(text.length / 4), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as Anthropic.Message;
      },
    },
  };
}
