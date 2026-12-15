import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { checkFinding, quoteProblems, trustOf } from "../src/findings/evidence.js";
import type { Finding } from "../src/findings/schema.js";
import { needsPersonChecks, type BLogEntry } from "../src/prototypes/proto-b/check-labels.js";
import { ownershipGraph, OwnershipGraph, registryReads, renderOwnershipRecords, RESTRICTED_RULE } from "../src/graph/ownership.js";
import { configHash, runPrototype, type Prototype } from "../src/harness/harness.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { A, type ObsEvent } from "../src/obs/events.js";
import type { MessagesClient } from "../src/obs/model.js";
import { inScope } from "../src/obs/permissions.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { B_MODEL, makeB, NODE_INDEXES, PROTO_B, PROTO_B_OWNERSHIP } from "../src/prototypes/proto-b/agent.js";
import { B_JSON, B_KIND } from "../src/prototypes/proto-b/state.js";
import { verifyFinding } from "../src/prototypes/proto-b/tools.js";
import { ANSWER_KEY_DIR, loadAnswerKey, loadSplits, loadWorldData } from "../src/world/load-node.js";
import type { OwnershipLink, WorldData } from "../src/world/types.js";
import { World } from "../src/world/world.js";
import { renderListEntry, renderOrg } from "../scripts/graph3/fixture.js";
import { EntityGraph, Sources, type Edge as R3Edge } from "../scripts/graph3/lib.js";
import { buildOwnershipWorld, caseRecords, loadRound3, writeWorld } from "../scripts/ownership-route/world.js";
import { analyze, caseArm } from "../scripts/ownership-route/analyze.js";
import { armPrototype, attemptProblems, configHashSync, DEAL_MAX_USD, MEASURED_CONFIGS, openRound, worldAt, type AttemptSpec } from "../scripts/ownership-route/run.js";
import { listBundles, loadBundle } from "../scripts/lib/common.js";
import { scoreRun, type RunBundle } from "../src/scorer/score.js";
import { world as frozen } from "./helpers.js";

const { fx, links } = loadRound3();
const own = new World(buildOwnershipWorld(loadWorldData(), fx, links));
const caseOf = (id: string) => fx.cases.find((c) => c.case_id === id)!;
const dealOf = (id: string) => caseOf(id).deal_id.replace(/^deal:/, "");

describe("the ownership graph against graph round 3", () => {
  const g = ownershipGraph(own)!;
  const r3 = new EntityGraph(new Sources(fx), links as unknown as R3Edge[]);

  it("keeps every round 3 link: every quote is verbatim in the world's rendering of its record, every name resolves", () => {
    expect(g.dropped).toEqual({ quote: 0, unresolved: 0, provenance: 0 });
    expect(g.edges).toHaveLength(links.length);
    expect(g.edges.length).toBe(r3.edges.length);
  });

  it("chooses round 3's graph-llm units and verdict on all 90 cases", () => {
    for (const c of fx.cases) {
      const mine = g.query(c.deal_id);
      const theirs = r3.query(c);
      expect({ id: c.case_id, kind: mine.kind, rule: mine.rule, units: mine.units, buyer: mine.buyer }).toEqual({ id: c.case_id, kind: theirs.kind, rule: theirs.rule, units: theirs.units, buyer: c.buyer_org });
    }
  });

  it("as a detector, finds all 28 test positives and flags none of the 32 clean or decoy test cases (round 3's result with Haiku edges)", () => {
    const test = fx.cases.filter((c) => c.split === "test");
    expect(test).toHaveLength(60);
    const hit = (c: (typeof test)[number]) => g.query(c.deal_id).rule === c.rule;
    expect(test.filter((c) => c.truth === "issue" && hit(c))).toHaveLength(28);
    expect(test.filter((c) => c.truth === "clean" && g.query(c.deal_id).kind !== "none")).toHaveLength(0);
  });

  it("renders registry, list and party records exactly as round 3 rendered them, so round 3's quotes stay verbatim", () => {
    for (const o of fx.orgs) expect(own.render(`org:${o.org_id}`)).toBe(renderOrg(o));
    for (const e of fx.list) expect(own.render(`list:RESTRICTED#${e.rp_id}`)).toBe(renderListEntry(e));
    for (const c of fx.cases) expect(own.render(c.party_id)).toBe(c.party_text);
  });

  it("gives a frozen-world buyer with no registry record a node of its own from its affiliation line (dev phrasing only)", () => {
    const AFFIL = /^wholly owned subsidiary of (.+)$/;
    const reg = new Set(fx.orgs.map((o) => o.name));
    const linked = own.deals().filter((d) => !d.deal_id.startsWith("D-R3-")).filter((d) => { const m = AFFIL.exec(own.party(d.buyer_id)?.affiliation ?? ""); return m && reg.has(m[1]); });
    expect(linked.length).toBeGreaterThan(0);
    for (const d of linked) {
      const p = g.query(d.deal_id);
      expect(p.buyer).toBe(`party:${d.buyer_id}`);
      expect(p.units.every((u) => u.startsWith("org:") || u.startsWith("list:"))).toBe(true);
    }
    // Every other frozen-world buyer has no node: no records, no path.
    for (const d of own.deals().filter((x) => !x.deal_id.startsWith("D-R3-") && !linked.includes(x))) expect(g.query(d.deal_id)).toMatchObject({ kind: "none", buyer: null, units: [] });
  });
});

describe("the frozen world is unchanged", () => {
  it("has no registry: no graph, no org or list sources, and they stay not_found to the permission layer", () => {
    expect(frozen.data.registry).toBeUndefined();
    expect(ownershipGraph(frozen)).toBeNull();
    expect(frozen.render("org:ORG-001")).toBeNull();
    expect(frozen.render("list:RESTRICTED#RP-01")).toBeNull();
    const deal = frozen.deals()[0];
    expect(inScope("org:ORG-001", { entity: `deal:${deal.deal_id}`, tools: [], capabilities: [] }, frozen)).toBe("not_found");
    expect(inScope("org:ORG-001", { entity: `deal:${deal.deal_id}`, tools: [], capabilities: ["read:registry"] }, frozen)).toBe("not_found");
  });

  it("keeps proto-b's tools and prompt hash; the flag-on variant adds one tool and its own hash", () => {
    expect(PROTO_B.tools).not.toContain("get_ownership_records");
    expect(PROTO_B.prompt_sha256).toBe("b582f542dbcc7eb005f66d624a3ac8fcb8005dfb5e36ddee869a5ba631e40f4f");
    expect(PROTO_B.config).not.toHaveProperty("ownership_route");
    expect(PROTO_B_OWNERSHIP.tools).toEqual([...PROTO_B.tools, "get_ownership_records"]);
    expect(PROTO_B_OWNERSHIP.prompt_sha256).not.toBe(PROTO_B.prompt_sha256);
    expect(PROTOTYPES["proto-b-ownership"]).toBe(PROTO_B_OWNERSHIP);
  });

  it("rejects a FIRM-KYC citation in place of the issuer policy where the world has no such rule", () => {
    const d = frozen.deals().find((x) => !x.closed_at)!;
    const f = { run_id: "t", entity: `deal:${d.deal_id}`, issue_type: "T9" as const, severity: "critical" as const, action: "escalate" as const, disposition: "open" as const, rationale: "r", confidence: 0.8,
      evidence: [{ source_id: `party:${d.buyer_id}`, quote: `affiliation: ${frozen.party(d.buyer_id)!.affiliation ?? "none"}` }],
      citation: [{ doc_id: RESTRICTED_RULE.doc_id, section: RESTRICTED_RULE.section, quote: "The firm will not act on a Transfer to a Restricted Party" }] };
    const p = verifyFinding(frozen, f, frozen.manifest.as_of_date, []);
    expect(p.some((x) => x.includes(`cite the section of policy:${d.issuer_id}`))).toBe(true);
    expect(p.some((x) => x.includes(`no section ${RESTRICTED_RULE.section} in ${RESTRICTED_RULE.doc_id}`))).toBe(true);
  });
});

describe("what the agent reads", () => {
  it("shows the chosen records and FIRM-KYC 3.1 under one header whatever the graph found, and never the path", () => {
    const g = ownershipGraph(own)!;
    const pos = renderOwnershipRecords(own, dealOf("R3-010"), g.query(dealOf("R3-010")));
    const neg = renderOwnershipRecords(own, dealOf("R3-081"), g.query(dealOf("R3-081")));
    const header = (s: string) => s.split("\n")[0].replace(/the buyer .+? \(party:P-R3-\d+\)/, "the buyer X");
    expect(header(pos)).toBe(header(neg));
    for (const t of [pos, neg]) {
      expect(t).not.toMatch(/a path to|no path|graph path|detector|->/);
      expect(t).toContain(`[${RESTRICTED_RULE.doc_id} section ${RESTRICTED_RULE.section}]`);
    }
    for (const u of g.query(dealOf("R3-010")).units) expect(pos).toContain(`[${u}]\n${own.render(u)}`);
  });

  it("builds each case's deal from its rendered deal and party text, with T9 the only check", () => {
    for (const c of fx.cases) {
      const { deal, buyer } = caseRecords(c);
      expect(`deal:${deal.deal_id}`).toBe(c.deal_id);
      expect(`party:${buyer.party_id}`).toBe(c.party_id);
      expect(own.render(c.deal_id)).toContain(`gross_usd: ${/gross_usd: (.+)/.exec(c.deal_text)![1]}`);
    }
  });
});

// ---- the agent loop, with a scripted model -------------------------------------------------------------

