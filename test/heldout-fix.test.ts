/**
 * The held-out key correction (scripts/realism/heldout/fix-lib.ts, docs/evaluation/heldout-fix-prereg.md
 * section 3): the facts source format, its validation against the frozen key and rubric, key v2, and the
 * committed files' consistency. No model, network or CUAD file is used.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HeldoutRow } from "../scripts/realism/heldout/corpus.js";
import { citesEveryGroup, deadlineText, keyV2, parseDeadline, parseFactsSource, statementOf, validateRows } from "../scripts/realism/heldout/fix-lib.js";

const frozenRow = (qid: string, over: Partial<HeldoutRow> = {}): HeldoutRow => ({
  qid, half: "A", source: "test", kind: qid.replace(/^HO-C\d{2}-/, ""), grade: "positive", required: ["5.1"], accepted: ["5.1", "12"],
  rule: "test", readers_agree: true, disagreement: null, committed: [], stratum: "test",
  readings: {} as HeldoutRow["readings"], ...over,
} as HeldoutRow);

const SRC = `// a comment
# HO-C01-rofr
verdict: positive
reread: yes
parties: the Holder = Holder Inc.; the Company = Company Ltd
groups: 5.1 ; 5.1/p2, 6
accept: 12
F holder-rofr G <5.1> <holder-term> | the Holder | the Company proposes to sell shares | must first be offered them [on the same terms]
F period G <5.1> <period-term> | the Holder | it receives the Company's notice | must exercise | 30 business day; within; after receipt of the notice; clock 5:00 p.m. New York time
F lapse O <5.1/p2> <-> | the Company | the Holder does not exercise | may sell to the third party || the counterpart once the right lapses
drop old-term: restates the period
change: a test change

# HO-C02-assignment
verdict: none
reread: yes
change: a bare successors clause

# HO-C03-change_of_control
verdict: scope_disputed
reread: yes
parties: Licensor = L Corp
groups: 8
F coc O <8> <-> | Licensor | it merges | may terminate || out of scope
`;

describe("deadlines", () => {
  it("parses a period with its unit, direction, start event and clock time", () => {
    const d = parseDeadline("30 business day; within; after receipt of the notice; clock 5:00 p.m. New York time", "t");
    expect(d).toEqual({ kind: "period", n: 30, unit: "business day", direction: "within", start: "after receipt of the notice", clock: "5:00 p.m. New York time" });
    expect(deadlineText(d)).toBe("within 30 business days after receipt of the notice, by 5:00 p.m. New York time");
  });
  it("parses redacted and unstated periods, which give no number", () => {
    expect(parseDeadline("redacted; within; of the notice", "t")).toEqual({ kind: "redacted", direction: "within", start: "of the notice" });
    expect(deadlineText(parseDeadline("redacted; within; of the notice", "t"))).toBe("within a period the filing redacts, of the notice");
    expect(parseDeadline("unstated", "t")).toEqual({ kind: "unstated" });
    expect(deadlineText({ kind: "unstated" })).toBe("the agreement states no period");
  });
  it("refuses a deadline with no start event, an unknown unit or a malformed clock", () => {
    expect(() => parseDeadline("30 day; within", "t")).toThrow(/deadline/);
    expect(() => parseDeadline("30 fortnight; within; after notice", "t")).toThrow(/unit/);
    expect(() => parseDeadline("30 day; within; after notice; 5 p.m.", "t")).toThrow(/clock/);
    expect(() => parseDeadline("redacted; within", "t")).toThrow(/redacted/);
  });
});

describe("the facts source", () => {
  const rows = parseFactsSource(SRC);
  it("reads verdicts, parties, groups, accepted sections, facts, drops and changes", () => {
    expect(rows.map((r) => [r.qid, r.verdict])).toEqual([["HO-C01-rofr", "positive"], ["HO-C02-assignment", "none"], ["HO-C03-change_of_control", "scope_disputed"]]);
    const r = rows[0];
    expect(r.reread).toBe(true);
    expect(r.parties).toEqual([{ label: "the Holder", name: "Holder Inc." }, { label: "the Company", name: "Company Ltd" }]);
    expect(r.groups).toEqual([["5.1"], ["5.1/p2", "6"]]);
    expect(r.accept).toEqual(["12"]);
    expect(r.drops).toEqual([{ id: "old-term", why: "restates the period" }]);
    expect(r.changes).toEqual(["a test change"]);
    expect(r.facts.map((f) => [f.id, f.graded])).toEqual([["holder-rofr", true], ["period", true], ["lapse", false]]);
    expect(r.facts[2].from).toEqual([]);
    expect(r.facts[2].why_optional).toBe("the counterpart once the right lapses");
  });
  it("builds each fact's sentence from its elements", () => {
    expect(rows[0].facts[1].statement).toBe("When it receives the Company's notice, the Holder must exercise (within 30 business days after receipt of the notice, by 5:00 p.m. New York time).");
  });
  it("drops the \"When\" before a trigger that is already a phrase, and sets off a consequence with its own subject", () => {
    expect(statementOf({ actor: "eDiets", trigger: "during the Term", consequence: "holds a right of first refusal", deadline: null })).toBe("During the Term, eDiets holds a right of first refusal.");
    expect(statementOf({ actor: "Licensee", trigger: "it merges", consequence: "the merger is deemed an assignment", deadline: null })).toBe("When it merges, Licensee: the merger is deemed an assignment.");
    expect(statementOf({ actor: "SERVICERS", trigger: null, consequence: "ISO may terminate", deadline: null })).toBe("SERVICERS: ISO may terminate.");
  });
  it("refuses a graded fact with a reason to be optional, and an optional fact without one", () => {
    expect(() => parseFactsSource("# HO-C01-rofr\nF x G <5.1> <-> | a | - | b || why")).toThrow(/graded/);
    expect(() => parseFactsSource("# HO-C01-rofr\nF x O <5.1> <-> | a | - | b")).toThrow(/optional/);
  });
  it("refuses a repeated question, a repeated fact id, an unknown verdict and a stray line", () => {
    expect(() => parseFactsSource("# HO-C01-rofr\n# HO-C01-rofr")).toThrow(/twice/);
    expect(() => parseFactsSource("# HO-C01-rofr\nF x G <5.1> <-> | a | - | b\nF x G <5.1> <-> | a | - | c")).toThrow(/repeats/);
    expect(() => parseFactsSource("# HO-C01-rofr\nverdict: maybe")).toThrow(/verdict/);
    expect(() => parseFactsSource("# HO-C01-rofr\nsomething else")).toThrow(/not a recognised line/);
    expect(() => parseFactsSource("verdict: positive")).toThrow(/before the first/);
  });
});

describe("validation against the frozen key and rubric", () => {
  const rows = parseFactsSource(SRC);
  const key = new Map([frozenRow("HO-C01-rofr"), frozenRow("HO-C02-assignment", { grade: "scope_disputed", required: [], accepted: [] }), frozenRow("HO-C03-change_of_control")].map((k) => [k.qid, k]));
  const rubric = new Map([
    ["HO-C01-rofr", { terms: [{ id: "holder-term", graded: true }, { id: "period-term", graded: true }, { id: "old-term", graded: true }, { id: "opt-term", graded: false }] }],
  ]);
  const secs = () => new Set(["5.1", "5.1/p2", "6", "8", "12"]);
  it("passes a consistent set", () => {
    expect(validateRows(rows, key, rubric, secs, ["HO-C01-rofr"])).toEqual([]);
  });
  it("flags a measured positive with no row, an unknown section, and a frozen graded term neither mapped nor dropped", () => {
    const bad = parseFactsSource(SRC.replace("drop old-term: restates the period\n", "").replace("<5.1/p2> <->", "<9> <->"));
    const p = validateRows(bad, key, rubric, secs, ["HO-C01-rofr", "HO-C09-rofr"]);
    expect(p).toContain("HO-C09-rofr: no corrected row (every measured positive needs one)");
    expect(p).toContain("HO-C01-rofr: section 9 is not in the agreement");
    expect(p).toContain("HO-C01-rofr: frozen graded term old-term is neither mapped nor dropped");
  });
  it("flags a mapped term the frozen row lacks, a none row with facts, and a positive with no graded fact", () => {
    const bad = parseFactsSource(SRC.replace("<holder-term>", "<ghost>").replace("change: a bare successors clause", "F x O <8> <-> | a | - | b || why").replace(/F (holder-rofr|period) G/g, "F $1 O").replace(/(\[on the same terms\]|New York time)\n/g, "$1 || test\n"));
    const p = validateRows(bad, key, rubric, secs, []);
    expect(p).toContain("HO-C01-rofr: maps unknown frozen term ghost");
    expect(p).toContain('HO-C02-assignment: a "none" row has no facts or groups');
    expect(p).toContain("HO-C01-rofr: a positive with no graded fact");
  });
});

describe("key v2", () => {
  const frozen = [
    frozenRow("HO-C01-rofr"),
    frozenRow("HO-C02-assignment", { grade: "scope_disputed", required: [], accepted: [], yes_reading: ["para-11"] }),
    frozenRow("HO-C03-change_of_control", { required: ["8"], accepted: ["8", "9"] }),
    frozenRow("HO-C04-rofr", { required: ["2", "3"], accepted: ["2", "3"] }),
  ];
  const v2 = new Map(keyV2(frozen, parseFactsSource(`${SRC}\n# HO-C04-rofr\nparties: A = A\ngroups: 3, 2\nF r G <2> <-> | A | - | b\n`)).map((k) => [k.qid, k]));
  it("makes a positive's required sections the union of its groups and keeps the frozen accepted sections", () => {
    const r = v2.get("HO-C01-rofr")!;
    expect(r.required).toEqual(["5.1", "5.1/p2", "6"]);
    expect(r.required_groups).toEqual([["5.1"], ["5.1/p2", "6"]]);
    expect(r.accepted).toEqual(["5.1", "5.1/p2", "6", "12"]);
    expect(r.fix.changed).toBe(true);
  });
  it("moves a disputed row to none with no sections", () => {
    const r = v2.get("HO-C02-assignment")!;
    expect([r.grade, r.required, r.accepted, r.required_groups, r.fix.changed]).toEqual(["none", [], [], [], true]);
    expect(r.fix.reasons).toEqual(["a bare successors clause"]);
  });
  it("moves a positive to scope-disputed under a yes reading that keeps every frozen section", () => {
    const r = v2.get("HO-C03-change_of_control")!;
    expect(r.grade).toBe("scope_disputed");
    expect(r.required).toEqual([]);
    expect(new Set(r.yes_reading)).toEqual(new Set(["8", "9"]));
  });
  it("does not count a reordering of the same sections as a change", () => {
    const r = v2.get("HO-C04-rofr")!;
    expect(r.required_groups).toEqual([["3", "2"]]);
    expect(r.fix.changed).toBe(false);
  });
  it("leaves a row with no corrected row as frozen, one group", () => {
    const r = keyV2([frozenRow("HO-C05-rofr", { required: ["1", "2"] })], [])[0];
    expect(r.required_groups).toEqual([["1", "2"]]);
    expect(r.fix.changed).toBe(false);
  });
  it("credits all groups only when every group has a faithful citation", () => {
    expect(citesEveryGroup(["5.1", "6"], [["5.1"], ["5.1/p2", "6"]])).toBe(true);
    expect(citesEveryGroup(["5.1"], [["5.1"], ["5.1/p2", "6"]])).toBe(false);
    expect(citesEveryGroup(["5.1"], [])).toBe(false);
  });
});

describe("the committed correction", () => {
  const facts = JSON.parse(readFileSync("eval/realism/heldout/fix/facts.json", "utf8")) as { counts: Record<string, number>; questions: { qid: string; verdict: string; facts: { graded: boolean; deadline: { kind: string } | null; why_optional: string | null }[] }[] };
  const key = JSON.parse(readFileSync("eval/realism/heldout/fix/key-v2.json", "utf8")) as { questions: (HeldoutRow & { required_groups: string[][] })[] };
  const frozen = new Map((JSON.parse(readFileSync("eval/realism/heldout/key.json", "utf8")) as { questions: HeldoutRow[] }).questions.map((k) => [k.qid, k]));
  it("covers every measured positive of the frozen key with at least one graded fact", () => {
    const byQ = new Map(facts.questions.map((q) => [q.qid, q]));
    const measured = [...frozen.values()].filter((k) => k.grade === "positive" && k.half !== "smoke");
    expect(measured.length).toBe(136);
    for (const k of measured) {
      const q = byQ.get(k.qid);
      expect(q, k.qid).toBeDefined();
      if (q!.verdict === "positive") expect(q!.facts.some((f) => f.graded), k.qid).toBe(true);
    }
  });
  it("gives every optional fact its reason, and every ROFR positive a graded period", () => {
    for (const q of facts.questions) {
      for (const f of q.facts) expect(f.graded ? f.why_optional === null : !!f.why_optional, q.qid).toBe(true);
      if (q.verdict === "positive" && q.qid.endsWith("-rofr")) expect(q.facts.some((f) => f.graded && f.deadline), q.qid).toBe(true);
    }
  });
  it("keeps the frozen required sections outside the nine defective keys", () => {
    const nine = new Set(["HO-C10", "HO-C17", "HO-C27", "HO-C28", "HO-C32", "HO-C35", "HO-C36", "HO-C44"].map((c) => `${c}-change_of_control`).concat("HO-C17-assignment"));
    for (const k of key.questions) {
      const f = frozen.get(k.qid)!;
      if (nine.has(k.qid) || k.grade !== "positive" || f.grade !== "positive") continue;
      expect([...k.required].sort(), k.qid).toEqual([...f.required].sort());
      for (const s of f.accepted) expect(k.accepted, k.qid).toContain(s);
    }
  });
  it("moves exactly the verdicts the pre-registration names, where the reading agreed", () => {
    const moved = key.questions.filter((k) => frozen.get(k.qid)!.grade !== k.grade).map((k) => `${k.qid}:${frozen.get(k.qid)!.grade}->${k.grade}`).sort();
    expect(moved).toEqual([
      "HO-C24-rofr:scope_disputed->none",
      "HO-C39-rofr:scope_disputed->none",
      "HO-C53-change_of_control:positive->scope_disputed",
      "HO-C60-assignment:scope_disputed->none",
    ]);
  });
});
