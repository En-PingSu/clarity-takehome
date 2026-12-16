/**
 * The early stop's rule (core.ts earlyStopSafe), against scripted model replies through the real harness, tools and
 * verifier. Each scenario runs with the flag off (the agent as it is) and on (proto-b-earlystop), and compares what a
 * review leaves behind: findings, dispositions, memory, drafts, referrals and the turn-limit warning. The oracle is the
 * flag-off run: the early stop may only drop the closing reply, never change any of these.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B, PROTO_B_EARLYSTOP } from "../src/prototypes/proto-b/agent.js";
import { earlyStopSafe, MAX_TURNS } from "../src/prototypes/proto-b/core.js";
import { buildPlan, type DealPlan } from "../src/prototypes/proto-b/plan.js";
import { B_JSON, B_KIND, type DealState } from "../src/prototypes/proto-b/state.js";
import { loadSplits } from "../src/world/load-node.js";
import { world } from "./helpers.js";

type Block = { name: string; input: Record<string, unknown> };
/** One scripted reply per model turn (0-based); null ends the review with text. */
type Script = (turn: number, plan: DealPlan, deal: string) => Block[] | null;

const asOf = world.manifest.as_of_date;
const dev = loadSplits().dev.deals;
// A dev deal whose plan marks the T1 check (stn_delivery) "attention" with quotable record lines.
const deal = dev.find((d) => buildPlan(world, `deal:${d}`, asOf).checks.some((c) => c.id === "stn_delivery" && c.status === "attention" && c.quotable.length))!;

function scripted(script: Script): MessagesClient {
  let n = 0;
  return {
    messages: {
      create: async (q: Anthropic.MessageCreateParamsNonStreaming) => {
        const first = q.messages[0];
        const id = /Review deal (D-[\w-]+)/.exec(typeof first.content === "string" ? first.content : "")![1];
        const turn = q.messages.filter((m) => m.role === "assistant").length;
        const blocks = script(turn, buildPlan(world, `deal:${id}`, asOf), id);
        const content = blocks === null
          ? [{ type: "text", text: "Review complete.", citations: null }]
          : blocks.map((b) => ({ type: "tool_use", id: `toolu_s_${++n}`, name: b.name, input: b.input, caller: { type: "direct" } }));
        return {
          id: `msg_s_${++n}`, type: "message", role: "assistant", model: q.model, content, stop_sequence: null,
          stop_reason: blocks === null ? "end_turn" : "tool_use", usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as Anthropic.Message;
      },
    },
  };
}

async function review(p: Prototype, script: Script) {
  const mem = new MemorySink();
  let requests = 0;
  const client = scripted(script);
  const counting: MessagesClient = { messages: { create: async (q) => { requests++; return client.messages.create(q); } } };
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("es") }), entities: [`deal:${deal}`], split: "dev", git_sha: "test", client: counting });
  const logs = (kind: string) => mem.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])));
  const keep = (a: Record<string, unknown>) => Object.fromEntries(Object.entries(a).filter(([k]) => !/(^|\.)(ts|time|latency_ms|span_id|run_id|trace_id)$|latency|duration/.test(k)));
  const coverage = logs("coverage")[0];
  return {
    requests,
    stop_reason: coverage.stop_reason as string,
    // What a review leaves behind, with timing and run identity removed.
    state: {
      findings: mem.events.filter((e) => e.event === "finding").map((e) => keep(e.attributes)),
      drafts: mem.events.filter((e) => e.event === "draft").map((e) => keep(e.attributes)),
      dispositions: logs("check_disposition"),
      memory: logs("memory"),
      finding_meta: logs("finding_meta"),
      dropped: logs("finding_dropped"),
      needs_human: logs("needs_human"),
      coverage: { checks: coverage.checks, dispositioned: coverage.dispositioned, open: coverage.open, findings: coverage.findings, rescued_by_retry: coverage.rescued_by_retry, drafts: coverage.drafts },
    },
  };
}

const t1 = (plan: DealPlan) => plan.checks.find((c) => c.id === "stn_delivery")!;
const finding = (evidence: unknown[]) => ({ name: "record_finding", input: { issue_type: "T1", severity: "high", evidence, citation: [], action: "escalate", rationale: "The Share Transfer Notice went out late against playbook rule 1." } });
const dispose = (check_id: string, outcome: string, finding_ids?: string[]) => ({ name: "dispose_check", input: { check_id, outcome, note: `scripted: ${outcome} after reading the deal record`, ...(finding_ids ? { finding_ids } : {}) } });
const disposeAll = (plan: DealPlan, t1Outcome: string) => plan.checks.map((c) => dispose(c.id, c.id === "stn_delivery" ? t1Outcome : "no_issue"));

