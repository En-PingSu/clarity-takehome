/**
 * Error text recorded from a provider or a tool, made safe for a public page. A model provider's exception
 * can quote a request id, an API key prefix, an email address or a URL with a query string; the pages show
 * what kind of failure it was, never those values. The recorded row keeps the original for the author.
 */
const RULES: [RegExp, string][] = [
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{6,}/g, "[key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [token]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, "$1?[query]"],
  [/\b(?:req|request|msg|trace)[_-]?(?:id)?[:=\s_-]*[A-Za-z0-9]{12,}\b/gi, "[request id]"],
  [/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "[redacted]"],
];

export const REDACTED_ERROR_MAX = 300;

/** `text` with keys, tokens, email addresses, query strings and long opaque ids replaced, cut to REDACTED_ERROR_MAX characters. */
export function redactError(text: unknown): string {
  let s = String(text ?? "");
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s.length > REDACTED_ERROR_MAX ? `${s.slice(0, REDACTED_ERROR_MAX - 1)}…` : s;
}
