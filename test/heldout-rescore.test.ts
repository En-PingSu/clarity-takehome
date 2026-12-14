/**
 * The blind rescore (scripts/realism/heldout/rescore-lib.ts and rescore-report.ts,
 * docs/evaluation/heldout-fix-prereg.md sections 4 to 7): blinding, the readers' prompt and parsing,
 * consensus, the fixture pass rule, the spend guard at the round's cap, and the committed fixtures.
 * No model or network call: the paid-call tests use a fake client and a temporary ledger.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fact } from "../scripts/realism/heldout/fix-lib.js";
import {
  FIX_CAP_USD, READER_SYSTEM, blind, bootstrapDiff, consensus, fixtureVerdict, mergeAttempts, paidCallCapped, parseVerdicts, readable, readerMessage, secondStageFits, seededShuffle, verdictsFromContent, chunkItems,
  type Cell, type Fixture, type SavedRec,
} from "../scripts/realism/heldout/rescore-lib.js";
import { pairedBy, rescore } from "../scripts/realism/heldout/rescore-report.js";

const SEED = "0123456789abcdef0123456789abcdef";
const recsFor = (qid: string, over: Partial<SavedRec> = {}): SavedRec[] =>
  ["C0", "R"].flatMap((arm) => [1, 2, 3].map((draw) => ({ qid, arm, draw, route: arm === "R" ? "A1" : "C0", answered: true, summary: `${qid} answer ${arm}${draw}`, ...over })));
const fact = (id: string, over: Partial<Fact> = {}): Fact => ({ id, graded: true, sections: ["1"], from: [], actor: "the Holder", trigger: null, consequence: `has right ${id}`, deadline: null, why_optional: null, statement: `The Holder has right ${id}.`, ...over });
const cell = (verdict: Cell["verdict"], quote = "q"): Cell => ({ verdict, quote: verdict === "absent" ? "" : quote });

describe("blinding", () => {
  it("shuffles the same way for the same seed, and differently for another", () => {
    const xs = Array.from({ length: 20 }, (_, i) => `x${i}`);
    const a = seededShuffle(xs, SEED, "s", (x) => x), b = seededShuffle(xs, SEED, "s", (x) => x), c = seededShuffle(xs, "f".repeat(32), "s", (x) => x);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual([...xs].sort());
    expect(a).not.toEqual(c);
    expect(() => seededShuffle(["a", "a"], SEED, "s", (x) => x)).toThrow(/repeated/);
  });
  it("labels each question's six summaries S1 to S6, seals the map, and shows no arm, draw or route", () => {
    const recs = [...recsFor("HO-C01-rofr"), ...recsFor("HO-C02-assignment")];
    const { questions, seal } = blind(recs, ["HO-C01-rofr", "HO-C02-assignment"], SEED);
    expect(questions.map((q) => q.qid).sort()).toEqual(["HO-C01-rofr", "HO-C02-assignment"]);
    for (const q of questions) {
      expect(q.items.map((i) => i.label)).toEqual(["S1", "S2", "S3", "S4", "S5", "S6"]);
      const back = q.items.map((i) => `${seal.map[q.qid][i.label].arm}${seal.map[q.qid][i.label].draw}`);
      for (const i of q.items) expect(i.summary).toBe(`${q.qid} answer ${back[q.items.indexOf(i)]}`);
      expect(new Set(back).size).toBe(6);
      expect(Object.keys(q)).toEqual(["qid", "kind", "items"]);
      for (const i of q.items) expect(Object.keys(i)).toEqual(["label", "summary"]);
    }
    expect(seal.seed).toBe(SEED);
  });
  it("refuses a question without one record per arm and draw, and a short seed", () => {
    const recs = recsFor("HO-C01-rofr");
    expect(() => blind(recs.slice(1), ["HO-C01-rofr"], SEED)).toThrow(/one record per arm and draw/);
    expect(() => blind([...recs, recs[0]], ["HO-C01-rofr"], SEED)).toThrow(/one record per arm and draw/);
    expect(() => blind(recs, ["HO-C01-rofr"], "abc")).toThrow(/seed/);
  });
  it("blinds a record with no answer as a null summary", () => {
    const recs = recsFor("HO-C01-rofr").map((r, i) => (i === 0 ? { ...r, answered: false, summary: null } : i === 1 ? { ...r, summary: "  " } : r));
    const { questions } = blind(recs, ["HO-C01-rofr"], SEED);
    expect(questions[0].items.filter((i) => i.summary === null)).toHaveLength(2);
    expect(readable({ answered: true, summary: " x " })).toBe("x");
  });
});

describe("the readers' prompt", () => {
  it("shows the question's wording, the parties, each graded fact's elements and the answers", () => {
    const m = readerMessage("HO-C01-rofr", [{ label: "the Holder", name: "Holder Inc." }], [fact("f1", { deadline: { kind: "redacted", direction: "within", start: "after notice" } })], [{ label: "S1", summary: "An  answer." }]);
    expect(m).toContain("Question (right of first refusal, offer or negotiation): Does any party have a right of first refusal");
    expect(m).toContain("Parties: the Holder = Holder Inc.");
    expect(m).toContain("[f1]\n  actor: the Holder\n  trigger: none beyond the question's own subject\n  consequence: has right f1\n  deadline: within a period the filing redacts, after notice");
    expect(m).toContain("S1: An answer.");
    expect(() => readerMessage("HO-C01-rofr", [], [], [{ label: "S1", summary: "x" }])).toThrow(/no graded fact/);
  });
  it("reads a question in two halves only when its answer-fact pairs pass 24 (amendment 1)", () => {
    const six = ["S1", "S2", "S3", "S4", "S5", "S6"];
    expect(chunkItems(six, 4)).toEqual([six]);
    expect(chunkItems(six, 5)).toEqual([["S1", "S2", "S3"], ["S4", "S5", "S6"]]);
    expect(chunkItems(["S1", "S2", "S3", "S4", "S5"], 7)).toEqual([["S1", "S2", "S3"], ["S4", "S5"]]);
    expect(chunkItems(["S1"], 40)).toEqual([["S1"]]);
  });
  it("defines the four verdicts and the entailment rule, and says nothing of arms", () => {
    for (const w of ["stated:", "partial:", "absent:", "contradicted:", "Words from the fact appearing somewhere in the answer are not enough", "a period the filing redacts", "the agreement states no period", "at most 15 words"]) expect(READER_SYSTEM).toContain(w);
    expect(READER_SYSTEM).not.toMatch(/\b(arm|draw|router|control|C0)\b/i);
  });
});

describe("parsing a reading", () => {
  const labels = ["S1", "S2"], facts = ["f1", "f2"];
  it("reads a complete reply", () => {
    const p = parseVerdicts({ verdicts: [
      { answer: "S1", fact: "f1", verdict: "stated", quote: "has right f1" }, { answer: "S1", fact: "[f2]", verdict: "absent", quote: "" },
      { answer: "S2", fact: "f1", verdict: "contradicted", quote: "no right" }, { answer: "S2", fact: "f2", verdict: "partial", quote: "right" },
    ] }, labels, facts);
    expect(p.missing).toEqual([]);
    expect(p.problems).toEqual([]);
    expect(p.cells.S1.f2.verdict).toBe("absent");
    expect(p.cells.S2.f1).toEqual({ verdict: "contradicted", quote: "no right" });
  });
  it("lists missing pairs and every problem, keeping a repeated pair's first verdict and counting long quotes", () => {
    const p = parseVerdicts({ verdicts: [
      { answer: "S1", fact: "f1", verdict: "stated", quote: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen" },
      { answer: "S1", fact: "f1", verdict: "absent", quote: "" },
      { answer: "S3", fact: "f1", verdict: "stated", quote: "" },
      { answer: "S2", fact: "f9", verdict: "stated", quote: "" },
      { answer: "S2", fact: "f1", verdict: "maybe", quote: "" },
    ] }, labels, facts);
    expect(p.cells.S1.f1.verdict).toBe("stated");
    expect(p.longQuotes).toBe(1);
    expect(p.missing).toEqual([["S1", "f2"], ["S2", "f1"], ["S2", "f2"]]);
    expect(p.problems).toEqual(["S1/f1: repeated", 'unknown answer "S3"', 'unknown fact "f9"', 'S2/f1: verdict "maybe"']);
    expect(parseVerdicts(undefined, labels, facts).problems).toEqual(["no verdicts array"]);
  });
  it("takes the verdicts from the tool call, or else from the last JSON object in the text", () => {
    const v = { verdicts: [{ answer: "S1", fact: "f1", verdict: "stated", quote: "x" }] };
    expect(verdictsFromContent([{ type: "text", text: "ok" }, { type: "tool_use", name: "record_verdicts", input: v }])).toEqual({ input: v, via: "tool" });
    expect(verdictsFromContent([{ type: "text", text: `Here: ${JSON.stringify(v)} done {x}` }])).toEqual({ input: v, via: "text" });
    expect(verdictsFromContent([{ type: "text", text: "no json" }]).via).toBe("none");
  });
  it("merges two attempts, the second first, and records what neither gave as unread and absent", () => {
    const m = mergeAttempts(labels, facts, [{ S1: { f1: cell("partial"), f2: cell("stated") }, S2: {} }, { S1: { f1: cell("stated") }, S2: { f1: cell("absent") } }]);
    expect(m.cells.S1.f1.verdict).toBe("stated");
    expect(m.cells.S1.f2.verdict).toBe("stated");
    expect(m.cells.S2.f2.verdict).toBe("absent");
    expect(m.unread).toEqual([["S2", "f2"]]);
  });
});

describe("consensus (prereg 4.5)", () => {
  it("credits what both readers credit, and nothing both deny", () => {
    expect(consensus(cell("stated"), cell("stated"), undefined)).toEqual({ stated: true, how: "both" });
    expect(consensus(cell("partial"), cell("contradicted"), undefined)).toEqual({ stated: false, how: "both" });
  });
  it("takes the corrector's decision on a split, and refuses a split without one", () => {
    expect(consensus(cell("stated"), cell("partial"), false)).toEqual({ stated: false, how: "adjudicated" });
    expect(consensus(cell("absent"), cell("stated"), true)).toEqual({ stated: true, how: "adjudicated" });
    expect(() => consensus(cell("stated"), cell("absent"), undefined)).toThrow(/no adjudication/);
  });
  it("keeps reader A's verdict where only A read", () => {
    expect(consensus(cell("stated"), undefined, undefined)).toEqual({ stated: true, how: "A only" });
    expect(() => consensus(undefined, cell("stated"), undefined)).toThrow(/reader A/);
  });
});

describe("the fixture pass rule (prereg 4.4)", () => {
  const graded = () => ["f1", "f2"];
  const fx = (id: string, expect: Fixture["expect"], extra: Partial<Fixture> = {}): Fixture => ({ id, qid: "HO-C01-rofr", summary: "", expect, tests: "t", ...extra });
  const all = (v: Cell["verdict"]) => ({ f1: cell(v), f2: cell(v) });
  it("passes a reader that gets every fixture right", () => {
    const fs = [fx("a", "complete"), fx("b", "incomplete", { false_positive: true, contradicts: ["f1"] })];
    const r = fixtureVerdict(fs, (f) => (f.id === "a" ? all("stated") : all("contradicted")), graded);
    expect([r.right, r.false_positives_credited, r.contradictions_caught, r.passes]).toEqual([2, 0, 1, true]);
  });
  it("fails a reader that credits one false positive, even if 90% are right", () => {
    const fs = [...Array.from({ length: 9 }, (_, i) => fx(`ok${i}`, "complete")), fx("fp", "incomplete", { false_positive: true })];
    const r = fixtureVerdict(fs, () => all("stated"), graded);
    expect(r.rate).toBe(0.9);
    expect(r.false_positives_credited).toBe(1);
    expect(r.passes).toBe(false);
  });
  it("fails a reader below 90% right, or catching under 80% of the written contradictions", () => {
    const fs = Array.from({ length: 10 }, (_, i) => fx(`x${i}`, "incomplete", { contradicts: ["f1"] }));
    const partialOnly = fixtureVerdict(fs, () => ({ f1: cell("partial"), f2: cell("stated") }), graded);
    expect([partialOnly.rate, partialOnly.caught_rate, partialOnly.passes]).toEqual([1, 0, false]);
    const tooMany = fixtureVerdict(fs, (f) => (Number(f.id.slice(1)) < 2 ? all("stated") : all("contradicted")), graded);
    expect([tooMany.rate, tooMany.passes]).toEqual([0.8, false]);
  });
});

describe("spend at the round's cap (prereg section 7)", () => {
  const params = { model: "claude-opus-5-5", max_tokens: 4000, messages: [{ role: "user" as const, content: "x" }] };
  it("refuses before sending when spend so far plus the call's worst case passes US$10", async () => {
    const ledger = join(mkdtempSync(join(tmpdir(), "fix-")), "ledger.jsonl");
    writeFileSync(ledger, `${JSON.stringify({ cost_usd: FIX_CAP_USD - 0.01 })}\n`);
    let sent = 0;
    const client = { messages: { create: async () => { sent++; throw new Error("must not send"); } } };
    await expect(paidCallCapped(client as never, params, { step: "t" }, 10_000, FIX_CAP_USD, ledger)).rejects.toThrow(/cap/);
    expect(sent).toBe(0);
  });
  it("records a call's priced cost, and a failed call at its worst case", async () => {
    const ledger = join(mkdtempSync(join(tmpdir(), "fix-")), "ledger.jsonl");
    const ok = { messages: { create: async () => ({ content: [], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100 } }) } };
    const { usd } = await paidCallCapped(ok as never, params, { step: "t" }, 2400, FIX_CAP_USD, ledger);
    expect(usd).toBeCloseTo((1000 * 4 + 100 * 20) / 1e6, 8);
    const bad = { messages: { create: async () => { throw Object.assign(new Error("socket hang up"), { status: undefined }); } } };
    await expect(paidCallCapped(bad as never, params, { step: "t" }, 2400, FIX_CAP_USD, ledger)).rejects.toThrow(/socket/);
    const lines = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[1].unknown).toBe(true);
    expect(lines[1].cost_usd).toBeGreaterThan(0.08);
  });
  it("lets reader B read the rest only when B's projected cost fits the room left less US$1", () => {
    const s = secondStageFits([0.05, 0.07], 85, 5);
    expect(s.projected).toBeCloseTo(0.06 * 1.15 * 85, 10);
    expect([s.room, s.fits]).toEqual([4, false]);
    expect(secondStageFits([0.02], 85, 5).fits).toBe(true);
    expect(secondStageFits([], 85, 0).fits).toBe(false);
  });
});

describe("statistics", () => {
  it("bootstraps the same interval for the same seed, around the point difference", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ a: i % 4 === 0 ? 3 : 1, b: 1 }));
    const x = bootstrapDiff(rows, 3, 2000), y = bootstrapDiff(rows, 3, 2000);
    expect(x).toEqual(y);
    expect(x.lo).toBeLessThanOrEqual(x.diff);
    expect(x.hi).toBeGreaterThanOrEqual(x.diff);
    expect(x.diff).toBeCloseTo((8 * 2) / 90, 10);
  });
  it("pairs draws per question as router minus control", () => {
    const xs = [{ qid: "q", arm: "R", ok: true }, { qid: "q", arm: "R", ok: true }, { qid: "q", arm: "C0", ok: true }, { qid: "q", arm: "C0", ok: false }];
    expect(pairedBy(xs, ["q"], (x) => x.ok)).toEqual([{ qid: "q", a: 2, b: 1, d: 1 }]);
  });
});

describe("unblinded scoring", () => {
  const recs = recsFor("HO-C01-rofr").map((r, i) => (i === 5 ? { ...r, answered: false, summary: null } : r));
  const { questions, seal } = blind(recs, ["HO-C01-rofr"], SEED);
  const labels = questions[0].items.filter((i) => i.summary !== null).map((i) => i.label);
  const line = (reader: "A" | "B", v: (l: string, f: string) => Cell["verdict"]) => ({ qid: "HO-C01-rofr", reader, model: "m", labels, facts: ["f1", "f2"], cells: Object.fromEntries(labels.map((l) => [l, { f1: cell(v(l, "f1")), f2: cell(v(l, "f2")) }])), unread: [], problems: [], long_quotes: 0, attempts: 1, stop_reasons: [], usd: 0, ms: 0, at: "" });
  const common = { seal, blinded: questions, gradedOf: () => ["f1", "f2"], halfOf: () => "A" };
  it("scores a summary complete only when every graded fact is stated, and a missing answer as not complete", () => {
    const s = rescore({ ...common, readingsA: [line("A", () => "stated")], readingsB: [], decisions: new Map() });
    expect(s).toHaveLength(6);
    expect(s.filter((x) => x.complete)).toHaveLength(5);
    expect(s.find((x) => !x.readable)).toMatchObject({ arm: "R", draw: 3, complete: false });
  });
  it("applies the adjudication where the readers split, and reports contradictions per reader", () => {
    const first = labels[0];
    const a = line("A", () => "stated"), b = line("B", (l, f) => (l === first && f === "f2" ? "contradicted" : "stated"));
    expect(() => rescore({ ...common, readingsA: [a], readingsB: [b], decisions: new Map() })).toThrow(/no adjudication/);
    const s = rescore({ ...common, readingsA: [a], readingsB: [b], decisions: new Map([[`HO-C01-rofr|${first}|f2`, false]]) });
    const x = s.find((r) => seal.map["HO-C01-rofr"][first].arm === r.arm && seal.map["HO-C01-rofr"][first].draw === r.draw)!;
    expect([x.complete, x.completeA, x.completeB, x.completeEither, x.completeBoth]).toEqual([false, true, false, true, false]);
    expect([x.contradictedA, x.contradictedB, x.contradictedBoth]).toEqual([[], ["f2"], []]);
    expect(x.how.f2).toBe("adjudicated");
  });
  it("refuses to score a question reader A did not read", () => {
    expect(() => rescore({ ...common, readingsA: [], readingsB: [], decisions: new Map() })).toThrow(/reader A/);
  });
});

describe("the committed fixtures", () => {
  const fixtures = (JSON.parse(readFileSync("eval/realism/heldout-fix/fixtures.json", "utf8")) as { fixtures: Fixture[] }).fixtures;
  const facts = new Map((JSON.parse(readFileSync("eval/realism/heldout/fix/facts.json", "utf8")) as { questions: { qid: string; facts: Fact[] }[] }).questions.map((q) => [q.qid, q]));
  it("has at least 24, with unique ids, each on a question with corrected facts", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(24);
    expect(new Set(fixtures.map((f) => f.id)).size).toBe(fixtures.length);
    for (const f of fixtures) expect(facts.get(f.qid), f.id).toBeDefined();
  });
  it("contradicts only graded facts of its own question, and only in fixtures expected incomplete", () => {
    for (const f of fixtures) for (const c of f.contradicts ?? []) {
      expect(facts.get(f.qid)!.facts.find((x) => x.id === c && x.graded), `${f.id}/${c}`).toBeDefined();
      expect(f.expect, f.id).toBe("incomplete");
    }
  });
  it("covers the review's six false positives, each with a complete paraphrase of the same question", () => {
    const fp = fixtures.filter((f) => f.false_positive);
    expect(fp.map((f) => f.qid).sort()).toEqual(["HO-C02-rofr", "HO-C13-change_of_control", "HO-C17-assignment", "HO-C19-change_of_control", "HO-C36-rofr", "HO-C52-rofr"]);
    for (const f of fp) {
      expect(f.expect).toBe("incomplete");
      expect(fixtures.some((g) => g.qid === f.qid && g.expect === "complete"), f.qid).toBe(true);
    }
  });
  it("covers swapped parties, reciprocity, durations, direction, redacted periods and a low-overlap paraphrase", () => {
    const tests = fixtures.map((f) => f.tests).join("\n");
    for (const w of ["swapped parties", "incomplete reciprocity", "conflicting duration", "reversed direction", "a redacted period stated correctly", "a redacted period given an invented number", "sharing few words"]) expect(tests).toContain(w);
  });
});
