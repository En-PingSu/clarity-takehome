import { describe, expect, it } from "vitest";
import { costUsd, normalizeUsage } from "../src/obs/pricing.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { MemorySink, Recorder } from "../src/obs/recorder.js";
import { A } from "../src/obs/events.js";
import { world } from "./helpers.js";

describe("model calls: tokens, cost, caps (no real API calls)", () => {
  it("prices the research example (Sonnet 5.5, ~ $0.11 per deal run)", () => {
    const u = normalizeUsage({ input_tokens: 15_000, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 35_000, output_tokens: 5_000 });
    expect(u.input_tokens).toBe(60_000); // OTel convention: includes cache reads and writes
    expect(costUsd("claude-sonnet-5-5", u)).toBeCloseTo(0.1085, 6);
  });
  it("logs every usage field and charges the run budget via a fake client", async () => {
    const fake = { messages: { create: async (p: { model: string }) => ({ id: "msg_1", model: p.model, stop_reason: "end_turn", content: [], usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } }) } };
    const mem = new MemorySink();
    const p: Prototype = { id: "m", system: "m", task: "ts", model: "claude-haiku-5-5", prompt_version: "t", tools: [], budget: { max_usd: 1 },
      review: async (c) => { await c.model({ model: "claude-haiku-5-5", max_tokens: 100, messages: [{ role: "user", content: "x" }] }); } };
    const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities: [`deal:${world.deals()[0].deal_id}`], git_sha: "t", client: fake as never });
    const mc = mem.events.find((e) => e.event === "model_call")!;
    expect(mc.attributes[A.inputTokens]).toBe(1500);
    expect(mc.attributes[A.cacheRead]).toBe(500);
    expect(mc.attributes[A.finishReasons]).toEqual(["end_turn"]);
    expect(mc.attributes[A.costUsd]).toBeCloseTo((1000 * 0.1 + 500 * 0.01 + 200 * 0.5) / 1e6, 9);
    expect(run.budget.model_calls).toBe(1);
  });
  it("spend cap stops the run before the next call", async () => {
    const fake = { messages: { create: async (p: { model: string }) => ({ id: "x", model: p.model, stop_reason: "end_turn", content: [], usage: { input_tokens: 2_000_000, output_tokens: 0 } }) } };
    const mem = new MemorySink();
    const p: Prototype = { id: "m", system: "m", task: "ts", model: "claude-opus-5-5", prompt_version: "t", tools: [], budget: { max_usd: 1 },
      review: async (c) => { for (let i = 0; i < 3; i++) await c.model({ model: "claude-opus-5-5", max_tokens: 10, messages: [{ role: "user", content: "x" }] }); } };
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities: [`deal:${world.deals()[0].deal_id}`], git_sha: "t", client: fake as never });
    expect(mem.events.filter((e) => e.event === "model_call")).toHaveLength(1); // $8 spent, cap $1
    expect(mem.events.find((e) => e.event === "run.aborted")?.attributes["clarity.abort.cap"]).toBe("max_usd");
  });
});
