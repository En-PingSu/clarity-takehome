import { accessIdentity } from "../worker/access.js";
import { configuredSecret, randomNonce, safeReturnPath, signIdentity } from "../worker/auth.js";

interface Env { ACCESS_AUD?: string; SIGNIN_SECRET?: string }
const MAIN_ORIGIN = "https://clarity-takehome-demo.enpingsu555.workers.dev";
const securityHeaders = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "geolocation=(), microphone=(), camera=()",
  "cache-control": "private, no-store",
};
const response = (body: BodyInit | null, init: ResponseInit = {}) => new Response(body, {
  ...init,
  headers: { ...securityHeaders, ...init.headers },
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      if (!configuredSecret(env.SIGNIN_SECRET) || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith("FILL-IN")) return response("Sign-in not configured yet", { status: 503 });
      const access = await accessIdentity(request, { ACCESS_TEAM_DOMAIN: "shy-hill-62fc.cloudflareaccess.com", ACCESS_AUD: env.ACCESS_AUD });
      if (access.state !== "authenticated") return response("Access sign-in required", { status: 401 });
      const url = new URL(request.url);
      const requested = safeReturnPath(url.searchParams.get("return") ?? "/", MAIN_ORIGIN);
      if (!requested) return response("Invalid return path", { status: 400 });
      const now = Date.now();
      const pass = await signIdentity({ typ: "pass", email: access.identity.email, issued: now, exp: now + 2 * 60_000, nonce: randomNonce() }, env.SIGNIN_SECRET!);
      const callback = new URL("/auth/callback", MAIN_ORIGIN);
      callback.searchParams.set("pass", pass);
      callback.searchParams.set("return", requested);
      return response(null, { status: 302, headers: { location: callback.toString() } });
    } catch {
      return response("Sign-in could not be completed", { status: 500 });
    }
  },
};
