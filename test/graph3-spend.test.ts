import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CapReached, guard, ledgerSpend, record, worstCase } from "../scripts/graph3/spend.js";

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
});
