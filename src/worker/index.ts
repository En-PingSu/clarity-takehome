/**
 * Worker entry: monitoring page, trace viewer, approval queue, replay and scorecard
 * over the shared D1 tables. Locally with `npm run dev`; deployed as the demo with
 * `wrangler deploy --env demo` (docs/deploy.md). The pages only read recorded runs and
 * never call a model. The one route that can is POST /live/run, behind the demo gate
 * in live.ts (passcode, Turnstile, daily run limit, spend caps), and on the demo also
 * behind a signed-in session; it is off unless LIVE_RUNS is "on" and every secret is set.
 */
import { decideDraft, draftForOwner, type Decision, type RejectReason } from "../obs/approvals.js";
import { asDb, type Db } from "../obs/db.js";
import { bundledWorld } from "../world/bundled.js";
import { monitorSnapshot } from "./queries.js";
import { bDealPanes, bMonitorPage, bQueuePage, queueRunExists } from "./proto-b-pages.js";
import { dealMapPage } from "./deal-map.js";
import { saveDealWork } from "./deal-work.js";
import { overrideDecision, reviewCardAfterOverride, reviewPage } from "./review.js";
import { needsPersonCardAfter, needsPersonSectionAfter, resolveCheck } from "./check-review.js";
import { WRITES_LOCAL_ONLY, backingPrecedents, overridePrecedentAnswer, precedentWriter, precedentsOn, precedentsSection, precedentsView, resolveWithPrecedent, revokePrecedent } from "./precedents.js";
import { DEMO_B_RUN_ID, defaultLiveDeps, demoPrelude, demoWriteAllowed, isDemo, liveConfig, livePage, liveRun, type DemoEnv, type LiveDeps, type WaitUntil } from "./live.js";
import { approvalsPage, draftCard, draftCheckOutcomes, headline, homePage, howToReadPage, layout, monitorPage, replayIndex, replayPage, runsPage, scorecardIndex, tracePage } from "./pages.js";
import { ACCOUNT_SLOT, BUILD_SLOT, buildLabel, HTMX_PATH, linkBtn, pageHead, type ReviewerUi } from "./ui.js";
import { esc } from "../scorer/html.js";
import { DRAFT_CHECK_SYSTEM_NAME } from "../prototypes/proto-b/check-labels.js";
import { HTMX_JS } from "./htmx.js";
import { configuredSecret, cookieValue, randomNonce, safeReturnPath, signIdentity, verifyIdentity } from "./auth.js";
import { requestKey } from "./access.js";
import { sandboxConfig, sandboxDealPage, sandboxGet, sandboxNotFound, sandboxOff, sandboxPin, sandboxPreview, sandboxRun, sandboxTrace, type SandboxCtx, type SandboxEnv } from "./sandbox.js";

export interface Env extends SandboxEnv {
  DB: unknown;
  /** Versioned HTML cache for anonymous replay pages. Optional outside the deployed demo. */
  PAGE_CACHE?: { get(key: string): Promise<string | null>; put(key: string, value: string, options: { expirationTtl: number }): Promise<void> };
  /** Workers version metadata; its id changes on every deploy, including same-commit redeploys. */
  CF_VERSION_METADATA?: { id: string };
  LATENCY_P95_BUDGET_MS?: string;
  SIGNIN_URL?: string;
  SIGNIN_SECRET?: string;
  /** "1" lets demo mode run without sign-in, for the offline replay and the tests only; never set in wrangler.toml. */
  ANONYMOUS_LOCAL?: string;
  DECISION_RATE_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  PAGE_RATE_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
}

