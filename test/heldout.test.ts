/**
 * The held-out set's settlement rules and spend guard (scripts/realism/heldout/, docs/evaluation/heldout-prereg.md),
 * and the committed set's own consistency. No model, network or CUAD file is used.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { IssuerPolicy } from "../src/world/types.js";
import { grade, settledLabel, type SettledRow } from "../scripts/realism/settled-key-lib.js";
import { gradeProse, type RubricRow } from "../scripts/realism/rubric-lib.js";
import {
  applyAdjudication, checkReading, cohenKappa, duplicateGroups, expandDuplicates, gradeTerm, jaccard, mechanical, readersAgree, repairAddresses,
  type MergedTerm, type RawReading, type Reading,
} from "../scripts/realism/heldout/settle-lib.js";
import { capUsd, readGuard, reserve, settle } from "../scripts/realism/heldout/spend-guard.js";
import { HELDOUT_QUESTIONS, KINDS } from "../scripts/realism/heldout/lib.js";

const ROFR = "Each Holder shall have a right of first refusal to purchase the Offered Shares within thirty (30) days after receipt of the Notice.";
const ASSIGN = "Neither party may assign this Agreement without the prior written consent of the other party, except to an Affiliate.";
const policy: IssuerPolicy = {
  doc_id: "policy:HO-T01", issuer_id: "HO-T01", title: "Test agreement", effective_date: "2020-01-01",
  sections: [
    { section: "1", heading: "Definitions", text: "Affiliate means any entity controlling, controlled by or under common control with a party." },
    { section: "5.1", heading: "Right of first refusal", text: ROFR },
    { section: "5.1/p2", heading: "Right of first refusal (cont.)", text: "If the Holders do not exercise the right, the Company may sell the Offered Shares to the third party." },
    { section: "9", heading: "Assignment", text: `${ASSIGN} ${"Any purported assignment in breach of this section is void and of no effect whatsoever. ".repeat(3)}` },
    { section: "Exhibit A/9", heading: "Form assignment", text: `9. ${ASSIGN} ${"Any purported assignment in breach of this section is void and of no effect whatsoever. ".repeat(3)}` },
    { section: "12", heading: "Notices", text: "Notices shall be in writing and delivered by hand or by courier to the addresses set out above." },
  ],
};

const raw = (over: Partial<RawReading>): RawReading => ({
  qid: "HO-T01-rofr", verdict: "yes", required: [], acceptable: [], scope: [], not_answering: [], terms: [], ambiguity: null, note: "", ...over,
});
const read = (over: Partial<RawReading>): Reading => checkReading(raw(over), policy);

describe("checkReading", () => {
  it("drops unknown section ids, keeps each section in its first tier, and checks quotes and periods", () => {
    const r = read({
      required: ["5.1", "5.1", "7.7"], acceptable: ["5.1/p2", "5.1"], scope: ["12"], not_answering: [{ section: "12", why: "notice" }, { section: "9", why: "assignment" }],
      terms: [
        { kind: "period", statement: "30 days", section: "5.1", quote: "within thirty (30) days after receipt of the Notice", period: { n: 30, unit: "day", starts: "notice" } },
        { kind: "period", statement: "wrong", section: "5.1", quote: "within thirty (30) days after receipt", period: { n: 20, unit: "day", starts: "notice" } },
        { kind: "holder", statement: "holders", section: "5.1", quote: "Each Holder shall have a right of first refusal to buy", period: null },
      ],
    });
    expect(r.required).toEqual(["5.1"]);
    expect(r.acceptable).toEqual(["5.1/p2"]);
    expect(r.scope).toEqual(["12"]);
    expect(r.not_answering.map((n) => n.section)).toEqual(["9"]);
    expect(r.problems).toContain('required: unknown section "7.7"');
    expect(r.terms.map((t) => [t.quote_ok, t.period_ok, t.in_tiers])).toEqual([[true, true, true], [true, false, true], [false, null, true]]);
  });

  it("flags a verdict that contradicts the required tier", () => {
    expect(read({ verdict: "yes", required: [] }).problems).toContain("verdict yes with no required section");
    expect(read({ verdict: "none", required: ["9"] }).problems).toContain("verdict none with required sections");
  });
});

describe("address repair (amendment 1)", () => {
  const flat: IssuerPolicy = {
    ...policy,
    sections: [
      { section: "preamble", heading: "Contents", text: "1. Definitions\n14.1 Transfers\n14.2 Change of Control" },
      { section: "13", heading: "Transfers", text: "14. TRANSFERS 14.1. Transfer by You. You may not transfer this Agreement. 14.2 Change of Control. A change of control of You is a transfer requiring our consent." },
      { section: "15.1", heading: "Notices", text: "15.1 Notices must be in writing." },
    ],
  };
  it("maps a printed clause number to the one index section that prints it, outside the table of contents", () => {
    const { reading, repaired } = repairAddresses(raw({ required: ["14.2"], acceptable: ["15.1/p2"], terms: [{ kind: "consent", statement: "consent", section: "14.1", quote: "A change of control of You is a transfer requiring our consent", period: null }] }), flat);
    expect(reading.required).toEqual(["13"]);
    expect(reading.acceptable).toEqual(["15.1"]);
    expect(reading.terms[0].section).toBe("13");
    expect(repaired.map((x) => x.how).sort()).toEqual(["own clause number", "own clause number", "part of an index section"]);
    expect(checkReading(reading, flat).problems).toEqual([]);
  });
  it("moves a term to the one section that holds its quote, and leaves an id it cannot place", () => {
    const { reading } = repairAddresses(raw({ required: ["99.9"], terms: [{ kind: "limit", statement: "s", section: "15.1", quote: "You may not transfer this Agreement", period: null }] }), flat);
    expect(reading.required).toEqual(["99.9"]);
    expect(reading.terms[0].section).toBe("13");
  });
});

describe("duplicate clauses", () => {
  it("groups a near-copy in an exhibit and gives it the tier of the copy the reader named", () => {
    const groups = duplicateGroups(policy);
    expect(groups).toEqual([["9", "Exhibit A/9"]]);
    expect(expandDuplicates(read({ required: ["9"] }), groups).required).toEqual(["9", "Exhibit A/9"]);
    expect(expandDuplicates(read({ required: ["5.1"], acceptable: ["9"] }), groups).acceptable).toEqual(["9", "Exhibit A/9"]);
    // A copy the reader placed itself stays where the reader put it.
    const r = expandDuplicates(read({ required: ["9"], not_answering: [{ section: "Exhibit A/9", why: "form" }] }), groups);
    expect(r.required).toEqual(["9"]);
    expect(r.duplicates_added).toEqual([]);
  });
});

describe("the mechanical settlement (R1, R2) and the adjudication (R3)", () => {
  it("R1: both none is a none question", () => {
    expect(mechanical(read({ verdict: "none" }), read({ verdict: "none" }))).toMatchObject({ grade: "none", required: [], accepted: [] });
  });

  it("R2: both yes takes the common required sections and accepts either reader's sections, not scope", () => {
    const a = read({ required: ["5.1", "5.1/p2"], acceptable: ["1"], scope: ["12"] });
    const b = read({ required: ["5.1"], acceptable: ["5.1/p2"] });
    const m = mechanical(a, b);
    expect(m).toMatchObject({ grade: "positive", required: ["5.1"] });
    if (m.grade !== "positive") throw new Error("not positive");
    expect(m.accepted.sort()).toEqual(["1", "5.1", "5.1/p2"]);
  });

  it("R2 at clause level: different parts of one clause make the clause required", () => {
    const m = mechanical(read({ required: ["5.1"] }), read({ required: ["5.1/p2"] }));
    expect(m).toMatchObject({ grade: "positive", required: ["5.1", "5.1/p2"] });
  });

  it("R3: different verdicts, an ambiguous reading, or no common clause go to the adjudicator", () => {
    expect(mechanical(read({ required: ["5.1"] }), read({ verdict: "none" })).grade).toBe("adjudicate");
    expect(mechanical(read({ verdict: "ambiguous", required: ["5.1"] }), read({ required: ["5.1"] })).grade).toBe("adjudicate");
    expect(mechanical(read({ required: ["5.1"] }), read({ required: ["9"] })).grade).toBe("adjudicate");
  });

  it("an adjudicated positive keeps only sections a reader named; none named makes it disputed", () => {
    const a = read({ required: ["5.1"], acceptable: ["1"] }), b = read({ verdict: "none" });
    expect(applyAdjudication(a, b, { decision: "positive", required: ["5.1", "12"], reason: "r" })).toMatchObject({ grade: "positive", required: ["5.1"], accepted: ["5.1", "1"] });
    expect(applyAdjudication(a, b, { decision: "positive", required: ["12"], reason: "r" })).toMatchObject({ grade: "scope_disputed", yes_reading: ["5.1", "1"] });
    expect(applyAdjudication(a, b, { decision: "none", required: [], reason: "r" })).toMatchObject({ grade: "none" });
    expect(applyAdjudication(a, b, { decision: "disputed", required: [], reason: "r" })).toMatchObject({ grade: "scope_disputed" });
  });

  it("the rows grade citation records through the settled key's own functions", () => {
    const m = mechanical(read({ required: ["5.1"] }), read({ required: ["5.1"], acceptable: ["5.1/p2"] }));
    if (m.grade !== "positive") throw new Error("not positive");
    const row = { qid: "HO-T01-rofr", grade: m.grade, required: m.required, accepted: m.accepted } as SettledRow;
    const rec = (sections: string[]) => ({ qid: row.qid, answered: true, found: true, cited: sections.map((section) => ({ section, faithful: true })) });
    expect(grade(rec(["5.1/p2"]), settledLabel(row), "strict").strict_found).toBe(false);
    expect(grade(rec(["5.1/p2"]), settledLabel(row), "clause").strict_found).toBe(true);
  });

  it("readersAgree uses the committed comparison", () => {
    expect(readersAgree(read({ required: ["5.1"], acceptable: ["5.1/p2"] }), read({ required: ["5.1/p2"] })).agree).toBe(false);
    expect(readersAgree(read({ required: ["5.1"], acceptable: ["5.1/p2"] }), read({ required: ["5.1/p2"], acceptable: ["5.1"] })).agree).toBe(true);
  });
});

describe("gradeTerm", () => {
  const term = (kind: string, statement: string, quote: string, period: RawReading["terms"][number]["period"] = null) => ({ kind, statement, section: "5.1", quote, period });
  const a = read({ required: ["5.1"], terms: [term("period", "30 days after the notice", "within thirty (30) days after receipt of the Notice", { n: 30, unit: "day", starts: "receipt of the notice" }), term("holder", "Each Holder holds the right", "Each Holder shall have a right of first refusal")] });
  const b = read({ required: ["5.1"], terms: [term("holder", "The holders may buy first", "Each Holder shall have a right of first refusal"), term("period", "Thirty days from the notice", "within thirty (30) days after receipt of the Notice", { n: 30, unit: "day", starts: "notice received" })] });
  const merged = (over: Partial<MergedTerm>): MergedTerm => ({ id: "t", kind: "holder", statement: "s", sections: ["5.1"], period: null, match: [["holder"]], from_a: [1], from_b: [0], ...over });

  it("grades a term both readers state in a required clause with keywords both carry", () => {
    expect(gradeTerm(merged({}), a, b, ["5.1"])).toMatchObject({ graded: true });
    expect(gradeTerm(merged({ kind: "period", match: null, period: { n: 30, unit: "day", from: [["notice"]] }, from_a: [0], from_b: [1] }), a, b, ["5.1"])).toMatchObject({ graded: true, period: { from: [["notice"]] } });
  });

  it("keeps a period's length but drops a start both readers do not word", () => {
    expect(gradeTerm(merged({ kind: "period", match: null, period: { n: 30, unit: "day", from: [["closing"]] }, from_a: [0], from_b: [1] }), a, b, ["5.1"])).toMatchObject({ graded: true, period: { from: null } });
  });

  it("lists as optional a term one reader states, outside the required clauses, with another length, or with keywords one reader lacks", () => {
    expect(gradeTerm(merged({ from_b: [] }), a, b, ["5.1"]).why_optional).toBe("only reader A states it");
    expect(gradeTerm(merged({ sections: ["12"] }), a, b, ["5.1"]).why_optional).toBe("its sections are outside the required clauses");
    expect(gradeTerm(merged({ kind: "period", match: null, period: { n: 60, unit: "day", from: null }, from_a: [0], from_b: [1] }), a, b, ["5.1"]).graded).toBe(false);
    expect(gradeTerm(merged({ match: [["holders may"]] }), a, b, ["5.1"]).graded).toBe(false);
  });
});

describe("agreement measures", () => {
  it("computes Cohen's kappa and Jaccard", () => {
    expect(cohenKappa([["yes", "yes"], ["none", "none"], ["yes", "none"], ["none", "yes"]])).toBeCloseTo(0);
    expect(cohenKappa([["yes", "yes"], ["none", "none"]])).toBe(1);
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
  });
});

describe("the spend guard", () => {
  it("refuses a reservation past the cap, counts open reservations at their worst case, and settles once", () => {
    const dir = mkdtempSync(join(tmpdir(), "heldout-guard-"));
    const file = join(dir, "spend.jsonl"), ledger = join(dir, "ledger.jsonl");
    reserve("one", 6, "first", 10, file);
    expect(() => reserve("two", 5, "second", 10, file)).toThrow(/would pass the \$10 cap/);
    settle("one", 2.5, { label: "first" }, file, ledger);
    reserve("two", 5, "second", 10, file);
    expect(readGuard(file)).toMatchObject({ settled: 2.5, open: 5, total: 7.5, openIds: ["two"] });
    expect(() => settle("one", 1, {}, file, ledger)).toThrow(/not an open reservation/);
    expect(readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l).cost_usd)).toEqual([2.5]);
    expect(() => reserve("three", 0, "free?", 10, file)).toThrow(/without a working estimate/);
  });

  it("only lowers the US$20 cap", () => {
    expect(capUsd(undefined)).toBe(20);
    expect(capUsd("5")).toBe(5);
    expect(() => capUsd("25")).toThrow(/only lower/);
    expect(() => capUsd("lots")).toThrow();
  });

  it("refuses a ledger with a settlement for an unknown reservation", () => {
    const dir = mkdtempSync(join(tmpdir(), "heldout-guard-"));
    const file = join(dir, "spend.jsonl");
    writeFileSync(file, `${JSON.stringify({ kind: "settle", id: "x", usd: 1, detail: {}, ts: "t" })}\n`);
    expect(() => readGuard(file)).toThrow(/unknown reservation/);
  });
});

describe("the committed held-out set", () => {
  const dir = "eval/realism/heldout";
  const sel = JSON.parse(readFileSync(join(dir, "selection.json"), "utf8")) as { agreements: { issuer_id: string; title: string; family: string; split: string; stratum: string }[] };
  const qs = (JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as { questions: { qid: string; issuer_id: string; kind: string; split: string; question: string; query: string }[] }).questions;
  const committedTitles = new Set((JSON.parse(readFileSync("eval/realism/real-rules-questions.json", "utf8")) as { questions?: { issuer_name?: string }[] } & Record<string, unknown>).questions?.map((q) => q.issuer_name) ?? []);

  it("asks every agreement all three reworded questions, in its agreement's split", () => {
    expect(sel.agreements).toHaveLength(78);
    expect(qs).toHaveLength(78 * 3);
    const split = new Map(sel.agreements.map((a) => [a.issuer_id, a.split]));
    for (const a of sel.agreements) expect(qs.filter((q) => q.issuer_id === a.issuer_id).map((q) => q.kind).sort()).toEqual([...KINDS].sort());
    for (const q of qs) {
      expect(q.split).toBe(split.get(q.issuer_id));
      expect(q.question).toBe(HELDOUT_QUESTIONS[q.kind as keyof typeof HELDOUT_QUESTIONS].question);
    }
  });

  it("has a key the settled-key grader reads and a rubric the terms grader reads", () => {
    const key = (JSON.parse(readFileSync(join(dir, "key.json"), "utf8")) as { questions: SettledRow[] }).questions;
    const rubric = (JSON.parse(readFileSync(join(dir, "rubric.json"), "utf8")) as { questions: RubricRow[] }).questions;
    expect(key.map((k) => k.qid)).toEqual(qs.map((q) => q.qid));
    for (const k of key) {
      if (k.grade === "positive") {
        expect(k.required.length).toBeGreaterThan(0);
        for (const s of k.required) expect(k.accepted).toContain(s);
      } else expect(k.required).toEqual([]);
      const cites = k.grade === "positive" ? [{ section: k.required[0], faithful: true }] : [];
      const g = grade({ qid: k.qid, answered: true, found: k.grade === "positive", cited: cites }, settledLabel(k), "strict");
      expect(g.strict_found || g.outcome === "correct_none" || k.grade === "scope_disputed").toBe(true);
    }
    const positives = new Set(key.filter((k) => k.grade === "positive").map((k) => k.qid));
    expect(new Set(rubric.map((r) => r.qid))).toEqual(positives);
    for (const r of rubric) {
      expect(r.terms.some((t) => t.graded)).toBe(true);
      expect(gradeProse(r, "").complete).toBe(false);
    }
  });

  it("keeps every template family in one split and draws no committed agreement", () => {
    const familySplit = new Map<string, Set<string>>();
    for (const a of sel.agreements) familySplit.set(a.family, new Set([...(familySplit.get(a.family) ?? []), a.split]));
    for (const s of familySplit.values()) expect(s.size).toBe(1);
    for (const a of sel.agreements) expect(committedTitles.has(a.title)).toBe(false);
    expect(sel.agreements.filter((a) => a.split === "smoke")).toHaveLength(6);
  });
});
