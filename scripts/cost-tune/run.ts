/**
 * The cost-tuning experiment's runs (docs/evaluation/cost-tune-prereg.md): one cell (a model and an effort for the
 * Deal Monitor agent, scripts/cost-tune/lib.ts), on dev or visible-test, for --repeat runs.
 *
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split dev --phase screen --data <dir outside the repo>
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/cost-tune/run.ts --cell sonnet-low --split visible-test --phase selection --repeat 3 --data <dir>
 *   npx tsx scripts/cost-tune/run.ts --cell haiku-low --split dev --phase screen --data <dir> --mock     # scripted stand-in, no API call
 *
 * --phase (control, screen, selection or confirm) is required. It is recorded on the reservation's receipt, and again
 * at each run's start, before its first model call, in a "launch" receipt (run id, configuration hash, reservation),
 * which the analysis reconciles its groups against (analyze.ts). A "run" receipt follows when the run returns.
 *
 * Bundles go to <data>/runs (<data>/runs-mock with --mock). <data> must resolve outside the repo, and its runs folders
 * and receipts files must not be symbolic links. Spend: each paid invocation takes one strict snapshot of every run
 * folder in <data>/runs (spendSnapshot: each run.json read once and validated; a run without totals counts at its
 * budget); any unreadable or invalid record stops the driver, before reserving and before each run. Before each run,
 * the snapshot's total plus that run's cap must stay within COST_TUNE_CAP_USD ($60); a run's cap is the agent's $2.00,
 * lowered to what is left. The invocation reserves the remaining headroom in the shared spend ledger (the local D1
 * spend_ledger of this checkout's DB binding, through node:sqlite: reserveSharedLocal) and settles it at the summed
 * totals of the runs it launched (settlement), only when every launched run has a durable, valid final record and no
 * earlier run changed; otherwise the reservation stays open, counted at its full amount, for a person to settle.
 * Receipts go to <data>/ledger-receipts.jsonl (<data>/mock-receipts.jsonl with --mock, so mock and paid receipts never
 * mix) and carry reason codes, never raw error text; a receipt that cannot be written is reported apart from a
 * settlement that failed. One invocation at a time (<data>/round.lock).
 */
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { configHash, runPrototype } from "../../src/harness/harness.js";
import type { ObsEvent } from "../../src/obs/events.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { Recorder, type Sink } from "../../src/obs/recorder.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { gitSha, parseArgs } from "../lib/common.js";
import { holdRound, reserveSharedLocal } from "../realism/router-round-lib.js";
import { CELLS, COST_TUNE_CAP_USD, RUN_MAX_USD, SPLITS, cellPrototype } from "./lib.js";
import { PHASES } from "./analyze.js";

const outside = (d: string) => d !== REPO_ROOT && !d.startsWith(REPO_ROOT + sep);

/** The control cell runs only as "control"; any other cell is a "screen" on dev and a "selection" or "confirm" on visible-test. */
export function phaseFits(cell: string, split: string, phase: string): boolean {
  if (cell === "control") return phase === "control";
  return split === "dev" ? phase === "screen" : phase === "selection" || phase === "confirm";
}

/** One run folder's spend record: usd is its known plus unknown cost, or its budget while it has no totals (final false). */
export interface RunSpend { run_id: string; usd: number; final: boolean }
export type Snapshot = { ok: true; runs: Map<string, RunSpend>; total: number } | { ok: false; reason: string };

const amount = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Every run folder under runsDir, each run.json read once (through `read`) and validated: its embedded run id is the
 * folder's name (the writer names each folder after its run); with totals, a terminal record (a status other than
 * "running" and an end time) with finite nonnegative cost_usd and cost_unknown_usd; without totals, a finite
 * nonnegative budget_usd, which it counts at (its calls may be billed). Any folder that fails makes the whole snapshot
 * fail, with a reason naming the folder and a reason code only.
 */
