/**
 * Preload for running a paid script in a test (test/paid-scripts.test.ts) with no model, network or
 * local server: `wrangler` resolves to fake-wrangler.ts (a node:sqlite ledger at FAKE_LEDGER_DB), and
 * the Anthropic SDK's fetch answers every Messages request with FAKE_ANTHROPIC ("502": a bad gateway
 * with no Anthropic error type, which may have been billed; "502-first-slow": the same, but every
 * reply after the first is held for 2 s, so a later call is still in flight when the first fails). Each request is logged to
 * FAKE_ANTHROPIC_LOG. Any other fetch fails.
 */
import { appendFileSync } from "node:fs";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);

let sent = 0;
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/\/v1\/messages(\?|$)/.test(url)) throw new Error(`unexpected fetch in a paid-script test: ${url}`);
  if (process.env.FAKE_ANTHROPIC_LOG) appendFileSync(process.env.FAKE_ANTHROPIC_LOG, `${url}\n`);
  if (process.env.FAKE_ANTHROPIC === "502") return new Response("bad gateway", { status: 502 });
  if (process.env.FAKE_ANTHROPIC === "502-first-slow") {
    if (sent++ > 0) await new Promise((r) => setTimeout(r, 2_000));
    return new Response("bad gateway", { status: 502 });
  }
  throw new Error(`FAKE_ANTHROPIC=${process.env.FAKE_ANTHROPIC} is not a known reply`);
};
