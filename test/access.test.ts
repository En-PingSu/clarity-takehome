import { describe, expect, it } from "vitest";
import { accessIdentity } from "../src/worker/access.js";
import { decideDraft } from "../src/obs/approvals.js";
import { approvalsPage } from "../src/worker/pages.js";
import { handle, type Env } from "../src/worker/index.js";
import { randomNonce, signIdentity, verifyIdentity } from "../src/worker/auth.js";
import { freshDb, runToBundle, world } from "./helpers.js";
import { BASELINE } from "../src/baseline/rules.js";
import { D1Sink } from "../src/obs/recorder.js";

const b64 = (value: Uint8Array | string) => btoa(typeof value === "string" ? value : String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function assertion(overrides: Record<string, unknown> = {}, corrupt = false) {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const publicKey = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "test-key", alg: "RS256" };
  const header = b64(JSON.stringify({ alg: "RS256", kid: "test-key", typ: "JWT" }));
  const payload = b64(JSON.stringify({ iss: "https://team.cloudflareaccess.com", aud: ["audience"], email: "reviewer@example.test", exp: Math.floor(Date.now() / 1000) + 60, ...overrides }));
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${header}.${payload}`)));
  if (corrupt) signature[0] ^= 1;
  return { token: `${header}.${payload}.${b64(signature)}`, publicKey };
}

describe("Cloudflare Access assertions", () => {
  it("accepts a valid RS256 assertion and refuses wrong audience, expiry, and bad signatures", async () => {
    const good = await assertion();
    const verify = async (token: string, key = good.publicKey) => accessIdentity(new Request("http://x", { headers: { "cf-access-jwt-assertion": token } }), { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "audience" }, { fetch: (async () => Response.json({ keys: [key] })) as typeof fetch });
    await expect(verify(good.token)).resolves.toEqual({ state: "authenticated", identity: { email: "reviewer@example.test" } });
    await expect(verify((await assertion({ aud: ["other"] })).token)).resolves.toMatchObject({ state: "unauthenticated" });
    await expect(verify((await assertion({ exp: Math.floor(Date.now() / 1000) - 1 })).token)).resolves.toMatchObject({ state: "unauthenticated" });
    await expect(verify(good.token.slice(0, -1) + (good.token.endsWith("a") ? "b" : "a"))).resolves.toMatchObject({ state: "unauthenticated" });
  });
});

describe("demo decision isolation", () => {
  it("fails closed with placeholders, returns security headers, and keeps each scoped decision private", async () => {
    const db = freshDb();
    await runToBundle(BASELINE, ["deal:D-001"], [new D1Sink(db)]);
    const draft = (await db.prepare("SELECT draft_id FROM drafts LIMIT 1").first<{ draft_id: string }>())!;
    const blockedEnv = { DB: db, DEMO_MODE: "1", SIGNIN_URL: "FILL-IN-signin", SIGNIN_SECRET: "FILL-IN-secret" } as Env;
    const blocked = await handle(new Request(`http://x/approvals/${draft.draft_id}`, { method: "POST", body: new URLSearchParams({ decision: "approve" }) }), blockedEnv);
    expect(blocked.status).toBe(503);
    const page = await handle(new Request("http://x/approvals"), blockedEnv);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    await decideDraft(db, draft.draft_id, "a@example.test", { decision: "approve" }, new Date(), { ownerEmail: "a@example.test" });
    const a = await approvalsPage(db, { email: "a@example.test", signIn: false });
    const b = await approvalsPage(db, { email: "b@example.test", signIn: false });
    expect(a).toContain("Approved / sent");
    expect(b).toContain("Awaiting approval");
    await db.batch([db.prepare("DELETE FROM outbox WHERE owner_email = ?").bind("a@example.test"), db.prepare("DELETE FROM approvals WHERE owner_email = ?").bind("a@example.test")]);
    expect(await approvalsPage(db, { email: "a@example.test", signIn: false })).toContain("Awaiting approval");
  });
});

describe("signed sign-in handoff", () => {
  it("rejects a tampered session and a reused handoff nonce", async () => {
    const secret = "a-long-test-secret-that-is-not-a-real-production-secret";
    const now = Date.now();
    const pass = await signIdentity({ email: "reviewer@example.test", issued: now, exp: now + 60_000, nonce: randomNonce() }, secret);
    expect(await verifyIdentity(`${pass}x`, secret)).toBeNull();
    const db = freshDb();
    const env = { DB: db, DEMO_MODE: "1", SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret } as Env;
    const callback = (token: string, returnPath = "/approvals") => handle(new Request(`http://x/auth/callback?pass=${encodeURIComponent(token)}&return=${encodeURIComponent(returnPath)}`), env);
    expect((await callback(pass)).status).toBe(302);
    expect((await callback(pass)).status).toBe(401);
    const next = await signIdentity({ email: "reviewer@example.test", issued: now, exp: now + 60_000, nonce: randomNonce() }, secret);
    expect((await callback(next, "//evil.example.test")).status).toBe(401);
  });
});