export function spendSnapshot(runsDir: string, read: (path: string) => string = (p) => readFileSync(p, "utf8")): Snapshot {
  const runs = new Map<string, RunSpend>();
  if (!existsSync(runsDir)) return { ok: true, runs, total: 0 };
  const bad: string[] = [];
  for (const name of readdirSync(runsDir).filter((n) => n.startsWith("run-")).sort()) {
    let run: Record<string, unknown>;
    try { run = JSON.parse(read(join(runsDir, name, "run.json"))); } catch { bad.push(`${name} (unreadable)`); continue; }
    if (!run || typeof run !== "object" || run.run_id !== name) { bad.push(`${name} (run id is not the folder name)`); continue; }
    const totals = run.totals as Record<string, unknown> | null | undefined;
    if (totals) {
      const known = amount(totals.cost_usd), unknown = amount(totals.cost_unknown_usd);
      if (known === null || unknown === null) { bad.push(`${name} (invalid totals)`); continue; }
      if (run.status === "running" || typeof run.ended_at !== "string") { bad.push(`${name} (totals on a record that has not ended)`); continue; }
      runs.set(name, { run_id: run.run_id, usd: known + unknown, final: true });
    } else {
      const budget = amount(run.budget_usd);
      if (budget === null) { bad.push(`${name} (no totals and no budget)`); continue; }
      runs.set(name, { run_id: run.run_id, usd: budget, final: false });
    }
  }
  if (bad.length) return { ok: false, reason: `run metadata unreadable or invalid: ${bad.join(", ")}` };
  return { ok: true, runs, total: [...runs.values()].reduce((a, r) => a + r.usd, 0) };
}

export type Settlement = { ok: true; added: number } | { ok: false; reason: string };

/**
 * What an invocation may settle: the summed totals of the runs it launched (their ids, taken at each run's start), from
 * one strict snapshot. It settles only when each launched id is unique and has exactly one folder of that name with a
 * terminal record and valid totals, no other run folder appeared, and every run present at launch (`before`) is
 * unchanged. In every other case it defers, and the reservation stays counted at its full amount: never settle below
 * the reservation on doubt.
 */
export function settlement(runsDir: string, before: ReadonlyMap<string, RunSpend>, launched: readonly string[], read?: (path: string) => string): Settlement {
  const snap = spendSnapshot(runsDir, read);
  if (!snap.ok) return snap;
  if (new Set(launched).size !== launched.length) return { ok: false, reason: "a run id was launched twice" };
  const byId = snap.runs;
  const missing = launched.filter((id) => !byId.has(id));
  if (missing.length) return { ok: false, reason: `launched runs without a run folder: ${missing.join(", ")}` };
  const open = launched.filter((id) => !byId.get(id)!.final);
  if (open.length) return { ok: false, reason: `launched runs without durable totals: ${open.join(", ")}` };
  const changed = [...before.entries()].filter(([name, r]) => { const now = snap.runs.get(name); return !now || now.run_id !== r.run_id || Math.abs(now.usd - r.usd) > 1e-9; }).map(([name]) => name);
  if (changed.length) return { ok: false, reason: `earlier runs vanished or changed: ${changed.join(", ")}` };
  const ids = new Set(launched);
  const stray = [...snap.runs.keys()].filter((name) => !before.has(name) && !ids.has(name));
  if (stray.length) return { ok: false, reason: `run folders this invocation did not launch: ${stray.join(", ")}` };
  return { ok: true, added: launched.reduce((a, id) => a + byId.get(id)!.usd, 0) };
}

/** What the driver writes and settles on the shared ledger: the parts of reserveSharedLocal's result it uses. */
export interface Reserved { reservation: { ref: string }; settle(usd: number): Promise<void> }

/**
 * Closes an invocation's reservation and returns its exit code (0 when settled and recorded). A settlement that is not
 * ok leaves the reservation open (4). A ledger that refuses the settlement leaves it open too (4), reported apart from
 * a receipt that could not be written after the ledger did settle (5). Error output carries error names, never text.
 */
export async function closeReservation(shared: Reserved, s: Settlement, receipt: (o: Record<string, unknown>) => void, log: (line: string) => void = console.error): Promise<number> {
  const ref = shared.reservation.ref;
  if (!s.ok) {
    log(`SETTLEMENT DEFERRED; the reservation ${ref} stays counted at its full amount: ${s.reason}`);
    try { receipt({ kind: "settle_deferred", ref, reason: s.reason }); } catch (e) { log(`RECEIPT NOT WRITTEN (settle_deferred): ${(e as Error).name}`); }
    return 4;
  }
  const usd = Math.round(s.added * 1e6) / 1e6;
  try { await shared.settle(s.added); }
  catch (e) {
    log(`SHARED LEDGER SETTLEMENT FAILED; the reservation ${ref} stays counted at its full amount: ${(e as Error).name}`);
    try { receipt({ kind: "settle_failed", ref, usd, error: (e as Error).name }); } catch (w) { log(`RECEIPT NOT WRITTEN (settle_failed): ${(w as Error).name}`); }
    return 4;
  }
  try { receipt({ kind: "settle", ref, usd }); return 0; }
  catch (e) { log(`RECEIPT NOT WRITTEN; the ledger did settle ${usd} for ${ref}: ${(e as Error).name}`); return 5; }
}

