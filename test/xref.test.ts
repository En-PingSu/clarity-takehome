import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { buildPolicyGraph } from "../src/graph/extract.js";
import { loadLinks, oneHop } from "../src/graph/link-table.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch, renderHits, type ClauseHit } from "../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { REPO_ROOT, loadSplits } from "../src/world/load-node.js";
import { freshDb, world } from "./helpers.js";
import { XREF_MAX_CAP_USD, xrefCapUsd } from "../scripts/realism/xref-round-cite.js";
import { decisionScope, firstMessageCoverage, report, verdictOf } from "../scripts/realism/xref-round-report.js";
import { blockDelivered, problemsOf } from "../scripts/realism/xref-round-synthetic.js";
import { LINKED_HEADER, XREF_MAX, crossRefs, linkedHits, renderWithLinks } from "../scripts/realism/xref-lib.js";

const AS_OF = world.manifest.as_of_date;
const splits = loadSplits();
const allDeals = [...splits.dev.deals, ...splits["visible-test"].deals].map((d) => `deal:${d}`);
const ROUND = join(REPO_ROOT, "eval/realism/xref-round");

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
const ISS02 = world.policy("policy:ISS-02")!;
const sec = (id: string) => ISS02.sections.find((x) => x.section === id)!;
const hit = (id: string): ClauseHit => ({ doc_id: ISS02.doc_id, issuer_id: ISS02.issuer_id, section: id, heading: sec(id).heading, text: sec(id).text, score: -1 });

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

  it("append the section defining a term the hit uses: §3.3 (\"Company ROFR Period\") brings §3.2, after the unchanged hits", () => {
    const linked = linkedHits(world, [hit("3.3")], XREF_MAX);
    expect(linked.map((h) => [h.section, h.via, h.from])).toContainEqual(["3.2", "definition", "3.3"]);
    expect(linked.length).toBeLessThanOrEqual(XREF_MAX);
    for (const h of linked) expect(sec(h.section).text).toBe(h.text);
    // A hit is never appended again.
    expect(linkedHits(world, [hit("3.3"), hit("3.2")], XREF_MAX).some((h) => h.section === "3.2" || h.section === "3.3")).toBe(false);
    const plain = renderHits([hit("3.3")]);
    const footer = plain.indexOf("\n\nCite a section as");
    const withLinks = renderWithLinks([hit("3.3")], linked);
    expect(withLinks.startsWith(plain.slice(0, footer))).toBe(true);
    expect(withLinks).toContain(`\n\n${LINKED_HEADER}\n\n[policy:ISS-02 section 3.2] ${sec("3.2").heading} (linked: section 3.3 uses a term defined here)\n${sec("3.2").text}`);
    expect(withLinks.endsWith(plain.slice(footer))).toBe(true);
    // No link: the search tool's own rendering, byte for byte.
    expect(linkedHits(world, [hit("3.3")], 0)).toEqual([]);
    expect(renderWithLinks([hit("3.3")], [])).toBe(plain);
  });

  it("take at most XREF_MAX (2) linked sections, an integer from 0 to 2", () => {
    expect(XREF_MAX).toBe(2);
    for (const bad of [-1, 3, 1.5, Number.NaN]) expect(() => linkedHits(world, [hit("3.3")], bad)).toThrow(/integer from 0 to 2/);
  });
});

describe("cross-reference following is not wired into the Deal Monitor agent", () => {
  it("the agent's first request on every deal is byte-identical to main ef72ad3's", async () => {
    const firsts = await firstRequests(PROTO_B);
    expect(firsts).toHaveLength(allDeals.length);
    expect(sha(JSON.stringify(firsts))).toBe("fcbf0974f737a7862ea290a14f7c243c200c28f9873e5876043414161cdb79b8");
    expect(JSON.stringify(firsts)).not.toContain(LINKED_HEADER);
  });
});

