/**
 * The settled answer key for the real-agreement questions (scripts/realism/settled-key-lib.ts,
 * build-settled-key.ts): the settlement rule, grading through scoreOutcome, and the committed key file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DECISIONS, SETTLED_KEY_PATH, checkKey } from "../scripts/realism/build-settled-key.js";
import { citationsOf, clauseOf, committedLabel, compareReadings, grade, passes, settle, underClause, type Decisions, type Reading, type SettledRow } from "../scripts/realism/settled-key-lib.js";
import { REALISM_REPO_DIR } from "../scripts/realism/lib.js";

const q = { qid: "Q1", half: "tune", source: "cuad", kind: "rofr", committed: ["1", "2"] };
const audit = (o: Partial<SettledRow["readings"]["audit"]>): SettledRow["readings"]["audit"] => ({ verdict: "yes", required: ["1"], acceptable: [], scope: [], status: "keep", blind: true, ...o });
const second = (o: Partial<Reading>): Reading => ({ verdict: "yes", required: ["1"], acceptable: [], scope: [], ...o });
const none: Decisions = { scope_disputed: {}, graded_despite_ambiguity: {} };

describe("settle (the settlement rule)", () => {
  it("requires what both readers require and accepts what either requires or accepts, never a scope tier", () => {
    const r = settle(q, audit({ required: ["1", "2"], acceptable: ["3"], scope: ["9"] }), second({ required: ["2", "4"], acceptable: ["5"] }), none);
    expect(r.grade).toBe("positive");
    expect(r.required).toEqual(["2"]);
    expect(r.accepted.sort()).toEqual(["1", "2", "3", "4", "5"]);
    expect(r.readers_agree).toBe(false);
    expect(r.disagreement).toContain("second reader requires 4");
  });
  it("makes a 'none' question when both readers find no answer", () => {
    const r = settle(q, audit({ verdict: "none", required: [] }), second({ verdict: "none", required: [] }), none);
    expect(r).toMatchObject({ grade: "none", required: [], accepted: [], readers_agree: true });
  });
  it("reports an author-listed question apart, with every section any reading names for the broader reading", () => {
    const d: Decisions = { scope_disputed: { Q1: "why" }, graded_despite_ambiguity: {} };
    const r = settle(q, audit({ verdict: "none", required: [], scope: ["7"] }), second({ required: ["8"], acceptable: ["9"] }), d);
    expect(r).toMatchObject({ grade: "scope_disputed", required: [], accepted: [] });
    expect(r.yes_reading!.sort()).toEqual(["7", "8", "9"]);
    expect(r.rule).toContain("why");
  });
  it("refuses a question the readers answer differently unless the author settled it", () => {
    expect(() => settle(q, audit({ verdict: "none", required: [] }), second({}), none)).toThrow(/scope-disputed/);
    expect(() => settle(q, audit({}), second({ verdict: "ambiguous" }), none)).toThrow(/not settled/);
    expect(() => settle(q, audit({ required: ["1"] }), second({ required: ["2"] }), none)).toThrow(/no section in common/);
  });
  it("grades an ambiguous question the author settled, and keeps its terms", () => {
    const d: Decisions = { scope_disputed: {}, graded_despite_ambiguity: { Q1: { note: "n", terms: ["15 days", "30 days"] } } };
    const r = settle(q, audit({}), second({ verdict: "ambiguous" }), d);
    expect(r).toMatchObject({ grade: "positive", required: ["1"], terms: ["15 days", "30 days"] });
  });
  it("compares readings the way the settlement's comparison did", () => {
    expect(compareReadings(second({ required: ["1"], acceptable: ["2"] }), second({ required: ["2"], acceptable: ["1"] })).agree).toBe(true);
    expect(compareReadings(second({}), second({ verdict: "ambiguous" })).disagreement).toMatch(/^verdict/);
  });
});

describe("grade (through scoreOutcome)", () => {
  const rec = (o: Record<string, unknown>) => ({ qid: "Q1", answered: true, found: true, cited_sections: ["1"], unfaithful: [], ...o });
  const label = { positive: true, required: ["1"], accepted: ["1", "2", "3"] };
  it("passes a faithful required citation that the other citations do not outnumber", () => {
    expect(grade(rec({ cited_sections: ["1", "2"] }), label, "strict")).toEqual({ strict_found: true, outcome: "found_and_cited" });
    expect(grade(rec({ cited_sections: ["1", "9"] }), label, "strict").strict_found).toBe(true);
    expect(grade(rec({ cited_sections: ["1", "8", "9"] }), label, "strict").strict_found).toBe(false);
  });
  it("does not pass an answer that cites only accepted, not required, sections", () => {
    expect(grade(rec({ cited_sections: ["2", "3"] }), label, "strict")).toEqual({ strict_found: false, outcome: "cited_wrong_clause" });
  });
  it("does not count a citation the verifier rejected", () => {
    expect(grade(rec({ cited_sections: ["1"], unfaithful: [{ section: "1" }] }), label, "strict").strict_found).toBe(false);
    expect(citationsOf(rec({ cited_sections: ["1", "1", "2"], unfaithful: [{ section: "1" }] }))).toEqual({ faithful: ["1", "2"], rejected: ["1"], total: 3 });
    expect(citationsOf({ qid: "Q1", answered: true, found: true, cited: [{ section: "1", faithful: true }, { section: "2", faithful: false }] })).toEqual({ faithful: ["1"], rejected: ["2"], total: 2 });
  });
  it("counts parts of one clause once and a sub-section with a labelled parent at clause level", () => {
    expect(clauseOf("14.7/p2")).toBe("14.7");
    expect(underClause("15.4.1", "15.4")).toBe(true);
    expect(underClause("15.41", "15.4")).toBe(false);
    const parts = rec({ cited_sections: ["1", "9", "9/p2", "9/p3"] });
    expect(grade(parts, label, "strict").strict_found).toBe(false);
    expect(grade(parts, label, "clause").strict_found).toBe(true);
    expect(grade(rec({ cited_sections: ["1.2"] }), label, "clause").strict_found).toBe(true);
  });
  it("counts rejected parts of one clause once at clause level", () => {
    // One faithful required citation against rejected 9/p2 and 9/p3: clause 9 is one off-label clause, a 1-1 tie, which passes.
    const r = rec({ cited_sections: ["1", "9/p2", "9/p3"], unfaithful: [{ section: "9/p2" }, { section: "9/p3" }] });
    expect(grade(r, label, "strict").strict_found).toBe(false);
    expect(grade(r, label, "clause")).toEqual({ strict_found: true, outcome: "found_and_cited" });
    // A clause cited both faithfully and in a rejected citation counts once, as the faithful citation does.
    expect(grade(rec({ cited_sections: ["1", "1/p2"], unfaithful: [{ section: "1/p2" }] }), label, "clause").strict_found).toBe(true);
    // Miss-analysis records carry the verifier result per citation; the same rule applies.
    const cited = [{ section: "1", faithful: true }, { section: "9/p2", faithful: false }, { section: "9/p3", faithful: false }];
    expect(grade({ qid: "Q1", answered: true, found: true, cited }, label, "clause").strict_found).toBe(true);
  });
  it("keeps scoreOutcome's malformed and negative outcomes", () => {
    expect(grade(rec({ raw_citations: 2 }), label, "strict").outcome).toBe("malformed");
    expect(grade(rec({ cited_sections: ["9", "9/p2"], raw_citations: 1 }), label, "clause").outcome).toBe("malformed");
    expect(grade(rec({ cited_sections: ["1", "1/p2"], raw_citations: 2 }), label, "clause").outcome).toBe("found_and_cited");
    const neg = { positive: false, required: [], accepted: [] };
    expect(passes(grade(rec({ found: false, cited_sections: [] }), neg, "strict"), false)).toBe(true);
    expect(passes(grade(rec({ found: false, cited_sections: ["1"] }), neg, "strict"), false)).toBe(false);
    expect(grade(rec({ answered: false }), label, "strict").outcome).toBe("no_answer");
  });
  it("reproduces the retrieval round's published C0 score under the committed key", () => {
    const cite = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "retrieval-round", "cite.json"), "utf8")) as { results: { arm: string; qid: string; answered: boolean; found: boolean | null; expected_sections: string[]; cited_sections: string[]; unfaithful: { section: string }[] }[] };
    const c0 = cite.results.filter((r) => r.arm === "C0");
    const pos = c0.filter((r) => r.expected_sections.length);
    expect(pos.filter((r) => passes(grade(r, committedLabel(r.expected_sections), "strict"), true)).length).toBe(52);
  });
});

describe("the committed settled key file", () => {
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8"));
  it("matches the settlement rule applied to its own readings, and the committed key's sections", () => {
    expect(checkKey(key)).toEqual([]);
  });
  it("has the settled counts: 54 agreed rows, 53 positives, 5 'none', 5 scope-disputed", () => {
    expect(key.counts).toEqual({ questions: 63, readers_agree: 54, positive: 53, none: 5, scope_disputed: 5 });
    expect(Object.keys(DECISIONS.scope_disputed).sort()).toEqual(["REAL-C01-rofr", "REAL-C02-rofr", "REAL-C03-change_of_control", "REAL-C05-assignment", "REAL-C08-rofr"]);
  });
  it("accepts but does not require the sections only one reader requires", () => {
    const row = (id: string) => key.questions.find((r: SettledRow) => r.qid === id) as SettledRow;
    for (const [id, s] of [["REAL-C01-change_of_control", "4.7"], ["REAL-C07-change_of_control", "15.9"], ["REAL-C10-change_of_control", "14.7/p2"], ["REAL-C11-rofr", "13"], ["REAL-E06-cosale", "2.1/p4"]]) {
      expect(row(id).accepted).toContain(s);
      expect(row(id).required).not.toContain(s);
    }
    expect(row("REAL-C13-rofr")).toMatchObject({ grade: "positive", required: ["12.03"] });
    expect(row("REAL-C13-rofr").terms!.join(" ")).toMatch(/15 days[\s\S]*30-day/);
  });
});
