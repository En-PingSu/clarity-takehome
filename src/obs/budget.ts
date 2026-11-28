/**
 * Per-run caps (OWASP LLM10 "unbounded consumption"): spend, model turns and tool
 * calls. Hitting any cap throws `BudgetExceeded`; the run then ends with status
 * `budget_stop` and a `run.aborted` event naming the cap (see RunRecorder.abort).
 * Plus a daily counter for live runs and a monthly spend check, both over D1.
 */
import type { Db } from "./db.js";

export interface BudgetLimits {
  /** Hard ceiling on model spend for the whole run, USD. */
  max_usd?: number;
  /** Hard ceiling on model calls (turns) for the whole run. */
  max_model_calls?: number;
  /** Hard ceiling on tool calls for the whole run (allowed or denied). */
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
  model_calls = 0;
  tool_calls = 0;
  private turns = new Map<string, number>();

  constructor(limits: BudgetLimits) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** Call before every model request. Throws if the next call would break a cap. */
  beforeModelCall(entity: string): void {
    if (this.spent_usd >= this.limits.max_usd) throw new BudgetExceeded("max_usd", this.limits.max_usd, this.spent_usd);
    if (this.model_calls >= this.limits.max_model_calls) throw new BudgetExceeded("max_model_calls", this.limits.max_model_calls, this.model_calls);
    const t = this.turns.get(entity) ?? 0;
    if (t >= this.limits.max_turns_per_entity) throw new BudgetExceeded("max_turns_per_entity", this.limits.max_turns_per_entity, t);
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
