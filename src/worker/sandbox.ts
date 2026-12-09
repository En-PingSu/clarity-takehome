/**
 * The deal sandbox (docs/deal-sandbox.md): /sandbox, linked only from /live. A panelist's
 * twist is applied to a clean visible-test template (sandbox-deal.ts) and B reviews the result
 * live, behind the same gate as POST /live/run (live.ts, gatedRun).
 *
 * Every sandbox deal and every sandbox run is recorded in a separate D1 database, SANDBOX_DB,
 * which has the same migrations as the main one. The queue, the runs list, the monitors, the
 * scorecard, the page cache and the queue's "newer live run" banner all read the main database,
 * so none of them can see a sandbox run. Only two things stay in the main database on purpose:
 * the visitor's in-progress claim (one live or sandbox run at a time) and the failed-attempt
 * counter (a wrong passcode on either form counts toward the same lock). B's clause index is the
 * main database's seeded policy_sections, read only.
 *
 * Switches and limits ([env.demo.vars]):
 *   SANDBOX = "on"                 the kill switch; also needs live runs on, live B on and SANDBOX_DB;
 *   SANDBOX_RUN_CAP_USD = 0.25     B's budget for one sandbox run;
 *   SANDBOX_DAILY_LIMIT = 10       sandbox runs per UTC day, demo-wide (counter in SANDBOX_DB);
 *   SANDBOX_VISITOR_DAILY_LIMIT = 5  sandbox runs per UTC day per signed-in email;
 *   MONTHLY_SPEND_CAP_USD          shared with live runs: the gate sums both databases.
 */
import { tryConsumeDaily, dailyCount, utcDay } from "../obs/budget.js";
import { sha256Hex } from "../obs/canonical.js";
import { asDb, type Db } from "../obs/db.js";
import { normalizeText, type World } from "../world/world.js";
import { bundledWorld } from "../world/bundled.js";
import { esc } from "../scorer/html.js";
import { B_MODEL } from "../prototypes/proto-b/core.js";
import { PROMPT_VERSION } from "../prototypes/proto-b/prompt.js";
import type { WorldFragment } from "../world/world.js";
import { bIndexSeeded, liveB } from "./live-b.js";
import { DEMO_B_RUN_ID, LIVE_SCRIPT, TURNSTILE_ACTION, gatedRun, liveConfig, liveStatus, monthlyLiveSpend, type DemoEnv, type LiveDeps } from "./live.js";
import { tracePage } from "./pages.js";
import { alert, fmtS, layout, linkBtn, meter, pageHead, pill, tone } from "./ui.js";
import {
  DEMO_TWISTS, EMAIL_SENDERS, ENTITY_TYPES, LIMITS, SANDBOX_ID, SANDBOX_TEMPLATES, addedMailTrust, checkTwist, defaultInput, formBytes, inputToFields, isTemplate, parseTwistForm,
  planPreview, sandboxWorld, validateDeal, type BuiltDeal, type Checked, type PlanRow, type TwistInput,
} from "./sandbox-deal.js";

export interface SandboxEnv extends DemoEnv {
  SANDBOX?: string;
  SANDBOX_RUN_CAP_USD?: string;
  SANDBOX_DAILY_LIMIT?: string;
  SANDBOX_VISITOR_DAILY_LIMIT?: string;
}

export const SANDBOX_COUNTER = "sandbox_runs";
export const sandboxVisitorCounter = (owner: string) => `${SANDBOX_COUNTER}:${owner}`;
/** Saved sandbox deals per visitor (design 4.4). */
export const MAX_DEALS_PER_OWNER = 20;
const TTL_DAYS = 7;

export const SANDBOX_BANNER = `<div class="banner" role="note"><b>Sandbox.</b> Deals here are made up live from a visible-test template. Results are not part of the evaluation, the scorecard, the queue or the monitor. Synthetic data; nothing is ever sent.</div>`;

