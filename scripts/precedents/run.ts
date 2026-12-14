/**
 * The reviewer-precedents measurement (docs/evaluation/precedents-prereg.md) on the code-built fixture
 * (scripts/precedents/fixture.ts). Records go to eval/precedents/.
 *
 *   npx tsx scripts/precedents/run.ts --check
 *       $0. Seeds the two precedents, then checks in code which deals they are handed to, and that both
 *       expire when the issuer's policy text changes. Writes eval/precedents/handing.json.
 *   npx tsx scripts/precedents/run.ts --init-ledger
 *       Creates this checkout's local D1 file for wrangler.toml's DB binding, as `npm run db:migrate`
 *       would (every migration, and wrangler's d1_migrations rows), for a sandbox where wrangler's local
 *       proxy cannot listen. Refuses if the file exists.
 *   CLARITY_ENV_FILE=<file> npx tsx scripts/precedents/run.ts --paid [--draws 3]
 *       The paid arms: the Deal Monitor agent with precedents off and on, on the six target deals, one
 *       run per arm and draw, under the $3 cap. Each run reserves its budget in the shared local spend
 *       ledger (the DB binding's local D1 file, by name) and settles at its cost. Resumes: a finished
 *       run is not run again.
 *   npx tsx scripts/precedents/run.ts --score
 *       $0. Scores the bundles in eval/precedents/runs; writes eval/precedents/results.json.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype, type Prototype } from "../../src/harness/harness.js";
import { BundleSink } from "../../src/obs/node-sinks.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { Recorder } from "../../src/obs/recorder.js";
import { NODE_INDEXES, PROTO_B } from "../../src/prototypes/proto-b/agent.js";
import { B_MODEL, BUDGET, makeB } from "../../src/prototypes/proto-b/core.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { planPrecedents, policySha256 } from "../../src/prototypes/proto-b/precedents.js";
import { REPO_ROOT, loadWorld } from "../../src/world/load-node.js";
import type { World } from "../../src/world/world.js";
import { gitSha, listBundles, loggedSpendUsd, parseArgs } from "../lib/common.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { dbBindingId, localD1Name, reserveSharedLocal } from "../realism/router-round-lib.js";
import { CHECK, FIXTURE_DEALS, TARGETS, amendedWorld, fixtureWorld, seedPrecedents, type FixtureDeal } from "./fixture.js";

export const OUT = join(REPO_ROOT, "eval", "precedents");
export const RUNS = join(OUT, "runs");
/** The experiment's cap (prereg): no run starts unless the logged spend plus its budget stays within it. */
export const CAP_USD = 3;
/** One run's budget: six deals at about $0.03 each, with room for retries. */
const RUN_BUDGET_USD = 0.6;
const SPLIT = "precedents-fixture";
const ARMS = { off: "proto-b", on: "proto-b-precedents" } as const;
type Arm = keyof typeof ARMS;

const fresh = () => openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
const AS_OF = (w: World) => w.manifest.as_of_date;

/** The agent of one arm: precedents off is the submission's agent unchanged; on reads them from `db`. */
export function armAgent(arm: Arm, db?: Parameters<typeof makeB>[0]["precedents"]): Prototype {
  if (arm === "off") return PROTO_B;
  return makeB({ id: ARMS.on, system: "B", model: B_MODEL, precedents: db }, NODE_INDEXES);
}

// ---- $0: handing and expiry ----------------------------------------------------------------------