describe("measure (a): a deciding section counts only with its whole text under its own id", () => {
  const rendered = renderWithLinks([hit("3.3")], linkedHits(world, [hit("3.3")], XREF_MAX));
  it("finds a hit's block and a linked block (whose first line carries the link note)", () => {
    expect(blockDelivered(rendered, "policy:ISS-02", sec("3.3"))).toBe(true);
    expect(blockDelivered(rendered, "policy:ISS-02", sec("3.2"))).toBe(true);
  });
  it("rejects a truncated body, a body under another section's id, another policy's id and a longer text", () => {
    const s32 = sec("3.2");
    expect(blockDelivered(rendered.replace(s32.text, s32.text.slice(0, -20)), "policy:ISS-02", s32)).toBe(false);
    expect(blockDelivered(rendered.replace(`[policy:ISS-02 section 3.2] ${s32.heading}`, `[policy:ISS-02 section 9.9] ${s32.heading}`), "policy:ISS-02", s32)).toBe(false);
    expect(blockDelivered(rendered, "policy:ISS-03", s32)).toBe(false);
    expect(blockDelivered(rendered, "policy:ISS-02", { ...s32, text: `${s32.text} and more` })).toBe(false);
  });
  it("fails a split with a lost section, missing text or changed hits", () => {
    const clean = { hits_changed: [] as string[], text_missing: [] as string[], lost: [] as string[] };
    expect(problemsOf("dev", clean)).toEqual([]);
    expect(problemsOf("dev", { ...clean, lost: ["D/c/3.2"] })).toHaveLength(1);
    expect(problemsOf("dev", { ...clean, text_missing: ["D/c/3.2 (on)"] })).toHaveLength(1);
    expect(problemsOf("dev", { ...clean, hits_changed: ["D/c"] })).toHaveLength(1);
  });
  it("the committed offline result passed and reproduces the archived agent-level measure", () => {
    const off = JSON.parse(readFileSync(join(ROUND, "synthetic-offline.json"), "utf8")) as { passes: boolean; problems: string[]; splits: Record<string, { delivered_off: number; delivered_on: number; deciding_sections: number; lost: string[] }> };
    const archived = JSON.parse(readFileSync(join(ROUND, "synthetic.json"), "utf8")) as { splits: Record<string, { delivered_off: number; delivered_on: number; deciding_sections: number }> };
    expect(off.passes).toBe(true);
    expect(off.problems).toEqual([]);
    for (const s of ["dev", "visible-test"]) {
      expect(off.splits[s].lost).toEqual([]);
      for (const k of ["delivered_off", "delivered_on", "deciding_sections"] as const) expect(off.splits[s][k]).toBe(archived.splits[s][k]);
    }
  });
});

describe("cross-reference round: first-message coverage is read against the key's required sections", () => {
  const key = new Map([
    ["Q-acc", { grade: "positive" as const, required: ["4.1"], accepted: ["4.1", "4.2"] }],
    ["Q-new", { grade: "positive" as const, required: ["7.3"], accepted: ["7.3"] }],
    ["Q-disp", { grade: "scope_disputed" as const, required: [] as string[], accepted: ["2.1"] }],
  ]);
  const recs = [
    { qid: "Q-acc", draw: 1, first_shown: ["1.1"], first_linked: [{ section: "4.2" }] },
    { qid: "Q-new", draw: 1, first_shown: ["7.1"], first_linked: [{ section: "7.3" }] },
    { qid: "Q-disp", draw: 1, first_shown: ["2.1"], first_linked: [{ section: "2.1" }] },
  ];
  const c = firstMessageCoverage(recs, key);
  it("counts graded positives only: a disputed row is left out", () => {
    expect(c.positive_draws).toBe(2);
    expect(c.keyword_hits_hold_a_required_section.draws).toBe(0);
  });
  it("does not count an accepted-but-not-required link as required, and lists it apart", () => {
    expect(c.linked_sections_hold_a_required_section.qids).toEqual(["Q-new"]);
    expect(c.linked_sections_accepted_but_not_required.qids).toEqual(["Q-acc"]);
  });
  it("counts a link to a required section as new coverage when no keyword hit held one", () => {
    expect(c.linked_sections_newly_cover_a_required_section.qids).toEqual(["Q-new"]);
  });
});

