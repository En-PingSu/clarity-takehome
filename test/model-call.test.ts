/**
 * The model-call path's spend rules (src/obs/model.ts, src/obs/budget.ts): every call's cost bound
 * must fit in what is left of the run's cap (the output allowance is lowered to fit, or the call is
 * not sent), a call that may have been billed without an answer keeps its bound as unknown spend,
 * and only answers that are not billed are retried.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { BudgetExceeded, MIN_OUTPUT_TOKENS } from "../src/obs/budget.js";
import { callModel, requestBytes, type MessagesClient } from "../src/obs/model.js";
import { costUsd, normalizeUsage } from "../src/obs/pricing.js";
import { MemorySink, Recorder, type Sink } from "../src/obs/recorder.js";
import type { ObsEvent } from "../src/obs/events.js";

const MODEL = "claude-sonnet-5-5";
/** The body the Anthropic API sends with an error: the SDK reads its type into APIError.type. */
const providerBody = (type: string) => ({ type: "error", error: { type, message: "x" } });

async function span(maxUsd: number, sinks: Sink[] = [new MemorySink()]) {
  const run = await new Recorder({ sinks }).startRun({
    system: "B", prototype: "test", mode: "live", trigger: "http", as_of: "2026-11-30", git_sha: "t", prompt_version: "t", data_version: "t", model: MODEL,
    budget: { max_usd: maxUsd },
  });
  return run.entity("deal:D-002", []);
}

const params = (text = "Review deal D-002.", max_tokens = 16_000): Anthropic.MessageCreateParamsNonStreaming => ({
  model: MODEL, max_tokens, system: "You review deals.", messages: [{ role: "user", content: text }],
});

/** A model that uses every output token it is allowed and is billed for one input token per request byte. */
function greedy() {
  const seen: number[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (p) => {
        seen.push(p.max_tokens);
        return { id: "msg", type: "message", role: "assistant", model: p.model, content: [{ type: "text", text: "ok", citations: null }], stop_reason: "max_tokens", stop_sequence: null,
          usage: { input_tokens: requestBytes(p), output_tokens: p.max_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: null, service_tier: null } } as unknown as Anthropic.Message;
      },
    },
  };
  return { client, seen };
}