/** A sink that hands each run's id and configuration hash to `onStart` at run.start, before any model call. */
export function launchSink(onStart: (run_id: string, config_hash: string) => void): Sink {
  return {
    write: (e: ObsEvent) => { if (e.event === "run.start") onStart(e.run_id, String(e.attributes["clarity.config_hash"] ?? "")); },
    flush: async () => {},
  };
}

/** The names under `data` the driver writes through, none of which may be a symbolic link (it could point into the repo). */
export function linkedPaths(data: string): string[] {
  return ["runs", "runs-mock", "ledger-receipts.jsonl", "mock-receipts.jsonl", "round.lock"].filter((n) => { try { return lstatSync(join(data, n)).isSymbolicLink(); } catch { return false; } });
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
  const links = linkedPaths(data);
  if (links.length) throw new Error(`--data holds symbolic links the driver would write through: ${links.join(", ")}`);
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
  const snapshot = () => {
    const s = spendSnapshot(paidRuns);
    if (!s.ok) throw new Error(`spend cannot be counted: ${s.reason}`);
    return s;
  };
  const release = holdRound(data);
  let first: ReturnType<typeof snapshot>;
  try { first = snapshot(); } catch (e) { release(); throw e; }
  const start = first.total;
  const before = new Map(first.runs);
  const launched: string[] = [];
  let shared: Awaited<ReturnType<typeof reserveSharedLocal>> | null = null;
  const receipt = (o: Record<string, unknown>) => appendFileSync(join(data, mock ? "mock-receipts.jsonl" : "ledger-receipts.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), cell: name, split, phase, ...o })}\n`);
  if (!mock) {
    try { shared = await reserveSharedLocal(`cost-tune:${name}:${split}`, Math.max(0, COST_TUNE_CAP_USD - start)); }
    catch (e) { release(); throw e; }
  }
  const ref = shared?.reservation.ref ?? "mock";
  const sha = gitSha();
  let stopped: string | null = null;
  // From here every exit goes through the settlement below: a failure before any launch settles the unused reservation at zero.
  try {
    if (shared) {
      try { receipt({ kind: "reserve", ref, usd: shared.reservation.parts.run, experiment_logged_usd: start }); }
      catch (e) { console.error(`RECEIPT NOT WRITTEN (reserve ${ref}): ${(e as Error).name}`); throw e; }
    }
    for (let i = 0; i < repeat; i++) {
      let spent = 0;
      if (!mock) { try { spent = snapshot().total; } catch (e) { stopped = (e as Error).message; break; } }
      const maxUsd = Math.min(RUN_MAX_USD, COST_TUNE_CAP_USD - spent);
      if (!mock && maxUsd <= 0.05) { stopped = `experiment cap: logged $${spent.toFixed(4)} leaves $${maxUsd.toFixed(2)} of $${COST_TUNE_CAP_USD}`; break; }
      const proto = cellPrototype(name, maxUsd, mock);
      const hash = await configHash(proto, sha);
      // At run.start, before the first model call: the id is kept for settlement and written to the launch receipt.
      const onStart = (run_id: string, config_hash: string) => {
        launched.push(run_id);
        receipt({ kind: "launch", ref, run_id, config_hash: config_hash || hash });
      };
      const sink = new BundleSink(runsDir);
      const r = await runPrototype(proto, { world, recorder: new Recorder({ sinks: [launchSink(onStart), sink] }), entities, split, git_sha: sha, client, repeat: i + 1 });
      receipt({ kind: "run", ref, run_id: r.run_id, config_hash: hash });
      const s = r.stats;
      console.log(`${name} ${split} #${i + 1} ${r.run_id}: ${s.entities} deals, ${s.findings} findings, ${s.model_calls} calls, $${s.cost_usd.toFixed(4)}${s.cost_unknown_usd ? ` (+$${s.cost_unknown_usd.toFixed(4)} unknown)` : ""}`);
    }
  } finally {
    const s = mock ? null : settlement(paidRuns, before, launched);
    if (shared && s) process.exitCode = (await closeReservation(shared, s, receipt)) || process.exitCode;
    release();
    console.log(`${name} ${split} ${phase}: ${!s ? "mock, nothing settled" : s.ok ? `added $${s.added.toFixed(4)}` : `not settled (${s.reason})`}${stopped ? `; stopped: ${stopped}` : ""}`);
  }
  if (stopped && !process.exitCode) process.exitCode = 3;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
