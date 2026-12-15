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
import { XREF_MAX_CAP_USD, freshRun, xrefCapUsd } from "../scripts/realism/xref-round-cite.js";
import { citedLinked, decisionScope, firstMessageCoverage, report, syntheticProblems, verdictOf } from "../scripts/realism/xref-round-report.js";
import { archiveProblems, blockDelivered, problemsOf, reproduce } from "../scripts/realism/xref-round-synthetic.js";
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
  // The round's archived agent-level record (synthetic.json, from the wiring at 11bd1cf) and the committed offline result.
  type Split = Parameters<typeof problemsOf>[1] & { linked_sections: number; by_check: Record<string, { checks: number; deciding: number; off: number; on: number }> };
  const archive = JSON.parse(readFileSync(join(ROUND, "synthetic.json"), "utf8")) as { splits: Record<string, unknown> };
  const offline = JSON.parse(readFileSync(join(ROUND, "synthetic-offline.json"), "utf8")) as { splits: Record<string, Split> };
  const dev = offline.splits.dev;
  it("fails a split with a lost section, missing text or changed hits", () => {
    expect(problemsOf("dev", dev, archive.splits.dev)).toEqual([]);
    expect(problemsOf("dev", { ...dev, lost: ["D/c/3.2"] }, archive.splits.dev).some((p) => /deciding sections lost/.test(p))).toBe(true);
    expect(problemsOf("dev", { ...dev, text_missing: ["D/c/3.2 (on)"] }, archive.splits.dev).some((p) => /text missing/.test(p))).toBe(true);
    expect(problemsOf("dev", { ...dev, hits_changed: ["D/c"] }, archive.splits.dev)).toEqual([expect.stringMatching(/keyword hits changed/)]);
  });
  it("compares the linked sections and the per-check counts with the archive too", () => {
    expect(problemsOf("dev", { ...dev, linked_sections: dev.linked_sections + 1 }, archive.splits.dev)).toEqual([expect.stringMatching(/^dev: linked_sections/)]);
    const byCheck = { ...dev.by_check, rofr_watch: { ...dev.by_check.rofr_watch, on: dev.by_check.rofr_watch.on - 1 } };
    expect(problemsOf("dev", { ...dev, by_check: byCheck }, archive.splits.dev)).toEqual([expect.stringMatching(/^dev: by_check/)]);
  });
  it("fails, rather than skips the comparison, when the archive is missing, malformed or lacks a split", async () => {
    expect(archiveProblems(archive)).toEqual([]);
    expect(archiveProblems({ ...archive, schema: "other/v1" })).toEqual([expect.stringMatching(/schema/)]);
    expect(archiveProblems({ ...archive, xref_max: 1 })).toEqual([expect.stringMatching(/ran 1 linked sections/)]);
    // No synthetic.json: a failure, where the first version reported a pass.
    expect((await reproduce(null, ["dev"])).problems).toEqual([expect.stringMatching(/synthetic.json\) is missing/), expect.stringMatching(/^dev: no archived agent-level record/)]);
    // An archive without visible-test: a failure for that split, where the first version skipped it.
    const devOnly = await reproduce({ ...archive, splits: { dev: archive.splits.dev } });
    expect(devOnly.problems).toEqual([expect.stringMatching(/no visible-test split/), expect.stringMatching(/^visible-test: no archived agent-level record/)]);
  });
  it("the committed offline result is what the script computes now, and a full passing reproduction", async () => {
    const now = await reproduce(archive);
    expect(now.problems).toEqual([]);
    expect(now.splits).toEqual(offline.splits);
    expect(syntheticProblems(offline)).toEqual([]);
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
  it("refuses a 1-draw run, a stopped run and any count of draws but 3 or 2, and decides a 2-draw run", () => {
    const full = { corpus: "real-rules", questions: all63, arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null };
    expect(decisionScope({ ...full, draws: 1 }, all63, "d1")).toMatch(/1 draw per arm/);
    expect(decisionScope({ ...full, draws: 2 }, all63, "d2")).toBeNull();
    expect(decisionScope({ ...full, draws: 4 }, all63, "d4")).toMatch(/4 draws per arm/);
    expect(decisionScope({ ...full, draws: 2.5 }, all63, "d25")).toMatch(/2.5 draws per arm/);
    expect(decisionScope({ ...full, stopped_before: "Q40/XR/2" }, all63, "st")).toMatch(/stopped/);
  });
  it("compares the graded questions with the committed ones in both directions, each once", () => {
    const full = { corpus: "real-rules", questions: all63, arms: ["C0", "XR"], split: null, draws: 3, stopped_before: null };
    // 62 committed questions and one unknown id: 63 ids, but not the registered population.
    expect(decisionScope({ ...full, questions: [...all63.slice(1), "Q-unknown"] }, all63, "swap")).toMatch(/not the registered population: 63 questions graded, 1 of the 63 committed ones missing and 1 not among them/);
    // 60 committed questions with three repeats standing in for the three missing ones.
    expect(decisionScope({ ...full, questions: [...all63.slice(3), "Q10", "Q10", "Q11"] }, all63, "dup")).toMatch(/repeat an id/);
  });
  // The committed offline synthetic result: a passing full reproduction with the registered 2 linked sections.
  const good = JSON.parse(readFileSync(join(ROUND, "synthetic-offline.json"), "utf8")) as Record<string, unknown>;
  const pass = { "1_primary": { pass: true }, "2_no_citation_loss": { pass: true }, "6_cost": { pass: true } };
  it("says recommend-on candidate only with a passing full synthetic reproduction and the registered link count", () => {
    expect(verdictOf(pass, good, 2)).toBe("recommend-on candidate");
    expect(verdictOf(pass, null, 2)).toMatch(/^not a recommend-on candidate: the synthetic measure \(a\) has no result/);
    expect(verdictOf(pass, { ...good, passes: false }, 2)).toMatch(/did not pass/);
    // A string is not a pass, and two missing link counts are not a match.
    expect(verdictOf(pass, { ...good, passes: "false" }, 2)).toMatch(/did not pass/);
    expect(verdictOf(pass, { ...good, passes: "true" }, 2)).toMatch(/did not pass/);
    expect(verdictOf(pass, { ...good, xref_max: undefined }, undefined)).toMatch(/this run used undefined linked sections/);
    expect(verdictOf(pass, { ...good, xref_max: 1 }, 2)).toMatch(/ran 1 linked sections, not the registered 2/);
    expect(verdictOf(pass, { ...good, xref_max: 1 }, 1)).toMatch(/this run used 1 linked sections, not the registered 2/);
    expect(verdictOf(pass, { ...good, splits: { dev: {} } }, 2)).toMatch(/no visible-test split/);
    expect(verdictOf(pass, { ...good, problems: ["dev: lost"] }, 2)).toMatch(/lists problems/);
    expect(verdictOf(pass, { ...good, schema: "other/v1" }, 2)).toMatch(/schema/);
    expect(verdictOf({ ...pass, "1_primary": { pass: false } }, good, 2)).toBe("no clear win");
    expect(verdictOf({ ...pass, "6_cost": { pass: false } }, good, 2)).toBe("harm (6_cost)");
  });
  const scratch = () => {
    const dir = mkdtempSync(join(tmpdir(), "xref-report-"));
    writeFileSync(join(dir, "synthetic-offline.json"), JSON.stringify(good));
    return dir;
  };
  type MainRun = { questions: string[]; draws: number; results: { qid: string; arm: string; draw: number }[] };
  it("on the recorded main run: a question list that repeats ids is refused before any statistic", () => {
    // Without the check this gave n 53, p 0.0078 and "recommend-on candidate" from a 60-question subset.
    const dir = scratch();
    const main = JSON.parse(readFileSync(join(ROUND, "cite-main.json"), "utf8")) as MainRun;
    const drop = new Set(["REAL-C01-change_of_control", "REAL-C13-assignment", "REAL-E06-rofr"]);
    const kept = main.questions.filter((q) => !drop.has(q));
    writeFileSync(join(dir, "cite-dup.json"), JSON.stringify({ ...main, questions: [...kept, "REAL-E11-rofr", "REAL-E11-rofr", "REAL-E10-rofr"], results: main.results.filter((r) => !drop.has(r.qid)) }));
    expect(() => report("dup", dir)).toThrow(/question list repeats REAL-E11-rofr, REAL-E10-rofr/);
    writeFileSync(join(dir, "cite-sub60.json"), JSON.stringify({ ...main, questions: kept, results: main.results.filter((r) => !drop.has(r.qid)) }));
    expect(report("sub60", dir).decision!.verdict).toMatch(/^not decided: not the registered population: 60 questions graded, 3 of the 63/);
  });
  it("on the recorded main run: 2 draws are decided with a re-pricing note, 4 are not decided", () => {
    const dir = scratch();
    const main = JSON.parse(readFileSync(join(ROUND, "cite-main.json"), "utf8")) as MainRun;
    writeFileSync(join(dir, "cite-two.json"), JSON.stringify({ ...main, draws: 2, results: main.results.filter((r) => r.draw <= 2) }));
    const two = report("two", dir).decision as { verdict: string; draws?: string };
    expect(two.verdict).not.toMatch(/^not decided/);
    expect(two.draws).toMatch(/re-pricing/);
    writeFileSync(join(dir, "cite-four.json"), JSON.stringify({ ...main, draws: 4, results: [...main.results, ...main.results.filter((r) => r.draw === 3).map((r) => ({ ...r, draw: 4 }))] }));
    expect(report("four", dir).decision!.verdict).toMatch(/^not decided: 4 draws per arm/);
    expect(report("main").decision).not.toHaveProperty("draws");
  });
  it("on the recorded runs: an --only subset and a two-arm held-out run are reported, not decided", () => {
    const dir = scratch();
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
    const dir = scratch();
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

describe("cross-reference round: records of mixed formats", () => {
  it("counts a cited linked section from the faithful citations and first_linked, whatever else the record holds", () => {
    const r = { first_linked: [{ section: "3.2" }], cited: [{ section: "3.2", faithful: true }, { section: "7.1", faithful: true }, { section: "3.2", faithful: false }, { section: "9.9", faithful: true }] };
    expect(citedLinked(r)).toEqual(["3.2"]);
    expect(citedLinked(r, ["7.1"])).toEqual(["3.2", "7.1"]);
  });
  it("on the recorded main run: newer records with search links leave the first-message count alone, and the count with search links waits for every record", () => {
    const dir = mkdtempSync(join(tmpdir(), "xref-report-"));
    type R = { arm: string; draw: number; first_linked: { section: string }[]; cited: { section: string; faithful: boolean }[]; cited_linked: string[]; searched_linked?: string[] };
    const main = JSON.parse(readFileSync(join(ROUND, "cite-main.json"), "utf8")) as { results: R[] };
    const xr = (o: ReturnType<typeof report>) => (o.measures.XR.overall as { xref: { cited_a_linked_section: number; cited_a_linked_section_incl_searches: number | null } }).xref;
    const base = xr(report("main"));
    // Draw-1 XR records in the newer format: a faithful citation outside first_linked is listed as appended to a search.
    const newer = (r: R): R => {
      const other = r.cited.find((c) => c.faithful && !r.first_linked.some((l) => l.section === c.section));
      return r.arm === "XR" && r.draw === 1 && other ? { ...r, searched_linked: [other.section], cited_linked: [...r.cited_linked, other.section] } : r;
    };
    const mixed = main.results.map(newer);
    const changed = mixed.filter((r) => r.searched_linked).length;
    expect(changed).toBeGreaterThan(10);
    writeFileSync(join(dir, "cite-mixed.json"), JSON.stringify({ ...main, results: mixed }));
    expect(xr(report("mixed", dir))).toMatchObject({ cited_a_linked_section: base.cited_a_linked_section, cited_a_linked_section_incl_searches: null });
    writeFileSync(join(dir, "cite-all.json"), JSON.stringify({ ...main, results: mixed.map((r) => ({ searched_linked: [], ...r })) }));
    const all = xr(report("all", dir));
    expect(all.cited_a_linked_section).toBe(base.cited_a_linked_section);
    expect(all.cited_a_linked_section_incl_searches).toBeGreaterThan(base.cited_a_linked_section);
  });
  it("a run never takes in an earlier invocation's partial file, old or new format", () => {
    const dir = mkdtempSync(join(tmpdir(), "xref-partial-"));
    const partial = join(dir, "xref-cite-t.partial.json");
    expect(freshRun(partial)).toEqual([]);
    writeFileSync(partial, JSON.stringify([{ qid: "Q1", arm: "C0", draw: 1 }]));
    expect(() => freshRun(partial)).toThrow(/runs are not resumed/);
    writeFileSync(partial, JSON.stringify({ provenance: {}, results: [] }));
    expect(() => freshRun(partial)).toThrow(/runs are not resumed/);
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
