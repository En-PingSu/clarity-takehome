/** Shared HMAC-signed handoff/session tokens for the main and sign-in Workers. */
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), (c) => c.charCodeAt(0));

export type TokenType = "pass" | "session";
export interface SignedIdentity { typ: TokenType; email: string; issued: number; exp: number; nonce: string }
const MAX_LIFETIME_MS: Record<TokenType, number> = { pass: 2 * 60_000, session: 12 * 60 * 60_000 };
export const configuredSecret = (secret?: string) => Boolean(secret && secret.length >= 24 && !secret.startsWith("FILL-IN"));

async function mac(data: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function signIdentity(value: SignedIdentity, secret: string): Promise<string> {
  const body = b64(enc.encode(JSON.stringify(value)));
  return `${body}.${b64(await mac(body, secret))}`;
}

export async function verifyIdentity(token: string, secret: string, typ: TokenType, now = Date.now()): Promise<SignedIdentity | null> {
  try {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra || token.length > 4096) return null;
    const expected = await mac(body, secret);
    const got = unb64(signature);
    if (got.length !== expected.length) return null;
    let diff = 0; for (let i = 0; i < got.length; i++) diff |= got[i] ^ expected[i];
    if (diff) return null;
    const value = JSON.parse(dec.decode(unb64(body))) as SignedIdentity;
    if (value.typ !== typ || !Number.isFinite(value.exp - value.issued) || value.exp - value.issued > MAX_LIFETIME_MS[typ] || !value.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) || !Number.isFinite(value.issued) || !Number.isFinite(value.exp) || value.exp <= now || value.issued > now + 30_000 || !/^[a-zA-Z0-9_-]{12,128}$/.test(value.nonce)) return null;
    return value;
  } catch { return null; }
}

/** A same-origin path and query for `value`, or null when it would leave `origin`. */
export function safeReturnPath(value: string, origin: string): string | null {
  try {
    const target = new URL(value, origin);
    return target.origin === origin ? `${target.pathname}${target.search}` : null;
  } catch { return null; }
}

export const cookieValue = (request: Request, name: string) => (request.headers.get("cookie") ?? "").split(/;\s*/).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
export const randomNonce = () => b64(crypto.getRandomValues(new Uint8Array(24)));
