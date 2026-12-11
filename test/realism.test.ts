/**
 * Realism-test helpers (scripts/realism/): the real-agreement segmenter and the
 * EDGAR HTML reader. The texts here are written for the test; no CUAD, EDGAR or Enron
 * text is used.
 */
import { describe, expect, it } from "vitest";
import { MAX_CHARS, htmlToText, overlapping, segment } from "../scripts/realism/segment.js";
import { rng, seedOf } from "../scripts/realism/lib.js";
import { parseCap } from "../scripts/realism/spend.js";
import { completeSets, looseFound, rawCitationCount, scoreOutcome } from "../scripts/realism/retrieval-round-lib.js";

const body = (n: number) => `Text of clause ${n}. `.repeat(12);

describe("segment", () => {
  it("skips a table of contents and keeps the body headings with their subsections", () => {
    const toc = "TABLE OF CONTENTS\n1. Definitions 1\n2. Transfers 3\n3. Right of First Refusal 5\n4. Notices 7\n";
    const src = `${toc}\n1. DEFINITIONS\n${body(1)}\n2. TRANSFERS\n${body(2)}\n2.1 Restrictions. ${body(21)}\n2.2 Permitted Transfers. ${body(22)}\n3. RIGHT OF FIRST REFUSAL\n${body(3)}\n3.1 Notice. ${body(31)}\n4. NOTICES\n${body(4)}`;
    const ids = segment(src).map((s) => s.section);
    expect(ids).toEqual(["preamble", "1", "2", "2.1", "2.2", "3", "3.1", "4"]);
    expect(segment(src).find((s) => s.section === "3.1")!.text.startsWith("3.1 Notice.")).toBe(true);
  });

  it("does not treat a numbered sub-list inside a section as headings", () => {
    const src = `1. GRANT\n${body(1)}\n2. TERM\n${body(2)}\n3. TRANSFER\n${body(3)}\n1. the buyer must sign a joinder;\n2. the price must be paid in cash.\n4. NOTICES\n${body(4)}\n5. MISC\n${body(5)}`;
    const ids = segment(src).map((s) => s.section);
    expect(ids).toEqual(["1", "2", "3", "4", "5"]);
    expect(segment(src).find((s) => s.section === "3")!.text).toContain("the buyer must sign a joinder");
  });

  it("reads Article and Roman-numeral headings in order", () => {
    const src = `ARTICLE I\nDEFINITIONS\n${body(1)}\nARTICLE II\nTRANSFER\n${body(2)}\nARTICLE III\nNOTICE\n${body(3)}\nARTICLE IV\nMISC\n${body(4)}\nARTICLE V\nEND\n${body(5)}`;
    expect(segment(src).map((s) => s.section)).toEqual(["Article I", "Article II", "Article III", "Article IV", "Article V"]);
    const roman = `I. APPOINTMENT\n${body(1)}\nII. FEES AND TERMS\n${body(2)}\nIII. TRANSFER RIGHTS\n${body(3)}\nIV. NOTICES\n${body(4)}\nV. GENERAL TERMS\n${body(5)}`;
    expect(segment(roman).map((s) => s.section)).toEqual(["I", "II", "III", "IV", "V"]);
  });

  it("splits a long section into parts and maps a labelled span to the parts it overlaps", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the transfer clause, which is long.`).join("\n");
    const src = `1. ONE\n${body(1)}\n2. TWO\n${long}\n${long}\n3. THREE\n${body(3)}\n4. FOUR\n${body(4)}\n5. FIVE\n${body(5)}`;
    const segs = segment(src);
    expect(segs.every((s) => s.text.length <= MAX_CHARS)).toBe(true);
    expect(segs.some((s) => s.section === "2/p2")).toBe(true);
    const at = src.indexOf("3. THREE");
    expect(overlapping(segs, at, at + 10)).toEqual(["3"]);
  });

  it("falls back to paragraph groups when a text has almost no headings", () => {
    const src = Array.from({ length: 30 }, (_, i) => `Plain paragraph ${i}. ${"word ".repeat(30)}`).join("\n\n");
    const segs = segment(src);
    expect(segs[0].section).toBe("para-1");
    expect(segs.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim()).toBe(src.replace(/\s+/g, " ").trim());
  });
});

describe("htmlToText", () => {
  it("turns block tags into lines, decodes entities and drops scripts", () => {
    const t = htmlToText('<html><script>alert(1)</script><p>Section&nbsp;2.1 <b>Right</b> of First Refusal&#8212;the Company&rsquo;s right.</p><div>3. Notices</div><table><tr><td>a</td><td>b</td></tr></table></html>');
    expect(t).toBe("Section 2.1 Right of First Refusal—the Company's right.\n\n3. Notices\n\na b");
    expect(t).not.toContain("alert");
  });

  it("reads Windows-1252 character references as the quotes they stand for", () => {
    expect(htmlToText("<p>the Company&#146;s deadline (the &#147;Notice&#148;)</p>")).toBe("the Company\u2019s deadline (the \u201cNotice\u201d)");
  });
});

describe("noise seed", () => {
  it("is deterministic per deal id", () => {
    const a = rng(seedOf("noisy:D-006"));
    const b = rng(seedOf("noisy:D-006"));
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(rng(seedOf("noisy:D-007"))()).not.toBe(rng(seedOf("noisy:D-006"))());
  });
});

describe("real-rules tune/test split", () => {
  it("regenerates from its seed, keeps every agreement on one side and covers all 63 questions", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { REALISM_REPO_DIR } = await import("../scripts/realism/lib.js");
    const { makeSplit, loadSplit } = await import("../scripts/realism/split.js");
    const qs = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-questions.json"), "utf8")).questions;
    const s = loadSplit();
    expect(makeSplit(qs)).toEqual(s);
    expect(s.tune.issuers.filter((i: string) => s.test.issuers.includes(i))).toEqual([]);
    expect([...s.tune.questions, ...s.test.questions].sort()).toEqual(qs.map((q: { qid: string }) => q.qid).sort());
    // A different seed gives a different split, so the seed is what fixes it.
    expect(makeSplit(qs, "another-seed").tune.issuers).not.toEqual(s.tune.issuers);
  });
});

describe("realism spend cap (CLARITY_REALISM_CAP_USD)", () => {
  it("is US$4 when unset, takes a positive number, and refuses anything else", () => {
    expect(parseCap(undefined)).toBe(4);
    expect(parseCap("8")).toBe(8);
    expect(parseCap("0.5")).toBe(0.5);
    for (const bad of ["8usd", "$8", "", "  ", "0", "-1", "NaN", "Infinity"]) expect(() => parseCap(bad), bad).toThrow(/CLARITY_REALISM_CAP_USD/);
  });
});

describe("scoreOutcome (the retrieval round's and the miss analysis's citation scoring)", () => {
  const rec = (o: Partial<Parameters<typeof scoreOutcome>[0]>) => scoreOutcome({ positive: true, answered: true, found: true, citations: 1, correct: 1, ...o });
  it("credits a positive only with found: true and on-label citations not outnumbered", () => {
    expect(rec({})).toEqual({ strict_found: true, outcome: "found_and_cited" });
    expect(rec({ citations: 3, correct: 1 })).toEqual({ strict_found: false, outcome: "found_and_cited" });
    expect(rec({ found: false })).toEqual({ strict_found: false, outcome: "missed" });
    expect(rec({ correct: 0 })).toEqual({ strict_found: false, outcome: "cited_wrong_clause" });
  });
  it("needs an explicit valid negative answer for a correct none", () => {
    const neg = (o: Partial<Parameters<typeof scoreOutcome>[0]>) => rec({ positive: false, found: false, citations: 0, correct: 0, ...o });
    expect(neg({}).outcome).toBe("correct_none");
    expect(neg({ answered: false, found: null }).outcome).toBe("no_answer");
    expect(neg({ found: null }).outcome).toBe("malformed");
    expect(neg({ citations: 1 }).outcome).toBe("false_positive");
    expect(neg({ found: true }).outcome).toBe("false_positive");
  });
  it("never credits a malformed or missing answer on a positive", () => {
    expect(rec({ found: null })).toEqual({ strict_found: false, outcome: "malformed" });
    expect(rec({ answered: false })).toEqual({ strict_found: false, outcome: "no_answer" });
  });
});

describe("raw citations, the loose count and complete sets (retrieval round and miss analysis)", () => {
  it("scores found: false with an unreadable citation entry as malformed, not a correct none", () => {
    const raw = rawCitationCount([{}]);
    expect(raw).toBe(1);
    expect(scoreOutcome({ positive: false, answered: true, found: false, citations: 0, correct: 0, raw_citations: raw }).outcome).toBe("malformed");
    expect(scoreOutcome({ positive: false, answered: true, found: false, citations: 0, correct: 0, raw_citations: rawCitationCount("not json") }).outcome).toBe("malformed");
    expect(scoreOutcome({ positive: false, answered: true, found: false, citations: 0, correct: 0, raw_citations: rawCitationCount("[]") }).outcome).toBe("correct_none");
    expect(scoreOutcome({ positive: true, answered: true, found: true, citations: 1, correct: 1, raw_citations: 2 })).toEqual({ strict_found: false, outcome: "malformed" });
  });
  it("keeps the loose count independent of the scored outcome", () => {
    const r = { positive: true, answered: true, found: false as boolean | null, citations: 1, correct: 1 };
    expect(scoreOutcome(r).outcome).toBe("missed");
    expect(looseFound(r)).toBe(true);
    expect(looseFound({ positive: false, correct: 1 })).toBe(false);
    expect(looseFound({ positive: true, correct: 0 })).toBe(false);
  });
  it("keeps a stopped run's complete questions, and refuses an incomplete run that did not stop", () => {
    const rec = (qid: string, arm: string, draw: number) => ({ qid, arm, draw });
    const recs = [rec("Q1", "C0", 1), rec("Q1", "D1", 1), rec("Q2", "C0", 1)];
    expect(completeSets(recs, ["Q1", "Q2", "Q3"], ["C0", "D1"], [1], true)).toEqual({ kept: ["Q1"], dropped: ["Q2", "Q3"], refuse: null });
    expect(completeSets(recs, ["Q1", "Q2", "Q3"], ["C0", "D1"], [1], false).refuse).toMatch(/did not stop/);
    expect(completeSets([...recs, rec("Q1", "C0", 1)], ["Q1", "Q2"], ["C0", "D1"], [1], true).refuse).toMatch(/repeated 1/);
    expect(completeSets([...recs, rec("Q9", "C0", 1)], ["Q1", "Q2"], ["C0", "D1"], [1], true).refuse).toMatch(/unexpected 1/);
    expect(completeSets(recs.slice(0, 2), ["Q1"], ["C0", "D1"], [1], false)).toEqual({ kept: ["Q1"], dropped: [], refuse: null });
  });
});
