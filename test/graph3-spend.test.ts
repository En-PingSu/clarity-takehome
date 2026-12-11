import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CapReached, RoundLedgerUnreadable, guard, holdRound, ledgerSpend, record, worstCase } from "../scripts/graph3/spend.js";

describe("round-3 spend guard", () => {
  it("prices a worst case as a positive finite number for both models", () => {
    expect(worstCase("claude-sonnet-5-5", 10_000, 6_000)).toBeCloseTo((Math.ceil((10_000 / 3.5) * 1.1) * 2 + 6_000 * 10) / 1e6, 6);
    expect(worstCase("claude-haiku-5-5", 10_000, 8_000)).toBeGreaterThan(0);
  });
  it("refuses a model it cannot price instead of disarming", () => {
    expect(() => worstCase("no-such-model", 1000, 1000)).toThrow();
  });
  it("stops before a call that could pass the cap, and counts the ledger", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-guard-"));
    expect(ledgerSpend(dir)).toBe(0);
    expect(() => guard(dir, "claude-sonnet-5-5", 7_000, 6_000, 1)).not.toThrow();
    writeFileSync(join(dir, "ledger.jsonl"), `${JSON.stringify({ cost_usd: 0.97 })}\n`);
    expect(() => guard(dir, "claude-sonnet-5-5", 7_000, 6_000, 1)).toThrow(CapReached);
    const c = record(dir, { step: "t", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 100 }, ms: 1 });
    expect(c).toBeCloseTo(0.003, 6);
    expect(ledgerSpend(dir)).toBeCloseTo(0.973, 6);
  });
  it("refuses a malformed ledger instead of counting it as zero", () => {
    for (const line of [`{"cost_usd":"unknown"}`, `{"cost_usd":-1}`, `{"cost_usd":null}`, `{}`, `not json`]) {
      const dir = mkdtempSync(join(tmpdir(), "r3-bad-"));
      writeFileSync(join(dir, "ledger.jsonl"), `${JSON.stringify({ cost_usd: 0.1 })}\n${line}\n`);
      expect(() => guard(dir, "claude-sonnet-5-5", 100, 100, 4), line).toThrow(RoundLedgerUnreadable);
    }
  });
  it("lets one invocation hold the round at a time", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-lock-"));
    const release = holdRound(dir);
    expect(() => holdRound(dir)).toThrow(/holds the round/);
    release();
    expect(existsSync(join(dir, "round.lock"))).toBe(false);
    holdRound(dir)();
  });
});

describe("round-3 decisions: the done set is read under the round's lock", () => {
  it("reads only after taking the lock, so a decision the previous holder wrote is never paid for twice", async () => {
    const { openDecisions } = await import("../scripts/graph3/decide.js");
    const dir = mkdtempSync(join(tmpdir(), "r3-done-"));
    const first = openDecisions(dir);
    expect(first.done.size).toBe(0);
    // While the first invocation holds the round, a second one gets no snapshot at all.
    expect(() => openDecisions(dir)).toThrow(/holds the round/);
    // The first writes its decision and releases; the second now sees it.
    writeFileSync(first.out, `${JSON.stringify({ case_id: "R3-001", arm: "graph" })}\n`);
    first.release();
    const second = openDecisions(dir);
    expect([...second.done]).toEqual(["R3-001|graph"]);
    second.release();
  });
  it("decide.ts takes its done set from openDecisions, not from a read before the lock", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(__dirname, "..", "scripts", "graph3", "decide.ts"), "utf8");
    const main = src.slice(src.indexOf("if (import.meta.url"));
    expect(main).toContain("openDecisions(dir)");
    expect(main).not.toMatch(/readFileSync\(out/);
    expect(main).not.toMatch(/holdRound\(/);
  });
});
