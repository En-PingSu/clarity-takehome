/**
 * The ownership route's runs (docs/evaluation/ownership-route-prereg.md). Each run reviews one deal; within a case
 * the arms alternate, flag off (proto-b) then flag on (proto-b-ownership), so a stop leaves complete pairs. A pair
 * already in the runs folder is not run again.
 *
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase smoke   --data <dir outside the repo>
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase test    --data <dir>
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/ownership-route/run.ts --phase visible --data <dir>
 *   npx tsx scripts/ownership-route/run.ts --phase smoke --data <dir> --mock    # the agent's scripted stand-in (mock-client.ts), no API calls
 *
 * <data>/world-cases and <data>/world-visible are built by scripts/ownership-route/world.ts's code on first use and
 * checked file by file against it on every later one (worldDiff). Bundles go to <data>/runs (<data>/runs-mock for
 * --mock; a mock bundle's cost is the stand-in's token count priced at the model's rates, with no API call, and is
 * never counted). A job counts as done only when its bundle is complete (attemptProblems): run and every deal ended
 * ok, totals written, this world and this arm's tools, and on the synthetic deals the cross-check logged. An
 * incomplete attempt is run again; its cost stays in the round's logged spend.
 *
 * Spend: every synthetic deal runs with max_usd $0.30; the visible-test run (flag on only) with the agent's own
 * $2.00, lowered to what is left. Before each run, the round's logged spend (every bundle in <data>/runs, known plus
 * unknown cost, as --max-total-usd counts it) plus that run's max_usd must stay at or under $7.50. Each paid phase
 * reserves the round's remaining headroom in the shared spend ledger (the local D1 spend_ledger of this checkout's
 * DB binding, opened with node:sqlite: scripts/realism/router-round-lib.ts) and settles at what it added, also on an
 * error; a receipt of each goes to <data>/ledger-receipts.jsonl. A settlement that fails exits non-zero (code 4).
 * One invocation at a time: the round's lock (<data>/round.lock) is taken before the logged spend and the done set are
 * read, and released when the invocation ends.
 */
import { appendFileSync, existsSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype, type Prototype } from "../../src/harness/harness.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { Recorder } from "../../src/obs/recorder.js";
import { PROTO_B, PROTO_B_OWNERSHIP } from "../../src/prototypes/proto-b/agent.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { A, type ObsEvent } from "../../src/obs/events.js";
import { B_KIND } from "../../src/prototypes/proto-b/state.js";
import { REPO_ROOT, loadSplits, loadWorld, loadWorldData } from "../../src/world/load-node.js";
import type { World } from "../../src/world/world.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { gitSha, listBundles, loadBundle, loggedSpendUsd, parseArgs } from "../lib/common.js";
import { dbBindingId, holdRound, localD1File, localD1Name, reserveSharedLocal } from "../realism/router-round-lib.js";
import { buildOwnershipWorld, loadRound3, worldDiff, writeWorld } from "./world.js";

export const ROUND_GUARD_USD = 7.5;
export const DEAL_MAX_USD = 0.3;
export const VISIBLE_MAX_USD = 2.0;
export const SMOKE_CASES = ["R3-010", "R3-031", "R3-081"];
export const SPLITS = { smoke: "own-r3-dev", test: "own-r3-test", visible: "visible-test-ownership" } as const;
export const ARMS = { off: PROTO_B, on: PROTO_B_OWNERSHIP } as const;
type Phase = keyof typeof SPLITS;

const outside = (d: string) => d !== REPO_ROOT && !d.startsWith(REPO_ROOT + sep);

/** The world in `dir`, built on first use; refuses one whose files differ in any byte from what world.ts builds now. */
export function worldAt(dir: string, deals: boolean): World {
  const { fx, links } = loadRound3();
  const want = buildOwnershipWorld(loadWorldData(), fx, links, { deals });
  if (!existsSync(join(dir, "manifest.json"))) writeWorld(dir, want);
  const diff = worldDiff(dir, want);
  if (diff.length) throw new Error(`${dir} is not the world world.ts builds (${want.manifest.data_version}): ${diff.join(", ")} differ`);
  return loadWorld({ dir });
}

