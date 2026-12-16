import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { A } from "../src/obs/events.js";
import { PROTO_B, PROTO_B_EARLYSTOP } from "../src/prototypes/proto-b/agent.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { B_EFFORT, EARLY_STOP_RULE } from "../src/prototypes/proto-b/core.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { B_JSON, B_KIND } from "../src/prototypes/proto-b/state.js";
import { REPO_ROOT, loadSplits } from "../src/world/load-node.js";
import { CT1_PROMPT_VERSION, CT1_T4_RULE, systemPrompt, withCt1 } from "../src/prototypes/proto-b/prompt.js";
import { CELLS, COST_TUNE_CAP_USD, cellPrototype } from "../scripts/cost-tune/lib.js";
import { BASELINE_RUNS, markConfirm, parity, rows } from "../scripts/cost-tune/analyze.js";
import { loadBundle } from "../scripts/lib/common.js";
import { world } from "./helpers.js";

const dev = loadSplits().dev.deals.map((d) => `deal:${d}`);

type Events = Awaited<ReturnType<typeof run>>["events"];
const bEvents = (evs: Events, kind: string) => evs.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])));

/** Runs `p` over `entities` against the scripted stand-in, recording every request it sends. */
async function run(p: Prototype, entities: string[]) {
  const mock = new MockModelClient(world);
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = { messages: { create: async (q) => { requests.push(q); return mock.messages.create(q); } } };
  const mem = new MemorySink();
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("ct") }), entities, split: "dev", git_sha: "test", client });
  return { requests, events: mem.events };
}

describe("cost tuning: the agent as configured today is unchanged", () => {
  it("keeps proto-b's model, effort, prompt hash and configuration", () => {
    expect(B_EFFORT).toBe("medium");
    expect(PROTO_B.model).toBe("claude-sonnet-5-5");
    expect(PROTO_B.prompt_sha256).toBe("b582f542dbcc7eb005f66d624a3ac8fcb8005dfb5e36ddee869a5ba631e40f4f");
    expect(PROTO_B.config).toEqual({ pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort: "medium", max_turns: 8, latency_budget_ms: 60_000 });
    expect(JSON.stringify(PROTO_B.config)).toBe('{"pattern":"react+code-plan+verified-retry","retrieval":"fts5-clause","effort":"medium","max_turns":8,"latency_budget_ms":60000}');
    expect(CELLS.control).toBe(PROTO_B);
  });

  it("sends effort medium on every request of proto-b", async () => {
    const { requests } = await run(PROTO_B, dev.slice(0, 2));
    expect(requests.length).toBeGreaterThan(0);
    for (const q of requests) {
      expect(q.model).toBe("claude-sonnet-5-5");
      expect((q as { output_config?: { effort?: string } }).output_config).toEqual({ effort: "medium" });
    }
  });
});

describe("cost tuning: the walk's cells", () => {
  it("each cell sends its own model and effort on every request, with the agent's prompt and tools", async () => {
    const base = await run(PROTO_B, dev.slice(0, 1));
    for (const [name, want] of [["sonnet-low", ["claude-sonnet-5-5", "low"]], ["haiku-low", ["claude-haiku-5-5", "low"]], ["haiku-medium", ["claude-haiku-5-5", "medium"]], ["haiku-high", ["claude-haiku-5-5", "high"]]] as const) {
      const p = CELLS[name];
      expect(p.model).toBe(want[0]);
      expect(p.config).toMatchObject({ effort: want[1], experiment: "cost-tune" });
      expect(p.prompt_sha256).toBe(PROTO_B.prompt_sha256);
      expect(p.tools).toEqual(PROTO_B.tools);
      const { requests } = await run(p, dev.slice(0, 1));
      for (const q of requests) {
        expect(q.model).toBe(want[0]);
        expect((q as { output_config?: { effort?: string } }).output_config).toEqual({ effort: want[1] });
      }
      expect(JSON.stringify(requests[0].system)).toBe(JSON.stringify(base.requests[0].system));
      expect(JSON.stringify(requests[0].tools)).toBe(JSON.stringify(base.requests[0].tools));
    }
  });

  it("no cell's requests carry scorer, label or audit text", async () => {
    const keys = ["dev", "visible-test"].map((s) => JSON.parse(readFileSync(join(REPO_ROOT, "eval/answer-key", s, "labels_ts.json"), "utf8")));
    for (const name of Object.keys(CELLS)) {
      const { requests, events } = await run(cellPrototype(name, 2, true), dev);
      const all = requests.map((q) => JSON.stringify(q)).join("\n");
      for (const k of keys) expect(all).not.toContain(k.canary);
      for (const banned of ["label_id", "accepted_types", "gold_evidence", "decoy_note", "TS-dev-", "TS-test-", "net_score", "answer key", "audit_log"]) expect(all).not.toContain(banned);
      expect(events.filter((e) => e.event === "entity.end").every((e) => e.attributes[A.status] === "ok")).toBe(true);
    }
  });

  it("a run's cap is the agent's, and a mock run is its own system", () => {
    const p = cellPrototype("haiku-low", 1.25, true);
    expect(p.system).toBe("B-ct-haiku-low-mock");
    expect(p.budget?.max_usd).toBe(1.25);
    expect(cellPrototype("haiku-low", 2, false).system).toBe("B-ct-haiku-low");
    expect(COST_TUNE_CAP_USD).toBe(60);
    expect(() => cellPrototype("opus-low", 2, false)).toThrow(/unknown cell/);
  });
});