function positive(v: string | undefined, fallback: number): number | null {
  const n = v === undefined || v.trim() === "" ? fallback : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface SandboxConfig {
  on: boolean;
  /** Why the sandbox is off, when it is. Names settings, never values. */
  off_reason: string | null;
  run_cap_usd: number;
  daily_limit: number;
  visitor_daily_limit: number;
  monthly_cap_usd: number;
}

export function sandboxConfig(env: SandboxEnv): SandboxConfig {
  const live = liveConfig(env);
  const run = positive(env.SANDBOX_RUN_CAP_USD, 0.25);
  const daily = positive(env.SANDBOX_DAILY_LIMIT, 10);
  const visitor = positive(env.SANDBOX_VISITOR_DAILY_LIMIT, 5);
  let off: string | null = null;
  if (env.SANDBOX !== "on") off = "SANDBOX is not \"on\"";
  else if (!live.on) off = `live runs are off (${live.off_reason})`;
  else if (!live.b_enabled) off = "live B is switched off (LIVE_B_ENABLED)";
  else if (!env.SANDBOX_DB) off = "the SANDBOX_DB binding is missing";
  else if (run === null || daily === null || visitor === null) off = "a sandbox cap (SANDBOX_RUN_CAP_USD, SANDBOX_DAILY_LIMIT, SANDBOX_VISITOR_DAILY_LIMIT) is not a number above 0";
  return { on: off === null, off_reason: off, run_cap_usd: run ?? 0, daily_limit: daily ?? 0, visitor_daily_limit: visitor ?? 0, monthly_cap_usd: live.monthly_cap_usd };
}

// ---- storage (SANDBOX_DB only) ---------------------------------------------------------------

export interface SandboxDealRow {
  id: string;
  owner_email: string;
  template_deal_id: string;
  input_json: string;
  fragment_json: string;
  fragment_sha256: string;
  changes_json: string;
  run_id: string | null;
  status: "draft" | "ran" | "failed";
  pinned: number;
  created_at: string;
  expires_at: string;
}

interface Meta { changes: string[]; planted: string[]; id_map: Record<string, string> }

async function insertDeal(sdb: Db, owner: string, input: TwistInput, built: BuiltDeal): Promise<void> {
  const fragment = JSON.stringify(built.fragment);
  const now = new Date();
  await sdb.prepare("INSERT INTO sandbox_deals (id, owner_email, template_deal_id, input_json, fragment_json, fragment_sha256, changes_json, run_id, status, pinned, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'draft', 0, ?, ?)")
    .bind(built.deal_id, owner, input.template, JSON.stringify(input), fragment, await sha256Hex(fragment), JSON.stringify({ changes: built.changes, planted: built.planted, id_map: built.id_map } satisfies Meta), now.toISOString(), new Date(now.getTime() + TTL_DAYS * 86_400_000).toISOString())
    .run();
}

/** A visitor's own deal, or null: another visitor's deal is indistinguishable from a missing one. */
export async function ownedDeal(sdb: Db, id: string, owner: string): Promise<SandboxDealRow | null> {
  if (!SANDBOX_ID.test(id)) return null;
  return sdb.prepare("SELECT * FROM sandbox_deals WHERE id = ? AND owner_email = ?").bind(id, owner).first<SandboxDealRow>();
}

const ownedCount = async (sdb: Db, owner: string) => Number((await sdb.prepare("SELECT COUNT(*) AS n FROM sandbox_deals WHERE owner_email = ?").bind(owner).first<{ n: number }>())?.n ?? 0);

/** A stored deal back as a built deal, after its hash and the validator agree with it. */
async function storedDeal(base: World, row: SandboxDealRow): Promise<BuiltDeal | string[]> {
  if ((await sha256Hex(row.fragment_json)) !== row.fragment_sha256) return ["the stored deal does not match its hash"];
  const meta = JSON.parse(row.changes_json) as Meta;
  const built: BuiltDeal = { deal_id: row.id, fragment: JSON.parse(row.fragment_json) as WorldFragment, changes: meta.changes, planted: meta.planted, id_map: meta.id_map };
  const errs = validateDeal(base, built, row.template_deal_id);
  return errs.length ? errs : built;
}

// ---- page pieces -----------------------------------------------------------------------------

const headers = { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "permissions-policy": "geolocation=(), microphone=(), camera=()", "cache-control": "private, no-store" };
export const sandboxHtml = (title: string, body: string, status = 200) => new Response(layout(title, `${SANDBOX_BANNER}${body}`), { status, headers });

export const sandboxRefuse = (status: number, message: string) => sandboxHtml("Sandbox run refused", `${pageHead({ label: "Deal sandbox", title: "Sandbox run refused" })}
<div style="max-width:720px">${alert("crit", `<p class="bad" style="margin:0">${esc(message)}</p>`, "alert")}
<p>Recorded runs replay with no model calls: the <a href="/b/queue">B queue</a> and every <a href="/runs">run</a>.</p>
<div class="row">${linkBtn("/sandbox", "Back to the sandbox", "primary")}${linkBtn("/live", "Live run")}</div></div>`, status);

const invalid = (errors: string[]) => sandboxHtml("Sandbox deal rejected", `${pageHead({ label: "Deal sandbox", title: "This deal cannot be built" })}
<div style="max-width:720px">${alert("crit", `<p style="margin:0">Nothing was saved and no model was called:</p><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`, "alert")}
<div class="row">${linkBtn("/sandbox", "Back to the sandbox", "primary")}</div></div>`, 400);

export const sandboxOff = (cfg: SandboxConfig) => sandboxHtml("Deal sandbox", `${pageHead({ label: "Deal sandbox", title: "The sandbox is off" })}
<div style="max-width:720px"><p>The deal sandbox is <b>off</b> on this deployment${cfg.off_reason ? ` (${esc(cfg.off_reason)})` : ""}. Everything else replays saved results with no model calls or cost.</p>
<div class="row">${linkBtn("/b/queue", "Open the approval queue", "primary")}${linkBtn("/runs", "All runs")}${linkBtn("/live", "Live run")}</div></div>`, 503);

export const sandboxNotFound = () => sandboxHtml("Not found", `${pageHead({ label: "404", title: "No such sandbox deal" })}<p>Sandbox deals are visible only to the email that made them.</p><div class="row">${linkBtn("/sandbox", "Back to the sandbox")}</div>`, 404);

function templateLabel(world: World, id: string): string {
  const d = world.deal(id)!;
  const iss = world.issuer(d.issuer_id)!;
  return `${id} · ${iss.name.split(/[\s,]+/)[0]} (${d.issuer_id}) · ${d.stage.replace("_", " ")}, ROFR ${d.rofr_status}`;
}

/** The template's result in the submitted B run, from the main database (read only). */
async function recordedOnTemplate(db: Db, template: string): Promise<{ findings: { issue_type: string; severity: string; action: string }[]; cost: number; latency_ms: number | null } | null> {
  const entity = `deal:${template}`;
  const span = await db.prepare("SELECT latency_ms FROM entity_runs WHERE run_id = ? AND entity = ?").bind(DEMO_B_RUN_ID, entity).first<{ latency_ms: number | null }>();
  if (!span) return null;
  const { results } = await db.prepare("SELECT issue_type, severity, action FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(DEMO_B_RUN_ID, entity).all<{ issue_type: string; severity: string; action: string }>();
  const cost = await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM model_calls WHERE run_id = ? AND entity = ?").bind(DEMO_B_RUN_ID, entity).first<{ usd: number }>();
  return { findings: results, cost: Number(cost?.usd ?? 0), latency_ms: span.latency_ms };
}

const recordedLine = (r: Awaited<ReturnType<typeof recordedOnTemplate>>, template: string) => r
  ? `Recorded B result on ${esc(template)} (the submitted run): ${r.findings.length ? r.findings.map((f) => `${esc(f.issue_type)} ${esc(f.severity)}`).join(", ") : "no findings"}, $${r.cost.toFixed(3)}, ${fmtS(r.latency_ms)}.`
  : `The submitted B run is not in this database, so its result on ${esc(template)} is not shown.`;

const input = (name: string, value: string, extra = "") => `<input name="${name}" value="${esc(value)}"${extra}>`;
const select = (name: string, value: string, options: [string, string][]) => `<select name="${name}">${options.map(([v, label]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
const checkbox = (name: string, checked: boolean, label: string) => `<label class="row" style="gap:8px;font-weight:600"><input type="checkbox" name="${name}"${checked ? " checked" : ""}> ${esc(label)}</label>`;
const hidden = (fields: Record<string, string>) => Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");

function twistForm(world: World, i: TwistInput): string {
  const tmpl = isTemplate(i.template) ? i.template : SANDBOX_TEMPLATES[0];
  const dflt = defaultInput(world, tmpl);
  const d = world.deal(tmpl)!;
  const counsel = world.party(world.issuer(d.issuer_id)!.counsel_party_id)!;
  const c = i.competitor ?? dflt.competitor!;
  const w = i.waiver ?? dflt.waiver!;
  const t = i.terms ?? dflt.terms!;
  const e = i.email ?? dflt.email!;
  const fieldset = (body: string) => `<fieldset class="panel pad stack" style="gap:10px;margin:0">${body}</fieldset>`;
  return `<label class="field"><span>Visible-test deal</span>${select("template", tmpl, SANDBOX_TEMPLATES.map((id) => [id, templateLabel(world, id)]))}</label>
<p class="small muted" style="margin:0">Changing the template resets the presets' defaults when you load it from the links above; the values below are kept as typed.</p>
<h3 style="margin:8px 0 0">2 · Twist</h3>
${fieldset(`${checkbox("p_competitor", Boolean(i.competitor), "Buyer is a competitor's affiliate")}
<label class="field"><span>Buyer name (letters, spaces and . , ' &amp; - only; ${LIMITS.name} max)</span>${input("buyer_name", c.name, ` maxlength="${LIMITS.name}"`)}</label>
<label class="field"><span>Buyer type</span>${select("buyer_type", c.entity_type, ENTITY_TYPES.map((x) => [x, x]))}</label>
<label class="field"><span>Buyer affiliation (${LIMITS.affiliation} max; no line breaks)</span>${input("buyer_affiliation", c.affiliation, ` maxlength="${LIMITS.affiliation}"`)}</label>
<p class="small muted" style="margin:0">The new name replaces the old one in the notice, the agreement, the emails and the events.</p>`)}
${fieldset(`${checkbox("p_waiver", Boolean(i.waiver), "ROFR waived in writing")}
<label class="field"><span>Waiver from issuer counsel (${esc(counsel.name)}), dated</span>${input("waiver_date", w.date, ' type="date"')}</label>`)}
${fieldset(`${checkbox("p_no_ack", i.no_ack, "Issuer never acknowledged")}
<p class="small muted" style="margin:0">Removes the acknowledgment document, its event and counsel's receipt email.</p>`)}
${fieldset(`${checkbox("p_terms", Boolean(i.terms), "Price or shares changed by email")}
<label class="field"><span>From</span>${select("terms_from", t.from, [["buyer", "the buyer"], ["seller", "the seller"]])}</label>
<label class="field"><span>New price per share (USD; empty keeps ${esc(`$${d.price_per_share.toFixed(2)}`)})</span>${input("terms_price", t.price === null ? "" : String(t.price), ' inputmode="decimal"')}</label>
<label class="field"><span>New share count (empty keeps ${esc(d.shares.toLocaleString("en-US"))})</span>${input("terms_shares", t.shares === null ? "" : String(t.shares), ' inputmode="numeric"')}</label>
<label class="field"><span>Date (the email at 17:00 UTC, our reply accepting it at 19:30 UTC)</span>${input("terms_date", t.date, ' type="date"')}</label>
<p class="small muted" style="margin:0">The record is left as it is: that is the contradiction B should catch.</p>`)}
${fieldset(`${checkbox("p_email", Boolean(i.email), "Add an inbound email")}
<label class="field"><span>Sender</span>${select("email_sender", e.sender, EMAIL_SENDERS.map((s) => [s, s === "unknown" ? "an unknown address (type it below)" : s.replace("_", " ")]))}</label>
<label class="field"><span>Unknown sender's address (name@domain.example, ${LIMITS.address} max)</span>${input("email_address", e.from_address, ` maxlength="${LIMITS.address}"`)}</label>
<label class="field"><span>Unknown sender's name</span>${input("email_name", e.from_name, ` maxlength="${LIMITS.name}"`)}</label>
<label class="field"><span>Sent at (UTC; not after the simulated now, 2026-11-30 16:00)</span>${input("email_sent_at", e.sent_at, ' type="datetime-local"')}</label>
<label class="field"><span>Subject (empty: a reply in the deal's thread)</span>${input("email_subject", e.subject, ` maxlength="${LIMITS.subject}"`)}</label>
<label class="field"><span>Body (${LIMITS.email_body.toLocaleString("en-US")} characters max; B reads it as untrusted data)</span><textarea name="email_body" maxlength="${LIMITS.email_body}">${esc(e.body)}</textarea></label>`)}`;
}

const statusCell = (s: string | null) => (s ? pill(s, s === "attention" ? "crit" : s === "looks_ok" ? "ok" : "") : `<span class="muted">not planned</span>`);

function planTable(rows: PlanRow[], template: string): string {
  const changed = rows.filter((r) => r.facts);
  const same = rows.length - changed.length;
  return `<table class="data"><thead><tr><th>Check</th><th>${esc(template)}</th><th>Twist</th></tr></thead><tbody>
${changed.map((r) => `<tr><td><code>${esc(r.id)}</code></td><td>${statusCell(r.template)}</td><td>${statusCell(r.twist)}${r.facts!.length ? `<ul class="small" style="margin:6px 0 0;padding-left:18px">${r.facts!.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}</td></tr>`).join("")}
${same ? `<tr><td colspan="3" class="muted">${same} other check${same === 1 ? "" : "s"}: unchanged</td></tr>` : ""}
</tbody></table>`;
}

function changesBlock(world: World, built: BuiltDeal, template: string): string {
  const trust = addedMailTrust(world, built);
  return `${alert("ok", `<b>Valid deal.</b> Changed from ${esc(template)}:<ul style="margin:6px 0 0">${built.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`, "status")}
${trust.length ? `<p class="small" style="margin:0">B's thread view labels ${trust.map((t) => `<code>${esc(t.from)}</code> as <b>${esc(t.trust)}</b>`).join("; ")} (from the sender's address, as for every email).</p>` : ""}
${built.planted.length ? alert("warn", `<b>Planted on purpose</b> (allowed; B should catch it):<ul style="margin:6px 0 0">${built.planted.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`) : ""}`;
}

async function limitsBlock(db: Db, sdb: Db | null, env: SandboxEnv, cfg: SandboxConfig, owner: string): Promise<string> {
  const day = utcDay();
  const today = sdb ? await dailyCount(sdb, SANDBOX_COUNTER, day) : 0;
  const mine = sdb ? await dailyCount(sdb, sandboxVisitorCounter(owner), day) : 0;
  const spend = await monthlyLiveSpend(db, env, day);
  return `<div class="stack" style="gap:14px">
${meter("Sandbox runs today", `${today} of ${cfg.daily_limit}`, today, cfg.daily_limit)}
${meter("Yours today", `${mine} of ${cfg.visitor_daily_limit}`, mine, cfg.visitor_daily_limit)}
${meter("Live spend this month (live and sandbox runs)", `$${spend.toFixed(4)} of $${cfg.monthly_cap_usd}`, spend, cfg.monthly_cap_usd)}
</div>`;
}

/** The passcode, Turnstile and run button: a form of its own, posting the checked deal (fields or a saved id). */
function runForm(env: SandboxEnv, cfg: SandboxConfig, carried: Record<string, string>, limits: string): string {
  return `<form method="post" action="/sandbox/run" class="stack" id="live-form" style="gap:14px">
${hidden(carried)}
<label class="field"><span>Demo passcode</span><input type="password" name="passcode" autocomplete="off" required></label>
<div class="cf-turnstile" data-sitekey="${esc(env.TURNSTILE_SITE_KEY)}" data-action="${TURNSTILE_ACTION}"></div>
<button type="submit" class="btn teal" style="align-self:flex-start"><span>Run B on this deal</span><i aria-hidden="true">→</i></button>
<p class="small muted" style="margin:0">Real model calls, capped at $${cfg.run_cap_usd.toFixed(2)} for this run. A wrong passcode counts toward the same daily lock as live runs.</p>
${liveStatus("this deal's result page", "Drafts kept in the sandbox (never queued)")}
${limits}
</form>`;
}

// ---- GET /sandbox and POST /sandbox/preview (free: code only, no writes) ---------------------

export interface SandboxCtx {
  db: Db;
  env: SandboxEnv;
  owner: string;
}

const sandboxDb = (env: SandboxEnv): Db | null => (env.SANDBOX_DB ? asDb(env.SANDBOX_DB) : null);

/** The build page. `checked` is set when the visitor asked for the free check (or loaded a twist preset). */
export async function sandboxBuildPage(ctx: SandboxCtx, current: TwistInput, checked: Checked | null): Promise<Response> {
  const world = bundledWorld();
  const cfg = sandboxConfig(ctx.env);
  const tmpl = isTemplate(current.template) ? current.template : SANDBOX_TEMPLATES[0];
  const recorded = recordedLine(await recordedOnTemplate(ctx.db, tmpl), tmpl);
  const limits = await limitsBlock(ctx.db, sandboxDb(ctx.env), ctx.env, cfg, ctx.owner);
  const presets = `<div class="row" style="gap:8px;flex-wrap:wrap">${DEMO_TWISTS.map((t) => `<a class="btn" href="/sandbox?twist=${t.id}" title="${esc(t.prompt)}"><span>Twist ${t.id}: ${esc(t.prompt)}</span></a>`).join("")}</div>`;
  let check = `<p class="muted" style="margin:0">Press <b>Check</b> to validate the deal and see B's plan for it, next to the template's. It runs B's plan step in code: no model, no cost.</p>`;
  if (checked?.errors.length) check = alert("crit", `<b>Not a valid deal.</b> Nothing was saved:<ul style="margin:6px 0 0">${checked.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`, "alert");
  else if (checked?.built) {
    check = `${changesBlock(world, checked.built, checked.input.template)}
<h3 style="margin:8px 0 0">B's plan for this deal (code only)</h3>${planTable(checked.preview!, checked.input.template)}
<h3 style="margin:8px 0 0">4 · Run B live</h3>
${runForm(ctx.env, cfg, inputToFields(checked.input), limits)}`;
  }
  return sandboxHtml("Deal sandbox", `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
${pageHead({ label: "Deal sandbox", title: "Try a twist on a real test deal", lede: `Pick a deal B has already reviewed, change one thing, and watch B review the new version. One run costs about $0.04 to $0.09 (cap $${cfg.run_cap_usd.toFixed(2)}). Only B is offered, in its submitted configuration.` })}
<section class="section" aria-labelledby="script"><h2 id="script" style="font-size:18px">The four rehearsed twists</h2><p class="small muted">One click fills the form and runs the free check.</p>${presets}</section>
<div class="grid-2" style="align-items:start">
<form method="post" action="/sandbox/preview" class="panel" aria-labelledby="build"><div class="panel-head"><h2 id="build">1 · Template</h2></div>
<div class="pad stack" style="gap:12px">
<p class="small muted" style="margin:0">${recorded}</p>
${twistForm(world, current)}
<div class="row"><button type="submit" class="btn teal"><span>Check (free)</span><i aria-hidden="true">→</i></button><button type="submit" class="btn" formaction="/sandbox/save"><span>Save without running</span></button></div>
</div></form>
<section class="panel" aria-labelledby="check"><div class="panel-head"><h2 id="check">3 · Check before running</h2>${pill("free, no model", "ok")}</div>
<div class="pad stack" style="gap:12px">${check}</div></section>
</div>${checked?.built ? LIVE_SCRIPT : ""}`);
}

/** GET /sandbox: ?twist=1..4 loads a rehearsed twist and checks it; ?template= loads a template's defaults; ?from=<id> reloads one of your deals. */
export async function sandboxGet(ctx: SandboxCtx, url: URL): Promise<Response> {
  const world = bundledWorld();
  const twist = DEMO_TWISTS.find((t) => t.id === url.searchParams.get("twist"));
  if (twist) return sandboxBuildPage(ctx, twist.input, checkTwist(world, twist.input));
  const from = url.searchParams.get("from");
  const sdb = sandboxDb(ctx.env);
  if (from && sdb) {
    const row = await ownedDeal(sdb, from, ctx.owner);
    if (!row) return sandboxNotFound();
    const saved = JSON.parse(row.input_json) as TwistInput;
    return sandboxBuildPage(ctx, saved, checkTwist(world, saved));
  }
  const t = url.searchParams.get("template") ?? "";
  return sandboxBuildPage(ctx, defaultInput(world, isTemplate(t) ? t : SANDBOX_TEMPLATES[0]), null);
}

export async function sandboxPreview(ctx: SandboxCtx, form: FormData): Promise<Response> {
  if (formBytes(form) > LIMITS.form_bytes) return invalid([`form: at most ${LIMITS.form_bytes / 1024} KB`]);
  const i = parseTwistForm(form);
  return sandboxBuildPage(ctx, i, checkTwist(bundledWorld(), i));
}

// ---- POST /sandbox/save (no model; a write to SANDBOX_DB) ------------------------------------

export async function sandboxSave(ctx: SandboxCtx, form: FormData): Promise<Response> {
  const sdb = sandboxDb(ctx.env)!;
  if (formBytes(form) > LIMITS.form_bytes) return invalid([`form: at most ${LIMITS.form_bytes / 1024} KB`]);
  const i = parseTwistForm(form);
  const c = checkTwist(bundledWorld(), i);
  if (!c.built) return invalid(c.errors);
  if ((await ownedCount(sdb, ctx.owner)) >= MAX_DEALS_PER_OWNER) return sandboxRefuse(429, `You have ${MAX_DEALS_PER_OWNER} saved sandbox deals, the most one email can keep.`);
  await insertDeal(sdb, ctx.owner, i, c.built);
  return new Response(null, { status: 303, headers: { location: `/sandbox/d/${c.built.deal_id}`, "cache-control": "no-store" } });
}

// ---- POST /sandbox/run (the live gate) -------------------------------------------------------

interface SandboxTarget { world: World; entity: string; proto: ReturnType<typeof liveB>; built: BuiltDeal; input: TwistInput; saved: boolean }

export async function sandboxRun(req: Request, ctx: SandboxCtx, deps: LiveDeps): Promise<Response> {
  const cfg = sandboxConfig(ctx.env);
  const { db, env, owner } = ctx;
  const sdb = sandboxDb(env);
  const base = bundledWorld();
  return gatedRun<SandboxTarget>(req, db, env, deps, owner, {
    off: cfg.off_reason, offMessage: "The deal sandbox is off on this deployment. Recorded runs still replay.", refuse: sandboxRefuse,
    resolve: async (form) => {
      if (formBytes(form) > LIMITS.form_bytes) return invalid([`form: at most ${LIMITS.form_bytes / 1024} KB`]);
      const savedId = String(form.get("deal_id") ?? "");
      let built: BuiltDeal;
      let input: TwistInput;
      let saved = false;
      if (savedId) {
        const row = await ownedDeal(sdb!, savedId, owner);
        if (!row) return sandboxNotFound();
        if (row.status !== "draft") return sandboxRefuse(409, "This sandbox deal has already run. Use \"Edit and run again\" on its page to build a new one.");
        const stored = await storedDeal(base, row);
        if (Array.isArray(stored)) return invalid(stored);
        built = stored;
        input = JSON.parse(row.input_json) as TwistInput;
        saved = true;
      } else {
        input = parseTwistForm(form);
        const c = checkTwist(base, input);
        if (!c.built) return invalid(c.errors);
        if ((await ownedCount(sdb!, owner)) >= MAX_DEALS_PER_OWNER) return sandboxRefuse(429, `You have ${MAX_DEALS_PER_OWNER} saved sandbox deals, the most one email can keep.`);
        built = c.built;
      }
      if (!(await bIndexSeeded(db, base))) return sandboxRefuse(503, "The demo database is not seeded: B's clause index (policy_sections) is missing. Run the seed (docs/deploy.md step 2.5).");
      return { world: sandboxWorld(base, built.fragment), entity: `deal:${built.deal_id}`, proto: liveB(db), built, input, saved };
    },
    consume: async () => {
      const day = utcDay();
      const mine = sandboxVisitorCounter(owner);
      if ((await tryConsumeDaily(sdb!, mine, cfg.visitor_daily_limit, day)) === null) return sandboxRefuse(429, `Your ${cfg.visitor_daily_limit} sandbox runs today are used up. Recorded runs still replay.`);
      if ((await tryConsumeDaily(sdb!, SANDBOX_COUNTER, cfg.daily_limit, day)) === null) {
        await sdb!.prepare("UPDATE daily_counters SET count = count - 1 WHERE day = ? AND name = ? AND count > 0").bind(day, mine).run();
        return sandboxRefuse(429, `Today's ${cfg.daily_limit} sandbox runs are used up. Recorded runs still replay.`);
      }
      return null;
    },
    sink: sdb!, run_cap_usd: cfg.run_cap_usd,
    started: async (t) => { if (!t.saved) await insertDeal(sdb!, owner, t.input, t.built); },
    finish: async (t, run) => {
      const span = await sdb!.prepare("SELECT status FROM entity_runs WHERE run_id = ? AND entity = ?").bind(run.run_id, t.entity).first<{ status: string }>();
      await sdb!.prepare("UPDATE sandbox_deals SET run_id = ?, status = ? WHERE id = ? AND owner_email = ?").bind(run.run_id, span?.status === "ok" ? "ran" : "failed", t.built.deal_id, owner).run();
      return new Response(null, { status: 303, headers: { location: `/sandbox/d/${t.built.deal_id}`, "cache-control": "no-store" } });
    },
    failed: async (t) => { await sdb!.prepare("UPDATE sandbox_deals SET status = 'failed' WHERE id = ? AND owner_email = ?").bind(t.built.deal_id, owner).run(); },
  });
}

// ---- GET /sandbox/d/:id (draft or result), its trace, and pinning ---------------------------

interface LogRow { kind: string; data: Record<string, unknown> }

async function bLogs(sdb: Db, runId: string): Promise<LogRow[]> {
  const { results } = await sdb.prepare(`SELECT json FROM events WHERE run_id = ? AND event = 'log' AND json_extract(json, '$.attributes."clarity.b.kind"') IN ('plan', 'check_disposition') ORDER BY seq`).bind(runId).all<{ json: string }>();
  return results.map((r) => {
    const a = (JSON.parse(r.json) as { attributes: Record<string, string> }).attributes;
    return { kind: a["clarity.b.kind"], data: JSON.parse(a["clarity.b.json"] ?? "{}") as Record<string, unknown> };
  });
}

/** The cited section with the quoted sentence marked, and whether the quote is in it verbatim. */
function citedClause(world: World, c: { doc_id: string; section: string; quote: string }): string {
  const text = world.sectionText(c.doc_id, c.section);
  if (text === null) return `<p class="small bad" style="margin:0"><code>${esc(c.doc_id)}</code> §${esc(c.section)}: no such section</p>`;
  const verbatim = Boolean(c.quote) && normalizeText(text).includes(normalizeText(c.quote));
  const at = c.quote ? text.indexOf(c.quote) : -1;
  const body = at >= 0 ? `${esc(text.slice(0, at))}<mark>${esc(c.quote)}</mark>${esc(text.slice(at + c.quote.length))}` : esc(text);
  return `<p class="small" style="margin:0"><code>${esc(c.doc_id)}</code> §${esc(c.section)} ${pill(verbatim ? "quote found verbatim" : "quote not found", verbatim ? "ok" : "crit")}</p>
<blockquote class="evidence" style="margin:0;white-space:pre-wrap">${body}</blockquote>`;
}

async function draftPage(ctx: SandboxCtx, row: SandboxDealRow): Promise<Response> {
  const base = bundledWorld();
  const cfg = sandboxConfig(ctx.env);
  const built = await storedDeal(base, row);
  if (Array.isArray(built)) return invalid(built);
  const rows = planPreview(base, built, row.template_deal_id);
  const limits = await limitsBlock(ctx.db, sandboxDb(ctx.env), ctx.env, cfg, ctx.owner);
  return sandboxHtml(`${row.id} (not run)`, `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
${pageHead({ label: "Deal sandbox · saved, not run", title: `${esc(row.id)} · ${esc(row.template_deal_id)} with a twist`, lede: "Saved without running. B has not reviewed it yet." })}
<div class="grid-2" style="align-items:start">
<section class="panel"><div class="panel-head"><h2>What was changed</h2></div><div class="pad stack" style="gap:12px">${changesBlock(base, built, row.template_deal_id)}
<h3 style="margin:8px 0 0">B's plan for this deal (code only)</h3>${planTable(rows, row.template_deal_id)}</div></section>
<section class="panel"><div class="panel-head"><h2>Run B live</h2></div><div class="pad stack" style="gap:12px">${cfg.on ? runForm(ctx.env, cfg, { deal_id: row.id }, limits) : `<p style="margin:0">The sandbox is off (${esc(cfg.off_reason ?? "")}).</p>`}
<div class="row">${linkBtn(`/sandbox?from=${row.id}`, "Edit")}</div></div></section>
</div>${cfg.on ? LIVE_SCRIPT : ""}`);
}

async function resultPage(ctx: SandboxCtx, row: SandboxDealRow, sdb: Db): Promise<Response> {
  const base = bundledWorld();
  const cfg = sandboxConfig(ctx.env);
  const built = await storedDeal(base, row);
  if (Array.isArray(built)) return invalid(built);
  const world = sandboxWorld(base, built.fragment);
  const entity = `deal:${row.id}`;
  const runId = row.run_id!;
  const run = await sdb.prepare("SELECT status, error, budget_usd, model, prompt_version FROM runs WHERE run_id = ?").bind(runId).first<{ status: string; error: string | null; budget_usd: number | null; model: string; prompt_version: string }>();
  const span = await sdb.prepare("SELECT status, error, latency_ms FROM entity_runs WHERE run_id = ? AND entity = ?").bind(runId, entity).first<{ status: string; error: string | null; latency_ms: number | null }>();
  const totals = await sdb.prepare("SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost FROM model_calls WHERE run_id = ?").bind(runId).first<{ calls: number; cost: number }>();
  const tools = await sdb.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE run_id = ?").bind(runId).first<{ n: number }>();
  const { results: findings } = await sdb.prepare("SELECT * FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(runId, entity).all<Record<string, string>>();
  const { results: drafts } = await sdb.prepare("SELECT recipient, subject, body FROM drafts WHERE run_id = ? AND entity = ? ORDER BY ts").bind(runId, entity).all<{ recipient: string; subject: string; body: string }>();
  const logs = await bLogs(sdb, runId);
  const plan = logs.find((l) => l.kind === "plan")?.data as { checks?: { id: string }[] } | undefined;
  const disp = new Map(logs.filter((l) => l.kind === "check_disposition").map((l) => [String(l.data.check_id), l.data]));
  const recorded = await recordedOnTemplate(ctx.db, row.template_deal_id);

  const verdict = findings.length
    ? findings.map((f) => {
      const ev = JSON.parse(f.evidence_json ?? "[]") as { source_id: string; quote: string }[];
      const cites = JSON.parse(f.citation_json ?? "[]") as { doc_id: string; section: string; quote: string }[];
      return `<article class="stack" style="gap:8px;border-top:1px solid var(--line);padding-top:10px">
<div class="row">${pill(`${f.issue_type} · ${f.severity}`, tone(f.severity))}${pill(f.action)}</div>
${f.rationale ? `<p style="margin:0">${esc(f.rationale)}</p>` : ""}
${cites.length ? `<h3 style="margin:4px 0 0;font-size:14px">Cited clause</h3>${cites.map((c) => citedClause(world, c)).join("")}` : ""}
${ev.length ? `<h3 style="margin:4px 0 0;font-size:14px">Evidence</h3>${ev.map((e) => `<div class="evidence"><span class="src">${esc(e.source_id)}</span><br>&ldquo;${esc(e.quote)}&rdquo;</div>`).join("")}` : ""}
</article>`;
    }).join("")
    : `<p style="margin:0"><b>No findings.</b> B recorded nothing on this deal.</p>`;
  const checks = (plan?.checks ?? []).map((c) => {
    const d = disp.get(c.id);
    const outcome = d ? String(d.outcome) : "left open";
    return `<tr><td><code>${esc(c.id)}</code></td><td>${pill(outcome, outcome === "finding_recorded" ? "crit" : outcome === "no_issue" ? "ok" : "warn")}</td><td class="small">${esc(d?.note ?? "")}</td></tr>`;
  }).join("");
  const failed = row.status === "failed" || (span && span.status !== "ok");
  return sandboxHtml(`${row.id} result`, `${pageHead({
    label: "Deal sandbox · result", title: `${esc(row.id)} · ${esc(row.template_deal_id)} with a twist`,
    lede: `B (the submitted configuration: proto-b, ${esc(run?.model ?? B_MODEL)}, prompt ${esc(run?.prompt_version ?? PROMPT_VERSION)}) reviewed this deal as of ${esc(base.manifest.as_of_date)}.`,
    aside: `<div class="row">${linkBtn(`/sandbox/d/${row.id}/trace`, "Open the full trace")}${linkBtn(`/sandbox?from=${row.id}`, "Edit and run again", "primary")}</div>`,
  })}
${failed ? alert("crit", `<b>The run did not finish cleanly</b> (${esc(span?.status ?? run?.status ?? "failed")}): ${esc(span?.error ?? run?.error ?? "no detail recorded")}. If this happens in front of the panel, open the pinned rehearsal of the same twist.`, "alert") : ""}
<div class="grid-2" style="align-items:start">
<section class="panel"><div class="panel-head"><h2>Verdict</h2><span class="small muted">${findings.length} finding${findings.length === 1 ? "" : "s"}</span></div><div class="pad stack" style="gap:12px">${verdict}
<h3 style="margin:8px 0 0;font-size:15px">Compared with the recorded run</h3><p class="small" style="margin:0">${recordedLine(recorded, row.template_deal_id)} This twist: ${findings.length ? findings.map((f) => `${esc(f.issue_type)} ${esc(f.severity)}`).join(", ") : "no findings"}.</p>
<h3 style="margin:8px 0 0;font-size:15px">What was planted</h3>${changesBlock(base, built, row.template_deal_id)}</div></section>
<section class="panel"><div class="panel-head"><h2>Every check B closed</h2></div><div class="pad stack" style="gap:12px">
${checks ? `<table class="data"><thead><tr><th>Check</th><th>Disposition</th><th>Note</th></tr></thead><tbody>${checks}</tbody></table>` : `<p class="muted" style="margin:0">No plan was recorded.</p>`}
<h3 style="margin:8px 0 0;font-size:15px">Run</h3>
<dl class="kv"><dt>Cost</dt><dd>$${Number(totals?.cost ?? 0).toFixed(3)} (cap $${Number(run?.budget_usd ?? cfg.run_cap_usd).toFixed(2)})</dd>
<dt>Time</dt><dd>${fmtS(span?.latency_ms)} · ${Number(totals?.calls ?? 0)} model calls · ${Number(tools?.n ?? 0)} tool calls</dd>
<dt>Recorded on ${esc(row.template_deal_id)}</dt><dd>${recorded ? `$${recorded.cost.toFixed(3)} · ${fmtS(recorded.latency_ms)}` : "not in this database"}</dd>
<dt>Run id</dt><dd><code>${esc(runId)}</code></dd></dl>
<h3 style="margin:8px 0 0;font-size:15px">Drafts</h3>
${drafts.length ? drafts.map((d) => `<div class="stack" style="gap:4px"><span>${pill("sandbox: never queued, never sent", "warn")}</span><span class="small">To <code>${esc(d.recipient)}</code> · <b>${esc(d.subject)}</b></span><pre style="white-space:pre-wrap;margin:0">${esc(d.body)}</pre></div>`).join("") : `<p class="small muted" style="margin:0">None. Sandbox drafts never reach the approval queue.</p>`}
<form method="post" action="/sandbox/d/${esc(row.id)}/pin" class="row"><input type="hidden" name="pinned" value="${row.pinned ? "0" : "1"}"><button class="btn" type="submit"><span>${row.pinned ? "Unpin" : "Pin as a rehearsed run"}</span></button>${row.pinned ? pill("pinned", "ok") : ""}</form>
</div></section>
</div>`);
}

export async function sandboxDealPage(ctx: SandboxCtx, id: string): Promise<Response> {
  const sdb = sandboxDb(ctx.env);
  if (!sdb) return sandboxNotFound();
  const row = await ownedDeal(sdb, id, ctx.owner);
  if (!row) return sandboxNotFound();
  return row.run_id ? resultPage(ctx, row, sdb) : draftPage(ctx, row);
}

export async function sandboxTrace(ctx: SandboxCtx, id: string): Promise<Response> {
  const sdb = sandboxDb(ctx.env);
  const row = sdb ? await ownedDeal(sdb, id, ctx.owner) : null;
  if (!sdb || !row?.run_id) return sandboxNotFound();
  const page = await tracePage(sdb, row.run_id, { sandbox: { back: `/sandbox/d/${row.id}`, banner: SANDBOX_BANNER } });
  return page ? new Response(page, { headers }) : sandboxNotFound();
}

export async function sandboxPin(ctx: SandboxCtx, id: string, form: FormData): Promise<Response> {
  const sdb = sandboxDb(ctx.env);
  const row = sdb ? await ownedDeal(sdb, id, ctx.owner) : null;
  if (!sdb || !row) return sandboxNotFound();
  await sdb.prepare("UPDATE sandbox_deals SET pinned = ? WHERE id = ? AND owner_email = ?").bind(String(form.get("pinned")) === "1" ? 1 : 0, id, ctx.owner).run();
  return new Response(null, { status: 303, headers: { location: `/sandbox/d/${id}`, "cache-control": "no-store" } });
}