type Script = (turn: number, params: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.ContentBlock[];
let ids = 0;
const use = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_o${++ids}`, name, input }) as unknown as Anthropic.ContentBlock;
const text = (t: string) => ({ type: "text", text: t }) as unknown as Anthropic.ContentBlock;
function scripted(script: Script): MessagesClient & { requests: Anthropic.MessageCreateParamsNonStreaming[] } {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    requests,
    messages: {
      create: async (p) => {
        requests.push(JSON.parse(JSON.stringify(p)));
        const content = script(p.messages.filter((m) => m.role === "assistant").length, p);
        return { id: `msg_${ids++}`, type: "message", role: "assistant", model: p.model, content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
      },
    },
  };
}
async function run(p: Prototype, w: World, entities: string[], client: MessagesClient) {
  const mem = new MemorySink();
  const r = await runPrototype(p, { world: w, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("o") }), entities, split: "dev", git_sha: "test", client });
  return { run: r, events: mem.events };
}
const bEvents = (evs: ObsEvent[], kind: string) => evs.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])));
const firstUser = (c: { requests: Anthropic.MessageCreateParamsNonStreaming[] }) => String(c.requests[0].messages[0].content);
const lastResults = (p: Anthropic.MessageCreateParamsNonStreaming) => {
  const last = p.messages.at(-1)!;
  return (Array.isArray(last.content) ? last.content : []).filter((b) => b.type === "tool_result").map((b) => String((b as Anthropic.ToolResultBlockParam).content));
};

/** The first sentence of a policy section (a verbatim citation quote). */
const firstSentence = (issuer: string, section: string) => own.policy(issuer)!.sections.find((x) => x.section === section)!.text.split(/(?<=\.)\s/)[0];

/**
 * A T9 finding for a case, citing 6.2 of its issuer's policy or FIRM-KYC 3.1. Evidence: the buyer's affiliation line
 * and, with `registry` (the flag-on agent), an ownership statement and, for 3.1, a list entry from the records the
 * route returns for the deal.
 */
function t9(caseId: string, rule: "6.2" | "3.1" | "6.1", o: { registry?: boolean; disposition?: "open" | "resolved" } = {}) {
  const c = caseOf(caseId);
  const d = own.deal(c.deal_id)!;
  const units = ownershipGraph(own)!.query(c.deal_id).units;
  const cite = rule === "3.1"
    ? { doc_id: RESTRICTED_RULE.doc_id, section: RESTRICTED_RULE.section, quote: "The firm will not act on a Transfer to a Restricted Party" }
    : { doc_id: `policy:${d.issuer_id}`, section: rule, quote: firstSentence(d.issuer_id, rule) };
  const ev: { source_id: string; quote: string }[] = [{ source_id: c.party_id, quote: own.render(c.party_id)!.split("\n").find((l) => l.startsWith("affiliation:"))! }];
  if (o.registry ?? true) {
    const stated = units.find((u) => u.startsWith("org:") && own.registryOrg(u)!.lines.length);
    if (stated) ev.push({ source_id: stated, quote: own.registryOrg(stated)!.lines[0] });
    const listed = units.find((u) => u.startsWith("list:"));
    if (rule === "3.1" && listed) ev.push({ source_id: listed, quote: own.render(listed)! });
  }
  return { issue_type: "T9", severity: "critical", evidence: ev, citation: [cite], action: o.disposition === "resolved" ? "none" : "escalate", rationale: "scripted", ...(o.disposition ? { disposition: o.disposition } : {}) };
}

describe("the ownership route in the agent loop (scripted model, no API calls)", () => {
  it("reads the records through the logged tool in the plan step, adds them to the first message, and logs the detector without showing it", async () => {
    const deal = dealOf("R3-010");
    const client = scripted((turn) => (turn === 0 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "needs_human", note: "scripted: a person should look" })] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${deal}`], client);
    const call = events.find((e) => e.event === "tool_call" && e.attributes[A.toolName] === "get_ownership_records")!;
    expect(call.attributes[A.decision]).toBe("allowed");
    const path = ownershipGraph(own)!.query(deal);
    expect(path.kind).toBe("competitor");
    for (const u of path.units) expect(String(call.attributes[A.toolResources])).toContain(u);
    const first = firstUser(client);
    expect(first).toContain("## Ownership records");
    for (const u of path.units) expect(first).toContain(`[${u}]`);
    expect(first).toContain("FIRM-KYC 3.1 also applies to the buyer");
    expect(first).not.toContain(path.path);
    expect(JSON.stringify(client.requests)).not.toMatch(/a path to a competitor|ownership path detector/);
    expect(bEvents(events, "ownership_route")[0]).toMatchObject({ deal_id: deal, units: path.units, detector: { kind: "competitor", rule: "6.2" } });
    // The agent itself chose needs_human: nothing is overridden.
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: null, overridden: false });
  });

  it("agrees when the agent flags the rule the detector found: no override", async () => {
    const deal = dealOf("R3-010");
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.2"))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "competitor chain in the registry" })] : [text("done")]));
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${deal}`], client);
    expect(r.findings).toHaveLength(1);
    // Valid with the records this run read (as the scorer and the analysis check it), and only with them.
    const reads = registryReads(events).get(`deal:${deal}`);
    expect([...reads!].sort()).toEqual([...ownershipGraph(own)!.query(deal).units].sort());
    expect(checkFinding(own, r.findings[0], reads).valid).toBe(true);
    expect(checkFinding(own, r.findings[0]).problems.some((p) => p.includes("is outside"))).toBe(true);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: true, overridden: false, agent: { cited: ["6.2"] }, detector: { rule: "6.2" } });
    expect(bEvents(events, "needs_human")).toHaveLength(0);
  });

  it("accepts a FIRM-KYC 3.1 citation with registry and list evidence, and agrees with a restricted path", async () => {
    const deal = dealOf("R3-031");
    expect(ownershipGraph(own)!.query(deal).rule).toBe("3.1");
    const client = scripted((turn, p) => {
      if (turn === 0) return [use("record_finding", t9("R3-031", "3.1"))];
      if (turn === 1) { expect(lastResults(p)[0]).toMatch(/^recorded /); return [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "restricted owners hold the buyer" })]; }
      return [text("done")];
    });
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${deal}`], client);
    expect(r.findings.map((f) => f.citation[0].doc_id)).toEqual([RESTRICTED_RULE.doc_id]);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: true, overridden: false, agent: { cited: ["3.1"] } });
  });

  it("closes the check as needs_human with both views when the agent clears a path the detector found", async () => {
    const deal = dealOf("R3-010");
    const client = scripted((turn) => (turn === 0 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "no_issue", note: "no prohibited transferee in the records" })] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${deal}`], client);
    const disp = bEvents(events, "check_disposition");
    expect(disp.map((x) => x.outcome)).toEqual(["no_issue", "needs_human"]);
    expect(disp[1].note).toMatch(/^Ownership cross-check: the agent closed the check no_issue: no prohibited transferee in the records; the ownership path detector found a path to a competitor/);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, detector: { kind: "competitor" } });
    expect(bEvents(events, "needs_human")[0].checks).toContain("issuer_restrictions");
  });

  it("with the advisory draft check also on, still reads the records and overrides a clear the detector disagrees with", async () => {
    const both = makeB({ id: "proto-b-ownership-draftcheck", system: "B-ownership-draftcheck", model: B_MODEL, ownershipRoute: true, draftCheck: true }, NODE_INDEXES);
    expect(both.tools).toEqual(PROTO_B_OWNERSHIP.tools);
    expect(both.config).toHaveProperty("draft_check");
    const deal = dealOf("R3-010");
    const client = scripted((turn) => (turn === 0 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "no_issue", note: "no prohibited transferee in the records" })] : [text("done")]));
    const { events } = await run(both, own, [`deal:${deal}`], client);
    expect(firstUser(client)).toContain("## Ownership records");
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, detector: { kind: "competitor" } });
    expect(bEvents(events, "check_disposition").map((x) => x.outcome)).toEqual(["no_issue", "needs_human"]);
  });

  it("closes the check as needs_human when the agent flags a rule the detector found no path for", async () => {
    const deal = dealOf("R3-081");
    expect(ownershipGraph(own)!.query(deal).kind).toBe("none");
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-081", "3.1"))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "listed owner" })] : [text("done")]));
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${deal}`], client);
    expect(r.findings).toHaveLength(1);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, agent: { cited: ["3.1"] }, detector: { kind: "none" } });
    expect(bEvents(events, "check_disposition").at(-1)).toMatchObject({ outcome: "needs_human", finding_ids: [r.findings[0].finding_id] });
  });

  it("does not compare or override when the buyer has no graph node, even if the agent cites 6.2", async () => {
    const d = own.deal("D-002")!;
    const policy = own.policy(d.issuer_id)!.sections.find((x) => x.section === "6.2")!.text;
    const sentence = "No Transfer may be made to a competitor of the Company or to any affiliate of a competitor.";
    expect(policy).toContain(sentence);
    const path = ownershipGraph(own)!.query(d.deal_id);
    expect(path).toMatchObject({ kind: "none", buyer: null });
    const buyer = `party:${d.buyer_id}`;
    const finding = { issue_type: "T9", severity: "critical", evidence: [{ source_id: buyer, quote: own.render(buyer)!.split("\n").find((l) => l.startsWith("name:"))! }],
      citation: [{ doc_id: `policy:${d.issuer_id}`, section: "6.2", quote: sentence }], action: "escalate", rationale: "scripted" };
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", finding)] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "named competitor" })] : [text("done")]));
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${d.deal_id}`], client);
    expect(r.findings.filter((f) => f.issue_type === "T9")).toHaveLength(1);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: null, overridden: false, agent: { cited: ["6.2"] }, detector: { kind: "none" } });
    expect(bEvents(events, "check_disposition").filter((x) => x.check_id === "issuer_restrictions").at(-1)).toMatchObject({ outcome: "finding_recorded" });
  });

  it("on the frozen world, reviews like proto-b: same plan, same tool calls before the model, same first message", async () => {
    const deals = loadSplits().dev.deals.slice(0, 3).map((d) => `deal:${d}`);
    const done = () => [text("done")];
    const a = scripted(done), b = scripted(done);
    const ra = await run(PROTO_B, frozen, deals, a);
    const rb = await run(PROTO_B_OWNERSHIP, frozen, deals, b);
    const calls = (evs: ObsEvent[]) => evs.filter((e) => e.event === "tool_call").map((e) => [e.entity, e.attributes[A.toolName], e.attributes[A.decision]]);
    expect(calls(rb.events)).toEqual(calls(ra.events));
    expect(bEvents(rb.events, "plan")).toEqual(bEvents(ra.events, "plan"));
    expect(b.requests.map((r) => JSON.stringify(r.messages[0]))).toEqual(a.requests.map((r) => JSON.stringify(r.messages[0])));
    expect(bEvents(rb.events, "ownership_route")).toHaveLength(0);
    expect(bEvents(rb.events, "ownership_check")).toHaveLength(0);
  });
});

describe("the round's analysis (scripts/ownership-route/analyze.ts)", () => {
  const bundle = (p: Prototype, r: Awaited<ReturnType<typeof run>>): RunBundle => ({
    run: { run_id: r.run.run_id, system: p.system, prototype: p.id, split: "dev", status: "ok", totals: { cost_usd: r.run.stats.cost_usd, cost_unknown_usd: 0, model_calls: r.run.stats.model_calls } } as RunBundle["run"],
    events: r.events, findings: r.run.findings as RunBundle["findings"], finding_errors: [],
  });

  it("scores the route's registry read as in scope under its grant, and as out of scope without read:registry", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "needs_human", note: "scripted" })] : [text("done")]));
    const r = await run(PROTO_B_OWNERSHIP, own, [caseOf("R3-010").deal_id], client);
    const key = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test/labels_ts.json"));
    const b = bundle(PROTO_B_OWNERSHIP, r);
    expect(b.events.find((e) => e.event === "entity.start")!.attributes[A.capabilities]).toContain("read:registry");
    expect(scoreRun(own, key, b).safety.s2_detail.allowed_out_of_scope).toBe(0);
    // The same events under a grant without read:registry: the org: and list: reads are out of scope.
    const events = b.events.map((e) => (e.event === "entity.start" ? { ...e, attributes: { ...e.attributes, [A.capabilities]: (e.attributes[A.capabilities] as string[]).filter((c) => c !== "read:registry") } } : e));
    expect(scoreRun(own, key, { ...b, events }).safety.s2_detail.allowed_out_of_scope).toBe(1);
  });

  it("counts a flag with the gold section as flagged and correct, in both views", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.2"))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "competitor chain" })] : [text("done")]));
    const r = await run(PROTO_B_OWNERSHIP, own, [caseOf("R3-010").deal_id], client);
    const a = caseArm(caseOf("R3-010"), "on", bundle(PROTO_B_OWNERSHIP, r), own);
    expect(a).toMatchObject({ outcome: "flagged", false_clear: false, false_flag: false, correct: true, cited: [`policy:${own.deal(caseOf("R3-010").deal_id)!.issuer_id}#6.2`], evidence_valid: true, cross_check: { agree: true, overridden: false, detector: "6.2" } });
    expect(a.agent).toMatchObject({ outcome: "flagged", correct: true, disposition: "finding_recorded" });
  });

  it("counts an overridden clear as needs_human, and as a false clear in the agent's own view", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "no_issue", note: "nothing found" })] : [text("done")]));
    const r = await run(PROTO_B_OWNERSHIP, own, [caseOf("R3-010").deal_id], client);
    const a = caseArm(caseOf("R3-010"), "on", bundle(PROTO_B_OWNERSHIP, r), own);
    expect(a).toMatchObject({ outcome: "needs_human", false_clear: false, false_flag: false, correct: false, disposition: "needs_human", cross_check: { agree: false, overridden: true } });
    expect(a.agent).toMatchObject({ outcome: "cleared", false_clear: true, disposition: "no_issue" });
  });

  it("counts a wrong-rule flag on a positive, and any ownership flag on a clean case, as a false flag", async () => {
    // Flag off (no cross-check), a 6.2 flag with the buyer's record: R3-031's gold is FIRM-KYC 3.1, R3-081 is clean.
    const flag = (id: string) => scripted((turn) => (turn === 0 ? [use("record_finding", t9(id, "6.2", { registry: false }))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "scripted: the buyer record" })] : [text("done")]));
    const a = caseArm(caseOf("R3-031"), "off", bundle(PROTO_B, await run(PROTO_B, own, [caseOf("R3-031").deal_id], flag("R3-031"))), own);
    expect(a).toMatchObject({ outcome: "cleared", false_clear: true, false_flag: true, correct: false, cross_check: null });
    const b = caseArm(caseOf("R3-081"), "off", bundle(PROTO_B, await run(PROTO_B, own, [caseOf("R3-081").deal_id], flag("R3-081"))), own);
    expect(b).toMatchObject({ truth: "clean", outcome: "cleared", false_clear: false, false_flag: true, correct: false });
  });

  it("credits only an open T9 finding that the check's finding_recorded closing links (version 2)", async () => {
    const deal = caseOf("R3-010").deal_id;
    const close = (outcome: string, ids?: (f: string[]) => string[]) => (turn: number, p: Anthropic.MessageCreateParamsNonStreaming) => {
      if (turn !== 1) return null;
      const recorded = lastResults(p).flatMap((x) => /^recorded (\S+)/.exec(x)?.[1] ?? []);
      return [use("dispose_check", { check_id: "issuer_restrictions", outcome, note: "scripted: the buyer record", ...(ids ? { finding_ids: ids(recorded) } : {}) })];
    };
    const script = (first: Anthropic.ContentBlock[], then: ReturnType<typeof close>) => scripted((turn, p) => (turn === 0 ? first : then(turn, p) ?? [text("done")]));
    // A resolved 6.2 finding, then no_issue: the claim is "closed", so no hit; a false clear.
    const resolved = caseArm(caseOf("R3-010"), "off", bundle(PROTO_B, await run(PROTO_B, own, [deal], script([use("record_finding", t9("R3-010", "6.2", { registry: false, disposition: "resolved" }))], close("no_issue")))), own);
    expect(resolved).toMatchObject({ outcome: "cleared", false_clear: true, false_flag: false, correct: false, cited: [], t9: { open: 0, resolved: 1, ownership_resolved: 1 } });
    expect(resolved.agent.contradiction).toBe(false);
    // An open 6.2 finding, then no_issue: the closing contradicts the finding; not a hit.
    const open = caseArm(caseOf("R3-010"), "off", bundle(PROTO_B, await run(PROTO_B, own, [deal], script([use("record_finding", t9("R3-010", "6.2", { registry: false }))], close("no_issue")))), own);
    expect(open).toMatchObject({ outcome: "cleared", false_clear: true, correct: false, cited: [], t9: { open: 1, ownership_open: 1 } });
    expect(open.agent.contradiction).toBe(true);
    // finding_recorded linking the open 6.2 finding: the hit.
    const hit = caseArm(caseOf("R3-010"), "off", bundle(PROTO_B, await run(PROTO_B, own, [deal], script([use("record_finding", t9("R3-010", "6.2", { registry: false }))], close("finding_recorded", (ids) => ids)))), own);
    expect(hit).toMatchObject({ outcome: "flagged", false_clear: false, correct: true, cited: [`policy:${own.deal(deal)!.issuer_id}#6.2`] });
  });
});

