import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { checkFinding } from "../src/findings/evidence.js";
import { ownershipGraph, OwnershipGraph, renderOwnershipRecords, RESTRICTED_RULE } from "../src/graph/ownership.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { A, type ObsEvent } from "../src/obs/events.js";
import type { MessagesClient } from "../src/obs/model.js";
import { inScope } from "../src/obs/permissions.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B, PROTO_B_OWNERSHIP } from "../src/prototypes/proto-b/agent.js";
import { B_JSON, B_KIND } from "../src/prototypes/proto-b/state.js";
import { verifyFinding } from "../src/prototypes/proto-b/tools.js";
import { loadSplits, loadWorldData } from "../src/world/load-node.js";
import { World } from "../src/world/world.js";
import { renderListEntry, renderOrg } from "../scripts/graph3/fixture.js";
import { EntityGraph, Sources, type Edge as R3Edge } from "../scripts/graph3/lib.js";
import { buildOwnershipWorld, caseRecords, loadRound3 } from "../scripts/ownership-route/world.js";
import { caseArm } from "../scripts/ownership-route/analyze.js";
import type { RunBundle } from "../src/scorer/score.js";
import { world as frozen } from "./helpers.js";

const { fx, links } = loadRound3();
const own = new World(buildOwnershipWorld(loadWorldData(), fx, links));
const caseOf = (id: string) => fx.cases.find((c) => c.case_id === id)!;
const dealOf = (id: string) => caseOf(id).deal_id.replace(/^deal:/, "");

describe("the ownership graph against graph round 3", () => {
  const g = ownershipGraph(own)!;
  const r3 = new EntityGraph(new Sources(fx), links as unknown as R3Edge[]);

  it("keeps every round 3 link: every quote is verbatim in the world's rendering of its record, every name resolves", () => {
    expect(g.dropped).toEqual({ quote: 0, unresolved: 0 });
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
    expect(inScope("org:ORG-001", { entity: `deal:${deal.deal_id}`, tools: [], capabilities: [] }, own)).toBe(true);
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

/** A T9 finding for a case, citing 6.2 of its issuer's policy or FIRM-KYC 3.1, with a registry or list quote. */
function t9(caseId: string, rule: "6.2" | "3.1") {
  const c = caseOf(caseId);
  const d = own.deal(c.deal_id)!;
  const buyerOrg = `org:${c.buyer_org}`;
  const cite = rule === "6.2"
    ? { doc_id: `policy:${d.issuer_id}`, section: "6.2", quote: "No Transfer may be made to a competitor of the Company or to any affiliate of a competitor." }
    : { doc_id: RESTRICTED_RULE.doc_id, section: RESTRICTED_RULE.section, quote: "The firm will not act on a Transfer to a Restricted Party" };
  const listed = fx.list.find((e) => e.removed === null)!;
  const ev = rule === "6.2"
    ? [{ source_id: c.party_id, quote: own.render(c.party_id)!.split("\n").find((l) => l.startsWith("affiliation:"))! }, { source_id: buyerOrg, quote: own.render(buyerOrg)!.split("\n").at(-1)! }]
    : [{ source_id: buyerOrg, quote: own.render(buyerOrg)!.split("\n").at(-1)! }, { source_id: `list:RESTRICTED#${listed.rp_id}`, quote: own.render(`list:RESTRICTED#${listed.rp_id}`)! }];
  return { issue_type: "T9", severity: "critical", evidence: ev, citation: [cite], action: "escalate", rationale: "scripted" };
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
    expect(checkFinding(own, r.findings[0]).valid).toBe(true);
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
    const wrong = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-010", "3.1"))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "scripted: registry and list records" })] : [text("done")]));
    const a = caseArm(caseOf("R3-010"), "off", bundle(PROTO_B, await run(PROTO_B, own, [caseOf("R3-010").deal_id], wrong)), own);
    expect(a).toMatchObject({ outcome: "cleared", false_clear: true, false_flag: true, correct: false, cross_check: null });
    const clean = scripted((turn) => (turn === 0 ? [use("record_finding", t9("R3-081", "3.1"))] : turn === 1 ? [use("dispose_check", { check_id: "issuer_restrictions", outcome: "finding_recorded", note: "scripted: registry and list records" })] : [text("done")]));
    const b = caseArm(caseOf("R3-081"), "off", bundle(PROTO_B, await run(PROTO_B, own, [caseOf("R3-081").deal_id], clean)), own);
    expect(b).toMatchObject({ truth: "clean", outcome: "cleared", false_clear: false, false_flag: true, correct: false });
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
    const removed = { rp_id: "RP-99", name: entry.name, listed: "2020-01-15", removed: "2021-01-15" };
    const list = [removed, ...fx.list.map((e) => (e === entry ? { ...e, name: ` ${e.name.toUpperCase()}.` } : e))];
    const w = new World(buildOwnershipWorld(loadWorldData(), { ...fx, list }, links));
    const p = new OwnershipGraph(w).query(dealOf("R3-031"));
    expect(p.kind).toBe("restricted");
    expect(p.units).toContain(listed);
    expect(p.units).not.toContain("list:RESTRICTED#RP-99");
  });
});
