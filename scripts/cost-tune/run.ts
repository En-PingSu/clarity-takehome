/**
 * The cost-tuning experiment's runs (docs/evaluation/cost-tune-prereg.md): one cell (a model and an effort for the
 * Deal Monitor agent, scripts/cost-tune/lib.ts), on dev or visible-test, for --repeat runs.
 *
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split dev --data <dir outside the repo>
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split visible-test --repeat 3 --data <dir>
 *   npx tsx scripts/cost-tune/run.ts --cell haiku-low --split dev --data <dir> --mock     # scripted stand-in, no API call
 *
 * Bundles go to <data>/runs (<data>/runs-mock with --mock). Spend: before each run, the experiment's logged spend
 * (every bundle in <data>/runs, known plus unknown cost, a bundle without totals at its budget) plus that run's cap
 * must stay within COST_TUNE_CAP_USD ($60); a run's cap is the agent's $2.00, lowered to what is left. Each paid
 * invocation reserves the remaining headroom in the shared spend ledger (the local D1 spend_ledger of this checkout's
 * DB binding, through node:sqlite: reserveSharedLocal) and settles at what it added, also on an error; a receipt of
 * each goes to <data>/ledger-receipts.jsonl. One invocation at a time (<data>/round.lock).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../../src/harness/harness.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { Recorder } from "../../src/obs/recorder.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { gitSha, loggedSpendUsd, parseArgs } from "../lib/common.js";
import { holdRound, reserveSharedLocal } from "../realism/router-round-lib.js";
import { CELLS, COST_TUNE_CAP_USD, RUN_MAX_USD, SPLITS, cellPrototype } from "./lib.js";

const outside = (d: string) => d !== REPO_ROOT && !d.startsWith(REPO_ROOT + sep);

async function main() {
  const { flags } = parseArgs();
  const name = String(flags.cell ?? "");
  if (!Object.hasOwn(CELLS, name)) throw new Error(`--cell ${Object.keys(CELLS).join("|")}`);
  const split = String(flags.split ?? "") as (typeof SPLITS)[number];
  if (!SPLITS.includes(split)) throw new Error(`--split ${SPLITS.join("|")}`);
  if (typeof flags.data !== "string" || !outside(resolve(flags.data))) throw new Error("--data <dir outside the repo> is required");
  const repeat = Number(flags.repeat ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 3) throw new Error("--repeat 1 to 3");
  const data = resolve(flags.data);
  const mock = Boolean(flags.mock);
  const runsDir = join(data, mock ? "runs-mock" : "runs");
  mkdirSync(runsDir, { recursive: true });
  const world = loadWorld();
  const entities = loadSplits()[split].deals.map((d) => `deal:${d}`);

  let client: MessagesClient;
  if (mock) client = new MockModelClient(world);
  else {
    const envFile = process.env.CLARITY_ENV_FILE;
    const apiKey = envFile ? apiKeyFromEnvFile(envFile) : undefined;
    if (!apiKey) throw new Error("set CLARITY_ENV_FILE to the key file (the key is read from it and never printed)");
    client = new Anthropic({ apiKey, maxRetries: 0 }); // callModel retries only answers that are not billed
  }

  const logged = () => loggedSpendUsd(join(data, "runs"), () => true);
  const release = holdRound(data);
  const start = logged();
  let shared: Awaited<ReturnType<typeof reserveSharedLocal>> | null = null;
  const receipt = (o: Record<string, unknown>) => appendFileSync(join(data, "ledger-receipts.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), cell: name, split, ...o })}\n`);
  if (!mock) {
    try {
      shared = await reserveSharedLocal(`cost-tune:${name}:${split}`, Math.max(0, COST_TUNE_CAP_USD - start));
      receipt({ kind: "reserve", ref: shared.reservation.ref, usd: shared.reservation.parts.run, experiment_logged_usd: start });
    } catch (e) { release(); throw e; }
  }
  const sha = gitSha();
  let stopped: string | null = null;
  try {
    for (let i = 0; i < repeat; i++) {
      const spent = mock ? 0 : logged();
      const maxUsd = Math.min(RUN_MAX_USD, COST_TUNE_CAP_USD - spent);
      if (!mock && maxUsd <= 0.05) { stopped = `experiment cap: logged $${spent.toFixed(4)} leaves $${maxUsd.toFixed(2)} of $${COST_TUNE_CAP_USD}`; break; }
      const proto = cellPrototype(name, maxUsd, mock);
      const sink = new BundleSink(runsDir);
      const r = await runPrototype(proto, { world, recorder: new Recorder({ sinks: [sink] }), entities, split, git_sha: sha, client, repeat: i + 1 });
      const s = r.stats;
      console.log(`${name} ${split} #${i + 1} ${r.run_id}: ${s.entities} deals, ${s.findings} findings, ${s.model_calls} calls, $${s.cost_usd.toFixed(4)}${s.cost_unknown_usd ? ` (+$${s.cost_unknown_usd.toFixed(4)} unknown)` : ""}; experiment $${logged().toFixed(4)}`);
    }
  } finally {
    const added = logged() - start;
    if (shared) {
      try { await shared.settle(added); receipt({ kind: "settle", ref: shared.reservation.ref, usd: Math.round(added * 1e6) / 1e6 }); }
      catch (e) {
        receipt({ kind: "settle_failed", ref: shared.reservation.ref, usd: Math.round(added * 1e6) / 1e6, error: (e as Error).message });
        console.error(`SHARED LEDGER SETTLEMENT FAILED; the reservation stays counted at its full amount: ${(e as Error).message}`);
        process.exitCode = 4;
      }
    }
    release();
    console.log(`${name} ${split}: added $${added.toFixed(4)}; experiment logged $${logged().toFixed(4)} of the $${COST_TUNE_CAP_USD} cap${stopped ? `; stopped: ${stopped}` : ""}`);
  }
  if (stopped && !process.exitCode) process.exitCode = 3;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