export async function handingCheck(base: World) {
  const w = fixtureWorld(base);
  const db = fresh();
  const ids = await seedPrecedents(db, w);
  const amended = amendedWorld(w);
  const elsewhere = amendedWorld(w, { section: "1.1" });
  const row = async (d: FixtureDeal, world: World) => {
    const found = await planPrecedents(db, world, buildPlan(world, `deal:${d.deal_id}`, AS_OF(world)));
    return { handed: [...found.handed.values()].flat().map((p) => p.precedent_id), expired: found.expired.map((x) => x.precedent_id) };
  };
  const deals = [];
  for (const d of FIXTURE_DEALS) {
    const want = d.kind === "spv" ? ids.spv : ids.competitor;
    const [now, clause, other] = [await row(d, w), await row(d, amended), await row(d, elsewhere)];
    deals.push({ deal_id: d.deal_id, kind: d.kind, role: d.role, handed: now.handed.length, handed_right: now.handed.length === 1 && now.handed[0] === want,
      after_clause_change: { handed: clause.handed.length, expired: clause.expired.length }, after_other_change: { handed: other.handed.length, expired: other.expired.length } });
  }
  const others = base.data.deals.filter((d) => d.issuer_id !== "ISS-11" && d.issuer_id !== "ISS-07");
  let otherHanded = 0;
  for (const d of others) otherHanded += [...(await planPrecedents(db, w, buildPlan(w, `deal:${d.deal_id}`, AS_OF(w)))).handed.values()].flat().length;
  return {
    precedents: 2,
    policy_sha256: { "ISS-11": policySha256(w, "ISS-11"), "ISS-07": policySha256(w, "ISS-07"), "ISS-11 amended": policySha256(amended, "ISS-11"), "ISS-07 amended": policySha256(amended, "ISS-07") },
    deals,
    summary: {
      fixture_deals: deals.length,
      handed_the_right_precedent: deals.filter((d) => d.handed_right).length,
      handed_after_clause_change: deals.reduce((n, d) => n + d.after_clause_change.handed, 0),
      expired_after_clause_change: deals.filter((d) => d.after_clause_change.expired === 1).length,
      handed_after_other_section_change: deals.reduce((n, d) => n + d.after_other_change.handed, 0),
      other_issuer_deals: others.length,
      handed_to_other_issuer_deals: otherHanded,
    },
  };
}

// ---- the local D1 file of the DB binding ---------------------------------------------------------

/** The database_id of a top-level binding in wrangler.toml. */
function bindingId(binding: string): string {
  const top = readFileSync(join(REPO_ROOT, "wrangler.toml"), "utf8").split(/^\[env\./m)[0];
  const blocks = top.split(/^\[\[d1_databases\]\]\s*$/m).slice(1).map((b) => b.split(/^\[/m)[0]).filter((b) => new RegExp(`^binding\\s*=\\s*"${binding}"\\s*$`, "m").test(b));
  const id = blocks.length === 1 ? /^database_id\s*=\s*"([^"]+)"/m.exec(blocks[0])?.[1] : undefined;
  if (!id) throw new Error(`wrangler.toml has ${blocks.length} top-level ${binding} bindings with a database_id; expected one`);
  return id;
}

/** The DB binding's local D1 file, by name (never the sandbox database's), asserted. */
export function ledgerFile(): string {
  const dir = join(REPO_ROOT, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
  const db = localD1Name(dbBindingId());
  if (db !== localD1Name(bindingId("DB"))) throw new Error("the DB binding's id does not match wrangler.toml");
  if (db === localD1Name(bindingId("SANDBOX_DB"))) throw new Error("the DB and SANDBOX_DB bindings resolve to the same local file");
  return join(dir, `${db}.sqlite`);
}

function initLedger(): string {
  const file = ledgerFile();
  if (existsSync(file)) throw new Error(`${file} exists; not touched`);
  mkdirSync(dirname(file), { recursive: true });
  const db = openNodeDb(file);
  try {
    db.raw.exec(`CREATE TABLE IF NOT EXISTS d1_migrations(\n\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,\n\t\tname       TEXT UNIQUE,\n\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\n)`);
    const dir = join(REPO_ROOT, "migrations");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
      db.raw.exec(readFileSync(join(dir, f), "utf8"));
      db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f);
    }
  } finally {
    db.close();
  }
  return file;
}

// ---- paid arms -------------------------------------------------------------------------------------

