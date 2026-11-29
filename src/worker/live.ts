/**
 * Demo mode for the deployed Worker (`wrangler.toml` [env.demo], runbook in docs/deploy.md).
 *
 * Replay is the default: the pages read the recorded runs seeded into D1
 * (scripts/demo-seed.ts) and nothing here builds a model client. A visitor sees the
 * queue, the monitors and the traces with zero model calls.
 *
 * A live run is one prototype over one deal, started from POST /live/run. The gate runs
 * in this order and stops at the first refusal:
 *   1. live runs are switched on (LIVE_RUNS = "on"), every secret is present
 *      (DEMO_PASSCODE, TURNSTILE_SECRET, ANTHROPIC_API_KEY), TURNSTILE_SITE_KEY is set
 *      and the caps parse; anything else is "off" (503), so a missing secret fails closed;
 *   2. today's failed attempts are under LIVE_AUTH_FAIL_LIMIT (429);
 *   3. the Turnstile token is verified server side with TURNSTILE_SECRET (403);
 *   4. the passcode matches DEMO_PASSCODE, compared in constant time (403);
 *   5. the deal is one of the bundled world's deals and the prototype is one of
 *      LIVE_PROTOTYPES (400); for B, live B is on (LIVE_B_ENABLED, 403) and the seeded
 *      D1 clause index is present (503);
 *   6. this month's live spend plus this run's cap stays within MONTHLY_SPEND_CAP_USD (429);
 *   7. one unit of today's live-run counter is taken, within DAILY_LIVE_RUN_LIMIT (429).
 * Only then is a model client built from ANTHROPIC_API_KEY, and the run's own cap is
 * RUN_SPEND_CAP_USD (or the prototype's, if lower). Only a wrong passcode after a valid
 * Turnstile token (step 4) counts toward step 2's limit, so failing Turnstile cannot lock
 * the gate. Drafts the run proposes go to the approval queue like any
 * other; the outbox stays a mock.
 *
 * The live prototype is B by default (LIVE_PROTOTYPE = "proto-b" sets the form's default); a
 * visitor who passes the gate can also pick A (proto-a, proto-a-haiku) on the form.
 * LIVE_B_ENABLED = "false" switches live B off: the form drops proto-b and defaults to
 * proto-a, and a posted proto-b is refused (403) in step 5, before the spend and daily
 * checks; A stays on. Unset or any other value leaves B on. B runs here over the Worker's D1
 * binding: live-b.ts opens B's clause index on D1 (loaded by the seed) instead of the
 * in-memory node:sqlite that Node runs use. That adapter came after the freeze; the parity
 * check is in docs/deploy.md.
 */
import Anthropic from "@anthropic-ai/sdk";
import { tryConsumeDaily, dailyCount, utcDay } from "../obs/budget.js";
import type { Db } from "../obs/db.js";
import type { MessagesClient } from "../obs/model.js";
import { D1Sink, Recorder } from "../obs/recorder.js";
import { runPrototype, type Prototype } from "../harness/harness.js";
import { PROTO_A, PROTO_A_HAIKU } from "../prototypes/proto-a/agent.js";
import { bIndexSeeded, liveB } from "./live-b.js";
import { esc } from "../scorer/html.js";
import { bundledWorld } from "../world/bundled.js";
import { layout } from "./pages.js";

export interface DemoEnv {
  DEMO_MODE?: string;
  LIVE_RUNS?: string;
  LIVE_PROTOTYPE?: string;
  LIVE_B_ENABLED?: string;
  DEMO_PASSCODE?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  DAILY_LIVE_RUN_LIMIT?: string;
  MONTHLY_SPEND_CAP_USD?: string;
  RUN_SPEND_CAP_USD?: string;
  LIVE_AUTH_FAIL_LIMIT?: string;
  DAILY_DEMO_WRITE_LIMIT?: string;
  GIT_SHA?: string;
}

/** What the gate reaches outside the Worker, so tests can count every call. */
export interface LiveDeps {
  fetch: typeof fetch;
  modelClient: (apiKey: string) => MessagesClient;
}

export const defaultLiveDeps = (): LiveDeps => ({
  fetch: (input, init) => fetch(input, init),
  modelClient: (apiKey) => new Anthropic({ apiKey }),
});

