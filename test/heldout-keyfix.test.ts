/**
 * Key v3 (scripts/realism/heldout/fix3-lib.ts, docs/evaluation/heldout-keyfix-prereg.md section 3): the source's
 * context and retire lines, the build checks, key v3 without the frozen union, operative coverage, and the
 * contract-backed regression records of section 3.4. No model, network or CUAD file is used.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HeldoutRow } from "../scripts/realism/heldout/corpus.js";
import { citesEveryGroup, type KeyV2Row } from "../scripts/realism/heldout/fix-lib.js";
import { checkRowsV3, keyV3, operativeCoverage, parseFactsSourceV3, type KeyV3Row } from "../scripts/realism/heldout/fix3-lib.js";
import { grade, passes, settledLabel, type CiteRecord } from "../scripts/realism/settled-key-lib.js";

const frozenRow = (qid: string, over: Partial<HeldoutRow> = {}): HeldoutRow => ({
  qid, half: "A", source: "test", kind: qid.replace(/^HO-C\d{2}-/, ""), grade: "positive", required: ["5.1"], accepted: ["5.1", "12", "20.1", "6"],
  rule: "test", readers_agree: true, disagreement: null, committed: [], stratum: "test",
  readings: {} as HeldoutRow["readings"], ...over,
} as HeldoutRow);

const SRC = `# HO-C01-rofr
verdict: positive
reread: yes
parties: the Holder = Holder Inc.
groups: 5.1 ; 6
accept: 12
context: 20.1
F holder-rofr G <5.1> <-> | the Holder | the Company proposes to sell shares | must first be offered them
F period G <6> <-> | the Holder | it receives notice | must exercise | 30 day; within; after receipt of the notice
`;

describe("the v3 source", () => {
  it("reads context and retire lines per question, and leaves the rest to the v2 parser", () => {
    const rows = parseFactsSourceV3(`${SRC}retire: 7\n`);
    expect(rows).toHaveLength(1);
    expect(rows[0].context).toEqual(["20.1"]);
    expect(rows[0].retire).toEqual(["7"]);
    expect(rows[0].groups).toEqual([["5.1"], ["6"]]);
    expect(rows[0].facts.map((f) => f.id)).toEqual(["holder-rofr", "period"]);
  });
  it("refuses a context line before the first question", () => {
    expect(() => parseFactsSourceV3(`context: 5\n${SRC}`)).toThrow(/before the first/);
  });
});

describe("the key v3 checks", () => {
  const key = new Map([["HO-C01-rofr", frozenRow("HO-C01-rofr")]]);
  it("pass a row whose every frozen accepted section is placed", () => {
    expect(checkRowsV3(parseFactsSourceV3(SRC), key)).toEqual([]);
  });
  it("flag an unplaced frozen accepted section, a group section no graded fact names, a graded fact outside the groups, and overlaps", () => {
    const bad = parseFactsSourceV3(SRC.replace("context: 20.1", "context: 12").replace("groups: 5.1 ; 6", "groups: 5.1 ; 6, 9").replace("<6> <-> | the Holder | it receives", "<8> <-> | the Holder | it receives"));
    const p = checkRowsV3(bad, key);
    expect(p.some((x) => /20\.1 is not placed/.test(x))).toBe(true);
    expect(p.some((x) => /group section 9 is named by no graded fact/.test(x))).toBe(true);
    expect(p.some((x) => /graded fact period names no section in a required group/.test(x))).toBe(true);
    expect(p.some((x) => /12 is in both accept and context/.test(x))).toBe(true);
  });
  it("flag a retired section the frozen key never accepted", () => {
    expect(checkRowsV3(parseFactsSourceV3(`${SRC}retire: 99\n`), key).some((x) => /retired section 99/.test(x))).toBe(true);
  });
});

describe("key v3", () => {
  it("does not union the frozen accepted list, and keeps context and retired sections apart", () => {
    const [k] = keyV3([frozenRow("HO-C01-rofr", { accepted: ["5.1", "12", "20.1", "6", "7"] })], parseFactsSourceV3(`${SRC}retire: 7\n`));
    expect(k.required.sort()).toEqual(["5.1", "6"]);
    expect([...k.accepted].sort()).toEqual(["12", "20.1", "5.1", "6"]);
    expect(k.context).toEqual(["20.1"]);
    expect(k.retired).toEqual(["7"]);
    expect(k.fix.changed).toBe(true);
  });
  it("credits operative coverage only with strict, every group, and no retired citation", () => {
    const row = { required_groups: [["5.1"], ["6", "6/p2"]], retired: ["7"] };
    expect(operativeCoverage(true, ["5.1", "6/p2"], row)).toBe(true);
    expect(operativeCoverage(false, ["5.1", "6/p2"], row)).toBe(false);
    expect(operativeCoverage(true, ["5.1"], row)).toBe(false);
    expect(operativeCoverage(true, ["5.1", "6", "7"], row)).toBe(false);
    expect(operativeCoverage(true, ["5.1"], { required_groups: [], retired: [] })).toBe(false);
  });
  it("refuses two rows for one question", () => {
    const two = parseFactsSourceV3(SRC);
    expect(() => keyV3([frozenRow("HO-C01-rofr")], [...two, ...two])).toThrow(/two key v3 rows/);
  });
});

// ---- the committed key: regression records (prereg section 3.4) ------------------------------------

const v2 = new Map((JSON.parse(readFileSync("eval/realism/heldout/fix/key-v2.json", "utf8")) as { questions: KeyV2Row[] }).questions.map((k) => [k.qid, k]));
const v3 = new Map((JSON.parse(readFileSync("eval/realism/heldout/fix3/key-v3.json", "utf8")) as { questions: KeyV3Row[] }).questions.map((k) => [k.qid, k]));
const rec = (qid: string, cited: string[]): CiteRecord => ({ qid, answered: true, found: true, cited_sections: cited, unfaithful: [], raw_citations: cited.length });
const strictOn = (k: HeldoutRow, r: CiteRecord) => passes(grade(r, settledLabel(k), "strict"), k.grade === "positive");
const v2All = (qid: string, cited: string[]) => { const k = v2.get(qid)!; return strictOn(k, rec(qid, cited)) && citesEveryGroup(cited, k.required_groups); };
const v3Op = (qid: string, cited: string[]) => { const k = v3.get(qid)!; return operativeCoverage(strictOn(k, rec(qid, cited)), cited, k); };

describe("the committed key v3: the review's rows", () => {
  const cases: [string, string, string[], boolean, boolean][] = [
    ["HO-C10 without 17.2", "HO-C10-change_of_control", ["19.2", "42.2", "17.1"], true, false],
    ["HO-C10 all four blocks", "HO-C10-change_of_control", ["19.2", "42.2", "17.1", "17.2"], true, true],
    ["HO-C28 10.7 and 6.4", "HO-C28-change_of_control", ["para-29", "para-18"], true, true],
    ["HO-C28 6.4 alone", "HO-C28-change_of_control", ["para-18"], false, false],
    ["HO-C36 definition and XXII only", "HO-C36-change_of_control", ["Article XIX/p2", "Article XXII"], true, false],
    ["HO-C36 operative block and XXII", "HO-C36-change_of_control", ["Article XIX", "Article XXII"], true, true],
    ["HO-C44 main clause, 21 and Attachment A 6", "HO-C44-change_of_control", ["preamble/p9", "21", "preamble/p14"], true, false],
    ["HO-C44 main clause and 21", "HO-C44-change_of_control", ["preamble/p9", "21"], true, true],
  ];
  for (const [name, qid, cited, wantV2, wantV3] of cases) {
    it(`${name}: key v2 all groups ${wantV2 ? "passes" : "fails"}, key v3 operative coverage ${wantV3 ? "passes" : "fails"}`, () => {
      expect(v2All(qid, cited)).toBe(wantV2);
      expect(v3Op(qid, cited)).toBe(wantV3);
    });
  }
  it("keeps 6.4 citable as context on HO-C28 under legacy strict, and retires Attachment A 6 on HO-C44", () => {
    expect(v3.get("HO-C28-change_of_control")!.context).toEqual(expect.arrayContaining(["para-18", "para-3", "para-4"]));
    expect(v3.get("HO-C44-change_of_control")!.retired).toEqual(["preamble/p14", "preamble/p15"]);
    expect(v3.get("HO-C44-change_of_control")!.accepted).not.toContain("preamble/p14");
  });
});

describe("the committed key v3: every positive row", () => {
  const rows = [...v3.values()].filter((k) => k.grade === "positive");
  it("fails operative coverage when any one group is missing, and passes with one section of each group", () => {
    for (const k of rows) {
      const full = k.required_groups.map((g) => g[0]);
      expect(v3Op(k.qid, full), `${k.qid} with every group`).toBe(true);
      if (k.required_groups.length < 2) continue;
      for (let i = 0; i < k.required_groups.length; i++) {
        const without = k.required_groups.filter((_, j) => j !== i).map((g) => g[0]);
        expect(v3Op(k.qid, without), `${k.qid} without group ${i + 1}`).toBe(false);
      }
    }
  });
  it("accepts nothing it does not list in a group, accept or context, and keeps retired sections off-label", () => {
    for (const k of rows) {
      for (const s of k.retired) expect(k.accepted, k.qid).not.toContain(s);
      for (const s of k.context) expect(k.required, k.qid).not.toContain(s);
    }
  });
  it("leaves key v2's files byte for byte as committed", () => {
    const sums = new Map(readFileSync("eval/realism/heldout/fix/FIX.sha256", "utf8").trim().split("\n").map((l) => l.split(/\s+/)).map(([h, n]) => [n, h]));
    for (const n of ["facts.src", "facts.json", "key-v2.json"]) expect(createHash("sha256").update(readFileSync(`eval/realism/heldout/fix/${n}`)).digest("hex"), n).toBe(sums.get(n));
  });
});
