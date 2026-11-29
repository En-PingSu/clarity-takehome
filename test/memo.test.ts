/**
 * The MeMo experiment (docs/evaluation/memo-experiment.md): the reflection code check,
 * the committed reflection file, the reflection search, B-reflections' plan step and the
 * retrieval-noise setting. No model calls.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { checkFinding } from "../src/findings/evidence.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B, PROTO_B_NOISE, PROTO_B_REFL, PROTO_B_REFL_NOISE, MEMO_NOISE } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch, mergeByScore, renderHits } from "../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { checkReflection, ReflectionSearch } from "../src/prototypes/proto-b/reflections.js";
import { loadReflections } from "../src/prototypes/proto-b/reflections-file.js";
import { loadSplits } from "../src/world/load-node.js";
import { freshDb, world } from "./helpers.js";

const policy = (iss: string) => world.data.policies.find((p) => p.issuer_id === iss)!;
const name = (iss: string) => world.issuer(iss)!.name;
const file = loadReflections();
const dev = loadSplits().dev.deals.map((d) => `deal:${d}`);

describe("reflection code check", () => {
  const p = policy("ISS-01");
  const sec32 = p.sections.find((s) => s.section === "3.2")!.text;
  const days = /within (\d+) calendar days/.exec(sec32)![1];
  const good = { question: `Under ${name("ISS-01")}'s Transfer Policy, how long is the Company ROFR Period?`, answer: `${days} calendar days after delivery of a complete Transfer Notice.`, sources: ["3.2"] };

  it("accepts a pair whose numbers, unit and words come from its clause", () => {
    expect(checkReflection(p, name("ISS-01"), good)).toEqual({ ok: true, problems: [] });
  });

  it("rejects a wrong number, a wrong unit, an invented name and a missing source", () => {
    const bad = (patch: Partial<typeof good>) => checkReflection(p, name("ISS-01"), { ...good, ...patch }).problems.join("; ");
    expect(bad({ answer: `${Number(days) + 15} calendar days after delivery of a complete Transfer Notice.` })).toMatch(/^numbers:/);
    expect(bad({ answer: `${days} Business Days after delivery of a complete Transfer Notice.` })).toMatch(/units: answer says Business Days/);
    expect(bad({ answer: `${days} calendar days, unless Orbis Capital Partners objects.` })).toMatch(/names: "Orbis Capital Partners"/);
    expect(bad({ sources: ["3.9"] })).toMatch(/sources: 3\.9 not in policy:ISS-01/);
    expect(bad({ sources: [] })).toMatch(/sources: none given/);
    expect(bad({ answer: `${days} calendar days; see Section 8.7.` })).toMatch(/sections: the answer refers to 8\.7/);
  });

  it("rejects questions that cannot be read alone", () => {
    const bad = (question: string) => checkReflection(p, name("ISS-01"), { ...good, question }).problems.join("; ");
    expect(bad("How long is the Company ROFR Period?")).toMatch(/does not name the issuer/);
    expect(bad(`It runs how long under ${name("ISS-01")}'s policy?`)).toMatch(/starts with a pronoun/);
    expect(bad(`Under ${name("ISS-01")}'s Transfer Policy, what does this section say about the period?`)).toMatch(/dangling reference/);
  });
});

describe("the committed reflection file", () => {
  it("covers every issuer, has unique ids, and every reflection passes the code check against its own issuer's clauses", () => {
    expect(new Set(file.reflections.map((r) => r.issuer_id))).toEqual(new Set(world.data.policies.map((p) => p.issuer_id)));
    expect(new Set(file.reflections.map((r) => r.reflection_id)).size).toBe(file.reflections.length);
    const failed = file.reflections.filter((r) => !checkReflection(policy(r.issuer_id), name(r.issuer_id), r).ok);
    expect(failed.map((r) => r.reflection_id)).toEqual([]);
    expect(file.data_version).toBe(world.manifest.data_version);
  });

  it("names no deal, party, message or document id (it was built from the policies alone)", () => {
    const text = JSON.stringify(file.reflections);
    expect(text).not.toMatch(/\b(D-\d{3}|P-\d{3}|M-\d{4}|DOC-\d{4})\b/);
  });
});

describe("reflection search", () => {
  it("returns only the asked issuer's reflections, or only other issuers' in noise mode", async () => {
    const rs = await ReflectionSearch.load(freshDb(), world, file.reflections);
    const own = await rs.search("ISS-04", "right of first refusal period business days investor", 4);
    expect(own.length).toBe(4);
    expect(own.every((h) => h.issuer_id === "ISS-04")).toBe(true);
    const others = await rs.search("ISS-04", "right of first refusal period business days investor", 4, "others");
    expect(others.length).toBe(4);
    expect(others.every((h) => h.issuer_id !== "ISS-04")).toBe(true);
  });

  it("is coverage-diverse: across dev it delivers more distinct source clauses than plain top-k", async () => {
    const rs = await ReflectionSearch.load(freshDb(), world, file.reflections);
    let diverse = 0;
    let plain = 0;
    for (const d of dev) {
      const plan = buildPlan(world, d, world.manifest.as_of_date);
      for (const c of plan.checks.filter((x) => x.policy_query)) {
        const k = Math.max(3, c.policy_sections.length);
        diverse += new Set((await rs.search(plan.issuer_id, c.policy_query!, k)).flatMap((h) => h.sources)).size;
        plain += new Set((await rs.search(plan.issuer_id, c.policy_query!, k, "issuer", false)).flatMap((h) => h.sources)).size;
      }
    }
    expect(diverse).toBeGreaterThan(plain);
  });
});

type Req = Anthropic.MessageCreateParamsNonStreaming;
/** Ends every deal at once and records each request (no API calls). */
function recorder(): MessagesClient & { first: Map<string, string> } {
  const first = new Map<string, string>();
  return {
    first,
    messages: {
      create: async (req: Req) => {
        const m = String(req.messages[0].content);
        const deal = /^Review deal (D-\d+)/.exec(m)![1];
        if (!first.has(deal)) first.set(deal, m);
        return { id: "msg_t", type: "message", role: "assistant", model: req.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
      },
    },
  };
}
async function firstMessages(p: Prototype, entities: string[]): Promise<Map<string, string>> {
  const client = recorder();
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("m") }), entities, split: "dev", git_sha: "test", client });
  return client.first;
}
const clauseBlocks = (m: string) => [...m.matchAll(/^\[(policy:[\w-]+) section ([\w.]+)\] (.+)\n(.+)$/gm)].map((x) => ({ doc: x[1], section: x[2], heading: x[3], text: x[4] }));

