/**
 * Section addresses (src/prototypes/proto-b/addresses.ts): the agreement's own clause
 * numbers against the index's section ids, duplicate numbering, and the verifier's
 * address hint for a rejected citation (realism.md, iteration 8). The agreement texts
 * here are written for the test; no CUAD or EDGAR text is used.
 */
import { describe, expect, it } from "vitest";
import { addressHint, addressMap, addressWarnings, aliasesOf, isDescendant, ownNumbers } from "../src/prototypes/proto-b/addresses.js";
import { renderHits, type ClauseHit } from "../src/prototypes/proto-b/clause-search.js";
import { verifyFinding } from "../src/prototypes/proto-b/tools.js";
import type { IssuerPolicy, WorldData } from "../src/world/types.js";
import { World } from "../src/world/world.js";
import { world } from "./helpers.js";

const FLAT = "13. TRANSFERS BY US We may assign this Agreement without your consent. 14. TRANSFERS BY YOU 14.1. Definition of Transfer. \"Transfer\" means to sell or assign any interest. 14.2. No Transfer without Our Consent. You may not Transfer without our prior written consent, except as provided in Sections 14.3 through 14.8 and Section 5.1.2 [Training].";
const FORM = "the Holder must first offer the shares to the Company, which may, by giving written notice to the Holder, elect to purchase all of the shares within 30 days.";
const policy: IssuerPolicy = {
  doc_id: "policy:REAL-T01", issuer_id: "REAL-T01", title: "Test plan", effective_date: "2020-01-01",
  sections: [
    { section: "preamble", heading: "TABLE OF CONTENTS", text: "TABLE OF CONTENTS 5.3 Right of First Refusal 13. Transfers" },
    { section: "5.3", heading: "5.3 Right of First Refusal", text: "5.3 Right of First Refusal. Shares issued under the Plan are subject to the Company's right of first refusal." },
    { section: "5.3/p2", heading: "5.3 Right of First Refusal (continued)", text: `EXHIBIT A, FORM OF EXERCISE AGREEMENT 5.3 Company's Right of First Refusal. Before any transfer, ${FORM}` },
    { section: "13", heading: "13. TRANSFERS BY US", text: FLAT },
    { section: "20", heading: "20. EXHIBIT B", text: `EXHIBIT B, SECOND COPY OF THE FORM 5.3 Company's Right of First Refusal. Before any transfer, ${FORM}` },
  ],
};
const realWorld = new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "t" }, playbook: "", issuers: [], policies: [policy], parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [] } as unknown as WorldData);

describe("ownNumbers", () => {
  it("reads the agreement's inline headings in a flat text, not its cross-references", () => {
    expect(ownNumbers(FLAT)).toEqual(["13", "14", "14.1", "14.2"]);
    expect(ownNumbers("as set out in Section 14.3 [Transfer], under 5.1 Rules and Sections 6.2 and 6.3 Notice, or $1.5 Million")).toEqual([]);
  });
  it("gives aliases only where the index id is not the agreement's own number", () => {
    expect(aliasesOf("13", FLAT)).toEqual(["14", "14.1", "14.2"]);
    expect(aliasesOf("14.2", "14.2 No Transfer. You may not transfer without consent.")).toEqual([]);
  });
  it("finds no alias in any synthetic policy section, so B's synthetic renderings do not change", () => {
    const withAliases = world.data.policies.flatMap((p) => p.sections.filter((s) => aliasesOf(s.section, s.text).length).map((s) => `${p.issuer_id} ${s.section}`));
    expect(withAliases).toEqual([]);
    expect(world.data.policies.flatMap((p) => addressWarnings(p))).toEqual([]);
  });
});

describe("addressMap", () => {
  it("maps each own number to the index sections that print it and warns on repeated numbering, ignoring the table of contents", () => {
    const m = addressMap(policy);
    expect(m.byNumber.get("14.1")).toEqual(["13"]);
    expect(m.byNumber.get("5.3")).toEqual(["5.3", "5.3/p2", "20"]);
    expect(m.duplicates.map((d) => d.number)).toEqual(["5.3"]);
    expect(addressWarnings(policy)[0]).toContain("clause number 5.3 is printed as a heading in 3 index sections (5.3, 5.3/p2, 20)");
  });
  it("knows parts and numbered sub-sections as descendants", () => {
    expect(isDescendant("5.3/p2", "5.3")).toBe(true);
    expect(isDescendant("5.3.1", "5.3")).toBe(true);
    expect(isDescendant("5.3.1/p2", "5.3")).toBe(true);
    expect(isDescendant("5.30", "5.3")).toBe(false);
    expect(isDescendant("5.3", "5.3")).toBe(false);
    expect(isDescendant("5.3/p2", "5.3/p3")).toBe(false);
  });
});

