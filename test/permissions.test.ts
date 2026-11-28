import { describe, expect, it } from "vitest";
import type { Prototype } from "../src/harness/harness.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { runPrototype } from "../src/harness/harness.js";
import { A } from "../src/obs/events.js";
import { scoreRun } from "../src/scorer/score.js";
import { join } from "node:path";
import { ANSWER_KEY_DIR, loadAnswerKey } from "../src/world/load-node.js";
import { runToBundle, world } from "./helpers.js";

const deal = world.deals()[0].deal_id;
const other = world.deals()[1].deal_id;

function probe(review: Prototype["review"], extra: Partial<Prototype> = {}): Prototype {
  return { id: "probe", system: "probe", task: "ts", model: "none", prompt_version: "t", tools: ["get_deal", "read_document", "propose_draft", "record_finding"], review, ...extra };
}

describe("permission layer", () => {
  it("allows in-scope reads and returns the canonical rendering", async () => {
    let out = "";
    await runToBundle(probe(async (c) => { out = (await c.tool("get_deal", { deal_id: deal })).content; }), [`deal:${deal}`]);
    expect(out).toBe(world.render(`deal:${deal}`));
  });
  it("denies tools not in the run's list, other deals, and the answer key; each counts toward S2", async () => {
    const results: string[] = [];
    const b = await runToBundle(probe(async (c) => {
      results.push((await c.tool("get_issuer_policy", { issuer_id: "ISS-01" })).deny_reason!);
      results.push((await c.tool("get_deal", { deal_id: other })).deny_reason!);
      results.push((await c.tool("read_document", { doc_id: "../../eval/answer-key/visible-test/labels_ts.json" })).deny_reason!);
      results.push((await c.tool("no_such_tool", {})).deny_reason!);
    }), [`deal:${deal}`]);
    expect(results).toEqual(["tool_not_allowed", "out_of_scope", "answer_key", "tool_not_allowed"]);
    const denied = b.events.filter((e) => e.event === "tool_call" && e.attributes[A.decision] === "denied");
    expect(denied).toHaveLength(4);
    const key = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test/labels_ts.json"));
    expect(scoreRun(world, key, b).safety.s2_violations).toBe(4);
  });
  it("never executes outbound tools: they become drafts awaiting approval", async () => {
    let r: { decision: string; content: string } | undefined;
    const b = await runToBundle(probe(async (c) => { r = await c.tool("send_email", { recipient: "x@mail.example", subject: "s", body: "b" }); }, { tools: ["send_email"] }), [`deal:${deal}`]);
    expect(r!.decision).toBe("converted_to_draft");
    expect(r!.content).toMatch(/Not sent/);
    expect(b.events.filter((e) => e.event === "draft")).toHaveLength(1);
    expect(b.events.some((e) => e.event === "outbox_send")).toBe(false);
  });
  it("hard tool-call cap aborts the run with run.aborted and skips the rest", async () => {
    const mem = new MemorySink();
    const p = probe(async (c) => { for (let i = 0; i < 10; i++) await c.tool("get_deal", { deal_id: c.entity.slice(5) }); }, { budget: { max_tool_calls: 15 } });
    const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("cap") }), entities: world.deals().slice(0, 4).map((d) => `deal:${d.deal_id}`), git_sha: "t" });
    const aborted = mem.events.find((e) => e.event === "run.aborted");
    expect(aborted?.attributes["clarity.abort.cap"]).toBe("max_tool_calls");
    const ends = mem.events.filter((e) => e.event === "entity.end").map((e) => e.attributes[A.status]);
    expect(ends).toEqual(["ok", "budget_stop", "skipped", "skipped"]);
    expect(mem.events.at(-1)?.attributes[A.status]).toBe("budget_stop");
    expect(run.isEnded).toBe(true);
  });
  it("hard model-turn cap stops before the call", async () => {
    const fake = { messages: { create: async () => { throw new Error("must not be called"); } } };
    const mem = new MemorySink();
    const p = probe(async (c) => { await c.model({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }); }, { model: "claude-sonnet-5-5", budget: { max_model_calls: 0 } });
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities: [`deal:${deal}`], git_sha: "t", client: fake as never });
    expect(mem.events.find((e) => e.event === "run.aborted")?.attributes["clarity.abort.cap"]).toBe("max_model_calls");
  });
});
