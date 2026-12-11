import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleSpendUsd, loggedSpendUsd, parseArgs, parseMaxTotalUsd } from "../scripts/lib/common.js";
import type { ObsEvent } from "../src/obs/events.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { REPO_ROOT } from "../src/world/load-node.js";

describe("--max-total-usd refuses a value that would switch the task cap off (review N4)", () => {
  it("parses a positive number and treats an absent flag as no cap", () => {
    expect(parseMaxTotalUsd("6")).toBe(6);
    expect(parseMaxTotalUsd(" 12.80 ")).toBe(12.8);
    expect(parseMaxTotalUsd(undefined)).toBeNull();
  });
  it("refuses a missing value, a non-number, a non-finite number and a value at or below 0", () => {
    expect(() => parseMaxTotalUsd(parseArgs(["--max-total-usd", "--split", "dev"]).flags["max-total-usd"])).toThrow(/no value/);
    expect(() => parseMaxTotalUsd(parseArgs(["--max-total-usd"]).flags["max-total-usd"])).toThrow(/no value/);
    for (const v of ["abc", "", " ", "NaN", "Infinity", "0", "-5", "6usd"]) expect(() => parseMaxTotalUsd(v), v).toThrow(/must be a number of US dollars above 0/);
  });
  it("scripts/run.ts exits 2 before any run starts when the value is not a number", () => {
    const r = spawnSync("npx", ["tsx", "scripts/run.ts", "--prototype", "baseline", "--split", "dev", "--max-total-usd", "abc"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--max-total-usd must be a number");
    expect(r.stdout).not.toMatch(/baseline run-/);
  });
});

describe("cumulative script caps count unknown spend (second review)", () => {
  const bundle = (root: string, id: string, run: Record<string, unknown>) => {
    mkdirSync(join(root, id), { recursive: true });
    writeFileSync(join(root, id, "run.json"), JSON.stringify({ run_id: id, ...run }));
  };

  it("the bundle sink persists a run's unknown cost in run.json totals", async () => {
    const root = mkdtempSync(join(tmpdir(), "bundle-unknown-"));
    const sink = new BundleSink(root);
    const ev = (event: string, attributes: Record<string, unknown>) => ({ schema: "clarity-event/v1", seq: 1, ts: "2026-12-01T00:00:00.000Z", event, run_id: "run-u", trace_id: "t", span_id: "s", parent_span_id: null, entity: null, attributes }) as unknown as ObsEvent;
    sink.write(ev("run.start", { "clarity.prototype": "C", "clarity.budget_usd": 0.5 }));
    sink.write(ev("run.end", { "clarity.status": "ok", "clarity.cost_usd": 0.1, "clarity.run.cost_unknown_usd": 0.204058 }));
    const run = JSON.parse(readFileSync(join(root, "run-u", "run.json"), "utf8"));
    expect(run.totals).toMatchObject({ cost_usd: 0.1, cost_unknown_usd: 0.204058 });
    sink.write(ev("run.end", { "clarity.status": "ok", "clarity.cost_usd": 0.1 }));
    expect(JSON.parse(readFileSync(join(root, "run-u", "run.json"), "utf8")).totals.cost_unknown_usd).toBe(0);
  });

  it("--max-total-usd and the task-group cap add unknown cost, and hold a run with no totals at its budget", () => {
    const root = mkdtempSync(join(tmpdir(), "bundle-caps-"));
    bundle(root, "run-1", { prototype: "C", config: { spend_group: "c-task" }, budget_usd: 0.5, totals: { cost_usd: 0.1, cost_unknown_usd: 0.2 } });
    bundle(root, "run-2", { prototype: "C", config: { spend_group: "c-task" }, budget_usd: 0.5, totals: { cost_usd: 0.05 } }); // an older bundle: no unknown field
    bundle(root, "run-3", { prototype: "C", config: { spend_group: "c-task" }, budget_usd: 0.5, status: "running" }); // threw before run.end
    bundle(root, "run-4", { prototype: "B", config: {}, budget_usd: 2, totals: { cost_usd: 1, cost_unknown_usd: 1 } });
    expect(bundleSpendUsd({ totals: { cost_usd: 0.1, cost_unknown_usd: 0.2 } })).toBeCloseTo(0.3, 9);
    expect(loggedSpendUsd(root, (r) => r.prototype === "C")).toBeCloseTo(0.1 + 0.2 + 0.05 + 0.5, 9);
    expect(loggedSpendUsd(root, (r) => (r.config as { spend_group?: string } | undefined)?.spend_group === "c-task")).toBeCloseTo(0.85, 9);
    expect(loggedSpendUsd(root, (r) => r.prototype === "B")).toBeCloseTo(2, 9);
  });

  it("scripts/run.ts computes both caps through loggedSpendUsd", () => {
    const src = readFileSync(join(REPO_ROOT, "scripts/run.ts"), "utf8");
    expect(src.match(/loggedSpendUsd\(RUNS_DIR/g)?.length).toBe(2);
    expect(src).not.toMatch(/totals\?\.cost_usd/);
  });
});

describe("the realism task cap counts unknown spend", () => {
  it("realismSpend sums the bundles through bundleSpendUsd", async () => {
    const dir = mkdtempSync(join(tmpdir(), "realism-unknown-"));
    mkdirSync(join(dir, "runs", "run-1"), { recursive: true });
    writeFileSync(join(dir, "runs", "run-1", "run.json"), JSON.stringify({ run_id: "run-1", budget_usd: 2, totals: { cost_usd: 0.25, cost_unknown_usd: 0.5 } }));
    mkdirSync(join(dir, "runs", "run-2"), { recursive: true });
    writeFileSync(join(dir, "runs", "run-2", "run.json"), JSON.stringify({ run_id: "run-2", budget_usd: 2, status: "running" }));
    const prev = process.env.CLARITY_REALISM_DIR;
    process.env.CLARITY_REALISM_DIR = dir;
    try {
      const { realismSpend } = await import("../scripts/realism/spend.js");
      expect(realismSpend().runs).toBeCloseTo(2.75, 9);
    } finally {
      if (prev === undefined) delete process.env.CLARITY_REALISM_DIR; else process.env.CLARITY_REALISM_DIR = prev;
    }
  });
});
