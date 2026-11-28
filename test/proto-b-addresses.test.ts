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