export const LIVE_B_ID = "proto-b";
/** Prototypes a live run may use, each built over this request's D1 binding. B is the default. */
export const LIVE_PROTOTYPES: Record<string, (db: Db) => Prototype> = { [LIVE_B_ID]: liveB, [PROTO_A.id]: () => PROTO_A, [PROTO_A_HAIKU.id]: () => PROTO_A_HAIKU };
export const DEFAULT_LIVE_PROTOTYPE = LIVE_B_ID;
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ACTION = "live-run";
export const LIVE_COUNTER = "live_runs"; // the monitor's "Live runs today" tile reads this counter
export const AUTH_FAIL_COUNTER = "live_auth_fail";
export const DEMO_WRITE_COUNTER = "demo_writes";

export const isDemo = (env: DemoEnv) => env.DEMO_MODE === "1";

/** The run the demo's /b/queue and /b show without ?run=: B b-v4 (the submission), visible-test repeat 1. */
export const DEMO_B_RUN_ID = "run-20261129T020312-d5400a";

function positive(v: string | undefined, fallback: number): number | null {
  const n = v === undefined || v.trim() === "" ? fallback : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface LiveConfig {
  on: boolean;
  /** Why live runs are off, when they are. Names settings, never values. */
  off_reason: string | null;
  /** The default live prototype's id (LIVE_PROTOTYPE; proto-a when it names B and live B is off). */
  prototype: string | null;
  /** Whether live B runs are allowed (LIVE_B_ENABLED is not "false"). */
  b_enabled: boolean;
  daily_limit: number;
  monthly_cap_usd: number;
  run_cap_usd: number;
  auth_fail_limit: number;
}

export function liveConfig(env: DemoEnv): LiveConfig {
  const daily = positive(env.DAILY_LIVE_RUN_LIMIT, 20);
  const monthly = positive(env.MONTHLY_SPEND_CAP_USD, 25);
  const run = positive(env.RUN_SPEND_CAP_USD, 0.5);
  const fails = positive(env.LIVE_AUTH_FAIL_LIMIT, 30);
  const b_enabled = env.LIVE_B_ENABLED !== "false";
  const wanted = env.LIVE_PROTOTYPE?.trim() || DEFAULT_LIVE_PROTOTYPE;
  const prototype = !Object.hasOwn(LIVE_PROTOTYPES, wanted) ? null : wanted === LIVE_B_ID && !b_enabled ? PROTO_A.id : wanted;
  const missing = (["DEMO_PASSCODE", "TURNSTILE_SECRET", "TURNSTILE_SITE_KEY", "ANTHROPIC_API_KEY"] as const).filter((k) => !env[k] || env[k]!.startsWith("FILL-IN"));
  let off: string | null = null;
  if (env.LIVE_RUNS !== "on") off = "LIVE_RUNS is not \"on\"";
  else if (missing.length) off = `not set: ${missing.join(", ")}`;
  else if (daily === null || monthly === null || run === null || fails === null) off = "a cap (DAILY_LIVE_RUN_LIMIT, MONTHLY_SPEND_CAP_USD, RUN_SPEND_CAP_USD, LIVE_AUTH_FAIL_LIMIT) is not a number above 0";
  else if (!prototype) off = `LIVE_PROTOTYPE must be one of ${Object.keys(LIVE_PROTOTYPES).join(", ")}`;
  return { on: off === null, off_reason: off, prototype, b_enabled, daily_limit: daily ?? 0, monthly_cap_usd: monthly ?? 0, run_cap_usd: run ?? 0, auth_fail_limit: fails ?? 0 };
}

/** Constant-time comparison: both sides are hashed to 32 bytes first, so neither length nor content leaks through timing. */
export async function passcodeMatches(given: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0 && expected.length > 0;
}

/** Server-side Turnstile check (siteverify). Any error, timeout or unexpected action is a refusal. */
export async function verifyTurnstile(f: typeof fetch, secret: string, token: string, remoteip: string | null): Promise<{ ok: boolean; codes: string[] }> {
  if (!token || token.length > 2048) return { ok: false, codes: ["missing-or-oversized-token"] };
  const body = new FormData();
  body.set("secret", secret);
  body.set("response", token);
  if (remoteip) body.set("remoteip", remoteip);
  try {
    const r = await f(SITEVERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return { ok: false, codes: [`siteverify-http-${r.status}`] };
    const j = (await r.json()) as { success?: boolean; action?: string; "error-codes"?: string[] };
    const actionOk = j.action === TURNSTILE_ACTION;
    return { ok: j.success === true && actionOk, codes: [...(j["error-codes"] ?? []), ...(actionOk ? [] : ["unexpected-action"])] };
  } catch {
    return { ok: false, codes: ["siteverify-unreachable"] };
  }
}

/** Model spend of live runs (mode = 'live') since an ISO time. Recorded runs seeded for replay do not count. */
export async function liveSpendSince(db: Db, sinceIso: string): Promise<number> {
  const r = await db.prepare(`SELECT COALESCE(SUM(m.cost_usd), 0) AS usd FROM model_calls m JOIN runs r ON r.run_id = m.run_id WHERE r.mode = 'live' AND m.ts >= ?`).bind(sinceIso).first<{ usd: number }>();
  return Number(r?.usd ?? 0);
}

const monthStart = (day = utcDay()) => `${day.slice(0, 7)}-01T00:00:00.000Z`;

const page = (title: string, body: string, status: number) =>
  new Response(layout(title, body), { status, headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" } });

const refuse = (status: number, message: string) =>
  page("Live run refused", `<h1>Live run refused</h1><p class="bad">${esc(message)}</p><p><a href="/live">Back</a> · Recorded runs replay with no model calls: <a href="/b/queue">B queue</a>, <a href="/runs">runs</a>.</p>`, status);

export async function livePage(db: Db, env: DemoEnv): Promise<Response> {
  const cfg = liveConfig(env);
  const day = utcDay();
  const runsToday = await dailyCount(db, LIVE_COUNTER, day);
  const spend = await liveSpendSince(db, monthStart(day));
  const deals = bundledWorld().deals().map((d) => d.deal_id);
  const limits = `<ul>
<li>Live runs today: ${runsToday} of ${cfg.daily_limit} (UTC day).</li>
<li>Live spend this month: $${spend.toFixed(4)} of $${cfg.monthly_cap_usd}. Each run is capped at $${cfg.run_cap_usd}.</li>
<li>One deal per run. Drafts go to the approval queue; nothing is ever sent (the outbox is a mock).</li></ul>`;
  if (!cfg.on) {
    return page("Live run", `<h1>Live run</h1><p>Live runs are <b>off</b>. Everything on this site is a recorded run, replayed from D1 with no model calls.</p>
<p>Start with the <a href="/b/queue">B approval queue</a>, the <a href="/b">B monitor</a>, the <a href="/monitor">monitor</a> or any <a href="/runs">run trace</a>.</p>${limits}`, 200);
  }
  const options = Object.entries(LIVE_PROTOTYPES).filter(([id]) => cfg.b_enabled || id !== LIVE_B_ID).map(([id, make]) => {
    const p = make(db);
    return `<option value="${esc(id)}"${id === cfg.prototype ? " selected" : ""}>${esc(p.system)} (${esc(id)}, ${esc(p.model)}, prompt ${esc(p.prompt_version)})</option>`;
  }).join("");
  return page("Live run", `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<h1>Live run</h1>
<p>Runs one prototype on one deal with real model calls: ${cfg.b_enabled ? "B (the submission) by default, or A" : "A (live B is switched off on this deployment)"}. It needs the demo passcode. It takes up to a minute; the trace opens when it ends, and B's run opens in the B queue at <code>/b/queue?run=&lt;run id&gt;</code>.</p>
${limits}
<form method="post" action="/live/run" class="card">
<div class="row"><label>Prototype <select name="prototype">${options}</select></label>
<label>Deal <select name="deal">${deals.map((d) => `<option>${esc(d)}</option>`).join("")}</select></label>
<label>Passcode <input type="password" name="passcode" autocomplete="off" required></label></div>
<div class="cf-turnstile" data-sitekey="${esc(env.TURNSTILE_SITE_KEY)}" data-action="${TURNSTILE_ACTION}"></div>
<button type="submit">Start live run</button></form>`, 200);
}

export async function liveRun(req: Request, db: Db, env: DemoEnv, deps: LiveDeps): Promise<Response> {
  const cfg = liveConfig(env);
  if (!cfg.on) return refuse(503, "Live runs are off on this deployment. Recorded runs still replay.");
  const day = utcDay();
  if ((await dailyCount(db, AUTH_FAIL_COUNTER, day)) >= cfg.auth_fail_limit) return refuse(429, "Too many failed attempts today. Live runs are locked until the next UTC day.");
  const form = await req.formData();
  const fail = async (status: number, msg: string) => {
    await tryConsumeDaily(db, AUTH_FAIL_COUNTER, Number.MAX_SAFE_INTEGER, day);
    return refuse(status, msg);
  };
  const tv = await verifyTurnstile(deps.fetch, env.TURNSTILE_SECRET!, String(form.get("cf-turnstile-response") ?? ""), req.headers.get("CF-Connecting-IP"));
  if (!tv.ok) return refuse(403, "The Turnstile check did not pass. Reload the page and try again.");
  if (!(await passcodeMatches(String(form.get("passcode") ?? ""), env.DEMO_PASSCODE!))) return fail(403, "Wrong passcode.");
  const world = bundledWorld();
  const dealId = String(form.get("deal") ?? "");
  if (!world.deals().some((d) => d.deal_id === dealId)) return refuse(400, "Unknown deal.");
  const protoId = String(form.get("prototype") ?? "") || cfg.prototype!;
  const make = Object.hasOwn(LIVE_PROTOTYPES, protoId) ? LIVE_PROTOTYPES[protoId] : null;
  if (!make) return refuse(400, "Unknown prototype.");
  if (protoId === LIVE_B_ID && !cfg.b_enabled) return refuse(403, "Live B is switched off on this deployment; recorded B runs still replay.");
  if (make === liveB && !(await bIndexSeeded(db, world))) return refuse(503, "The demo database is not seeded: B's clause index (policy_sections) is missing. Run the seed (docs/deploy.md step 2.5).");
  const spent = await liveSpendSince(db, monthStart(day));
  if (spent + cfg.run_cap_usd > cfg.monthly_cap_usd) return refuse(429, `This month's live spend ($${spent.toFixed(2)}) plus one run's cap would pass the $${cfg.monthly_cap_usd} monthly cap.`);
  if ((await tryConsumeDaily(db, LIVE_COUNTER, cfg.daily_limit, day)) === null) return refuse(429, `Today's ${cfg.daily_limit} live runs are used up. Recorded runs still replay.`);

  const base = make(db);
  const proto: Prototype = { ...base, budget: { ...base.budget, max_usd: Math.min(base.budget?.max_usd ?? Infinity, cfg.run_cap_usd) } };
  const run = await runPrototype(proto, {
    world, recorder: new Recorder({ sinks: [new D1Sink(db)] }), entities: [`deal:${dealId}`], split: null,
    git_sha: env.GIT_SHA?.trim() || "unknown", mode: "live", trigger: "http", client: deps.modelClient(env.ANTHROPIC_API_KEY!),
  });
  return new Response(null, { status: 303, headers: { location: `/runs/${run.run_id}`, "cache-control": "no-store" } });
}

/** Visitor writes (approval decisions, review overrides) in demo mode take one unit of a daily counter. */
export async function demoWriteAllowed(db: Db, env: DemoEnv): Promise<boolean> {
  if (!isDemo(env)) return true;
  const limit = positive(env.DAILY_DEMO_WRITE_LIMIT, 300) ?? 0;
  return (await tryConsumeDaily(db, DEMO_WRITE_COUNTER, limit)) !== null;
}

export function demoPrelude(env: DemoEnv): string {
  const cfg = liveConfig(env);
  return `<div class="banner"><b>Demo.</b> Recorded runs replay from D1 with no model calls: the <a href="/b/queue">B approval queue</a>, the <a href="/b">B monitor</a>, the <a href="/monitor">monitor</a> and every <a href="/runs">run trace</a>. ${cfg.on ? `A <a href="/live">live run</a> needs the demo passcode.` : "Live runs are off."} Synthetic data only; nothing is ever sent.</div>`;
}