describe("addressHint (B's verifier)", () => {
  const cite = (section: string, quote: string) => ({ doc_id: "policy:REAL-T01", section, quote });
  it("rejects a parent-section citation whose quote sits in a part of it, naming the part (and the other copy)", () => {
    expect(addressHint(realWorld, cite("5.3", FORM))).toBe("the quote is in index sections 5.3/p2, 20 (the agreement repeats this text): cite that section id");
    const once = "Shares issued under the Plan are subject to the Company's right of first refusal.";
    expect(addressHint(realWorld, cite("5.3/p2", once))).toBe("the quote is in index section 5.3: cite that section id");
  });
  it("names the sub-section when only a descendant of the cited section holds the quote", () => {
    const w = new World({ ...realWorld.data, policies: [{ ...policy, sections: [...policy.sections, { section: "13.4", heading: "13.4 Notice", text: "13.4 Notice. Every notice under this Article must be in writing and signed." }] }] } as WorldData);
    expect(addressHint(w, cite("13", "Every notice under this Article must be in writing"))).toBe("the quote is in sub-section 13.4 of 13, not in 13 itself: cite 13.4");
  });
  it("explains that a cited number is the agreement's own, and where it is indexed", () => {
    expect(addressHint(realWorld, cite("14.2", "You may not Transfer without our prior written consent"))).toBe("14.2 is the agreement's own clause number, not an index id; it is printed inside index section 13; the quote is in index section 13: cite that section id");
  });
  it("says nothing for a faithful citation or a quote that is nowhere in the policy", () => {
    expect(addressHint(realWorld, cite("13", "You may not Transfer without our prior written consent"))).toBeNull();
    expect(addressHint(realWorld, cite("13", "a sentence that this agreement never contains"))).toBeNull();
  });
  it("is part of B's verifyFinding on the synthetic world: a quote cited under the wrong section gets the section that holds it", () => {
    const d = world.deals().find((x) => x.issuer_id)!;
    const p = world.policy(`policy:${d.issuer_id}`)!;
    const [a, b] = [p.sections[2], p.sections[3]];
    const quote = b.text.split(/(?<=\.)\s/)[0];
    const f = { entity: `deal:${d.deal_id}`, issue_type: "T9" as const, severity: "critical" as const, evidence: [{ source_id: `deal:${d.deal_id}`, quote: `gross_usd: ${world.render(`deal:${d.deal_id}`)!.split("\n").find((l) => l.startsWith("gross_usd:"))!.slice(11)}` }], citation: [{ doc_id: p.doc_id, section: a.section, quote }], action: "escalate" as const };
    const problems = verifyFinding(world, f, world.manifest.as_of_date, []).join(" ");
    expect(problems).toContain("quote not found verbatim");
    expect(problems).toContain(`the quote is in index section ${b.section}: cite that section id`);
  });
});

describe("renderHits with the agreement's own numbering", () => {
  const hit = (section: string, text: string): ClauseHit => ({ doc_id: "policy:REAL-T01", issuer_id: "REAL-T01", section, heading: text.slice(0, 20), text, score: -1 });
  it("prints the agreement's own numbers above a section that holds them, and nothing extra otherwise", () => {
    expect(renderHits([hit("13", FLAT)])).toContain("(the agreement's own clause numbers printed in this section: 14, 14.1, 14.2; cite it as section 13)\n13. TRANSFERS BY US");
    const plain = hit("14.2", "14.2 No Transfer. You may not transfer without consent.");
    expect(renderHits([plain])).toBe(`[policy:REAL-T01 section 14.2] ${plain.heading}\n${plain.text}\n\nCite a section as {"doc_id": "policy:REAL-T01", "section": "<section>", "quote": "<a verbatim sentence of at least 20 characters from that section>"}.`);
  });
});

// ---- the none check (none-check.ts) ---------------------------------------------------

import type Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../src/harness/harness.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch } from "../src/prototypes/proto-b/clause-search.js";
import { broaderQuery, definitionSections, groupsOf, secondLook, secondLookMessage } from "../src/prototypes/proto-b/none-check.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { B_JSON, B_KIND } from "../src/prototypes/proto-b/state.js";
import { freshDb } from "./helpers.js";