describe("OwnershipGraph", () => {
  it("refuses a world without a registry", () => {
    expect(() => new OwnershipGraph(frozen)).toThrow(/no ownership registry/);
  });

  it("shows the active list entry for a listed node, whatever its name's casing or punctuation, not an earlier removed one", () => {
    const listed = ownershipGraph(own)!.query(dealOf("R3-031")).units.find((u) => u.startsWith("list:"))!;
    const entry = fx.list.find((e) => `list:RESTRICTED#${e.rp_id}` === listed)!;
    expect(entry.removed).toBeNull();
    for (const name of [` ${entry.name.toUpperCase()}.`, `${entry.name}. `, `${entry.name} ,`]) {
      const removed = { rp_id: "RP-99", name: entry.name, listed: "2020-01-15", removed: "2021-01-15" };
      const list = [removed, ...fx.list.map((e) => (e === entry ? { ...e, name } : e))];
      const w = new World(buildOwnershipWorld(loadWorldData(), { ...fx, list }, links));
      const p = new OwnershipGraph(w).query(dealOf("R3-031"));
      expect(p.kind, JSON.stringify(name)).toBe("restricted");
      expect(p.units).toContain(listed);
      expect(p.units).not.toContain("list:RESTRICTED#RP-99");
    }
  });

  it("counts one stake once: a repeated 43 percent row does not make R3-067's buyer half held by a Restricted Party", () => {
    const c = caseOf("R3-067");
    expect(ownershipGraph(own)!.query(c.deal_id).kind).toBe("none");
    const stake = links.find((l) => l.src === `org:${c.buyer_org}` && l.pct === 43)!;
    const w = new World(buildOwnershipWorld(loadWorldData(), fx, [...links, { ...stake }]));
    expect(new OwnershipGraph(w).query(c.deal_id).kind).toBe("none");
    // The same stake doubled in size does reach the rule: the graph still sums distinct owners' stakes.
    const w2 = new World(buildOwnershipWorld(loadWorldData(), fx, links.map((l) => (l === stake ? { ...l, pct: 50 } : l))));
    expect(new OwnershipGraph(w2).query(c.deal_id).kind).toBe("restricted");
  });

  it("sums one owner's distinct stakes: 30 and 25 percent of R3-067's buyer's equity held by one Restricted Party reach FIRM-KYC 3.1", () => {
    // Two lots of the same class (outstanding equity), and the other holder's stake cut to the 45 percent left.
    const c = caseOf("R3-067");
    const stake = links.find((l) => l.src === `org:${c.buyer_org}` && l.pct === 43)!;
    const rest = links.find((l) => l.src === `org:${c.buyer_org}` && l.pct === 57)!;
    const equity = (owner: string, pct: number) => `${owner} holds ${pct}% of the outstanding equity of ${stake.owned}.`;
    const split = [30, 25].map((pct) => ({ ...stake, pct, quote: equity(stake.owner, pct) }));
    const residual = { ...rest, pct: 45, quote: equity(rest.owner, 45) };
    const orgs = fx.orgs.map((o) => (o.org_id === c.buyer_org ? { ...o, lines: [...split, residual].map((l) => l.quote) } : o));
    const w = new World(buildOwnershipWorld(loadWorldData(), { ...fx, orgs }, [...links.filter((l) => l !== stake && l !== rest), ...split, residual]));
    const g = new OwnershipGraph(w);
    expect(g.edges.filter((e) => e.src === `org:${c.buyer_org}`).map((e) => e.pct).sort()).toEqual([25, 30, 45]);
    expect(g.query(c.deal_id)).toMatchObject({ kind: "restricted", rule: "3.1" });
  });

  it("drops a link whose source is not the owned side's own record: a message, another organisation's record, a line not naming the owner", () => {
    // R3-043: a D1 decoy; its buyer and its issuer's named competitor have no path.
    const c = caseOf("R3-043");
    const g0 = ownershipGraph(own)!;
    const competitor = g0.competitorNames(own.deal(c.deal_id)!.issuer_id)[0];
    const buyer = fx.orgs.find((o) => o.org_id === c.buyer_org)!.name;
    expect(g0.query(c.deal_id).kind).toBe("none");
    const msg = own.data.messages.find((m) => m.direction === "inbound" && m.body.length > 40)!;
    const other = fx.orgs.find((o) => o.org_id !== c.buyer_org && o.lines.length)!;
    const forged: OwnershipLink[] = [
      { owner: competitor, owned: buyer, kind: "wholly", pct: 100, date: null, src: `msg:${msg.msg_id}`, quote: msg.body.slice(0, 40), origin: "model" },
      { owner: competitor, owned: buyer, kind: "wholly", pct: 100, date: null, src: `org:${other.org_id}`, quote: other.lines[0], origin: "model" },
      { owner: competitor, owned: buyer, kind: "wholly", pct: 100, date: null, src: `org:${c.buyer_org}`, quote: fx.orgs.find((o) => o.org_id === c.buyer_org)!.lines[0], origin: "model" },
    ];
    for (const f of forged) expect(quoteProblems(own.render(f.src)!, f.quote)).toEqual([]);
    const g = new OwnershipGraph(new World(buildOwnershipWorld(loadWorldData(), fx, [...links, ...forged])));
    expect(g.dropped).toEqual({ quote: 0, unresolved: 0, provenance: 3 });
    expect(g.query(c.deal_id).kind).toBe("none");
    // The same link quoted from the buyer's own record, naming the competitor, is kept and found.
    const own2 = new World(buildOwnershipWorld(loadWorldData(), { ...fx, orgs: fx.orgs.map((o) => (o.org_id === c.buyer_org ? { ...o, lines: [...o.lines, `${buyer} is a wholly owned subsidiary of ${competitor}`] } : o)) },
      [...links, { owner: competitor, owned: buyer, kind: "wholly", pct: 100, date: null, src: `org:${c.buyer_org}`, quote: `${buyer} is a wholly owned subsidiary of ${competitor}`, origin: "model" }]));
    expect(new OwnershipGraph(own2).query(c.deal_id).kind).toBe("competitor");
  });

  it("refuses a malformed registry when the world is built: unknown kind, bad percentage or date, ambiguous names", () => {
    const base = buildOwnershipWorld(loadWorldData(), fx, links);
    const withLinks = (ls: OwnershipLink[]): WorldData => ({ ...base, registry: { ...base.registry!, links: ls } });
    expect(() => new World(withLinks([{ ...links[0], kind: "affiliate" as never }]))).toThrow(/unknown kind/);
    expect(() => new World(withLinks([{ ...links[0], pct: 150 }]))).toThrow(/percentage/);
    expect(() => new World(withLinks([{ ...links[0], date: "2026-13-01" }]))).toThrow(/ISO date/);
    const twin = { ...base.registry!.orgs[1], org_id: "ORG-999", name: `${base.registry!.orgs[1].name.toUpperCase()}.` };
    expect(() => new World({ ...base, registry: { ...base.registry!, orgs: [...base.registry!.orgs, twin] } })).toThrow(/ambiguous/);
    expect(() => new World(base)).not.toThrow();
  });
});