describe("B-reflections and the noise setting (plan step)", () => {
  it("B-reflections shows reflections and the real clause text of their sources, which a citation can quote", async () => {
    const msgs = await firstMessages(PROTO_B_REFL, dev);
    for (const d of dev) {
      const deal = world.deal(d)!;
      const m = msgs.get(deal.deal_id)!;
      expect(m).toContain("## Retrieved policy reflections");
      const refl = [...m.matchAll(/^\[reflection (R-[\w-]+); source (policy:[\w-]+) sections ([\d., ]+)\]$/gm)];
      expect(refl.length).toBeGreaterThan(0);
      const blocks = clauseBlocks(m);
      for (const r of refl) {
        expect(r[2]).toBe(`policy:${deal.issuer_id}`);
        for (const s of r[3].split(", ")) expect(blocks.some((b) => b.doc === r[2] && b.section === s)).toBe(true);
      }
      for (const b of blocks) {
        expect(b.text).toBe(policy(deal.issuer_id).sections.find((s) => s.section === b.section)!.text);
        const quote = b.text.split(/(?<=\.)\s/)[0];
        if (quote.length < 20) continue;
        const f = checkFinding(world, { entity: d, issue_type: "T9", evidence: [{ source_id: d, quote: `issuer_id: ${deal.issuer_id}` }], citation: [{ doc_id: b.doc, section: b.section, quote }] });
        expect(f.problems.filter((x) => /citation/i.test(x))).toEqual([]);
      }
    }
  });

  it("noise keeps every true clause and adds clauses of other issuers only, without overwriting the issuer's own sections", async () => {
    const base = await firstMessages(PROTO_B, dev);
    const noisy = await firstMessages(PROTO_B_NOISE, dev);
    for (const d of dev) {
      const deal = world.deal(d)!;
      const own = (m: string) => clauseBlocks(m).filter((b) => b.doc === `policy:${deal.issuer_id}`);
      expect(own(noisy.get(deal.deal_id)!)).toEqual(own(base.get(deal.deal_id)!));
      const other = clauseBlocks(noisy.get(deal.deal_id)!).filter((b) => b.doc !== `policy:${deal.issuer_id}`);
      expect(other.length).toBeGreaterThan(0);
      for (const b of other) expect(b.text).toBe(world.data.policies.find((p) => p.doc_id === b.doc)!.sections.find((s) => s.section === b.section)!.text);
    }
  });

  it("each noisy search result carries exactly N other-issuer items besides the true hits", async () => {
    const cs = await ClauseSearch.load(freshDb(), world);
    const q = "right of first refusal period exercise investor secondary right written waiver";
    const hits = await cs.search("ISS-03", q, 3);
    const noise = await cs.search("ISS-03", q, MEMO_NOISE, "others");
    const merged = mergeByScore(hits, noise);
    expect(merged.length).toBe(hits.length + MEMO_NOISE);
    expect(merged.filter((h) => h.issuer_id === "ISS-03")).toEqual(hits);
    expect(renderHits(merged, "policy:ISS-03")).toContain('Cite a section as {"doc_id": "policy:ISS-03"');
  });

  it("B-refl-noise4 mixes other issuers' reflections in; B's own first message has no reflections", async () => {
    const msgs = await firstMessages(PROTO_B_REFL_NOISE, dev.slice(0, 3));
    for (const m of msgs.values()) {
      const iss = /Issuer (ISS-\d+)/.exec(m)![1];
      const ids = [...m.matchAll(/^\[reflection R-(ISS-\d+)-/gm)].map((x) => x[1]);
      expect(ids).toContain(iss);
      expect(ids.some((x) => x !== iss)).toBe(true);
    }
    const b = await firstMessages(PROTO_B, dev.slice(0, 1));
    expect([...b.values()][0]).not.toContain("[reflection ");
  });
});
