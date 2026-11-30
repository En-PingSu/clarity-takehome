/**
 * The deployed demo (docs/deploy.md): replay makes zero model calls, the live-run gate
 * (Turnstile, constant-time passcode, daily run limit, spend caps, failed-attempt lock,
 * kill switch) refuses before any model client exists, and the D1 seed is idempotent
 * and draws only on committed results.
 */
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
import { freshDb } from "./helpers.js";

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
  DB: db, DEMO_MODE: "1", LIVE_RUNS: "on", LIVE_PROTOTYPE: "proto-a", DEMO_PASSCODE: "correct horse battery", TURNSTILE_SECRET: "ts-secret",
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
    expect(queue).toMatch(/B approval queue/);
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

  it("renders the live form with a hidden status panel and a script that disables the form on submit", async () => {
    const db = freshDb();
    const page = await (await handle(new Request("http://x/live"), liveEnv(db), spyDeps().deps)).text();
    expect(page).toMatch(/<form method="post" action="\/live\/run"[^>]*id="live-form"/); // still a plain form post without JavaScript
    expect(page).toMatch(/id="live-status" role="status" aria-live="polite" hidden/);
    expect(page).toContain("Usually 20 to 60 seconds. You'll land on the run's trace when it finishes.");
    expect(page).toContain("What it does");
    expect(page).toMatch(/c\.disabled=true/);
    expect(page).toMatch(/<option value="proto-a" selected>A \(proto-a,/); // the status line takes the system from the option text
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

    const db2 = freshDb();
    const now = new Date().toISOString();
    await db2.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-live-old', 't', 'A', 'proto-a', 'live', 'http', 'x', 'x', 'x', 'x', 'x', ?, 'ok')").bind(now).run();
    await db2.prepare("INSERT INTO model_calls (span_id, parent_span_id, run_id, ts, request_model, cost_usd) VALUES ('s1', 'p', 'run-live-old', ?, 'claude-sonnet-5-5', 24.8)").bind(now).run();
    await db2.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('run-eval-old', 't', 'B', 'proto-b', 'eval', 'cli', 'x', 'x', 'x', 'x', 'x', ?, 'ok')").bind(now).run();
    ({ deps, calls } = spyDeps());
    const capped = await handle(post(good), liveEnv(db2), deps);
    expect(capped.status).toBe(429);
    expect(await capped.text()).toMatch(/monthly cap/);
    expect(calls.model).toHaveLength(0);
    // recorded (eval) spend never counts toward the live cap
    await db2.prepare("UPDATE model_calls SET run_id = 'run-eval-old'").run();
    expect((await handle(post(good), liveEnv(db2), spyDeps().deps)).status).toBe(303);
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
