/**
 * Resumed script runs keep historical and ambiguous spend (third review): an older bundle's unknown
 * cost is read from its run.end event, and a paid call that fails without a usable answer leaves its
 * estimate in the round or task ledger, so a resume does not reuse that headroom.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { loggedSpendUsd } from "../scripts/lib/common.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../scripts/lib/unknown-spend.js";
import { CapReached, guard, ledgerSpend } from "../scripts/graph3/spend.js";
import { REPO_ROOT } from "../src/world/load-node.js";

describe("an older bundle's unknown cost", () => {
  it("is read from its run.end event when run.json does not carry it", () => {
    const root = mkdtempSync(join(tmpdir(), "bundle-legacy-"));
    const dir = join(root, "run-old");
    mkdirSync(dir);
    // Written by the first fix round: run.json totals without cost_unknown_usd, the event with it.
    writeFileSync(join(dir, "run.json"), JSON.stringify({ run_id: "run-old", prototype: "C", config: { spend_group: "g" }, budget_usd: 0.5, totals: { cost_usd: 0.1 } }));
    writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ event: "run.start", attributes: {} })}\n${JSON.stringify({ event: "run.end", attributes: { "clarity.cost_usd": 0.1, "clarity.run.cost_unknown_usd": 0.204058 } })}\n`);
    expect(loggedSpendUsd(root, (r) => r.prototype === "C")).toBeCloseTo(0.304058, 9);
    expect(loggedSpendUsd(root, (r) => (r.config as { spend_group?: string }).spend_group === "g")).toBeCloseTo(0.304058, 9);
  });
});

describe("ambiguous failures in the experiment ledgers", () => {
  const providerRefusal = () => new Anthropic.APIError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());

  it("round 3: an unknown outcome is written at its estimate, so a resume sees less headroom (the review's $3.92 + $0.0644 probe)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-unknown-"));
    const ledger = join(dir, "ledger.jsonl");
    writeFileSync(ledger, `${JSON.stringify({ step: "decide", cost_usd: 3.92 })}\n`);
    const { worst } = guard(dir, "claude-sonnet-5-5", 20_000, 4_000);
    expect(3.92 + worst).toBeLessThanOrEqual(4);
    await expect(sendRecordingUnknown(ledger, worst, { step: "decide", case_id: "R3-001" }, () => Promise.reject(new Error("socket hang up")))).rejects.toThrow(/hang up/);
    expect(ledgerSpend(dir)).toBeCloseTo(3.92 + Math.round(worst * 1e6) / 1e6, 9);
    const line = JSON.parse(readFileSync(ledger, "utf8").trim().split("\n").at(-1)!);
    expect(line).toMatchObject({ step: "decide", case_id: "R3-001", unknown: true, error_type: "Error" });
    // The resumed run's same call no longer fits.
    expect(() => guard(dir, "claude-sonnet-5-5", 20_000, 4_000)).toThrow(CapReached);
  });

  it("writes nothing for the provider's own pre-inference refusal, and writes the estimate for a null rejection or unreadable usage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-refusal-"));
    const ledger = join(dir, "ledger.jsonl");
    await expect(sendRecordingUnknown(ledger, 0.05, { step: "x" }, () => Promise.reject(providerRefusal()))).rejects.toThrow();
    expect(ledgerSpend(dir)).toBe(0);
    await expect(sendRecordingUnknown(ledger, 0.05, { step: "x" }, () => Promise.reject(null))).rejects.toBeNull();
    expect(ledgerSpend(dir)).toBeCloseTo(0.05, 9);
    expect(() => priceRecordingUnknown(ledger, 0.05, { step: "x" }, () => { throw new Error("usage is null"); })).toThrow(/usage is null/);
    expect(ledgerSpend(dir)).toBeCloseTo(0.1, 9);
    expect(await sendRecordingUnknown(ledger, 0.05, { step: "x" }, async () => "answer")).toBe("answer");
    expect(ledgerSpend(dir)).toBeCloseTo(0.1, 9);
  });

  it("round 3 decide and edges, and the realism citation step, send and price through those helpers; realism checks each turn's estimate", () => {
    const src = (p: string) => readFileSync(join(REPO_ROOT, p), "utf8");
    for (const p of ["scripts/graph3/decide.ts", "scripts/graph3/edges-llm.ts", "scripts/realism/real-rules-eval.ts"]) {
      expect(src(p), p).toMatch(/sendRecordingUnknown\(/);
      expect(src(p), p).toMatch(/priceRecordingUnknown\(/);
      expect(src(p), p).not.toMatch(/await client\.messages\.create\(/);
    }
    const realism = src("scripts/realism/real-rules-eval.ts");
    const loop = realism.slice(realism.indexOf("while (turns < budget()"), realism.indexOf("sendRecordingUnknown(ledger"));
    expect(loop).toMatch(/if \(spent \+ estimate > maxUsd\)/);
  });
});