/**
 * Why one bundle is not a complete attempt of this round's arm on this world (empty when it is): the run and every
 * deal it started ended ok with totals written, the world is `dataVersion`, the tools are the arm's, and, with
 * `cross_check`, every flag-on deal logged the cross-check (each synthetic deal has the T9 check).
 */
export function attemptProblems(b: { run: Record<string, unknown>; events: readonly ObsEvent[] }, dataVersion: string, opts: { cross_check: boolean }): string[] {
  const out: string[] = [];
  const arm = Object.values(ARMS).find((a) => a.id === b.run.prototype);
  if (!arm) return [`prototype ${String(b.run.prototype)} is not an arm of this round`];
  if (b.run.status !== "ok") out.push(`run status ${String(b.run.status)}`);
  if (!b.run.totals) out.push("no run totals");
  if (b.run.data_version !== dataVersion) out.push(`world ${String(b.run.data_version)}, not ${dataVersion}`);
  if (JSON.stringify((b.run.config as { tools?: unknown } | undefined)?.tools) !== JSON.stringify(arm.tools)) out.push(`tools are not ${arm.id}'s`);
  const started = b.events.filter((e) => e.event === "entity.start").map((e) => e.entity!);
  if (!started.length) out.push("no deal started");
  for (const ent of started) {
    const end = b.events.find((e) => e.event === "entity.end" && e.entity === ent);
    if (!end) out.push(`${ent} did not end`);
    else if (end.attributes[A.status] !== "ok") out.push(`${ent} ended ${String(end.attributes[A.status])}`);
    if (opts.cross_check && arm === ARMS.on && !b.events.some((e) => e.entity === ent && e.event === "log" && e.attributes[B_KIND] === "ownership_check")) out.push(`${ent} logged no cross-check`);
  }
  return out;
}

/** The (prototype, split, first entity) of every complete attempt under `runsDir`. */
function done(runsDir: string, dataVersion: string, crossCheck: boolean): Set<string> {
  const out = new Set<string>();
  for (const dir of listBundles(runsDir)) {
    const b = loadBundle(dir);
    if (attemptProblems(b, dataVersion, { cross_check: crossCheck }).length) continue;
    out.add(`${String(b.run.prototype)}|${String(b.run.split)}|${b.events.find((e) => e.event === "entity.start")?.entity ?? ""}`);
  }
  return out;
}

/**
 * Takes the round's lock (<data>/round.lock), then reads the logged spend and the done set. A second invocation on
 * the same data folder fails here, before it reads or reserves anything; release() is called when the first ends.
 */
export function openRound(data: string, runsDir: string, dataVersion: string, crossCheck: boolean): { release: () => void; start: number; seen: Set<string> } {
  const release = holdRound(data);
  try {
    return { release, start: loggedSpendUsd(runsDir, () => true), seen: done(runsDir, dataVersion, crossCheck) };
  } catch (e) { release(); throw e; }
}

/** The DB binding's local D1 file, asserted by name: never SANDBOX_DB's, never picked by count. */
export function ledgerFile(): string {
  const file = localD1File();
  const want = `${localD1Name(dbBindingId())}.sqlite`;
  if (basename(file) !== want) throw new Error(`the ledger file ${basename(file)} is not the DB binding's ${want}`);
  return file;
}

