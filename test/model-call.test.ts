/**
 * The model-call path's spend rules (src/obs/model.ts, src/obs/budget.ts): every call's cost bound
 * must fit in what is left of the run's cap (the output allowance is lowered to fit, or the call is
 * not sent), a call that may have been billed without an answer keeps its bound as unknown spend,
 * and only answers that are not billed are retried.
 */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { BudgetExceeded, MIN_OUTPUT_TOKENS } from "../src/obs/budget.js";
import { callModel, requestBytes, type MessagesClient } from "../src/obs/model.js";
import { costUsd, normalizeUsage } from "../src/obs/pricing.js";
import { MemorySink, Recorder, type Sink } from "../src/obs/recorder.js";
import type { ObsEvent } from "../src/obs/events.js";

const MODEL = "claude-sonnet-5-5";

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
    const client: MessagesClient = { messages: { create: async () => { throw new Anthropic.APIError(400, { type: "error" }, "bad request", new Headers()); } } };
    await expect(callModel(client, params(), s)).rejects.toThrow();
    expect(s.run.stats.cost_unknown_usd).toBe(0);
  });

  it("retries only answers that are not billed, and records one call", async () => {
    const sink = new MemorySink();
    const s = await span(0.5, [sink]);
    const { client: ok } = greedy();
    let n = 0;
    const sleeps: number[] = [];
    const client: MessagesClient = { messages: { create: async (p) => (++n === 1 ? Promise.reject(new Anthropic.APIError(529, { type: "error" }, "overloaded", new Headers({ "retry-after": "0" }))) : ok.messages.create(p)) } };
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
    const client: MessagesClient = { messages: { create: async () => { throw new Anthropic.APIError(429, { type: "error" }, "rate limited", new Headers({ "retry-after": "0" })); } } };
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
