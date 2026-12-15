/**
 * The model judge for the terms rubric (rubric-lib.ts): asked only where code cannot decide whether an
 * answer states a gold term, that is a field with a period of the right length whose start is worded
 * differently, a term whose keywords no field carries although a field cites the term's clause, a limit
 * whose keyword has a negation or broadening near it, or a term whose consent qualifier is flipped, in a
 * field or in the prose summary.
 * Haiku, one call per undecided term, at the default temperature. Every call is logged in the realism
 * ledger ($CLARITY_REALISM_DIR/ledger.jsonl, counted against CLARITY_REALISM_CAP_USD) and reserved in the
 * shared spend ledger, which is settled at this invocation's ledger lines, unknown spend included; rubric-rescore.ts
 * caches the verdicts in eval/realism/rubric/judge-cache.json. A judge that stops early (an error, a refusal, its
 * cap) returns the verdicts it has; the caller sees which asks have none.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { reserveShared } from "../lib/spend-ledger.js";
import { citeTurn } from "./cite-turn.js";
import { realismDir } from "./lib.js";
import type { JudgeAsk } from "./rubric-lib.js";
import type { JudgeVerdict } from "./rubric-rescore.js";
import { TASK_CAP_USD, realismSpend } from "./spend.js";

export const JUDGE_MODEL = "claude-haiku-5-5";

export const JUDGE_SYSTEM = `You check one fact against the fields of an answer about a contract. Each field is one statement the answer makes. Decide whether any field states the fact with the same meaning. Wording may differ; the substance may not: a different party, a different length of time, a different start for a period, or a broader or narrower scope is not the same fact. Reply with JSON only: {"field": <the index of a field that states the fact, or null>, "why": "<one short sentence>"}.`;

/** The judge's question for one ask, in words. */
export function judgePrompt(a: JudgeAsk): string {
  const fact = a.ask === "trigger" && a.term.period
    ? `A period of ${a.term.period.n} ${a.term.period.unit.replace("_", " ")}s, as follows: ${a.term.statement}. Every field below already states that length; does one of them also say the period runs from the same event?`
    : a.term.statement;
  const fields = a.fields.map(({ index, field }) => `[${index}] (${field.kind}) ${field.text}${field.period ? ` | period: ${field.period}` : ""}${field.starts ? ` | starts: ${field.starts}` : ""} | section ${field.section}`).join("\n");
  return `Question ${a.qid}.\n\nFact: ${fact}\n\nFields:\n${fields}`;
}

/** Reads the judge's reply: the field index, or null; anything unreadable is null (not stated). */
export function parseVerdict(text: string, allowed: number[]): { field: number | null; why: string } {
  const m = text.match(/\{[\s\S]*\}/);
  try {
    const v = JSON.parse(m ? m[0] : text) as { field?: unknown; why?: unknown };
    const f = typeof v.field === "number" && allowed.includes(v.field) ? v.field : null;
    return { field: f, why: typeof v.why === "string" ? v.why : "" };
  } catch {
    return { field: null, why: `unreadable reply: ${text.slice(0, 120)}` };
  }
}

export async function askJudge(asks: JudgeAsk[], maxUsd: number, capFlag?: string | true): Promise<Record<string, JudgeVerdict>> {
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) throw new Error("--judge needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY");
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error("--judge-max-usd must be a number above 0");
  const before = realismSpend().total;
  if (before + maxUsd > TASK_CAP_USD) throw new Error(`refusing: realism spend $${before.toFixed(4)} + this cap $${maxUsd} would pass the $${TASK_CAP_USD} task cap`);
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const ledger = join(realismDir(), "ledger.jsonl");
  const runId = `judge-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`;
  const shared = await reserveShared("realism-rubric-judge", maxUsd, capFlag);
  const out: Record<string, JudgeVerdict> = {};
  let spent = 0;
  try {
    for (const a of asks) {
      const params = { model: JUDGE_MODEL, max_tokens: 400, system: JUDGE_SYSTEM, messages: [{ role: "user", content: judgePrompt(a) }] } as Anthropic.MessageCreateParamsNonStreaming;
      let turn: Awaited<ReturnType<typeof citeTurn>>;
      try {
        turn = await citeTurn(client, ledger, { run_id: runId, qid: a.qid, model: JUDGE_MODEL }, spent, maxUsd, params);
      } catch (e) {
        console.error(`judge stopped on an error before ${a.key}: ${e instanceof Error ? e.message : String(e)}`);
        break;
      }
      if (!turn.answered) { console.error(`judge stopped at its cap before ${a.key}`); break; }
      const { msg, usage, usd } = turn.answered;
      spent += usd;
      appendFileSync(ledger, `${JSON.stringify({ ts: new Date().toISOString(), run_id: runId, qid: a.qid, model: JUDGE_MODEL, cost_usd: Math.round(usd * 1e6) / 1e6, input_tokens: usage.input_tokens, output_tokens: usage.output_tokens })}\n`);
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      out[a.key] = { ...parseVerdict(text, a.fields.map((f) => f.index)), model: JUDGE_MODEL, at: new Date().toISOString() };
    }
  } finally {
    // Settle at what this invocation left in the realism ledger: its answered calls and the estimate of any call that
    // may have been billed without an answer (unknown-spend.ts). If that cannot be read, the whole reservation stays counted.
    let kept: number | null = null;
    try { kept = runLedgerUsd(ledger, runId); } catch (e) { console.error(`judge: the realism ledger could not be read (${(e as Error).message}); the shared reservation of $${maxUsd} stays counted`); }
    if (kept !== null) await shared.settle(Math.max(spent, kept));
  }
  const asked = Object.keys(out).length;
  console.log(`judge: ${asked} calls answered, $${spent.toFixed(4)}${asked < asks.length ? `; stopped early: ${asks.length - asked} of ${asks.length} asks have no verdict` : ""}`);
  return out;
}

/** The cost of one invocation's lines in the realism ledger (answered calls and unknown spend), each a finite, non-negative amount. */
export function runLedgerUsd(ledger: string, runId: string): number {
  if (!existsSync(ledger)) return 0;
  let usd = 0;
  readFileSync(ledger, "utf8").split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    const line = JSON.parse(l) as { run_id?: unknown; cost_usd?: unknown };
    if (line.run_id !== runId) return;
    if (typeof line.cost_usd !== "number" || !Number.isFinite(line.cost_usd) || line.cost_usd < 0) throw new Error(`${ledger} line ${i + 1}: cost_usd ${JSON.stringify(line.cost_usd)} is not a finite amount of US dollars`);
    usd += line.cost_usd;
  });
  return usd;
}
