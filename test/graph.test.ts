/**
 * Graph experiment (src/graph/, docs/evaluation/graph-experiment.md): code extraction of
 * the link graph, the verbatim-quote check on every text edge, and the two stores (the
 * SQLite link table and the LadybugDB graph database) returning the same neighbours.
 * The policy texts here are written for the test, except the synthetic world's own.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPolicyGraph, numberPath, quoteAround, verifyEdges, type GraphEdge, type PolicyGraph } from "../src/graph/extract.js";
import { capByQuery, fullRanking } from "../src/graph/expand.js";
import { GraphDb } from "../src/graph/graph-db.js";
import { loadLinks, oneHop, reachable } from "../src/graph/link-table.js";
import { citeResultPath, modelEdgeProblems, nameMatches, rightsEdgesFile, tokens, wholeSection, worstCaseUsd } from "../src/graph/round2.js";
import { ClauseSearch } from "../src/prototypes/proto-b/clause-search.js";
import type { IssuerPolicy } from "../src/world/types.js";
import { freshDb, world } from "./helpers.js";

const policy: IssuerPolicy = {
  doc_id: "policy:TEST-01", issuer_id: "TEST-01", title: "Test agreement", effective_date: "2026-01-01",
  sections: [
    { section: "1", heading: "1. Definitions", text: '1. Definitions. "Change of Control" means a merger or a sale of substantially all assets. "Affiliate" has the meaning given in Section 1.2.' },
    { section: "1.2", heading: "1.2 Affiliates", text: "1.2 Affiliates. An entity controlling, controlled by or under common control with a party." },
    { section: "2", heading: "2. Transfer", text: "2. Transfer. No party may assign this Agreement without consent, subject to Section 3.1 and Section 145 of the General Corporation Law." },
    { section: "2/p2", heading: "2. Transfer (part 2)", text: "A Change of Control of a party is an assignment for this Section." },
    { section: "3", heading: "3. Termination", text: "3. Termination. Either party may terminate on a Change of Control (the \"CoC Termination\")." },
    { section: "3.1", heading: "3.1 Consent", text: "3.1 Consent. Consent may not be unreasonably withheld.\n3.1.4 Timing. Consent is given in writing within ten days." },
    { section: "4", heading: "4. Amendment", text: "4. Amendment. Section 3.1 is hereby amended and restated to read as set out below. See also Section 9.9." },
  ],
};

/** Section numbers the quote names after "Section", "Article", "Paragraph" or "Clause". */
function namedNumbers(quote: string): number[][] {
  const out: number[][] = [];
  for (const m of quote.matchAll(/\b(?:sections?|articles?|paragraphs?|clauses?)\s+((?:(?:\d+(?:\.\d+)*|[IVXLC]+)\b(?:\s*\([a-zA-Z0-9]{1,4}\))*(?:\s*(?:,|and|or|through|to|-|–)\s*)?)+)/gi)) {
    for (const t of m[1].matchAll(/\d+(?:\.\d+)*|\b[IVXLC]+\b/g)) {
      const np = numberPath(t[0]);
      if (np) out.push(np.path);
    }
  }
  return out;
}
const isPrefix = (a: number[], b: number[]) => a.length <= b.length && a.every((x, i) => x === b[i]);

/**
 * Text edges whose quote does not show what the edge claims, judged from the quote and the
 * target alone: a defines / uses quote contains its term; a refers / amends quote names a
 * section number that is the target, its ancestor or descendant, or a clause heading inside
 * the target's text. Rejects quotes that are verbatim but cut from the wrong words.
 */
function quotesNotShowingClaim(p: IssuerPolicy, edges: GraphEdge[]): GraphEdge[] {
  return edges.filter((e) => {
    if (e.basis !== "text") return false;
    const q = e.quote!.replace(/\s+/g, " ");
    if (e.kind === "defines" || e.kind === "uses") return !q.includes(e.dst);
    const target = numberPath(e.dst)?.path;
    if (!target) return !q.includes(e.dst);
    const targetText = p.sections.find((s) => s.section === e.dst)!.text;
    return !namedNumbers(q).some((w) => isPrefix(w, target) || isPrefix(target, w)
      || new RegExp(`(?:^|\\n)[ \\t]*(?:Section[ \\t]+)?${w.join("\\.")}(?!\\.?\\d)`).test(targetText));
  });
}