const htmlHeaders = (cache = "private, no-store") => ({ "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "permissions-policy": "geolocation=(), microphone=(), camera=()", "cache-control": cache });
const html = (body: string, status = 200, cache?: string) => new Response(body, { status, headers: htmlHeaders(cache) });
const cacheHeader = (response: Response, value: "HIT" | "MISS" | "BYPASS") => {
  const headers = new Headers(response.headers);
  headers.set("x-page-cache", value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};
const normalizedQuery = (url: URL) => {
  const params = new URLSearchParams(url.search);
  params.sort();
  return params.toString();
};
const pageCacheKey = (version: string, live: string, url: URL) => `page:${version}:${live}:${url.pathname}${normalizedQuery(url) ? `?${normalizedQuery(url)}` : ""}`;

/** Live inputs a cached replay page still shows: the live switch on the home page and the newest live B run in the queue. */
async function liveCacheInputs(db: Db, env: Env, path: string): Promise<string> {
  const cfg = liveConfig(env);
  const state = `${cfg.on ? "on" : "off"}.${cfg.b_enabled ? "b" : "nob"}`;
  if (path !== "/b/queue") return state;
  const newest = await db.prepare("SELECT run_id, status FROM runs WHERE system = 'B' AND mode = 'live' ORDER BY started_at DESC LIMIT 1").first<{ run_id: string; status: string }>();
  return `${state}.${newest ? `${newest.run_id}.${newest.status}` : "none"}`;
}

/** Only pages whose data is entirely recorded get a shared HTML cache entry. */
async function recordedCacheablePath(db: Db, path: string, url: URL, demo: boolean): Promise<boolean> {
  if (path === "/" || path === "/scorecard") return true;
  let runId: string | null = null;
  const trace = /^\/(?:runs|replay)\/([\w-]+)$/.exec(path);
  if (trace) runId = trace[1];
  else if (path === "/b/queue" || path === "/b/deal-map") runId = url.searchParams.get("run") || (demo ? DEMO_B_RUN_ID : null);
  if (!runId) return false;
  const run = await db.prepare("SELECT mode FROM runs WHERE run_id = ?").bind(runId).first<{ mode: string }>();
  return Boolean(run && run.mode !== "live");
}

function entities(): string[] {
  const w = bundledWorld();
  return [...w.deals().map((d) => `deal:${d.deal_id}`), ...w.repComms().map((m) => `msg:${m.msg_id}`)];
}

const notFound = (title: string) => layout("Not found", `${pageHead({ label: "404", title })}<div class="row">${linkBtn("/", "Home")}${linkBtn("/runs", "All runs")}</div>`);

const demoWriteRefused = () => html(`<p class="bad">Not recorded: the demo's daily limit of visitor decisions is reached. Try again tomorrow (UTC).</p>`);
const signInRefused = (configured: boolean) => html(`<p class="bad">${configured ? "Sign in with your email to record a decision." : "Sign-in not configured yet."}</p>`, configured ? 401 : 503);
const limited = () => html(`<p class="bad">Too many requests. Please try again shortly.</p>`, 429);
const limitUnchecked = () => html(`<p class="bad">The request limit could not be checked, so nothing was started. Please try again shortly.</p>`, 503);

/**
 * The rate-limit binding's answer for `key`: "ok", "limited", "error" when the binding threw, or
 * "missing" when no binding is configured.
 */
async function rateLimitCheck(binding: Env["DECISION_RATE_LIMIT"], key: string): Promise<"ok" | "limited" | "error" | "missing"> {
  if (!binding) return "missing";
  try { return (await binding.limit({ key })).success ? "ok" : "limited"; } catch { return "error"; }
}

/**
 * Pages and decisions fail open: a binding error or a missing binding lets the request through,
 * since none of them spends money. Use `spendLimit` for routes that can.
 */
async function rateLimit(_req: Request, binding: Env["DECISION_RATE_LIMIT"], key: string): Promise<boolean> {
  return (await rateLimitCheck(binding, key)) !== "limited";
}

/**
 * Routes that spend money (POST /live/run, POST /sandbox/run) fail closed: a binding error, or no
 * binding at all (a misconfigured deployment), refuses with 503 before Turnstile, the passcode or
 * any model client. Returns the refusal, or null to go on.
 */
export async function spendLimit(binding: Env["DECISION_RATE_LIMIT"], key: string): Promise<Response | null> {
  const r = await rateLimitCheck(binding, key);
  if (r === "ok") return null;
  if (r === "error" || r === "missing") console.log(JSON.stringify({ level: "error", error: `rate limit binding ${r === "missing" ? "is not configured" : "failed"} on a route that spends money; refused` }));
  return r === "limited" ? limited() : limitUnchecked();
}

function formTooLarge(form: FormData): boolean {
  return [...form.values()].some((value) => typeof value === "string" && value.length > 20_000);
}

/**
 * Demo mode requires sign-in: it fails closed (decisions, live runs and the sandbox refuse) until both values
 * are set, and removing them does not make it anonymous. The one exception is explicit and local only:
 * ANONYMOUS_LOCAL = "1", which the offline replay and the tests set and no wrangler.toml environment does.
 */
const signInDeclared = (env: Env) => isDemo(env) && (env.ANONYMOUS_LOCAL !== "1" || env.SIGNIN_URL !== undefined || env.SIGNIN_SECRET !== undefined);
const signInConfigured = (env: Env) => signInDeclared(env) && Boolean(env.SIGNIN_URL?.startsWith("https://")) && configuredSecret(env.SIGNIN_SECRET);
const session = async (req: Request, env: Env) => signInConfigured(env) ? await verifyIdentity(cookieValue(req, "clarity_session") ?? "", env.SIGNIN_SECRET!, "session") : null;
/** The page to come back to after sign-in: the HTMX page for fragments, else this request. */
const currentPath = (req: Request, url: URL) => safeReturnPath(req.headers.get("hx-current-url") ?? `${url.pathname}${url.search}`, url.origin) ?? "/approvals";
const signInHref = (returnPath: string) => `/signin?return=${encodeURIComponent(returnPath)}`;
const sessionUi = (value: Awaited<ReturnType<typeof session>> | null, configured: boolean, returnPath: string): ReviewerUi => value ? { email: value.email, signIn: false } : { disabledNote: configured ? "Sign in with your email to approve or reject." : "Sign-in not configured yet.", signIn: configured && signInHref(returnPath) };
const signInLink = (env: Env, returnPath: string) => `${env.SIGNIN_URL}?return=${encodeURIComponent(returnPath)}`;
const liveSignInRefused = (configured: boolean) => html(layout("Live run refused", `${pageHead({ label: "Live run", title: configured ? "Sign in to start a live run" : "Live run refused" })}
<div style="max-width:720px"><p class="bad">${configured ? "Live runs need a signed-in email as well as the demo passcode." : "Sign-in not configured yet."}</p>
<div class="row">${configured ? linkBtn(signInHref("/live"), "Sign in with your email", "primary") : ""}${linkBtn("/live", "Back to live run")}</div></div>`, { nav: "live" }), configured ? 401 : 503);
/**
 * The advisory draft check's outcome for the card a decision returns. Eligibility comes with the draft
 * read (run_system) or, for the error card, from the run; if that cannot be read either, the card warns
 * as if the record were unreadable rather than show the draft as checked. Never throws, so a lookup
 * failure cannot turn a recorded decision into an error.
 */
const draftCheckOf = async (db: Db, row: Record<string, string> | null) => {
  if (!row) return undefined;
  let system: unknown = row.run_system;
  if (system === undefined) {
    try {
      system = (await db.prepare("SELECT system FROM runs WHERE run_id = ?").bind(row.run_id).first<{ system: string }>())?.system ?? null;
    } catch {
      system = DRAFT_CHECK_SYSTEM_NAME;
    }
  }
  return (await draftCheckOutcomes(db, [{ ...row, run_system: system }])).get(String(row.draft_id));
};

const validOrigin = (req: Request) => {
  const origin = req.headers.get("origin");
  return !origin || origin === new URL(req.url).origin;
};

/**
 * The deal sandbox (sandbox.ts, docs/deal-sandbox.md). Every route needs a signed-in email when
 * sign-in is declared (locally without sign-in, a hash of the client IP stands in). Writes check
 * the origin and the rate limit; pinning also takes the demo's daily write budget.
 * The build page, preview and pinning follow the kill switch; a visitor's existing results stay
 * readable while it is off. POST /sandbox/run goes through the live gate in sandbox.ts.
 */
async function sandboxRoute(req: Request, env: Env, deps: LiveDeps, db: Db, url: URL, path: string, email: string | undefined): Promise<Response> {
  if (signInDeclared(env) && !email) {
    const configured = signInConfigured(env);
    const back = req.method === "GET" ? safeReturnPath(`${url.pathname}${url.search}`, url.origin) ?? "/sandbox" : "/sandbox";
    return html(layout("Sign in", `${pageHead({ label: "Deal sandbox", title: configured ? "Sign in to use the sandbox" : "Sandbox unavailable" })}
<div style="max-width:720px"><p class="bad">${configured ? "The deal sandbox needs a signed-in email: each visitor sees only their own sandbox deals." : "Sign-in not configured yet."}</p>
<div class="row">${configured ? linkBtn(signInHref(back), "Sign in with your email", "primary") : ""}${linkBtn("/live", "Back to live run")}</div></div>`), configured ? 401 : 503);
  }
  const ctx: SandboxCtx = { db, env, owner: email ?? `ip:${await requestKey(req)}` };
  const cfg = sandboxConfig(env);
  const write = req.method === "POST";
  if (write) {
    if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
    if (path === "/sandbox/run") {
      const refused = await spendLimit(env.DECISION_RATE_LIMIT, ctx.owner);
      if (refused) return refused;
    } else if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, ctx.owner))) return limited();
  }
  if (write && path === "/sandbox/run") return await sandboxRun(req, ctx, deps);
  const m = /^\/sandbox\/d\/([\w-]+)(\/trace|\/pin)?$/.exec(path);
  if (req.method === "GET" && m && !m[2]) return await sandboxDealPage(ctx, m[1]);
  if (req.method === "GET" && m?.[2] === "/trace") return await sandboxTrace(ctx, m[1]);
  if (!cfg.on) return sandboxOff(cfg);
  if (req.method === "GET" && path === "/sandbox") return await sandboxGet(ctx, url);
  if (write && path === "/sandbox/preview") return await sandboxPreview(ctx, await req.formData());
  if (write && m?.[2] === "/pin") {
    if (!(await demoWriteAllowed(db, env, email))) return demoWriteRefused();
    return await sandboxPin(ctx, m[1], await req.formData());
  }
  return sandboxNotFound();
}

