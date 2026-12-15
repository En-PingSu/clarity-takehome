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
 * never counted). A job counts as done only when its bundle is a complete attempt of this round (attemptProblems):
 * the arm's configuration as this code builds it (system, model, prompt, tools, budget: the config hash recomputed
 * with the bundle's own commit) or as the measured round ran it (MEASURED_CONFIGS), real or mock as asked, this
 * world, exactly the expected deals started and ended ok, the run ended ok with usable totals, every finding line
 * parses, and every deal logged its plan and coverage (and, on the synthetic deals with the flag on, the route and
 * the cross-check). An incomplete attempt is run again; its cost stays in the round's logged spend.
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
import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype, type Prototype } from "../../src/harness/harness.js";
import { canonicalJson } from "../../src/obs/canonical.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { Recorder } from "../../src/obs/recorder.js";
import { PROTO_B, PROTO_B_OWNERSHIP } from "../../src/prototypes/proto-b/agent.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { A, type ObsEvent } from "../../src/obs/events.js";
import { B_JSON, B_KIND } from "../../src/prototypes/proto-b/state.js";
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
 * The measured round's configurations (docs/evaluation/ownership-route.md), by config hash: still accepted if this
 * code's prompt or tools change later, so the archived runs can always be recounted.
 */
export const MEASURED_CONFIGS: Readonly<Record<string, string>> = {
  ef8962b4a7a5227f0e3028ccfc588af914491850e857d2c2d7e2d6917dc755b3: "proto-b",
  b5e57fba2cb132d13004352de4d792fe0dfb222c737685cb8776dfac8fe36994: "proto-b-ownership",
  "086cd5783becb8a3efc27d1c2e0d26be94784792644f23ab8a60e1334b01c873": "proto-b-ownership",
};

/** An arm as this round runs it: its own budget's max_usd, and the scripted stand-in's system name with --mock. */
export function armPrototype(arm: keyof typeof ARMS, maxUsd: number, mock: boolean): Prototype {
  const base = ARMS[arm];
  return { ...base, system: mock ? `${base.system}-mock` : base.system, budget: { ...base.budget!, max_usd: maxUsd } };
}

/** The harness's configHash (src/harness/harness.ts), computed synchronously; a test keeps the two equal. */
export function configHashSync(p: Prototype, git_sha: string): string {
  return createHash("sha256").update(canonicalJson({
    id: p.id, system: p.system, task: p.task, model: p.model, prompt_version: p.prompt_version, prompt_sha256: p.prompt_sha256 ?? null,
    tools: p.tools, budget: p.budget ?? null, config: p.config ?? null, memory: p.memory ?? false, memory_seed: p.memory_seed ?? [], git_sha,
  })).digest("hex");
}

/**
 * What a complete attempt of this round must be: on `dataVersion`, real or `mock`, and reviewing either exactly one
 * of `deals` (a synthetic case; then the flag-on arm must log the route and the cross-check) or, `visible`, exactly
 * the whole visible-test set.
 */
export interface AttemptSpec { dataVersion: string; deals: readonly string[]; visible: boolean; mock: boolean }

