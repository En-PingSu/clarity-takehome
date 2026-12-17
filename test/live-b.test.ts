/**
 * B in the Worker (src/worker/live-b.ts, a deployment adapter added after the freeze): the same
 * B over a D1 clause index. Here the "D1" side is the demo seed's database opened the way the
 * Worker opens it (node:sqlite stands in for D1's engine; scripts/b-d1-parity.ts runs the same
 * comparison on wrangler's local D1). Checked: the configuration hash is B's, an unseeded
 * database refuses a live B run, every recorded B query gives identical hits, order and scores, B's first request is
 * byte-identical, and the live gate runs B and keeps A available.
 */
import { describe, expect, it } from "vitest";
import { configHash } from "../src/harness/harness.js";
import type { Db } from "../src/obs/db.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch } from "../src/prototypes/proto-b/clause-search.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID, LIVE_COUNTER, liveConfig, type LiveDeps } from "../src/worker/live.js";
import { dailyCount } from "../src/obs/budget.js";
import { bIndexSeeded, liveB } from "../src/worker/live-b.js";
import { bundledWorld } from "../src/world/bundled.js";
import { bQueries, compareFirstRequests, compareSearch, firstRequests } from "../scripts/lib/b-parity.js";
import { DEMO_RUNS, buildSeedDb, seedSql } from "../scripts/lib/demo-seed.js";
import { freshDb, world, allowLimiter } from "./helpers.js";

/** What D1 holds after the deploy: the demo seed SQL file applied to a migrated database. */
const seeded = async () => {
  const { db, head } = await buildSeedDb({ runs: [] });
  const d1 = freshDb();
  await d1.exec(await seedSql(db, head));
  return d1;
};
const count = async (db: Db) => (await db.prepare("SELECT COUNT(*) AS n FROM policy_sections").first<{ n: number }>())!.n;

