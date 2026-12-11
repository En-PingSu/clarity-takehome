/**
 * The shared spend ledger (src/obs/spend-ledger.ts, migrations/0009 and 0010): reservations
 * checked against the cap in one statement, settlements, fail-closed reads, append-only rows and
 * the migration's backfill of spend recorded before it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openNodeDb } from "../src/obs/node-db.js";
import { NoOpenReservation, SpendLedgerUnreadable, ledgerBySource, ledgerSpendSince, monthStartIso, newReservationRef, recordSpend, releaseSpend, reserveSpend, settleSpend } from "../src/obs/spend-ledger.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { freshDb } from "./helpers.js";

const EPOCH = "2000-01-01T00:00:00.000Z";

describe("spend ledger", () => {
  it("reserves only within the cap, in one statement, and reports the month's spend when it refuses", async () => {
    const db = freshDb();
    const a = await reserveSpend(db, { source: "live", ref: "res-a", parts: { run: 0.5 }, cap_usd: 1 });
    const b = await reserveSpend(db, { source: "sandbox", ref: "res-b", parts: { run: 0.4 }, cap_usd: 1 });
    expect(a.ok && b.ok).toBe(true);
    const c = await reserveSpend(db, { source: "live", ref: "res-c", parts: { run: 0.2 }, cap_usd: 1 });
    expect(c).toEqual({ ok: false, reason: "cap", spent_usd: 0.9 });
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.9, 9);
  });

  it("lets two runs started together through only as far as the cap allows", async () => {
    const db = freshDb();
    const results = await Promise.all([1, 2, 3, 4].map((n) => reserveSpend(db, { source: "live", ref: `res-${n}`, parts: { run: 0.3 }, cap_usd: 1 })));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(await ledgerSpendSince(db, EPOCH)).toBeLessThanOrEqual(1);
  });

  it("settles each part at its real cost and releases parts that never ran", async () => {
    const db = freshDb();
    const r = await reserveSpend(db, { source: "live", ref: "res-1", parts: { run: 0.5, shadow: 0.0157 }, cap_usd: 25 });
    if (!r.ok) throw new Error("reservation refused");
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.5157, 9);
    await settleSpend(db, r.reservation, "run", 0.061234);
    await settleSpend(db, r.reservation, "shadow", 0.0012);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.062434, 9);
    const r2 = await reserveSpend(db, { source: "sandbox", ref: "res-2", parts: { run: 0.25 }, cap_usd: 25 });
    if (!r2.ok) throw new Error("reservation refused");
    await releaseSpend(db, r2.reservation);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.062434, 9);
    expect(await ledgerBySource(db, EPOCH)).toEqual({ live: expect.closeTo(0.062434, 9), sandbox: 0 });
  });

  it("dates a settlement with its reservation, so both fall in the same month", async () => {
    const db = freshDb();
    const r = await reserveSpend(db, { source: "live", ref: "res-m", parts: { run: 0.5 }, cap_usd: 25, now: new Date("2026-11-30T23:59:59.000Z") });
    if (!r.ok) throw new Error("reservation refused");
    await settleSpend(db, r.reservation, "run", 0.1);
    expect(await ledgerSpendSince(db, monthStartIso("2026-11-15T00:00:00.000Z"))).toBeCloseTo(0.1, 9);
    expect(await ledgerSpendSince(db, monthStartIso("2026-12-01T00:00:00.000Z"))).toBe(0);
  });

  it("refuses non-finite or negative amounts and unknown parts, so a bad price can never disarm the cap", async () => {
    const db = freshDb();
    await expect(reserveSpend(db, { source: "live", ref: "x", parts: { run: NaN }, cap_usd: 25 })).rejects.toThrow(/finite/);
    await expect(reserveSpend(db, { source: "live", ref: "x", parts: { run: 0.5 }, cap_usd: NaN })).rejects.toThrow(/finite/);
    await expect(reserveSpend(db, { source: "live", ref: "x", parts: { run: -1 }, cap_usd: 25 })).rejects.toThrow(/negative/);
    await expect(recordSpend(db, { source: "script", ref: "x", cost_usd: Infinity })).rejects.toThrow(/finite/);
    await expect(recordSpend(db, { source: "script", ref: "x", cost_usd: -0.1 })).rejects.toThrow(/negative/);
    const r = await reserveSpend(db, { source: "live", ref: "x", parts: { run: 0.5 }, cap_usd: 25 });
    if (!r.ok) throw new Error("reservation refused");
    await expect(settleSpend(db, r.reservation, "run", NaN)).rejects.toThrow(/finite/);
    await expect(settleSpend(db, r.reservation, "nope", 0.1)).rejects.toThrow(/no part/);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.5, 9);
  });

  it("fails closed: a missing table is unreadable, never zero spend", async () => {
    const db = openNodeDb(":memory:");
    await expect(ledgerSpendSince(db, EPOCH)).rejects.toBeInstanceOf(SpendLedgerUnreadable);
    await expect(reserveSpend(db, { source: "live", ref: "x", parts: { run: 0.5 }, cap_usd: 25 })).rejects.toBeInstanceOf(SpendLedgerUnreadable);
    await expect(ledgerBySource(db, EPOCH)).rejects.toBeInstanceOf(SpendLedgerUnreadable);
  });

  it("is append-only", async () => {
    const db = freshDb();
    await recordSpend(db, { source: "script", ref: "run-x", cost_usd: 1.5 });
    await expect(db.prepare("UPDATE spend_ledger SET cost_micro = 0").run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM spend_ledger").run()).rejects.toThrow(/append-only/);
    expect(await ledgerSpendSince(db, EPOCH)).toBe(1.5);
  });

  it("settles each part once: a retried settlement or release cannot drive the balance below the spend", async () => {
    const db = freshDb();
    const r = await reserveSpend(db, { source: "live", ref: "res-retry", parts: { run: 0.5 }, cap_usd: 25 });
    if (!r.ok) throw new Error("reservation refused");
    await settleSpend(db, r.reservation, "run", 0.1);
    await settleSpend(db, r.reservation, "run", 0.1);
    await releaseSpend(db, r.reservation);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.1, 9);
  });

  it("refuses a settlement with no reservation, and a retried reservation finds its rows", async () => {
    const db = freshDb();
    await expect(db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro) VALUES ('2026-12-01T00:00:00Z', 'live', 'settle', 'ghost', 'run', -500000)").run()).rejects.toThrow(/needs its reservation/);
    const a = await reserveSpend(db, { source: "live", ref: "res-once", parts: { run: 0.5, shadow: 0.1 }, cap_usd: 0.6 });
    const again = await reserveSpend(db, { source: "live", ref: "res-once", parts: { run: 0.5, shadow: 0.1 }, cap_usd: 0.6 });
    expect(a.ok && again.ok).toBe(true);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.6, 9);
    await recordSpend(db, { source: "script", ref: "spend-1", cost_usd: 0.2 });
    await recordSpend(db, { source: "script", ref: "spend-1", cost_usd: 0.2 });
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.8, 9);
  });

  it("sums exactly in microdollars", async () => {
    const db = freshDb();
    for (let i = 0; i < 10; i++) await recordSpend(db, { source: "script", ref: `tenth-${i}`, cost_usd: 0.1 });
    expect(await ledgerSpendSince(db, EPOCH)).toBe(1);
    const r = await reserveSpend(db, { source: "live", ref: "exact", parts: { run: 24 }, cap_usd: 25 });
    expect(r.ok).toBe(true);
  });

  it("backfills spend recorded before the migration: live model calls and Clef, never eval runs", async () => {
    const dir = join(REPO_ROOT, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const db = openNodeDb(":memory:");
    for (const f of files.filter((f) => f < "0009")) await db.exec(readFileSync(join(dir, f), "utf8"));
    const now = "2026-12-05T10:00:00.000Z";
    const run = (id: string, mode: string) => db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES (?, 't', 'B', 'proto-b', ?, 'http', 'x', 'x', 'x', 'x', 'x', ?, 'ok')").bind(id, mode, now).run();
    await run("run-live", "live");
    await run("run-eval", "eval");
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s1', 'p', 'run-live', ?, 'claude-sonnet-5-5', 0.07)").bind(now).run();
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s2', 'p', 'run-eval', ?, 'claude-sonnet-5-5', 1.7)").bind(now).run();
    await db.prepare("INSERT INTO clef_labels (run_id, deal_id, ts, model, status, latency_ms, input_tokens, cost_usd) VALUES ('run-live', 'D-002', ?, 'clef', 'ok', 900, 5000, 0.0012)").bind(now).run();
    for (const f of files.filter((f) => f >= "0009")) await db.exec(readFileSync(join(dir, f), "utf8"));
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.0712, 9);
    expect(await ledgerBySource(db, EPOCH)).toEqual({ backfill: expect.closeTo(0.0712, 9) });

    // Run again after more spend from the old code (a cutover window): only the new rows are added.
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s3', 'p', 'run-live', ?, 'claude-sonnet-5-5', 0.05)").bind(now).run();
    const again = readFileSync(join(REPO_ROOT, "scripts/sql/spend-ledger-backfill.sql"), "utf8");
    await db.exec(again);
    await db.exec(again);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.1212, 9);

    // A run the new code reserved names its run id: the backfill leaves it out, whenever it runs.
    const r = await reserveSpend(db, { source: "live", ref: "res-new", run_id: "run-new", parts: { run: 0.5 }, cap_usd: 25, now: new Date("2026-12-06T00:00:00.000Z") });
    if (!r.ok) throw new Error("reservation refused");
    await settleSpend(db, r.reservation, "run", 0.03);
    await db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-new', 't', 'B', 'proto-b', 'live', 'http', 'x', 'x', 'x', 'x', 'x', '2026-12-06T00:00:01.000Z', 'ok')").run();
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s4', 'p', 'run-new', '2026-12-06T00:00:02.000Z', 'claude-sonnet-5-5', 0.03)").run();
    await db.exec(again);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.1512, 9);

    // A late write from an old Worker, after the new code and a script wrote to the ledger, is still picked up.
    await recordSpend(db, { source: "script", ref: "script-1", cost_usd: 0.01, now: new Date("2026-12-06T01:00:00.000Z") });
    await db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-old-late', 't', 'B', 'proto-b', 'live', 'http', 'x', 'x', 'x', 'x', 'x', '2026-12-06T02:00:00.000Z', 'ok')").run();
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s5', 'p', 'run-old-late', '2026-12-06T02:00:01.000Z', 'claude-sonnet-5-5', 0.2)").run();
    await db.exec(again);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.3612, 9);
  });

  it("upgrades a database that applied the first form of 0009: its spend is kept once, and the new code can reserve", async () => {
    const dir = join(REPO_ROOT, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const db = openNodeDb(":memory:");
    for (const f of files.filter((f) => f < "0010")) await db.exec(readFileSync(join(dir, f), "utf8"));
    // Rows the first form's code wrote: a $0.50 reservation settled at $0.20, and a script spend.
    for (const [ts, source, kind, ref, usd] of [["2026-12-02T00:00:00.000Z", "live", "reserve", "res-old", 0.5], ["2026-12-02T00:00:00.000Z", "live", "settle", "res-old", -0.3], ["2026-12-02T01:00:00.000Z", "script", "spend", "graph:1", 0.04]] as const)
      await db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd) VALUES (?, ?, ?, ?, ?)").bind(ts, source, kind, ref, usd).run();
    // That run's model calls: the old code counted them already, so the upgrade must not add them again.
    await db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-old', 't', 'B', 'proto-b', 'live', 'http', 'x', 'x', 'x', 'x', 'x', '2026-12-02T00:00:01.000Z', 'ok')").run();
    await db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s1', 'p', 'run-old', '2026-12-02T00:00:02.000Z', 'claude-sonnet-5-5', 0.2)").run();
    for (const f of files.filter((f) => f >= "0010")) await db.exec(readFileSync(join(dir, f), "utf8"));
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.24, 9);
    const r = await reserveSpend(db, { source: "live", ref: newReservationRef("res"), run_id: "run-2", parts: { run: 0.5, shadow: 0.0157 }, cap_usd: 25 });
    expect(r.ok).toBe(true);
    await expect(db.exec("DELETE FROM spend_ledger")).rejects.toThrow(/append-only/);
  });
});

describe("spend ledger: upgrade from the first fix round's ledger", () => {
  it("upgrades a database that applied that round's 0009 (integer microdollars and parts): totals and open parts are kept once", async () => {
    // test/fixtures/migrations/0009_spend_ledger.c8f2e93.sql is 0009 exactly as commit c8f2e93 shipped it.
    const dir = join(REPO_ROOT, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const db = openNodeDb(":memory:");
    for (const f of files.filter((f) => f < "0009")) await db.exec(readFileSync(join(dir, f), "utf8"));
    const run = (id: string, at: string) => db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES (?, 't', 'B', 'proto-b', 'live', 'http', 'x', 'x', 'x', 'x', 'x', ?, 'ok')").bind(id, at).run();
    const call = (span: string, id: string, at: string, usd: number) => db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES (?, 'p', ?, ?, 'claude-sonnet-5-5', ?)").bind(span, id, at, usd).run();
    // A run from before that round's code: its 0009 backfilled it.
    await run("run-pre", "2026-12-01T00:00:00.000Z");
    await call("s0", "run-pre", "2026-12-01T00:00:01.000Z", 0.07);
    await db.exec(readFileSync(join(REPO_ROOT, "test/fixtures/migrations/0009_spend_ledger.c8f2e93.sql"), "utf8"));
    // That round's code: a run reserved $0.50 + $0.015729, its run part settled at $0.20 and its
    // shadow part never settled; and a script's spend.
    const row = (ts: string, source: string, kind: string, ref: string, part: string, micro: number) =>
      db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro) VALUES (?, ?, ?, ?, ?, ?)").bind(ts, source, kind, ref, part, micro).run();
    await row("2026-12-02T00:00:00.000Z", "live", "reserve", "res-a", "run", 500_000);
    await row("2026-12-02T00:00:00.000Z", "live", "reserve", "res-a", "shadow", 15_729);
    await row("2026-12-02T00:00:00.000Z", "live", "settle", "res-a", "run", -300_000);
    await row("2026-12-02T01:00:00.000Z", "script", "spend", "graph:1", "", 40_000);
    await run("run-a", "2026-12-02T00:00:01.000Z");
    await call("s1", "run-a", "2026-12-02T00:00:02.000Z", 0.2); // counted by res-a already
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.325729, 9);
    for (const f of files.filter((f) => f >= "0010")) await db.exec(readFileSync(join(dir, f), "utf8"));
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.325729, 9);
    const r = await reserveSpend(db, { source: "live", ref: newReservationRef("res"), run_id: "run-2", parts: { run: 0.5 }, cap_usd: 25 });
    expect(r.ok).toBe(true);
  });
});

describe("spend ledger: reservation identity", () => {
  const at = (iso: string) => new Date(iso);
  it("makes a fresh UUID ref for every reservation", () => {
    const a = newReservationRef("res");
    expect(a).toMatch(/^res-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(newReservationRef("res")).not.toBe(a);
  });

  it("accepts a retry only when the rows on record are this reservation, still open", async () => {
    const db = freshDb();
    const o = { source: "live" as const, ref: "res-x", run_id: "run-1", parts: { run: 0.5, shadow: 0.0157 }, cap_usd: 25, now: at("2026-12-05T10:00:00.000Z") };
    expect((await reserveSpend(db, o)).ok).toBe(true);
    expect(await reserveSpend(db, { ...o, now: at("2026-12-05T10:00:01.000Z") })).toMatchObject({ ok: true, retried: true });
    // Same ref and part count, different payload: not a retry.
    expect(await reserveSpend(db, { ...o, parts: { run: 0.5, other: 0.0157 } })).toMatchObject({ ok: false, reason: "conflict" });
    expect(await reserveSpend(db, { ...o, parts: { run: 0.9, shadow: 0.0157 } })).toMatchObject({ ok: false, reason: "conflict" });
    expect(await reserveSpend(db, { ...o, source: "sandbox" })).toMatchObject({ ok: false, reason: "conflict" });
    expect(await reserveSpend(db, { ...o, run_id: "run-2" })).toMatchObject({ ok: false, reason: "conflict" });
    // The same ref in a later month: not a retry either.
    expect(await reserveSpend(db, { ...o, now: at("2027-01-01T00:00:01.000Z") })).toMatchObject({ ok: false, reason: "conflict" });
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(0.5157, 9);
  });

  it("refuses to reuse a settled reservation, even with the ledger at the cap", async () => {
    const db = freshDb();
    await recordSpend(db, { source: "script", ref: "fill", cost_usd: 24.5 });
    const r = await reserveSpend(db, { source: "live", ref: "res-done", parts: { run: 0.5 }, cap_usd: 25 });
    if (!r.ok) throw new Error("reservation refused");
    await settleSpend(db, r.reservation, "run", 0.5);
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(25, 9);
    // The review's probe: the settled run's ref, asking for a shadow part on another source.
    const reused = await reserveSpend(db, { source: "sandbox", ref: "res-done", parts: { shadow: 0.9 }, cap_usd: 25 });
    expect(reused).toMatchObject({ ok: false, reason: "conflict" });
    // The same reservation again, once it has settled: the work has run.
    expect(await reserveSpend(db, { source: "live", ref: "res-done", parts: { run: 0.5 }, cap_usd: 25 })).toMatchObject({ ok: false, reason: "settled" });
    // A settlement of a part with no reserve row is an error, not a silent no-op.
    await expect(settleSpend(db, { ref: "res-done", ts: r.reservation.ts, source: "sandbox", parts: { shadow: 0.9 } }, "shadow", 0.8)).rejects.toThrow(NoOpenReservation);
    await expect(settleSpend(db, { ...r.reservation, source: "sandbox" }, "run", 0.1)).rejects.toThrow(NoOpenReservation);
    expect(await settleSpend(db, r.reservation, "run", 0.1)).toBe("already_settled");
    expect(await ledgerSpendSince(db, EPOCH)).toBeCloseTo(25, 9);
  });
});