/** Why one bundle is not a complete attempt of this round's arm (empty when it is); see the header. */
export function attemptProblems(b: { run: Record<string, unknown>; events: readonly ObsEvent[]; finding_errors?: readonly unknown[] }, spec: AttemptSpec): string[] {
  const out: string[] = [];
  const r = b.run;
  const key = (Object.keys(ARMS) as (keyof typeof ARMS)[]).find((k) => ARMS[k].id === r.prototype);
  if (!key) return [`prototype ${String(r.prototype)} is not an arm of this round`];
  const arm = ARMS[key];
  const system = spec.mock ? `${arm.system}-mock` : arm.system;
  if (r.system !== system) out.push(`system ${String(r.system)}, not ${system}${spec.mock ? " (mock runs)" : ""}`);
  if (r.model !== arm.model) out.push(`model ${String(r.model)}, not ${arm.model}`);
  if (r.prompt_version !== arm.prompt_version) out.push(`prompt ${String(r.prompt_version)}, not ${arm.prompt_version}`);
  if (r.mode !== "eval") out.push(`mode ${String(r.mode)}, not eval`);
  if (r.status !== "ok") out.push(`run status ${String(r.status)}`);
  const budget = Number(r.budget_usd);
  if (spec.visible ? !(budget > 0 && budget <= VISIBLE_MAX_USD) : budget !== DEAL_MAX_USD) out.push(`budget $${String(r.budget_usd)}, not ${spec.visible ? `at most $${VISIBLE_MAX_USD}` : `$${DEAL_MAX_USD}`}`);
  if (r.data_version !== spec.dataVersion) out.push(`world ${String(r.data_version)}, not ${spec.dataVersion}`);
  const config = r.config as { tools?: unknown; entities?: unknown } | undefined;
  if (JSON.stringify(config?.tools) !== JSON.stringify(arm.tools)) out.push(`tools are not ${arm.id}'s`);
  const measured = !spec.mock && MEASURED_CONFIGS[String(r.config_hash)] === arm.id;
  if (!measured && r.config_hash !== configHashSync(armPrototype(key, budget, spec.mock), String(r.git_sha))) out.push(`configuration is neither ${arm.id}'s as this code builds it nor the measured round's (config hash)`);
  const t = r.totals as Record<string, unknown> | undefined;
  const usd = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (!t) out.push("no run totals");
  else if (!usd(t.cost_usd) || !usd(t.cost_unknown_usd ?? 0) || !Number.isInteger(t.model_calls) || (t.model_calls as number) < 1) out.push(`unusable run totals (cost ${String(t.cost_usd)}, ${String(t.model_calls)} model calls)`);
  if (b.finding_errors?.length) out.push(`${b.finding_errors.length} finding lines do not parse`);
  const runEnd = b.events.find((e) => e.event === "run.end");
  if (!runEnd) out.push("the run did not end");
  else if (runEnd.attributes[A.status] !== "ok") out.push(`the run ended ${String(runEnd.attributes[A.status])}`);
  const started = b.events.filter((e) => e.event === "entity.start").map((e) => e.entity!);
  const ended = b.events.filter((e) => e.event === "entity.end").map((e) => e.entity!);
  const want = spec.visible ? [...spec.deals].sort() : null;
  if (!started.length) out.push("no deal started");
  else if (want ? JSON.stringify([...started].sort()) !== JSON.stringify(want) : started.length !== 1 || !spec.deals.includes(started[0])) out.push(`deals ${started.join(", ")}, not ${want ? "the visible-test set" : "one deal of this split"}`);
  if (config?.entities !== (want ? want.length : 1)) out.push(`declares ${String(config?.entities)} deals`);
  for (const ent of ended) if (!started.includes(ent)) out.push(`${ent} ended without starting`);
  const logged = (ent: string, kind: string) => b.events.some((e) => e.entity === ent && e.event === "log" && e.attributes[B_KIND] === kind && typeof e.attributes[B_JSON] === "string");
  for (const ent of started) {
    const end = b.events.find((e) => e.event === "entity.end" && e.entity === ent);
    if (!end) out.push(`${ent} did not end`);
    else if (end.attributes[A.status] !== "ok") out.push(`${ent} ended ${String(end.attributes[A.status])}`);
    for (const kind of ["plan", "coverage"]) if (!logged(ent, kind)) out.push(`${ent} logged no ${kind}`);
    if (!spec.visible && arm === ARMS.on) {
      if (!logged(ent, "ownership_route")) out.push(`${ent} logged no route`);
      if (!logged(ent, "ownership_check")) out.push(`${ent} logged no cross-check`);
    }
  }
  return out;
}

/** The (prototype, split, first entity) of every complete attempt under `runsDir`. */
function done(runsDir: string, spec: AttemptSpec): Set<string> {
  const out = new Set<string>();
  for (const dir of listBundles(runsDir)) {
    const b = loadBundle(dir);
    if (attemptProblems(b, spec).length) continue;
    out.add(`${String(b.run.prototype)}|${String(b.run.split)}|${b.events.find((e) => e.event === "entity.start")?.entity ?? ""}`);
  }
  return out;
}

/**
 * Takes the round's lock (<data>/round.lock), then reads the logged spend and the done set. A second invocation on
 * the same data folder fails here, before it reads or reserves anything; release() is called when the first ends.
 */
export function openRound(data: string, runsDir: string, spec: AttemptSpec): { release: () => void; start: number; seen: Set<string> } {
  const release = holdRound(data);
  try {
    return { release, start: loggedSpendUsd(runsDir, () => true), seen: done(runsDir, spec) };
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
  const visibleDeals = loadSplits()["visible-test"].deals.map((d) => `deal:${d}`);
  const spec: AttemptSpec = { dataVersion: world.manifest.data_version, deals: phase === "visible" ? visibleDeals : [...new Set(jobs.map((j) => j.entity))], visible: phase === "visible", mock };
  const { release, start, seen } = openRound(data, runsDir, spec);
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
      const entities = phase === "visible" ? visibleDeals : [j.entity];
      const key = `${base.id}|${SPLITS[phase]}|${entities[0]}`;
      if (seen.has(key)) continue;
      const spent = logged();
      const maxUsd = phase === "visible" ? Math.min(j.maxUsd, ROUND_GUARD_USD - spent) : j.maxUsd;
      if (!mock && (maxUsd <= 0.05 || spent + maxUsd > ROUND_GUARD_USD)) { stopped = `round guard: logged $${spent.toFixed(4)} + this run's $${maxUsd.toFixed(2)} would pass $${ROUND_GUARD_USD}`; break; }
      const proto = armPrototype(j.arm, maxUsd, mock);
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