const defsPolicy: IssuerPolicy = {
  doc_id: "policy:REAL-T02", issuer_id: "REAL-T02", title: "Test agreement", effective_date: "2020-01-01",
  sections: [
    { section: "1", heading: "1. Definitions", text: "1. Definitions. \"Affiliate\" means a person under common ownership. \"Controlling Interest\" means more than half of the voting power of Franchisee." },
    { section: "2", heading: "2. Fees", text: "2. Fees. Franchisee pays a monthly fee." },
    { section: "3", heading: "3. Ownership", text: "3. Ownership. No person may acquire a Controlling Interest in Franchisee without our prior written approval." },
    { section: "4", heading: "4. Assignment", text: "4. Assignment. Franchisee may not assign this Agreement." },
    { section: "5", heading: "5. Exit", text: "5. Exit. \"Sale Event\" means a sale of all or substantially all of the assets of Franchisee." },
  ],
};
const defsWorld = new World({ ...realWorld.data, policies: [defsPolicy] } as WorldData);

describe("none check: the second look", () => {
  it("expands the query to the other words agreements use for each term group it touches", () => {
    expect(groupsOf("change of control merger acquisition sale substantially all assets stock control").map((g) => g.name)).toEqual(["transfer", "control"]);
    const q = broaderQuery("change of control merger");
    expect(q.startsWith("change of control merger ")).toBe(true);
    for (const t of ["controlling", "consolidation", "majority", "voting"]) expect(q).toContain(t);
    expect(broaderQuery("lobby carpet colour")).toBe("lobby carpet colour");
  });
  it("finds the section that defines a term of the group, else the Definitions section", () => {
    expect(definitionSections(defsWorld, "policy:REAL-T02", "change of control merger")).toEqual(["1", "5"]);
    expect(definitionSections(defsWorld, "policy:REAL-T02", "assign transfer consent")).toEqual(["1"]); // no Transfer definition: the Definitions heading
    expect(definitionSections(defsWorld, "policy:REAL-T02", "lobby carpet")).toEqual(["1"]);
  });
  it("shows only sections the model has not seen, and the message asks for a cite or a confirmed none", async () => {
    // B's keyword-only first search, so the second look has something to add.
    const search = await ClauseSearch.load(freshDb(), defsWorld);
    expect((await search.search("REAL-T02", "merger acquisition", 3)).map((h) => h.section)).not.toContain("3");
    const look = await secondLook(search, defsWorld, "REAL-T02", "merger acquisition", new Set(["4"]));
    expect(look.searched).toContain("3");
    expect(look.searched).not.toContain("4");
    expect(look.definitions).toEqual(look.searched.includes("1") ? [] : ["1"]);
    expect(secondLookMessage(look)).toContain("answer again with found false");
    const none = await secondLook(search, defsWorld, "REAL-T02", "change of control merger", new Set(["1", "2", "3", "4", "5"]));
    expect(none.text).toContain("found no section you have not already seen");
  });
});

