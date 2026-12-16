/**
 * The cost-tuning driver's spend handling (scripts/cost-tune/run.ts): a run folder whose metadata cannot be read, or a
 * launched run without durable totals, keeps the reservation open instead of settling it low; run.json is replaced
 * whole, so a failed final write leaves the previous complete record; and each phase fits only its cell and split.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrototype } from "../src/harness/harness.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder } from "../src/obs/recorder.js";
import { PROTO_B_MOCK } from "../src/prototypes/proto-b/agent.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { loadSplits } from "../src/world/load-node.js";
import { phaseFits, settlement, unreadableRuns } from "../scripts/cost-tune/run.js";
import { world } from "./helpers.js";

const runJson = (dir: string, name: string, body: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, "run.json"), body); };
const done = (usd: number) => JSON.stringify({ status: "ok", budget_usd: 2, totals: { cost_usd: usd, cost_unknown_usd: 0 } });

describe("cost tuning: settlement fails closed", () => {
  it("settles what the launched runs added once each has durable totals", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(dir, "run-a", done(1));
    runJson(dir, "run-b", done(0.5));
    expect(settlement(dir, new Set(["run-a"]), 1, () => 1.5)).toEqual({ ok: true, added: 0.5 });
  });

  it("does not settle when a run.json was cut short by a failed final write, or is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(dir, "run-a", done(1));
    runJson(dir, "run-b", done(0.5).slice(0, 20));
    mkdirSync(join(dir, "run-c"));
    expect(unreadableRuns(dir)).toEqual(["run-b", "run-c"]);
    const s = settlement(dir, new Set(["run-a"]), 1, () => { throw new Error("logged must not be read"); });
    expect(s.ok).toBe(false);
    expect(!s.ok && s.reason).toContain("run-b, run-c");
  });

  it("does not settle while a launched run has no totals (its calls may be billed)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(dir, "run-a", done(1));
    runJson(dir, "run-b", JSON.stringify({ status: "running", budget_usd: 2 }));
    const s = settlement(dir, new Set(["run-a"]), 1, () => 3);
    expect(s).toEqual({ ok: false, reason: "runs without durable totals: run-b" });
  });
});

describe("cost tuning: run.json is replaced whole", () => {
  it("leaves the previous complete run.json when the final write fails, and no temporary file after a good one", async () => {
    const root = mkdtempSync(join(tmpdir(), "ct-sink-"));
    const sink = new BundleSink(root);
    const r = await runPrototype(PROTO_B_MOCK, { world, recorder: new Recorder({ sinks: [sink] }), entities: [`deal:${loadSplits().dev.deals[0]}`], split: "dev", git_sha: "test", client: new MockModelClient(world) });
    const dir = join(root, r.run_id);
    const good = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    expect(good.totals).toBeTruthy();
    expect(existsSync(join(dir, "run.json.tmp"))).toBe(false);
    // The next write cannot create its temporary file: it fails, and run.json is still the complete record.
    mkdirSync(join(dir, "run.json.tmp"));
    expect(() => sink.write({ schema: "clarity-event/v1", seq: 9_999, ts: new Date().toISOString(), event: "run.end", run_id: r.run_id, trace_id: "t", span_id: "s", parent_span_id: null, entity: null, attributes: { "clarity.status": "ok" } } as never)).toThrow();
    expect(JSON.parse(readFileSync(join(dir, "run.json"), "utf8"))).toEqual(good);
    expect(unreadableRuns(root)).toEqual([]);
  });
});

describe("cost tuning: phases recorded at launch", () => {
  it("fits control to the control cell, screen to dev, and selection or confirm to visible-test", () => {
    expect(phaseFits("control", "dev", "control")).toBe(true);
    expect(phaseFits("control", "visible-test", "control")).toBe(true);
    expect(phaseFits("control", "dev", "screen")).toBe(false);
    expect(phaseFits("sonnet-early-v2", "dev", "screen")).toBe(true);
    expect(phaseFits("sonnet-early-v2", "visible-test", "confirm")).toBe(true);
    expect(phaseFits("sonnet-early-v2", "visible-test", "selection")).toBe(true);
    expect(phaseFits("sonnet-early-v2", "visible-test", "screen")).toBe(false);
    expect(phaseFits("sonnet-early-v2", "dev", "confirm")).toBe(false);
    expect(phaseFits("sonnet-early-v2", "visible-test", "control")).toBe(false);
  });
});