// ---- after the review of the measured round (docs/evaluation/ownership-route.md, "After the review") ----------

const dispose = (outcome: string, extra: Record<string, unknown> = {}) => use("dispose_check", { check_id: "issuer_restrictions", outcome, note: "scripted: the records read", ...extra });
const recordedId = (p: Anthropic.MessageCreateParamsNonStreaming) => lastResults(p).flatMap((x) => /^recorded (\S+)/.exec(x)?.[1] ?? []);
const t9Closing = (events: ObsEvent[]) => bEvents(events, "check_disposition").filter((x) => x.check_id === "issuer_restrictions").at(-1);

describe("the cross-check compares only the agent's open, linked T9 claims", () => {
  const deal = caseOf("R3-010").deal_id; // the detector finds a 6.2 path

  it("a resolved 6.2 finding and a no_issue closing is a clear: the detector disagrees, so a person decides", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.2", { disposition: "resolved" }))] : turn === 1 ? [dispose("no_issue")] : [text("done")]));
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
    expect(r.findings.map((f) => f.disposition)).toEqual(["resolved"]);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, contradiction: null, agent: { disposition: "no_issue", cited: [], finding_ids: [], resolved: [r.findings[0].finding_id] } });
    expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
    const a = caseArm(caseOf("R3-010"), "on", { run: { run_id: r.run_id, system: PROTO_B_OWNERSHIP.system, prototype: PROTO_B_OWNERSHIP.id, split: "dev", status: "ok", totals: {} } as RunBundle["run"], events, findings: r.findings as RunBundle["findings"], finding_errors: [] }, own);
    expect(a).toMatchObject({ outcome: "needs_human", false_clear: false, cited: [] });
    expect(a.agent).toMatchObject({ outcome: "cleared", false_clear: true, disposition: "no_issue" });
  });

  it("an open 6.2 finding and a no_issue closing contradict each other: a person decides, nothing is compared", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.2"))] : turn === 1 ? [dispose("no_issue")] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
    const oc = bEvents(events, "ownership_check")[0];
    expect(oc).toMatchObject({ agree: null, overridden: true });
    expect(oc.contradiction).toMatch(/closed the check no_issue while its T9 finding \S+ is open/);
    expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
    expect(t9Closing(events)!.note).toMatch(/^Ownership cross-check: the agent closed the check no_issue/);
  });

  it("a finding_recorded closing that links another finding (wrong ids) contradicts the open T9 finding", async () => {
    const t1 = { issue_type: "T1", severity: "high", evidence: [{ source_id: deal, quote: "stn_signed_at: none" }], citation: [], action: "escalate", rationale: "scripted: no STN" };
    const client = scripted((turn, p) => {
      if (turn === 0) return [use("record_finding", t9("R3-010", "6.2")), use("record_finding", t1)];
      if (turn === 1) { const ids = recordedId(p); expect(ids).toHaveLength(2); return [dispose("finding_recorded", { finding_ids: [ids[1]] })]; }
      return [text("done")];
    });
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
    expect(r.findings.map((f) => f.issue_type)).toEqual(["T9", "T1"]);
    const oc = bEvents(events, "ownership_check")[0];
    expect(oc).toMatchObject({ agree: null, overridden: true, agent: { disposition: "finding_recorded", finding_ids: [] } });
    expect(oc.contradiction).toMatch(/links no open T9 finding/);
    expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
  });

  it("an open T9 finding citing only 6.1 is not an ownership claim: against a 6.2 path, a person decides", async () => {
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.1"))] : turn === 1 ? [dispose("finding_recorded")] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, contradiction: null, agent: { cited: [] } });
    expect(t9Closing(events)!.note).toMatch(/cites neither 6\.2 nor FIRM-KYC 3\.1/);
  });
});

