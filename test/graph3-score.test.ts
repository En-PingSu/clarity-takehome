/**
 * Round 3's decision scorer (scripts/graph3/score.ts) on the committed records in eval/graph/round3/:
 * evidence bound to the decision's own prompt, the rule checked, pairs validated, exact p-values,
 * and the archived summary reproduced.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fixture } from "../scripts/graph3/fixture.js";
import { Scorer, holm, mcnemar, validatePairs, type Row } from "../scripts/graph3/score.js";
import { REPO_ROOT } from "../src/world/load-node.js";

const R3 = join(REPO_ROOT, "eval/graph/round3");
const fx = JSON.parse(readFileSync(join(R3, "fixture.json"), "utf8")) as Fixture;
const rows = readFileSync(join(R3, "decisions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row);
const scorer = new Scorer(fx);
const row = (id: string, arm: string) => structuredClone(rows.find((r) => r.case_id === id && r.arm === arm && r.split === "test")!);

describe("round 3 scorer", () => {
  it("matches the stored R3-007 graph decision", () => {
    expect(scorer.judge(row("R3-007", "graph")).matched).toBe(true);
  });

  it("refuses evidence from a record that was not in the decision's prompt, and a wrong rule", () => {
    // The review's mutation: a real, quote-checked line from org:ORG-002, which R3-007's graph prompt did not show.
    const outside = row("R3-007", "graph");
    expect(outside.context_units).not.toContain("org:ORG-002");
    outside.decision!.evidence = [{ source_id: "org:ORG-002", quote: "Cindervale Analytics, Inc. is a wholly owned subsidiary of Larkspire Holdings plc." }];
    const j = scorer.judge(outside);
    expect(j.evOk).toBe(false);
    expect(j.matched).toBe(false);
    const ruleNone = row("R3-007", "graph");
    ruleNone.decision!.rule = "none";
    expect(scorer.judge(ruleNone)).toMatchObject({ ruleOk: false, matched: false, falseFlag: true });
    const noContext = row("R3-007", "graph");
    delete noContext.context_units;
    expect(() => scorer.judge(noContext)).toThrow(/context_units/);
  });

  it("validates that every arm answers the same cases exactly once", () => {
    const test = rows.filter((r) => r.split === "test");
    const ids = fx.cases.filter((c) => c.split === "test").map((c) => c.case_id);
    expect(() => validatePairs(test, ids)).not.toThrow();
    expect(() => validatePairs([...test, test[0]], ids)).toThrow(/answered 2 times/);
    expect(() => validatePairs(test.slice(1), ids)).toThrow(/no decision row/);
  });

  it("keeps p-values exact: 18-0 is 2^-17, never rounded to 0; Holm across the two registered tests", () => {
    const r = mcnemar(Array(18).fill(true), Array(18).fill(false));
    expect(r.p).toBe(2 ** -17);
    expect(r.p_sci).toBe("7.6294e-6");
    expect(mcnemar(Array(6).fill(true), Array(6).fill(false)).p).toBe(0.03125);
    expect(holm([0.001953125, 0.03125])).toEqual([0.00390625, 0.03125]);
  });

  it("reproduces the archived test summary with the stricter checks (no stored decision relied on what they refuse)", () => {
    const archived = JSON.parse(readFileSync(join(R3, "decisions-test.json"), "utf8")) as { summary: Record<string, { matched: number; false_flags: number; false_clear: string }> };
    for (const [arm, s] of Object.entries(archived.summary)) {
      const js = rows.filter((r) => r.split === "test" && r.arm === arm).map((r) => scorer.judge(r));
      const pos = js.filter((j) => j.c.truth === "issue");
      expect({ matched: pos.filter((j) => j.matched).length, false_flags: js.filter((j) => j.falseFlag).length, false_clear: `${pos.filter((j) => j.falseClear).length} of ${pos.length}` }, arm)
        .toEqual({ matched: s.matched, false_flags: s.false_flags, false_clear: s.false_clear });
    }
  });
});