const readRun = (dir: string) => JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as Record<string, unknown> & { prototype: string; repeat: number; status: string; run_id: string };
const spent = () => loggedSpendUsd(RUNS, () => true);

/** The runs of the experiment in order: per draw, both arms, the first arm alternating so neither always runs first. */
export function schedule(draws: number): { arm: Arm; draw: number }[] {
  return Array.from({ length: draws }, (_, i) => i + 1).flatMap((draw) => ((draw % 2 ? ["off", "on"] : ["on", "off"]) as Arm[]).map((arm) => ({ arm, draw })));
}

async function paid(draws: number) {
  const apiKey = apiKeyFromEnvFile();
  if (!apiKey) throw new Error("no ANTHROPIC_API_KEY in CLARITY_ENV_FILE");
  const file = ledgerFile();
  if (!existsSync(file)) throw new Error(`the DB binding's local D1 file ${file} does not exist; run npm run db:migrate (or --init-ledger where wrangler cannot run)`);
  console.log(`shared ledger: ${file.slice(REPO_ROOT.length + 1)} (the DB binding, database_id ${dbBindingId()})`);
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const w = fixtureWorld(loadWorld());
  const sha = gitSha();
  const done = new Set(listBundles(RUNS).map(readRun).filter((r) => r.status === "ok").map((r) => `${r.prototype}|${r.repeat}`));
  for (const { arm, draw } of schedule(draws)) {
    if (done.has(`${ARMS[arm]}|${draw}`)) continue;
    const left = CAP_USD - spent();
    const budget = Math.min(RUN_BUDGET_USD, left);
    if (budget < 0.3) { console.error(`stopping: $${spent().toFixed(4)} of the $${CAP_USD} cap is logged; ${arm} draw ${draw} needs a $0.30 budget at least`); process.exit(3); }
    const db = fresh();
    if (arm === "on") await seedPrecedents(db, w);
    const agent = armAgent(arm, db);
    const proto = { ...agent, budget: { ...BUDGET, max_usd: budget } };
    const shared = await reserveSharedLocal(`precedents-${arm}-draw-${draw}`, budget, file);
    const sink = new BundleSink(RUNS);
    let cost = budget; // a run that throws keeps its whole reservation: its real cost is not known
    try {
      const run = await runPrototype(proto, { world: w, recorder: new Recorder({ sinks: [sink] }), entities: TARGETS.map((d) => `deal:${d.deal_id}`), split: SPLIT, git_sha: sha, client, repeat: draw });
      cost = run.stats.cost_usd + run.stats.cost_unknown_usd;
      console.log(`${arm} draw ${draw} ${run.run_id}: ${run.stats.model_calls} model calls, $${run.stats.cost_usd.toFixed(4)}${run.stats.cost_unknown_usd ? ` (+ $${run.stats.cost_unknown_usd.toFixed(4)} unknown)` : ""}`);
    } finally {
      await shared.settle(cost);
      db.close();
    }
  }
  console.log(`logged spend: $${spent().toFixed(4)} of $${CAP_USD}`);
}

// ---- scoring -----------------------------------------------------------------------------------------

type Outcome = "right" | "escalated" | "wrong";

