/**
 * Model prices in USD per million tokens (Anthropic first-party API, as of 2026-11).
 * Source: platform.claude.com pricing page, as summarized in research section 3.1 (K1)
 * and the Claude API reference. Cache writes cost 1.25x base input (5-minute TTL)
 * or 2x (1-hour TTL).
 * Assumption: the Haiku 5.5 cache-read rate is not in our sources; 0.1x base input is used.
 */

export interface ModelPrice {
  input: number;
  output: number;
  cache_read: number;
  /** Prompts above this many input tokens use the long-context rates. */
  long_context?: { threshold: number; input: number; output: number; cache_read: number };
}

export const PRICING_AS_OF = "2026-11";

export const PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-5": { input: 4, output: 20, cache_read: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cache_read: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cache_read: 0.01, long_context: { threshold: 100_000, input: 0.5, output: 2.5, cache_read: 0.05 } },
  "claude-fable-5-2": { input: 8, output: 40, cache_read: 0.2 },
  /** Scripted stand-in used to build and test a prototype without an API key (B-mock). Costs nothing. */
  "mock-scripted": { input: 0, output: 0, cache_read: 0 },
  // Scripted stand-ins used when no API key is available (prototype C --mock). They cost nothing.
  "mock-claude-opus-5-5": { input: 0, output: 0, cache_read: 0 },
  "mock-claude-haiku-5-5": { input: 0, output: 0, cache_read: 0 },
};

/** Subset of the Messages API `usage` object. */
export interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}

export interface NormalizedUsage {
  /** OTel gen_ai.usage.input_tokens: uncached + cache writes + cache reads. */
  input_tokens: number;
  uncached_input_tokens: number;
  cache_write_input_tokens: number;
  cache_write_1h_input_tokens: number;
  cache_read_input_tokens: number;
  output_tokens: number;
}

const count = (v: unknown, what: string, optional: boolean): number => {
  if (optional && (v === undefined || v === null)) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`usage ${what} is ${JSON.stringify(v)}, not a token count`);
  return v;
};

/**
 * Checks every usage field, then normalizes. Throws when a count is missing, negative or not an
 * integer, or when the cache-write subtotals (5-minute and 1-hour) do not add up to the cache-write
 * total, so a malformed answer is never priced as if it were real.
 */
export function normalizeUsage(u: ApiUsage): NormalizedUsage {
  if (!u || typeof u !== "object") throw new Error(`usage is ${JSON.stringify(u)}`);
  const uncached = count(u.input_tokens, "input_tokens", false);
  const out = count(u.output_tokens, "output_tokens", false);
  const write = count(u.cache_creation_input_tokens, "cache_creation_input_tokens", true);
  const read = count(u.cache_read_input_tokens, "cache_read_input_tokens", true);
  const cc = u.cache_creation as { ephemeral_5m_input_tokens?: unknown; ephemeral_1h_input_tokens?: unknown } | null | undefined;
  if (cc !== null && cc !== undefined && (typeof cc !== "object" || Array.isArray(cc))) throw new Error(`usage cache_creation is ${JSON.stringify(cc)}, not an object`);
  const w1h = cc ? count(cc.ephemeral_1h_input_tokens, "cache_creation.ephemeral_1h_input_tokens", true) : 0;
  const w5m = cc ? count(cc.ephemeral_5m_input_tokens, "cache_creation.ephemeral_5m_input_tokens", true) : 0;
  if (cc && w5m + w1h !== write) throw new Error(`usage cache_creation subtotals (${w5m} + ${w1h}) do not add up to cache_creation_input_tokens (${write})`);
  return {
    input_tokens: uncached + write + read,
    uncached_input_tokens: uncached,
    cache_write_input_tokens: write,
    cache_write_1h_input_tokens: w1h,
    cache_read_input_tokens: read,
    output_tokens: out,
  };
}

export function costUsd(model: string, usage: NormalizedUsage): number {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for model ${model}; add it to src/obs/pricing.ts`);
  const long = p.long_context && usage.input_tokens > p.long_context.threshold ? p.long_context : null;
  const input = long?.input ?? p.input;
  const output = long?.output ?? p.output;
  const read = long?.cache_read ?? p.cache_read;
  const w5m = usage.cache_write_input_tokens - usage.cache_write_1h_input_tokens;
  const usd =
    usage.uncached_input_tokens * input +
    w5m * input * 1.25 +
    usage.cache_write_1h_input_tokens * input * 2 +
    usage.cache_read_input_tokens * read +
    usage.output_tokens * output;
  return usd / 1_000_000;
}