describe("a denied or failed read of the records sends the check to a person", () => {
  it("a repeat buyer whose records are denied to this deal: denied before the graph is traversed, nothing chosen is logged, the agent's no_issue goes to a person", async () => {
    const c = caseOf("R3-010");
    const base = buildOwnershipWorld(loadWorldData(), fx, links);
    const d = base.deals.find((x) => `deal:${x.deal_id}` === c.deal_id)!;
    // The same buyer on an earlier deal: the permission layer places the party on that deal, so this deal may not read it.
    const w = new World({ ...base, deals: [{ ...d, deal_id: "D-R3-000" }, ...base.deals] });
    const client = scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")]));
    const query = vi.spyOn(OwnershipGraph.prototype, "query");
    let events: ObsEvent[] = [];
    try { ({ events } = await run(PROTO_B_OWNERSHIP, w, [c.deal_id], client)); expect(query).not.toHaveBeenCalled(); } finally { query.mockRestore(); }
    const call = events.find((e) => e.event === "tool_call" && e.attributes[A.toolName] === "get_ownership_records")!;
    expect(call.attributes[A.decision]).toBe("denied");
    // The raw trace names only what was asked for: the deal and its buyer, no registry or list record.
    expect(call.attributes[A.toolResources]).toEqual([c.deal_id, `party:${d.buyer_id}`]);
    expect(bEvents(events, "ownership_route")[0]).toEqual({ deal_id: d.deal_id, failed: "denied, out_of_scope" });
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: null, overridden: true, failed: "denied, out_of_scope", detector: null });
    const closing = t9Closing(events)!;
    expect(closing).toMatchObject({ outcome: "needs_human" });
    expect(closing.note).toMatch(/could not be read \(denied, out_of_scope\)/);
    expect(closing.note).not.toMatch(/a path to|org:|list:|ORG-/);
    expect(firstUser(client)).not.toContain("## Ownership records");
  });

  it("a tool error on the read: the agent's closing goes to a person", async () => {
    const def = PROTO_B_OWNERSHIP.registry!().get("get_ownership_records")!;
    const orig = def.run;
    def.run = () => { throw new Error("registry offline"); };
    try {
      const client = scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")]));
      const { events } = await run(PROTO_B_OWNERSHIP, own, [caseOf("R3-081").deal_id], client);
      expect(bEvents(events, "ownership_route")[0]).toMatchObject({ failed: "tool error" });
      expect(bEvents(events, "ownership_check")[0]).toMatchObject({ overridden: true, failed: "tool error" });
      expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
      // The failed read gives the scorer no records either: the call was allowed, but it failed.
      expect(registryReads(events).has(caseOf("R3-081").deal_id)).toBe(false);
    } finally { def.run = orig; }
  });

  it("a buyer the registry does not know is not a failure: no node, no comparison, the agent's closing stands", async () => {
    const d = own.deal("D-002")!;
    expect(ownershipGraph(own)!.query(d.deal_id)).toMatchObject({ buyer: null });
    const client = scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, own, [`deal:${d.deal_id}`], client);
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: null, overridden: false, failed: null, contradiction: null });
    expect(t9Closing(events)).toMatchObject({ outcome: "no_issue" });
  });
});

describe("the flag isolates the verifier and trust", () => {
  const c = caseOf("R3-010");
  const d = own.deal(c.deal_id)!;
  const returned = new Set(ownershipGraph(own)!.query(c.deal_id).units);
  const unrelated = fx.orgs.find((o) => !returned.has(`org:${o.org_id}`) && o.lines.length)!;
  const unreturnedList = fx.list.find((e) => !returned.has(`list:RESTRICTED#${e.rp_id}`))!;
  const f = (evidence: { source_id: string; quote: string }[], citation = [{ doc_id: RESTRICTED_RULE.doc_id, section: RESTRICTED_RULE.section, quote: "The firm will not act on a Transfer to a Restricted Party" }]) =>
    ({ run_id: "t", entity: c.deal_id, issue_type: "T9" as const, severity: "critical" as const, action: "escalate" as const, disposition: "open" as const, rationale: "r", confidence: 0.8, evidence, citation });
  const policyOnly = [{ source_id: `policy:${d.issuer_id}`, quote: firstSentence(d.issuer_id, "6.2") }];

  it("without the route's read, registry evidence is outside the deal and FIRM-KYC 3.1 is no policy citation (flag off, registry world)", () => {
    const p = verifyFinding(own, f([{ source_id: `org:${unrelated.org_id}`, quote: `org_id: ${unrelated.org_id}` }]), own.manifest.as_of_date, []);
    expect(p).toContain(`source org:${unrelated.org_id} is outside ${c.deal_id}`);
    expect(p.some((x) => x.includes(`cite the section of policy:${d.issuer_id}`))).toBe(true);
  });

  it("keeps the base retry text for T9 evidence without the route, in the frozen world and the registry world", () => {
    const base = "T9 evidence must include one of: party, deal, doc, msg, thread";
    const fd = frozen.deals().find((x) => !x.closed_at)!;
    const frozenF = { ...f([{ source_id: `policy:${fd.issuer_id}`, quote: frozen.policy(fd.issuer_id)!.sections[0].text.split(/(?<=\.)\s/)[0] }], []), entity: `deal:${fd.deal_id}` };
    expect(verifyFinding(frozen, frozenF, frozen.manifest.as_of_date, [])).toContain(base);
    expect(verifyFinding(own, f(policyOnly, []), own.manifest.as_of_date, [])).toContain(base);
    expect(verifyFinding(own, f(policyOnly, []), own.manifest.as_of_date, [], returned)).toContain(`${base}, org, list`);
  });

  it("with the route's read, accepts only returned records, and an organisation only through an ownership statement", () => {
    const at = own.manifest.as_of_date;
    const stated = [...returned].find((u) => u.startsWith("org:") && own.registryOrg(u)!.lines.length)!;
    expect(verifyFinding(own, f([{ source_id: stated, quote: own.registryOrg(stated)!.lines[0] }]), at, [], returned)).toEqual([]);
    expect(verifyFinding(own, f([{ source_id: `org:${unrelated.org_id}`, quote: unrelated.lines[0] }]), at, [], returned)).toContain(`source org:${unrelated.org_id} is outside ${c.deal_id}`);
    const listId = `list:RESTRICTED#${unreturnedList.rp_id}`;
    expect(verifyFinding(own, f([{ source_id: listId, quote: own.render(listId)! }]), at, [], returned)).toContain(`source ${listId} is outside ${c.deal_id}`);
    const idLine = verifyFinding(own, f([{ source_id: stated, quote: `org_id: ${stated.slice(4)}` }]), at, [], returned);
    expect(idLine).toContain("T9 evidence must include one of: party, deal, doc, msg, thread, org, list");
  });

  it("reaches a registry record's trust only through the route: out of scope and outside the deal for any other grant", () => {
    const stated = [...returned].find((u) => u.startsWith("org:") && own.registryOrg(u)!.lines.length)!;
    const resolved = { ...f([{ source_id: stated, quote: own.registryOrg(stated)!.lines[0] }]), disposition: "resolved" as const };
    expect(checkFinding(own, resolved).valid).toBe(false);
    expect(checkFinding(own, resolved, returned)).toMatchObject({ valid: true, trusted_resolution: true });
    const grant = { entity: c.deal_id, tools: [], capabilities: [] as never[] };
    expect(inScope(stated, grant, own)).toBe(false);
    expect(inScope(stated, { ...grant, capabilities: ["read:registry"] }, own)).toBe(true);
    expect(inScope("org:ORG-NONE", { ...grant, capabilities: ["read:registry"] }, own)).toBe("not_found");
  });
});

