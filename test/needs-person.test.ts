/**
 * The "needs a person" round's grading (scripts/realism/needs-person-lib.ts): needs_person is correct on
 * a scope-disputed question, an escalation (never a pass) on a graded one, and every other answer is
 * graded as the settled-key re-score grades it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SETTLED_KEY_PATH } from "../scripts/realism/build-settled-key.js";
import { gradeNp, summarizeNp, type NpRecord } from "../scripts/realism/needs-person-lib.js";
import type { SettledRow } from "../scripts/realism/settled-key-lib.js";

const row = (qid: string, grade: SettledRow["grade"], o: Partial<SettledRow> = {}): SettledRow =>
  ({ qid, half: "tune", source: "cuad", kind: "rofr", grade, required: grade === "positive" ? ["1"] : [], accepted: grade === "positive" ? ["1", "1/p2"] : [], rule: "r", readers_agree: true, disagreement: null, committed: [], readings: {} as SettledRow["readings"], ...o });
const cite = (qid: string, sections: string[], o: Partial<NpRecord> = {}): NpRecord => ({ qid, answered: true, found: true, cited: sections.map((section) => ({ section, faithful: true })), raw_citations: sections.length, ...o });
const none = (qid: string): NpRecord => ({ qid, answered: true, found: false, cited: [], raw_citations: 0 });
const np = (qid: string): NpRecord => ({ qid, answered: true, found: null, cited: [], raw_citations: null, needs_person: { reason: "whether a licence is a transfer", considered: ["3.5"], considered_unknown: [] } });

describe("gradeNp", () => {
  it("passes needs_person on a scope-disputed question and fails every other answer there", () => {
    const d = row("D", "scope_disputed");
    expect(gradeNp(np("D"), d, "strict")).toEqual({ verdict: "pass", outcome: "needs_person" });
    expect(gradeNp(cite("D", ["3.5"]), d, "strict")).toEqual({ verdict: "fail", outcome: "cited" });
    expect(gradeNp(none("D"), d, "strict")).toEqual({ verdict: "fail", outcome: "said_none" });
    expect(gradeNp({ qid: "D", answered: false, found: null, cited: [] }, d, "strict")).toEqual({ verdict: "fail", outcome: "no_answer" });
  });
  it("counts needs_person on a graded positive or 'none' question as an escalation, under both countings", () => {
    for (const c of ["strict", "clause"] as const) {
      expect(gradeNp(np("P"), row("P", "positive"), c)).toEqual({ verdict: "escalated", outcome: "needs_person" });
      expect(gradeNp(np("N"), row("N", "none"), c)).toEqual({ verdict: "escalated", outcome: "needs_person" });
    }
  });
  it("grades every other answer as the settled-key re-score does", () => {
    const p = row("P", "positive");
    expect(gradeNp(cite("P", ["1"]), p, "strict")).toEqual({ verdict: "pass", outcome: "found_and_cited" });
    expect(gradeNp(cite("P", ["9"]), p, "strict")).toEqual({ verdict: "fail", outcome: "cited_wrong_clause" });
    expect(gradeNp(none("P"), p, "strict")).toEqual({ verdict: "fail", outcome: "missed" });
    // One required citation outnumbered by two off-label parts: strict fails, clause-level counts 1/p2 with 1.
    expect(gradeNp(cite("P", ["1", "8", "9"]), p, "strict").verdict).toBe("fail");
    expect(gradeNp(cite("P", ["1", "1/p2"]), p, "clause").verdict).toBe("pass");
    expect(gradeNp(none("N"), row("N", "none"), "strict")).toEqual({ verdict: "pass", outcome: "correct_none" });
    expect(gradeNp(cite("N", ["1"]), row("N", "none"), "strict")).toEqual({ verdict: "fail", outcome: "false_positive" });
  });
  it("does not let found: null pass as a 'none' without a needs_person record", () => {
    expect(gradeNp({ qid: "N", answered: true, found: null, cited: [] }, row("N", "none"), "strict")).toEqual({ verdict: "fail", outcome: "malformed" });
  });
});

describe("summarizeNp", () => {
  const key = [row("P1", "positive"), row("P2", "positive"), row("P3", "positive"), row("N1", "none"), row("D1", "scope_disputed"), row("D2", "scope_disputed")];
  it("reports strict, clause-level, escalations and the disputed questions apart", () => {
    const s = summarizeNp([cite("P1", ["1"]), np("P2"), cite("P3", ["1", "1/p3", "8"]), np("N1"), np("D1"), none("D2")], key);
    expect(s.positives_strict).toEqual({ pass: 1, of: 3 });
    expect(s.positives_clause).toEqual({ pass: 2, of: 3 });
    expect(s.none).toEqual({ pass: 0, of: 1 });
    expect(s.graded_strict).toEqual({ pass: 1, of: 4 });
    expect(s.escalations).toEqual({ positives: 1, none: 1, all: 2, of: 4, rate: 0.5, qids: ["P2", "N1"] });
    expect(s.disputed).toEqual({ pass: 1, of: 2, answers: { D1: "needs_person", D2: "said_none" } });
    expect(s.all_strict).toEqual({ pass: 2, of: 6 });
  });
  it("cannot be won by flagging everything", () => {
    const s = summarizeNp(key.map((r) => np(r.qid)), key);
    expect(s.disputed.pass).toBe(2);
    expect(s.graded_strict.pass).toBe(0);
    expect(s.escalations.rate).toBe(1);
    expect(s.all_strict.pass).toBe(2);
  });
  it("refuses a draw that does not hold exactly one record per question", () => {
    expect(() => summarizeNp([cite("P1", ["1"])], key)).toThrow(/missing/);
    expect(() => summarizeNp([...key.map((r) => np(r.qid)), np("X")], key)).toThrow(/unexpected X/);
    expect(() => summarizeNp([...key.map((r) => np(r.qid)), np("P1")], key)).toThrow(/repeated/);
  });
  it("on the settled key, flagging everything scores the 5 disputed questions and nothing else", () => {
    const settled = (JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { questions: SettledRow[] }).questions;
    const s = summarizeNp(settled.map((r) => np(r.qid)), settled);
    expect(s.disputed).toMatchObject({ pass: 5, of: 5 });
    expect(s.graded_strict).toEqual({ pass: 0, of: 58 });
    expect(s.escalations).toMatchObject({ positives: 53, none: 5, all: 58, of: 58, rate: 1 });
    expect(s.all_strict).toEqual({ pass: 5, of: 63 });
  });
});
