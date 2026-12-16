/**
 * Replay the demo on this machine with no network (docs/walkthrough.md, "Fallback"):
 *
 *   npm run demo:offline                 # http://127.0.0.1:8787
 *   npm run demo:offline -- --port 9000
 *
 * Serves the deployed pages from the committed recorded runs, pinned to the submission's run 1,
 * on the loopback address only. Needs the repo and its installed dependencies; no account, no
 * setup, no local D1, no network: this process's fetch refuses every request, and no model
 * client can be built. Decisions are kept in memory and gone when it stops (Ctrl-C).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "./lib/common.js";
import { OFFLINE_TOUR, PREFLIGHT_RECOVERY, nodeRequest, offlineApp, refusingFetch } from "./lib/demo-offline.js";

globalThis.fetch = refusingFetch;

const { flags } = parseArgs();
const port = Number(typeof flags.port === "string" ? flags.port : 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port must be a port number, got ${String(flags.port)}`);

const started = Date.now();
const app = await offlineApp();

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const r = await app.handle(await nodeRequest(req, `127.0.0.1:${port}`));
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    res.writeHead(r.status, headers);
    res.end(req.method === "HEAD" ? undefined : Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end(`offline replay error: ${(e as Error).message}\n`);
  }
}

const server = createServer((req, res) => { void serve(req, res); });
server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(e.code === "EADDRINUSE" ? `port ${port} is in use: try npm run demo:offline -- --port ${port + 1}` : `could not listen on 127.0.0.1:${port}: ${e.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  const base = `http://127.0.0.1:${port}`;
  console.log(`offline replay: ${app.runs} recorded runs in memory (audit head seq ${app.head.seq}), ready in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log("network: none (fetch refused, no model client); sign-in, live runs and the sandbox are off; decisions are kept in memory only\n");
  for (const t of OFFLINE_TOUR) console.log(`  ${t.step.padEnd(42)} ${base}${t.path}`);
  if (app.problems.length) {
    console.log("\nWARNING: this copy cannot give the full tour:");
    for (const p of app.problems) console.log(`  - ${p}`);
    console.log(`  ${PREFLIGHT_RECOVERY}`);
  }
  console.log("\nCtrl-C to stop. After rehearsing an approval, restart it so D-037's draft is pending again.");
});