describe("buildPolicyGraph", () => {
  const g = buildPolicyGraph(policy);
  const has = (kind: string, src: string, dst: string) => g.edges.some((e) => e.kind === kind && e.src === src && e.dst === dst);

  it("extracts definitions, uses, cross-references, amendments and numbering", () => {
    expect(g.terms).toEqual(expect.arrayContaining(["Change of Control", "Affiliate", "CoC Termination"]));
    expect(has("defines", "1", "Change of Control")).toBe(true);
    expect(has("uses", "2/p2", "Change of Control")).toBe(true);
    expect(has("uses", "3", "Change of Control")).toBe(true);
    expect(has("refers", "1", "1.2")).toBe(true);
    expect(has("refers", "2", "3.1")).toBe(true);
    expect(has("amends", "4", "3.1")).toBe(true);
    expect(has("contains", "1", "1.2")).toBe(true);
    expect(has("contains", "3", "3.1")).toBe(true);
    expect(has("contains", "2", "2/p2")).toBe(true);
  });

  it("skips references into other documents and counts the ones it cannot place", () => {
    expect(g.stats.external_refs).toBe(1); // Section 145 of the General Corporation Law
    expect(g.stats.unresolved_refs).toBe(1); // Section 9.9 does not exist
    expect(g.edges.some((e) => e.dst === "145")).toBe(false);
  });

  it("gives every text edge a verbatim quote of at least 20 characters, and every edge comes from code", () => {
    expect(verifyEdges(policy, g.edges)).toEqual([]);
    expect(quotesNotShowingClaim(policy, g.edges)).toEqual([]);
    for (const e of g.edges) {
      expect(e.origin).toBe("code");
      if (e.basis === "text") expect(e.quote!.length).toBeGreaterThanOrEqual(20);
      else expect(e.kind).toBe("contains");
    }
  });

  it("rejects a fabricated edge whose quote is not in the source section", () => {
    const fake = { ...g.edges.find((e) => e.kind === "refers")!, quote: "subject to Section 3.1 in all respects" };
    expect(verifyEdges(policy, [fake])[0].problems).toContain("quote not found verbatim");
  });

  it("flags a verbatim quote cut from words that do not show the edge", () => {
    const refer = g.edges.find((e) => e.kind === "refers" && e.src === "2" && e.dst === "3.1")!;
    const def = g.edges.find((e) => e.kind === "defines" && e.dst === "Change of Control")!;
    const drifted = [{ ...refer, quote: "No party may assign this Agreement without consent" }, { ...def, quote: "a merger or a sale of substantially all assets" }];
    expect(verifyEdges(policy, drifted)).toEqual([]);
    expect(quotesNotShowingClaim(policy, drifted)).toEqual(drifted);
  });

  it("resolves a clause number written inside a larger indexed section", () => {
    const p2: IssuerPolicy = { ...policy, sections: [...policy.sections, { section: "5", heading: "5. Notices", text: "5. Notices. Notices follow the timing in Section 3.1.4 and Section 6.2." }] };
    const g2 = buildPolicyGraph(p2);
    // 3.1.4 is not an id; its heading sits inside indexed 3.1 (inner), which is also its ancestor.
    expect(g2.edges.find((e) => e.src === "5" && e.dst === "3.1")?.resolved).toBe("inner");
  });

  it("builds the synthetic world's policies with every quote verified", () => {
    for (const p of world.data.policies) {
      const pg = buildPolicyGraph(p);
      expect(verifyEdges(p, pg.edges)).toEqual([]);
      expect(quotesNotShowingClaim(p, pg.edges)).toEqual([]);
      expect(pg.stats.rejected_quotes).toBe(0);
    }
  });

  it("reads section numbering", () => {
    expect(numberPath("Article XII")?.path).toEqual([12]);
    expect(numberPath("14.7/p2")).toEqual({ path: [14, 7], part: 2 });
    expect(numberPath("1.01")?.path).toEqual([1, 1]);
    expect(numberPath("preamble")).toBeNull();
    expect(quoteAround("abc Section 3.1 def ghi jkl mno pqr", 4, 15).length).toBeGreaterThanOrEqual(20);
  });
});

