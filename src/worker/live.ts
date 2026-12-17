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
 *   6. this run's cap, plus Clef's largest possible call when a live B run asks Clef, is reserved
 *      in the shared spend ledger (src/obs/spend-ledger.ts, in the main database) only if this
 *      month's ledger total plus the reservation stays within MONTHLY_SPEND_CAP_USD (429); the
 *      check and the reservation are one statement. A ledger that cannot be read refuses (503).
 *      These caps are soft application thresholds: a run can pass its cap by about one call, and
 *      calls in flight at once can pass the monthly figure (src/obs/budget.ts). The hard stop is
 *      the Anthropic Console spend limit on the key's workspace (docs/deploy.md step 1.4).
 *      The ledger holds live runs, deal-sandbox runs, Clef's calls and the scripts' runs alike;
 *      a refusal after this step releases the reservation, and the run settles it at its real cost;
 *   7. the visitor (signed-in email, or a hash of the client IP without sign-in) has no
 *      other live run still in progress (409);
 *   8. one unit of today's live-run counter is taken, within DAILY_LIVE_RUN_LIMIT (429).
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
 *
 * `gatedRun` holds the gate so the deal sandbox (sandbox.ts, docs/deal-sandbox.md) can reuse it:
 * the sandbox adds its own kill switch to step 1, resolves a sandbox deal in step 5, takes its
 * own daily counters in step 8 and records the run in SANDBOX_DB instead of DB. Steps 2, 4, 6
 * and 7 are shared with live runs: one lock, one monthly cap and spend ledger, one run in progress per visitor.
 */
import Anthropic from "@anthropic-ai/sdk";
import { tryConsumeDaily, dailyCount, utcDay } from "../obs/budget.js";
import { SpendLedgerUnreadable, ledgerSpendSince, newReservationRef, releaseSpend, reserveSpend, settleSpend, type Reservation, type SpendSource } from "../obs/spend-ledger.js";
import type { Db } from "../obs/db.js";
import type { MessagesClient } from "../obs/model.js";
import { D1Sink, reconcileAbandoned, Recorder, type RunRecorder } from "../obs/recorder.js";
import { runPrototype, type Prototype } from "../harness/harness.js";
import { PROTO_A, PROTO_A_HAIKU } from "../prototypes/proto-a/agent.js";
import { bIndexSeeded, liveB } from "./live-b.js";
import { precedentsOn } from "./precedents.js";
import { esc } from "../scorer/html.js";
import { bundledWorld } from "../world/bundled.js";
import type { World } from "../world/world.js";
import { requestKey } from "./access.js";
import { CLEF_MAX_CALL_USD, clefEnabled, clefSpendSince, recordClef, runClef, type ClefAi, type ClefOutcome } from "./clef.js";
import { randomIds } from "../obs/recorder.js";
import { alert, layout, linkBtn, meter, pageHead, pill } from "./ui.js";
import { agentName, runTimestamp } from "./run-labels.js";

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
  DAILY_VISITOR_WRITE_LIMIT?: string;
  /** Clef's kill switch: "false" turns the shadow second opinion off; unset or any other value leaves it on. */
  CLEF_ENABLED?: string;
  /** Workers AI binding, used only for Clef. Without it Clef is off. */
  AI?: ClefAi;
  /** Optional Cloudflare AI Gateway Anthropic endpoint; empty uses Anthropic directly. */
  AI_GATEWAY_URL?: string;
  GIT_SHA?: string;
  /** The deal sandbox's own D1 database (docs/deal-sandbox.md). Its live spend counts toward MONTHLY_SPEND_CAP_USD. */
  SANDBOX_DB?: unknown;
  /** Reviewer precedents (src/worker/precedents.ts): "on" lets the review queue record them and the agent's live runs read them; anything else is off. */
  PRECEDENTS?: string;
}

/** What the gate reaches outside the Worker, so tests can count every call. */
export interface LiveDeps {
  fetch: typeof fetch;
  modelClient: (apiKey: string, baseURL?: string) => MessagesClient;
}

