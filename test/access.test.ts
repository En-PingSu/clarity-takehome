import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { accessIdentity } from "../src/worker/access.js";
import { handle, type Env } from "../src/worker/index.js";
import { randomNonce, signIdentity, type TokenType } from "../src/worker/auth.js";
import { freshDb, runToBundle, world } from "./helpers.js";
import { BASELINE } from "../src/baseline/rules.js";
import { D1Sink } from "../src/obs/recorder.js";

const b64 = (value: Uint8Array | string) => btoa(typeof value === "string" ? value : String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function assertion(overrides: Record<string, unknown> = {}, corrupt = false, kid = "test-key") {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const publicKey = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "RS256" };
  const header = b64(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const payload = b64(JSON.stringify({ iss: "https://team.cloudflareaccess.com", aud: ["audience"], email: "reviewer@example.test", exp: Math.floor(Date.now() / 1000) + 60, ...overrides }));
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${header}.${payload}`)));
  if (corrupt) signature[0] ^= 1;
  return { token: `${header}.${payload}.${b64(signature)}`, publicKey };
}

describe("Cloudflare Access assertions", () => {
  it("refetches the signing keys once when an assertion names a key it has not cached", async () => {
    const env = { ACCESS_TEAM_DOMAIN: "rotate.cloudflareaccess.com", ACCESS_AUD: "audience" };
    const claims = { iss: "https://rotate.cloudflareaccess.com" };
    const before = await assertion(claims, false, "key-1");
    const after = await assertion(claims, false, "key-2");
    let published = [before.publicKey];
    const fetch = (async () => Response.json({ keys: published })) as typeof globalThis.fetch;
    const verify = (t: string) => accessIdentity(new Request("http://x", { headers: { "cf-access-jwt-assertion": t } }), env, { fetch });
    await expect(verify(before.token)).resolves.toMatchObject({ state: "authenticated" });
    published = [after.publicKey];
    await expect(verify(after.token)).resolves.toMatchObject({ state: "authenticated" });
    await expect(verify((await assertion(claims, false, "key-3")).token)).resolves.toMatchObject({ state: "unauthenticated" });
  });

  it("accepts a valid RS256 assertion and refuses wrong audience, expiry, and bad signatures", async () => {
    const good = await assertion();
    const verify = async (token: string, key = good.publicKey) => accessIdentity(new Request("http://x", { headers: { "cf-access-jwt-assertion": token } }), { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "audience" }, { fetch: (async () => Response.json({ keys: [key] })) as typeof fetch });
    await expect(verify(good.token)).resolves.toEqual({ state: "authenticated", identity: { email: "reviewer@example.test" } });
    await expect(verify((await assertion({ aud: ["other"] })).token)).resolves.toMatchObject({ state: "unauthenticated" });
    await expect(verify((await assertion({ exp: Math.floor(Date.now() / 1000) - 1 })).token)).resolves.toMatchObject({ state: "unauthenticated" });
    const corrupted = await assertion({}, true);
    await expect(verify(corrupted.token, corrupted.publicKey)).resolves.toMatchObject({ state: "unauthenticated" });
  });
});

const secret = "a-long-test-secret-that-is-not-a-real-production-secret";
const token = (typ: TokenType, email: string, lifetimeMs = typ === "pass" ? 60_000 : 60 * 60_000) => {
  const now = Date.now();
  return signIdentity({ typ, email, issued: now, exp: now + lifetimeMs, nonce: randomNonce() }, secret);
};

async function signedInWorld(extra: Partial<Env> = {}) {
  const db = freshDb();
  await runToBundle(BASELINE, ["deal:D-001"], [new D1Sink(db)]);
  const draft = (await db.prepare("SELECT draft_id, run_id, entity FROM drafts LIMIT 1").first<{ draft_id: string; run_id: string; entity: string }>())!;
  // The approval queue only lists B runs, so present this recorded run as one, with the finished-plan
  // record a run of the Deal Monitor agent leaves (without it the deal reads as not reviewed).
  await db.prepare("UPDATE runs SET system = 'B' WHERE run_id = ?").bind(draft.run_id).run();
  await db.prepare(`INSERT INTO events (run_id, seq, ts, event, span_id, parent_span_id, entity, json)
    SELECT e.run_id, (SELECT MAX(seq) + 1 FROM events WHERE run_id = e.run_id), e.started_at, 'log', 'cov-' || e.span_id, e.span_id, e.entity,
      json_object('attributes', json_object('clarity.b.kind', 'coverage', 'clarity.b.json', '{"checks":10,"dispositioned":10,"stop_reason":"end_turn"}'))
    FROM entity_runs e WHERE e.run_id = ?`).bind(draft.run_id).run();
  const env = { DB: db, DEMO_MODE: "1", SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret, ...extra } as Env;
  const as = async (email: string) => {
    const cookie = `clarity_session=${await token("session", email)}`;
    const post = (path: string, body: Record<string, string> = {}, origin = "http://x") => handle(new Request(`http://x${path}`, { method: "POST", headers: { cookie, origin }, body: new URLSearchParams(body) }), env);
    const get = async (path: string) => (await handle(new Request(`http://x${path}`, { headers: { cookie } }), env)).text();
    return { post, get, queue: () => get(`/b/queue/deal?run=${encodeURIComponent(draft.run_id)}&entity=${encodeURIComponent(draft.entity)}`) };
  };
  return { db, draft, env, as };
}