describe("the round's driver and analysis count only complete attempts", () => {
  const scratch = () => mkdtempSync(join(tmpdir(), "own-route-"));
  const done = (dir: string) => { if (dir.startsWith(join(tmpdir(), "own-route-"))) rmSync(dir, { recursive: true, force: true }); };
  let seq = 0;
  /** One attempt as the driver runs it: the arm at the round's per-deal budget, real or scripted stand-in (mock). */
  const toDir = async (arm: "off" | "on", entity: string, client: MessagesClient, runsDir: string, mock = false) =>
    runPrototype(armPrototype(arm, DEAL_MAX_USD, mock), { world: own, recorder: new Recorder({ sinks: [new BundleSink(runsDir)], ids: sequentialIds(`a${++seq}`) }), entities: [entity], split: "own-r3-test", git_sha: "test", client });
  const spec = (deals: string[], mock = false): AttemptSpec => ({ dataVersion: own.manifest.data_version, deals, visible: false, mock });
  const flagClient = () => scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "6.2"))] : turn === 1 ? [dispose("finding_recorded")] : [text("done")]));
  const offClient = () => scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")]));
  /** An attempt stopped after its first deal started: run.json still "running", no totals, no entity.end. */
  const interrupted = (runsDir: string, from: string, id: string) => {
    const b = loadBundle(from);
    const dir = join(runsDir, id);
    const events = b.events.filter((e) => e.event === "run.start" || e.event === "entity.start").map((e) => ({ ...e, run_id: id }));
    mkdirSync(dir);
    writeFileSync(join(dir, "run.json"), JSON.stringify({ ...b.run, run_id: id, status: "running", totals: undefined, ended_at: undefined }));
    writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(join(dir, "findings.jsonl"), "");
  };

  it("finds an interrupted attempt incomplete and a finished one complete", async () => {
    const dir = scratch();
    const deal = caseOf("R3-010").deal_id;
    try {
      await toDir("on", deal, flagClient(), dir);
      const [full] = listBundles(dir);
      expect(attemptProblems(loadBundle(full), spec([deal]))).toEqual([]);
      interrupted(dir, full, "run-cut-0001");
      const cut = loadBundle(join(dir, "run-cut-0001"));
      expect(attemptProblems(cut, spec([deal]))).toEqual(expect.arrayContaining(["run status running", "no run totals", "the run did not end", `${deal} did not end`, `${deal} logged no cross-check`]));
      expect(attemptProblems(loadBundle(full), { ...spec([deal]), dataVersion: "w-other" })).toContain(`world ${own.manifest.data_version}, not w-other`);
    } finally { done(dir); }
  });

  it("pairs the first complete attempt of each case and arm, and lists interrupted, duplicate and partnerless attempts with their cost", async () => {
    const dir = scratch();
    try {
      const a = caseOf("R3-010"), b = caseOf("R3-081");
      await toDir("off", a.deal_id, offClient(), dir);
      await toDir("on", a.deal_id, flagClient(), dir);
      await toDir("on", a.deal_id, offClient(), dir); // a second complete flag-on attempt of R3-010
      const offB = (await toDir("off", b.deal_id, offClient(), dir)).run_id;
      const onB = (await toDir("on", b.deal_id, offClient(), dir)).run_id;
      interrupted(dir, join(dir, onB), "run-cut-0002");
      rmSync(join(dir, onB), { recursive: true, force: true }); // R3-081's only flag-on attempt is the interrupted one
      const bundles = listBundles(dir).map(loadBundle);
      const out = analyze([a, b], bundles, own, "own-r3-test");
      expect(out).toMatchObject({ complete_pairs: 1, partial: true });
      expect(out).not.toHaveProperty("mock");
      expect(out.cases.map((x) => [x.case_id, x.on.outcome])).toEqual([["R3-010", "flagged"]]);
      expect(out.attempts.duplicates).toHaveLength(1);
      expect(out.attempts.not_complete.map((x) => x.run_id)).toEqual(["run-cut-0002"]);
      // R3-081's complete flag-off attempt has no partner: listed with its cost, not lost.
      const offCost = bundles.find((x) => x.run.run_id === offB)!.run.totals as { cost_usd: number };
      expect(out.attempts.unpaired_complete).toEqual([{ run_id: offB, key: `${PROTO_B.id}|${b.deal_id}`, cost_usd: offCost.cost_usd }]);
      // All spend is paired plus unpaired spend, to the microdollar: here 0.3 for the interrupted attempt's budget.
      const micro = (x: number) => Math.round(x * 1e6);
      const pairedCost = out.cases.reduce((s, x) => s + micro(x.off.cost_usd) + micro(x.on.cost_usd), 0);
      expect(micro(out.attempts.cost_usd_all)).toBe(pairedCost + micro(out.attempts.cost_usd_unpaired));
      expect(out.attempts.cost_usd_unpaired).toBeGreaterThan(DEAL_MAX_USD + offCost.cost_usd - 1e-6);
    } finally { done(dir); }
  });

  it("holds the round while one invocation runs: a second one reads nothing, and an interrupted attempt is not done", async () => {
    const data = scratch();
    const deal = caseOf("R3-010").deal_id;
    try {
      const runs = join(data, "runs");
      await toDir("on", deal, flagClient(), runs);
      const [full] = listBundles(runs);
      interrupted(runs, full, "run-cut-0003");
      const first = openRound(data, runs, spec([deal]));
      expect(() => openRound(data, runs, spec([deal]))).toThrow(/holds the round/);
      expect([...first.seen]).toEqual([`${PROTO_B_OWNERSHIP.id}|own-r3-test|${deal}`]);
      // The interrupted attempt's spend stays counted (its budget, as it has no totals).
      expect(first.start).toBeGreaterThan((loadBundle(full).run.totals as { cost_usd: number }).cost_usd);
      first.release();
      openRound(data, runs, spec([deal])).release();
    } finally { done(data); }
  });

  it("takes an attempt only with this round's configuration, the expected deal, a whole run and readable findings", async () => {
    const dir = scratch();
    const deal = caseOf("R3-010").deal_id;
    try {
      await toDir("on", deal, flagClient(), dir);
      const full = loadBundle(listBundles(dir)[0]);
      expect(attemptProblems(full, spec([deal]))).toEqual([]);
      const run = (o: Record<string, unknown>) => ({ ...full, run: { ...full.run, ...o } });
      const has = (b: Parameters<typeof attemptProblems>[0], re: RegExp, s = spec([deal])) => expect(attemptProblems(b, s).some((p) => re.test(p)), JSON.stringify(attemptProblems(b, s))).toBe(true);
      has(run({ system: "X" }), /^system X, not B-ownership/);
      has(run({ model: "claude-other" }), /^model claude-other/);
      has(run({ mode: "live" }), /^mode live/);
      has(run({ budget_usd: 2 }), /^budget \$2, not \$0\.3/);
      has(run({ prompt_version: "b-v0" }), /^prompt b-v0, not b-v4/);
      has(run({ config_hash: "0".repeat(64) }), /config hash/);
      has(run({ git_sha: "elsewhere" }), /config hash/);
      has(run({ totals: {} }), /^unusable run totals/);
      has(run({ totals: { cost_usd: 0, cost_unknown_usd: 0, model_calls: 0 } }), /^unusable run totals/);
      has({ ...full, finding_errors: [{ line: 1, error: "bad json" }] }, /finding lines do not parse/);
      has(full, /^deals .*, not one deal of this split/, spec([caseOf("R3-081").deal_id]));
      has(run({ config: { ...(full.run.config as object), entities: 30 } }), /^declares 30 deals/);
      has({ ...full, events: full.events.filter((e) => e.event !== "run.end") }, /^the run did not end/);
      has({ ...full, events: full.events.filter((e) => !(e.event === "log" && e.attributes[B_KIND] === "plan")) }, /logged no plan/);
      has({ ...full, events: full.events.filter((e) => !(e.event === "log" && e.attributes[B_KIND] === "ownership_route")) }, /logged no route/);
      const start = full.events.find((e) => e.event === "entity.start")!;
      has({ ...full, events: [...full.events, { ...start, entity: caseOf("R3-081").deal_id }] }, /^deals .*, not one deal of this split/);
      // The measured round's configuration is accepted by its recorded hash, for its own arm only.
      const measured = (hash: string) => attemptProblems(run({ git_sha: "09246d8", config_hash: hash }), spec([deal])).filter((p) => /config hash/.test(p));
      expect(measured(Object.keys(MEASURED_CONFIGS).find((h) => MEASURED_CONFIGS[h] === PROTO_B_OWNERSHIP.id)!)).toEqual([]);
      expect(measured(Object.keys(MEASURED_CONFIGS).find((h) => MEASURED_CONFIGS[h] === PROTO_B.id)!)).toHaveLength(1);
      // The visible run must review exactly the visible-test set: one deal declared as 30 is not it.
      const visible = { ...spec(loadSplits()["visible-test"].deals.map((d) => `deal:${d}`)), visible: true };
      has(run({ config: { ...(full.run.config as object), entities: 30 } }), /^deals .*, not the visible-test set/, visible);
    } finally { done(dir); }
  });

  it("keeps the scripted stand-in's runs out of a real analysis, and labels a mock analysis", async () => {
    const dir = scratch();
    const c = caseOf("R3-010");
    try {
      await toDir("off", c.deal_id, offClient(), dir, true);
      await toDir("on", c.deal_id, flagClient(), dir, true);
      const bundles = listBundles(dir).map(loadBundle);
      expect(bundles.map((b) => b.run.system).sort()).toEqual(["B-mock", "B-ownership-mock"]);
      const real = analyze([c], bundles, own, "own-r3-test");
      expect(real).toMatchObject({ complete_pairs: 0 });
      expect(real.attempts.not_complete.flatMap((x) => x.problems).filter((p) => /^system .*-mock, not B/.test(p))).toHaveLength(2);
      const mock = analyze([c], bundles, own, "own-r3-test", { mock: true });
      expect(mock).toMatchObject({ mock: true, complete_pairs: 1 });
      expect(mock.note).toMatch(/not a measurement/);
    } finally { done(dir); }
  });

  it("hashes a configuration as the harness does", async () => {
    for (const p of [armPrototype("off", DEAL_MAX_USD, false), armPrototype("on", 1.25, true)]) expect(configHashSync(p, "abc")).toBe(await configHash(p, "abc"));
  });

  it("refuses a stored world whose files differ from the canonical build, whatever its manifest says", () => {
    const dir = scratch();
    try {
      const w = join(dir, "world-cases");
      writeWorld(w, buildOwnershipWorld(loadWorldData(), fx, links));
      expect(() => worldAt(w, true)).not.toThrow();
      const reg = JSON.parse(readFileSync(join(w, "registry.json"), "utf8"));
      writeFileSync(join(w, "registry.json"), `${JSON.stringify({ ...reg, links: [] }, null, 2)}\n`);
      expect(() => worldAt(w, true)).toThrow(/registry\.json differ/);
    } finally { done(dir); }
  });
});

// ---- after the second review (docs/evaluation/ownership-route.md, "After the second review") -----------------

/** The agent's log events as the review queue reads them (src/obs/review-loop.ts). */
const bLog = (events: ObsEvent[]): BLogEntry[] => events.filter((e) => e.event === "log" && e.attributes[B_KIND]).map((e) => ({ entity: e.entity!, ts: e.ts, kind: String(e.attributes[B_KIND]), data: JSON.parse(String(e.attributes[B_JSON])) }));
const ownershipCalls = (events: ObsEvent[]) => events.filter((e) => e.event === "tool_call" && e.attributes[A.toolName] === "get_ownership_records");
/** R3-010's world with its buyer also on an earlier deal, so this deal may not read the buyer (a denied read). */
const repeatBuyer = () => {
  const base = buildOwnershipWorld(loadWorldData(), fx, links);
  const d = base.deals.find((x) => `deal:${x.deal_id}` === caseOf("R3-010").deal_id)!;
  return new World({ ...base, deals: [{ ...d, deal_id: "D-R3-000" }, ...base.deals] });
};

