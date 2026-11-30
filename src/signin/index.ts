import { accessIdentity } from "../worker/access.js";
import { configuredSecret, randomNonce, signIdentity } from "../worker/auth.js";

interface Env { ACCESS_AUD?: string; SIGNIN_SECRET?: string }
const MAIN_ORIGIN = "https://clarity-takehome-demo.enpingsu555.workers.dev";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!configuredSecret(env.SIGNIN_SECRET) || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith("FILL-IN")) return new Response("Sign-in not configured yet", { status: 503 });
    const access = await accessIdentity(request, { ACCESS_TEAM_DOMAIN: "shy-hill-62fc.cloudflareaccess.com", ACCESS_AUD: env.ACCESS_AUD });
    if (access.state !== "authenticated") return new Response("Access sign-in required", { status: 401 });
    const url = new URL(request.url);
    const requested = url.searchParams.get("return") ?? "/";
    if (!requested.startsWith("/") || requested.startsWith("//") || requested.includes("\0")) return new Response("Invalid return path", { status: 400 });
    const now = Date.now();
    const pass = await signIdentity({ email: access.identity.email, issued: now, exp: now + 2 * 60_000, nonce: randomNonce() }, env.SIGNIN_SECRET!);
    const callback = new URL("/auth/callback", MAIN_ORIGIN);
    callback.searchParams.set("pass", pass);
    callback.searchParams.set("return", requested);
    return Response.redirect(callback, 302);
  },
};