describe("the early stop: scenarios through the real harness", () => {
  it("the review's reproduction: a rejected T1, a read-only turn, then the corrected T1. The flag changes nothing", async () => {
    const script: Script = (turn, plan, id) => {
      if (turn === 0) return [finding([]), ...disposeAll(plan, "no_issue")];
      if (turn === 1) return [{ name: "get_deal", input: { deal_id: id } }];
      if (turn === 2) return [finding(t1(plan).quotable), dispose("stn_delivery", "finding_recorded")];
      return null;
    };
    const off = await review(PROTO_B, script);
    const on = await review(PROTO_B_EARLYSTOP, script);
    expect(off.requests).toBe(4);
    expect(off.state.finding_meta).toEqual([expect.objectContaining({ issue_type: "T1", rescued_by_retry: true })]);
    expect(off.state.dispositions.at(-1)).toMatchObject({ check_id: "stn_delivery", outcome: "finding_recorded" });
    expect(on.requests).toBe(off.requests);
    expect(on.stop_reason).toBe("end_turn");
    expect(on.state).toEqual(off.state);
  });

  it("a deal closed on the last allowed turn keeps the turn-limit warning and its referral", async () => {
    const script: Script = (turn, plan, id) => (turn < MAX_TURNS - 1 ? [{ name: "get_deal", input: { deal_id: id } }] : turn === MAX_TURNS - 1 ? disposeAll(plan, "no_issue") : null);
    const off = await review(PROTO_B, script);
    const on = await review(PROTO_B_EARLYSTOP, script);
    expect(off.requests).toBe(MAX_TURNS);
    expect(off.state.needs_human).toHaveLength(1);
    expect(JSON.stringify(off.state.needs_human)).toContain(`${MAX_TURNS}-turn limit`);
    expect(on.requests).toBe(off.requests);
    expect(on.stop_reason).toBe("tool_use");
    expect(on.state).toEqual(off.state);
  });

  it("a clean closing batch of writes skips only the closing reply", async () => {
    const script: Script = (turn, plan, id) => {
      if (turn === 0) return [{ name: "get_deal", input: { deal_id: id } }, finding(t1(plan).quotable)];
      if (turn === 1) return [{ name: "remember", input: { fact_type: "other", key: "stage", value: plan.stage, source_id: `deal:${id}` } }, ...disposeAll(plan, "finding_recorded")];
      return null;
    };
    const off = await review(PROTO_B, script);
    const on = await review(PROTO_B_EARLYSTOP, script);
    expect(off.requests).toBe(3);
    expect(on.requests).toBe(2);
    expect(on.stop_reason).toBe("all_checks_closed");
    expect(on.state).toEqual(off.state);
  });

  it("a closing batch that also reads, or that leaves a no_issue check beside its own finding, falls back to the loop", async () => {
    const reads: Script = (turn, plan, id) => (turn === 0 ? [finding(t1(plan).quotable)] : turn === 1 ? [{ name: "get_deal", input: { deal_id: id } }, ...disposeAll(plan, "finding_recorded")] : null);
    const contradicted: Script = (turn, plan) => (turn === 0 ? [finding(t1(plan).quotable)] : turn === 1 ? disposeAll(plan, "no_issue") : null);
    for (const script of [reads, contradicted]) {
      const off = await review(PROTO_B, script);
      const on = await review(PROTO_B_EARLYSTOP, script);
      expect(on.requests).toBe(off.requests);
      expect(on.stop_reason).toBe("end_turn");
      expect(on.state).toEqual(off.state);
    }
  });
});

describe("the early stop: the rule itself", () => {
  const plan = buildPlan(world, `deal:${deal}`, asOf);
  const closed = (p: DealPlan, over: Partial<DealState> = {}): DealState => ({
    plan: p, boundary: "", attempts: new Map(), recorded: [], drafts: [], draftFor: new Map(),
    dispositions: new Map(p.checks.map((c) => [c.id, { check_id: c.id, outcome: "no_issue" as const, note: "checked", finding_ids: [] }])), ...over,
  });

  it("holds for a nonempty plan closed by this batch of writes, with nothing rejected", () => {
    expect(earlyStopSafe(closed(plan), 2, ["dispose_check", "dispose_check"], false)).toBe(true);
  });

  it("refuses an empty plan, a plan closed before this batch, a read, a tool error and a rejected finding", () => {
    expect(earlyStopSafe(closed({ ...plan, checks: [] }), 1, ["dispose_check"], false)).toBe(false);
    expect(earlyStopSafe(closed(plan), 0, ["dispose_check"], false)).toBe(false);
    expect(earlyStopSafe(closed(plan), 1, ["dispose_check", "date_math"], false)).toBe(false);
    expect(earlyStopSafe(closed(plan), 1, [], false)).toBe(false);
    expect(earlyStopSafe(closed(plan), 1, ["dispose_check"], true)).toBe(false);
    expect(earlyStopSafe(closed(plan, { attempts: new Map([["T1", 1]]) }), 1, ["dispose_check"], false)).toBe(false);
  });

  it("refuses an open check, a finding linked to a check of other codes or to two checks, and a no_issue beside its own finding", () => {
    const open = closed(plan);
    open.dispositions.delete(plan.checks[0].id);
    expect(earlyStopSafe(open, 1, ["dispose_check"], false)).toBe(false);
    const rec = [{ finding_id: "F-1", issue_type: "T1", rescued_by_retry: false }];
    const t1Id = "stn_delivery";
    const other = plan.checks.find((c) => !c.issue_types.includes("T1"))!.id;
    const wrongLink = closed(plan, { recorded: rec });
    wrongLink.dispositions.set(t1Id, { check_id: t1Id, outcome: "finding_recorded", note: "n", finding_ids: ["F-1"] });
    wrongLink.dispositions.set(other, { check_id: other, outcome: "finding_recorded", note: "n", finding_ids: ["F-1"] });
    expect(earlyStopSafe(wrongLink, 1, ["dispose_check"], false)).toBe(false);
    const twice = closed(plan, { recorded: rec });
    twice.dispositions.set(t1Id, { check_id: t1Id, outcome: "finding_recorded", note: "n", finding_ids: ["F-1", "F-1"] });
    expect(earlyStopSafe(twice, 1, ["dispose_check"], false)).toBe(false);
    expect(earlyStopSafe(closed(plan, { recorded: rec }), 1, ["dispose_check"], false)).toBe(false);
    const linked = closed(plan, { recorded: rec });
    linked.dispositions.set(t1Id, { check_id: t1Id, outcome: "finding_recorded", note: "n", finding_ids: ["F-1"] });
    expect(earlyStopSafe(linked, 1, ["dispose_check"], false)).toBe(true);
  });
});