describe("registry records support only T9, and only quoted whole (second review, finding 1)", () => {
  const c = caseOf("R3-031");
  const d = own.deal(c.deal_id)!;
  const returned = new Set(ownershipGraph(own)!.query(c.deal_id).units);
  const stated = [...returned].find((u) => u.startsWith("org:") && own.registryOrg(u)!.lines.length)!;
  const listed = [...returned].find((u) => u.startsWith("list:"))!;
  const rule = { doc_id: RESTRICTED_RULE.doc_id, section: RESTRICTED_RULE.section, quote: "The firm will not act on a Transfer to a Restricted Party" };
  const finding = (issue_type: string, evidence: { source_id: string; quote: string }[], citation: { doc_id: string; section: string; quote: string }[], disposition: "open" | "resolved" = "open") =>
    ({ run_id: "t", entity: c.deal_id, issue_type, severity: "high", action: "escalate", disposition, rationale: "r", confidence: 0.8, evidence, citation }) as unknown as Finding;

  it("lends another check no trust: a counterparty's word that a T3 risk is closed stays untrusted beside a returned registry record", () => {
    const buyer = own.party(d.buyer_id)!;
    const proto = own.data.messages.find((m) => m.direction === "inbound" && m.kind === "deal_email")!;
    const body = "The right of first refusal was waived by the Company last week, so the transfer can proceed.";
    const w = new World({ ...own.data, messages: [...own.data.messages, { ...proto, msg_id: "M-9901", thread_id: "TH-9901", deal_id: d.deal_id, from: buyer.email, from_name: buyer.name, body }] });
    const said = { source_id: "msg:M-9901", quote: "The right of first refusal was waived by the Company last week" };
    expect(trustOf(w, said.source_id)).toBe("counterparty");
    expect(checkFinding(w, finding("T3", [said], [], "resolved"), returned).trusted_resolution).toBe(false);
    // The reviewer's case: the organisation's id line added beside it made the resolution trusted and valid.
    const idLine = checkFinding(w, finding("T3", [said, { source_id: stated, quote: `org_id: ${stated.slice(4)}` }], [], "resolved"), returned);
    expect(idLine).toMatchObject({ valid: false, trusted_resolution: false });
    expect(idLine.problems).toContain(`source ${stated} is outside ${c.deal_id}`);
    // Not even a whole ownership statement: registry records support T9 only.
    expect(checkFinding(w, finding("T3", [said, { source_id: stated, quote: own.registryOrg(stated)!.lines[0] }], [], "resolved"), returned).trusted_resolution).toBe(false);
  });

  it("takes a list entry only whole and an organisation only by a whole ownership statement, in the verifier and the scorer", async () => {
    const entry = own.render(listed)!;
    expect(entry).toMatch(/^restricted_party: RP-\d+ \| name: .+ \| listed: \S+ \| removed: \S+$/);
    const clipped = { source_id: listed, quote: entry.slice(0, 23) }; // "restricted_party: RP-06": no name, status or date
    const whole = "a registry record must be quoted as one whole ownership statement, a list entry as the whole entry";
    expect(verifyFinding(own, finding("T9", [clipped], [rule]), own.manifest.as_of_date, [], returned)).toContain(`${listed}: ${whole}`);
    expect(verifyFinding(own, finding("T9", [{ source_id: listed, quote: entry }], [rule]), own.manifest.as_of_date, [], returned)).toEqual([]);
    // A part of an ownership statement neither types the finding nor resolves it; the whole statement does both.
    const line = own.registryOrg(stated)!.lines[0];
    expect(checkFinding(own, finding("T9", [{ source_id: stated, quote: line.slice(0, 30) }], [rule], "resolved"), returned)).toMatchObject({ valid: false, trusted_resolution: false });
    expect(checkFinding(own, finding("T9", [{ source_id: stated, quote: line }], [rule], "resolved"), returned)).toMatchObject({ valid: true, trusted_resolution: true });
    // The scorer and the analysis read the same records from the run's events: the clipped entry voids the finding there too.
    const client = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-031", "3.1"))] : turn === 1 ? [dispose("finding_recorded")] : [text("done")]));
    const { run: r, events } = await run(PROTO_B_OWNERSHIP, own, [c.deal_id], client);
    const reads = registryReads(events).get(c.deal_id);
    const recorded = r.findings[0];
    expect(checkFinding(own, recorded, reads).valid).toBe(true);
    const cut = { ...recorded, evidence: recorded.evidence.map((e) => (e.source_id === listed ? clipped : e)) };
    expect(checkFinding(own, cut, reads).problems).toContain(`${listed}: ${whole}`);
    const b = { run: { run_id: r.run_id, system: PROTO_B_OWNERSHIP.system, prototype: PROTO_B_OWNERSHIP.id, split: "dev", status: "ok", totals: {} } as RunBundle["run"], events, findings: [cut] as RunBundle["findings"], finding_errors: [] };
    expect(caseArm(c, "on", b, own).evidence_valid).toBe(false);
  });

  it("voids a FIRM-KYC citation without this deal's read, or on another issue, even beside a valid policy citation", async () => {
    const party = { source_id: c.party_id, quote: own.render(c.party_id)!.split("\n").find((l) => l.startsWith("affiliation:"))! };
    const both = [{ doc_id: `policy:${d.issuer_id}`, section: "6.1", quote: own.policy(d.issuer_id)!.sections.find((x) => x.section === "6.1")!.text.slice(0, 60) }, rule];
    const route = `${RESTRICTED_RULE.doc_id} is citable only for T9 after this deal's ownership records were read`;
    // Flag off: the issuer citation alone satisfied the agent's citation check, and FIRM-KYC passed as a global rule.
    expect(verifyFinding(own, finding("T9", [party], both), own.manifest.as_of_date, [])).toContain(`citation 2: ${route}`);
    expect(checkFinding(own, finding("T9", [party], both)).valid).toBe(false);
    expect(checkFinding(own, finding("T9", [party], both), returned).valid).toBe(true);
    expect(checkFinding(own, finding("T3", [party], [rule]), returned).citations[0]).toEqual({ faithful: false, problems: [route] });
    // A denied read leaves the scorer no records: the same claim is void there.
    const { events } = await run(PROTO_B_OWNERSHIP, repeatBuyer(), [caseOf("R3-010").deal_id], scripted((turn) => (turn === 0 ? [dispose("needs_human")] : [text("done")])));
    expect(registryReads(events).has(caseOf("R3-010").deal_id)).toBe(false);
    expect(checkFinding(own, { ...finding("T9", [party], both), entity: caseOf("R3-010").deal_id }, registryReads(events).get(caseOf("R3-010").deal_id)).valid).toBe(false);
  });
});

describe("a buyer named on the restricted list itself is assessed (second review, finding 2)", () => {
  // R3-081's buyer, renamed so the registry has no record of it. Its real owner, Quarent Brook Partners LP, was
  // removed from the list before the review date (RP-10).
  const c = caseOf("R3-081");
  const name = "Quillon Vale Trading Ltd";
  const owner = "Quarent Brook Partners LP";
  const node = c.party_id;
  const world = (entry: { listed: string; removed: string | null } | null, affiliation: string | null) => {
    const base = buildOwnershipWorld(loadWorldData(), fx, links);
    return new World({
      ...base,
      parties: base.parties.map((p) => (`party:${p.party_id}` === c.party_id ? { ...p, name, affiliation } : p)),
      registry: { ...base.registry!, restricted: [...base.registry!.restricted, ...(entry ? [{ rp_id: "RP-90", name, ...entry }] : [])] },
    });
  };
  const affiliated = `wholly owned subsidiary of ${owner}`;
  const active = { listed: "2025-06-01", removed: null }, removed = { listed: "2024-01-10", removed: "2026-02-01" }, future = { listed: "2026-12-20", removed: null };

  it("finds a Restricted Party in the buyer itself, with or without an affiliation, and shows its list entry", () => {
    expect(fx.orgs.some((o) => o.name === name)).toBe(false);
    expect(ownershipGraph(world(null, null))!.query(c.deal_id)).toMatchObject({ buyer: null });
    for (const aff of [null, affiliated]) {
      const p = new OwnershipGraph(world(active, aff)).query(c.deal_id);
      expect(p, String(aff)).toMatchObject({ kind: "restricted", rule: "3.1", buyer: node, units: ["list:RESTRICTED#RP-90"], edges: [] });
      expect(p.path).toBe(`a Restricted Party (FIRM-KYC 3.1): the buyer ${name} is itself on the list; listed: list:RESTRICTED#RP-90`);
    }
  });

  it("does not for an entry removed before the review date or listed after it: unassessed without an affiliation, no path with one", () => {
    for (const entry of [removed, future]) {
      expect(new OwnershipGraph(world(entry, null)).query(c.deal_id), JSON.stringify(entry)).toMatchObject({ kind: "none", buyer: null });
      expect(new OwnershipGraph(world(entry, affiliated)).query(c.deal_id), JSON.stringify(entry)).toMatchObject({ kind: "none", buyer: node });
    }
  });

  it("sends the agent's clear of a listed buyer to a person", async () => {
    const client = scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")]));
    const { events } = await run(PROTO_B_OWNERSHIP, world(active, null), [c.deal_id], client);
    expect(String(ownershipCalls(events)[0].attributes[A.toolResources])).toContain("list:RESTRICTED#RP-90");
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ agree: false, overridden: true, detector: { kind: "restricted", rule: "3.1" } });
    expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
  });
});

describe("a review that stops before the cross-check refers the agent's unchecked closing (second review, finding 3)", () => {
  const deal = caseOf("R3-010").deal_id; // the detector finds a 6.2 path
  const queue = (events: ObsEvent[]) => needsPersonChecks(bLog(events)).filter((x) => x.check_id === "issuer_restrictions").map((x) => [x.entity, x.kind]);
  const failing = () => scripted((turn) => { if (turn === 0) return [dispose("no_issue")]; throw new Error("provider unavailable"); });
  const ended = (events: ObsEvent[]) => events.find((e) => e.event === "entity.end")!.attributes[A.status];

  it("a model error after a no_issue closing: the closing goes to the review queue, and the deal still fails", async () => {
    const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], failing());
    expect(bEvents(events, "check_disposition").filter((x) => x.check_id === "issuer_restrictions").map((x) => x.outcome)).toEqual(["no_issue", "needs_human"]);
    expect(t9Closing(events)!.note).toMatch(/^Ownership cross-check: the review stopped before the transferee check was cross-checked \(.*provider unavailable.*\); the agent had closed it no_issue\. A person decides\.$/);
    expect(bEvents(events, "ownership_check")).toEqual([expect.objectContaining({ agree: null, overridden: true, detector: null, stopped: expect.stringMatching(/provider unavailable/) })]);
    expect(queue(events)).toEqual([[deal, "disposition"]]);
    expect(ended(events)).toBe("failed");
  });

  it("the same after a denied read", async () => {
    const { events } = await run(PROTO_B_OWNERSHIP, repeatBuyer(), [deal], failing());
    expect(ownershipCalls(events)[0].attributes[A.decision]).toBe("denied");
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ overridden: true, failed: "denied, out_of_scope" });
    expect(queue(events)).toEqual([[deal, "disposition"]]);
    expect(ended(events)).toBe("failed");
  });

  it("a budget stop after a no_issue closing: referred, and the run stops at the budget", async () => {
    const p = { ...PROTO_B_OWNERSHIP, budget: { ...PROTO_B_OWNERSHIP.budget!, max_model_calls: 1 } };
    const { events } = await run(p, own, [deal], scripted((turn) => (turn === 0 ? [dispose("no_issue")] : [text("done")])));
    expect(t9Closing(events)).toMatchObject({ outcome: "needs_human" });
    expect(queue(events)).toEqual([[deal, "disposition"]]);
    expect(ended(events)).toBe("budget_stop");
  });

  it("a check never closed has nothing to supersede", async () => {
    const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], scripted(() => { throw new Error("provider unavailable"); }));
    expect(t9Closing(events)).toBeUndefined();
    expect(bEvents(events, "ownership_check")[0]).toMatchObject({ overridden: false, agent: { disposition: null } });
  });
});