describe("demo decision isolation", () => {
  it("gives each visitor their own daily decision budget, with resets counted", async () => {
    const { draft, as } = await signedInWorld({ DAILY_VISITOR_WRITE_LIMIT: "2" });
    const a = await as("a@example.test");
    const b = await as("b@example.test");
    expect(await (await a.post(`/approvals/${draft.draft_id}`, { decision: "approve" })).text()).toContain("approve recorded");
    expect((await a.post("/approvals/reset")).status).toBe(200);
    expect(await (await a.post(`/approvals/${draft.draft_id}`, { decision: "approve" })).text()).toContain("daily limit of visitor decisions");
    expect(await (await a.post("/approvals/reset")).text()).toContain("daily limit of visitor decisions");
    expect(await (await b.post(`/approvals/${draft.draft_id}`, { decision: "approve" })).text()).toContain("approve recorded");
    expect(await a.queue()).toContain("Awaiting approval");
  });

  it("fails closed until sign-in is configured", async () => {
    const { db, draft } = await signedInWorld();
    const blockedEnv = { DB: db, DEMO_MODE: "1", SIGNIN_URL: "FILL-IN-signin", SIGNIN_SECRET: "FILL-IN-secret" } as Env;
    const blocked = await handle(new Request(`http://x/approvals/${draft.draft_id}`, { method: "POST", body: new URLSearchParams({ decision: "approve" }) }), blockedEnv);
    expect(blocked.status).toBe(503);
    expect((await handle(new Request("http://x/live/run", { method: "POST" }), blockedEnv)).status).toBe(503);
  });

  it("records a signed-in visitor's decision for them only, in both queues, until they reset", async () => {
    const { draft, env, as } = await signedInWorld();
    const a = await as("a@example.test");
    const b = await as("b@example.test");

    expect((await handle(new Request(`http://x/approvals/${draft.draft_id}`, { method: "POST", body: new URLSearchParams({ decision: "approve" }) }), env)).status).toBe(401);
    expect((await a.post(`/approvals/${draft.draft_id}`, { decision: "approve" }, "https://evil.example")).status).toBe(403);
    expect(await a.queue()).toContain("Awaiting approval");

    expect(await (await a.post(`/approvals/${draft.draft_id}`, { decision: "approve" })).text()).toContain("approve recorded");
    expect(await a.queue()).toContain("Approved · mock outbox (not sent)");
    expect(await a.get("/approvals")).toContain("Approved · mock outbox (not sent)");
    expect(await b.queue()).toContain("Awaiting approval");
    expect(await b.get("/approvals")).not.toContain("Approved · mock outbox (not sent)");

    const again = await (await a.post(`/approvals/${draft.draft_id}`, { decision: "reject", reason_code: "other" })).text();
    expect(again).toContain("Not recorded");
    expect(again).toContain("Approved · mock outbox (not sent)");

    expect((await a.post("/approvals/reset")).status).toBe(200);
    expect(await a.queue()).toContain("Awaiting approval");
    const approvals = await a.get("/approvals");
    expect(approvals).toContain("Awaiting approval");
    expect(approvals).toContain('<span class="num ">0</span><span class="cap">Decided</span>');
    expect(approvals).not.toContain("Approved · mock outbox (not sent)");
  });
});

/**
 * The Origin a browser sends with a form-navigation POST, per the Fetch Standard's
 * "append a request Origin header": the page's referrer policy can turn it into "null".
 */
function browserFormOrigin(referrerPolicy: string, pageOrigin: string, target: URL): string {
  switch (referrerPolicy) {
    case "no-referrer": return "null";
    case "same-origin": return target.origin === pageOrigin ? pageOrigin : "null";
    case "strict-origin": case "strict-origin-when-cross-origin": case "no-referrer-when-downgrade":
      return pageOrigin.startsWith("https:") && target.protocol !== "https:" ? "null" : pageOrigin;
    default: return pageOrigin;
  }
}

