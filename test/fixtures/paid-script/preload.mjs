/**
 * Preload for running a paid script in a test (test/paid-scripts.test.ts) with no model, network or
 * local server: `wrangler` resolves to fake-wrangler.ts (a node:sqlite ledger at FAKE_LEDGER_DB), and
 * the Anthropic SDK's fetch answers every Messages request with FAKE_ANTHROPIC ("502": a bad gateway
 * with no Anthropic error type, which may have been billed; "502-first-slow": the same, but every
 * reply after the first is held for 2 s, so a later call is still in flight when the first fails; "script": the
 * replies in the JSON array at FAKE_ANTHROPIC_SCRIPT, one per request, in order: a message, or an error reply
 * when the entry has a status). Each request is logged to
 * FAKE_ANTHROPIC_LOG, and its body to FAKE_ANTHROPIC_BODIES (one JSON line each) when that is set. Any other fetch fails.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);

let sent = 0;
let scripted = 0;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/\/v1\/messages(\?|$)/.test(url)) throw new Error(`unexpected fetch in a paid-script test: ${url}`);
  if (process.env.FAKE_ANTHROPIC_LOG) appendFileSync(process.env.FAKE_ANTHROPIC_LOG, `${url}\n`);
  if (process.env.FAKE_ANTHROPIC_BODIES) appendFileSync(process.env.FAKE_ANTHROPIC_BODIES, `${typeof init?.body === "string" ? init.body : JSON.stringify(null)}\n`);
  if (process.env.FAKE_ANTHROPIC === "script") {
    const replies = JSON.parse(readFileSync(process.env.FAKE_ANTHROPIC_SCRIPT, "utf8"));
    const reply = replies[scripted++];
    if (!reply) throw new Error(`FAKE_ANTHROPIC_SCRIPT has no reply ${scripted}`);
    // An entry with a status is an error reply: with `error`, the provider's own error body (for example a 429
    // rate_limit_error, refused before inference); without, a gateway's bare reply (a 502, which may have been billed).
    if (reply.status) return reply.error
      ? new Response(JSON.stringify({ type: "error", error: reply.error }), { status: reply.status, headers: { "content-type": "application/json" } })
      : new Response("bad gateway", { status: reply.status });
    const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    return new Response(JSON.stringify({ id: `msg_fake_${scripted}`, type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_sequence: null, stop_reason: "tool_use", usage, ...reply }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (process.env.FAKE_ANTHROPIC === "502") return new Response("bad gateway", { status: 502 });
  if (process.env.FAKE_ANTHROPIC === "502-first-slow") {
    if (sent++ > 0) await new Promise((r) => setTimeout(r, 2_000));
    return new Response("bad gateway", { status: 502 });
  }
  throw new Error(`FAKE_ANTHROPIC=${process.env.FAKE_ANTHROPIC} is not a known reply`);
};
