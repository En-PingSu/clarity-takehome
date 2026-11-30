/**
 * Worker entry: monitoring page, trace viewer, approval queue, replay and scorecard
 * over the shared D1 tables. Locally with `npm run dev`; deployed as the demo with
 * `wrangler deploy --env demo` (docs/deploy.md). The pages only read recorded runs and
 * never call a model. The one route that can is POST /live/run, behind the demo gate
 * in live.ts (passcode, Turnstile, daily run limit, spend caps); it is off unless
 * LIVE_RUNS is "on" and every secret is set.
 */
import { decideDraft, type Decision, type RejectReason } from "../obs/approvals.js";
import { asDb, type Db } from "../obs/db.js";
import { bundledWorld } from "../world/bundled.js";
import { monitorSnapshot } from "./queries.js";
import { bDealPanes, bMonitorPage, bQueuePage, queueRunExists } from "./proto-b-pages.js";
import { dealMapPage } from "./deal-map.js";
import { overrideDecision, reviewCardAfterOverride, reviewPage } from "./review.js";
import { DEMO_B_RUN_ID, defaultLiveDeps, demoPrelude, demoWriteAllowed, isDemo, livePage, liveRun, type DemoEnv, type LiveDeps } from "./live.js";
import { approvalsPage, draftCard, headline, homePage, howToReadPage, layout, monitorPage, replayIndex, replayPage, runsPage, scorecardIndex, tracePage } from "./pages.js";
import { linkBtn, pageHead } from "./ui.js";

export interface Env extends DemoEnv {
  DB: unknown;
  LATENCY_P95_BUDGET_MS?: string;
}

const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" } });

function entities(): string[] {
  const w = bundledWorld();
  return [...w.deals().map((d) => `deal:${d.deal_id}`), ...w.repComms().map((m) => `msg:${m.msg_id}`)];
}

const notFound = (title: string) => layout("Not found", `${pageHead({ label: "404", title })}<div class="row">${linkBtn("/", "Home")}${linkBtn("/runs", "All runs")}</div>`);

const demoWriteRefused = () => html(`<p class="bad">Not recorded: the demo's daily limit of visitor decisions is reached. Try again tomorrow (UTC).</p>`);

export async function handle(req: Request, env: Env, deps: LiveDeps = defaultLiveDeps()): Promise<Response> {
  const db: Db = asDb(env.DB);
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const w = bundledWorld();
  try {
    if (req.method === "GET" && path === "/") return html(homePage({ deals: w.deals().length, messages: w.repComms().length, data_version: w.manifest.data_version }, isDemo(env) ? demoPrelude(env) : "", await headline(db)));
    if (req.method === "GET" && path === "/how-to-read") return html(howToReadPage());
    if (req.method === "GET" && path === "/live") return await livePage(db, env);
    if (req.method === "POST" && path === "/live/run") return await liveRun(req, db, env, deps);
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
      return html(await bQueuePage(db, { run, defaultRunId: isDemo(env) ? DEMO_B_RUN_ID : null, entity: url.searchParams.get("entity"), tour: url.searchParams.get("tour"), sort: url.searchParams.get("sort"), severity: url.searchParams.get("severity"), issue: url.searchParams.get("issue"), status: url.searchParams.get("status"), deal: url.searchParams.get("deal") }));
    }
    if (req.method === "GET" && path === "/b/queue/deal") { const run = url.searchParams.get("run") ?? ""; if (!(await queueRunExists(db, run))) return html(notFound("No such run"), 404); return html(await bDealPanes(db, run, url.searchParams.get("entity") ?? "")); }
    if (req.method === "GET" && path === "/b/deal-map") return html(await dealMapPage(db, { run: url.searchParams.get("run") || (isDemo(env) ? DEMO_B_RUN_ID : null), entity: url.searchParams.get("entity") }));
    let m = /^\/runs\/([\w-]+)$/.exec(path);
    if (req.method === "GET" && m) { const page = await tracePage(db, m[1]); return html(page ?? notFound("No such run"), page ? 200 : 404); }
    if (req.method === "GET" && path === "/approvals") return html(await approvalsPage(db));
    m = /^\/approvals\/([\w-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      if (!(await demoWriteAllowed(db, env))) return demoWriteRefused();
      const form = await req.formData();
      const reviewer = String(form.get("reviewer") ?? "").trim();
      const decision = String(form.get("decision") ?? "");
      let d: Decision;
      if (decision === "approve") d = { decision: "approve" };
      else if (decision === "edit_approve") d = { decision: "edit_approve", edited_body: String(form.get("edited_body") ?? "") };
      else if (decision === "reject") d = { decision: "reject", reason_code: String(form.get("reason_code") ?? "other") as RejectReason };
      else if (decision === "snooze") d = { decision: "snooze", snooze_until: String(form.get("snooze_until") ?? "") };
      else return html(`<p class="bad">Unknown decision</p>`, 400);
      try {
        const r = await decideDraft(db, m[1], reviewer, d);
        const row = await db.prepare("SELECT * FROM drafts WHERE draft_id = ?").bind(m[1]).first<Record<string, string>>();
        return html(draftCard(row!, `${d.decision} recorded (${r.approval_id}${r.outbox_id ? `, mock outbox ${r.outbox_id}` : ""})`));
      } catch (e) {
        // HTMX swaps only 2xx responses by default, so return the error inside a 200 card.
        const row = await db.prepare("SELECT * FROM drafts WHERE draft_id = ?").bind(m[1]).first<Record<string, string>>();
        return html(row ? draftCard(row, `Not recorded: ${(e as Error).message}`) : `<p class="bad">${(e as Error).message}</p>`);
      }
    }
    if (req.method === "GET" && path === "/review") return html(await reviewPage(db));
    m = /^\/review\/([\w-]+)$/.exec(path);
    if (req.method === "POST" && m) {
      if (!(await demoWriteAllowed(db, env))) return demoWriteRefused();
      const form = await req.formData();
      try {
        const id = await overrideDecision(db, m[1], String(form.get("reviewer") ?? ""), String(form.get("action") ?? ""), String(form.get("rationale") ?? ""));
        return html(await reviewCardAfterOverride(db, m[1], id));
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
    console.log(JSON.stringify({ level: "error", path, error: String((e as Error).message) }));
    return html(layout("Error", `${pageHead({ label: "Error", title: "Something went wrong" })}<pre>${String((e as Error).message).replace(/</g, "&lt;")}</pre><p>Did you run <code>npm run db:migrate</code>?</p>`), 500);
  }
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
};
