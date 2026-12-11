/**
 * The terms rubric for the real-agreement questions (scripts/realism/rubric-lib.ts, build-rubric.ts,
 * rubric-judge.ts): the duration normaliser, field-by-field grading with the judge only where code
 * cannot decide, prose grading, the graded/optional rule, and the committed rubric file.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RUBRIC_PATH, checkRubric, gradedOf, provenanceProblems, type Readings } from "../scripts/realism/build-rubric.js";
import { judgePrompt, parseVerdict } from "../scripts/realism/rubric-judge.js";
import { gradeDraw } from "../scripts/realism/rubric-rescore.js";
import { SETTLED_KEY_PATH } from "../scripts/realism/build-settled-key.js";
import {
  carries, citesTermClause, durations, gradeProse, gradeProseTerm, gradeStructured, gradeTerm, judgeKey, sameDuration, termShapeProblems, termsOf, wordsToNumber,
  type CheckedTerm, type JudgeAsk, type RubricRow, type Term,
} from "../scripts/realism/rubric-lib.js";

const d = (t: string) => durations(t).map(({ n, unit }) => `${n} ${unit}`);

describe("durations (the normaliser)", () => {
  it("reads numbers in words, digits and both, with the bracketed digits winning", () => {
    expect(d("within one hundred and eighty (180) days")).toEqual(["180 day"]);
    expect(d("a period of one hundred and eighty- (180-) days")).toEqual(["180 day"]);
    expect(d("sixty (60) days after delivery")).toEqual(["60 day"]);
    expect(d("the 60-day period")).toEqual(["60 day"]);
    expect(d("the thirty day period")).toEqual(["30 day"]);
    expect(d("twenty-one days")).toEqual(["21 day"]);
    expect(d("one hundred twenty days")).toEqual(["120 day"]);
  });
  it("reads a spelled-out duration after the article \"a\"", () => {
    expect(d("a thirty day period")).toEqual(["30 day"]);
    expect(d("The text also mentions a thirty day period")).toEqual(["30 day"]);
    expect(d("within a sixty-day window")).toEqual(["60 day"]);
    expect(d("for a hundred and eighty days")).toEqual(["180 day"]);
    expect(d("within a day")).toEqual(["1 day"]);
  });
  it("reads thousands separators and any dash, and takes no number from a section reference", () => {
    expect(d("1,015 days")).toEqual(["1015 day"]);
    expect(d("10,000 days")).toEqual(["10000 day"]);
    expect(d("a 60–day window")).toEqual(["60 day"]);
    expect(d("a 60—day window")).toEqual(["60 day"]);
    expect(d("sixty–day notice")).toEqual(["60 day"]);
    expect(d("under 8.3.3 days")).toEqual([]);
    expect(d("one thousand fifteen (1,015) days")).toEqual(["1015 day"]);
  });
  it("keeps business days apart from calendar and unqualified days", () => {
    expect(d("fifteen (15) Business Days")).toEqual(["15 business_day"]);
    expect(d("20 business days after notice")).toEqual(["20 business_day"]);
    expect(d("five-business-day period")).toEqual(["5 business_day"]);
    expect(d("ten working days")).toEqual(["10 business_day"]);
    expect(d("20 calendar days after mailing")).toEqual(["20 day"]);
    expect(d("within 30 days")).toEqual(["30 day"]);
  });
  it("reads weeks, months and years, every duration in a text, and no clock time", () => {
    expect(d("three (3) weeks after receipt")).toEqual(["3 week"]);
    expect(d("within six months of the offer")).toEqual(["6 month"]);
    expect(d("After the 5-year lock-up")).toEqual(["5 year"]);
    expect(d("120 days to close, else 30 more days")).toEqual(["120 day", "30 day"]);
    expect(d("by 8:00 a.m. New York time")).toEqual([]);
    expect(d("often days later")).toEqual([]);
  });
  it("compares lengths: the same unit and number, or weeks against days", () => {
    expect(sameDuration({ n: 3, unit: "week" }, { n: 21, unit: "day" })).toBe(true);
    expect(sameDuration({ n: 15, unit: "business_day" }, { n: 15, unit: "day" })).toBe(false);
    expect(sameDuration({ n: 60, unit: "day" }, { n: 60, unit: "day" })).toBe(true);
    expect(sameDuration({ n: 2, unit: "month" }, { n: 60, unit: "day" })).toBe(false);
  });
  it("turns number words into numbers, and refuses other words", () => {
    expect(wordsToNumber("one hundred and eighty")).toBe(180);
    expect(wordsToNumber("forty-five")).toBe(45);
    expect(wordsToNumber("a")).toBe(1);
    expect(wordsToNumber("a thirty")).toBe(30);
    expect(wordsToNumber("a hundred and eighty")).toBe(180);
    expect(wordsToNumber("a sixty")).toBe(60);
    expect(wordsToNumber("several")).toBeNull();
  });
});

describe("carries (keyword groups)", () => {
  it("needs one alternative of every group, from a word start", () => {
    expect(carries("Pretzel Time may freely assign", [["pretzel"], ["free"]])).toBe(true);
    expect(carries("Pretzel Time may assign", [["pretzel"], ["free"]])).toBe(false);
    expect(carries("Covers vested shares only", [["vested"]])).toBe(true);
    expect(carries("Covers unvested shares", [["vested"]])).toBe(false);
    expect(carries("anything", undefined)).toBe(true);
  });
});

// Pretzel Time's first refusal (C06 ROFR) and Turo's Vested Shares (E03 ROFR), as the rubric holds them.
const term = (o: Partial<Term>): Term => ({ id: "t", kind: "limit", statement: "s", sections: ["1"], audit: "a", second: { section: "1", excerpt: "b" }, graded: true, why_optional: null, ...o });
const sixty = term({ id: "exercise-60", kind: "period", statement: "60 days from delivery of the copy of the offer", sections: ["16/p8"], period: { n: 60, unit: "day", from: [["offer", "copy"]] } });
const vested = term({ id: "vested-only", kind: "limit", statement: "in the early-exercise form the right covers Vested Shares only", sections: ["8.3.3/p16"], match: [["vested"]] });
const f = (o: Partial<CheckedTerm>): CheckedTerm => ({ kind: "period", text: "", section: "16/p8", quote: "q".repeat(20), faithful: true, ...o });

describe("gradeTerm (field by field)", () => {
  it("catches the missing 60-day period when only the later windows are stated", () => {
    const fields = [f({ text: "a sale not completed within 120 days revives the right", period: "120 days", section: "16/p9" }), f({ text: "Pretzel Time then gets 30 more days", period: "30 days", section: "16/p9" })];
    expect(gradeTerm("C06", sixty, fields)).toMatchObject({ result: "missing", by: "code" });
  });
  it("matches the period in code when its length and trigger are stated, in words or digits", () => {
    expect(gradeTerm("C06", sixty, [f({ text: "Pretzel Time may match", period: "sixty (60) days", starts: "delivery of the offer copy" })])).toMatchObject({ result: "stated", by: "code", field: 0 });
  });
  it("asks the judge only when the length is right and the trigger is worded differently, and uses its verdict", () => {
    const fields = [f({ text: "Pretzel Time may match", period: "60 days", starts: "the franchisee's notice" })];
    const asks: JudgeAsk[] = [];
    expect(gradeTerm("C06", sixty, fields, undefined, asks)).toMatchObject({ result: "undecided" });
    expect(asks).toHaveLength(1);
    expect(asks[0].ask).toBe("trigger");
    expect(gradeTerm("C06", sixty, fields, () => 0)).toMatchObject({ result: "stated", by: "judge", field: 0 });
    expect(gradeTerm("C06", sixty, fields, () => null)).toMatchObject({ result: "missing", by: "judge" });
  });
  it("does not let business days stand for calendar days", () => {
    expect(gradeTerm("C06", sixty, [f({ text: "x", period: "60 business days", starts: "delivery of the offer" })])).toMatchObject({ result: "missing", by: "code" });
  });
  it("counts a field with an unfaithful citation as unsupported, and prefers a faithful one", () => {
    expect(gradeTerm("C06", sixty, [f({ period: "60 days", starts: "offer", faithful: false })])).toMatchObject({ result: "unsupported" });
    expect(gradeTerm("C06", sixty, [f({ period: "60 days", starts: "offer", faithful: false }), f({ period: "60 days", starts: "offer" })])).toMatchObject({ result: "stated", field: 1 });
  });
  it("catches Vested versus all Shares: code passes 'Vested Shares only'; 'all Shares' citing the clause goes to the judge", () => {
    expect(gradeTerm("E03", vested, [f({ kind: "limit", text: "the early-exercise form covers Vested Shares only", section: "8.3.3/p16" })])).toMatchObject({ result: "stated", by: "code" });
    const allShares = [f({ kind: "limit", text: "the right covers any transfer of Shares", section: "8.3.3/p16" })];
    const asks: JudgeAsk[] = [];
    expect(gradeTerm("E03", vested, allShares, undefined, asks)).toMatchObject({ result: "undecided" });
    expect(asks[0].ask).toBe("term");
    expect(gradeTerm("E03", vested, allShares, () => null)).toMatchObject({ result: "missing", by: "judge" });
    expect(gradeTerm("E03", vested, [f({ kind: "limit", text: "covers Shares", section: "5.3/p29" })])).toMatchObject({ result: "missing", by: "code" });
  });
  it("does not credit in code a limit field that negates or broadens it: it goes to the judge", () => {
    for (const text of ["covers all Shares, vested or unvested", "covers non-vested Shares", "covers vested and unvested Shares", "covers, but is not limited to, Vested Shares", "covers Shares whether or not vested", "covers Shares regardless of vesting, including vested ones"]) {
      const fields = [f({ kind: "limit", text, section: "8.3.3/p16" })];
      const asks: JudgeAsk[] = [];
      expect(gradeTerm("E03", vested, fields, undefined, asks), text).toMatchObject({ result: "undecided" });
      expect(asks.map((a) => [a.ask, a.fields.map((x) => x.index)]), text).toEqual([["term", [0]]]);
      expect(gradeTerm("E03", vested, fields, () => null), text).toMatchObject({ result: "missing", by: "judge" });
    }
    expect(gradeTerm("E03", vested, [f({ kind: "limit", text: "covers vested or unvested Shares", section: "8.3.3/p16" }), f({ kind: "limit", text: "covers Vested Shares only", section: "8.3.3/p16" })])).toMatchObject({ result: "stated", by: "code", field: 1 });
    for (const text of ["covers Vested Shares only, regardless of the transferee", "covers Vested Shares only; transfers include but are not limited to gifts"]) {
      expect(gradeTerm("E03", vested, [f({ kind: "limit", text, section: "8.3.3/p16" })]), text).toMatchObject({ result: "stated", by: "code" });
    }
  });
  it("reads the negation across brackets and colons, not across sentences", () => {
    for (const text of ["covers Vested Shares (and unvested Shares)", "covers Vested Shares (including unvested Shares)", "Vested Shares: vested or unvested"]) {
      expect(gradeTerm("E03", vested, [f({ kind: "limit", text, section: "8.3.3/p16" })]), text).toMatchObject({ result: "undecided" });
      expect(gradeProseTerm(vested, text), text).toBe("undecided");
    }
    expect(gradeProseTerm(vested, "The form covers Vested Shares only. Unvested shares are repurchased at cost under 8.3.3.")).toBe("stated");
  });
  it("takes a term's value only from a field citing the term's own clause", () => {
    const sale180 = term({ id: "sale-180", kind: "period", sections: ["12.3"], period: { n: 180, unit: "day" } });
    const issuance = f({ text: "After the 10 days, the issuer has 180 days to sell", period: "180 days", section: "Article XII" });
    expect(gradeTerm("C03", sale180, [issuance])).toMatchObject({ result: "missing", by: "code" });
    expect(gradeTerm("C03", sale180, [issuance, f({ text: "the seller has 180 days to sell", period: "180 days", section: "12.3/p2" })])).toMatchObject({ result: "stated", by: "code", field: 1 });
    expect(citesTermClause({ sections: ["15.4"] }, "15.4.1")).toBe(true);
    expect(citesTermClause({ sections: ["16/p8"] }, "section 16/p7")).toBe(true);
    expect(citesTermClause({ sections: ["12.3"] }, "12.30")).toBe(false);
    expect(citesTermClause({ sections: ["12.3"] }, "12")).toBe(false);
    expect(citesTermClause({ sections: ["8.3.3/p16"] }, "8.3")).toBe(false);
    expect(gradeTerm("C03", sale180, [f({ text: "the issuer has 180 days to sell", period: "180 days", section: "12" })])).toMatchObject({ result: "missing", by: "code" });
  });
  it("keys a judge question to the exact fields shown", () => {
    const a = [{ index: 0, field: f({ text: "x" }) }];
    expect(judgeKey("Q", "t", "term", a)).toBe(judgeKey("Q", "t", "term", a));
    expect(judgeKey("Q", "t", "term", a)).not.toBe(judgeKey("Q", "t", "term", [{ index: 0, field: f({ text: "y" }) }]));
  });
});

describe("gradeStructured and gradeProse", () => {
  const row: RubricRow = { qid: "REAL-C06-rofr", half: "tune", kind: "rofr", required: ["16/p8"], terms: [sixty, term({ id: "holder", kind: "holder", sections: ["16/p8"], match: [["pretzel"]] }), term({ id: "opt", graded: false, why_optional: "only one reader", match: [["never"]] })] };
  it("grades only the graded terms, and counts a right citation with a missing period as incomplete", () => {
    const g = gradeStructured(row, [f({ kind: "holder", text: "Pretzel Time holds it" }), f({ text: "later window", period: "120 days" })]);
    expect(g).toMatchObject({ graded: 2, stated: 1, complete: false });
  });
  it("grades prose in code: the length and the trigger must both appear", () => {
    expect(gradeProse(row, "Pretzel Time may match within 60 days of receiving the offer.")).toMatchObject({ graded: 2, stated: 2, complete: true });
    expect(gradeProse(row, "Pretzel Time has a right; a sale not completed within 120 days revives it for 30 days.")).toMatchObject({ stated: 1, complete: false, missing: ["exercise-60"] });
    expect(gradeProseTerm(sixty, "within 60 days of the notice")).toBe("missing");
    expect(gradeProse(row, null)).toMatchObject({ stated: 0 });
  });
  it("leaves a prose limit with a negation or broadening near its keyword undecided, never not stated", () => {
    for (const p of ["Turo may buy all Shares, vested or unvested.", "The right covers non-vested Shares.", "It covers, but is not limited to, Vested Shares.", "It covers Shares whether or not vested.", "It covers Shares not limited to Vested Shares."]) expect(gradeProseTerm(vested, p), p).toBe("undecided");
    expect(gradeProseTerm(vested, "The right covers unvested Shares.")).toBe("missing");
    expect(gradeProseTerm(vested, "In the early-exercise form the right covers Vested Shares only.")).toBe("stated");
    expect(gradeProseTerm(vested, "Turo's ROFR covers Vested Shares only, regardless of the transferee.")).toBe("stated");
    expect(gradeProseTerm(vested, "Turo's ROFR covers Vested Shares; transfers include but are not limited to gifts.")).toBe("stated");
    expect(gradeProse({ qid: "REAL-E03-rofr", half: "test", kind: "rofr", required: ["8.3.3/p16"], terms: [vested] }, "It covers Shares whether or not vested.")).toMatchObject({ stated: 0, complete: false, missing: [], undecided: ["vested-only"] });
  });
  const contrasts = ["covers Vested Shares only, not unvested Shares", "covers Vested Shares, excluding unvested Shares", "covers Vested Shares, except for unvested Shares", "covers Vested Shares other than the unvested Shares", "covers Vested Shares but not non-vested Shares"];
  const broadened = ["covers Shares, vested or unvested", "covers vested and unvested Shares", "covers Shares whether or not vested", "covers, but is not limited to, Vested Shares"];
  it("grades neither way, in prose or on a field, a contrast or a broadening near the keyword: both go to the judge", () => {
    for (const t of [...contrasts, ...broadened]) {
      const asks: JudgeAsk[] = [];
      expect(gradeProseTerm(vested, `${t}.`, undefined, asks), t).toBe("undecided");
      expect(asks, t).toHaveLength(1);
      expect(gradeTerm("E03", vested, [f({ kind: "limit", text: t, section: "8.3.3/p16" })]), t).toMatchObject({ result: "undecided" });
    }
  });
  it("sends a prose limit with a negation to the judge and uses its verdict", () => {
    const p = "Turo may buy all Shares, vested or unvested.";
    const asks: JudgeAsk[] = [];
    expect(gradeProseTerm(vested, p, () => undefined, asks, "REAL-E03-rofr")).toBe("undecided");
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ qid: "REAL-E03-rofr", ask: "term", fields: [{ index: 0, field: { kind: "prose", text: p } }] });
    expect(gradeProseTerm(vested, p, () => 0)).toBe("stated");
    expect(gradeProseTerm(vested, p, () => null)).toBe("missing");
    expect(gradeProseTerm(vested, "covers Vested Shares only.", () => { throw new Error("judge asked"); })).toBe("stated");
  });
});

describe("structured answer shape", () => {
  it("reads fields, dropping malformed ones and section prefixes", () => {
    expect(termsOf([{ kind: "period", text: "t", period: "60 days", section: "Section 16/p8", quote: "q" }, { text: 3 }, null])).toEqual([{ kind: "period", text: "t", period: "60 days", section: "16/p8", quote: "q" }]);
    expect(termsOf("[]")).toEqual([]);
    expect(termsOf("not json")).toEqual([]);
  });
  it("refuses a found answer without terms, and malformed or mis-kinded fields", () => {
    expect(termShapeProblems(undefined, true)).toHaveLength(1);
    expect(termShapeProblems([], true)).toHaveLength(1);
    expect(termShapeProblems(undefined, false)).toEqual([]);
    expect(termShapeProblems([{ kind: "period", text: "t", section: "1", quote: "q" }], true)).toEqual([]);
    expect(termShapeProblems([{ kind: "deadline", text: "t", section: "1", quote: "q" }], true)[0]).toContain("kind must be one of");
    expect(termShapeProblems([{ kind: "period", text: "t" }], true)[0]).toContain("needs kind, text, section and quote");
    expect(termShapeProblems({}, true)).toHaveLength(1);
  });
});

describe("the judge", () => {
  it("reads a field index from the reply, and treats anything else as not stated", () => {
    expect(parseVerdict('{"field": 1, "why": "same"}', [0, 1])).toEqual({ field: 1, why: "same" });
    expect(parseVerdict('Sure: {"field": 2, "why": "x"}', [0, 1]).field).toBeNull();
    expect(parseVerdict('{"field": null, "why": "no"}', [0]).field).toBeNull();
    expect(parseVerdict("no json", [0]).field).toBeNull();
  });
  it("shows the fact, and for a trigger question the length already matched", () => {
    const p = judgePrompt({ key: "k", qid: "REAL-C06-rofr", term: sixty, ask: "trigger", fields: [{ index: 0, field: f({ text: "Pretzel Time may match", period: "60 days", starts: "notice" }) }] });
    expect(p).toContain("A period of 60 days");
    expect(p).toContain("[0] (period) Pretzel Time may match | period: 60 days | starts: notice | section 16/p8");
  });
});

describe("the graded rule and provenance", () => {
  const r: Readings = { audit: { facts: "Pretzel Time ROFR: 60 days from delivery of the offer.", period: "60 days" }, second: [{ section_id: "16/p8", term: "Pretzel Time can match within 60 days of delivery of the exact offer copy." }] };
  it("grades a term both readers name inside a required clause, and lists the rest as optional", () => {
    expect(gradedOf(sixty, ["16/p7"])).toEqual({ graded: true, why_optional: null });
    expect(gradedOf({ ...sixty, audit: null }, ["16/p8"]).graded).toBe(false);
    expect(gradedOf({ ...sixty, sections: ["2.4"] }, ["2.1"]).why_optional).toContain("outside the required clauses");
  });
  it("checks every excerpt against the readings and every stated length against the period", () => {
    const spec = { ...sixty, audit: "60 days from delivery of the offer", second: { section: "16/p8", excerpt: "within 60 days of delivery" } };
    expect(provenanceProblems("Q", spec, r)).toEqual([]);
    expect(provenanceProblems("Q", { ...spec, audit: "90 days" }, r)[0]).toContain("not in its facts");
    expect(provenanceProblems("Q", { ...spec, second: { section: "16/p9", excerpt: "within 60 days" } }, r)[0]).toContain("not in its key term");
    expect(provenanceProblems("Q", { ...spec, period: { n: 30, unit: "day" } }, r).join()).toContain("not 30 day");
  });
  it("the committed rubric re-derives from rubric-terms.ts and its own readings", () => {
    const file = JSON.parse(readFileSync(RUBRIC_PATH, "utf8"));
    expect(checkRubric(file)).toEqual([]);
    expect(file.counts.questions).toBe(53);
    const c06 = file.questions.find((q: { qid: string }) => q.qid === "REAL-C06-rofr").terms.find((x: Term) => x.id === "exercise-60");
    expect(c06).toMatchObject({ graded: true, period: { n: 60, unit: "day" } });
    const e03 = file.questions.find((q: { qid: string }) => q.qid === "REAL-E03-rofr").terms.find((x: Term) => x.id === "vested-only");
    expect(e03.graded).toBe(true);
  });
});

describe("the committed rubric on recorded answers", () => {
  const rubric = JSON.parse(readFileSync(RUBRIC_PATH, "utf8")).questions;
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")).questions;
  it("does not credit RevMed's affiliate exception without its consent qualifier (C08 assignment)", () => {
    const row = rubric.find((r: RubricRow) => r.qid === "REAL-C08-assignment");
    const without = [f({ kind: "exception", text: "Sanofi may assign to its Affiliates without consent; RevMed needs Sanofi's consent for its Affiliates.", section: "15.2" })];
    const g = gradeStructured(row, without).terms.find((t) => t.id === "revmed-affiliates");
    expect(g?.by).not.toBe("code");
    expect(g?.result).not.toBe("stated");
    const withQ = [f({ kind: "exception", text: "RevMed may assign to its Affiliates with Sanofi's consent, not unreasonably withheld.", section: "15.2" })];
    expect(gradeStructured(row, withQ).terms.find((t) => t.id === "revmed-affiliates")).toMatchObject({ result: "stated", by: "code" });
  });
  it("sends a flipped consent qualifier on C08's RevMed exception to the judge, in prose and on fields", () => {
    const row = rubric.find((r: RubricRow) => r.qid === "REAL-C08-assignment");
    const t = row.terms.find((x: Term) => x.id === "revmed-affiliates");
    for (const text of ["RevMed needs Sanofi's consent to assign to affiliates, and consent may be unreasonably withheld.", "RevMed's affiliate assignments are not subject to a not unreasonably withheld standard."]) {
      expect(gradeProseTerm(t, text), text).toBe("undecided");
      expect(gradeTerm(row.qid, t, [f({ kind: "exception", text, section: "15.2" })]), text).toMatchObject({ result: "undecided" });
    }
    expect(gradeProseTerm(t, "RevMed may assign to its Affiliates with Sanofi's consent, which may not be unreasonably withheld.")).toBe("stated");
  });
  it("does not take E06's later windows' start from the words 'secondary' or 'tertiary' alone", () => {
    const row = rubric.find((r: RubricRow) => r.qid === "REAL-E06-rofr");
    const t = row.terms.find((x: Term) => x.id === "later-15");
    expect(gradeProseTerm(t, "Secondary and tertiary holders then each have 15 days.")).toBe("missing");
    expect(gradeProseTerm(t, "The Class A and Class B holders each have 15 days after the prior deadline.")).toBe("stated");
  });
  it("keeps the rubric's denominators when a draw lacks records or fields", () => {
    const g = gradeDraw(key, rubric, [], undefined, [], true);
    expect(g.questions).toBe(53);
    expect(g.no_record).toHaveLength(53);
    expect(g.strict).toEqual({ pass: 0, of: 53 });
    expect(g.prose.complete).toEqual({ pass: 0, of: 53 });
    expect(g.prose.terms_stated).toEqual({ stated: 0, of: 177 });
    expect(g.structured?.terms_stated).toEqual({ stated: 0, of: 177 });
    const one = { qid: "REAL-C06-rofr", summary: "Pretzel Time has 60 days from the offer copy.", cited_sections: ["16/p8"], outcome: "found_and_cited" } as never;
    const h = gradeDraw(key, rubric, [one], undefined, [], true);
    expect(h.no_terms).toEqual(["C06-rofr"]);
    expect(h.structured?.terms_stated.of).toBe(177);
  });
});
