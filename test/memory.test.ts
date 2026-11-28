import { describe, expect, it } from "vitest";
import { MemoryStore } from "../src/memory/store.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { MemorySink, Recorder } from "../src/obs/recorder.js";
import { world } from "./helpers.js";

describe("per-deal memory", () => {
  it("refuses to mark email-sourced facts verified", () => {
    const d = world.deals().find((x) => world.messagesOf(`deal:${x.deal_id}`).some((m) => m.direction === "inbound"))!;
    const m = world.messagesOf(`deal:${d.deal_id}`).find((x) => x.direction === "inbound")!;
    const s = new MemoryStore("t");
    expect(s.remember(world, { entity: `deal:${d.deal_id}`, key: "claim", value: "waived", source_id: `msg:${m.msg_id}`, as_of: "x", verified: true }).verified).toBe(false);
    expect(s.remember(world, { entity: `deal:${d.deal_id}`, key: "stage", value: d.stage, source_id: `deal:${d.deal_id}`, as_of: "x", verified: true }).verified).toBe(true);
  });
  it("keeps each deal's facts apart: recall for one deal never returns another deal's facts", async () => {
    const [d1, d2] = world.deals();
    const s = new MemoryStore("t");
    s.remember(world, { entity: `deal:${d1.deal_id}`, key: "stage", value: d1.stage, source_id: `deal:${d1.deal_id}`, as_of: "x" });
    s.remember(world, { entity: `deal:${d2.deal_id}`, key: "stage", value: d2.stage, source_id: `deal:${d2.deal_id}`, as_of: "x" });
    expect(s.facts(`deal:${d1.deal_id}`).map((f) => f.entity)).toEqual([`deal:${d1.deal_id}`]);
    const seen: string[] = [];
    const p: Prototype = { id: "mem2", system: "mem", task: "ts", model: "none", prompt_version: "t", tools: ["remember", "recall"], memory: true,
      review: async (c) => {
        seen.push((await c.tool("recall", {})).content);
        await c.tool("remember", { key: "stage", value: "x", source_id: c.entity });
      } };
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [new MemorySink()] }), entities: [`deal:${d1.deal_id}`, `deal:${d2.deal_id}`], git_sha: "t" });
    expect(seen).toEqual(["(no facts)", "(no facts)"]); // deal 2 does not see deal 1's fact in the same run
  });
  it("resets every run and records the snapshot hash in the run header", async () => {
    const seen: number[] = [];
    const p: Prototype = { id: "mem", system: "mem", task: "ts", model: "none", prompt_version: "t", tools: ["remember", "recall"], memory: true,
      review: async (c) => {
        seen.push((await c.tool("recall", {})).content === "(no facts)" ? 0 : 1);
        await c.tool("remember", { key: "k", value: "v", source_id: c.entity });
      } };
    const ent = [`deal:${world.deals()[0].deal_id}`];
    const sinks = [new MemorySink(), new MemorySink()];
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [sinks[0]] }), entities: ent, git_sha: "t", repeat: 1 });
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [sinks[1]] }), entities: ent, git_sha: "t", repeat: 2 });
    expect(seen).toEqual([0, 0]); // repeat 2 does not see repeat 1's memory
    const h = sinks.map((s) => s.events[0].attributes["clarity.memory.snapshot_sha256"]);
    expect(h[0]).toBe(h[1]);
    expect(String(h[0])).toMatch(/^[0-9a-f]{64}$/);
  });
});