describe("model calls: the run cap is a ceiling", () => {
  it("lowers the output allowance so the call's estimate fits in what is left, and stays within the cap when the estimate holds", async () => {
    const s = await span(0.5);
    const { client, seen } = greedy();
    let stopped: unknown = null;
    for (let i = 0; i < 10 && !stopped; i++) {
      try { await callModel(client, params(), s); } catch (e) { stopped = e; }
    }
    expect(stopped).toBeInstanceOf(BudgetExceeded);
    expect(seen[0]).toBe(16_000);
    expect(seen.some((m) => m < 16_000)).toBe(true);
    expect(seen.every((m) => m >= MIN_OUTPUT_TOKENS)).toBe(true);
    expect(s.run.stats.cost_usd).toBeLessThanOrEqual(0.5);
    expect(s.run.stats.cost_usd).toBeGreaterThan(0.45);
  });

  it("does not send a call whose smallest allowance would not fit", async () => {
    const s = await span(0.01);
    const { client, seen } = greedy();
    await expect(callModel(client, params(), s)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(seen).toHaveLength(0);
    expect(s.run.stats.model_calls).toBe(0);
  });

  it("bounds a later call by the last call's exact input plus the bytes added since", async () => {
    const s = await span(100);
    const { client } = greedy();
    await callModel(client, params("a"), s);
    const plan = s.run.budget.planModelCall(s.entity, { model: MODEL, request_bytes: requestBytes(params("a")) + 1000, max_tokens: 100, has_tools: false, cache_1h: false });
    expect(plan.input_tokens_bound).toBe(requestBytes(params("a")) + 1000);
  });
});

describe("model calls: billing certainty", () => {
  it("keeps a call sent and never answered as unknown spend, at its bound", async () => {
    const s = await span(0.5);
    const client: MessagesClient = { messages: { create: async () => { throw new Error("socket hang up"); } } };
    await expect(callModel(client, params(), s)).rejects.toThrow(/hang up/);
    expect(s.run.stats.cost_usd).toBe(0);
    expect(s.run.stats.cost_unknown_usd).toBeGreaterThan(0.16);
    expect(s.run.budget.unknown_usd).toBe(s.run.stats.cost_unknown_usd);
  });

  it("charges nothing for a request the API refused with a status (not billed)", async () => {
    const s = await span(0.5);
    const client: MessagesClient = { messages: { create: async () => { throw new Anthropic.APIError(400, providerBody("invalid_request_error"), "bad request", new Headers()); } } };
    await expect(callModel(client, params(), s)).rejects.toThrow();
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });

  it("retries only answers that are not billed, and records one call", async () => {
    const sink = new MemorySink();
    const s = await span(0.5, [sink]);
    const { client: ok } = greedy();
    let n = 0;
    const sleeps: number[] = [];
    const client: MessagesClient = { messages: { create: async (p) => (++n === 1 ? Promise.reject(new Anthropic.APIError(529, providerBody("overloaded_error"), "overloaded", new Headers({ "retry-after": "0" }))) : ok.messages.create(p)) } };
    await callModel(client, params(), s, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(n).toBe(2);
    expect(sleeps).toEqual([0]);
    expect(sink.events.filter((e) => e.event === "model_call")).toHaveLength(1);
    expect(s.run.stats.model_calls).toBe(1);
  });

  it("an answer without usable usage keeps its bound as unknown spend", async () => {
    const s = await span(0.5);
    const client: MessagesClient = { messages: { create: async (p) => ({ id: "m", model: p.model, content: [], stop_reason: "end_turn" }) as unknown as Anthropic.Message } };
    await expect(callModel(client, params(), s)).rejects.toThrow(/usable usage/);
    expect(s.run.stats.cost_unknown_usd).toBeGreaterThan(0);
  });

  it("charges the bound when the client rejects with a value that is not an Error (null, a string)", async () => {
    for (const value of [null, undefined, "boom", 42]) {
      const s = await span(0.5);
      const client: MessagesClient = { messages: { create: () => Promise.reject(value) } };
      await expect(callModel(client, params(), s)).rejects.toBe(value);
      expect(s.run.stats.model_calls, String(value)).toBe(1);
      expect(s.run.stats.cost_unknown_usd, String(value)).toBeGreaterThan(0.16);
    }
  });

  it("charges the bound for a 5xx other than 529, without retrying: a gateway 5xx can follow inference", async () => {
    for (const status of [500, 502, 503, 504]) {
      const s = await span(0.5);
      let n = 0;
      const client: MessagesClient = { messages: { create: async () => { n++; throw new Anthropic.APIError(status, { type: "error" }, "upstream", new Headers()); } } };
      await expect(callModel(client, params(), s, { sleep: async () => {} })).rejects.toThrow();
      expect(n, String(status)).toBe(1);
      expect(s.run.stats.cost_unknown_usd, String(status)).toBeGreaterThan(0.16);
    }
    // 429 and 529 are refused before inference: retried, and never charged.
    const s = await span(0.5);
    const client: MessagesClient = { messages: { create: async () => { throw new Anthropic.APIError(429, providerBody("rate_limit_error"), "rate limited", new Headers({ "retry-after": "0" })); } } };
    await expect(callModel(client, params(), s, { sleep: async () => {} })).rejects.toThrow();
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });

  it("refuses malformed usage: a negative, fractional or missing count, or cache subtotals that do not add up", async () => {
    const bad = [
      { input_tokens: -1, output_tokens: 1 },
      { input_tokens: 10, output_tokens: 1.5 },
      { input_tokens: 10 },
      { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: -5 },
      { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 0 } },
    ];
    for (const usage of bad) {
      const s = await span(0.5);
      const client: MessagesClient = { messages: { create: async (p) => ({ id: "m", model: p.model, content: [], stop_reason: "end_turn", usage }) as unknown as Anthropic.Message } };
      await expect(callModel(client, params(), s), JSON.stringify(usage)).rejects.toThrow(/usable usage/);
      expect(s.run.stats.cost_usd).toBe(0);
      expect(s.run.stats.cost_unknown_usd, JSON.stringify(usage)).toBeGreaterThan(0.16);
    }
    expect(normalizeUsage({ input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } }).cache_write_1h_input_tokens).toBe(20);
    expect(normalizeUsage({ input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: null, cache_read_input_tokens: null }).input_tokens).toBe(10);
  });

  it("skips the charge only with the provider's own refusal: a 408, or a 4xx without the provider's error type, is charged and not retried", async () => {
    const cases: [number, object][] = [
      [408, providerBody("timeout_error")], // a request timeout: the model may have run
      [429, { type: "error" }], // a gateway's own 429, without the provider's error type
      [400, { type: "error" }],
      [429, providerBody("invalid_request_error")], // a type that does not match the status
    ];
    for (const [status, body] of cases) {
      const s = await span(0.5);
      let n = 0;
      const client: MessagesClient = { messages: { create: async () => { n++; throw new Anthropic.APIError(status, body, "x", new Headers({ "retry-after": "0" })); } } };
      await expect(callModel(client, params(), s, { sleep: async () => {} })).rejects.toThrow();
      expect(n, `${status} ${JSON.stringify(body)}`).toBe(1);
      expect(s.run.stats.cost_unknown_usd, `${status} ${JSON.stringify(body)}`).toBeGreaterThan(0.16);
    }
  });

  it("charges the bound when the client resolves with null or a reply without metadata", async () => {
    for (const reply of [null, undefined, 42, {}]) {
      const s = await span(0.5);
      const client: MessagesClient = { messages: { create: async () => reply as unknown as Anthropic.Message } };
      await expect(callModel(client, params(), s), String(reply)).rejects.toThrow(/usable usage/);
      expect(s.run.stats.model_calls, String(reply)).toBe(1);
      expect(s.run.stats.cost_unknown_usd, String(reply)).toBeGreaterThan(0.16);
    }
  });

  it("refuses a cache_creation detail that is not an object", () => {
    for (const cc of ["5", 5, ["x"], true]) {
      expect(() => normalizeUsage({ input_tokens: 10, output_tokens: 1, cache_creation: cc } as never), JSON.stringify(cc)).toThrow(/cache_creation/);
    }
  });

  it("a recorder failure after an answer keeps the known cost, charged once", async () => {
    const failing: Sink = { write: (e: ObsEvent) => { if (e.event === "model_call") throw new Error("sink down"); }, flush: async () => {} };
    const s = await span(0.5, [failing]);
    const { client } = greedy();
    await expect(callModel(client, params("x", 100), s)).rejects.toThrow(/sink down/);
    const expected = costUsd(MODEL, normalizeUsage({ input_tokens: requestBytes(params("x", 100)), output_tokens: 100 }));
    expect(s.run.stats.cost_usd).toBeCloseTo(expected, 12);
    expect(s.run.stats.model_calls).toBe(1);
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });
});

