import { accessIdentity } from "../worker/access.js";
import { configuredSecret, randomNonce, safeReturnPath, signIdentity } from "../worker/auth.js";

interface Env { ACCESS_AUD?: string; SIGNIN_SECRET?: string; MAIN_ORIGIN?: string }
/** The main Worker this sign-in Worker hands passes to: the demo unless MAIN_ORIGIN names another (the preview's). */
const DEMO_ORIGIN = "https://clarity-takehome-demo.enpingsu555.workers.dev";

/** MAIN_ORIGIN, if set, must be a bare https origin; anything else is null, and sign-in refuses (503). */
export function mainOrigin(env: Env): string | null {
  const v = env.MAIN_ORIGIN?.trim();
  if (v === undefined || v === "") return DEMO_ORIGIN;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.origin === v.replace(/\/$/, "") ? u.origin : null;
  } catch {
    return null;
  }
}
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
      const MAIN_ORIGIN = mainOrigin(env);
      if (!MAIN_ORIGIN || !configuredSecret(env.SIGNIN_SECRET) || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith("FILL-IN")) return response("Sign-in not configured yet", { status: 503 });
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
