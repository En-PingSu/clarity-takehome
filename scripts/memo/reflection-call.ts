/**
 * The reflection builder's model call with its cost accounting (scripts/memo/build-reflections.ts):
 * each call holds its estimate against --max-usd while in flight, a priced answer adds its real cost,
 * and a call that fails without a priced answer keeps its estimate as unknown spend unless the
 * provider refused it before inference (src/obs/model.ts). Unknown spend counts against --max-usd
 * like known spend. Only those refusals are retried.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { refusedBeforeInference, retryableRefusal } from "../../src/obs/model.js";
import { costUsd, normalizeUsage } from "../../src/obs/pricing.js";

export interface BuildSpend { usd: number; reserved: number; unknown: number; calls: number; input_tokens: number; output_tokens: number }
export const newBuildSpend = (): BuildSpend => ({ usd: 0, reserved: 0, unknown: 0, calls: 0, input_tokens: 0, output_tokens: 0 });

export interface ReflectionCallDeps {
  client: { messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> } };
  model: string;
  maxTokens: number;
  maxUsd: number;
  spend: BuildSpend;
  rawDir: string | null;
  sleep?: (ms: number) => Promise<void>;
}

/** Returns call(step, system, schema, user, issuer): the tool output of one forced emit call. */
export function reflectionCaller(d: ReflectionCallDeps) {
  const { client, model, maxTokens, maxUsd, spend, rawDir } = d;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  /** An estimate of one call's largest cost, not a bound: about two characters per input token and a full max_tokens output. --max-usd is a soft threshold. */
  const estimateUsd = (system: string, schema: Anthropic.Tool["input_schema"], user: string): number => {
    const input = Math.ceil((system.length + user.length + JSON.stringify(schema).length) / 2) + 1_000;
    return costUsd(model, { input_tokens: input, uncached_input_tokens: input, cache_write_input_tokens: 0, cache_write_1h_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: maxTokens });
  };
  /** `priced` is set once the call's real cost is in spend.usd: a failure after that is not unknown spend. */
  async function callOnce(step: string, system: string, schema: Anthropic.Tool["input_schema"], user: string, issuer: string, state: { priced: boolean }): Promise<Record<string, unknown>> {
    for (let attempt = 1; ; attempt++) {
      try {
        const msg = await client.messages.create({
          model, max_tokens: maxTokens, system,
          tools: [{ name: "emit", description: "Return the result.", input_schema: schema }], tool_choice: { type: "tool", name: "emit" },
          messages: [{ role: "user", content: user }],
        });
        const u = normalizeUsage(msg.usage);
        const usd = costUsd(model, u);
        spend.usd += usd; spend.calls++; spend.input_tokens += u.input_tokens; spend.output_tokens += u.output_tokens;
        state.priced = true;
        const out = msg.content.find((b) => b.type === "tool_use")?.input as Record<string, unknown> | undefined;
        if (rawDir) writeFileSync(join(rawDir, `${issuer}-${step}.json`), JSON.stringify({ stop_reason: msg.stop_reason, usage: u, cost_usd: usd, output: out }, null, 1));
        if (msg.stop_reason === "max_tokens") throw new Error(`${issuer} ${step}: output cut off at max_tokens`);
        if (!out) throw new Error(`${issuer} ${step}: no tool output`);
        return out;
      } catch (e) {
        // Retried only after the provider's own rate-limit or overloaded refusal, which is not billed.
        if (attempt >= 3 || !retryableRefusal(e)) throw e;
        await sleep(2_000 * attempt);
      }
    }
  }
  return async function call(step: string, system: string, schema: Anthropic.Tool["input_schema"], user: string, issuer: string): Promise<Record<string, unknown>> {
    const reserve = estimateUsd(system, schema, user);
    // Unknown spend counts as spent here too, so a call that may have been billed is never reused as headroom.
    const spent = spend.usd + spend.unknown;
    if (spent + spend.reserved + reserve > maxUsd) throw new Error(`stopping: build spend $${spent.toFixed(4)} (of which $${spend.unknown.toFixed(4)} unknown) plus $${(spend.reserved + reserve).toFixed(4)} reserved for in-flight and next calls would pass --max-usd ${maxUsd}`);
    spend.reserved += reserve;
    const state = { priced: false };
    try {
      return await callOnce(step, system, schema, user, issuer, state);
    } catch (e) {
      // Unless the provider refused it before inference (src/obs/model.ts) or its answer was already
      // priced, the call may have been billed: its estimate stays spent. A null rejection is unknown too.
      if (!refusedBeforeInference(e) && !state.priced) spend.unknown += reserve;
      throw e;
    } finally {
      spend.reserved -= reserve;
    }
  };
}
