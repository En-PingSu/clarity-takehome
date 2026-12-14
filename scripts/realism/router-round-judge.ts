/**
 * The router round's judge calls (router-round-report.ts --judge): the existing rubric judge's model, system
 * prompt, question and parser (rubric-judge.ts), sent through the round's guard and ledger
 * (router-round-lib.ts) instead of the realism task's, one call per undecided term, one at a time.
 */
import Anthropic from "@anthropic-ai/sdk";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { JUDGE_MODEL, JUDGE_SYSTEM, judgePrompt, parseVerdict } from "./rubric-judge.js";
import type { JudgeAsk } from "./rubric-lib.js";
import { CapReached, openRound, paidCall, refusalRetrying } from "./router-round-lib.js";

export async function judgeAll(asks: JudgeAsk[]): Promise<Record<string, { field: number | null; why: string; model: string; at: string }>> {
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) throw new Error("--judge needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY");
  const client = refusalRetrying(new Anthropic({ apiKey, maxRetries: 0 }));
  const round = await openRound("router-round-judge");
  const out: Record<string, { field: number | null; why: string; model: string; at: string }> = {};
  try {
    for (const a of asks) {
      const prompt = judgePrompt(a);
      const params = { model: JUDGE_MODEL, max_tokens: 400, system: JUDGE_SYSTEM, messages: [{ role: "user", content: prompt }] } as Anthropic.MessageCreateParamsNonStreaming;
      let msg: Anthropic.Message;
      try {
        ({ msg } = await paidCall(client, params, { step: "judge", qid: a.qid, key: a.key }, JUDGE_SYSTEM.length + prompt.length, false));
      } catch (e) {
        if (e instanceof CapReached) { console.error(`judge stopped at the cap before ${a.key}`); break; }
        throw e;
      }
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      out[a.key] = { ...parseVerdict(text, a.fields.map((f) => f.index)), model: JUDGE_MODEL, at: new Date().toISOString() };
    }
  } finally {
    const spent = await round.finish();
    console.log(`judge: ${Object.keys(out).length} calls, $${spent.toFixed(4)}`);
  }
  return out;
}
