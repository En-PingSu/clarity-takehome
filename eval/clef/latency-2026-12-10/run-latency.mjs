// Clef latency and cost measurement on the visible-test requests built by prepare.mjs.
// Each pass starts a fresh `wrangler dev --remote` session (a new preview isolate on Cloudflare),
// after an idle gap for passes 2+, then sends every request once, one at a time, in a seeded shuffle.
// The first call of each pass is the "cold" call; every later call is "warm".
// Usage: node run-latency.mjs [--passes 3] [--gap-seconds 300] [--port 8792] [--cap-usd 1.8] [--out results.jsonl]
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const passes = Number(arg("passes", 3));
const gapSeconds = Number(arg("gap-seconds", 300));
const port = Number(arg("port", 8792));
const capUsd = Number(arg("cap-usd", 1.8));
const out = arg("out", join(here, "results.jsonl"));
const mockUrl = arg("mock-url", null); // test only: skip wrangler and post to this URL
const target = mockUrl ?? `http://127.0.0.1:${port}`;
const PRICE_PER_M_INPUT = 0.24; // developers.cloudflare.com/workers-ai/models/clef, checked 2026-12-09
const prepared = JSON.parse(readFileSync(join(here, "requests.json"), "utf8"));
if (existsSync(out)) throw new Error(`${out} exists; move it aside or pass --out`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const shuffle = (xs, seed) => { const r = rng(seed); const a = [...xs]; for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const startDev = () => new Promise((resolve, reject) => {
  const child = spawn("npx", ["wrangler", "dev", "--remote", "--config", join(here, "wrangler.toml"), "--port", String(port), "--ip", "127.0.0.1"], { cwd: here, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  let log = "";
  const timer = setTimeout(() => { child.kill(); reject(new Error(`wrangler dev not ready after 120s:\n${log.slice(-2000)}`)); }, 120000);
  const onData = (d) => { log += d; if (/Ready on/i.test(log)) { clearTimeout(timer); resolve(child); } };
  child.stdout.on("data", onData); child.stderr.on("data", onData);
  child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`wrangler dev exited ${code}:\n${log.slice(-2000)}`)); });
});
const stopDev = async (child) => { if (mockUrl) return; child.removeAllListeners("exit"); child.kill("SIGINT"); await sleep(3000); if (child.exitCode === null) child.kill("SIGKILL"); };

let spentTokens = 0;
const tokensSeen = new Map();
for (let pass = 1; pass <= passes; pass += 1) {
  if (pass > 1) { console.log(`idle ${gapSeconds}s before pass ${pass}`); await sleep(gapSeconds * 1000); }
  const dev = mockUrl ? { kill() {}, removeAllListeners() {}, exitCode: 0 } : await startDev();
  console.log(`pass ${pass}: wrangler dev ready on ${port}`);
  const shuffled = shuffle(prepared.requests, 1000 + pass);
  // Lead each pass with a frozen-design call so cold calls compare like for like.
  const lead = shuffled.findIndex((r) => r.kind === "frozen");
  const order = [shuffled[lead], ...shuffled.filter((_, i) => i !== lead)];
  try {
    for (let i = 0; i < order.length; i += 1) {
      const req = order[i];
      const key = `${req.kind}/${req.deal_id}/${req.message_id ?? ""}`;
      const nextEstimate = tokensSeen.get(key) ?? 9000;
      if ((spentTokens + nextEstimate) * PRICE_PER_M_INPUT / 1e6 > capUsd) { console.log(`spend cap $${capUsd} reached; stopping`); await stopDev(dev); process.exit(2); }
      const started = performance.now();
      const startedAt = new Date().toISOString();
      let status = 0; let json = null; let error = null;
      try {
        const res = await fetch(target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req.body) });
        status = res.status; json = await res.json();
      } catch (e) { error = String(e?.message ?? e); }
      const clientMs = Math.round(performance.now() - started);
      const tokens = Number(json?.answer?.usage?.input_tokens ?? 0);
      spentTokens += tokens; if (tokens) tokensSeen.set(key, tokens);
      const row = { pass, seq: i, temperature: i === 0 ? "cold" : "warm", kind: req.kind, deal_id: req.deal_id, message_id: req.message_id, questions: Object.keys(req.body.questions).length, started_at: startedAt, status, ok: Boolean(json?.ok), ai_ms: json?.ai_ms ?? null, client_ms: clientMs, colo: json?.colo ?? null, input_tokens: tokens, answers: json?.answer?.answers ?? null, error: error ?? json?.error ?? null };
      appendFileSync(out, JSON.stringify(row) + "\n");
      console.log(`p${pass} ${i + 1}/${order.length} ${key} ${status} ai=${row.ai_ms}ms client=${clientMs}ms tokens=${tokens} spent=$${(spentTokens * PRICE_PER_M_INPUT / 1e6).toFixed(4)}`);
    }
  } finally { await stopDev(dev); }
}
console.log(`done: ${spentTokens} input tokens, $${(spentTokens * PRICE_PER_M_INPUT / 1e6).toFixed(4)}`);