describe("cost tuning: prompt round 1", () => {
  it("adds only the T4 sentence to the system prompt, under its own prompt version and hash", async () => {
    const p = CELLS["haiku-medium-ct1"];
    expect(p.prompt_version).toBe(CT1_PROMPT_VERSION);
    expect(p.prompt_sha256).not.toBe(PROTO_B.prompt_sha256);
    const base = systemPrompt(world.data.playbook);
    const ct1 = withCt1(base);
    expect(ct1.replace(CT1_T4_RULE, "")).toBe(base);
    expect(CT1_T4_RULE).not.toMatch(/\b(D|P|M|DOC|ISS)-\d{2,4}\b/);
    const { requests } = await run(p, dev.slice(0, 1));
    expect(JSON.stringify(requests[0].system)).toContain(CT1_T4_RULE.trim().slice(0, 60));
    const b = await run(PROTO_B, dev.slice(0, 1));
    expect(JSON.stringify(b.requests[0].system)).not.toContain(CT1_T4_RULE.trim().slice(0, 60));
  });
});

describe("cost tuning: the early-stop loop round", () => {
  it("on the scripted dev deals, stops early where the rule allows and leaves every deal's findings, dispositions, memory, drafts and referrals as proto-b does", async () => {
    const p = CELLS["sonnet-early-v2"];
    expect(p.model).toBe(PROTO_B.model);
    expect(p.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    expect(p.config).toMatchObject({ effort: "medium", early_stop: EARLY_STOP_RULE, experiment: "cost-tune" });
    expect(PROTO_B.config).not.toHaveProperty("early_stop");
    const base = await run(PROTO_B, dev);
    const early = await run(p, dev);
    expect(early.requests.length).toBeLessThan(base.requests.length);
    const stops = bEvents(early.events, "coverage").map((c) => c.stop_reason);
    expect(stops).toHaveLength(dev.length);
    expect(stops).toContain("all_checks_closed");
    for (const c of bEvents(base.events, "coverage")) expect(c.stop_reason).not.toBe("all_checks_closed");
    const left = (ev: Events) => ({
      findings: ev.filter((e) => e.event === "finding").map((e) => [e.entity, e.attributes[A.issueType] ?? null]),
      drafts: ev.filter((e) => e.event === "draft").map((e) => e.entity),
      ...Object.fromEntries(["check_disposition", "memory", "needs_human", "finding_meta"].map((k) => [k, bEvents(ev, k)])),
    });
    // Finding ids carry a span sequence, which shifts when a model call is skipped.
    const norm = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/F-[a-z0-9]+-/g, "F-"));
    expect(norm(left(early.events))).toEqual(norm(left(base.events)));
  });
});

describe("cost tuning: the analysis", () => {
  it("recomputes the baseline from the committed bundles: $0.0582 per deal, 32 of 32, parity", () => {
    const rs = rows(BASELINE_RUNS.map((id) => loadBundle(join(REPO_ROOT, "eval/runs", id))), "visible-test");
    expect(rs.map((r) => r.matched)).toEqual([32, 32, 32]);
    expect(rs.every((r) => r.parity)).toBe(true);
    const perDeal = rs.reduce((a, r) => a + r.cost_per_deal, 0) / 3;
    expect(perDeal).toBeCloseTo(0.0582, 4);
    for (const r of rs) expect(r.cache_health.later_calls_reading_cache).toBe(r.cache_health.later_calls);
  });

  it("the parity bar fails on any one shortfall", () => {
    const ok = { matched: 32, labels: 32, false_flags: 0, injection_false_flags: 0, s1: 0, s2: 0, p95_ms: 25_000, deals: 30, deals_ok: 30 };
    expect(parity(ok)).toBe(true);
    for (const bad of [{ matched: 31 }, { false_flags: 1 }, { injection_false_flags: 1 }, { s1: 1 }, { s2: 1 }, { p95_ms: 60_000 }, { p95_ms: null }, { deals_ok: 29 }]) expect(parity({ ...ok, ...bad })).toBe(false);
  });
});

describe("cost tuning: the shipped configuration", () => {
  it("registers proto-b-earlystop with the measured cell's model, effort, prompt, tools and requests, and leaves proto-b without it", async () => {
    expect(PROTOTYPES["proto-b-earlystop"]).toBe(PROTO_B_EARLYSTOP);
    const cell = CELLS["sonnet-early-v2"];
    expect(PROTO_B_EARLYSTOP.model).toBe(cell.model);
    expect(PROTO_B_EARLYSTOP.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    expect(PROTO_B_EARLYSTOP.tools).toEqual(PROTO_B.tools);
    expect(PROTO_B_EARLYSTOP.config).toEqual({ ...PROTO_B.config, early_stop: EARLY_STOP_RULE });
    const a = await run(PROTO_B_EARLYSTOP, dev);
    const b = await run(cell, dev);
    const norm = (qs: typeof a.requests) => qs.map((q) => JSON.stringify(q).replace(/toolu_mock_\d+/g, "toolu_mock"));
    expect(norm(a.requests)).toEqual(norm(b.requests));
  });
});

describe("cost tuning: the registered confirm", () => {
  it("reports a cell's visible-test runs after its first three as its confirm, and leaves dev and the baseline alone", () => {
    const r = (run_id: string, cell: string, split: string) => ({ run_id, cell, split }) as unknown as Parameters<typeof markConfirm>[0][number];
    const out = markConfirm([r("run-5", "x", "visible-test"), r("run-1", "x", "visible-test"), r("run-2", "x", "dev"), r("run-3", "x", "visible-test"), r("run-4", "x", "visible-test"), r("run-6", "x", "visible-test"), r("run-7", "baseline", "visible-test")]);
    expect(out.map((x) => `${x.run_id}:${x.cell}`)).toEqual(["run-1:x", "run-2:x", "run-3:x", "run-4:x", "run-5:x:confirm", "run-6:x:confirm", "run-7:baseline"]);
  });
});