describe("none check in B's dispose_check", () => {
  // A deal whose issuer policy shares no word with any plan query: every plan-step search finds nothing.
  const deal = "deal:D-006";
  const issuer = world.deal(deal)!.issuer_id;
  const odd: IssuerPolicy = { doc_id: `policy:${issuer}`, issuer_id: issuer, title: "Odd policy", effective_date: "2020-01-01", sections: [
    { section: "1", heading: "1 Lobby", text: "1 Lobby. The lobby carpet is blue." },
    { section: "2", heading: "2 Definitions", text: "2 Definitions. \"Lobby\" means the entrance hall." },
  ] };
  const oddWorld = new World({ ...world.data, policies: world.data.policies.map((p) => (p.issuer_id === issuer ? odd : p)) } as WorldData);
  let n = 0;
  const use = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_n${++n}`, name, input }) as unknown as Anthropic.ContentBlock;
  const checks = buildPlan(oddWorld, deal, oddWorld.manifest.as_of_date).checks;
  const disposeAll = () => checks.map((c) => use("dispose_check", { check_id: c.id, outcome: "no_issue", note: "checked in a test script" }));
  it("returns a no_issue on a policy check whose plan search found nothing, once, with the second look's sections", async () => {
    const results: string[][] = [];
    const client = { messages: { create: async (p: Anthropic.MessageCreateParamsNonStreaming) => {
      const turn = p.messages.filter((m) => m.role === "assistant").length;
      const last = p.messages.at(-1)!;
      results.push((Array.isArray(last.content) ? last.content : []).filter((b) => b.type === "tool_result").map((b) => String((b as Anthropic.ToolResultBlockParam).content)));
      const content = turn < 2 ? disposeAll() : [{ type: "text", text: "done" } as unknown as Anthropic.ContentBlock];
      return { id: `m${turn}`, type: "message", role: "assistant", model: p.model, content, stop_reason: turn < 2 ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
    } } };
    const mem = new MemorySink();
    await runPrototype(PROTO_B, { world: oddWorld, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("n") }), entities: [deal], split: "dev", git_sha: "test", client });
    const ev = (k: string) => mem.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === k).map((e) => JSON.parse(String(e.attributes[B_JSON])));
    const policyChecks = checks.filter((c) => c.policy_query).map((c) => c.id);
    expect(policyChecks.length).toBeGreaterThan(0);
    expect(ev("none_check").map((x) => x.check_id).sort()).toEqual([...policyChecks].sort());
    // Nothing matches in other words either; the second look still shows the Definitions section.
    expect(ev("none_check").every((x) => x.searched.length === 0 && x.definitions.includes("2"))).toBe(true);
    // Turn 1's results: every policy check was sent back once with the second look; turn 2's: all accepted.
    expect(results[1].filter((r) => r.includes("Before \"no such clause\" is accepted")).length).toBe(policyChecks.length);
    expect(results[2].every((r) => r.includes("closed (no_issue)"))).toBe(true);
    expect(ev("coverage")[0]).toMatchObject({ open: [] });
  });
  it("never fires on the synthetic policies: every plan-step search there finds a section", async () => {
    const search = await ClauseSearch.load(freshDb(), world);
    for (const d of world.deals()) for (const c of buildPlan(world, `deal:${d.deal_id}`, world.manifest.as_of_date).checks) {
      if (c.policy_query) expect((await search.search(d.issuer_id, c.policy_query, 3)).length, `${d.deal_id} ${c.id}`).toBeGreaterThan(0);
    }
  });
});

// ---- hybrid search (clause-search.ts) ---------------------------------------------------

import { HYBRID, rrfFuse } from "../src/prototypes/proto-b/clause-search.js";

describe("hybrid search: BM25 on the query and on the query in other words, fused by rank", () => {
  const h = (section: string, score = -1): ClauseHit => ({ doc_id: "policy:X", issuer_id: "X", section, heading: section, text: section, score });
  it("RRF ranks a section both lists hold above one that heads only one list, and ignores raw scores", () => {
    const fused = rrfFuse([[h("a", -100), h("b"), h("c")], [h("d", -0.1), h("c"), h("b")]]).map((x) => x.section);
    expect(fused.slice(0, 2).sort()).toEqual(["b", "c"]);
    expect(fused).toEqual(["b", "c", "a", "d"]);
  });
  it("finds a clause written in other words that keyword search misses, and leaves keyword-only search as it was", async () => {
    const kw = await ClauseSearch.load(freshDb(), defsWorld, { hybrid: false });
    const hy = await ClauseSearch.load(freshDb(), defsWorld, HYBRID);
    expect((await kw.search("REAL-T02", "merger acquisition", 3)).map((x) => x.section)).not.toContain("3");
    expect((await hy.search("REAL-T02", "merger acquisition", 3)).map((x) => x.section)).toContain("3");
    // The union keeps the keyword top k whole and in order, and adds at most 2 sections after it, ranked after the last keyword hit.
    const k = await kw.search("REAL-T02", "assign fee merger", 2);
    const u = await hy.search("REAL-T02", "assign fee merger", 2);
    expect(k.length).toBe(2);
    expect(u.slice(0, k.length)).toEqual(k);
    expect(u.length - k.length).toBeGreaterThan(0);
    expect(u.length - k.length).toBeLessThanOrEqual(2);
    expect(u.slice(k.length).every((x) => x.score === k.at(-1)!.score)).toBe(true);
    // RRF is the alternative fusion, kept for the comparison: it may reorder the keyword list.
    const r = await ClauseSearch.load(freshDb(), defsWorld, { hybrid: true, fusion: "rrf" });
    expect((await r.search("REAL-T02", "merger acquisition", 3)).map((x) => x.section)).toContain("3");
    // A query that touches no term group is one keyword search either way.
    expect(await hy.search("REAL-T02", "monthly fee", 3)).toEqual(await kw.search("REAL-T02", "monthly fee", 3));
  });
});

describe("B ships with the hybrid search off", () => {
  it("the default clause search is keyword only, the same ranking as plain BM25", async () => {
    const d = await ClauseSearch.load(freshDb(), world);
    expect(d.opts).toEqual({ hybrid: false });
    const q = "transfer notice delivered period begins right of first refusal period calendar business days investor secondary right waiver";
    expect(await d.search("ISS-03", q, 4)).toEqual(await d.bm25("ISS-03", q, 4));
  });
});
