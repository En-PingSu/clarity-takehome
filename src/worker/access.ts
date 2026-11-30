/** Minimal Cloudflare Access JWT validation using Workers WebCrypto (no JWT dependency). */
export interface AccessEnv { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }
export interface AccessIdentity { email: string }
export type AccessResult =
  | { state: "authenticated"; identity: AccessIdentity }
  | { state: "unconfigured" }
  | { state: "unauthenticated"; reason: string };

type AccessJwk = JsonWebKey & { kid?: string };
type JwkSet = { keys?: AccessJwk[] };
const keyCache = new Map<string, { until: number; keys: AccessJwk[] }>();
const encoder = new TextEncoder();

function configured(env: AccessEnv): { issuer: string; aud: string } | null {
  const team = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.ACCESS_AUD?.trim();
  if (!team || !aud || team.startsWith("FILL-IN") || aud.startsWith("FILL-IN")) return null;
  const host = team.replace(/^https:\/\//, "").replace(/\/$/, "");
  if (!/^[a-z0-9.-]+$/i.test(host)) return null;
  return { issuer: `https://${host}`, aud };
}

function tokenFrom(req: Request): string | null {
  const header = req.headers.get("cf-access-jwt-assertion");
  if (header) return header;
  const cookie = req.headers.get("cookie") ?? "";
  return cookie.split(/;\s*/).find((x) => x.startsWith("CF_Authorization="))?.slice("CF_Authorization=".length) ?? null;
}

function decode(part: string): Uint8Array {
  const value = part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - part.length % 4) % 4);
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

function json<T>(part: string): T {
  return JSON.parse(new TextDecoder().decode(decode(part))) as T;
}

async function keys(issuer: string, f: typeof fetch, now: number): Promise<AccessJwk[]> {
  const cached = keyCache.get(issuer);
  if (cached && cached.until > now) return cached.keys;
  const response = await f(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("Access signing keys unavailable");
  const body = await response.json() as JwkSet;
  const found = (body.keys ?? []).filter((key) => key.kty === "RSA" && key.alg === "RS256" && key.kid);
  if (!found.length) throw new Error("Access signing keys unavailable");
  keyCache.set(issuer, { keys: found, until: now + 60 * 60 * 1000 });
  return found;
}

/** Verify the Access assertion's signature, issuer, audience and time claims. */
export async function accessIdentity(req: Request, env: AccessEnv, opts: { fetch?: typeof fetch; now?: number } = {}): Promise<AccessResult> {
  const config = configured(env);
  if (!config) return { state: "unconfigured" };
  const token = tokenFrom(req);
  if (!token || token.length > 12_000) return { state: "unauthenticated", reason: "Sign in with your email to continue." };
  try {
    const [h, p, s, extra] = token.split(".");
    if (!h || !p || !s || extra) throw new Error("Invalid Access assertion.");
    const header = json<{ alg?: string; kid?: string }>(h);
    const claims = json<{ aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string }>(p);
    if (header.alg !== "RS256" || !header.kid) throw new Error("Invalid Access assertion.");
    const now = opts.now ?? Date.now();
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== config.issuer || !aud.includes(config.aud) || !Number.isFinite(claims.exp) || (claims.exp! * 1000) <= now || (claims.nbf ?? 0) * 1000 > now + 30_000) throw new Error("Expired or wrong Access assertion.");
    const email = claims.email?.trim().toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Access assertion has no valid email.");
    const jwk = (await keys(config.issuer, opts.fetch ?? fetch, now)).find((key) => key.kid === header.kid);
    if (!jwk) throw new Error("Unknown Access signing key.");
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const signature = decode(s);
    const signed = encoder.encode(`${h}.${p}`);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature.buffer as ArrayBuffer, signed.buffer as ArrayBuffer))) throw new Error("Invalid Access signature.");
    return { state: "authenticated", identity: { email } };
  } catch (error) {
    return { state: "unauthenticated", reason: error instanceof Error ? error.message : "Invalid Access assertion." };
  }
}

export function accessUi(access: AccessResult): { email?: string; disabledNote?: string; signIn: boolean } {
  if (access.state === "authenticated") return { email: access.identity.email, signIn: false };
  if (access.state === "unconfigured") return { disabledNote: "Reviewer sign-in is not configured for this deployment.", signIn: false };
  return { disabledNote: "Sign in with your email to approve or reject.", signIn: true };
}

export async function requestKey(req: Request): Promise<string> {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(ip)));
  return [...bytes].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
