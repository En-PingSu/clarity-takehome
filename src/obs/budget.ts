/**
 * Per-run caps (OWASP LLM10 "unbounded consumption"): spend, model turns and tool
 * calls. Hitting any cap throws `BudgetExceeded`; the run then ends with status
 * `budget_stop` and a `run.aborted` event naming the cap (see RunRecorder.abort).
 * Plus a daily counter for live runs and a monthly spend check, both over D1.
 *
 * The turn and tool-call caps are exact counts. The spend cap is a soft application threshold:
 * planModelCall stops a call whose estimated cost does not fit, but the estimate is not a bound
 * (a changed prompt, tool list or model, or an output schema, is not covered by the previous
 * call's count), and calls in flight at once each plan against the same remaining allowance. A run
 * can therefore pass max_usd by about one call. The hard stop is the provider's spend limit on the
 * key (the Anthropic Console workspace limit, docs/deploy.md step 1.4).
 */
import type { Db } from "./db.js";
import { PRICES } from "./pricing.js";

/** The smallest output allowance a call is sent with when its bound is lowered to fit the run's cap. */
export const MIN_OUTPUT_TOKENS = 1024;
/** Tokens the API adds for tool use, which the request's bytes do not show (a first call only; later calls start from an exact count). */
export const TOOL_PROMPT_TOKENS = 1_000;

/** What a call may be sent with: its output allowance, and the bound on its cost. */
export interface CallPlan {
  max_tokens: number;
  bound_usd: number;
  input_tokens_bound: number;
}

/** The request facts a bound is computed from. */
export interface CallRequest {
  model: string;
  /** UTF-8 bytes of the request's system prompt, tools and messages, as JSON. */
  request_bytes: number;
  max_tokens: number;
  /** The request has tools (the API then adds its tool-use prompt). */
  has_tools: boolean;
  /** Some cache breakpoint asks for the 1-hour TTL (cache writes then cost 2x input, not 1.25x). */
  cache_1h: boolean;
}

export interface BudgetLimits {
  /** Soft threshold on model spend for the whole run, USD: can be passed by about one call (see the file comment). */
  max_usd?: number;
  /** Cap on model calls (turns) for the whole run, an exact count. */
  max_model_calls?: number;
  /** Cap on tool calls for the whole run (allowed or denied), an exact count. */
  max_tool_calls?: number;
  /** Per-entity ceiling on model turns (one deal or message). */
  max_turns_per_entity?: number;
}

export const DEFAULT_LIMITS: Required<BudgetLimits> = {
  max_usd: 5,
  max_model_calls: 400,
  max_tool_calls: 2_000,
  max_turns_per_entity: 12,
};

export class BudgetExceeded extends Error {
  constructor(readonly cap: keyof BudgetLimits, readonly limit: number, readonly value: number) {
    super(`budget cap ${cap} reached: ${value} >= ${limit}`);
    this.name = "BudgetExceeded";
  }
}

export class BudgetGuard {
  readonly limits: Required<BudgetLimits>;
  spent_usd = 0;
  /** Bounds of calls that were sent but never answered: they may have been billed, so they count against the cap. */
  unknown_usd = 0;
  model_calls = 0;
  tool_calls = 0;
  private turns = new Map<string, number>();
  /** Per entity: the last answered call's exact input tokens and its request's bytes. */
  private last = new Map<string, { input_tokens: number; bytes: number }>();

  constructor(limits: BudgetLimits) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** Call before every model request. Throws if the next call would break a cap. */
  beforeModelCall(entity: string): void {
    const committed = this.spent_usd + this.unknown_usd;
    if (committed >= this.limits.max_usd) throw new BudgetExceeded("max_usd", this.limits.max_usd, committed);
    if (this.model_calls >= this.limits.max_model_calls) throw new BudgetExceeded("max_model_calls", this.limits.max_model_calls, this.model_calls);
    const t = this.turns.get(entity) ?? 0;
    if (t >= this.limits.max_turns_per_entity) throw new BudgetExceeded("max_turns_per_entity", this.limits.max_turns_per_entity, t);
  }