describe("the two stores", () => {
  let graphs: PolicyGraph[];
  let gdb: GraphDb;
  const db = freshDb();
  beforeAll(async () => {
    graphs = [buildPolicyGraph(policy), ...world.data.policies.map((p) => buildPolicyGraph(p))];
    await loadLinks(db, graphs);
    gdb = await GraphDb.create(graphs);
  });
  afterAll(async () => { await gdb?.close(); });

  it("return the same one-hop neighbours, in the same order", async () => {
    const sql = await oneHop(db, "policy:TEST-01", ["2"]);
    expect(sql).toEqual(await gdb.oneHop("policy:TEST-01", ["2"]));
    const got = sql.map((n) => `${n.via}:${n.section}`);
    expect(got).toEqual(expect.arrayContaining(["refers:3.1", "child:2/p2"]));
    const part = (await oneHop(db, "policy:TEST-01", ["2/p2"])).map((n) => `${n.via}:${n.section}`);
    expect(part).toEqual(expect.arrayContaining(["definition:1", "parent:2"]));
    const def = (await oneHop(db, "policy:TEST-01", ["1"])).map((n) => `${n.via}:${n.section}`);
    expect(def).toEqual(expect.arrayContaining(["used_by:2/p2", "used_by:3", "refers:1.2"]));
    for (const p of world.data.policies) {
      const hits = p.sections.slice(1, 4).map((s) => s.section);
      expect(await oneHop(db, p.doc_id, hits)).toEqual(await gdb.oneHop(p.doc_id, hits));
    }
  });

  it("follow amendments both ways and parents", async () => {
    const n = (await oneHop(db, "policy:TEST-01", ["3.1"])).map((x) => `${x.via}:${x.section}`);
    expect(n).toEqual(expect.arrayContaining(["amended_by:4", "parent:3"]));
  });

  it("agree on multi-hop reachability (recursive CTE against variable-length match)", async () => {
    for (const d of [1, 2, 3]) expect(await reachable(db, "policy:TEST-01", ["4"], d)).toEqual(await gdb.reachable("policy:TEST-01", ["4"], d));
    expect((await reachable(db, "policy:TEST-01", ["4"], 1)).map((r) => r.section)).toEqual(["3.1"]);
  });

  it("never cross documents", async () => {
    const sameIds = world.data.policies.filter((p) => p.sections.some((s) => s.section === "3.1"));
    expect(sameIds.length).toBeGreaterThan(1);
    for (const p of sameIds) for (const nb of await oneHop(db, p.doc_id, ["3.1"])) expect(p.sections.some((s) => s.section === nb.section)).toBe(true);
    expect((await oneHop(db, "policy:TEST-01", ["2"])).every((n) => policy.sections.some((s) => s.section === n.section))).toBe(true);
  });
});

describe("capByQuery", () => {
  it("keeps neighbours that match the query first, then the rest by edge priority", async () => {
    const db = freshDb();
    const w = { data: { policies: [policy] } } as never;
    await ClauseSearch.load(db, w);
    await loadLinks(db, [buildPolicyGraph(policy)]);
    const ranking = await fullRanking(db, "TEST-01", "consent writing");
    const neighbours = await oneHop(db, "policy:TEST-01", ["2"]);
    const capped = capByQuery(neighbours, ranking, 2);
    expect(capped).toHaveLength(2);
    expect(capped[0].section).toBe("3.1"); // matches "consent"
  });
});