describe("cross-reference round: the decision rule applies to the registered population only", () => {
  const all63 = Array.from({ length: 63 }, (_, i) => `Q${i}`);
  it("decides a full run of both arms on the 63 committed questions", () => {
    expect(decisionScope({ corpus: "real-rules", questions: all63, arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null }, all63, "main")).toBeNull();
  });
  it("refuses a held-out run, an --only subset, a one-arm run and a smoke run", () => {
    expect(decisionScope({ corpus: "heldout", questions: all63, arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null }, all63, "ho")).toMatch(/held-out/);
    expect(decisionScope({ corpus: "real-rules", questions: all63.slice(0, 10), arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null }, all63, "sub")).toMatch(/not the registered population/);
    expect(decisionScope({ corpus: "real-rules", questions: all63, arms: ["XR"], split: null, draws: 3, stopped_before: null }, all63, "x")).toMatch(/both arms/);
    expect(decisionScope({ corpus: "real-rules", questions: all63, arms: ["C0", "XR"], split: "smoke", draws: 3, stopped_before: null }, all63, "s")).toMatch(/smoke/);
  });
  it("refuses a 1-draw run and a stopped run, and decides a 2-draw run", () => {
    const full = { corpus: "real-rules", questions: all63, arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null };
    expect(decisionScope({ ...full, draws: 1 }, all63, "d1")).toMatch(/1 draw per arm/);
    expect(decisionScope({ ...full, draws: 2 }, all63, "d2")).toBeNull();
    expect(decisionScope({ ...full, stopped_before: "Q40/XR/2" }, all63, "st")).toMatch(/stopped/);
  });
  const pass = { "1_primary": { pass: true }, "2_no_citation_loss": { pass: true }, "6_cost": { pass: true } };
  it("says recommend-on candidate only with a passing synthetic measure (a) for the same configuration", () => {
    expect(verdictOf(pass, { passes: true, xref_max: 2 }, 2)).toBe("recommend-on candidate");
    expect(verdictOf(pass, null, 2)).toMatch(/^not a recommend-on candidate/);
    expect(verdictOf(pass, { passes: false, xref_max: 2 }, 2)).toMatch(/^not a recommend-on candidate/);
    expect(verdictOf(pass, { passes: true, xref_max: 1 }, 2)).toMatch(/^not a recommend-on candidate/);
    expect(verdictOf({ ...pass, "1_primary": { pass: false } }, { passes: true, xref_max: 2 }, 2)).toBe("no clear win");
    expect(verdictOf({ ...pass, "6_cost": { pass: false } }, { passes: true, xref_max: 2 }, 2)).toBe("harm (6_cost)");
  });
  it("on the recorded runs: an --only subset and a two-arm held-out run are reported, not decided", () => {
    const dir = mkdtempSync(join(tmpdir(), "xref-report-"));
    writeFileSync(join(dir, "synthetic-offline.json"), JSON.stringify({ passes: true, xref_max: 2 }));
    const main = JSON.parse(readFileSync(join(ROUND, "cite-main.json"), "utf8")) as { questions: string[]; results: { qid: string; arm: string }[] };
    const some = main.questions.slice(0, 12);
    writeFileSync(join(dir, "cite-sub.json"), JSON.stringify({ ...main, questions: some, results: main.results.filter((r) => some.includes(r.qid)) }));
    const sub = report("sub", dir);
    expect(sub.tests).not.toBeNull();
    expect(sub.decision!.verdict).toMatch(/^not decided: not the registered population/);
    const ho = JSON.parse(readFileSync(join(ROUND, "cite-heldout-coc.json"), "utf8")) as { arms: string[]; results: { arm: string }[] };
    writeFileSync(join(dir, "cite-ho2.json"), JSON.stringify({ ...ho, arms: ["C0", "XR"], results: [...ho.results, ...ho.results.map((r) => ({ ...r, arm: "C0" }))] }));
    const two = report("ho2", dir);
    expect(two.tests).not.toBeNull();
    expect(two.decision!.verdict).toMatch(/^not decided: a held-out run/);
  });
  it("on the recorded main run: a stopped copy missing some questions is reported, not decided", () => {
    const dir = mkdtempSync(join(tmpdir(), "xref-report-"));
    writeFileSync(join(dir, "synthetic-offline.json"), JSON.stringify({ passes: true, xref_max: 2 }));
    const main = JSON.parse(readFileSync(join(ROUND, "cite-main.json"), "utf8")) as { questions: string[]; results: { qid: string; arm: string; draw: number }[] };
    const gone = new Set(main.questions.slice(50));
    const results = main.results.filter((r) => !(gone.has(r.qid) && r.arm === "XR" && r.draw === 3));
    writeFileSync(join(dir, "cite-cut.stopped.json"), JSON.stringify({ ...main, stopped_before: `${main.questions[50]}/XR/3`, results }));
    const cut = report("cut", dir);
    expect(cut.kept_questions).toBe(50);
    expect(cut.dropped_questions).toHaveLength(13);
    expect(cut.tests).not.toBeNull();
    expect(cut.decision!.verdict).toMatch(/^not decided: the run stopped/);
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