  /**
   * Plans one call so that its estimated cost fits in what is left of max_usd. The estimate is not a
   * hard bound (see the file comment), so a call can still overshoot. The input is estimated from the entity's
   * last answered call (its exact input tokens, plus one token per byte the request has grown since),
   * or for a first call by one token per request byte plus the API's tool-use prompt; it is priced at
   * the cache-write rate, the dearest input rate. The output is bounded by the allowance. If the bound
   * does not fit in what is left, the allowance is lowered to fit; below MIN_OUTPUT_TOKENS (or the
   * call's own smaller allowance), the call is not sent and BudgetExceeded is thrown.
   */
  planModelCall(entity: string, req: CallRequest): CallPlan {
    this.beforeModelCall(entity);
    const p = PRICES[req.model];
    if (!p) throw new Error(`no price for model ${req.model}; add it to src/obs/pricing.ts`);
    const last = this.last.get(entity);
    const inTok = last && req.request_bytes >= last.bytes
      ? last.input_tokens + (req.request_bytes - last.bytes)
      : req.request_bytes + (req.has_tools ? TOOL_PROMPT_TOKENS : 0);
    const long = p.long_context && inTok > p.long_context.threshold ? p.long_context : null;
    const inRate = ((long?.input ?? p.input) * (req.cache_1h ? 2 : 1.25)) / 1e6;
    const outRate = (long?.output ?? p.output) / 1e6;
    const inCost = inTok * inRate;
    const left = this.limits.max_usd - this.spent_usd - this.unknown_usd - inCost;
    const maxOut = outRate > 0 ? Math.min(req.max_tokens, Math.floor(left / outRate)) : left >= 0 ? req.max_tokens : -1;
    const floor = Math.min(req.max_tokens, MIN_OUTPUT_TOKENS);
    if (maxOut < floor) {
      throw new BudgetExceeded("max_usd", this.limits.max_usd, Math.round((this.spent_usd + this.unknown_usd + inCost + floor * outRate) * 1e6) / 1e6);
    }
    return { max_tokens: maxOut, bound_usd: inCost + maxOut * outRate, input_tokens_bound: inTok };
  }

  /** After an answered call: its exact input tokens, the start of the next call's bound. */
  noteAnswered(entity: string, inputTokens: number, requestBytes: number): void {
    this.last.set(entity, { input_tokens: inputTokens, bytes: requestBytes });
  }

  /** A call sent but not answered: its bound counts against the cap, since it may have been billed. */
  chargeUnknown(usd: number): void {
    this.unknown_usd += usd;
  }

  /** Model turns this entity has used so far (for a caller that reserves its own calls against the per-entity cap). */
  turnsOf(entity: string): number {
    return this.turns.get(entity) ?? 0;
  }

  afterModelCall(entity: string, costUsd: number): void {
    this.model_calls++;
    this.spent_usd += costUsd;
    this.turns.set(entity, (this.turns.get(entity) ?? 0) + 1);
  }

  /** Call before every tool call, including ones that will be denied. */
  beforeToolCall(): void {
    if (this.tool_calls >= this.limits.max_tool_calls) throw new BudgetExceeded("max_tool_calls", this.limits.max_tool_calls, this.tool_calls);
    this.tool_calls++;
  }
}

export function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Atomically take one unit of a daily counter (e.g. live runs). Returns the new
 * count, or null when the limit is already reached.
 */
export async function tryConsumeDaily(db: Db, name: string, limit: number, day = utcDay()): Promise<number | null> {
  await db.prepare("INSERT INTO daily_counters (day, name, count) VALUES (?, ?, 0) ON CONFLICT(day, name) DO NOTHING").bind(day, name).run();
  const row = await db
    .prepare("UPDATE daily_counters SET count = count + 1 WHERE day = ? AND name = ? AND count < ? RETURNING count")
    .bind(day, name, limit)
    .first<{ count: number }>();
  return row ? row.count : null;
}

export async function dailyCount(db: Db, name: string, day = utcDay()): Promise<number> {
  const r = await db.prepare("SELECT count FROM daily_counters WHERE day = ? AND name = ?").bind(day, name).first<{ count: number }>();
  return r?.count ?? 0;
}

/** Model spend since an ISO timestamp (e.g. start of month), from logged model calls. */
export async function spendSince(db: Db, sinceIso: string): Promise<number> {
  const r = await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM model_calls WHERE ts >= ?").bind(sinceIso).first<{ usd: number }>();
  return r?.usd ?? 0;
}
