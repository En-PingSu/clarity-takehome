/**
 * Graph experiment (src/graph/, docs/evaluation/graph-experiment.md): code extraction of
 * the link graph, the verbatim-quote check on every text edge, and the two stores (the
 * SQLite link table and the LadybugDB graph database) returning the same neighbours.
 * The policy texts here are written for the test, except the synthetic world's own.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPolicyGraph, numberPath, quoteAround, verifyEdges, type PolicyGraph } from "../src/graph/extract.js";
import { capByQuery, fullRanking } from "../src/graph/expand.js";
import { GraphDb } from "../src/graph/graph-db.js";
import { loadLinks, oneHop, reachable } from "../src/graph/link-table.js";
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
    graphs = [buildPolicyGraph(policy), ...world.data.policies.map(buildPolicyGraph)];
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