export const defaultLiveDeps = (): LiveDeps => ({
  fetch: (input, init) => fetch(input, init),
  // No SDK retries: a retried request could be billed twice. callModel retries only answers that are not billed.
  modelClient: (apiKey, baseURL) => new Anthropic({ apiKey, maxRetries: 0, ...(baseURL ? { baseURL } : {}) }),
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
/**
 * One live run at a time per visitor. The claim is a row in daily_counters under this
 * pseudo-day, named `live_inflight:<owner>`, whose count holds the claim's start in Unix
 * seconds. It is deleted when the run ends; a claim older than LIVE_INFLIGHT_TIMEOUT_S
 * (a Worker stopped mid-run never deletes it) no longer blocks.
 */
export const LIVE_INFLIGHT_DAY = "in-flight";
export const LIVE_INFLIGHT_TIMEOUT_S = 300;
const inflightName = (owner: string) => `live_inflight:${owner}`;

/** Claims the visitor's in-progress slot. Returns the claim's start (to release it) or null when another run holds it. */
export async function claimLiveInFlight(db: Db, owner: string, now = Date.now()): Promise<number | null> {
  const t = Math.floor(now / 1000);
  const row = await db.prepare("INSERT INTO daily_counters (day, name, count) VALUES (?, ?, ?) ON CONFLICT(day, name) DO UPDATE SET count = excluded.count WHERE daily_counters.count <= ? RETURNING count")
    .bind(LIVE_INFLIGHT_DAY, inflightName(owner), t, t - LIVE_INFLIGHT_TIMEOUT_S).first<{ count: number }>();
  return row ? t : null;
}

/** Releases a claim, only if it is still this run's (a newer claim after a timeout is left alone). */
export async function releaseLiveInFlight(db: Db, owner: string, claimedAt: number): Promise<void> {
  await db.prepare("DELETE FROM daily_counters WHERE day = ? AND name = ? AND count = ?").bind(LIVE_INFLIGHT_DAY, inflightName(owner), claimedAt).run();
}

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
  /** Whether a live B run also asks Clef for its shadow second opinion (CLEF_ENABLED is not "false" and AI is bound). */
  clef_enabled: boolean;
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
  return { on: off === null, off_reason: off, prototype, b_enabled, clef_enabled: clefEnabled(env), daily_limit: daily ?? 0, monthly_cap_usd: monthly ?? 0, run_cap_usd: run ?? 0, auth_fail_limit: fails ?? 0 };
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

/** Model spend of live runs (mode = 'live') since an ISO time, Clef's calls included. Recorded runs seeded for replay do not count. */
export async function liveSpendSince(db: Db, sinceIso: string): Promise<number> {
  const r = await db.prepare(`SELECT COALESCE(SUM(m.cost_usd), 0) AS usd FROM model_calls m JOIN runs r ON r.run_id = m.run_id WHERE r.mode = 'live' AND m.ts >= ?`).bind(sinceIso).first<{ usd: number }>();
  return Number(r?.usd ?? 0) + await clefSpendSince(db, sinceIso);
}

const monthStart = (day = utcDay()) => `${day.slice(0, 7)}-01T00:00:00.000Z`;

const page = (title: string, body: string, status: number) =>
  new Response(layout(title, body, { nav: "live" }), { status, headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "permissions-policy": "geolocation=(), microphone=(), camera=()", "cache-control": "no-store" } });

const refuse = (status: number, message: string) =>
  page("Live run refused", `${pageHead({ label: "Live run", title: "Live run refused" })}
<div style="max-width:720px">${alert("crit", `<p class="bad" style="margin:0">${esc(message)}</p>`, "alert")}
<p>Recorded runs replay with no model calls: the <a href="/b/queue">approval queue</a> and every <a href="/runs">run</a>.</p>
<div class="row">${linkBtn("/live", "Back to live run")}${linkBtn("/b/queue", "Open the approval queue", "primary")}</div></div>`, status);

/**
 * The newest live runs (any visitor's: the runs list shows them too), with status and trace, so a run the
 * page stopped waiting for can be found again. A run still running past the live-run time limit is closed
 * as failed before the next live run starts (reconcileAbandoned).
 */
export async function recentLiveRuns(db: Db, limit = 5): Promise<string> {
  const { results } = await db.prepare(`SELECT r.run_id, r.system, r.status, r.started_at, (SELECT e.entity FROM entity_runs e WHERE e.run_id = r.run_id ORDER BY e.started_at LIMIT 1) AS entity
    FROM runs r WHERE r.mode = 'live' ORDER BY r.started_at DESC LIMIT ?`).bind(limit).all<{ run_id: string; system: string; status: string; started_at: string; entity: string | null }>();
  const rows = results.map((r) => `<li>${pill(r.status)} <a href="/runs/${esc(r.run_id)}" title="${esc(r.run_id)}">${esc(runTimestamp(r.started_at))}</a> · ${esc(agentName(r.system))}${r.entity ? ` · ${esc(r.entity.replace(/^deal:/, ""))}` : ""}${r.system === "B" ? ` · <a href="/b/queue?run=${esc(encodeURIComponent(r.run_id))}">queue</a>` : ""}</li>`).join("");
  return `<section class="panel" id="recent" aria-labelledby="recent-title"><div class="panel-head"><h2 id="recent-title">Recent live runs</h2><span class="small muted">newest first, any visitor</span></div>
<div class="pad">${rows ? `<ul class="plain small">${rows}</ul>` : `<p class="small muted" style="margin:0">No live runs yet.</p>`}</div></section>`;
}

/** `sandbox`: the deal sandbox is on, so the form links to it (its only link on the site). */
export async function livePage(db: Db, env: DemoEnv, signInHref?: string, sandbox = false): Promise<Response> {
  const cfg = liveConfig(env);
  const day = utcDay();
  const runsToday = await dailyCount(db, LIVE_COUNTER, day);
  const spend = await monthlyLiveSpendOrNull(db, day);
  const deals = bundledWorld().deals().map((d) => d.deal_id);
  const facts = `<ul class="facts">
<li><span class="label">Cost</span><span>Each run stops at about $${cfg.run_cap_usd.toFixed(2)}: the app's own spend threshold, which the last call can pass slightly. At most ${cfg.daily_limit} live runs a day (UTC) and about $${cfg.monthly_cap_usd} a month; then live runs stop and replay carries on.</span></li>
<li><span class="label">Time</span><span>Usually 20 to 60 seconds for one deal, not a promise. The trace opens when the run ends; the page waits up to 3 minutes, and after 30 seconds it says where to find the run if you stop waiting.</span></li>
<li><span class="label">Safe</span><span>Synthetic data. Drafts go to the approval queue; nothing is ever sent (the outbox is a mock).</span></li>
</ul>`;
  const limits = `<div class="stack" style="gap:14px">
${meter("Live runs today", `${runsToday} of ${cfg.daily_limit}`, runsToday, cfg.daily_limit)}
${spendMeter("Live spend this month", spend, cfg.monthly_cap_usd)}
</div>`;
  const steps = `<ol class="steps-list">
<li><b>Sign in with your email (Cloudflare Access one-time code)</b>. A signed-in email is required before a live run can start.</li>
<li><b>Bot check.</b> The check's token is verified on the server before anything else.</li>
<li><b>Passcode.</b> Compared in constant time; after ${cfg.auth_fail_limit} wrong passcodes in a day, live runs lock until the next UTC day.</li>
<li><b>Caps.</b> This month's live spend plus this run's cap must stay within the $${cfg.monthly_cap_usd} monthly threshold, and one of today's ${cfg.daily_limit} runs is taken.</li>
<li><b>The run.</b> The agent reads the deal's record, documents, email thread and issuer policy, and records its findings and drafts, every call logged.${cfg.clef_enabled && cfg.b_enabled ? " On a run of the Deal Monitor agent, a cheap second model (Clef) gives a second opinion in parallel, shown beside the agent's findings in the queue; it never skips or changes the agent's review." : ""}</li>
<li><b>The trace.</b> You land on the run's trace; a run of the Deal Monitor agent also opens in the queue at <code>/b/queue?run=&lt;run id&gt;</code>.</li>
</ol>`;
  const explain = (lede: string) => `<div class="stack" style="gap:18px">
<span class="label">Live run</span>
<h1>Watch the agent review one deal, now.</h1>
<p class="muted" style="margin:0">${lede}</p>
${facts}
<div><h2 style="font-size:22px;margin-bottom:10px">What happens</h2>${steps}</div>
</div>`;
  if (!cfg.on) {
    return page("Live run", `<div class="live">
${explain("A live run is one prototype on one deal with real model calls. Everything else on this site replays saved results with no model calls or cost.")}
<section class="panel" aria-labelledby="off"><div class="panel-head"><h2 id="off">Live runs are off</h2>${pill("off", "")}</div>
<div class="pad stack"><p style="margin:0">Live runs are <b>off</b> on this deployment. Everything on this site replays saved results with no model calls or cost.</p>
<p style="margin:0">Start with the <a href="/b/queue">approval queue</a>, the <a href="/b">agent monitor</a>, the <a href="/monitor">all-systems monitor</a> or any <a href="/runs">run trace</a>.</p>
${limits}
<div class="row">${linkBtn("/b/queue", "Open the approval queue", "primary")}</div></div></section>
</div>`, 200);
  }
  const options = Object.entries(LIVE_PROTOTYPES).filter(([id]) => cfg.b_enabled || id !== LIVE_B_ID).map(([id, make]) => {
    const p = make(db);
    return `<option value="${esc(id)}"${id === cfg.prototype ? " selected" : ""}>${esc(agentName(p.system))} (${esc(id)}, ${esc(p.model)}, prompt ${esc(p.prompt_version)})</option>`;
  }).join("");
  const signedOut = Boolean(signInHref);
  // A ledger that cannot be read refuses every paid start (503), so the control is off too.
  const blocked = signedOut || spend === null;
  return page("Live run", `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<div class="live">
${explain(`A live run needs sign-in and the demo passcode. It runs one prototype on one deal with real model calls: ${cfg.b_enabled ? "the submitted Deal Monitor agent by default, or a comparison agent without policy search" : "a comparison agent without policy search (the submitted agent is switched off for live runs on this deployment)"}.`)}
<form method="post" action="/live/run" class="panel" aria-labelledby="start" id="live-form"><div class="panel-head"><h2 id="start">Start a live run</h2>${pill("on", "ok")}</div>
<div class="pad stack" style="gap:16px">
<label class="field"><span>Prototype</span><select name="prototype"${blocked ? " disabled" : ""}>${options}</select></label>
<label class="field"><span>Deal</span><select name="deal"${blocked ? " disabled" : ""}>${deals.map((d) => `<option>${esc(d)}</option>`).join("")}</select></label>
${signInHref ? `<p class="small" style="margin:0">Sign in with your email to start a live run. <a href="${esc(signInHref)}">Sign in with your email</a>.</p>` : ""}
${spend === null ? SPEND_UNAVAILABLE : ""}
<label class="field"><span>Demo passcode</span><input type="password" name="passcode" autocomplete="off" required${blocked ? " disabled" : ""}></label>
<div class="cf-turnstile" data-sitekey="${esc(env.TURNSTILE_SITE_KEY)}" data-action="${TURNSTILE_ACTION}"></div>
<button type="submit" class="btn teal" style="align-self:flex-start"${blocked ? " disabled" : ""}><span>Start live run</span><i aria-hidden="true">→</i></button>
${liveStatus()}
${limits}
<p class="small muted" style="margin:0">Recorded runs need no passcode: <a href="/b/queue">open the approval queue</a>.</p>
${sandbox ? `<p class="small" style="margin:0"><a href="/sandbox">Try a twist on a test deal</a>: change one thing on a visible-test deal and run the agent on it (deal sandbox, not part of the evaluation).</p>\n` : ""}</div></form>
${await recentLiveRuns(db)}
</div>${LIVE_SCRIPT}`, 200);
}

/** Where a live run can be found again when the page stops waiting for it (liveStatus's `recovery`). */
export const LIVE_RECOVERY = `The run keeps going on the server even if this page stops waiting. Once it has started it is listed, with its status and trace, under <a href="/live#recent">recent live runs</a> (reload this page) and in <a href="/runs">all runs</a>. The recorded results need no wait: <a href="/b/queue">open the approval queue</a>.`;

/**
 * Shown once the form is submitted. A live run is one synchronous request that ends in a
 * redirect to its trace, so the page cannot know which stage is running: the panel says
 * the run is going, counts the time, and lists the stages without marking one as live.
 * Streamed progress would need the run moved off the request (Cloudflare Queues or Workflows).
 * `recovery` (HTML) says where the run can be found again; it shows after 30 seconds, and stays
 * when the request fails or times out.
 */
export const liveStatus = (landing = "the run's trace", draftsStage = "Drafts to your queue", recovery = LIVE_RECOVERY) => `<div class="live-status" id="live-status" role="status" aria-live="polite" hidden>
<div class="live-bar" aria-hidden="true"><span></span></div>
<p style="margin:0"><b id="live-status-text">Running the live run with real model calls…</b> <span class="mono" id="live-elapsed">0:00</span></p>
<p class="small muted" style="margin:0">Usually 20 to 60 seconds. You'll land on ${landing} when it finishes.</p>
<div><span class="label">What it does</span>
<ul class="live-stages"><li>Plan in code</li><li>Model works the checks</li><li>Verifier</li><li>${draftsStage}</li></ul></div>
</div>
<p class="small bad" id="live-error" role="alert" style="margin:0" hidden></p>
<p class="small" id="live-slow" style="margin:0" hidden><b>Taking longer than usual.</b> ${recovery}</p>`;

/**
 * Progressive enhancement: without JavaScript the form posts as usual. With it, the form
 * posts by fetch so every control stays disabled (no second run) while the status panel
 * shows; the trace opens when the run ends and a refusal page is shown as it is. After 30 seconds
 * the page says where the run can be found again (liveStatus's recovery). A request that fails or
 * times out may still have started a run, so the form stays locked until the page is reloaded:
 * no second run from the same page.
 */
export const LIVE_SCRIPT = `<script>{const form=document.getElementById('live-form');const status=document.getElementById('live-status');const err=document.getElementById('live-error');
if(form&&status&&err&&window.fetch&&window.FormData){form.addEventListener('submit',(e)=>{e.preventDefault();if(form.dataset.busy)return;
const data=new FormData(form);const controls=[...form.querySelectorAll('input,select,button,textarea')];
const proto=form.querySelector('select[name=prototype]');const opt=proto&&proto.selectedOptions[0];const deal=form.querySelector('select[name=deal]');
document.getElementById('live-status-text').textContent='Running '+((opt&&opt.textContent.split(' (')[0])||'the prototype')+' on '+((deal&&deal.value)||'the deal')+' with real model calls…';
form.dataset.busy='1';controls.forEach((c)=>{c.dataset.wasDisabled=c.disabled?'1':'';c.disabled=true});form.setAttribute('aria-busy','true');err.hidden=true;status.hidden=false;
const elapsed=document.getElementById('live-elapsed');const t0=Date.now();const tick=()=>{const s=Math.floor((Date.now()-t0)/1000);elapsed.textContent=Math.floor(s/60)+':'+String(s%60).padStart(2,'0')};tick();const timer=setInterval(tick,1000);
const slow=document.getElementById('live-slow');const slowTimer=setTimeout(()=>{if(slow)slow.hidden=false},30000);
const reset=(msg)=>{clearInterval(timer);clearTimeout(slowTimer);form.removeAttribute('aria-busy');status.hidden=true;err.textContent=msg;err.hidden=false;if(slow)slow.hidden=false};
fetch(form.action,{method:'POST',body:data,credentials:'same-origin',signal:AbortSignal.timeout?AbortSignal.timeout(180000):undefined}).then(async(r)=>{
if(r.redirected&&r.ok){location.assign(r.url);return}const html=await r.text();clearInterval(timer);document.open();document.write(html);document.close()}).catch((x)=>{
reset((x&&x.name==='TimeoutError'?'No answer after 3 minutes.':'The request did not reach the server or was cut off.')+' The run may still be going, so this form stays locked: find the run below, and reload the page before starting another.')})})}}</script>`;

/** What a gated run runs: one entity of one world with one prototype. */
export interface GateTarget {
  world: World;
  entity: string;
  proto: Prototype;
}

/**
 * What differs between the two gated routes, POST /live/run and POST /sandbox/run. The gate
 * itself, its refusal order and its shared state (the failed-attempt lock and the visitor's
 * in-progress claim, both in the main database) are the same for both.
 */
export interface GateSpec<T extends GateTarget> {
  /** Why the route is off (step 1), or null when it is on. */
  off: string | null;
  offMessage: string;
  refuse: (status: number, message: string) => Response;
  /** Step 5: what to run, read from the form after Turnstile and the passcode. A Response refuses. */
  resolve: (form: FormData) => Promise<T | Response>;
  /** Step 8: takes the route's daily counters, after the in-progress claim. A Response refuses. */
  consume: () => Promise<Response | null>;
  /** Where the run's trace, findings and drafts are recorded. */
  sink: Db;
  run_cap_usd: number;
  /** Called once the run is allowed, just before the model client is built. */
  started?: (t: T) => Promise<void>;
  /** The response once the run has ended. */
  finish: (t: T, run: RunRecorder) => Promise<Response>;
  /** Called when the run throws; the error is then rethrown. */
  failed?: (t: T, error: unknown) => Promise<void>;
  /** Spend set aside on top of run_cap_usd in step 6 for the resolved target (Clef's largest call, when the run asks Clef). */
  reserve_usd?: (t: T) => number;
  /** The source the run's reservation is written under in the spend ledger (default "live"). */
  ledger_source?: SpendSource;
  /**
   * A shadow call started with the prototype and never awaited before it (Clef on a live run).
   * It must not throw. Its result is recorded under the run's id once the prototype ends.
   */
  shadow?: (t: T) => ShadowCall | null;
}

/** A call that runs beside the prototype and never gates it. */
export interface ShadowCall {
  /** Set once the call has answered (or failed); until then the record is deferred. */
  settled: boolean;
  done: Promise<unknown>;
  /** The call's cost once it has settled, for the spend ledger (0 when it never started; its full reservation when its billing is unknown). */
  cost_usd?: () => number;
  /** Writes the answer beside the run. Called once, after `done`. */
  record: (runId: string) => Promise<void>;
}

/** The slice of the Workers ExecutionContext a gated run uses: finishing a shadow call's record after the response. */
export interface WaitUntil { waitUntil(promise: Promise<unknown>): void }

/** Clef on one deal of the bundled world, recorded in clef_labels of `db`. */
export function clefShadow(env: DemoEnv, db: Db, world: World, dealId: string): ShadowCall {
  let outcome: ClefOutcome | null = null;
  const call: ShadowCall = {
    settled: false,
    done: runClef(env.AI!, world, dealId).then((o) => { outcome = o; call.settled = true; }),
    cost_usd: () => (outcome as ClefOutcome | null)?.cost_usd ?? 0,
    record: async (runId) => { if (outcome) await recordClef(db, runId, dealId, outcome); },
  };
  return call;
}

/**
 * Records a shadow call beside the run. Already answered: written now (one insert), so the pages
 * show it when the trace opens. Still running: written in the background, never awaited. A failed
 * write is logged and never fails the run.
 */
async function settleShadow(call: ShadowCall, runId: string | null, path: string, ctx?: WaitUntil, settle?: (costUsd: number) => Promise<void>): Promise<void> {
  const write = async () => {
    // The ledger is settled at the call's cost even when the run has no id to record it under.
    if (settle) await settle(call.cost_usd?.() ?? 0);
    if (!runId) return;
    try {
      await call.record(runId);
    } catch (e) {
      console.log(JSON.stringify({ level: "error", path, error: `shadow record failed: ${String((e as Error).message)}` }));
    }
  };
  if (call.settled) return write();
  const later = call.done.then(write);
  if (ctx) ctx.waitUntil(later);
}

/** Settles one part of a run's reservation; a failed write is logged and leaves the reservation counted in full. */
async function settlePart(db: Db, r: Reservation, part: string, costUsd: number, req: Request): Promise<void> {
  try {
    await settleSpend(db, r, part, costUsd);
  } catch (e) {
    console.log(JSON.stringify({ level: "error", path: new URL(req.url).pathname, error: `spend settlement failed (the reservation stays counted): ${String((e as Error).message)}` }));
  }
}

/**
 * This month's spend in the shared ledger (main database): live runs, deal-sandbox runs, Clef's
 * calls, scripts run against this database, and reservations not yet settled.
 * Throws SpendLedgerUnreadable when it cannot be read.
 */
/** For the read-only pages: this month's spend, or null when the ledger cannot be read (the page renders; starts are refused). */
export async function monthlyLiveSpendOrNull(db: Db, day = utcDay()): Promise<number | null> {
  try {
    return await monthlyLiveSpend(db, day);
  } catch (e) {
    if (!(e instanceof SpendLedgerUnreadable)) throw e;
    console.log(JSON.stringify({ level: "error", error: `spend meter unavailable: ${e.message}` }));
    return null;
  }
}

/** The month's spend meter, or a plain "unavailable" line when the ledger cannot be read. */
export const spendMeter = (label: string, spend: number | null, cap: number) =>
  spend === null ? `<p class="small bad" style="margin:0"><b>${esc(label)}:</b> unavailable (the spend ledger could not be read).</p>` : meter(label, `$${spend.toFixed(4)} of $${cap}`, spend, cap);

export const SPEND_UNAVAILABLE = `<p class="small bad" role="alert" style="margin:0">This month's spend could not be read, so no run can start now. Recorded runs still replay.</p>`;

export async function monthlyLiveSpend(db: Db, day = utcDay()): Promise<number> {
  return ledgerSpendSince(db, monthStart(day));
}

/** The gate every route that can call a model goes through (steps in this file's header). `db` is the main database. */
export async function gatedRun<T extends GateTarget>(req: Request, db: Db, env: DemoEnv, deps: LiveDeps, owner: string | undefined, spec: GateSpec<T>, ctx?: WaitUntil): Promise<Response> {
  const cfg = liveConfig(env);
  if (spec.off !== null) return spec.refuse(503, spec.offMessage);
  const day = utcDay();
  if ((await dailyCount(db, AUTH_FAIL_COUNTER, day)) >= cfg.auth_fail_limit) return spec.refuse(429, "Too many failed attempts today. Live runs are locked until the next UTC day.");
  const form = await req.formData();
  const tv = await verifyTurnstile(deps.fetch, env.TURNSTILE_SECRET!, String(form.get("cf-turnstile-response") ?? ""), req.headers.get("CF-Connecting-IP"));
  if (!tv.ok) return spec.refuse(403, "The Turnstile check did not pass. Reload the page and try again.");
  if (!(await passcodeMatches(String(form.get("passcode") ?? ""), env.DEMO_PASSCODE!))) {
    await tryConsumeDaily(db, AUTH_FAIL_COUNTER, Number.MAX_SAFE_INTEGER, day);
    return spec.refuse(403, "Wrong passcode.");
  }
  const target = await spec.resolve(form);
  if (target instanceof Response) return target;
  const shadowReserve = spec.reserve_usd?.(target) ?? 0;
  // The run's id is chosen now, so its reservation names it: the backfill (migrations/0010) leaves
  // out every run the ledger already accounts for, by this id.
  const plannedRunId = randomIds.runId(new Date());
  let reserved;
  try {
    reserved = await reserveSpend(db, {
      source: spec.ledger_source ?? "live", ref: newReservationRef("res"), run_id: plannedRunId,
      parts: { run: spec.run_cap_usd, ...(shadowReserve > 0 ? { shadow: shadowReserve } : {}) }, cap_usd: cfg.monthly_cap_usd, since: monthStart(day),
    });
  } catch {
    return spec.refuse(503, "This month's live spend could not be read, so no live run can start. Recorded runs still replay.");
  }
  if (!reserved.ok && reserved.reason === "cap") return spec.refuse(429, `This month's live spend ($${reserved.spent_usd.toFixed(2)}) plus one run's cap would pass the $${cfg.monthly_cap_usd} monthly cap (the app's spend threshold).`);
  if (!reserved.ok) {
    console.log(JSON.stringify({ level: "error", path: new URL(req.url).pathname, error: `spend reservation refused: ${reserved.detail}` }));
    return spec.refuse(503, "This run's spend could not be reserved, so it did not start. Recorded runs still replay.");
  }
  const reservation = reserved.reservation;
  // Until the run starts, any way out of this function gives the reservation back.
  let started = false;
  const release = async () => {
    try {
      await releaseSpend(db, reservation);
    } catch (e) {
      console.log(JSON.stringify({ level: "error", path: new URL(req.url).pathname, error: `spend reservation release failed (it stays counted): ${String((e as Error).message)}` }));
    }
  };
  const who = owner || `ip:${await requestKey(req)}`;
  let claimed: number | null;
  try {
    claimed = await claimLiveInFlight(db, who);
  } catch (e) {
    await release();
    throw e;
  }
  if (claimed === null) {
    await release();
    return spec.refuse(409, "A live run you started is still running. It usually ends within a minute and opens its trace; start another one after that.");
  }
  try {
    const limited = await spec.consume();
    if (limited) return limited;

    // A run a stopped Worker left behind is closed as failed before this one starts, so it never stays "running".
    await reconcileAbandoned(db, new Date(Date.now() - LIVE_INFLIGHT_TIMEOUT_S * 1000).toISOString());
    const base = target.proto;
    const proto: Prototype = { ...base, budget: { ...base.budget, max_usd: Math.min(base.budget?.max_usd ?? Infinity, spec.run_cap_usd) } };
    // The sandbox's deal insert comes before any paid work: if it fails, the reservation is given back.
    await spec.started?.(target);
    started = true; // from here a model call or the shadow call may start, so the reservation is settled, never released
    // The shadow call starts with the prototype and never waits for it or holds it up.
    const shadow = spec.shadow?.(target) ?? null;
    const shadowReserved = Object.hasOwn(reservation.parts, "shadow");
    if (!shadow && shadowReserved) await settlePart(db, reservation, "shadow", 0, req);
    let runId: string | null = null; // known once the prototype's run starts, so the shadow call is recorded even if the prototype throws
    const ids = { ...randomIds, runId: () => (runId = plannedRunId) };
    try {
      let run: RunRecorder;
      try {
        run = await runPrototype(proto, {
          world: target.world, recorder: new Recorder({ sinks: [new D1Sink(spec.sink)], ids }), entities: [target.entity], split: null,
          git_sha: env.GIT_SHA?.trim() || "unknown", mode: "live", trigger: "http", client: deps.modelClient(env.ANTHROPIC_API_KEY!, env.AI_GATEWAY_URL?.trim() || undefined),
        });
      } catch (e) {
        // The run's real cost is unknown: its reservation stays counted in full.
        await spec.failed?.(target, e);
        throw e;
      }
      // Known cost plus the bounds of calls that may have been billed without an answer.
      await settlePart(db, reservation, "run", run.stats.cost_usd + run.stats.cost_unknown_usd, req);
      return await spec.finish(target, run);
    } finally {
      if (shadow) await settleShadow(shadow, runId, new URL(req.url).pathname, ctx, shadowReserved ? (cost) => settlePart(db, reservation, "shadow", cost, req) : undefined);
    }
  } finally {
    if (!started) await release();
    try {
      await releaseLiveInFlight(db, who, claimed);
    } catch (e) {
      console.log(JSON.stringify({ level: "error", path: new URL(req.url).pathname, error: `live in-flight release failed: ${String((e as Error).message)}` }));
    }
  }
}

/**
 * `owner` is the signed-in email; without one (sign-in not configured) a hash of the client IP stands in.
 * Clef (clef.ts) runs beside live B runs only, as a shadow second opinion, unless CLEF_ENABLED is
 * "false" or the AI binding is missing; it never gates the run, and its outcome (a failure or timeout
 * too) is recorded in clef_labels. A runs and the deal sandbox do not ask Clef or reserve spend for it.
 */
export async function liveRun(req: Request, db: Db, env: DemoEnv, deps: LiveDeps, owner?: string, ctx?: WaitUntil): Promise<Response> {
  const cfg = liveConfig(env);
  return gatedRun(req, db, env, deps, owner, {
    off: cfg.off_reason, offMessage: "Live runs are off on this deployment. Recorded runs still replay.", refuse,
    resolve: async (form) => {
      const world = bundledWorld();
      const dealId = String(form.get("deal") ?? "");
      if (!world.deals().some((d) => d.deal_id === dealId)) return refuse(400, "Unknown deal.");
      const protoId = String(form.get("prototype") ?? "") || cfg.prototype!;
      const make = Object.hasOwn(LIVE_PROTOTYPES, protoId) ? LIVE_PROTOTYPES[protoId] : null;
      if (!make) return refuse(400, "Unknown prototype.");
      if (protoId === LIVE_B_ID && !cfg.b_enabled) return refuse(403, "Live runs of the Deal Monitor agent are switched off on this deployment; its recorded runs still replay.");
      if (make === liveB && !(await bIndexSeeded(db, world))) return refuse(503, "The demo database is not seeded with this build's clauses: the agent's clause index (policy_sections) is missing, stale or not searchable. Run the seed (docs/deploy.md step 2.5).");
      return { world, entity: `deal:${dealId}`, proto: make === liveB ? liveB(db, { precedents: precedentsOn(env) }) : make(db), clef: cfg.clef_enabled && make === liveB };
    },
    consume: async () => (await tryConsumeDaily(db, LIVE_COUNTER, cfg.daily_limit)) === null ? refuse(429, `Today's ${cfg.daily_limit} live runs are used up. Recorded runs still replay.`) : null,
    sink: db, run_cap_usd: cfg.run_cap_usd,
    reserve_usd: (t) => (t.clef ? CLEF_MAX_CALL_USD : 0),
    shadow: (t) => (t.clef ? clefShadow(env, db, t.world, t.entity.replace(/^deal:/, "")) : null),
    finish: async (_t, run) => new Response(null, { status: 303, headers: { location: `/runs/${run.run_id}`, "cache-control": "no-store" } }),
  }, ctx);
}

/** Visitor writes (decisions, overrides, resets) in demo mode take one unit of the visitor's daily budget, then of the demo-wide one. */
export async function demoWriteAllowed(db: Db, env: DemoEnv, ownerEmail?: string): Promise<boolean> {
  if (!isDemo(env)) return true;
  if (ownerEmail && (await tryConsumeDaily(db, `${DEMO_WRITE_COUNTER}:${ownerEmail}`, positive(env.DAILY_VISITOR_WRITE_LIMIT, 200) ?? 0)) === null) return false;
  return (await tryConsumeDaily(db, DEMO_WRITE_COUNTER, positive(env.DAILY_DEMO_WRITE_LIMIT, 5000) ?? 0)) !== null;
}

export function demoPrelude(env: DemoEnv): string {
  const cfg = liveConfig(env);
  return `<div class="banner"><b>Demo.</b> Recorded runs replay from saved results: no model calls, no cost. Start with the <a href="/how-to-read">guide</a> or the <a href="/b/queue">approval queue</a>. ${cfg.on ? `A <a href="/live">live run</a> needs the demo passcode.` : "Live runs are off."} Synthetic data only; nothing is ever sent.</div>`;
}
