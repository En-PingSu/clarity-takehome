/**
 * The one way prototypes call the model: plans the call against the run's caps first (an estimate
 * of its largest cost must fit in what is left of max_usd; the output allowance is lowered to fit, or
 * the call is not sent; the estimate is not a hard bound, so max_usd is a soft threshold, see
 * budget.ts), times the call, records tokens (every usage field), cost and stop reason as
 * a model_call event, and charges the budget. Errors are recorded too, then re-thrown.
 *
 * Billing certainty: an answered call is charged at its usage, once every usage field checks out
 * (normalizeUsage refuses a negative, fractional or missing count, and cache subtotals that do not
 * add up). A call is taken as not billed only when the provider refused it before inference: a
 * status from PRE_INFERENCE_REFUSALS whose body carries the Anthropic API's own error type for it
 * (refusedBeforeInference). Everything else may have been billed and is charged its bound as unknown
 * spend (budget.unknown_usd, run.stats.cost_unknown_usd), which callers settle as spent: a 5xx other
 * than an overloaded 529, a 408, a status without the provider's error type (a gateway's own), a
 * timeout, a dropped connection, any other error or rejection value, a null reply, and an answer
 * without usable usage. The unknown spend is recorded before the error is described, so no error shape skips it.
 *
 * Retries: the client's own retries must be off (maxRetries: 0), because a retried request could be
 * billed twice. Only a pre-inference refusal (rate_limit_error 429, overloaded_error 529) is retried here, up to MAX_ATTEMPTS
 * times, each attempt planned again.
 *
 * Cancellation: an optional signal (the advisory draft check's deadline) is passed to the client, and
 * the reply is raced against it alone (untilAborted): if the signal is aborted before the reply
 * arrives, the call is recorded at that moment as an error (APIUserAbortError), its bound as unknown
 * spend, and a late reply is dropped; a reply that arrived first is recorded as usual, however long the
 * record takes to write. Once the signal is aborted, a refusal is not retried: it is recorded and re-thrown.
 *
 * The groundwork itself makes no model calls; tests use a fake client.
 */
import Anthropic, { APIError } from "@anthropic-ai/sdk";
import { costUsd, normalizeUsage, type NormalizedUsage } from "./pricing.js";
import type { EntityRecorder } from "./recorder.js";

/** The slice of the SDK client this wrapper needs (lets tests pass a fake). The optional signal cancels a request (the advisory draft check's deadline). */
export interface MessagesClient {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<Anthropic.Message> };
}

export const MAX_ATTEMPTS = 3;
/** Refused before inference: retried, never charged. */
const RETRY_STATUSES = new Set([429, 529]);

/**
 * The Anthropic API's own error type for each status that means it refused the request before
 * inference (docs.anthropic.com, errors). A status alone is not evidence: a gateway in between can
 * return a 4xx or 5xx of its own, and a 408 is a timeout after which the model may have run.
 */
const PRE_INFERENCE_REFUSALS: Record<number, string> = {
  400: "invalid_request_error", 401: "authentication_error", 403: "permission_error", 404: "not_found_error",
  413: "request_too_large", 429: "rate_limit_error", 529: "overloaded_error",
};

/** The provider refused before inference, so the call was not billed: its status and its own error type agree. */
export function refusedBeforeInference(e: unknown): boolean {
  try {
    return answeredWithStatus(e) && PRE_INFERENCE_REFUSALS[e.status as number] === e.type;
  } catch {
    return false;
  }
}

/** A pre-inference refusal worth retrying (rate limit, overloaded). */
export const retryableRefusal = (e: unknown): boolean => refusedBeforeInference(e) && RETRY_STATUSES.has((e as APIError).status as number);

/** UTF-8 bytes of what the request sends as prompt: system, tools, tool choice and messages. */
export function requestBytes(params: Anthropic.MessageCreateParamsNonStreaming): number {
  return new TextEncoder().encode(JSON.stringify({ system: params.system ?? null, tools: params.tools ?? null, tool_choice: params.tool_choice ?? null, messages: params.messages })).length;
}

/** An error that came back with an HTTP status. */
const answeredWithStatus = (e: unknown): e is APIError => e instanceof Anthropic.APIError && typeof e.status === "number";

/** A name for any thrown value, never throwing itself (a client can reject with null or a string). */
export function errorTypeOf(e: unknown): string {
  try {
    if (e instanceof Anthropic.APIError) return `${e.constructor.name}${e.status ? `:${e.status}` : ""}`;
    if (e instanceof Error) return e.name || "Error";
    return e === null ? "null" : typeof e;
  } catch {
    return "unknown";
  }
}

function retryDelayMs(e: APIError, attempt: number): number {
  const h = (e.headers as { get?: (k: string) => string | null } | undefined)?.get?.("retry-after");
  const s = h === null || h === undefined ? NaN : Number(h);
  return Number.isFinite(s) && s >= 0 ? Math.min(s, 10) * 1000 : 500 * 2 ** (attempt - 1);
}

/**
 * The promise's outcome, or, if the signal is aborted first, a rejection with the SDK's abort error at
 * that moment: a client (or a wait) that does not honour the signal cannot hold the caller past it.
 * The race is decided once; whatever the promise does later is ignored.
 */
export function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Anthropic.APIUserAbortError());
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

export async function callModel(
  client: MessagesClient,
  params: Anthropic.MessageCreateParamsNonStreaming,
  span: EntityRecorder,
  opts: { sleep?: (ms: number) => Promise<void>; signal?: AbortSignal } = {},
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
      msg = await (opts.signal ? untilAborted(client.messages.create(sent, { signal: opts.signal }), opts.signal) : client.messages.create(sent));
    } catch (e) {
      if (retryableRefusal(e) && attempt < MAX_ATTEMPTS && !opts.signal?.aborted) {
        const wait = sleep(retryDelayMs(e as APIError, attempt));
        await (opts.signal ? untilAborted(wait, opts.signal).catch(() => undefined) : wait);
        if (!opts.signal?.aborted) continue;
      }
      const unknown = refusedBeforeInference(e) ? 0 : plan.bound_usd;
      // Charged before anything else can throw: the recorder charges the budget first.
      const errorType = errorTypeOf(e);
      await span.modelCall({
        request_model: params.model, max_tokens: sent.max_tokens, usage: normalizeUsage({ input_tokens: 0, output_tokens: 0 }),
        cost_usd: 0, cost_unknown_usd: unknown, latency_ms: Date.now() - started, error_type: errorType,
      });
      throw e;
    }
    let usage: NormalizedUsage;
    let cost: number;
    try {
      usage = normalizeUsage((msg as Partial<Anthropic.Message> | null)?.usage as Anthropic.Usage);
      cost = costUsd(params.model, usage);
      if (!Number.isFinite(cost) || cost < 0) throw new Error(`cost is ${cost}`);
    } catch (e) {
      // Answered, but the usage cannot be read: the call may have been billed up to its bound. The
      // reply may be null or carry no metadata, so nothing is read from it unguarded.
      const meta = (msg && typeof msg === "object" ? msg : {}) as Partial<Anthropic.Message>;
      await span.modelCall({
        request_model: params.model, response_model: typeof meta.model === "string" ? meta.model : undefined, response_id: typeof meta.id === "string" ? meta.id : undefined, max_tokens: sent.max_tokens,
        usage: normalizeUsage({ input_tokens: 0, output_tokens: 0 }), cost_usd: 0, cost_unknown_usd: plan.bound_usd,
        latency_ms: Date.now() - started, error_type: "UsageUnreadable",
      });
      throw new Error(`model answered without usable usage: ${String((e as Error)?.message ?? e)}`);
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