describe("round 2 pieces", () => {
  const long: IssuerPolicy = {
    doc_id: "policy:TEST-02", issuer_id: "TEST-02", title: "Long agreement", effective_date: "2026-01-01",
    sections: [
      { section: "1", heading: "1. Definitions", text: '1. Definitions. "Change of Control" means a merger or a sale of all assets of a party.' },
      { section: "14.7", heading: "14.7 Transfer", text: "14.7 Transfer. The franchisee may not transfer this agreement without approval." },
      { section: "14.7/p2", heading: "14.7 (part 2)", text: "A Change of Control of the franchisee is a transfer for this Section." },
      { section: "14.7/p3", heading: "14.7 (part 3)", text: "The franchisor may terminate on any transfer made without its approval." },
      { section: "15", heading: "15. Notices", text: "15. Notices. Notices are given in writing to the addresses below." },
    ],
  };

  it("links consecutive parts of one section only when asked, so round 1's graph is unchanged", () => {
    const next = (g: PolicyGraph) => g.edges.filter((e) => e.kind === "next_part").map((e) => `${e.src}>${e.dst}`);
    expect(next(buildPolicyGraph(long))).toEqual([]);
    expect(next(buildPolicyGraph(long, { nextParts: true }))).toEqual(["14.7>14.7/p2", "14.7/p2>14.7/p3"]);
  });

  it("follows next and previous parts in both stores, with the same rows", async () => {
    const g = buildPolicyGraph(long, { nextParts: true });
    const db = freshDb();
    await loadLinks(db, [g]);
    const gdb = await GraphDb.create([g]);
    const sql = await oneHop(db, long.doc_id, ["14.7/p2"]);
    expect(sql).toEqual(await gdb.oneHop(long.doc_id, ["14.7/p2"]));
    await gdb.close();
    expect(sql.map((n) => `${n.via}:${n.section}`)).toEqual(expect.arrayContaining(["next_part:14.7/p3", "prev_part:14.7", "parent:14.7", "definition:1"]));
  });

  it("returns the whole section of a hit, base and parts, in document order", () => {
    const ids = long.sections.map((s) => s.section);
    expect(wholeSection(ids, ["14.7/p3", "15"])).toEqual(["14.7", "14.7/p2", "14.7/p3", "15"]);
    expect(wholeSection(ids, ["1"])).toEqual(["1"]);
  });

  it("matches a name when at least half of its words are in the question", () => {
    const q = tokens("What happens if a party has a change of control, merger, or sale of all or substantially all of its assets?");
    expect(nameMatches("Change of Control", q)).toBe(true);
    expect(nameMatches("merger", q)).toBe(true);
    expect(nameMatches("right of first refusal", q)).toBe(false);
    expect(nameMatches("Confidential Information", q)).toBe(false);
    expect(nameMatches("", q)).toBe(false);
  });

  it("drops a model edge unless its quote is verbatim in the section it names", () => {
    expect(modelEdgeProblems(long, { section: "14.7/p3", name: "termination right", quote: "The franchisor may terminate on any transfer" })).toEqual([]);
    expect(modelEdgeProblems(long, { section: "14.7/p3", name: "termination right", quote: "The franchisor may terminate at any time for any reason" })).toContain("quote not found verbatim");
    expect(modelEdgeProblems(long, { section: "14.7", name: "termination right", quote: "The franchisor may terminate on any transfer" })).toContain("quote not found verbatim");
    expect(modelEdgeProblems(long, { section: "99", name: "x", quote: "anything at all here ok" })[0]).toMatch(/no section 99/);
  });
});

describe("round 2 spend guard", () => {
  it("prices a worst-case call from the shared price table, never as NaN", () => {
    // Sonnet 5.5 is $2 per million input tokens and $10 per million output (src/obs/pricing.ts).
    expect(worstCaseUsd("claude-sonnet-5-5", 1_000_000, 100_000)).toBeCloseTo(3, 6);
    expect(Number.isFinite(worstCaseUsd("claude-haiku-5-5", 5_000, 4_000))).toBe(true);
    expect(() => worstCaseUsd("claude-sonnet-5-5", 0, 0)).toThrow(/spend guard/);
  });

  it("never lets a run that stopped early overwrite the committed citation result", () => {
    const committed = "eval/graph/graph-cite-r2.json";
    expect(citeResultPath(null)).toBe(committed);
    for (const stopped of ["rights-cap3 REAL-C01-coc (tier 1)", "terms-cap3 REAL-E13-rofr (tier 3), ftsK:terms-cap3 turn 2: round spend $1.9", ""]) {
      expect(citeResultPath(stopped)).not.toBe(committed);
      expect(citeResultPath(stopped)).toMatch(/partial/);
    }
  });

  it("never lets a --only rights build overwrite the full edges file round 2 reads", () => {
    const full = "rights-edges.json";
    expect(rightsEdgesFile(false)).toBe(full);
    expect(rightsEdgesFile(true)).not.toBe(full);
    expect(rightsEdgesFile(true)).toMatch(/only/);
  });
});