/** Every full page shows the visitor's sign-in state in the site header and the deployed build in its footer. */
async function render(req: Request, env: Env, deps: LiveDeps = defaultLiveDeps(), ctx?: WaitUntil): Promise<Response> {
  const res = await route(req, env, deps, ctx);
  const build = buildLabel(env.GIT_SHA);
  if ((!signInConfigured(env) && !build) || !res.headers.get("content-type")?.startsWith("text/html")) return res;
  let body = (await res.text()).replace(BUILD_SLOT, () => build);
  if (signInConfigured(env)) {
    const visitor = await session(req, env);
    const url = new URL(req.url);
    const account = visitor
      ? `<span class="account">Signed in as <code>${esc(visitor.email)}</code> · <a href="/signout">Sign out</a></span>`
      : `<a class="account" href="${esc(signInHref(req.method === "GET" ? safeReturnPath(`${url.pathname}${url.search}`, url.origin) ?? "/" : "/"))}">Sign in</a>`;
    body = body.replace(ACCOUNT_SLOT, () => account);
  }
  return new Response(body, { status: res.status, headers: res.headers });
}

async function route(req: Request, env: Env, deps: LiveDeps, ctx?: WaitUntil): Promise<Response> {
  const db: Db = asDb(env.DB);
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const w = bundledWorld();
  try {
    if (req.method === "GET" && path === HTMX_PATH) return new Response(HTMX_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=31536000, immutable" } });
    const ui = (value: Awaited<ReturnType<typeof session>> | null) => signInDeclared(env) ? sessionUi(value, signInConfigured(env), currentPath(req, url)) : undefined;
    const protectedPage = ["/approvals", "/review", "/b/queue"].includes(path);
    const sandboxPath = path === "/sandbox" || path.startsWith("/sandbox/");
    const signedIn = signInDeclared(env) && (protectedPage || sandboxPath || (req.method === "POST" && (/^\/(approvals|review)\//.test(path) || path === "/live/run" || path === "/b/queue/work")) || (req.method === "GET" && path === "/live")) ? await session(req, env) : null;
    if (protectedPage && !(await rateLimit(req, env.PAGE_RATE_LIMIT, await requestKey(req)))) return limited();
    if (req.method === "GET" && path === "/") return html(homePage({ deals: w.deals().length, messages: w.repComms().length, data_version: w.manifest.data_version }, isDemo(env) ? demoPrelude(env) : "", await headline(db)));
    if (req.method === "GET" && path === "/how-to-read") return html(howToReadPage());
    if (req.method === "GET" && path === "/signin") return signInConfigured(env) ? Response.redirect(signInLink(env, safeReturnPath(url.searchParams.get("return") ?? "/approvals", url.origin) ?? "/approvals"), 302) : signInRefused(false);
    if (req.method === "GET" && path === "/signout") {
      const target = signInConfigured(env) ? `${env.SIGNIN_URL!.replace(/\/$/, "")}/cdn-cgi/access/logout` : "/";
      return new Response(null, { status: 302, headers: { location: target, "set-cookie": "clarity_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" } });
    }
    if (req.method === "GET" && path === "/auth/callback") {
      if (!signInConfigured(env)) return signInRefused(false);
      const pass = url.searchParams.get("pass") ?? "";
      const identity = await verifyIdentity(pass, env.SIGNIN_SECRET!, "pass");
      const returnPath = safeReturnPath(url.searchParams.get("return") ?? "/approvals", url.origin);
      if (!identity || !returnPath) return html("<p class=\"bad\">Invalid or expired sign-in pass.</p>", 401);
      try { await db.prepare("INSERT INTO auth_nonces (nonce, used_at) VALUES (?, ?)").bind(identity.nonce, new Date().toISOString()).run(); } catch { return html("<p class=\"bad\">This sign-in pass was already used.</p>", 401); }
      const token = await signIdentity({ typ: "session", email: identity.email, issued: Date.now(), exp: Date.now() + 12 * 60 * 60_000, nonce: randomNonce() }, env.SIGNIN_SECRET!);
      return new Response(null, { status: 302, headers: { location: returnPath, "set-cookie": `clarity_session=${token}; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax` } });
    }
    if (req.method === "GET" && path === "/live") return await livePage(db, env, signInConfigured(env) && !signedIn ? signInHref("/live") : undefined, sandboxConfig(env).on);
    if (sandboxPath) return await sandboxRoute(req, env, deps, db, url, path, signedIn?.email);
    if (req.method === "POST" && path === "/live/run") {
      if (signInDeclared(env) && !signedIn) return liveSignInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      const refused = await spendLimit(env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req));
      if (refused) return refused;
      return await liveRun(req, db, env, deps, signedIn?.email, ctx);
    }
    if (req.method === "GET" && path === "/healthz") return new Response("ok");
    if (req.method === "GET" && path === "/monitor") {
      const snap = await monitorSnapshot(db, { monthly_cap_usd: Number(env.MONTHLY_SPEND_CAP_USD ?? 25), daily_live_run_limit: Number(env.DAILY_LIVE_RUN_LIMIT ?? 20), entities: entities(), latency_budget_ms: Number(env.LATENCY_P95_BUDGET_MS ?? 60_000), replay_demo: isDemo(env) });
      return html(monitorPage(snap, url.searchParams.get("tour") === "4"));
    }
    if (req.method === "GET" && path === "/api/monitor") {
      const snap = await monitorSnapshot(db, { monthly_cap_usd: Number(env.MONTHLY_SPEND_CAP_USD ?? 25), daily_live_run_limit: Number(env.DAILY_LIVE_RUN_LIMIT ?? 20), entities: entities(), latency_budget_ms: Number(env.LATENCY_P95_BUDGET_MS ?? 60_000), replay_demo: isDemo(env) });
      return Response.json(snap);
    }
    if (req.method === "GET" && path === "/runs") return html(await runsPage(db));
    if (req.method === "GET" && path === "/b") return html(await bMonitorPage(db, url.searchParams.get("run") || (isDemo(env) ? DEMO_B_RUN_ID : null), Number(env.MONTHLY_SPEND_CAP_USD ?? 25)));
    if (req.method === "GET" && path === "/b/queue") {
      const requested = url.searchParams.get("run");
      if (requested && !(await queueRunExists(db, requested))) return html(notFound("No such run"), 404);
      const run = requested || (isDemo(env) && await queueRunExists(db, DEMO_B_RUN_ID) ? DEMO_B_RUN_ID : null);
      const page = await bQueuePage(db, { run, defaultRunId: isDemo(env) ? DEMO_B_RUN_ID : null, entity: url.searchParams.get("entity"), tour: url.searchParams.get("tour"), sort: url.searchParams.get("sort"), severity: url.searchParams.get("severity"), issue: url.searchParams.get("issue"), status: url.searchParams.get("status"), deal: url.searchParams.get("deal") }, ui(signedIn));
      return page === null ? html(notFound("No such deal"), 404) : html(page);
    }
    if (req.method === "POST" && path === "/b/queue/work") {
      // A person's work on one deal (deal-work.ts): the same sign-in, origin, rate and daily-write checks as a draft decision.
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      const form = await req.formData();
      if (formTooLarge(form)) return html(`<p class="bad">Not recorded: submitted text is too long.</p>`, 400);
      const item = { run_id: String(form.get("run") ?? ""), entity: String(form.get("entity") ?? "") };
      const back = `/b/queue?${new URLSearchParams({ run: item.run_id, entity: item.entity })}`;
      try {
        await saveDealWork(db, item, { assignee: String(form.get("assignee") ?? ""), next_action: String(form.get("next_action") ?? ""), due_date: String(form.get("due_date") ?? ""), snooze_until: String(form.get("snooze_until") ?? "") },
          signedIn?.email ?? String(form.get("reviewer") ?? ""), new Date(), signedIn ? { ownerEmail: signedIn.email } : {});
      } catch (e) {
        return html(layout("Not recorded", `${pageHead({ label: "Your work on this deal", title: "Not recorded" })}<p class="bad">${esc((e as Error).message)}</p><p>${linkBtn(`${back}#work`, "Back to the deal")}</p>`, { nav: "queue" }), 400);
      }
      // Back to the deal with the list redrawn, so a snoozed deal leaves the work list at once.
      return new Response(null, { status: 303, headers: { location: `${back}#work`, "cache-control": "no-store" } });
    }
    if (req.method === "GET" && path === "/b/queue/deal") { const run = url.searchParams.get("run") ?? ""; if (!(await queueRunExists(db, run))) return html(notFound("No such run"), 404); const panes = await bDealPanes(db, run, url.searchParams.get("entity") ?? "", ui(await session(req, env))); return panes === null ? html(notFound("No such deal in this run"), 404) : html(panes); }
    if (req.method === "GET" && path === "/b/deal-map") { const page = await dealMapPage(db, { run: url.searchParams.get("run") || (isDemo(env) ? DEMO_B_RUN_ID : null), entity: url.searchParams.get("entity"), email: (await session(req, env))?.email, view: url.searchParams.get("view") }); return page === null ? html(notFound("No such deal"), 404) : html(page); }
    let m = /^\/runs\/([\w-]+)$/.exec(path);
    if (req.method === "GET" && m) { const page = await tracePage(db, m[1]); return html(page ?? notFound("No such run"), page ? 200 : 404); }
    if (req.method === "GET" && path === "/approvals") return html(await approvalsPage(db, ui(signedIn)));
    if (req.method === "POST" && path === "/approvals/reset") {
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      if (signedIn) await db.batch([
        db.prepare("DELETE FROM outbox WHERE owner_email = ?").bind(signedIn.email),
        db.prepare("DELETE FROM approvals WHERE owner_email = ?").bind(signedIn.email),
        db.prepare("DELETE FROM deal_work WHERE owner_email = ?").bind(signedIn.email),
        db.prepare("INSERT INTO demo_resets (owner_email, reset_at) VALUES (?, ?) ON CONFLICT(owner_email) DO UPDATE SET reset_at = excluded.reset_at").bind(signedIn.email, new Date().toISOString()),
      ]);
      return html(await approvalsPage(db, ui(signedIn)));
    }
    m = /^\/approvals\/([\w-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      const form = await req.formData();
      if (formTooLarge(form)) return html(`<p class="bad">Not recorded: submitted text is too long.</p>`, 400);
      const reviewer = signedIn?.email ?? String(form.get("reviewer") ?? "").trim();
      const decision = String(form.get("decision") ?? "");
      let d: Decision;
      if (decision === "approve") d = { decision: "approve" };
      else if (decision === "edit_approve") d = { decision: "edit_approve", edited_body: String(form.get("edited_body") ?? "") };
      else if (decision === "reject") d = { decision: "reject", reason_code: String(form.get("reason_code") ?? "other") as RejectReason };
      else if (decision === "snooze") d = { decision: "snooze", snooze_until: String(form.get("snooze_until") ?? "") };
      else return html(`<p class="bad">Unknown decision</p>`, 400);
      let r: Awaited<ReturnType<typeof decideDraft>>;
      try {
        r = await decideDraft(db, m[1], reviewer, d, new Date(), signedIn ? { ownerEmail: reviewer } : {});
      } catch (e) {
        // HTMX swaps only 2xx responses by default, so return the error inside a 200 card.
        const row = await draftForOwner<Record<string, string>>(db, m[1], signedIn?.email).catch(() => null);
        return html(row ? draftCard(row, `Not recorded: ${(e as Error).message}`, ui(signedIn), await draftCheckOf(db, row).catch(() => undefined)) : `<p class="bad">Not recorded: ${esc((e as Error).message)}</p>`);
      }
      // The decision is committed from here on: a failure to redraw the card must not read as "not recorded".
      const receipt = `${d.decision} recorded (${r.approval_id}${r.outbox_id ? `, mock outbox ${r.outbox_id}` : ""})`;
      try {
        // Read back as this reviewer sees it, so the card shows the copy that was approved, as a reload would.
        const row = await draftForOwner<Record<string, string>>(db, m[1], signedIn ? reviewer : undefined);
        if (!row) throw new Error("draft not found after the decision");
        return html(draftCard(row, receipt, ui(signedIn), await draftCheckOf(db, row)));
      } catch {
        return html(`<article class="panel" id="draft-${esc(m[1])}" style="margin-bottom:14px"><div class="pad stack" style="gap:10px"><p class="ok" role="status" style="margin:0">${esc(receipt)}</p><p class="small muted" style="margin:0">The decision is saved, but the card could not be redrawn. Reload the page to see it.</p></div></article>`);
      }
    }
    if (req.method === "GET" && path === "/review") return html(await reviewPage(db, ui(signedIn), { precedents: precedentsOn(env), precedentWrites: precedentWriter(req, Boolean(signedIn)) }));
    if (req.method === "POST" && path === "/review/check") {
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      const form = await req.formData();
      if (formTooLarge(form)) return html(`<p class="bad">Not recorded: submitted text is too long.</p>`, 400);
      const item = { run_id: String(form.get("run") ?? ""), entity: String(form.get("entity") ?? ""), check_id: String(form.get("check") ?? "") };
      const owner = signedIn ? { ownerEmail: signedIn.email } : {};
      const precedentsShown = precedentsOn(env);
      const precedents = precedentsShown && precedentWriter(req, Boolean(signedIn));
      const reviewer = signedIn?.email ?? String(form.get("reviewer") ?? "");
      let message: string;
      try {
        const resolution = String(form.get("resolution") ?? "");
        const note = String(form.get("note") ?? "");
        // With precedents on, where they are written, a resolved check may also become a precedent for
        // the clause chosen, with its condition and the policy hash the card showed: one write, so a
        // refusal (a stale hash, say) records neither. Where they are not written, a precedent sent
        // anyway is refused and the resolution stands, unless it would change one that backs an
        // active precedent: that is refused too, so a read-only view cannot withhold a precedent.
        const section = precedentsShown ? String(form.get("precedent_section") ?? "").trim() : "";
        if (precedentsShown && !precedents && !signedIn) {
          const backed = await backingPrecedents(db, item);
          if (backed.length) throw new Error(`this check's resolution backs precedent ${backed.join(", ")}, and ${WRITES_LOCAL_ONLY}: change it there, after revoking the precedent`);
        }
        if (section && precedents && resolution === "resolved") {
          const appliesWhen = { buyer_entity_type: String(form.get("precedent_buyer_type") ?? ""), buyer_names_none_of: String(form.get("precedent_not_named") ?? "").split(",") };
          const r = await resolveWithPrecedent(db, item, section, { reviewer, note, applies_when: appliesWhen, shown_sha256: String(form.get("policy_sha256") ?? "") });
          message = `resolved recorded (${r.review_id}); precedent ${r.precedent_id} recorded for §${section}`;
        } else {
          const id = await resolveCheck(db, item, reviewer, resolution, note, new Date(), owner);
          message = `${resolution} recorded (${id})`;
          if (section) message += `; no precedent recorded: ${precedents ? "only a resolved check becomes a precedent; a dismissal settles nothing" : WRITES_LOCAL_ONLY}`;
        }
      } catch (e) {
        // HTMX swaps only 2xx responses by default, so a refusal comes back with 200: the card with
        // its status line, or, for a check the queue does not list (a holdout run, say), only the refusal.
        message = `Not recorded: ${(e as Error).message}`;
        const card = await needsPersonCardAfter(db, item, message, signedIn?.email, ui(signedIn), precedents);
        return html(card ?? `<p class="bad">${esc(message)}</p>`);
      }
      // Recorded: the whole section, so the card moves to the decided list, and the count out of band
      // (with precedents on, the precedents panel too, so a new precedent shows without a reload).
      const res = html(await needsPersonSectionAfter(db, item, message, signedIn?.email, ui(signedIn), precedents)
        + (precedentsShown ? precedentsSection(await precedentsView(db), precedents, "", { oob: true }) : ""));
      res.headers.set("HX-Retarget", "#needs-person-section");
      res.headers.set("HX-Reswap", "outerHTML");
      return res;
    }
    if (req.method === "POST" && (path === "/review/precedents/revoke" || path === "/review/precedents/override")) {
      // Reviewer precedents (src/worker/precedents.ts): only when the PRECEDENTS switch is on, and only
      // in the shared reviewer view of a Worker served on this machine; refused before any write quota is spent.
      if (!precedentsOn(env)) return html(notFound("Reviewer precedents are off on this deployment"), 404);
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!precedentWriter(req, Boolean(signedIn))) return html(precedentsSection(await precedentsView(db), false, `Not recorded: ${WRITES_LOCAL_ONLY}`));
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      const form = await req.formData();
      if (formTooLarge(form)) return html(`<p class="bad">Not recorded: submitted text is too long.</p>`, 400);
      let message: string;
      try {
        const reviewer = String(form.get("reviewer") ?? "");
        const note = String(form.get("note") ?? "");
        message = path.endsWith("/revoke")
          ? `revocation recorded (${await revokePrecedent(db, String(form.get("precedent") ?? ""), reviewer, note)})`
          : `override recorded (${await overridePrecedentAnswer(db, { run_id: String(form.get("run") ?? ""), entity: String(form.get("entity") ?? ""), check_id: String(form.get("check") ?? "") }, reviewer, note)})`;
      } catch (e) {
        message = `Not recorded: ${(e as Error).message}`;
      }
      return html(precedentsSection(await precedentsView(db), true, message));
    }
    m = /^\/review\/([\w-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      if (signInDeclared(env) && !signedIn) return signInRefused(signInConfigured(env));
      if (!validOrigin(req)) return html("<p class=\"bad\">Invalid request origin.</p>", 403);
      if (!(await rateLimit(req, env.DECISION_RATE_LIMIT, signedIn?.email ?? await requestKey(req)))) return limited();
      if (!(await demoWriteAllowed(db, env, signedIn?.email))) return demoWriteRefused();
      const form = await req.formData();
      if (formTooLarge(form)) return html(`<p class="bad">Not recorded: submitted text is too long.</p>`, 400);
      try {
        const reviewer = signedIn?.email ?? String(form.get("reviewer") ?? "");
        const id = await overrideDecision(db, m[1], reviewer, String(form.get("action") ?? ""), String(form.get("rationale") ?? ""), new Date(), signedIn ? { ownerEmail: reviewer } : {});
        return html(await reviewCardAfterOverride(db, m[1], id, ui(signedIn)));
      } catch (e) {
        return html(`<p class="bad">Not recorded: ${String((e as Error).message).replace(/</g, "&lt;")}</p>`);
      }
    }
    if (req.method === "GET" && path === "/replay") return html(await replayIndex(db));
    m = /^\/replay\/([\w-]+)$/.exec(path);
    if (req.method === "GET" && m) { const page = await replayPage(db, m[1]); return html(page ?? notFound("No such run"), page ? 200 : 404); }
    if (req.method === "GET" && path === "/scorecard") return html(await scorecardIndex(db, url.searchParams.get("tour") === "3"));
    return html(notFound("Not found"), 404);
  } catch (e) {
    const errorId = crypto.randomUUID();
    console.log(JSON.stringify({ level: "error", error_id: errorId, path, error: String((e as Error).message) }));
    return html(layout("Error", `${pageHead({ label: "Error", title: "Something went wrong" })}<p>Please try again shortly.</p><p>${linkBtn("/", "Home")}</p>`), 500);
  }
}

/** `ctx` (the Worker's ExecutionContext) lets a live run finish recording Clef after the response; tests may omit it. */
export async function handle(req: Request, env: Env, deps: LiveDeps = defaultLiveDeps(), ctx?: WaitUntil): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const db = asDb(env.DB);
  if (req.method !== "GET" || !env.PAGE_CACHE || path === "/live") return cacheHeader(await render(req, env, deps, ctx), "BYPASS");

  // A verified session can change reviewer-visible queue state, so it always bypasses.
  const viewer = await session(req, env);
  if (viewer) return cacheHeader(await render(req, env, deps), "BYPASS");

  let live: string | null = null;
  try { live = await recordedCacheablePath(db, path, url, isDemo(env)) ? await liveCacheInputs(db, env, path) : null; } catch { live = null; }
  if (live === null) return cacheHeader(await render(req, env, deps), "BYPASS");

  const key = pageCacheKey(env.CF_VERSION_METADATA?.id || env.GIT_SHA || "dev", live, url);
  try {
    const cached = await env.PAGE_CACHE.get(key);
    if (cached !== null) return new Response(cached, { headers: { ...htmlHeaders(), "x-page-cache": "HIT" } });
  } catch {
    return cacheHeader(await render(req, env, deps), "BYPASS");
  }

  const response = await render(req, env, deps);
  if (response.status !== 200 || response.headers.has("set-cookie")) return cacheHeader(response, "BYPASS");
  try {
    await env.PAGE_CACHE.put(key, await response.clone().text(), { expirationTtl: 300 });
  } catch {
    return cacheHeader(response, "BYPASS");
  }
  return cacheHeader(response, "MISS");
}

export default {
  fetch: (req: Request, env: Env, ctx: WaitUntil) => handle(req, env, defaultLiveDeps(), ctx),
};