describe("reset from the rendered approvals form", () => {
  it("clears a signed-in visitor's decisions when submitted the way a browser submits it", async () => {
    const { db, draft, env, as } = await signedInWorld();
    const a = await as("a@example.test");
    expect(await (await a.post(`/approvals/${draft.draft_id}`, { decision: "approve" })).text()).toContain("approve recorded");

    const cookie = `clarity_session=${await token("session", "a@example.test")}`;
    const page = await handle(new Request("http://x/approvals", { headers: { cookie } }), env);
    const html = await page.text();
    const form = /<form method="(\w+)" action="([^"]+)">((?:(?!<\/form>).)*Reset my decisions(?:(?!<\/form>).)*)<\/form>/s.exec(html);
    expect(form).not.toBeNull();
    const [, method, action, inner] = form!;
    expect(inner).not.toMatch(/<input|<select|<textarea/);
    const target = new URL(action, "http://x/approvals");
    const origin = browserFormOrigin(page.headers.get("referrer-policy") ?? "strict-origin-when-cross-origin", "http://x", target);

    const reset = await handle(new Request(target, { method: method.toUpperCase(), headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" }, body: "" }), env);
    expect(reset.status).toBe(200);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE owner_email = ?").bind("a@example.test").first<{ n: number }>()).toEqual({ n: 0 });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM demo_resets WHERE owner_email = ?").bind("a@example.test").first<{ n: number }>()).toEqual({ n: 1 });
    expect(await a.get("/approvals")).toContain('<span class="num ">0</span><span class="cap">Decided</span>');
  });
});

describe("site header sign-in state", () => {
  it("links to sign-in on every page when signed out and names the visitor when signed in", async () => {
    const { env, as } = await signedInWorld();
    for (const path of ["/", "/how-to-read", "/runs", "/b/queue", "/live"]) {
      const signedOut = await (await handle(new Request(`http://x${path}`), env)).text();
      expect(signedOut).toContain(`<a class="account" href="/signin?return=${encodeURIComponent(path)}">Sign in</a>`);
    }
    const home = await (await as("a@example.test")).get("/");
    expect(home).toContain('Signed in as <code>a@example.test</code> · <a href="/signout">Sign out</a>');
    expect(home).not.toContain(">Sign in</a>");
    const visitor = await as("a@example.test");
    for (const path of ["/approvals", "/b/queue"]) expect((await visitor.get(path)).split("Signed in as").length - 1).toBe(1);
    expect(await visitor.get("/approvals")).toContain("Reset my decisions");
  });

  it("returns from the header sign-in link to the requested page, whatever hx-current-url claims", async () => {
    const { env } = await signedInWorld();
    const page = await (await handle(new Request("http://x/runs?x=1", { headers: { "hx-current-url": "http://x/signout" } }), env)).text();
    expect(page).toContain(`<a class="account" href="/signin?return=${encodeURIComponent("/runs?x=1")}">Sign in</a>`);
  });

  it("shows an email containing $ exactly as signed in", async () => {
    const { as } = await signedInWorld();
    const home = await (await as("a$&b$`c@example.test")).get("/");
    expect(home).toContain('Signed in as <code>a$&amp;b$`c@example.test</code> · <a href="/signout">Sign out</a>');
  });

  it("leaves the header without sign-in when sign-in is not declared", async () => {
    const page = await (await handle(new Request("http://x/"), { DB: freshDb() } as Env)).text();
    expect(page).not.toContain('class="account"');
  });
});

describe("local mode without sign-in", () => {
  it("lets a named local reviewer decide drafts and override decisions from the rendered forms", async () => {
    const db = freshDb();
    await runToBundle(BASELINE, ["deal:D-001"], [new D1Sink(db)]);
    const draft = (await db.prepare("SELECT draft_id FROM drafts LIMIT 1").first<{ draft_id: string }>())!;
    const env = { DB: db } as Env;
    const approvals = await (await handle(new Request("http://x/approvals"), env)).text();
    expect(approvals).toMatch(/<input name="reviewer"[^>]*required/);
    expect(approvals).not.toMatch(/value="approve" disabled/);
    expect(await (await handle(new Request("http://x/b/queue"), env)).text()).not.toContain("Sign in with your email");
    const posted = await (await handle(new Request(`http://x/approvals/${draft.draft_id}`, { method: "POST", body: new URLSearchParams({ decision: "approve", reviewer: "Local Reviewer" }) }), env)).text();
    expect(posted).toContain("approve recorded");
  });
});

