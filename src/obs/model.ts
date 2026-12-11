/**
 * The one way prototypes call the model: plans the call against the run's caps first (an upper
 * bound on its cost must fit in what is left of max_usd; the output allowance is lowered to fit, or
 * the call is not sent), times the call, records tokens (every usage field), cost and stop reason as
 * a model_call event, and charges the budget. Errors are recorded too, then re-thrown.
 *
 * Billing certainty: an answered call is charged at its usage. A call the API refused with a status
 * (4xx, 5xx) was not billed. A call that was sent and never answered (a timeout, a dropped
 * connection, any other error), or answered without usable usage, may have been billed: its bound is
 * charged as unknown spend (budget.unknown_usd, run.stats.cost_unknown_usd), which callers settle as
 * spent.
 *
 * Retries: the client's own retries must be off (maxRetries: 0), because a retried request could be
 * billed twice. A call refused with 429, 529 or a 5xx status, which is not billed, is retried here up
 * to MAX_ATTEMPTS times, each attempt planned again.
 *
 * The groundwork itself makes no model calls; tests use a fake client.
 */
import Anthropic, { APIError } from "@anthropic-ai/sdk";
import { costUsd, normalizeUsage, type NormalizedUsage } from "./pricing.js";
import type { EntityRecorder } from "./recorder.js";

/** The slice of the SDK client this wrapper needs (lets tests pass a fake). */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
}

export const MAX_ATTEMPTS = 3;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

/** UTF-8 bytes of what the request sends as prompt: system, tools, tool choice and messages. */
export function requestBytes(params: Anthropic.MessageCreateParamsNonStreaming): number {
  return new TextEncoder().encode(JSON.stringify({ system: params.system ?? null, tools: params.tools ?? null, tool_choice: params.tool_choice ?? null, messages: params.messages })).length;
}

/** An error that came back with an HTTP status: the API answered, and a refused request is not billed. */
const answeredWithStatus = (e: unknown): e is APIError => e instanceof Anthropic.APIError && typeof e.status === "number";

function retryDelayMs(e: APIError, attempt: number): number {
  const h = (e.headers as { get?: (k: string) => string | null } | undefined)?.get?.("retry-after");
  const s = h === null || h === undefined ? NaN : Number(h);
  return Number.isFinite(s) && s >= 0 ? Math.min(s, 10) * 1000 : 500 * 2 ** (attempt - 1);
}

export async function callModel(
  client: MessagesClient,
  params: Anthropic.MessageCreateParamsNonStreaming,
  span: EntityRecorder,
  opts: { sleep?: (ms: number) => Promise<void> } = {},
): Promise<Anthropic.Message> {
  const budget = span.run.budget;
  const bytes = requestBytes(params);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    // Throws BudgetExceeded when even the smallest allowance would not fit: nothing is sent.
    const plan = budget.planModelCall(span.entity, {
      model: params.model, request_bytes: bytes, max_tokens: params.max_tokens, has_tools: Boolean(params.tools?.length),
      cache_1h: JSON.stringify(params).includes('"ttl":"1h"'),
    });
    const sent = plan.max_tokens === params.max_tokens ? params : { ...params, max_tokens: plan.max_tokens };
    const started = Date.now();
    let msg: Anthropic.Message;
    try {
      msg = await client.messages.create(sent);
    } catch (e) {
      if (answeredWithStatus(e) && RETRY_STATUSES.has(e.status as number) && attempt < MAX_ATTEMPTS) {
        await sleep(retryDelayMs(e, attempt));
        continue;
      }
      const unknown = answeredWithStatus(e) ? 0 : plan.bound_usd;
      const errorType = e instanceof Anthropic.APIError ? `${e.constructor.name}${e.status ? `:${e.status}` : ""}` : (e as Error).name || "Error";
      await span.modelCall({
        request_model: params.model, max_tokens: sent.max_tokens, usage: normalizeUsage({ input_tokens: 0, output_tokens: 0 }),
        cost_usd: 0, cost_unknown_usd: unknown, latency_ms: Date.now() - started, error_type: errorType,
      });
      throw e;
    }
    let usage: NormalizedUsage;
    let cost: number;
    try {
      usage = normalizeUsage(msg.usage);
      cost = costUsd(params.model, usage);
      if (!Number.isFinite(cost) || cost < 0) throw new Error(`cost is ${cost}`);
    } catch (e) {
      // Answered, but the usage cannot be read: the call may have been billed up to its bound.
      await span.modelCall({
        request_model: params.model, response_model: msg.model, response_id: msg.id, max_tokens: sent.max_tokens,
        usage: normalizeUsage({ input_tokens: 0, output_tokens: 0 }), cost_usd: 0, cost_unknown_usd: plan.bound_usd,
        latency_ms: Date.now() - started, error_type: "UsageUnreadable",
      });
      throw new Error(`model answered without usable usage: ${(e as Error).message}`);
    }
    budget.noteAnswered(span.entity, usage.input_tokens, bytes);
    // Charged before it is written, so a recorder failure cannot lose a known cost.
    await span.modelCall({
      request_model: params.model, response_model: msg.model, response_id: msg.id, stop_reason: msg.stop_reason ?? null,
      max_tokens: sent.max_tokens, usage, cost_usd: cost, latency_ms: Date.now() - started,
    });
    return msg;
  }
}
