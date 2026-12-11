/**
 * Run a registered prototype over a split and write a run bundle to runs/<run_id>/.
 *
 *   npm run agent -- --prototype baseline --split dev
 *   npm run agent -- --prototype baseline --split visible-test --repeat 3
 *   CLARITY_HOLDOUT_DIR=/path/outside/repo npm run agent -- --prototype proto-b --split holdout
 *
 * Holdout runs (the headline unseen number) require a clean git tree, pre-register
 * the frozen configuration hash in the audit log (local D1) before the run starts,
 * and refuse to run the same configuration twice unless --rerun is given (every
 * run is still reported). Model calls need ANTHROPIC_API_KEY and a prototype that
 * uses ctx.model(); every call is capped and logged with tokens and cost.
 *
 * Key handling: when CLARITY_ENV_FILE is set, the key is read only from that file
 * (a KEY=value env file) and handed to the SDK client; it is never printed, logged or
 * copied into process.env. Prototypes with model "mock-scripted" (B-mock) get the
 * scripted stand-in client instead and cost nothing.
 * --max-total-usd N refuses to start when this prototype's logged runs (runs/) have
 * already spent N dollars, and caps this run's spend at what is left. Logged spend is each bundle's
 * known plus unknown cost, and a bundle that never reached run.end counts at its budget
 * (scripts/lib/common.ts, bundleSpendUsd); C's task-group cap counts the same way.
 * --mock-model runs any model prototype against A's recorded-shape mock client (no API
 * calls); the run's system is "<system>-mock" so it is never scored as the real column.
 * A run that calls a real model reserves its spend cap in the shared spend ledger (the local D1
 * table spend_ledger, scripts/lib/spend-ledger.ts) before it starts and settles at its real cost
 * when it ends. It refuses to start when the ledger cannot be read (run `npm run db:migrate`), or
 * when this month's ledger total plus the run's cap would pass the ledger's cap (the local Worker's
 * MONTHLY_SPEND_CAP_USD; --monthly-cap-usd or CLARITY_MONTHLY_CAP_USD can only lower it). It settles
 * at its known cost plus the bounds of calls that may have been billed without an answer.
 * This replaces runs/cost-ledger.jsonl.
 *
 * Realism tests (docs/evaluation/realism.md) run a modified copy of the world kept
 * outside the repo: --world-dir <dir> loads that world instead of data/world, --split
 * still picks the entities, --split-name labels the run (so it is never scored as the
 * clean split), and --runs-dir writes the bundle and the
 * --max-total-usd accounting outside the repo. All three are required together.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../src/harness/harness.js";
import { MOCK_CLIENTS, PROTOTYPES } from "../src/harness/registry.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder } from "../src/obs/recorder.js";
import { holdoutPaths } from "../src/world/holdout.js";
import { loadAnswerKey, loadSplits, loadWorld } from "../src/world/load-node.js";
import { RUNS_DIR as REPO_RUNS_DIR, gitSha, loggedSpendUsd, parseArgs, parseMaxTotalUsd } from "./lib/common.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { withLocalD1 } from "./lib/d1.js";
import { AlreadyRan, preregister } from "./lib/holdout.js";
import { apiKeyFromEnvFile } from "./lib/env-file.js";
import { mockMessagesClient } from "../src/prototypes/proto-a/mock-client.js";
import { DEFAULT_LIMITS } from "../src/obs/budget.js";
import { openScriptLedger, scriptCapOverride, type ScriptLedger } from "./lib/spend-ledger.js";

const { flags } = parseArgs();
let maxTotalUsd: number | null;
let monthlyCapUsd: number | undefined;
try {
  maxTotalUsd = parseMaxTotalUsd(flags["max-total-usd"]);
  monthlyCapUsd = scriptCapOverride(flags["monthly-cap-usd"]);
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}
const id = String(flags.prototype ?? "baseline");
const registered = PROTOTYPES[id];
const p = registered && flags["mock-model"] ? { ...registered, system: `${registered.system}-mock` } : registered;
if (!p) {
  console.error(`unknown prototype ${id}; registered: ${Object.keys(PROTOTYPES).join(", ")}`);
  process.exit(2);
}
const split = String(flags.split ?? "dev");
const worldDir = typeof flags["world-dir"] === "string" ? resolve(flags["world-dir"]) : null;
const outsideRepo = (d: string) => d !== REPO_ROOT && !d.startsWith(REPO_ROOT + sep);
if (worldDir && (typeof flags["split-name"] !== "string" || typeof flags["runs-dir"] !== "string" || !outsideRepo(worldDir) || !outsideRepo(resolve(String(flags["runs-dir"]))) || split === "holdout")) {
  console.error("--world-dir needs --split-name and --runs-dir, both directories outside the repo, and a dev or visible-test --split");
  process.exit(2);
}
const RUNS_DIR = typeof flags["runs-dir"] === "string" ? resolve(flags["runs-dir"]) : REPO_RUNS_DIR;
if (split === "test") {
  console.error(`the 30-deal set is called "visible-test" (its answers are in the repo); the unseen number is --split holdout`);
  process.exit(2);
}
let world;
let entities: string[];
let preregistration: { audit_seq: number; audit_hash: string } | null = null;
const sha = gitSha();

if (split === "holdout") {
  const h = holdoutPaths(p.task);
  if (sha.endsWith("-dirty") && !flags["allow-dirty"]) {
    console.error("holdout runs need a clean, committed configuration (commit first, or pass --allow-dirty and say so in the report)");
    process.exit(2);
  }
  world = loadWorld({ extraDirs: [h.worldDir] });
  const keyText = readFileSync(h.keyPath, "utf8");
  entities = loadAnswerKey(h.keyPath).entities.map((e) => e.entity); // entity ids only; labels never reach the agent
  const reg = await withLocalD1(async (db) => {
    try {
      return await preregister(db, p, sha, keyText, { rerun: Boolean(flags.rerun) });
    } catch (e) {
      if (!(e instanceof AlreadyRan)) throw e;
      console.error(e.message);
      process.exit(2);
    }
  });
  preregistration = { audit_seq: reg.audit_seq, audit_hash: reg.audit_hash };
  console.log(`pre-registered config ${reg.config_hash.slice(0, 12)} at audit seq ${reg.audit_seq}`);
} else if (split === "dev" || split === "visible-test") {
  world = loadWorld(worldDir ? { dir: worldDir } : {});
  const s = loadSplits()[split];
  entities = p.task === "ts" ? s.deals.map((d) => `deal:${d}`) : s.messages.map((m) => `msg:${m}`);
} else {
  console.error(`unknown split ${split}: dev, visible-test or holdout`);
  process.exit(2);
}
if (typeof flags.entities === "string") entities = flags.entities.split(",");


const repeat = Number(flags.repeat ?? 1);
let client: MessagesClient | undefined;
if (p.model === "mock-scripted") client = new MockModelClient(world);
else if (p.model.startsWith("mock-")) client = MOCK_CLIENTS[p.id]?.(); // C-mock scripted stand-in
else if (p.model !== "none" && flags["mock-model"]) client = mockMessagesClient();
else if (p.model !== "none") {
  const envFile = process.env.CLARITY_ENV_FILE;
  const apiKey = envFile ? apiKeyFromEnvFile(envFile) : process.env.ANTHROPIC_API_KEY;
  if (apiKey) client = new Anthropic({ apiKey, maxRetries: 0 }); // callModel retries only answers that are not billed
  else console.error(envFile ? `no ANTHROPIC_API_KEY in CLARITY_ENV_FILE (${existsSync(envFile) ? "the file has no key" : "file missing"}); model calls will fail and entities show as not reviewed` : "ANTHROPIC_API_KEY is not set; model calls will fail and entities show as not reviewed");
}
// Only a real model client spends money; scripted and mock clients never touch the ledger.
const paid = Boolean(client) && !p.model.startsWith("mock-") && !flags["mock-model"];
let ledger: ScriptLedger | null = null;
if (paid) ledger = await openScriptLedger(monthlyCapUsd);
// Both caps count each earlier bundle's known and unknown cost, and a bundle without totals at its
// budget (bundleSpendUsd), so a provider error leaves the same spend counted before and after a resume.
const spentSoFar = () => loggedSpendUsd(RUNS_DIR, (r) => r.prototype === p.id);
/** Logged spend of every earlier run in the prototype's spend group (from the run bundles). */
const groupSpend = (group: string) => loggedSpendUsd(RUNS_DIR, (r) => (r.config as { spend_group?: unknown } | undefined)?.spend_group === group);
const group = typeof p.config?.spend_group === "string" ? p.config.spend_group : null;
const groupCap = Number(p.config?.task_spend_cap_usd ?? Infinity);
for (let i = 0; i < repeat; i++) {
  // Prototype C: refuse a run that could take its spend group over the task cap.
  if (group && client && !p.model.startsWith("mock-")) {
    const spent = groupSpend(group);
    const next = p.budget?.max_usd ?? 5;
    console.log(`spend group ${group}: $${spent.toFixed(4)} logged so far, cap $${groupCap}`);
    if (spent + next > groupCap) {
      console.error(`stopping: one more run (cap $${next}) could take ${group} over its $${groupCap} spend cap`);
      process.exit(3);
    }
  }
  let proto = p;
  if (maxTotalUsd !== null) {
    const spent = spentSoFar();
    const left = maxTotalUsd - spent;
    if (left <= 0.05) {
      console.error(`${p.id} has already spent $${spent.toFixed(4)} of its --max-total-usd ${maxTotalUsd} allowance; not starting repeat ${i + 1}`);
      process.exit(3);
    }
    if (left < (p.budget?.max_usd ?? Infinity)) proto = { ...p, budget: { ...p.budget, max_usd: left } };
  }
  const sink = new BundleSink(RUNS_DIR);
  const reservation = ledger ? await ledger.reserve(`${proto.id}:${split}:repeat-${i + 1}`, proto.budget?.max_usd ?? DEFAULT_LIMITS.max_usd) : null;
  // A run that throws keeps its whole reservation: its real cost is not known.
  const run = await runPrototype(proto, { world, recorder: new Recorder({ sinks: [sink] }), entities, split: typeof flags["split-name"] === "string" && worldDir ? flags["split-name"] : split, git_sha: sha, client, repeat: i + 1, preregistration });
  const s = run.stats;
  // Known cost plus the bounds of calls that may have been billed without an answer.
  if (ledger && reservation) await ledger.settle(reservation, s.cost_usd + s.cost_unknown_usd);
  console.log(`${p.system} ${run.run_id}: ${s.entities} entities, ${s.findings} findings, ${s.drafts} drafts, ${s.tool_calls} tool calls (${s.denied_tool_calls} denied), ${s.model_calls} model calls, $${s.cost_usd.toFixed(4)}${s.cost_unknown_usd > 0 ? ` (+ $${s.cost_unknown_usd.toFixed(4)} unknown)` : ""} ->${sink.bundleDir}`);
}
await ledger?.close();
