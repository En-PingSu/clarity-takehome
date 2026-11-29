/**
 * B in the Worker (src/worker/live-b.ts, a deployment adapter added after the freeze): the same
 * B over a D1 clause index. Here the "D1" side is the demo seed's database opened the way the
 * Worker opens it (node:sqlite stands in for D1's engine; scripts/b-d1-parity.ts runs the same
 * comparison on wrangler's local D1). Checked: the configuration hash is B's, the seeded index is
 * used as is, every recorded B query gives identical hits, order and scores, B's first request is
 * byte-identical, and the live gate runs B and keeps A available.
 */
import { describe, expect, it } from "vitest";
import { configHash } from "../src/harness/harness.js";
import type { Db } from "../src/obs/db.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch } from "../src/prototypes/proto-b/clause-search.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { handle, type Env } from "../src/worker/index.js";
import { liveConfig, type LiveDeps } from "../src/worker/live.js";
import { d1ClauseSearch, liveB } from "../src/worker/live-b.js";
import { bundledWorld } from "../src/world/bundled.js";
import { bQueries, compareFirstRequests, compareSearch, firstRequests } from "../scripts/lib/b-parity.js";
import { buildSeedDb, seedSql } from "../scripts/lib/demo-seed.js";
import { freshDb, world } from "./helpers.js";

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

  it("opens the seeded index as is, and loads it only when the table does not hold the world's clauses", async () => {
    const db = await seeded();
    const before = (await db.prepare("SELECT MAX(rowid) AS m FROM policy_sections").first<{ m: number }>())!.m;
    await d1ClauseSearch(db, bundledWorld());
    expect((await db.prepare("SELECT MAX(rowid) AS m FROM policy_sections").first<{ m: number }>())!.m).toBe(before); // a reload would renumber
    const empty = freshDb();
    expect(await count(empty)).toBe(0);
    await d1ClauseSearch(empty, bundledWorld());
    expect(await count(empty)).toBe(await count(db));
    // rows present but the FTS5 index never rebuilt: reloaded, so search answers
    const unindexed = freshDb();
    await unindexed.batch(bundledWorld().data.policies.flatMap((p) => p.sections.map((x) => unindexed.prepare("INSERT INTO policy_sections (doc_id, issuer_id, section, heading, text) VALUES (?, ?, ?, ?, ?)").bind(p.doc_id, p.issuer_id, x.section, x.heading, x.text))));
    expect((await (await d1ClauseSearch(unindexed, bundledWorld())).search("ISS-01", "right of first refusal")).length).toBeGreaterThan(0);
  });

  it("gives identical hits, order and scores for every search_issuer_rules query in the committed B bundles", async () => {
    const { queries, recorded_calls, bundles } = bQueries();
    expect(bundles).toBeGreaterThan(20);
    expect(recorded_calls).toBeGreaterThan(1000);
    const r = await compareSearch(await ClauseSearch.load(freshDb(), world), await d1ClauseSearch(await seeded(), bundledWorld()), queries);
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
    DB: db, DEMO_MODE: "1", LIVE_RUNS: "on", DEMO_PASSCODE: "pass phrase", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test", GIT_SHA: "abc", ...over,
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
});
