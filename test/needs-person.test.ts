/**
 * The "needs a person" round's grading (scripts/realism/needs-person-lib.ts): needs_person is correct on
 * a scope-disputed question, an escalation (never a pass) on a graded one, and every other answer is
 * graded as the settled-key re-score grades it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SETTLED_KEY_PATH } from "../scripts/realism/build-settled-key.js";
import { gradeNp, partialName, promptVersion, runTarget, summarizeNp, type NpRecord } from "../scripts/realism/needs-person-lib.js";
import { REALISM_REPO_DIR } from "../scripts/realism/lib.js";
import { join } from "node:path";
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

describe("the citation runner's NP options (runTarget, partialName, promptVersion)", () => {
  it("never lets an NP run write into the miss analysis's folder, whose cite-main.json is the C0 baseline", () => {
    expect(runTarget("NP", undefined)).toEqual({ arms: ["NP"], out: "needs-person" });
    expect(runTarget("C0,NP", undefined).out).toBe("needs-person");
    expect(() => runTarget("NP", "miss-analysis")).toThrow(/never writes to eval\/realism\/miss-analysis/);
    expect(() => runTarget("C0,NP", "miss-analysis")).toThrow(/C0 baseline/);
    expect(runTarget("NP", "np-rerun").out).toBe("np-rerun");
  });
  it("keeps the miss analysis's defaults for runs without NP, and refuses unknown arms or folder names", () => {
    expect(runTarget(undefined, undefined)).toEqual({ arms: ["C0", "D1"], out: "miss-analysis" });
    expect(runTarget("C0,D1", undefined).out).toBe("miss-analysis");
    expect(() => runTarget("C0,Z9", undefined)).toThrow(/--arms/);
    expect(() => runTarget("NP", "../miss-analysis")).toThrow(/folder name/);
  });
  it("keeps the miss analysis's resume file name and separates every other folder's", () => {
    expect(partialName("miss-analysis", "main")).toBe("cite-main.partial.json");
    expect(partialName("needs-person", "main")).toBe("cite-needs-person-main.partial.json");
  });
  it("writes a non-NP run's prompt_version exactly as the recorded miss-analysis run file has it", () => {
    const recorded = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "miss-analysis", "cite-main.json"), "utf8")) as { prompt_version: Record<string, string> };
    expect(promptVersion(["C0", "D1"])).toEqual(recorded.prompt_version);
    expect(Object.keys(promptVersion(["C0", "D1"]))).toEqual(Object.keys(recorded.prompt_version));
    expect(promptVersion(["NP"])).toEqual({ ...recorded.prompt_version, NP: "rr-v2 with NP_RULE added and the needs_person tool" });
  });
});