async function main() {
  const { flags } = parseArgs();
  const phase = String(flags.phase) as Phase;
  if (!(phase in SPLITS)) throw new Error("--phase smoke, test or visible");
  if (typeof flags.data !== "string" || !outside(resolve(flags.data))) throw new Error("--data <dir outside the repo> is required");
  const data = resolve(flags.data);
  const mock = Boolean(flags.mock);
  const runsDir = join(data, mock ? "runs-mock" : "runs");
  const world = worldAt(join(data, phase === "visible" ? "world-visible" : "world-cases"), phase !== "visible");
  const { fx } = loadRound3();
  const caseDeal = (id: string) => fx.cases.find((c) => c.case_id === id)!.deal_id;
  const jobs: { arm: keyof typeof ARMS; entity: string; maxUsd: number }[] =
    phase === "visible" ? [{ arm: "on", entity: "", maxUsd: VISIBLE_MAX_USD }]
      : (phase === "smoke" ? SMOKE_CASES.map(caseDeal) : fx.cases.filter((c) => c.split === "test").map((c) => c.deal_id).sort())
        .flatMap((entity) => (["off", "on"] as const).map((arm) => ({ arm, entity, maxUsd: DEAL_MAX_USD })));

  let client: MessagesClient;
  if (mock) client = new MockModelClient(world);
  else {
    const envFile = process.env.CLARITY_ENV_FILE;
    const apiKey = envFile ? apiKeyFromEnvFile(envFile) : undefined;
    if (!apiKey) throw new Error("set CLARITY_ENV_FILE to the key file (the key is read from it and never printed)");
    client = new Anthropic({ apiKey, maxRetries: 0 });
  }

  const logged = () => loggedSpendUsd(runsDir, () => true);
  const { release, start, seen } = openRound(data, runsDir, world.manifest.data_version, phase !== "visible");
  let shared: Awaited<ReturnType<typeof reserveSharedLocal>> | null = null;
  const receipt = (o: Record<string, unknown>) => appendFileSync(join(data, "ledger-receipts.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), phase, binding: "DB", database_id: dbBindingId(), ...o })}\n`);
  if (!mock) {
    try {
      const file = ledgerFile();
      shared = await reserveSharedLocal(`ownership-route:${phase}`, ROUND_GUARD_USD - start, file);
      receipt({ kind: "reserve", file: basename(file), ref: shared.reservation.ref, usd: shared.reservation.parts.run, round_logged_usd: start });
    } catch (e) { release(); throw e; }
  }
  const sha = gitSha();
  let stopped: string | null = null;
  try {
    for (const j of jobs) {
      const base: Prototype = ARMS[j.arm];
      const entities = phase === "visible" ? loadSplits()["visible-test"].deals.map((d) => `deal:${d}`) : [j.entity];
      const key = `${base.id}|${SPLITS[phase]}|${entities[0]}`;
      if (seen.has(key)) continue;
      const spent = logged();
      const maxUsd = phase === "visible" ? Math.min(j.maxUsd, ROUND_GUARD_USD - spent) : j.maxUsd;
      if (!mock && (maxUsd <= 0.05 || spent + maxUsd > ROUND_GUARD_USD)) { stopped = `round guard: logged $${spent.toFixed(4)} + this run's $${maxUsd.toFixed(2)} would pass $${ROUND_GUARD_USD}`; break; }
      const proto: Prototype = { ...base, system: mock ? `${base.system}-mock` : base.system, budget: { ...base.budget!, max_usd: maxUsd } };
      const sink = new BundleSink(runsDir);
      const r = await runPrototype(proto, { world, recorder: new Recorder({ sinks: [sink] }), entities, split: SPLITS[phase], git_sha: sha, client });
      const s = r.stats;
      console.log(`${phase} ${j.arm.padEnd(3)} ${entities.length === 1 ? entities[0] : `${entities.length} deals`} ${r.run_id}: ${s.findings} findings, ${s.model_calls} calls, $${s.cost_usd.toFixed(4)}${s.cost_unknown_usd ? ` (+$${s.cost_unknown_usd.toFixed(4)} unknown)` : ""}; round $${logged().toFixed(4)}`);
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
    console.log(`${phase}: added $${added.toFixed(4)}; round logged $${logged().toFixed(4)} of the $${ROUND_GUARD_USD} guard${stopped ? `; stopped: ${stopped}` : ""}`);
  }
  if (stopped && !process.exitCode) process.exitCode = 3;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
