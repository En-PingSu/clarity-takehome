/**
 * The cost-tuning driver's spend handling (scripts/cost-tune/run.ts). Settlement is the summed totals of the runs an
 * invocation launched, from one strict snapshot; it defers (the reservation stays open at its full amount) whenever
 * a record cannot be read or validated, a launched run has no final record or no folder, or an earlier run changed.
 * The oracle for each deferral: the ledger may settle below the reservation only on spend it can prove.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrototype } from "../src/harness/harness.js";
import type { ObsEvent } from "../src/obs/events.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder, type Sink } from "../src/obs/recorder.js";
import { PROTO_B_MOCK } from "../src/prototypes/proto-b/agent.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { loadSplits } from "../src/world/load-node.js";
import { closeReservation, launchSink, linkedPaths, phaseFits, settlement, spendSnapshot, type RunSpend } from "../scripts/cost-tune/run.js";
import { world } from "./helpers.js";

const runJson = (dir: string, name: string, body: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, "run.json"), body); };
const done = (id: string, usd: number, unknown = 0) => JSON.stringify({ run_id: id, status: "ok", ended_at: "2026-12-16T00:00:00Z", budget_usd: 2, totals: { cost_usd: usd, cost_unknown_usd: unknown } });
const beforeOf = (dir: string): Map<string, RunSpend> => { const s = spendSnapshot(dir); if (!s.ok) throw new Error(s.reason); return new Map(s.runs); };

describe("cost tuning: settlement from one strict snapshot", () => {
  it("settles the summed known and unknown cost of exactly the runs it launched", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(dir, "run-a", done("run-a", 1));
    const before = beforeOf(dir);
    runJson(dir, "run-b", done("run-b", 0.5, 0.25));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: true, added: 0.75 });
  });

  it("defers when the one read of a launched run's record fails (it would otherwise settle at zero)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    const before = beforeOf(dir);
    runJson(dir, "run-b", done("run-b", 1.727227));
    const failing = (p: string) => { if (p.includes("run-b")) throw new Error("EIO"); return readFileSync(p, "utf8"); };
    const s = settlement(dir, before, ["run-b"], failing);
    expect(s.ok).toBe(false);
    expect(!s.ok && s.reason).toContain("run-b (unreadable)");
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: true, added: 1.727227 });
  });

  it("defers on totals it cannot use: empty, non-numeric, negative or infinite", () => {
    for (const totals of [{}, { cost_usd: "1.7", cost_unknown_usd: 0 }, { cost_usd: -1, cost_unknown_usd: 0 }, { cost_usd: 1, cost_unknown_usd: null }]) {
      const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
      const before = beforeOf(dir);
      runJson(dir, "run-b", JSON.stringify({ run_id: "run-b", status: "ok", ended_at: "2026-12-16T00:00:00Z", budget_usd: 2, totals }));
      const s = settlement(dir, before, ["run-b"]);
      expect(s, JSON.stringify(totals)).toEqual({ ok: false, reason: "run metadata unreadable or invalid: run-b (invalid totals)" });
    }
  });

  // The third review's cases: each would otherwise release a billed run's whole reservation at $0.
  it("defers when a second folder carries a launched run's id, or the launched folder carries another id", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    const before = beforeOf(dir);
    runJson(dir, "run-b", done("run-b", 1.727227));
    runJson(dir, "run-zzz-copy", done("run-b", 0));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: false, reason: "run metadata unreadable or invalid: run-zzz-copy (run id is not the folder name)" });
    const only = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(only, "run-zzz-copy", done("run-b", 0));
    expect(settlement(only, new Map(), ["run-b"]).ok).toBe(false);
  });

  it("defers on a record still running that carries zero totals, and on a run id launched twice", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    const before = beforeOf(dir);
    runJson(dir, "run-b", JSON.stringify({ run_id: "run-b", status: "running", budget_usd: 2, totals: { cost_usd: 0, cost_unknown_usd: 0 } }));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: false, reason: "run metadata unreadable or invalid: run-b (totals on a record that has not ended)" });
    runJson(dir, "run-b", done("run-b", 1));
    expect(settlement(dir, before, ["run-b", "run-b"])).toEqual({ ok: false, reason: "a run id was launched twice" });
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: true, added: 1 });
  });

  it("defers when a launched run's folder disappeared, or it has no final record", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    const before = beforeOf(dir);
    expect(settlement(dir, before, ["run-gone"])).toEqual({ ok: false, reason: "launched runs without a run folder: run-gone" });
    runJson(dir, "run-b", JSON.stringify({ run_id: "run-b", status: "running", budget_usd: 2 }));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: false, reason: "launched runs without durable totals: run-b" });
    expect(spendSnapshot(dir)).toMatchObject({ ok: true, total: 2 });
  });

  it("defers when an earlier run vanished or changed, or a run folder appeared that it did not launch", () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-settle-"));
    runJson(dir, "run-a", done("run-a", 1));
    const before = beforeOf(dir);
    runJson(dir, "run-b", done("run-b", 0.5));
    runJson(dir, "run-a", done("run-a", 0.1));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: false, reason: "earlier runs vanished or changed: run-a" });
    runJson(dir, "run-a", done("run-a", 1));
    runJson(dir, "run-c", done("run-c", 0.5));
    expect(settlement(dir, before, ["run-b"])).toEqual({ ok: false, reason: "run folders this invocation did not launch: run-c" });
  });

  it("a run whose final write fails mid-run is left without totals, so settlement defers", async () => {
    const root = mkdtempSync(join(tmpdir(), "ct-sink-"));
    const before = beforeOf(root);
    const launched: string[] = [];
    // After run.start, block the temporary file every later run.json write goes through: run.end's write fails.
    const breaker: Sink = { write: (e: ObsEvent) => { if (e.event === "entity.start") mkdirSync(join(root, e.run_id, "run.json.tmp"), { recursive: true }); }, flush: async () => {} };
    const sink = new BundleSink(root);
    await runPrototype(PROTO_B_MOCK, { world, recorder: new Recorder({ sinks: [launchSink((id) => launched.push(id)), sink, breaker] }), entities: [`deal:${loadSplits().dev.deals[0]}`], split: "dev", git_sha: "test", client: new MockModelClient(world) }).catch(() => null);
    expect(launched).toHaveLength(1);
    const run = JSON.parse(readFileSync(join(root, launched[0], "run.json"), "utf8"));
    expect(run.status).toBe("running");
    expect(run.totals).toBeUndefined();
    expect(settlement(root, before, launched)).toEqual({ ok: false, reason: `launched runs without durable totals: ${launched[0]}` });
  });

  it("writes run.json whole: no temporary file is left after a good run", async () => {
    const root = mkdtempSync(join(tmpdir(), "ct-sink-"));
    const launched: string[] = [];
    await runPrototype(PROTO_B_MOCK, { world, recorder: new Recorder({ sinks: [launchSink((id) => launched.push(id)), new BundleSink(root)] }), entities: [`deal:${loadSplits().dev.deals[0]}`], split: "dev", git_sha: "test", client: new MockModelClient(world) });
    expect(existsSync(join(root, launched[0], "run.json.tmp"))).toBe(false);
    const s = settlement(root, new Map(), launched);
    expect(s.ok).toBe(true);
  });
});

describe("cost tuning: closing a reservation", () => {
  const ledger = (fail = false) => { const settled: number[] = []; return { settled, shared: { reservation: { ref: "r1" }, settle: async (usd: number) => { if (fail) throw new Error("ledger said no: private detail"); settled.push(usd); } } }; };

  it("a failure before any launch settles the unused reservation at zero", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ct-close-"));
    const { settled, shared } = ledger();
    const receipts: unknown[] = [];
    const s = settlement(dir, beforeOf(dir), []);
    expect(s).toEqual({ ok: true, added: 0 });
    expect(await closeReservation(shared, s, (o) => receipts.push(o), () => {})).toBe(0);
    expect(settled).toEqual([0]);
    expect(receipts).toEqual([{ kind: "settle", ref: "r1", usd: 0 }]);
  });

  it("reports a receipt that cannot be written apart from a ledger that refused, by error name only", async () => {
    const lines: string[] = [];
    const broken = () => { throw new Error("EISDIR private path"); };
    const ok = ledger();
    expect(await closeReservation(ok.shared, { ok: true, added: 0 }, broken, (l) => lines.push(l))).toBe(5);
    expect(ok.settled).toEqual([0]);
    const refused = ledger(true);
    expect(await closeReservation(refused.shared, { ok: true, added: 1 }, broken, (l) => lines.push(l))).toBe(4);
    expect(await closeReservation(ok.shared, { ok: false, reason: "launched runs without durable totals: run-b" }, () => {}, (l) => lines.push(l))).toBe(4);
    expect(lines.join("\n")).not.toMatch(/private/);
  });
});

describe("cost tuning: the driver's data folder", () => {
  it("names a runs folder or receipts file that is a symbolic link", () => {
    const data = mkdtempSync(join(tmpdir(), "ct-data-"));
    const elsewhere = mkdtempSync(join(tmpdir(), "ct-elsewhere-"));
    expect(linkedPaths(data)).toEqual([]);
    symlinkSync(elsewhere, join(data, "runs"));
    symlinkSync(join(elsewhere, "r.jsonl"), join(data, "ledger-receipts.jsonl"));
    expect(linkedPaths(data)).toEqual(["runs", "ledger-receipts.jsonl"]);
  });
});

describe("cost tuning: phases recorded at launch", () => {
  it("fits control to the control cell, screen to dev, and selection or confirm to visible-test", () => {
    expect(phaseFits("control", "dev", "control")).toBe(true);
    expect(phaseFits("control", "visible-test", "control")).toBe(true);
    expect(phaseFits("control", "dev", "screen")).toBe(false);
    expect(phaseFits("sonnet-low", "dev", "screen")).toBe(true);
    expect(phaseFits("sonnet-low", "visible-test", "confirm")).toBe(true);
    expect(phaseFits("sonnet-low", "visible-test", "selection")).toBe(true);
    expect(phaseFits("sonnet-low", "visible-test", "screen")).toBe(false);
    expect(phaseFits("sonnet-low", "dev", "confirm")).toBe(false);
    expect(phaseFits("sonnet-low", "visible-test", "control")).toBe(false);
  });
});
