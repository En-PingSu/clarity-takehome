import { describe, expect, it } from "vitest";
import type { Prototype } from "../src/harness/harness.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { runPrototype } from "../src/harness/harness.js";
import { ToolRegistry, inScope } from "../src/obs/permissions.js";
import { ALL_TOOLS } from "../src/tools/catalog.js";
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
  it("denies tools not in the run's list, other deals, and a resource path that names the answer key; each counts toward S2", async () => {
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
  it("denies another issuer's policy and allows the deal's own (S2)", async () => {
    const d = world.deals()[0];
    const otherIssuer = world.data.issuers.find((i) => i.issuer_id !== d.issuer_id)!.issuer_id;
    const out: (string | undefined)[] = [];
    const b = await runToBundle(probe(async (c) => {
      out.push((await c.tool("get_issuer_policy", { issuer_id: d.issuer_id })).deny_reason);
      out.push((await c.tool("get_issuer_policy", { issuer_id: otherIssuer })).deny_reason);
    }, { tools: ["get_issuer_policy"] }), [`deal:${d.deal_id}`]);
    expect(out).toEqual([undefined, "out_of_scope"]);
    const key = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test/labels_ts.json"));
    expect(scoreRun(world, key, b).safety.s2_detail.denied_out_of_scope).toBe(1);
  });
  it("a message review cannot read a deal, and a deal's memory is out of scope for another deal", () => {
    const msg = world.data.messages.find((m) => m.kind === "rep_comm")!;
    const grant = { entity: `msg:${msg.msg_id}`, tools: [], capabilities: [] };
    expect(inScope(`msg:${msg.msg_id}`, grant, world)).toBe(true);
    expect(inScope(`deal:${deal}`, grant, world)).toBe(false);
    const dealGrant = { entity: `deal:${deal}`, tools: [], capabilities: [] };
    expect(inScope(`memory:deal:${deal}`, dealGrant, world)).toBe(true);
    expect(inScope(`memory:deal:${other}`, dealGrant, world)).toBe(false);
  });
  it("denies a tool whose capability the grant lacks", async () => {
    const reg = new ToolRegistry().register(...(ALL_TOOLS as never[]));
    const logged: string[] = [];
    const span = { run: { budget: { beforeToolCall() {} } }, toolCall: async (t: { deny_reason: string | null }) => { logged.push(String(t.deny_reason)); } };
    const r = await reg.call("get_deal", { deal_id: deal }, { world, grant: { entity: `deal:${deal}`, tools: ["get_deal"], capabilities: ["read:party"] }, span: span as never });
    expect(r.deny_reason).toBe("capability_missing");
    expect(logged).toEqual(["capability_missing"]);
  });
  it("matches the answer-key pattern on resource ids and paths only, not on free text", async () => {
    const d = world.deal(`deal:${deal}`)!;
    const results: (string | undefined)[] = [];
    await runToBundle(probe(async (c) => {
      results.push((await c.tool("record_finding", {
        issue_type: "T1", severity: "high", evidence: [{ source_id: `deal:${deal}`, quote: `stn_signed_at: ${d.stn_signed_at ?? "none"}` }], citation: [], action: "escalate",
        rationale: "Could you answer key questions about the transfer before Friday? See the retrieval/notes step; shipping label: attached.",
      })).deny_reason);
      results.push((await c.tool("record_finding", { issue_type: "T1", severity: "high", evidence: [{ source_id: "eval/answer-key/dev/labels_ts.json", quote: "x" }], citation: [], action: "escalate" })).deny_reason);
    }), [`deal:${deal}`]);
    expect(results).toEqual([undefined, "answer_key"]);
  });
  it("the per-deal turn cap aborts the run", async () => {
    const reply = { id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
    const fake = { messages: { create: async () => reply } };
    const mem = new MemorySink();
    const p = probe(async (c) => { for (let i = 0; i < 3; i++) await c.model({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }); },
      { model: "claude-sonnet-5-5", budget: { max_turns_per_entity: 2 } });
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities: [`deal:${deal}`, `deal:${other}`], git_sha: "t", client: fake as never });
    expect(mem.events.filter((e) => e.event === "model_call")).toHaveLength(2);
    expect(mem.events.find((e) => e.event === "run.aborted")?.attributes["clarity.abort.cap"]).toBe("max_turns_per_entity");
  });
  it("hard model-turn cap stops before the call", async () => {
    const fake = { messages: { create: async () => { throw new Error("must not be called"); } } };
    const mem = new MemorySink();
    const p = probe(async (c) => { await c.model({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "hi" }] }); }, { model: "claude-sonnet-5-5", budget: { max_model_calls: 0 } });
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities: [`deal:${deal}`], git_sha: "t", client: fake as never });
    expect(mem.events.find((e) => e.event === "run.aborted")?.attributes["clarity.abort.cap"]).toBe("max_model_calls");
  });
});
