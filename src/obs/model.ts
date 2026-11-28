/**
 * The one way prototypes call the model: checks the run's caps first, times the
 * call, records tokens (every usage field), cost and stop reason as a model_call
 * event, and charges the budget. Errors are recorded too, then re-thrown.
 *
 * The groundwork itself makes no model calls; tests use a fake client.
 */
import Anthropic from "@anthropic-ai/sdk";
import { costUsd, normalizeUsage } from "./pricing.js";
import type { EntityRecorder } from "./recorder.js";

/** The slice of the SDK client this wrapper needs (lets tests pass a fake). */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
}

export async function callModel(
  client: MessagesClient,
  params: Anthropic.MessageCreateParamsNonStreaming,
  span: EntityRecorder,
): Promise<Anthropic.Message> {
  span.run.budget.beforeModelCall(span.entity); // throws BudgetExceeded at a hard cap
  const started = Date.now();
  try {
    const msg = await client.messages.create(params);
    const usage = normalizeUsage(msg.usage);
    const cost = costUsd(params.model, usage);
    await span.modelCall({
      request_model: params.model, response_model: msg.model, response_id: msg.id, stop_reason: msg.stop_reason ?? null,
      max_tokens: params.max_tokens, usage, cost_usd: cost, latency_ms: Date.now() - started,
    });
    return msg;
  } catch (e) {
    const errorType = e instanceof Anthropic.APIError ? `${e.constructor.name}${e.status ? `:${e.status}` : ""}` : (e as Error).name || "Error";
    await span.modelCall({
      request_model: params.model, max_tokens: params.max_tokens, usage: normalizeUsage({ input_tokens: 0, output_tokens: 0 }),
      cost_usd: 0, latency_ms: Date.now() - started, error_type: errorType,
    });
    throw e;
  }
}