describe("B over D1 (deployment adapter)", () => {
  it("is B's configuration: same config hash, prompt hash, tools and budget", async () => {
    const b = liveB(freshDb());
    expect(await configHash(b, "x")).toBe(await configHash(PROTO_B, "x"));
    expect(b.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    expect({ id: b.id, system: b.system, model: b.model, prompt_version: b.prompt_version, budget: b.budget, tools: b.tools })
      .toEqual({ id: PROTO_B.id, system: PROTO_B.system, model: PROTO_B.model, prompt_version: PROTO_B.prompt_version, budget: PROTO_B.budget, tools: PROTO_B.tools });
  });

  it("gives identical hits, order and scores for every search_issuer_rules query in the committed B bundles", async () => {
    const { queries, recorded_calls, bundles } = bQueries();
    expect(bundles).toBeGreaterThan(20);
    expect(recorded_calls).toBeGreaterThan(1000);
    const r = await compareSearch(await ClauseSearch.load(freshDb(), world), new ClauseSearch(await seeded()), queries);
    expect(r.diffs).toEqual([]);
    expect(r.hits).toBeGreaterThan(r.queries); // most queries return several sections
  });

  it("builds a byte-identical first model request on a sample of deals", async () => {
    const deals = ["D-001", "D-002", "D-007", "D-013", "D-017", "D-024", "D-031", "D-040"];
    const node = await firstRequests(PROTO_B, world, deals);
    const d1 = await firstRequests(liveB(await seeded()), bundledWorld(), deals);
    const c = compareFirstRequests(node, d1);
    expect(c.deals).toBe(deals.length);
    expect(c.diffs).toEqual([]);
    expect(node.get("D-001")).toContain("Retrieved policy clauses");
  });
});

describe("live gate runs B", () => {
  const env = (db: Db, over: Partial<Env> = {}): Env => ({
    DB: db, DECISION_RATE_LIMIT: allowLimiter, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "on", DEMO_PASSCODE: "pass phrase", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test", GIT_SHA: "abc", ...over,
  });
  const deps = (): { deps: LiveDeps; keys: string[] } => {
    const keys: string[] = [];
    return { keys, deps: { fetch: (async () => Response.json({ success: true, action: "live-run" })) as typeof fetch, modelClient: (k) => { keys.push(k); return new MockModelClient(bundledWorld()); } } };
  };
  const post = (fields: Record<string, string>) => new Request("http://x/live/run", { method: "POST", body: new URLSearchParams({ deal: "D-002", passcode: "pass phrase", "cf-turnstile-response": "t", ...fields }) });

  it("defaults to B: a live run of proto-b over the seeded D1 index, shown in the B queue", async () => {
    const db = await seeded();
    expect(liveConfig(env(db)).prototype).toBe("proto-b");
    const { deps: d, keys } = deps();
    const r = await handle(post({}), env(db), d);
    expect(r.status).toBe(303);
    const id = r.headers.get("location")!.slice("/runs/".length);
    expect(await db.prepare("SELECT system, prototype, mode, budget_usd, status FROM runs WHERE run_id = ?").bind(id).first()).toEqual({ system: "B", prototype: "proto-b", mode: "live", budget_usd: 0.5, status: "ok" });
    expect(keys).toEqual(["sk-test"]);
    const q = await handle(new Request(`http://x/b/queue?run=${id}`), env(db), d);
    expect(q.status).toBe(200);
    expect(await q.text()).toContain(id);
    const page = await (await handle(new Request("http://x/live"), env(db), d)).text();
    expect(page).toMatch(/<option value="proto-b" selected>/);
    expect(page).toMatch(/<option value="proto-a"/);
  });

  it("keeps A available, and refuses an unknown prototype before building a model client", async () => {
    const db = await seeded();
    const a = deps();
    const r = await handle(post({ prototype: "proto-a" }), env(db), a.deps);
    expect(r.status).toBe(303);
    expect((await db.prepare("SELECT system FROM runs WHERE run_id = ?").bind(r.headers.get("location")!.slice(6)).first<{ system: string }>())!.system).toBe("A");
    const bad = deps();
    for (const p of ["proto-c", "toString", "__proto__"]) expect((await handle(post({ prototype: p }), env(db), bad.deps)).status, p).toBe(400);
    expect(bad.keys).toEqual([]);
  });

  it("refuses a live B run with 503 before any model client when the clause index is not seeded, and still runs A", async () => {
    const db = freshDb();
    expect(await bIndexSeeded(db, bundledWorld())).toBe(false);
    expect(await bIndexSeeded(await seeded(), bundledWorld())).toBe(true);
    const b = deps();
    const r = await handle(post({}), env(db), b.deps);
    expect(r.status).toBe(503);
    expect(await r.text()).toMatch(/not seeded/);
    expect(b.keys).toEqual([]);
    expect(await dailyCount(db, LIVE_COUNTER)).toBe(0);
    const a = deps();
    expect((await handle(post({ prototype: "proto-a" }), env(db), a.deps)).status).toBe(303);
    expect(a.keys).toEqual(["sk-test"]);
  });

  it("keeps the demo's default /b/queue and /b on the seeded submission run after a live B run", async () => {
    expect(DEMO_RUNS.map((r) => r.path.split("/").pop())).toContain(DEMO_B_RUN_ID);
    const { db } = await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|b73d7f/.test(r.path)) }); // the submission run and the newer holdout B
    expect(await db.prepare("SELECT system, split, prompt_version FROM runs WHERE run_id = ?").bind(DEMO_B_RUN_ID).first()).toEqual({ system: "B", split: "visible-test", prompt_version: "b-v4" });
    const holdout = "run-20261129T064707-b73d7f";
    const shown = async (e: Env, d: LiveDeps = deps().deps) => {
      const queue = await handle(new Request("http://x/b/queue"), e, d);
      const monitor = await handle(new Request("http://x/b"), e, d);
      expect([queue.status, monitor.status]).toEqual([200, 200]);
      return { queue: /\/b\/queue\?run=([\w-]+)&/.exec(await queue.text())?.[1], monitor: /Showing the [a-z ]+ <a href="\/runs\/([\w-]+)"/.exec(await monitor.text())?.[1] };
    };
    // A visitor browsing before any live run: the default B views are the seeded submission run, with no outside fetch and no model client.
    let fetches = 0;
    const browse = deps();
    browse.deps.fetch = (async () => { fetches++; return new Response(null, { status: 500 }); }) as typeof fetch;
    expect(await shown(env(db), browse.deps)).toEqual({ queue: DEMO_B_RUN_ID, monitor: DEMO_B_RUN_ID });
    expect({ fetches, keys: browse.keys }).toEqual({ fetches: 0, keys: [] });
    const r = await handle(post({}), env(db), deps().deps);
    expect(r.status).toBe(303);
    const live = r.headers.get("location")!.slice("/runs/".length);
    expect(await shown(env(db))).toEqual({ queue: DEMO_B_RUN_ID, monitor: DEMO_B_RUN_ID });
    const liveQueue = await handle(new Request(`http://x/b/queue?run=${live}`), env(db), deps().deps);
    expect(liveQueue.status).toBe(200);
    expect(await liveQueue.text()).toContain(`?run=${live}&`);
    const holdoutQueue = await handle(new Request(`http://x/b/queue?run=${holdout}`), env(db), deps().deps);
    expect(holdoutQueue.status).toBe(404);
    expect(await shown(env(db, { DEMO_MODE: undefined }))).toEqual({ queue: live, monitor: live }); // local mode: newest B run, as before
  });

  it("switches live B off with LIVE_B_ENABLED=\"false\": no proto-b on the form, a proto-b post refused 403, A still runs", async () => {
    const db = await seeded();
    const off = env(db, { LIVE_B_ENABLED: "false" });
    const page = await (await handle(new Request("http://x/live"), off, deps().deps)).text();
    expect(page).not.toMatch(/<option value="proto-b"/);
    expect(page).toMatch(/<option value="proto-a" selected>/);
    const b = deps();
    const refused = await handle(post({ prototype: "proto-b" }), off, b.deps);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toMatch(/live runs of the Deal Monitor agent are switched off/i);
    expect(b.keys).toEqual([]);
    expect(await dailyCount(db, LIVE_COUNTER)).toBe(0);
    const system = async (r: Response) => (await db.prepare("SELECT system FROM runs WHERE run_id = ?").bind(r.headers.get("location")!.slice("/runs/".length)).first<{ system: string }>())!.system;
    const dflt = await handle(post({}), off, deps().deps);
    expect(dflt.status).toBe(303);
    expect(await system(dflt)).toBe("A");
    const a = await handle(post({ prototype: "proto-a" }), off, deps().deps);
    expect(a.status).toBe(303);
    expect(await system(a)).toBe("A");
    const on = await handle(post({ prototype: "proto-b" }), env(db), deps().deps);
    expect(on.status).toBe(303);
    expect(await system(on)).toBe("B");
  });
});
