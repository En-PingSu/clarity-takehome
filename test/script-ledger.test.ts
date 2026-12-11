/**
 * The scripts' side of the shared spend ledger (scripts/lib/spend-ledger.ts): one cap per ledger,
 * which an override can only lower, and a local proxy pinned to this repo with no remote bindings.
 */
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { LOCAL_PROXY_OPTIONS, scriptCapOverride, scriptCapUsd } from "../scripts/lib/spend-ledger.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { reconcileSql, sandboxCalls } from "../scripts/ledger-reconcile-sandbox.js";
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

describe("the cutover's sandbox snapshots (docs/deploy.md, cutover step 3)", () => {
  /** What `wrangler d1 export --table runs --table model_calls` writes: those tables' schema and rows only. */
  const exportTables = (db: DatabaseSync, tables: string[]) => {
    const lines: string[] = [];
    for (const t of tables) {
      lines.push(`${(db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) as { sql: string }).sql};`);
      for (const row of db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) {
        const vals = Object.values(row).map((v) => (v === null ? "NULL" : typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v)));
        lines.push(`INSERT INTO ${t} (${Object.keys(row).join(", ")}) VALUES (${vals.join(", ")});`);
      }
    }
    return lines.join("\n");
  };
  const load = (path: string, sql: string) => { const db = new DatabaseSync(path); try { db.exec(sql); } finally { db.close(); } };
  const call = (db: DatabaseSync, span: string, run: string, ts: string, usd: number) =>
    db.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES (?, 'p', ?, ?, 'm', ?)").run(span, run, ts, usd);

  it("exports the two tables the reconciliation reads from a migrated sandbox, and loads each snapshot into its own new file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cutover-"));
    const live = join(dir, "live.sqlite");
    const sbx = new DatabaseSync(live);
    for (const f of readdirSync(join(REPO_ROOT, "migrations")).filter((f) => f.endsWith(".sql")).sort()) sbx.exec(readFileSync(join(REPO_ROOT, "migrations", f), "utf8"));
    // The migrated schema has FTS5 virtual tables, which a whole-database export refuses.
    expect((sbx.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").get() as { n: number }).n).toBeGreaterThan(0);
    sbx.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-old', 't', 'B', 'proto-b', 'live', 'http', '2026-12-01', 'x', 'x', 'x', 'x', '2026-12-04T00:00:00.000Z', 'ok')").run();
    call(sbx, "s1", "run-old", "2026-12-04T00:01:00.000Z", 0.05);

    load(join(dir, "sandbox-1.sqlite"), exportTables(sbx, ["runs", "model_calls"]));
    expect(sandboxCalls(join(dir, "sandbox-1.sqlite")).map((c) => c.span_id)).toEqual(["s1"]);

    // A late write by the old Worker, then snapshot 2.
    call(sbx, "s2", "run-old", "2026-12-04T00:09:00.000Z", 0.2);
    const second = exportTables(sbx, ["runs", "model_calls"]);
    // Into the earlier file it fails and that copy keeps its old rows (the fourth review's repro).
    expect(() => load(join(dir, "sandbox-1.sqlite"), second)).toThrow(/already exists/);
    expect(sandboxCalls(join(dir, "sandbox-1.sqlite")).map((c) => c.span_id)).toEqual(["s1"]);
    // Into its own new file it has the late call, and the reconciliation adds only that.
    load(join(dir, "sandbox-2.sqlite"), second);
    const main = await freshDb();
    await main.exec(reconcileSql(sandboxCalls(join(dir, "sandbox-1.sqlite"))));
    await main.exec(reconcileSql(sandboxCalls(join(dir, "sandbox-2.sqlite"))));
    expect(await ledgerSpendSince(main, "2026-12-01T00:00:00.000Z")).toBeCloseTo(0.25, 9);
    sbx.close();
  });
});