/**
 * The reflection builder's call (scripts/memo/reflection-call.ts) with fake clients. Oracle: the
 * Anthropic API's error contract, as for callModel above: only a status with the provider's own
 * error type for it (rate_limit_error 429, overloaded_error 529) is an unbilled pre-inference
 * refusal, retried up to three attempts. A 5xx or a bare status (a gateway's own reply) may have been
 * billed: not retried, and its estimate is kept as unknown spend, which the build settles as spent.
 */
describe("the reflection builder shares the billing rules (scripts/memo/build-reflections.ts)", () => {
  const typed = (status: number, type: string) => new Anthropic.APIError(status, { type: "error", error: { type, message: "x" } }, "x", new Headers());
  const schema = { type: "object" as const, properties: { pairs: { type: "array" } } };
  const answer = { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "t", name: "emit", input: { pairs: [] } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
  const builder = async (create: () => Promise<Anthropic.Message>, opts: { maxUsd?: number; rawDir?: string } = {}) => {
    const { newBuildSpend, reflectionCaller } = await import("../scripts/memo/reflection-call.js");
    const spend = newBuildSpend();
    let sent = 0;
    const call = reflectionCaller({ client: { messages: { create: () => { sent++; return create(); } } }, model: "claude-haiku-5-5", maxTokens: 16_000, maxUsd: opts.maxUsd ?? 1, spend, rawDir: opts.rawDir ?? null, sleep: async () => {} });
    return { spend, call: () => call("direct", "system", schema, "user", "ISS-01"), sent: () => sent };
  };

  it("keeps the estimate as unknown spend for a 5xx and a bare-status gateway error, without retrying", async () => {
    for (const [label, err] of [
      ["5xx", () => new Anthropic.APIError(502, undefined, "bad gateway", new Headers())],
      ["bare-status 429", () => new Anthropic.APIError(429, undefined, "too many", new Headers())],
      ["bare-status 529", () => new Anthropic.APIError(529, undefined, "overloaded", new Headers())],
      ["plain error with a status", () => Object.assign(new Error("gateway"), { status: 429 })],
      ["null rejection", () => null],
    ] as [string, () => unknown][]) {
      const b = await builder(async () => { throw err(); });
      await expect(b.call(), label).rejects.not.toBeUndefined();
      expect(b.sent(), label).toBe(1);
      expect(b.spend.unknown, label).toBeGreaterThan(0);
      expect(b.spend.usd, label).toBe(0);
      expect(b.spend.reserved, label).toBe(0);
    }
  });

  it("retries the provider's typed 429 and 529 at most three attempts, charging nothing for them", async () => {
    for (const [status, type] of [[429, "rate_limit_error"], [529, "overloaded_error"]] as const) {
      const refused = await builder(async () => { throw typed(status, type); });
      await expect(refused.call(), type).rejects.toBeInstanceOf(Anthropic.APIError);
      expect(refused.sent(), type).toBe(3);
      expect(refused.spend.unknown, type).toBe(0);
      let n = 0;
      const thenOk = await builder(async () => { if (++n === 1) throw typed(status, type); return answer; });
      expect(await thenOk.call(), type).toEqual({ pairs: [] });
      expect(thenOk.sent(), type).toBe(2);
      expect(thenOk.spend.unknown, type).toBe(0);
      expect(thenOk.spend.usd, type).toBeCloseTo(costUsd("claude-haiku-5-5", normalizeUsage({ input_tokens: 1000, output_tokens: 100 })), 12);
    }
  });

  it("counts unknown spend against --max-usd, so a call that may have been billed is not reused as headroom", async () => {
    // Size --max-usd from the first call's estimate: room for two calls only if unknown spend is ignored.
    const probe = await builder(async () => { throw new Anthropic.APIError(502, undefined, "bad gateway", new Headers()); });
    await expect(probe.call()).rejects.toBeDefined();
    const estimate = probe.spend.unknown;
    expect(estimate).toBeGreaterThan(0);
    const b = await builder(async () => { throw new Anthropic.APIError(502, undefined, "bad gateway", new Headers()); }, { maxUsd: estimate * 1.5 });
    await expect(b.call()).rejects.toBeInstanceOf(Anthropic.APIError);
    expect(b.sent()).toBe(1);
    await expect(b.call()).rejects.toThrow(/would pass --max-usd/);
    expect(b.sent()).toBe(1); // the second call is never sent
  });

  it("a priced answer whose raw-output write fails keeps its real cost and adds no unknown spend", async () => {
    const b = await builder(async () => answer, { rawDir: join(tmpdir(), "no-such-dir-for-raw-output", String(process.pid)) });
    await expect(b.call()).rejects.toThrow(/ENOENT/);
    expect(b.spend.usd).toBeCloseTo(costUsd("claude-haiku-5-5", normalizeUsage({ input_tokens: 1000, output_tokens: 100 })), 12);
    expect(b.spend.unknown).toBe(0);
    expect(b.spend.reserved).toBe(0);
  });

  it("an answered call cut off at max_tokens keeps its priced cost and adds no unknown spend", async () => {
    const b = await builder(async () => ({ ...answer, stop_reason: "max_tokens" }) as Anthropic.Message);
    await expect(b.call()).rejects.toThrow(/max_tokens/);
    expect(b.spend.unknown).toBe(0);
    expect(b.spend.usd).toBeGreaterThan(0);
  });
});

describe("model calls: a request cancelled through its signal (the advisory draft check's deadline)", () => {
  const answer = (p: Anthropic.MessageCreateParamsNonStreaming) => ({ id: "msg", type: "message", role: "assistant", model: p.model, content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: null, service_tier: null } }) as unknown as Anthropic.Message;
  const calls = (mem: MemorySink) => mem.events.filter((e) => e.event === "model_call");
  it("is recorded when the signal is aborted, with its bound as unknown spend, even if the client ignores the signal; a later reply is dropped", async () => {
    const mem = new MemorySink();
    const s = await span(1, [mem]);
    let reply!: () => void;
    let seen: AbortSignal | undefined;
    const client: MessagesClient = { messages: { create: (p, o) => { seen = o?.signal; return new Promise((res) => { reply = () => res(answer(p)); }); } } };
    const abort = new AbortController();
    const pending = callModel(client, params("Review deal D-002.", 2000), s, { signal: abort.signal });
    await new Promise((r) => setImmediate(r));
    abort.abort();
    await expect(pending).rejects.toBeInstanceOf(Anthropic.APIUserAbortError);
    expect(seen).toBe(abort.signal);
    expect(calls(mem)).toHaveLength(1);
    expect(calls(mem)[0].attributes["error.type"]).toBe("APIUserAbortError");
    expect(s.run.stats.cost_unknown_usd).toBeGreaterThan(0);
    reply();
    await new Promise((r) => setImmediate(r));
    expect(calls(mem)).toHaveLength(1);
    expect(s.run.stats.cost_usd).toBe(0);
  });
  it("a reply that arrived first is recorded at its cost, however long the record takes", async () => {
    const mem = new MemorySink();
    const abort = new AbortController();
    // The sink aborts the signal while it writes the call's record.
    const slow: Sink = { write: async (e) => { if (e.event === "model_call") abort.abort(); mem.write(e); }, flush: async () => {} };
    const s = await span(1, [slow]);
    const msg = await callModel({ messages: { create: async (p) => answer(p) } }, params(), s, { signal: abort.signal });
    expect(msg.content[0].type).toBe("text");
    expect(calls(mem)[0].attributes["error.type"] ?? null).toBeNull();
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });
  it("a refusal is not retried once the signal is aborted during the wait, and is recorded as not billed", async () => {
    const mem = new MemorySink();
    const s = await span(1, [mem]);
    let sent = 0;
    const client: MessagesClient = { messages: { create: async () => { sent++; throw new Anthropic.APIError(429, providerBody("rate_limit_error"), "rate limited", new Headers({ "retry-after": "5" })); } } };
    const abort = new AbortController();
    const pending = callModel(client, params(), s, { signal: abort.signal, sleep: () => new Promise<void>(() => {}) });
    await new Promise((r) => setImmediate(r));
    abort.abort();
    await expect(pending).rejects.toMatchObject({ status: 429 });
    expect(sent).toBe(1);
    expect(calls(mem)).toHaveLength(1);
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });
});
