import { describe, expect, it } from "vitest";
import { signIdentity } from "../src/worker/auth.js";
import { handle, type Env } from "../src/worker/index.js";
import { buildSeedDb } from "../scripts/lib/demo-seed.js";

class MemoryKv {
  readonly values = new Map<string, string>();
  fail = false;
  async get(key: string) { if (this.fail) throw new Error("KV unavailable"); return this.values.get(key) ?? null; }
  async put(key: string, value: string) { if (this.fail) throw new Error("KV unavailable"); this.values.set(key, value); }
}

async function seeded() {
  const { db } = await buildSeedDb();
  const cache = new MemoryKv();
  const env: Env = { DB: db, DEMO_MODE: "1", GIT_SHA: "one", PAGE_CACHE: cache };
  return { db, cache, env };
}

describe("anonymous replay page cache", () => {
  it("hits for a recorded page and changes key with the deploy version", async () => {
    const { cache, env } = await seeded();
    expect((await handle(new Request("http://x/scorecard"), env)).headers.get("x-page-cache")).toBe("MISS");
    expect((await handle(new Request("http://x/scorecard"), env)).headers.get("x-page-cache")).toBe("HIT");
    expect((await handle(new Request("http://x/scorecard"), { ...env, GIT_SHA: "two" })).headers.get("x-page-cache")).toBe("MISS");
    expect(cache.values.size).toBe(2);
  });

  it("starts a new cache on a same-commit redeploy", async () => {
    const { env } = await seeded();
    const first = { ...env, CF_VERSION_METADATA: { id: "version-a" } };
    expect((await handle(new Request("http://x/scorecard"), first)).headers.get("x-page-cache")).toBe("MISS");
    expect((await handle(new Request("http://x/scorecard"), first)).headers.get("x-page-cache")).toBe("HIT");
    expect((await handle(new Request("http://x/scorecard"), { ...first, CF_VERSION_METADATA: { id: "version-b" } })).headers.get("x-page-cache")).toBe("MISS");
  });

  it("never lets the browser keep a cached signed-out page", async () => {
    const { env } = await seeded();
    await handle(new Request("http://x/b/queue"), env);
    const hit = await handle(new Request("http://x/b/queue"), env);
    expect(hit.headers.get("x-page-cache")).toBe("HIT");
    expect(hit.headers.get("cache-control")).toBe("private, no-store");
  });

  it("shows a new live B run on the cached queue at once", async () => {
    const { db, env } = await seeded();
    expect((await handle(new Request("http://x/b/queue"), env)).headers.get("x-page-cache")).toBe("MISS");
    expect((await handle(new Request("http://x/b/queue"), env)).headers.get("x-page-cache")).toBe("HIT");
    await db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('live-new-run', 't', 'B', 'proto-b', 'live', 'http', '2026-11-30', 'x', 'x', 'x', 'x', '2099-01-01T00:00:00.000Z', 'ok')").run();
    const after = await handle(new Request("http://x/b/queue"), env);
    expect(after.headers.get("x-page-cache")).toBe("MISS");
    expect(await after.text()).toContain("A newer live run from");
  });

  it("shows a live-runs kill switch on the cached home page at once", async () => {
    const { env } = await seeded();
    const on = { ...env, LIVE_RUNS: "on", DEMO_PASSCODE: "p", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "a" };
    expect((await handle(new Request("http://x/"), on)).headers.get("x-page-cache")).toBe("MISS");
    expect((await handle(new Request("http://x/"), on)).headers.get("x-page-cache")).toBe("HIT");
    const off = await handle(new Request("http://x/"), { ...on, LIVE_RUNS: "off" });
    expect(off.headers.get("x-page-cache")).toBe("MISS");
    expect(await off.text()).toContain("Live runs are off.");
  });

  it("bypasses signed-in visitors, live runs and the live page", async () => {
    const { db, env } = await seeded();
    const secret = "a sufficiently long test secret";
    const signed = await signIdentity({ typ: "session", email: "reviewer@example.com", issued: Date.now(), exp: Date.now() + 60_000, nonce: "cache-test-01" }, secret);
    const signedEnv = { ...env, SIGNIN_URL: "https://signin.example", SIGNIN_SECRET: secret };
    expect((await handle(new Request("http://x/scorecard", { headers: { cookie: `clarity_session=${signed}` } }), signedEnv)).headers.get("x-page-cache")).toBe("BYPASS");
    await db.prepare("INSERT INTO runs (run_id, trace_id, system, prototype, mode, trigger, as_of, git_sha, prompt_version, data_version, model, started_at, status) VALUES ('live-cache-run', 't', 'B', 'proto-b', 'live', 'http', '2026-11-30', 'x', 'x', 'x', 'x', '2026-11-30T00:00:00.000Z', 'ok')").run();
    expect((await handle(new Request("http://x/runs/live-cache-run"), env)).headers.get("x-page-cache")).toBe("BYPASS");
    expect((await handle(new Request("http://x/live"), env)).headers.get("x-page-cache")).toBe("BYPASS");
  });

  it("falls back to rendering if KV is unavailable", async () => {
    const { cache, env } = await seeded();
    cache.fail = true;
    const response = await handle(new Request("http://x/scorecard"), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-page-cache")).toBe("BYPASS");
  });

  it("returns a plain error page without a setup hint", async () => {
    const cache = new MemoryKv();
    const broken = { prepare: () => { throw new Error("database unavailable"); } };
    const response = await handle(new Request("http://x/scorecard"), { DB: broken, PAGE_CACHE: cache });
    const body = await response.text();
    expect(response.status).toBe(500);
    expect(body).toContain("Please try again shortly.");
    expect(body).not.toContain("db:migrate");
    expect(body).not.toContain("database unavailable");
  });
});