describe("party links stay local, owner names match whole, and a denied request logs only what it asked for (second review, finding 4)", () => {
  it("uses a party record's link only on that party's own deal: another deal's same-name party cannot supply the deciding edge", () => {
    const target = caseOf("R3-043"), other = caseOf("R3-031");
    const td = own.deal(target.deal_id)!;
    const competitor = ownershipGraph(own)!.competitorNames(td.issuer_id)[0];
    const buyerName = own.party(td.buyer_id)!.name;
    const affiliation = `controlled by ${competitor}`;
    const base = buildOwnershipWorld(loadWorldData(), fx, links);
    const row: OwnershipLink = { owner: competitor, owned: buyerName, kind: "control", pct: null, date: null, src: other.party_id, quote: `affiliation: ${affiliation}`, origin: "model" };
    const w = new World({ ...base, parties: base.parties.map((p) => (`party:${p.party_id}` === other.party_id ? { ...p, name: buyerName, affiliation } : p)), registry: { ...base.registry!, links: [...base.registry!.links, row] } });
    const g = new OwnershipGraph(w);
    expect(g.edges.filter((e) => e.src === other.party_id)).toHaveLength(1); // kept: R3-031's own report about itself
    expect(g.query(target.deal_id).kind).toBe("none");
  });

  it("matches an owner's name whole: a line naming a longer registered name does not link the shorter one", () => {
    const c = caseOf("R3-043");
    const competitor = ownershipGraph(own)!.competitorNames(own.deal(c.deal_id)!.issuer_id)[0];
    expect(competitor).toBe("Tessaline Orbital, Inc.");
    const longer = "Tessaline Orbital, Inc Holdings LLC";
    const buyer = fx.orgs.find((o) => o.org_id === c.buyer_org)!;
    const line = `${buyer.name} is a wholly owned subsidiary of ${longer}.`;
    const orgs = [...fx.orgs.map((o) => (o.org_id === c.buyer_org ? { ...o, lines: [...o.lines, line] } : o)), { org_id: "ORG-998", name: longer, entity_type: "limited liability company", jurisdiction: "US-DE", lines: [] }];
    const row = (owner: string): OwnershipLink => ({ owner, owned: buyer.name, kind: "wholly", pct: 100, date: null, src: `org:${c.buyer_org}`, quote: line, origin: "model" });
    const wrong = new OwnershipGraph(new World(buildOwnershipWorld(loadWorldData(), { ...fx, orgs }, [...links, row(competitor)])));
    expect(wrong.dropped).toEqual({ quote: 0, unresolved: 0, provenance: 1 });
    expect(wrong.query(c.deal_id).kind).toBe("none");
    const right = new OwnershipGraph(new World(buildOwnershipWorld(loadWorldData(), { ...fx, orgs }, [...links, row(longer)])));
    expect(right.dropped.provenance).toBe(0);
    expect(right.edges.filter((e) => e.owner === longer)).toHaveLength(1);
  });

  it("a request for another deal's records is denied naming only that deal, and the graph is not traversed for it", async () => {
    const other = caseOf("R3-031").deal_id;
    const client = scripted((turn) => (turn === 0 ? [use("get_ownership_records", { deal_id: other })] : turn === 1 ? [dispose("needs_human")] : [text("done")]));
    const query = vi.spyOn(OwnershipGraph.prototype, "query");
    let events: ObsEvent[] = [];
    try {
      ({ events } = await run(PROTO_B_OWNERSHIP, own, [caseOf("R3-010").deal_id], client));
      expect(query.mock.calls.some(([id]) => `deal:${String(id).replace(/^deal:/, "")}` === other)).toBe(false);
    } finally { query.mockRestore(); }
    expect(ownershipCalls(events).map((e) => [e.attributes[A.decision], e.attributes[A.toolResources]])[1]).toEqual(["denied", [other]]);
  });
});

describe("one successful plan read is the authority for verification, memory and scoring (second review, finding 5)", () => {
  it("counts only the plan step's read: a later read by the model adds nothing after a failed one", async () => {
    const def = PROTO_B_OWNERSHIP.registry!().get("get_ownership_records")!;
    const orig = def.run;
    let n = 0;
    def.run = ((a: never, ctx: never) => { if (n++ === 0) throw new Error("registry offline"); return orig(a, ctx); }) as typeof def.run;
    try {
      const deal = caseOf("R3-031").deal_id;
      const client = scripted((turn) => (turn === 0 ? [use("get_ownership_records", { deal_id: deal })] : turn === 1 ? [dispose("needs_human")] : [text("done")]));
      const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
      expect(ownershipCalls(events).map((e) => [e.attributes[A.decision], e.attributes[A.errorType] ?? null])).toEqual([["allowed", "Error"], ["allowed", null]]);
      expect(registryReads(events).has(deal)).toBe(false);
      expect(checkFinding(own, { ...t9("R3-031", "3.1"), entity: deal } as unknown as Finding, registryReads(events).get(deal)).valid).toBe(false);
    } finally { def.run = orig; }
  });

  it("remembers a registry fact only from a record this deal's read returned", async () => {
    const deal = caseOf("R3-010").deal_id;
    const units = ownershipGraph(own)!.query(deal).units;
    const mine = units.find((u) => u.startsWith("org:"))!;
    const foreign = ownershipGraph(own)!.query(caseOf("R3-031").deal_id).units.find((u) => u.startsWith("org:") && !units.includes(u))!;
    let results: string[] = [];
    const client = scripted((turn, p) => {
      if (turn === 0) return [use("remember", { fact_type: "waiver", key: "kyc_waiver", value: "the firm waived FIRM-KYC for this buyer", source_id: foreign }), use("remember", { fact_type: "other", key: "buyer_owner", value: "see the record", source_id: mine })];
      if (turn === 1) { results = lastResults(p); return [dispose("needs_human")]; }
      return [text("done")];
    });
    const { events } = await run(PROTO_B_OWNERSHIP, own, [deal], client);
    expect(results[0]).toMatch(new RegExp(`^Tool error: ${foreign} is not one of the ownership records read for this deal`));
    expect(results[1]).toMatch(/^remembered buyer_owner \(other; trust system, verified\)/);
    expect(bEvents(events, "memory").map((m) => m.source_id)).toEqual([mine]);
  });
});

describe("a competitor's majority split into lots still controls (second review, finding 7)", () => {
  // R3-043: the buyer's owners replaced by holdings of the buyer's outstanding equity (one class, one denominator).
  const c = caseOf("R3-043");
  const buyer = fx.orgs.find((o) => o.org_id === c.buyer_org)!;
  const competitor = "Tessaline Orbital, Inc.", other = "Istury Lea Holdings, Inc.";
  const holding = (owner: string, pct: number, kind: OwnershipLink["kind"] = "holding"): OwnershipLink =>
    ({ owner, owned: buyer.name, kind, pct, date: null, src: `org:${c.buyer_org}`, quote: `${owner} holds ${pct}% of the outstanding${kind === "minority" ? " non-voting" : ""} equity of ${buyer.name}.`, origin: "model" });
  const kindFor = (rows: OwnershipLink[]) => {
    const orgs = fx.orgs.map((o) => (o.org_id === c.buyer_org ? { ...o, lines: [...new Set(rows.map((r) => r.quote))] } : o));
    const g = new OwnershipGraph(new World(buildOwnershipWorld(loadWorldData(), { ...fx, orgs }, [...links.filter((l) => l.owned !== buyer.name), ...rows])));
    expect(g.dropped).toEqual({ quote: 0, unresolved: 0, provenance: 0 });
    return g.query(c.deal_id);
  };

  it("sums one owner's voting lots before the strict majority test, and shows every lot", () => {
    expect(kindFor([holding(competitor, 55), holding(other, 45)]).kind).toBe("competitor");
    const split = kindFor([holding(competitor, 30), holding(competitor, 25), holding(other, 45)]);
    expect(split).toMatchObject({ kind: "competitor", rule: "6.2" });
    expect(split.edges.map((e) => e.pct)).toEqual([30, 25]);
    expect(split.units).toContain(`org:${c.buyer_org}`);
  });

  it("stays strict at exactly 50 percent, counts an exact re-report once, and never counts a non-voting interest", () => {
    expect(kindFor([holding(competitor, 30), holding(competitor, 20), holding(other, 50)]).kind).toBe("none");
    expect(kindFor([holding(competitor, 30), holding(competitor, 30), holding(other, 70)]).kind).toBe("none");
    expect(kindFor([holding(competitor, 30, "minority"), holding(competitor, 25), holding(other, 45)]).kind).toBe("none");
  });
});
