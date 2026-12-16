/**
 * The cost-tuning experiment's runs (docs/evaluation/cost-tune-prereg.md): one cell (a model and an effort for the
 * Deal Monitor agent, scripts/cost-tune/lib.ts), on dev or visible-test, for --repeat runs.
 *
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split dev --data <dir outside the repo>
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split visible-test --repeat 3 --data <dir>
 *   npx tsx scripts/cost-tune/run.ts --cell haiku-low --split dev --data <dir> --mock     # scripted stand-in, no API call
 *
 * --phase (control, screen, selection or confirm) is required and is recorded at launch: in the reservation's receipt
 * and in one "run" receipt per run (run id and configuration hash), which the analysis groups by (analyze.ts).
 *
 * Bundles go to <data>/runs (<data>/runs-mock with --mock). Spend: before each run, the experiment's logged spend
 * (every bundle in <data>/runs, known plus unknown cost, a bundle without totals at its budget) plus that run's cap
 * must stay within COST_TUNE_CAP_USD ($60); a run's cap is the agent's $2.00, lowered to what is left. A run folder
 * whose run.json is missing or unreadable stops the driver (it may hold paid calls): before reserving, before each
 * run, and at settlement. Each paid invocation reserves the remaining headroom in the shared spend ledger (the local
 * D1 spend_ledger of this checkout's DB binding, through node:sqlite: reserveSharedLocal) and settles at what it
 * added once every run it launched has durable totals (settlement); otherwise the reservation stays open, counted at
 * its full amount, for a person to settle. Receipts go to <data>/ledger-receipts.jsonl; a receipt that cannot be
 * written is reported apart from a settlement that failed. One invocation at a time (<data>/round.lock).
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { configHash, runPrototype } from "../../src/harness/harness.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { Recorder } from "../../src/obs/recorder.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { gitSha, loggedSpendUsd, parseArgs } from "../lib/common.js";
import { holdRound, reserveSharedLocal } from "../realism/router-round-lib.js";
import { CELLS, COST_TUNE_CAP_USD, RUN_MAX_USD, SPLITS, cellPrototype } from "./lib.js";
import { PHASES } from "./analyze.js";

const outside = (d: string) => d !== REPO_ROOT && !d.startsWith(REPO_ROOT + sep);

/** The run folders under runsDir whose run.json is missing or does not parse: each may hold paid calls nobody can count. */
export function unreadableRuns(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir).filter((n) => n.startsWith("run-")).sort().filter((n) => {
    try { JSON.parse(readFileSync(join(runsDir, n, "run.json"), "utf8")); return false; } catch { return true; }
  });
}

/** The control cell runs only as "control"; any other cell is a "screen" on dev and a "selection" or "confirm" on visible-test. */
export function phaseFits(cell: string, split: string, phase: string): boolean {
  if (cell === "control") return phase === "control";
  return split === "dev" ? phase === "screen" : phase === "selection" || phase === "confirm";
}

export type Settlement = { ok: true; added: number } | { ok: false; reason: string };

/**
 * What an invocation may settle: the experiment's logged spend now (logged) less its spend at launch (start), but only
 * when every run folder is readable and every run this invocation launched (a run folder absent from `before`) has
 * totals, so no paid call is left uncounted; otherwise why not, and the reservation stays open.
 */
export function settlement(runsDir: string, before: ReadonlySet<string>, start: number, logged: () => number): Settlement {
  const bad = unreadableRuns(runsDir);
  if (bad.length) return { ok: false, reason: `run metadata missing or unreadable: ${bad.join(", ")}` };
  const launched = existsSync(runsDir) ? readdirSync(runsDir).filter((n) => n.startsWith("run-") && !before.has(n)) : [];
  const open = launched.filter((n) => !JSON.parse(readFileSync(join(runsDir, n, "run.json"), "utf8")).totals);
  if (open.length) return { ok: false, reason: `runs without durable totals: ${open.join(", ")}` };
  return { ok: true, added: logged() - start };
}

