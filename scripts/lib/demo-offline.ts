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

/** The environment the offline replay runs with: demo mode (pinned run), live runs and the sandbox off, no sign-in. */
export function offlineEnv(db: unknown): Env {
  return { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", SANDBOX: "off" };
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

/** Build the in-memory seed and return a request handler over it. */
export async function offlineApp(): Promise<{ handle: (req: Request) => Promise<Response>; runs: number; head: { seq: number; hash: string } }> {
  const { db, runs, head } = await buildSeedDb();
  const env = offlineEnv(db);
  const deps = offlineDeps();
  return { handle: (req) => handle(req, env, deps), runs, head };
}