describe("per-visitor approval order", () => {
  it("moves a visitor's decided draft below their pending drafts", async () => {
    const db = freshDb();
    await runToBundle(BASELINE, world.deals().map((d) => `deal:${d.deal_id}`), [new D1Sink(db)]);
    const { results } = await db.prepare("SELECT draft_id FROM drafts ORDER BY ts").all<{ draft_id: string }>();
    expect(results.length).toBeGreaterThan(1);
    const first = results[0].draft_id;
    const env = { DB: db, DEMO_MODE: "1", SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret } as Env;
    const cookie = `clarity_session=${await token("session", "a@example.test")}`;
    await handle(new Request(`http://x/approvals/${first}`, { method: "POST", headers: { cookie, origin: "http://x" }, body: new URLSearchParams({ decision: "approve" }) }), env);
    const page = await (await handle(new Request("http://x/approvals", { headers: { cookie } }), env)).text();
    const order = [...page.matchAll(/id="draft-([\w-]+)"/g)].map((m) => m[1]);
    expect(order.at(-1)).toBe(first);
  });
});

describe("signed sign-in handoff", () => {
  const env = () => ({ DB: freshDb(), DEMO_MODE: "1", SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret } as Env);
  const callback = (e: Env, pass: string, returnPath = "/approvals") => handle(new Request(`http://x/auth/callback?pass=${encodeURIComponent(pass)}&return=${encodeURIComponent(returnPath)}`), e);

  it("issues a session once per pass and keeps the return on this origin", async () => {
    const e = env();
    const pass = await token("pass", "reviewer@example.test");
    const first = await callback(e, pass, "/b/queue?run=r1");
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("/b/queue?run=r1");
    expect(first.headers.get("set-cookie")).toMatch(/^clarity_session=[^;]+; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$/);
    expect((await callback(e, pass)).status).toBe(401);
    for (const offsite of ["//evil.example", "/\\evil.example", "/\t/evil.example", "https://evil.example/"]) {
      expect((await callback(e, await token("pass", "reviewer@example.test"), offsite)).status).toBe(401);
    }
    const signin = await handle(new Request(`http://x/signin?return=${encodeURIComponent("/\\evil.example")}`), e);
    expect(new URL(signin.headers.get("location")!).searchParams.get("return")).toBe("/approvals");
    const fromQueue = await handle(new Request(`http://x/signin?return=${encodeURIComponent("/b/queue?run=r1")}`), e);
    expect(new URL(fromQueue.headers.get("location")!).searchParams.get("return")).toBe("/b/queue?run=r1");
  });

  it("does not accept a session as a pass, a pass as a session, or a long-lived pass", async () => {
    const e = env();
    expect((await callback(e, await token("session", "reviewer@example.test"))).status).toBe(401);
    expect((await callback(e, await token("pass", "reviewer@example.test", 60 * 60_000))).status).toBe(401);
    const asCookie = await handle(new Request("http://x/approvals/any", { method: "POST", headers: { cookie: `clarity_session=${await token("pass", "reviewer@example.test")}` }, body: new URLSearchParams({ decision: "approve" }) }), e);
    expect(asCookie.status).toBe(401);
  });

  it("refuses a live run without a session and links to sign-in", async () => {
    const response = await handle(new Request("http://x/live/run", { method: "POST" }), env());
    expect(response.status).toBe(401);
    expect(await response.text()).toContain(`href="/signin?return=%2Flive"`);
  });

  it("disables the live-run form until the visitor signs in", async () => {
    const page = await (await handle(new Request("http://x/live"), { ...env(), LIVE_RUNS: "on", DEMO_PASSCODE: "pass phrase", TURNSTILE_SECRET: "s", TURNSTILE_SITE_KEY: "k", ANTHROPIC_API_KEY: "sk-test" })).text();
    expect(page).toContain("Sign in with your email to start a live run");
    expect(page).toContain("A live run needs sign-in and the demo passcode.");
    expect(page).toMatch(/<li><b>Sign in with your email \(Cloudflare Access one-time code\)<\/b>/);
    expect(page).toContain('href="/signin?return=%2Flive"');
    expect(page).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  });
});

describe("self-hosted htmx", () => {
  it("serves the published htmx 2.0.4 build from the page's own origin", async () => {
    const e = { DB: freshDb() } as Env;
    const page = await (await handle(new Request("http://x/approvals"), e)).text();
    const src = /<script src="([^"]+htmx[^"]*)"/.exec(page)?.[1];
    expect(src && new URL(src, "http://x").origin).toBe("http://x");
    const script = await handle(new Request(new URL(src!, "http://x")), e);
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    // Published SRI for https://unpkg.com/htmx.org@2.0.4/dist/htmx.min.js (htmx docs / npm tarball).
    expect(`sha384-${createHash("sha384").update(Buffer.from(await script.arrayBuffer())).digest("base64")}`).toBe("sha384-HGfztofotfshcF7+8n44JQL2oJmowVChPTg48S+jvZoztPfvwD79OC/LTtG6dMp+");
  });
});
