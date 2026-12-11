/**
 * The scripts' side of the shared spend ledger (scripts/lib/spend-ledger.ts): one cap per ledger,
 * which an override can only lower, and a local proxy pinned to this repo with no remote bindings.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_PROXY_OPTIONS, scriptCapOverride, scriptCapUsd } from "../scripts/lib/spend-ledger.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { reconcileSql } from "../scripts/ledger-reconcile-sandbox.js";
import { ledgerSpendSince, recordSpend } from "../src/obs/spend-ledger.js";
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
      { span_id: "s1", ts: "2026-12-03T10:00:00.000Z", started_at: "2026-12-03T09:59:00.000Z", cost_usd: 0.061 },
      { span_id: "s2", ts: "2026-12-03T10:01:00.000Z", started_at: "2026-12-03T09:59:00.000Z", cost_usd: 0.02 },
    ]);
    await main.exec(sql);
    await main.exec(sql);
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.081, 9);
    // A call from after the new code's first ledger row is the new code's to count.
    await recordSpend(main, { source: "sandbox", ref: "new-1", cost_usd: 0.01, now: new Date("2026-12-04T00:00:00.000Z") });
    await main.exec(reconcileSql([{ span_id: "s3", ts: "2026-12-04T01:00:00.000Z", started_at: "2026-12-04T00:30:00.000Z", cost_usd: 0.5 }]));
    expect(await ledgerSpendSince(main, "2000-01-01T00:00:00.000Z")).toBeCloseTo(0.091, 9);
  });

  it("pins the proxy to this repo's config and local state, with remote bindings off", () => {
    expect(LOCAL_PROXY_OPTIONS).toEqual({ configPath: join(REPO_ROOT, "wrangler.toml"), persist: { path: join(REPO_ROOT, ".wrangler", "state", "v3") }, remoteBindings: false });
  });
});
