/**
 * The deployed demo (docs/deploy.md): replay makes zero model calls, the live-run gate
 * (Turnstile, constant-time passcode, daily run limit, spend caps, failed-attempt lock,
 * kill switch) refuses before any model client exists, and the D1 seed is idempotent
 * and draws only on committed results.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { unstable_readConfig } from "wrangler";
import { verifyAudit } from "../src/obs/audit.js";
import type { Db } from "../src/obs/db.js";
import type { MessagesClient } from "../src/obs/model.js";
import { handle, type Env } from "../src/worker/index.js";
import { AUTH_FAIL_COUNTER, LIVE_COUNTER, LIVE_INFLIGHT_DAY, LIVE_INFLIGHT_TIMEOUT_S, SITEVERIFY_URL, claimLiveInFlight, liveConfig, liveRun, passcodeMatches, type LiveDeps } from "../src/worker/live.js";
import { mockMessagesClient } from "../src/prototypes/proto-a/mock-client.js";
import { DEMO_RUNS, DEMO_SCORECARDS, assertSeedSource, buildSeedDb, guardSql, seedSql } from "../scripts/lib/demo-seed.js";
import { dailyCount } from "../src/obs/budget.js";
import { ledgerSpendSince, recordSpend, toMicro } from "../src/obs/spend-ledger.js";
import { CLEF_MAX_CALL_USD } from "../src/worker/clef.js";
import { freshDb, allowLimiter, ERROR_PAGE, spendClaims } from "./helpers.js";

const SMALL = DEMO_RUNS.filter((r) => /5fbc75|80a548|5bd3dc|b73d7f/.test(r.path)); // baseline, B b-v4, C, holdout B

function spyDeps(turnstile: { success: boolean; action?: string } = { success: true, action: "live-run" }) {
  const calls = { fetch: [] as { url: string; body: FormData | null }[], model: [] as string[], create: 0 };
  const deps: LiveDeps = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.fetch.push({ url: String(input), body: (init?.body as FormData) ?? null });
      return Response.json(turnstile);
    }) as typeof fetch,
    modelClient: (key: string) => {
      calls.model.push(key);
      const inner = mockMessagesClient();
      const c: MessagesClient = { messages: { create: (p) => { calls.create++; return inner.messages.create(p); } } };
      return c;
    },
  };
  return { deps, calls };
}

const liveEnv = (db: Db, over: Partial<Env> = {}): Env => ({
  DB: db, DECISION_RATE_LIMIT: allowLimiter, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "on", LIVE_PROTOTYPE: "proto-a", DEMO_PASSCODE: "correct horse battery", TURNSTILE_SECRET: "ts-secret",
  TURNSTILE_SITE_KEY: "site-key", ANTHROPIC_API_KEY: "sk-test-key", DAILY_LIVE_RUN_LIMIT: "2", MONTHLY_SPEND_CAP_USD: "25", RUN_SPEND_CAP_USD: "0.50",
  LIVE_AUTH_FAIL_LIMIT: "5", GIT_SHA: "abc123", ...over,
});

const post = (fields: Record<string, string>, ip = "203.0.113.7") =>
  new Request("http://x/live/run", { method: "POST", body: new URLSearchParams(fields), headers: { "CF-Connecting-IP": ip, "content-type": "application/x-www-form-urlencoded" } });
const good = { deal: "D-002", passcode: "correct horse battery", "cf-turnstile-response": "tok-123" };

/** The vars wrangler itself would deploy for an environment (undefined = the top-level, local config). */
const wranglerVars = (env?: string) => unstable_readConfig({ config: "wrangler.toml", env }).vars as Record<string, string>;

