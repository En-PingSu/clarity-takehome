import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { buildPolicyGraph } from "../src/graph/extract.js";
import { loadLinks, oneHop } from "../src/graph/link-table.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B, PROTO_B_XREF } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch, renderHits } from "../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { LINKED_HEADER, XREF_MAX, crossRefs, linkedHits } from "../src/prototypes/proto-b/xref.js";
import { loadSplits } from "../src/world/load-node.js";
import { freshDb, world } from "./helpers.js";
import { XREF_MAX_CAP_USD, xrefCapUsd } from "../scripts/realism/xref-round-cite.js";

const AS_OF = world.manifest.as_of_date;
const splits = loadSplits();
const allDeals = [...splits.dev.deals, ...splits["visible-test"].deals].map((d) => `deal:${d}`);

/** The agent's first request per deal, from a client that ends every turn at once (as scripts/replay-first-requests.ts does). */
async function firstRequests(p: Prototype, entities = allDeals): Promise<Anthropic.MessageCreateParamsNonStreaming[]> {
  const firsts: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (req) => {
        if (req.messages.length === 1) firsts.push(JSON.parse(JSON.stringify(req)));
        return { id: "msg_t", type: "message", role: "assistant", model: req.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
      },
    },
  };
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("x") }), entities, split: "dev", git_sha: "x", client });
  return firsts;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PLAN_QUERIES = [...new Set(world.deals().flatMap((d) => buildPlan(world, `deal:${d.deal_id}`, AS_OF).checks.map((c) => c.policy_query).filter((q): q is string => Boolean(q))))];

describe("cross-reference following: the links", () => {
  it("are the link table's refers and definition rows (the queue's Related: links), in oneHop's order, on every synthetic policy", async () => {
    const db = freshDb();
    await loadLinks(db, world.data.policies.map((p) => buildPolicyGraph(p)));
    const search = await ClauseSearch.load(freshDb(), world);
    let compared = 0, nonEmpty = 0;
    for (const p of world.data.policies) {
      const hitSets = [...p.sections.map((s) => [s.section]), ...(await Promise.all(PLAN_QUERIES.map(async (q) => (await search.search(p.issuer_id, q, 4)).map((h) => h.section))))];
      for (const hits of hitSets) {
        const want = (await oneHop(db, p.doc_id, hits)).filter((n) => n.via === "refers" || n.via === "definition");
        expect(crossRefs(p, hits), `${p.doc_id} ${hits.join(",")}`).toEqual(want);
        compared++;
        if (want.length) nonEmpty++;
      }
    }
    expect(compared).toBeGreaterThan(300);
    expect(nonEmpty).toBeGreaterThan(50);
  });

  it("append the section defining a term the hit uses: §3.3 (\"Company ROFR Period\") brings §3.2", () => {
    const p = world.policy("policy:ISS-02")!;
    const hit = (sec: string) => { const s = p.sections.find((x) => x.section === sec)!; return { doc_id: p.doc_id, issuer_id: p.issuer_id, section: sec, heading: s.heading, text: s.text, score: -1 }; };
    const linked = linkedHits(world, [hit("3.3")], XREF_MAX);
    expect(linked.map((h) => [h.section, h.via, h.from])).toContainEqual(["3.2", "definition", "3.3"]);
    expect(linked.length).toBeLessThanOrEqual(XREF_MAX);
    for (const h of linked) expect(p.sections.find((x) => x.section === h.section)!.text).toBe(h.text);
    // A hit is never appended again, and the hits' own blocks come first, unchanged.
    expect(linkedHits(world, [hit("3.3"), hit("3.2")], XREF_MAX).some((h) => h.section === "3.2" || h.section === "3.3")).toBe(false);
    const plain = renderHits([hit("3.3")]);
    const withLinks = renderHits([hit("3.3")], undefined, linked);
    expect(withLinks.startsWith(plain.slice(0, plain.indexOf("\n\nCite a section as")))).toBe(true);
    expect(withLinks).toContain(`\n\n${LINKED_HEADER}\n\n[policy:ISS-02 section 3.2] ${p.sections.find((x) => x.section === "3.2")!.heading} (linked: section 3.3 uses a term defined here)\n`);
    expect(linkedHits(world, [hit("3.3")], 0)).toEqual([]);
    expect(renderHits([hit("3.3")], undefined, [])).toBe(plain);
  });
});

describe("cross-reference following in the Deal Monitor agent", () => {
  it("is off by default: the agent's first request on every deal is byte-identical to main ef72ad3's (no linked section, same hits)", async () => {
    const firsts = await firstRequests(PROTO_B);
    expect(firsts).toHaveLength(allDeals.length);
    expect(sha(JSON.stringify(firsts))).toBe("fcbf0974f737a7862ea290a14f7c243c200c28f9873e5876043414161cdb79b8");
    expect(JSON.stringify(firsts)).not.toContain(LINKED_HEADER);
  });

  it("with the flag on, only adds: the keyword hits, the rest of the first message, the system prompt and the tools are unchanged", async () => {
    const [off, on] = [await firstRequests(PROTO_B), await firstRequests(PROTO_B_XREF)];
    expect(PROTO_B_XREF.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    let linkedChecks = 0;
    for (let i = 0; i < off.length; i++) {
      const a = String(off[i].messages[0].content), b = String(on[i].messages[0].content);
      expect(JSON.stringify(on[i].system)).toBe(JSON.stringify(off[i].system));
      expect(JSON.stringify(on[i].tools)).toBe(JSON.stringify(off[i].tools));
      // Remove what the flag adds: the plan's "linked from those" lines and the "Linked policy clauses" section.
      const start = b.indexOf("\n\n## Linked policy clauses");
      const stripped = (start < 0 ? b : b.slice(0, start) + b.slice(b.indexOf("\n\n## ", start + 2))).split("\n").filter((l) => !l.startsWith("   linked from those by a cross-reference")).join("\n");
      expect(stripped, `deal ${i}`).toBe(a);
      // Every linked section: at most XREF_MAX per check, never one of the check's own hits, its text shown verbatim.
      const checks = b.slice(b.indexOf("## Plan"), b.indexOf("\n## ", b.indexOf("## Plan") + 5)).split(/\n(?=\d+\. check_id: )/);
      for (const c of checks) {
        const ret = /retrieved by the plan step \(FTS5\): sections ([^(]+) \(text below\)/.exec(c)?.[1].split(", ") ?? [];
        const lnk = /linked from those by a cross-reference or a defined term \(supporting text, code\): sections ([^(]+) \(text below\)/.exec(c)?.[1].split(", ") ?? [];
        if (lnk.length) linkedChecks++;
        expect(lnk.length).toBeLessThanOrEqual(XREF_MAX);
        for (const s of lnk) {
          expect(ret).not.toContain(s);
          const issuer = /Issuer (ISS-\d+)/.exec(b)![1];
          expect(b).toContain(world.policy(`policy:${issuer}`)!.sections.find((x) => x.section === s)!.text);
        }
      }
    }
    expect(linkedChecks).toBeGreaterThan(0);
  });
});

describe("cross-reference round: the spend cap", () => {
  it("is US$10 by default and XREF_CAP_USD can only lower it", () => {
    expect(XREF_MAX_CAP_USD).toBe(10);
    expect(xrefCapUsd(undefined)).toBe(10);
    expect(xrefCapUsd("")).toBe(10);
    expect(xrefCapUsd("2.5")).toBe(2.5);
    expect(() => xrefCapUsd("10.01")).toThrow(/can only lower/);
    expect(() => xrefCapUsd("0")).toThrow();
    expect(() => xrefCapUsd("ten")).toThrow();
  });
});