async function main() {
  const { flags } = parseArgs();
  const name = String(flags.cell ?? "");
  if (!Object.hasOwn(CELLS, name)) throw new Error(`--cell ${Object.keys(CELLS).join("|")}`);
  const split = String(flags.split ?? "") as (typeof SPLITS)[number];
  if (!SPLITS.includes(split)) throw new Error(`--split ${SPLITS.join("|")}`);
  if (typeof flags.data !== "string" || !outside(resolve(flags.data))) throw new Error("--data <dir outside the repo> is required");
  const repeat = Number(flags.repeat ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 3) throw new Error("--repeat 1 to 3");
  const phase = String(flags.phase ?? "");
  if (!(PHASES as readonly string[]).includes(phase)) throw new Error(`--phase ${PHASES.join("|")} is required`);
  if (!phaseFits(name, split, phase)) throw new Error(`--phase ${phase} does not fit cell ${name} on ${split}`);
  // Checked again on real paths before anything is created, so a symlink into the repo
  // does not pass as outside it and leaves no folder behind in the repo.
  let base = resolve(flags.data);
  const rest: string[] = [];
  while (!existsSync(base)) { rest.unshift(basename(base)); base = dirname(base); }
  const data = join(realpathSync(base), ...rest);
  const repo = realpathSync(REPO_ROOT);
  if (data === repo || data.startsWith(repo + sep)) throw new Error("--data resolves inside the repo");
  mkdirSync(data, { recursive: true });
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

  const paidRuns = join(data, "runs");
  const logged = () => {
    const bad = unreadableRuns(paidRuns);
    if (bad.length) throw new Error(`run metadata missing or unreadable, so spend cannot be counted: ${bad.join(", ")}`);
    return loggedSpendUsd(paidRuns, () => true);
  };
  const release = holdRound(data);
  let start: number;
  try { start = logged(); } catch (e) { release(); throw e; }
  const before = new Set(existsSync(paidRuns) ? readdirSync(paidRuns) : []);
  let shared: Awaited<ReturnType<typeof reserveSharedLocal>> | null = null;
  const receipt = (o: Record<string, unknown>) => appendFileSync(join(data, "ledger-receipts.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), cell: name, split, phase, ...o })}\n`);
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
      let spent = 0;
      if (!mock) { try { spent = logged(); } catch (e) { stopped = (e as Error).message; break; } }
      const maxUsd = Math.min(RUN_MAX_USD, COST_TUNE_CAP_USD - spent);
      if (!mock && maxUsd <= 0.05) { stopped = `experiment cap: logged $${spent.toFixed(4)} leaves $${maxUsd.toFixed(2)} of $${COST_TUNE_CAP_USD}`; break; }
      const proto = cellPrototype(name, maxUsd, mock);
      const sink = new BundleSink(runsDir);
      const r = await runPrototype(proto, { world, recorder: new Recorder({ sinks: [sink] }), entities, split, git_sha: sha, client, repeat: i + 1 });
      receipt({ kind: "run", ref: shared?.reservation.ref ?? "mock", run_id: r.run_id, config_hash: await configHash(proto, sha) });
      const s = r.stats;
      console.log(`${name} ${split} #${i + 1} ${r.run_id}: ${s.entities} deals, ${s.findings} findings, ${s.model_calls} calls, $${s.cost_usd.toFixed(4)}${s.cost_unknown_usd ? ` (+$${s.cost_unknown_usd.toFixed(4)} unknown)` : ""}; experiment $${logged().toFixed(4)}`);
    }
  } finally {
    const s = settlement(paidRuns, before, start, logged);
    if (shared && !s.ok) {
      console.error(`SETTLEMENT DEFERRED; the reservation ${shared.reservation.ref} stays counted at its full amount: ${s.reason}`);
      try { receipt({ kind: "settle_deferred", ref: shared.reservation.ref, reason: s.reason }); } catch (e) { console.error(`RECEIPT NOT WRITTEN (settle_deferred): ${(e as Error).message}`); }
      process.exitCode = 4;
    } else if (shared && s.ok) {
      const usd = Math.round(s.added * 1e6) / 1e6;
      let settled = false;
      try { await shared.settle(s.added); settled = true; }
      catch (e) {
        console.error(`SHARED LEDGER SETTLEMENT FAILED; the reservation stays counted at its full amount: ${(e as Error).message}`);
        process.exitCode = 4;
        try { receipt({ kind: "settle_failed", ref: shared.reservation.ref, usd, error: (e as Error).message }); } catch (w) { console.error(`RECEIPT NOT WRITTEN (settle_failed): ${(w as Error).message}`); }
      }
      if (settled) {
        try { receipt({ kind: "settle", ref: shared.reservation.ref, usd }); }
        catch (e) { console.error(`RECEIPT NOT WRITTEN; the ledger did settle ${usd} for ${shared.reservation.ref}: ${(e as Error).message}`); process.exitCode = 5; }
      }
    }
    release();
    console.log(`${name} ${split} ${phase}: ${s.ok ? `added $${s.added.toFixed(4)}` : `not settled (${s.reason})`}${stopped ? `; stopped: ${stopped}` : ""}`);
  }
  if (stopped && !process.exitCode) process.exitCode = 3;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