describe("demo seed", () => {
  it("draws only on committed results and refuses anything else", () => {
    for (const r of DEMO_RUNS) expect(() => assertSeedSource(r.path), r.path).not.toThrow();
    for (const s of DEMO_SCORECARDS) expect(() => assertSeedSource(s.path), s.path).not.toThrow();
    for (const bad of ["data/clarity-verify/report.md", "eval/answer-key/visible-test/labels_ts.json", "eval/runs/../answer-key/MANIFEST.json", "../outside", "data/world/deals.json"]) {
      expect(() => assertSeedSource(bad), bad).toThrow(/refuses/);
    }
  });

  it("is deterministic and idempotent: the SQL applied twice gives the same rows and an intact audit chain", async () => {
    const a = await buildSeedDb({ runs: SMALL });
    const b = await buildSeedDb({ runs: SMALL });
    const sql = await seedSql(a.db, a.head);
    expect(await seedSql(b.db, b.head)).toBe(sql);
    const remote = freshDb();
    await remote.exec(sql);
    const count = async () => Object.fromEntries(await Promise.all(["runs", "events", "findings", "drafts", "audit_log", "policy_sections", "policy_links", "scorecards", "decisions"].map(async (t) => [t, (await remote.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n])));
    const first = await count();
    await remote.exec(sql); // second application: guard passes (same head), every row is ignored
    expect(await count()).toEqual(first);
    expect(first.runs).toBe(SMALL.length);
    expect(first.policy_links).toBeGreaterThan(0);
    expect(first.scorecards).toBe(DEMO_SCORECARDS.length);
    expect((await verifyAudit(remote)).ok).toBe(true);
    const fts = await remote.prepare("SELECT COUNT(*) AS n FROM policy_sections_fts WHERE policy_sections_fts MATCH 'transfer'").first<{ n: number }>();
    expect(fts!.n).toBeGreaterThan(0);
  });

  it("stops at its first statement when audit_log holds a different history", async () => {
    const { db, head } = await buildSeedDb({ runs: SMALL.slice(0, 1) });
    const different = await buildSeedDb({ runs: SMALL.slice(1, 2) });
    const other = freshDb();
    await other.exec(await seedSql(different.db, different.head));
    const before = (await other.prepare("SELECT COUNT(*) AS n FROM runs").first<{ n: number }>())!.n;
    await expect(other.exec(await seedSql(db, head))).rejects.toThrow(/malformed JSON/);
    expect((await other.prepare("SELECT COUNT(*) AS n FROM runs").first<{ n: number }>())!.n).toBe(before);
    expect(guardSql(head)).toMatch(new RegExp(`seq = ${head.seq}`));
  });
});

describe("demo replay", () => {
  it("serves the queue, monitors, traces and replay with zero model calls and zero outside fetches", async () => {
    const { db } = await buildSeedDb({ runs: SMALL });
    for (const env of [liveEnv(db), liveEnv(db, { LIVE_RUNS: "off" })]) {
      const { deps, calls } = spyDeps();
      const { results } = await db.prepare("SELECT run_id, system, split FROM runs").all<{ run_id: string; system: string; split: string | null }>();
      const paths = ["/", "/b/queue", "/b", "/monitor", "/api/monitor", "/runs", "/approvals", "/review", "/replay", "/scorecard", "/live", "/healthz",
        ...results.flatMap((r) => [`/runs/${r.run_id}`, `/replay/${r.run_id}`, ...(r.system === "B" && r.split !== "holdout" ? [`/b/queue?run=${r.run_id}`] : [])])];
      for (const p of paths) {
        const r = await handle(new Request(`http://x${p}`), env, deps);
        expect(r.status, p).toBe(200);
      }
      expect(calls.fetch).toHaveLength(0);
      expect(calls.model).toHaveLength(0);
      expect(calls.create).toBe(0);
    }
    const home = await (await handle(new Request("http://x/"), liveEnv(db), spyDeps().deps)).text();
    expect(home).toMatch(/Demo\./);
    const queue = await (await handle(new Request("http://x/b/queue?run=run-20261129T022041-80a548"), liveEnv(db), spyDeps().deps)).text();
    expect(queue).toMatch(/<title>Approval queue/);
    expect(queue).toMatch(/deal:D-|D-0/);
  });
});

describe("live-run gate", () => {
  it("compares the passcode in constant time over equal-length digests", async () => {
    expect(await passcodeMatches("correct horse battery", "correct horse battery")).toBe(true);
    expect(await passcodeMatches("correct horse batterz", "correct horse battery")).toBe(false);
    expect(await passcodeMatches("short", "correct horse battery")).toBe(false);
    expect(await passcodeMatches("", "")).toBe(false);
  });

  it("is off, with no fetch and no model client, when switched off or any secret is missing", async () => {
    const db = freshDb();
    for (const over of [{ LIVE_RUNS: "off" }, { LIVE_RUNS: undefined }, { DEMO_PASSCODE: undefined }, { TURNSTILE_SECRET: "" }, { ANTHROPIC_API_KEY: undefined },
      { TURNSTILE_SITE_KEY: "FILL-IN-TURNSTILE-SITE-KEY" }, { DEMO_PASSCODE: "FILL-IN" }, { RUN_SPEND_CAP_USD: "abc" }, { DAILY_LIVE_RUN_LIMIT: "0" }, { LIVE_PROTOTYPE: "proto-c" }] as Partial<Env>[]) {
      const { deps, calls } = spyDeps();
      const r = await handle(post(good), liveEnv(db, over), deps);
      expect(r.status, JSON.stringify(over)).toBe(503);
      expect(calls.fetch).toHaveLength(0);
      expect(calls.model).toHaveLength(0);
      expect(liveConfig(liveEnv(db, over)).off_reason).not.toContain("correct horse");
    }
  });

  it("refuses a missing or failed Turnstile token before checking the passcode", async () => {
    const db = freshDb();
    let { deps, calls } = spyDeps();
    expect((await handle(post({ ...good, "cf-turnstile-response": "" }), liveEnv(db), deps)).status).toBe(403);
    expect(calls.fetch).toHaveLength(0); // no token: refused without calling siteverify
    ({ deps, calls } = spyDeps({ success: false }));
    expect((await handle(post(good), liveEnv(db), deps)).status).toBe(403);
    expect(calls.fetch).toHaveLength(1);
    ({ deps, calls } = spyDeps({ success: true, action: "something-else" }));
    expect((await handle(post(good), liveEnv(db), deps)).status).toBe(403);
    expect(calls.model).toHaveLength(0);
    ({ deps, calls } = spyDeps({ success: true }));
    expect((await handle(post(good), liveEnv(db), deps)).status).toBe(403); // success without an action is refused
    expect(calls.fetch).toHaveLength(1);
    expect(calls.model).toHaveLength(0);
  });

  it("does not count Turnstile refusals toward the failed-attempt lock", async () => {
    const db = freshDb();
    const env = liveEnv(db, { LIVE_AUTH_FAIL_LIMIT: wranglerVars("demo").LIVE_AUTH_FAIL_LIMIT });
    for (let i = 0; i < 35; i++) {
      expect((await handle(post({ ...good, "cf-turnstile-response": "" }), env, spyDeps().deps)).status).toBe(403);
      expect((await handle(post(good), env, spyDeps({ success: false }).deps)).status).toBe(403);
    }
    for (let i = 0; i < 5; i++) {
      const noAction = spyDeps({ success: true });
      expect((await handle(post(good), env, noAction.deps)).status).toBe(403);
      const wrongAction = spyDeps({ success: true, action: "other" });
      expect((await handle(post(good), env, wrongAction.deps)).status).toBe(403);
      expect([...noAction.calls.model, ...wrongAction.calls.model]).toHaveLength(0);
    }
    expect(await dailyCount(db, AUTH_FAIL_COUNTER)).toBe(0);
    const { deps, calls } = spyDeps();
    const ok = await handle(post(good), env, deps);
    expect(ok.status).toBe(303);
    expect(calls.model).toEqual(["sk-test-key"]);
    const runId = ok.headers.get("location")!.slice("/runs/".length);
    expect(await db.prepare("SELECT mode FROM runs WHERE run_id = ?").bind(runId).first()).toEqual({ mode: "live" });
  });

  it("refuses a wrong passcode after a valid Turnstile token, and locks after too many failures", async () => {
    const db = freshDb();
    const { deps, calls } = spyDeps();
    for (let i = 0; i < 5; i++) expect((await handle(post({ ...good, passcode: `guess-${i}` }), liveEnv(db), deps)).status).toBe(403);
    expect(await dailyCount(db, AUTH_FAIL_COUNTER)).toBe(5);
    const locked = await handle(post(good), liveEnv(db), deps); // right passcode, but the day's failures are used up
    expect(locked.status).toBe(429);
    expect(calls.fetch).toHaveLength(5);
    expect(calls.model).toHaveLength(0);
  });

  it("locks after the demo config's 30 wrong passcodes, before siteverify or the model", async () => {
    const db = freshDb();
    const env = liveEnv(db, { LIVE_AUTH_FAIL_LIMIT: wranglerVars("demo").LIVE_AUTH_FAIL_LIMIT });
    const { deps, calls } = spyDeps();
    for (let i = 0; i < 30; i++) expect((await handle(post({ ...good, passcode: `guess-${i}` }), env, deps)).status).toBe(403);
    expect(await dailyCount(db, AUTH_FAIL_COUNTER)).toBe(30);
    expect((await handle(post(good), env, deps)).status).toBe(429);
    expect(calls.fetch).toHaveLength(30); // the locked request never reached siteverify
    expect(calls.model).toHaveLength(0);
  });

  it("runs one live deal through the gate: Turnstile verified server side, key from the secret, run logged as live, capped", async () => {
    const db = freshDb();
    const { deps, calls } = spyDeps();
    const r = await handle(post(good), liveEnv(db), deps);
    expect(r.status).toBe(303);
    const loc = r.headers.get("location")!;
    expect(loc).toMatch(/^\/runs\/run-/);
    expect(calls.fetch).toHaveLength(1);
    expect(calls.fetch[0].url).toBe(SITEVERIFY_URL);
    expect(calls.fetch[0].body!.get("secret")).toBe("ts-secret");
    expect(calls.fetch[0].body!.get("response")).toBe("tok-123");
    expect(calls.fetch[0].body!.get("remoteip")).toBe("203.0.113.7");
    expect(calls.model).toEqual(["sk-test-key"]);
    expect(calls.create).toBeGreaterThan(0);
    const run = await db.prepare("SELECT * FROM runs WHERE run_id = ?").bind(loc.slice("/runs/".length)).first<Record<string, unknown>>();
    expect(run).toMatchObject({ mode: "live", trigger: "http", system: "A", git_sha: "abc123", budget_usd: 0.5, status: "ok" });
    expect(await dailyCount(db, LIVE_COUNTER)).toBe(1);
    expect((await handle(new Request(`http://x${loc}`), liveEnv(db), deps)).status).toBe(200);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM outbox").first<{ n: number }>())!.n).toBe(0); // drafts are proposed, never sent
  });

  it("refuses a second live run from the same visitor while the first is still running, then frees the slot", async () => {
    const db = freshDb();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { deps } = spyDeps();
    const slow: LiveDeps = { ...deps, modelClient: (key, base) => {
      const inner = deps.modelClient(key, base);
      return { messages: { create: async (p) => { await gate; return inner.messages.create(p); } } };
    } };
    const first = handle(post(good), liveEnv(db), slow);
    await vi.waitFor(async () => expect(await db.prepare("SELECT COUNT(*) AS n FROM daily_counters WHERE day = ?").bind(LIVE_INFLIGHT_DAY).first<{ n: number }>()).toEqual({ n: 1 }));
    const spy = spyDeps();
    const second = await handle(post(good), liveEnv(db), spy.deps);
    expect(second.status).toBe(409);
    expect(await second.text()).toMatch(/still running/);
    expect(spy.calls.model).toHaveLength(0);
    expect(await dailyCount(db, LIVE_COUNTER)).toBe(1); // the refused run took none of today's runs
    expect((await handle(post(good, "198.51.100.9"), liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "3" }), spyDeps().deps)).status).toBe(303); // another visitor is not blocked
    release();
    expect((await first).status).toBe(303);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM daily_counters WHERE day = ?").bind(LIVE_INFLIGHT_DAY).first<{ n: number }>()).toEqual({ n: 0 });
    expect((await handle(post(good), liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "3" }), spyDeps().deps)).status).toBe(303); // the slot is free again
  });

  it("keys the in-progress guard on the signed-in email and lets a stale claim lapse", async () => {
    const db = freshDb();
    const now = Date.now();
    expect(await claimLiveInFlight(db, "ana@example.com", now)).not.toBeNull();
    expect(await claimLiveInFlight(db, "ana@example.com", now + 1000)).toBeNull();
    expect(await claimLiveInFlight(db, "bo@example.com", now)).not.toBeNull();
    const blocked = await liveRun(post(good), db, liveEnv(db), spyDeps().deps, "ana@example.com");
    expect(blocked.status).toBe(409);
    expect((await liveRun(post(good), db, liveEnv(db), spyDeps().deps, "cy@example.com")).status).toBe(303);
    // a Worker stopped mid-run never releases its claim; after the timeout it no longer blocks
    expect(await claimLiveInFlight(db, "ana@example.com", now + (LIVE_INFLIGHT_TIMEOUT_S + 1) * 1000)).not.toBeNull();
  });

  it("releases the in-progress claim when the daily limit refuses the run", async () => {
    const db = freshDb();
    const r = await handle(post(good), liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "1" }), spyDeps().deps);
    expect(r.status).toBe(303);
    expect((await handle(post(good), liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "1" }), spyDeps().deps)).status).toBe(429);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM daily_counters WHERE day = ?").bind(LIVE_INFLIGHT_DAY).first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("renders the live form as a plain post with a hidden status panel", async () => {
    const db = freshDb();
    const page = await (await handle(new Request("http://x/live"), liveEnv(db), spyDeps().deps)).text();
    expect(page).toMatch(/<form method="post" action="\/live\/run"[^>]*id="live-form"/); // still a plain form post without JavaScript
    expect(page).toMatch(/id="live-status" role="status" aria-live="polite" hidden/);
    expect(page).toContain("Usually 20 to 60 seconds. You'll land on the run's trace when it finishes.");
    expect(page).toContain("What it does");
    expect(page).toMatch(/<option value="proto-a" selected>Agent without policy search \(comparison\) \(proto-a,/); // the status line takes the system from the option text
  });

  it("refuses an unknown deal, the daily run limit and the monthly spend cap without calling the model", async () => {
    const db = freshDb();
    let { deps, calls } = spyDeps();
    expect((await handle(post({ ...good, deal: "D-H21" }), liveEnv(db), deps)).status).toBe(400);
    expect(calls.model).toHaveLength(0);
    expect((await handle(post(good), liveEnv(db), deps)).status).toBe(303);
    expect((await handle(post(good), liveEnv(db), deps)).status).toBe(303);
    ({ deps, calls } = spyDeps());
    const third = await handle(post(good), liveEnv(db), deps); // DAILY_LIVE_RUN_LIMIT is 2
    expect(third.status).toBe(429);
    expect(await third.text()).toMatch(/live runs are used up/);
    expect(calls.model).toHaveLength(0);

    // The monthly cap reads the shared spend ledger (src/obs/spend-ledger.ts), not the run tables.
    const db2 = freshDb();
    await recordSpend(db2, { source: "live", ref: "run-live-old", cost_usd: 24.8 });
    ({ deps, calls } = spyDeps());
    const capped = await handle(post(good), liveEnv(db2), deps);
    expect(capped.status).toBe(429);
    expect(await capped.text()).toMatch(/monthly cap/);
    expect(calls.model).toHaveLength(0);
    // the refused run reserved nothing
    expect(await ledgerSpendSince(db2, "2000-01-01T00:00:00.000Z")).toBeCloseTo(24.8, 6);
    // spend from an earlier month never counts toward this month's cap
    const db3 = freshDb();
    await recordSpend(db3, { source: "live", ref: "run-live-older", cost_usd: 24.8, now: new Date("2000-01-15T00:00:00Z") });
    expect((await handle(post(good), liveEnv(db3), spyDeps().deps)).status).toBe(303);
  });

  it("writes each live run to the spend ledger: a reservation at the run's cap, settled at its real cost", async () => {
    const db = freshDb();
    const r = await handle(post(good), liveEnv(db), spyDeps().deps);
    expect(r.status).toBe(303);
    const runId = r.headers.get("location")!.replace("/runs/", "");
    const cost = (await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM model_calls WHERE run_id = ?").bind(runId).first<{ usd: number }>())!.usd;
    const rows = (await db.prepare("SELECT source, kind, cost_micro / 1000000.0 AS cost_usd FROM spend_ledger ORDER BY id").all<{ source: string; kind: string; cost_usd: number }>()).results;
    expect(rows.map((x) => [x.source, x.kind])).toEqual([["live", "reserve"], ["live", "settle"]]);
    expect(rows[0].cost_usd).toBeCloseTo(0.5, 6); // RUN_SPEND_CAP_USD
    expect(await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z")).toBeCloseTo(cost, 6);
    // The reservation names the run it pays for, under a UUID ref, so the backfill leaves this run out.
    const ids = (await db.prepare("SELECT DISTINCT ref, run_id FROM spend_ledger").all<{ ref: string; run_id: string }>()).results;
    expect(ids).toHaveLength(1);
    expect(ids[0].run_id).toBe(runId);
    expect(ids[0].ref).toMatch(/^res-[0-9a-f-]{36}$/);
    await db.exec(readFileSync("scripts/sql/spend-ledger-backfill.sql", "utf8"));
    expect(await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z")).toBeCloseTo(cost, 6);
  });

  it("stays within the run's cap and the monthly cap with a model that uses every token it is allowed (same prompt and model on each call; the caps are soft thresholds otherwise)", async () => {
    const db = freshDb();
    await recordSpend(db, { source: "live", ref: "earlier", cost_usd: 24.5 });
    const allowed: number[] = [];
    const greedyDeps: LiveDeps = { ...spyDeps().deps, modelClient: () => {
      const inner = mockMessagesClient();
      return { messages: { create: async (p) => {
        allowed.push(p.max_tokens);
        const m = await inner.messages.create(p);
        return { ...m, model: "claude-opus-5-5", usage: { ...m.usage, input_tokens: JSON.stringify(p.messages).length + 4000, output_tokens: p.max_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
      } } } as MessagesClient;
    } };
    const r = await handle(post(good), liveEnv(db, { RUN_SPEND_CAP_USD: "0.12" }), greedyDeps);
    expect(r.status).toBe(303);
    const runId = r.headers.get("location")!.replace("/runs/", "");
    const cost = (await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM model_calls WHERE run_id = ?").bind(runId).first<{ usd: number }>())!.usd;
    // A full 16,000-token allowance would cost $0.16 on its own: the call goes out with less.
    expect(allowed[0]).toBeLessThan(16_000);
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThanOrEqual(0.12);
    expect(await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z")).toBeLessThanOrEqual(24.62);
  });

  it("keeps a call's bound in the ledger when the model never answers: it may have been billed", async () => {
    const db = freshDb();
    const silent: LiveDeps = { ...spyDeps().deps, modelClient: () => ({ messages: { create: async () => { throw new Error("Request timed out."); } } }) };
    const r = await handle(post(good), liveEnv(db), silent);
    expect(r.status).toBe(303); // the trace opens, with the deal failed
    const runId = r.headers.get("location")!.replace("/runs/", "");
    const status = await db.prepare("SELECT status FROM entity_runs WHERE run_id = ?").bind(runId).first<{ status: string }>();
    expect(status?.status).toBe("failed");
    const spent = await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z");
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThanOrEqual(0.5);
  });

  it("keeps the bound too when the client rejects with null (the review's probe)", async () => {
    const db = freshDb();
    const nullish: LiveDeps = { ...spyDeps().deps, modelClient: () => ({ messages: { create: () => Promise.reject(null) } }) };
    const r = await handle(post(good), liveEnv(db), nullish);
    expect(r.status).toBe(303);
    const runId = r.headers.get("location")!.replace("/runs/", "");
    expect((await db.prepare("SELECT COUNT(*) AS n FROM model_calls WHERE run_id = ?").bind(runId).first<{ n: number }>())?.n).toBe(1);
    const spent = await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z");
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThanOrEqual(0.5);
  });

  it("gives the reservation back when a later step refuses (the daily limit)", async () => {
    const db = freshDb();
    const env = { ...liveEnv(db), DAILY_LIVE_RUN_LIMIT: "1" };
    expect((await handle(post(good), env, spyDeps().deps)).status).toBe(303);
    const before = await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z");
    expect((await handle(post(good), env, spyDeps().deps)).status).toBe(429);
    expect(await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z")).toBeCloseTo(before, 6);
  });

  it("refuses with 503 and no model client when the spend ledger cannot be read", async () => {
    const db = freshDb();
    await db.exec("DROP TRIGGER spend_ledger_no_delete; DROP TABLE spend_ledger;");
    const { deps, calls } = spyDeps();
    const r = await handle(post(good), liveEnv(db), deps);
    expect(r.status).toBe(503);
    expect(await r.text()).toMatch(/live spend could not be read/);
    expect(calls.model).toHaveLength(0);
    expect(calls.create).toBe(0);
  });

  it("renders /live when the ledger cannot be read: the meter says unavailable and the start control is off", async () => {
    const db = freshDb();
    await db.exec("DROP TRIGGER spend_ledger_no_delete; DROP TABLE spend_ledger;");
    for (const env of [liveEnv(db), liveEnv(db, { LIVE_RUNS: "off" })]) {
      const r = await handle(new Request("http://x/live"), env, spyDeps().deps);
      expect(r.status).toBe(200);
      const body = await r.text();
      expect(body).toMatch(/unavailable \(the spend ledger could not be read\)/);
      if (env.LIVE_RUNS === "on") expect(body).toMatch(/<button type="submit" class="btn teal" style="align-self:flex-start" disabled>/);
    }
  });

  it("records RUN_SPEND_CAP_USD as the live run's budget", async () => {
    const db = freshDb();
    const r = await handle(post(good), liveEnv(db, { RUN_SPEND_CAP_USD: "0.07" }), spyDeps().deps);
    expect(r.status).toBe(303);
    const run = await db.prepare("SELECT budget_usd FROM runs WHERE run_id = ?").bind(r.headers.get("location")!.slice("/runs/".length)).first();
    expect(run).toEqual({ budget_usd: 0.07 });
  });

  it("leaves the local (top-level) config without a demo banner and with live runs off", async () => {
    const db = freshDb();
    const local: Env = { DB: db, ...wranglerVars() };
    const { deps, calls } = spyDeps();
    expect(await (await handle(new Request("http://x/"), local, deps)).text()).not.toMatch(/Demo\./);
    expect(await (await handle(new Request("http://x/"), liveEnv(db), deps)).text()).toMatch(/Demo\./); // the same check sees the demo banner
    expect((await handle(post(good), { ...local, DEMO_PASSCODE: "correct horse battery", TURNSTILE_SECRET: "ts-secret", ANTHROPIC_API_KEY: "sk-test-key" }, deps)).status).toBe(503);
    expect(calls.fetch).toHaveLength(0);
    expect(calls.model).toHaveLength(0);
  });

  it("caps visitor decisions per day in demo mode and leaves local mode unlimited", async () => {
    const { db } = await buildSeedDb({ runs: SMALL.slice(0, 1) });
    const { results } = await db.prepare("SELECT draft_id FROM drafts WHERE status = 'pending_approval' LIMIT 3").all<{ draft_id: string }>();
    expect(results.length).toBe(3);
    const decide = (id: string, env: Env) => handle(new Request(`http://x/approvals/${id}`, { method: "POST", body: new URLSearchParams({ decision: "approve", reviewer: "Visitor" }) }), env, spyDeps().deps);
    expect(await (await decide(results[0].draft_id, liveEnv(db, { DAILY_DEMO_WRITE_LIMIT: "1" }))).text()).toMatch(/approve recorded/);
    expect(await (await decide(results[1].draft_id, liveEnv(db, { DAILY_DEMO_WRITE_LIMIT: "1" }))).text()).toMatch(/daily limit of visitor decisions/);
    expect(await (await decide(results[2].draft_id, { DB: db })).text()).toMatch(/approve recorded/);
  });
});

describe("rate limits: fail closed where a request spends money, open elsewhere", () => {
  const throwing = { limit: async () => { throw new Error("rate limiter unavailable"); } };
  const refusing = { limit: async () => ({ success: false }) };

  it("refuses a live run with 503 and no model client when the rate-limit binding errors", async () => {
    const db = freshDb();
    const { deps, calls } = spyDeps();
    const r = await handle(post(good), liveEnv(db, { DECISION_RATE_LIMIT: throwing }), deps);
    expect(r.status).toBe(503);
    expect(await r.text()).toMatch(/request limit could not be checked/);
    expect(calls.model).toHaveLength(0);
    expect(calls.fetch).toHaveLength(0); // refused before Turnstile
    expect(await dailyCount(db, LIVE_COUNTER)).toBe(0);
    expect(await ledgerSpendSince(db, "2000-01-01T00:00:00.000Z")).toBe(0);
  });

  it("refuses a live run with 429 when the limit is reached, and lets it through when the binding allows it", async () => {
    const db = freshDb();
    expect((await handle(post(good), liveEnv(db, { DECISION_RATE_LIMIT: refusing }), spyDeps().deps)).status).toBe(429);
    expect((await handle(post(good), liveEnv(db, { DECISION_RATE_LIMIT: { limit: async () => ({ success: true }) } }), spyDeps().deps)).status).toBe(303);
  });

  it("refuses a live run with 503 when no rate-limit binding is configured, and keeps decisions and pages open", async () => {
    const db = freshDb();
    const { deps, calls } = spyDeps();
    const env = liveEnv(db, { DECISION_RATE_LIMIT: undefined });
    const r = await handle(post(good), env, deps);
    expect(r.status).toBe(503);
    expect(calls.model).toHaveLength(0);
    expect(calls.fetch).toHaveLength(0); // refused before Turnstile
    expect(calls.create).toBe(0);
    expect((await handle(new Request("http://x/approvals"), env, deps)).status).toBe(200);
  });

  it("declares the decision limiter in every config, the local one included", () => {
    for (const e of [undefined, "demo", "preview"]) {
      const names = unstable_readConfig({ config: "wrangler.toml", env: e }).ratelimits.map((r) => r.name);
      expect(names, String(e)).toContain("DECISION_RATE_LIMIT");
    }
  });

  it("keeps read-only pages open when the page rate limit errors", async () => {
    const db = freshDb();
    const r = await handle(new Request("http://x/approvals"), liveEnv(db, { PAGE_RATE_LIMIT: throwing }), spyDeps().deps);
    expect(r.status).toBe(200);
  });
});

describe("preview environment (wrangler.toml [env.preview])", () => {
  it("has a runbook whose commands never target the demo", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const section = doc.slice(doc.indexOf("## Preview environment"), doc.indexOf("## Deal sandbox"));
    const commands = section.split("\n").filter((l) => /npx wrangler|qp |curl /.test(l));
    expect(commands.length).toBeGreaterThan(10);
    for (const c of commands) {
      expect(c, c).not.toMatch(/clarity-demo\b|--env demo\b|clarity-takehome-demo|\$BASE\b/);
      if (/npx wrangler (?:d1|secret|deploy|kv)/.test(c) && !c.includes("d1 create")) expect(c, c).toMatch(/--env preview/);
    }
    expect(section).toMatch(/### Preview smoke test/);
    expect(section).not.toMatch(/Run the smoke tests in sections 3, 5 and 6 with/);
  });

  it("states the smoke sequence's reservation ceiling with Clef's shadow call, on by default", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const smoke = doc.slice(doc.indexOf("### Preview smoke test"), doc.indexOf("## Deal sandbox"));
    const vars = wranglerVars("preview");
    expect(vars.CLEF_ENABLED).toBe("true");
    const runs = Number(vars.DAILY_LIVE_RUN_LIMIT);
    // The ledger stores each part rounded to the microdollar (toMicro), so the stated total is the rounded one.
    const perRunMicro = toMicro(Number(vars.RUN_SPEND_CAP_USD), "run") + toMicro(CLEF_MAX_CALL_USD, "shadow");
    expect(smoke).toContain(`$${toMicro(CLEF_MAX_CALL_USD, "shadow") / 1e6}`);
    expect(smoke).toContain(`$${(runs * perRunMicro) / 1e6}`);
    expect(smoke).not.toContain("$2.5786432");
    expect(smoke).not.toMatch(/spends up to \$2\.50/);
  });

  it("is a separate Worker that shares no database, cache, rate-limit namespace or sign-in with the demo, and starts with live runs off", () => {
    const demo = unstable_readConfig({ config: "wrangler.toml", env: "demo" });
    const preview = unstable_readConfig({ config: "wrangler.toml", env: "preview" });
    expect(preview.name).toBe("clarity-takehome-preview");
    expect(preview.name).not.toBe(demo.name);
    expect(preview.d1_databases.map((d) => d.binding).sort()).toEqual(["DB", "SANDBOX_DB"]);
    for (const d of preview.d1_databases) {
      expect(demo.d1_databases.map((x) => x.database_name)).not.toContain(d.database_name);
      expect(demo.d1_databases.map((x) => x.database_id)).not.toContain(d.database_id);
    }
    expect(demo.kv_namespaces.map((k) => k.id)).not.toContain(preview.kv_namespaces[0].id);
    const ns = (c: typeof demo) => (c.ratelimits ?? []).map((r) => r.namespace_id);
    expect(ns(preview)).toHaveLength(2);
    for (const id of ns(preview)) expect(ns(demo)).not.toContain(id);
    const vars = wranglerVars("preview");
    expect(vars.LIVE_RUNS).toBe("off");
    expect(vars.SANDBOX).toBe("off");
    expect(vars.SIGNIN_URL).not.toBe(wranglerVars("demo").SIGNIN_URL);
    expect(liveConfig(vars).on).toBe(false);
    const signin = unstable_readConfig({ config: "wrangler.signin.toml", env: "preview" });
    expect(signin.name).toBe("clarity-takehome-signin-preview");
    expect((signin.vars as Record<string, string>).MAIN_ORIGIN).toBe(`https://${preview.name}.enpingsu555.workers.dev`);
  });
});

describe("spend limits are described as soft thresholds, with the Anthropic Console limit as the hard stop", () => {
  // The owned prose (the docs and wrangler.toml's comments) and what the Worker shows users.
  const files = ["README.md", "CONTRIBUTING.md", "docs/deploy.md", "docs/deal-sandbox.md", "wrangler.toml"];

  it("finds a hard-limit claim about the app's own caps, and allows the Console limit as the hard stop", () => {
    // Phrasings from the reviews of this change: each one claims the app's own limit is hard.
    for (const claim of ["The app's monthly limit is a hard stop.", "Each run never exceeds its $0.50 budget.", "Each run is capped at $0.50.", "The monthly cap guarantees spend stays under $25."]) {
      expect(spendClaims(`<p>Spend this month: $3 of $25.</p><p>${claim}</p>`), claim).toEqual([claim]);
    }
    for (const fine of ["The hard stop is the Anthropic Console spend limit on the key's workspace.", "The run cap is a soft threshold, not a hard limit."]) {
      expect(spendClaims(fine), fine).toEqual([]);
    }
  });

  it("makes no hard-cap or guarantee claim about the app's own spend caps in the docs", () => {
    for (const f of files) expect(spendClaims(readFileSync(f, "utf8")), f).toEqual([]);
  });

  it("makes no hard-cap or guarantee claim on the /live and /monitor pages or in the paid route's 429 and 503 refusals", async () => {
    const shown: [string, Response][] = [];
    const page = async (label: string, path: string, env: Env) => {
      const r = await handle(new Request(`http://x${path}`), env, spyDeps().deps);
      expect(r.status, label).toBe(200);
      shown.push([label, r]);
    };
    const run = async (label: string, env: Env, status: number) => {
      const r = await handle(post(good), env, spyDeps().deps);
      expect(r.status, label).toBe(status);
      shown.push([label, r]);
    };
    const db = freshDb();
    await page("/live on", "/live", liveEnv(db));
    await page("/live off", "/live", liveEnv(db, { LIVE_RUNS: "off" }));
    await page("/monitor", "/monitor", liveEnv(db));
    expect((await handle(post(good), liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "1" }), spyDeps().deps)).status).toBe(303);
    await run("daily limit", liveEnv(db, { DAILY_LIVE_RUN_LIMIT: "1" }), 429);
    await run("rate limit", liveEnv(freshDb(), { DECISION_RATE_LIMIT: { limit: async () => ({ success: false }) } }), 429);
    await run("rate limiter down", liveEnv(freshDb(), { DECISION_RATE_LIMIT: { limit: async () => { throw new Error("down"); } } }), 503);
    await run("no rate limiter", liveEnv(freshDb(), { DECISION_RATE_LIMIT: undefined }), 503);
    const capped = freshDb();
    await recordSpend(capped, { source: "live", ref: "run-live-old", cost_usd: 24.8 });
    await run("monthly cap", liveEnv(capped), 429);
    const unreadable = freshDb();
    await unreadable.exec("DROP TRIGGER spend_ledger_no_delete; DROP TABLE spend_ledger;");
    await run("ledger unreadable", liveEnv(unreadable), 503);
    await page("/live, ledger unreadable", "/live", liveEnv(unreadable));
    for (const [label, r] of shown) {
      const body = await r.text();
      expect(body.length, label).toBeGreaterThan(0);
      expect(body, label).not.toMatch(ERROR_PAGE);
      expect(spendClaims(body), label).toEqual([]);
    }
  });

  it("asks for the Console check before every paid smoke procedure", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const between = (a: string, b: string) => doc.slice(doc.indexOf(a), doc.indexOf(b, doc.indexOf(a)));
    expect(between("## 5. Smoke test (live)", "## 6. Post-deploy")).toMatch(/\$100 Console spend limit/);
    expect(between("### Check Clef", "## Turn live mode off")).toMatch(/\$100 Console limit/);
    expect(between("### Preview smoke test", "## Deal sandbox")).toMatch(/Anthropic Console that the preview key's workspace has its spend limit/);
    expect(between("## Deal sandbox", "## B in the Worker")).toMatch(/\$100 Console limit/);
    expect(readFileSync("docs/deal-sandbox.md", "utf8")).toMatch(/Checks 6 and 7 start a real sandbox run[^\n]*\$100 Anthropic Console spend limit/);
  });

  it("calls the round 2 rerun's per-pair figure an estimate, not a bound", () => {
    const doc = readFileSync("docs/evaluation/graph-experiment.md", "utf8");
    const rerun = doc.slice(doc.indexOf("The committed citation run (eval/graph/graph-cite-r2.json) used the earlier"), doc.indexOf("\n\nSpend: round 1"));
    expect(rerun).toMatch(/\$0\.94 per pair/);
    expect(rerun).not.toMatch(/worst[- ]case|up to \$|at most \$/i);
    expect(rerun).toMatch(/estimates against a soft threshold, not bounds/);
  });

  it("tells the operator to set and verify a $100 Console spend limit before going live", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const accounts = doc.slice(doc.indexOf("## 1. Author"), doc.indexOf("## 2. Operator"));
    expect(accounts).toMatch(/Required before going live: a dedicated Anthropic key with a \$100 Console spend limit/);
    expect(accounts).toMatch(/\*\*hard stop\*\*/);
    expect(accounts).toMatch(/Verify it before live runs are turned on/);
    expect(doc.slice(doc.indexOf("## 4. Author"), doc.indexOf("## 5. Smoke"))).toMatch(/\$100 monthly spend limit set/);
    expect(doc.slice(doc.indexOf("## 6. Post-deploy"), doc.indexOf("### Check Clef"))).toMatch(/First, the hard stop/);
    expect(doc).toMatch(/\*\*Soft, not hard\.\*\*/);
    expect(doc).toMatch(/\| Hard stop \| the Anthropic Console spend limit/);
  });
});

describe("ledger cutover runbook (docs/deploy.md)", () => {
  it("drains and re-exports just before verifying, checks the Console limit, and only then reopens", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const cut = doc.slice(doc.indexOf("**Cutover to the ledger"), doc.indexOf("**A local database from before 0010.**"));
    const at = (re: RegExp) => { const m = cut.match(re); expect(m, String(re)).not.toBeNull(); return m!.index!; };
    const drain = at(/\*\*Drain, then take a fresh copy just before reopening\.\*\*/);
    const verify = at(/\*\*Verify against that fresh copy\.\*\*/);
    const consoleCheck = at(/\*\*Check the hard stop before reopening\.\*\*[^\n]*\$100/);
    const reopen = at(/\*\*Deploy the new commit\*\* with `LIVE_RUNS` and `SANDBOX` back on/);
    expect(drain).toBeLessThan(verify);
    expect(verify).toBeLessThan(consoleCheck);
    expect(consoleCheck).toBeLessThan(reopen);
    expect(cut).not.toMatch(/at most what the runs in flight/);
  });

  it("exports only the reconciled tables, into a new file per snapshot, and stops on a failed export or import", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const cut = doc.slice(doc.indexOf("**Cutover to the ledger"), doc.indexOf("**A local database from before 0010.**"));
    // A whole-database export fails on the FTS5 tables; a second import into the same file fails too.
    expect(cut).toContain("npx wrangler d1 export clarity-sandbox --env demo --remote --table runs --table model_calls --output sandbox-1.sql");
    expect(cut).toContain("sqlite3 -bail sandbox-1.sqlite < sandbox-1.sql");
    expect(cut).toMatch(/stop at the first that fails/);
    expect(cut).not.toMatch(/--output sandbox\.sql|sqlite3 sandbox\.sqlite/);
    expect(cut).toMatch(/take snapshot 2 \(step 3 with `sandbox-2\.sql`, `sandbox-2\.sqlite` and `reconcile-2\.sql`\)/);
    expect(cut).toMatch(/take snapshot 3 \(step 3 with `sandbox-3\.sql`, `sandbox-3\.sqlite` and `reconcile-3\.sql`\)/);
  });

  it("waits for a quiet window that covers background Clef writes, and states the gap that remains", () => {
    const doc = readFileSync("docs/deploy.md", "utf8");
    const drain = doc.slice(doc.indexOf("5. **Drain, then take a fresh copy"), doc.indexOf("6. **Verify against that fresh copy.**"));
    expect(drain).toMatch(/SELECT MAX\(ts\) FROM clef_labels/);
    expect(drain).toMatch(/nothing has been written for 15 minutes/);
    expect(drain).toMatch(/\*\*The gap that remains\.\*\*/);
    // The age of a running row is not proof that it can no longer write.
    expect(drain).not.toMatch(/will not write again/);
    const legacy = doc.slice(doc.indexOf("**A local database from before 0010.**"), doc.indexOf("To read the ledger:"));
    expect(legacy).toMatch(/The cutoffs are not per source/);
    expect(legacy).toMatch(/not reconciled automatically/);
  });
});
