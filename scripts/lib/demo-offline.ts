/**
 * The offline replay of the demo (scripts/demo-offline.ts, docs/walkthrough.md "Fallback"):
 * the deployed Worker's own request handler over a fresh in-memory copy of the demo's D1 seed
 * (scripts/lib/demo-seed.ts: the committed recorded runs and scorecards), in demo mode so the
 * queue, the deal map and the agent monitor open on the submission's run 1
 * (DEMO_B_RUN_ID), with live runs and the sandbox off.
 *
 * Isolation: nothing is read from runs/ or local D1 and nothing is written to disk; the handler's
 * fetch and model client refuse every call, and the CLI also replaces the process's global fetch
 * with one that refuses. Decisions made while it runs are kept in memory and gone on exit.
 */
import type { IncomingMessage } from "node:http";
import { buildSeedDb } from "./demo-seed.js";
import { handle, type Env } from "../../src/worker/index.js";
import { DEMO_B_RUN_ID, type LiveDeps } from "../../src/worker/live.js";

/** The walkthrough's pages, with the run pinned on every queue and map link. */
export const OFFLINE_TOUR: { step: string; path: string }[] = [
  { step: "1. Home", path: "/" },
  { step: "2. Approval queue, D-034", path: `/b/queue?run=${DEMO_B_RUN_ID}&tour=1` },
  { step: "3. D-037, the verified clause", path: `/b/queue?run=${DEMO_B_RUN_ID}&tour=2` },
  { step: "4. Deal map for D-037", path: `/b/deal-map?run=${DEMO_B_RUN_ID}&entity=deal:D-037` },
  { step: "5. Approve a draft (no sign-in offline)", path: `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037` },
  { step: "6. Scorecard, holdouts first", path: "/scorecard?tour=3" },
  { step: "7. Safety counters", path: "/monitor?tour=4" },
  { step: "8. Agent monitor", path: `/b?run=${DEMO_B_RUN_ID}` },
];

export class NetworkRefused extends Error {
  constructor(what: string) {
    super(`offline replay: ${what} refused (no network, no model calls)`);
  }
}

/** A fetch that refuses every request. */
export const refusingFetch = (async (input: RequestInfo | URL) => {
  throw new NetworkRefused(`fetch ${String(input instanceof Request ? input.url : input)}`);
}) as typeof fetch;

/** The Worker's dependencies with no way out: every fetch and every model client refuses. */
export const offlineDeps = (): LiveDeps => ({
  fetch: refusingFetch,
  modelClient: () => { throw new NetworkRefused("model client"); },
});

/** The environment the offline replay runs with: demo mode (pinned run), live runs and the sandbox off, no sign-in (the explicit local exception, ANONYMOUS_LOCAL). */
export function offlineEnv(db: unknown): Env {
  return { DB: db, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "off", SANDBOX: "off" };
}

/** A Node HTTP request as a fetch Request (method, headers and body), for the Worker's handler. */
export async function nodeRequest(req: IncomingMessage, fallbackHost: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) for (const x of v) headers.append(k, x);
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks);
  return new Request(`http://${req.headers.host ?? fallbackHost}${req.url ?? "/"}`, { method, headers, body });
}

/**
 * The browser side of the isolation: a page may only load from its own origin. Inline styles and
 * scripts stay allowed (the pages use them); everything else, fonts included, is same-origin only.
 */
export const OFFLINE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'";

/**
 * A page as the offline replay serves it: no tag that makes the browser load from another host
 * (the web-font preconnects and stylesheet go, so the system fonts in the page's own font stack are
 * used), and every link to another site becomes plain text naming its address, so nothing on the
 * page can navigate off the laptop.
 */
export function offlineHtml(html: string): string {
  return html
    .replace(/<link\b[^>]*\bhref="(?:https?:)?\/\/[^"]*"[^>]*>/gi, "")
    .replace(/<script\b[^>]*\bsrc="(?:https?:)?\/\/[^"]*"[^>]*>\s*<\/script>/gi, "")
    .replace(/<a\b[^>]*\bhref="((?:https?:)?\/\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, url: string, text: string) => `<span class="offline-link" title="External link, off in the offline replay: ${url}">${text}</span>`);
}

/** Build the in-memory seed and return a request handler over it. */
export async function offlineApp(): Promise<{ handle: (req: Request) => Promise<Response>; runs: number; head: { seq: number; hash: string }; problems: string[] }> {
  const { db, runs, head } = await buildSeedDb();
  const env = offlineEnv(db);
  const deps = offlineDeps();
  const problems = await preflight(db);
  return {
    handle: async (req) => {
      const r = await handle(req, env, deps);
      const headers = new Headers(r.headers);
      headers.set("content-security-policy", OFFLINE_CSP);
      if (!headers.get("content-type")?.startsWith("text/html")) return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
      return new Response(offlineHtml(await r.text()), { status: r.status, statusText: r.statusText, headers });
    },
    runs, head, problems,
  };
}

/** The scorecards the tour shows, each of which must carry the submitted agent's column. */
const PREFLIGHT_CARDS: { name: string; label: string }[] = [
  { name: "ts-visible-test", label: "visible-test scorecard (eval/scorecards/ts-visible-test.json)" },
  { name: "holdout-1-ts", label: "first holdout scorecard" },
  { name: "holdout-2-ts", label: "second holdout scorecard" },
];

/**
 * What would make the replay show less than the tour needs: a scorecard missing, or without the
 * Deal Monitor agent's column (a laptop once prepared with `npm run setup` has a baseline-only
 * visible-test card), or the pinned run missing. Empty when the tour is complete.
 */
export async function preflight(db: { prepare(sql: string): { bind(...v: unknown[]): { first<T>(): Promise<T | null> } } }): Promise<string[]> {
  const problems: string[] = [];
  for (const card of PREFLIGHT_CARDS) {
    const row = await db.prepare("SELECT json FROM scorecards WHERE name = ?").bind(card.name).first<{ json: string }>();
    if (!row) { problems.push(`The ${card.label} is missing.`); continue; }
    const columns = (JSON.parse(row.json) as { columns?: { system?: string }[] }).columns ?? [];
    if (!columns.some((c) => c.system === "B")) problems.push(`The ${card.label} has no Deal Monitor agent column (it shows ${columns.map((c) => c.system).join(", ") || "nothing"}).`);
  }
  if (!(await db.prepare("SELECT 1 AS x FROM runs WHERE run_id = ?").bind(DEMO_B_RUN_ID).first())) problems.push(`The pinned run ${DEMO_B_RUN_ID} is missing.`);
  return problems;
}

/** What to do about preflight problems, printed by the CLI. */
export const PREFLIGHT_RECOVERY = "Restore the committed results with `git checkout -- eval/scorecards eval/holdout` (this discards local changes there), or run the replay from a clean copy of the repo, then restart `npm run demo:offline`.";
