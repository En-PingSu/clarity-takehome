/**
 * The scripts' side of the shared spend ledger (scripts/lib/spend-ledger.ts): one cap per ledger,
 * which an override can only lower, and a local proxy pinned to this repo with no remote bindings.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_PROXY_OPTIONS, scriptCapOverride, scriptCapUsd } from "../scripts/lib/spend-ledger.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { reconcileSql } from "../scripts/ledger-reconcile-sandbox.js";
import { ledgerSpendSince, recordSpend, reserveSpend, settleSpend } from "../src/obs/spend-ledger.js";
import { freshDb } from "./helpers.js";

describe("script spend ledger", () => {
  it("uses the ledger's own cap by default, so a script cannot pass the cap the local Worker enforces", () => {
    expect(scriptCapUsd("25")).toBe(25);
    expect(scriptCapUsd("25", 10)).toBe(10);
    expect(() => scriptCapUsd("25", 30)).toThrow(/only lower/);
    expect(() => scriptCapUsd(undefined)).toThrow(/not a number above 0/);
    expect(() => scriptCapUsd("0", 5)).toThrow(/not a number above 0/);
  });

  it("parses an override strictly", () => {
    expect(scriptCapOverride(undefined, undefined)).toBeUndefined();
    expect(scriptCapOverride("12.5", undefined)).toBe(12.5);
    expect(scriptCapOverride(undefined, "3")).toBe(3);
    expect(() => scriptCapOverride("lots", undefined)).toThrow(/above 0/);
    expect(() => scriptCapOverride(true, undefined)).toThrow(/above 0/);
  });

  it("reconciles the sandbox's pre-ledger spend into the main ledger once, however often it is applied", async () => {
    const main = freshDb();
    const sql = reconcileSql([
      { span_id: "s1", run_id: "run-a", ts: "2026-12-03T10:00:00.000Z", cost_usd: 0.061, started_at: "2026-12-03T09:59:00.000Z" },
      { span_id: "s2", run_id: "run-a", ts: "2026-12-03T10:01:00.000Z", cost_usd: 0.02, started_at: "2026-12-03T09:59:00.000Z" },
    ]);
    await main.exec(sql);
    await main.exec(sql);
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.081, 9);
    // The review's probe: a script's $0.01 row written before an old Worker's $0.20 sandbox call does not hide that call.
    await recordSpend(main, { source: "script", ref: "script-1", cost_usd: 0.01, now: new Date("2026-12-04T00:00:00.000Z") });
    await main.exec(reconcileSql([{ span_id: "s3", run_id: "run-b", ts: "2026-12-04T01:00:00.000Z", cost_usd: 0.2, started_at: "2026-12-04T00:59:00.000Z" }]));
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.291, 9);
    // A run the new code reserved (its run id is in the ledger) is the new code's to count.
    const r = await reserveSpend(main, { source: "sandbox", ref: "res-c", run_id: "run-c", parts: { run: 0.25 }, cap_usd: 25 });
    if (!r.ok) throw new Error("reservation refused");
    await settleSpend(main, r.reservation, "run", 0.05);
    await main.exec(reconcileSql([{ span_id: "s4", run_id: "run-c", ts: "2026-12-04T02:00:00.000Z", cost_usd: 0.05, started_at: "2026-12-04T01:59:00.000Z" }]));
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.341, 9);
  });

  it("does not count a sandbox run twice on a pre-release copy whose earlier ledger code already counted it", async () => {
    // The review's probe: a $0.25 sandbox reservation settled at $0.20 by the earlier code, migrated
    // to one legacy row of $0.20 (no run id). Reconciling that run's $0.20 call must add nothing.
    const main = freshDb();
    await recordSpend(main, { source: "sandbox", ref: "legacy:res-old", cost_usd: 0.2, now: new Date("2026-12-03T10:00:00.000Z") });
    await main.exec(reconcileSql([
      { span_id: "s1", run_id: "run-old", ts: "2026-12-03T10:00:05.000Z", cost_usd: 0.2, started_at: "2026-12-03T10:00:01.000Z" },
      // A run from before that code wrote its first sandbox row is not in the legacy rows: it is added.
      { span_id: "s0", run_id: "run-before", ts: "2026-12-02T09:00:05.000Z", cost_usd: 0.03, started_at: "2026-12-02T09:00:00.000Z" },
    ]));
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.23, 9);
  });

  it("pins the proxy to this repo's config and local state, with remote bindings off", () => {
    expect(LOCAL_PROXY_OPTIONS).toEqual({ configPath: join(REPO_ROOT, "wrangler.toml"), persist: { path: join(REPO_ROOT, ".wrangler", "state", "v3") }, remoteBindings: false });
  });
});