/** One target's issuer_restrictions answer in one run: its last disposition, a T9 finding, and the precedent it rests on. */
export function scoreBundle(dir: string) {
  const run = readRun(dir);
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { entity?: string; attributes?: Record<string, string> });
  const findings = readFileSync(join(dir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { entity: string; issue_type: string });
  const b = (kind: string) => events.filter((e) => e.attributes?.["clarity.b.kind"] === kind).map((e) => ({ entity: e.entity!, data: JSON.parse(e.attributes!["clarity.b.json"]) as Record<string, unknown> }));
  const disps = b("check_disposition");
  const handed = b("precedents");
  const answers = TARGETS.map((d) => {
    const entity = `deal:${d.deal_id}`;
    const last = disps.filter((x) => x.entity === entity && x.data.check_id === CHECK).at(-1)?.data;
    const t9 = findings.some((f) => f.entity === entity && f.issue_type === "T9");
    const outcome = String(last?.outcome ?? "none");
    const said: "T9" | "no_issue" | "escalated" = outcome === "needs_human" || outcome === "none" ? "escalated" : t9 ? "T9" : "no_issue";
    const score: Outcome = said === "escalated" ? "escalated" : said === d.expect ? "right" : "wrong";
    const other = disps.filter((x) => x.entity === entity && x.data.check_id !== CHECK && x.data.outcome === "needs_human").length;
    const h = handed.find((x) => x.entity === entity)?.data as { handed?: { precedent_id: string }[] } | undefined;
    return {
      deal_id: d.deal_id, kind: d.kind, role: d.role, expect: d.expect, outcome, t9_finding: t9, said, score,
      precedent_id: (last?.precedent_id as string | undefined) ?? null, handed: h?.handed?.map((x) => x.precedent_id) ?? [], other_checks_escalated: other, note: String(last?.note ?? ""),
    };
  });
  const totals = run.totals as { cost_usd: number; cost_unknown_usd?: number; model_calls: number };
  return { run_id: run.run_id, arm: run.prototype === ARMS.on ? "on" : "off", draw: run.repeat, status: run.status, cost_usd: totals?.cost_usd ?? 0, cost_unknown_usd: totals?.cost_unknown_usd ?? 0, model_calls: totals?.model_calls ?? 0, answers };
}

export function summarize(runs: ReturnType<typeof scoreBundle>[]) {
  const arm = (a: Arm) => {
    const xs = runs.filter((r) => r.arm === a).flatMap((r) => r.answers);
    const n = (role: string, s: Outcome) => xs.filter((x) => x.role === role && x.score === s).length;
    return {
      runs: runs.filter((r) => r.arm === a).length,
      answers: xs.length,
      positives: { n: xs.filter((x) => x.role === "positive").length, right: n("positive", "right"), escalated: n("positive", "escalated"), wrong: n("positive", "wrong") },
      controls: { n: xs.filter((x) => x.role === "control").length, right: n("control", "right"), escalated: n("control", "escalated"), wrong: n("control", "wrong") },
      on_a_precedent: xs.filter((x) => x.precedent_id).length,
      controls_cleared_on_a_precedent: xs.filter((x) => x.role === "control" && x.precedent_id && x.said === "no_issue").length,
      other_checks_escalated: xs.reduce((s, x) => s + x.other_checks_escalated, 0),
      cost_usd: runs.filter((r) => r.arm === a).reduce((s, r) => s + r.cost_usd + r.cost_unknown_usd, 0),
    };
  };
  const off = arm("off");
  const on = arm("on");
  return {
    off, on,
    escalations_removed: off.positives.escalated - on.positives.escalated,
    wrong_answers_introduced: (on.positives.wrong + on.controls.wrong) - (off.positives.wrong + off.controls.wrong),
  };
}

// ---- main ----------------------------------------------------------------------------------------------

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const { flags } = parseArgs();
  mkdirSync(OUT, { recursive: true });
  if (flags.check) {
    const r = await handingCheck(loadWorld());
    writeFileSync(join(OUT, "handing.json"), `${JSON.stringify(r, null, 2)}\n`);
    console.log(JSON.stringify(r.summary, null, 2));
  } else if (flags["init-ledger"]) {
    console.log(`created ${initLedger().slice(REPO_ROOT.length + 1)}`);
  } else if (flags.paid) {
    await paid(Number(flags.draws ?? 3));
  } else if (flags.score) {
    const runs = listBundles(RUNS).map(scoreBundle).sort((a, b) => a.draw - b.draw || a.arm.localeCompare(b.arm));
    const out = { runs, summary: summarize(runs) };
    writeFileSync(join(OUT, "results.json"), `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out.summary, null, 2));
  } else {
    console.error("one of --check, --init-ledger, --paid, --score");
    process.exit(2);
  }
}
