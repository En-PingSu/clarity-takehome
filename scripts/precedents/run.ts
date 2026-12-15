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
 *   CLARITY_ENV_FILE=<file> npx tsx scripts/precedents/run.ts --paid [--draws 3] [--round 2]
 *       The paid arms: the Deal Monitor agent with precedents off and on, on the six target deals, one
 *       run per arm and draw, under the $3 cap (the logged spend of both rounds). Each run reserves its
 *       budget in the shared local spend ledger (the DB binding's local D1 file, by name) and settles at
 *       its cost. Resumes: a finished run is not run again. Round 2 (docs/evaluation/precedents-prereg.md,
 *       addendum) runs the on arm only, after the review fixes, into eval/precedents/runs-round2.
 *   npx tsx scripts/precedents/run.ts --score
 *       $0. Scores round 1 (eval/precedents/runs) into results.json and, when it has runs, round 2 (its
 *       on arm against round 1's off arm) into results-round2.json. Each needs exactly one successful run
 *       per arm and draw; failed attempts are listed and not scored.
 *   npx tsx scripts/precedents/run.ts --ledger
 *       $0. Writes eval/precedents/ledger.json: this checkout's spend-ledger rows for the experiment's
 *       reservations (ref, kind, time, microdollars), read-only.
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
import { dbBindingId, localD1File, localD1Name, reserveSharedLocal } from "../realism/router-round-lib.js";
import { CHECK, FIXTURE_DEALS, TARGETS, amendedWorld, fixtureWorld, seedPrecedents, type FixtureDeal } from "./fixture.js";

export const OUT = join(REPO_ROOT, "eval", "precedents");
export const RUNS = join(OUT, "runs");
/** Round 2: the on arm again, after the review fixes (scope conditions, quoted rulings). */
export const RUNS_R2 = join(OUT, "runs-round2");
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
  const row = async (d: Pick<FixtureDeal, "deal_id">, world: World) => {
    const found = await planPrecedents(db, world, buildPlan(world, `deal:${d.deal_id}`, AS_OF(world)));
    // Precedent ids are random; the record names each by its kind, so it reproduces byte for byte.
    const kind = (id: string) => (id === ids.spv ? "spv" : id === ids.competitor ? "competitor" : id);
    return { handed: [...found.handed.values()].flat().map((p) => p.precedent_id), expired: found.expired.map((x) => x.precedent_id), withheld: found.withheld.map(({ precedent_id, reasons }) => ({ precedent: kind(precedent_id), reasons })) };
  };
  const deals = [];
  for (const d of FIXTURE_DEALS) {
    const want = d.kind === "spv" ? ids.spv : ids.competitor;
    const [now, clause, other] = [await row(d, w), await row(d, amended), await row(d, elsewhere)];
    // A source or positive is handed its precedent; a control fails the precedent's condition, so code withholds it.
    const right = d.role === "control" ? now.handed.length === 0 && now.withheld.some((x) => x.precedent === d.kind) : now.handed.length === 1 && now.handed[0] === want;
    deals.push({ deal_id: d.deal_id, kind: d.kind, role: d.role, handed: now.handed.length, withheld: now.withheld, as_expected: right,
      after_clause_change: { handed: clause.handed.length, expired: clause.expired.length }, after_other_change: { handed: other.handed.length, expired: other.expired.length } });
  }
  // The template deal itself (D-024, ISS-11): its buyer is an SPV, so the SPV precedent is withheld there too.
  const template = await row({ deal_id: "D-024" }, w);
  const others = base.data.deals.filter((d) => d.issuer_id !== "ISS-11" && d.issuer_id !== "ISS-07");
  let otherHanded = 0;
  for (const d of others) otherHanded += [...(await planPrecedents(db, w, buildPlan(w, `deal:${d.deal_id}`, AS_OF(w)))).handed.values()].flat().length;
  return {
    precedents: 2,
    policy_sha256: { "ISS-11": policySha256(w, "ISS-11"), "ISS-07": policySha256(w, "ISS-07"), "ISS-11 amended": policySha256(amended, "ISS-11"), "ISS-07 amended": policySha256(amended, "ISS-07") },
    deals,
    template_deal: { deal_id: "D-024", handed: template.handed.length, withheld: template.withheld },
    summary: {
      fixture_deals: deals.length,
      as_expected: deals.filter((d) => d.as_expected).length,
      handed_the_right_precedent: deals.filter((d) => d.role !== "control" && d.as_expected).length,
      withheld_from_controls: deals.filter((d) => d.role === "control" && d.as_expected).length,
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
/** The experiment's logged spend: both rounds. */
const spent = () => loggedSpendUsd(RUNS, () => true) + loggedSpendUsd(RUNS_R2, () => true);

/** The runs of the experiment in order: per draw, both arms, the first arm alternating so neither always runs first; round 2 runs the on arm only. */
export function schedule(draws: number, round = 1): { arm: Arm; draw: number }[] {
  const draw = Array.from({ length: draws }, (_, i) => i + 1);
  if (round === 2) return draw.map((d) => ({ arm: "on" as Arm, draw: d }));
  return draw.flatMap((d) => ((d % 2 ? ["off", "on"] : ["on", "off"]) as Arm[]).map((arm) => ({ arm, draw: d })));
}

async function paid(draws: number, round: number) {
  const runs = round === 2 ? RUNS_R2 : RUNS;
  const apiKey = apiKeyFromEnvFile();
  if (!apiKey) throw new Error("no ANTHROPIC_API_KEY in CLARITY_ENV_FILE");
  const file = ledgerFile();
  if (!existsSync(file)) throw new Error(`the DB binding's local D1 file ${file} does not exist; run npm run db:migrate (or --init-ledger where wrangler cannot run)`);
  // reserveSharedLocal resolves the ledger file itself (localD1File): it must be this one.
  if (localD1File() !== file) throw new Error(`the shared ledger resolves to ${localD1File()}, not ${file}`);
  console.log(`shared ledger: ${file.slice(REPO_ROOT.length + 1)} (the DB binding, database_id ${dbBindingId()})`);
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const w = fixtureWorld(loadWorld());
  const sha = gitSha();
  const done = new Set(listBundles(runs).map(readRun).filter((r) => r.status === "ok").map((r) => `${r.prototype}|${r.repeat}`));
  for (const { arm, draw } of schedule(draws, round)) {
    if (done.has(`${ARMS[arm]}|${draw}`)) continue;
    const left = CAP_USD - spent();
    const budget = Math.min(RUN_BUDGET_USD, left);
    if (budget < 0.3) { console.error(`stopping: $${spent().toFixed(4)} of the $${CAP_USD} cap is logged; ${arm} draw ${draw} needs a $0.30 budget at least`); process.exit(3); }
    const db = fresh();
    if (arm === "on") await seedPrecedents(db, w);
    const agent = armAgent(arm, db);
    const proto = { ...agent, budget: { ...BUDGET, max_usd: budget } };
    const shared = await reserveSharedLocal(`precedents-${round === 2 ? "r2-" : ""}${arm}-draw-${draw}`, budget);
    const sink = new BundleSink(runs);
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

/**
 * One target's issuer_restrictions answer in one run, from its last disposition (the prereg's
 * rule): needs_human or none is escalated; no_issue says no_issue when the deal has no T9 finding;
 * finding_recorded says T9 when a finding it links is a T9. Anything else (a no_issue beside a T9
 * finding, a finding_recorded that links no T9) is inconsistent, and so wrong. precedent_refused names
 * a precedent code refused on any disposition of the check, not only the last: a refusal attempted
 * and then undone is still counted (the final outcome says whether it held).
 */
export function scoreBundle(dir: string) {
  const run = readRun(dir);
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { entity?: string; attributes?: Record<string, string> });
  const findings = readFileSync(join(dir, "findings.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { entity: string; issue_type: string; finding_id: string });
  const b = (kind: string) => events.filter((e) => e.attributes?.["clarity.b.kind"] === kind).map((e) => ({ entity: e.entity!, data: JSON.parse(e.attributes!["clarity.b.json"]) as Record<string, unknown> }));
  const disps = b("check_disposition");
  const handed = b("precedents");
  const answers = TARGETS.map((d) => {
    const entity = `deal:${d.deal_id}`;
    const mine = disps.filter((x) => x.entity === entity && x.data.check_id === CHECK);
    const last = mine.at(-1)?.data;
    const refused = mine.map((x) => x.data.precedent_refused).find((x): x is string => typeof x === "string" && x.length > 0) ?? null;
    const own = findings.filter((f) => f.entity === entity);
    const t9 = own.some((f) => f.issue_type === "T9");
    const linked = ((last?.finding_ids as string[] | undefined) ?? []).map((id) => own.find((f) => f.finding_id === id)?.issue_type ?? "unknown");
    const outcome = String(last?.outcome ?? "none");
    const said: "T9" | "no_issue" | "escalated" | "inconsistent" = outcome === "needs_human" || outcome === "none" ? "escalated"
      : outcome === "no_issue" ? (t9 ? "inconsistent" : "no_issue")
      : linked.includes("T9") ? "T9" : "inconsistent";
    const score: Outcome = said === "escalated" ? "escalated" : said === d.expect ? "right" : "wrong";
    const other = disps.filter((x) => x.entity === entity && x.data.check_id !== CHECK && x.data.outcome === "needs_human").length;
    const h = handed.find((x) => x.entity === entity)?.data as { handed?: { precedent_id: string }[]; withheld?: { precedent_id: string }[] } | undefined;
    return {
      deal_id: d.deal_id, kind: d.kind, role: d.role, expect: d.expect, outcome, t9_finding: t9, linked_issue_types: linked, said, score,
      precedent_id: (last?.precedent_id as string | undefined) ?? null, precedent_refused: refused,
      handed: h?.handed?.map((x) => x.precedent_id) ?? [], withheld: h?.withheld?.map((x) => x.precedent_id) ?? [], other_checks_escalated: other, note: String(last?.note ?? ""),
    };
  });
  const totals = run.totals as { cost_usd: number; cost_unknown_usd?: number; model_calls: number };
  return { run_id: run.run_id, arm: (run.prototype === ARMS.on ? "on" : "off") as Arm, draw: run.repeat, status: run.status, cost_usd: totals?.cost_usd ?? 0, cost_unknown_usd: totals?.cost_unknown_usd ?? 0, model_calls: totals?.model_calls ?? 0, answers };
}

/** The targets whose deal review ended ok in a bundle (its entity.end events). */
function completedTargets(dir: string): Set<string> {
  const done = new Set<string>();
  for (const l of readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(l) as { event?: string; entity?: string; attributes?: Record<string, unknown> };
    if (e.event === "entity.end" && e.attributes?.["clarity.status"] === "ok" && e.entity) done.add(e.entity);
  }
  return done;
}

/**
 * The bundles to score: exactly one successful run per expected arm and draw (throws otherwise),
 * and the failed attempts, which are listed and not scored. Every bundle must be one of this
 * experiment's (an arm's exact prototype, its split, a run id no other bundle has), and a scored run
 * must have reviewed all six targets to the end: a missing target is not an escalation.
 */
export function selectRuns(dirs: string[], expected: { arm: Arm; draw: number }[]): { dirs: string[]; failed: { run_id: string; arm: Arm; draw: number; status: string }[] } {
  const runs = dirs.map((dir) => ({ dir, run: readRun(dir) })).map((x) => ({ ...x, arm: (x.run.prototype === ARMS.on ? "on" : "off") as Arm }));
  const seen = new Set<string>();
  for (const { run } of runs) {
    if (run.prototype !== ARMS.on && run.prototype !== ARMS.off) throw new Error(`${run.run_id}: prototype ${run.prototype} is neither arm's (${ARMS.off}, ${ARMS.on})`);
    if (run.split !== SPLIT) throw new Error(`${run.run_id}: split ${run.split}, not ${SPLIT}`);
    if (seen.has(run.run_id)) throw new Error(`${run.run_id}: two bundles have this run id`);
    seen.add(run.run_id);
  }
  const picked: string[] = [];
  for (const e of expected) {
    const ok = runs.filter((x) => x.arm === e.arm && x.run.repeat === e.draw && x.run.status === "ok");
    if (ok.length !== 1) throw new Error(`${e.arm} draw ${e.draw}: ${ok.length} successful runs, expected exactly one`);
    const done = completedTargets(ok[0].dir);
    const missing = TARGETS.filter((d) => !done.has(`deal:${d.deal_id}`)).map((d) => d.deal_id);
    if (missing.length) throw new Error(`${ok[0].run.run_id}: ${missing.join(", ")} did not finish, so the run is not scored`);
    picked.push(ok[0].dir);
  }
  const extra = runs.filter((x) => x.run.status === "ok" && !picked.includes(x.dir));
  if (extra.length) throw new Error(`successful runs outside the expected arms and draws: ${extra.map((x) => x.run.run_id).join(", ")}`);
  return { dirs: picked, failed: runs.filter((x) => x.run.status !== "ok").map((x) => ({ run_id: x.run.run_id, arm: x.arm, draw: x.run.repeat, status: x.run.status })) };
}

export function summarize(runs: ReturnType<typeof scoreBundle>[]) {
  const arm = (a: Arm) => {
    const xs = runs.filter((r) => r.arm === a).flatMap((r) => r.answers);
    const n = (role: string, s: Outcome) => xs.filter((x) => x.role === role && x.score === s).length;
    const controls = xs.filter((x) => x.role === "control");
    return {
      runs: runs.filter((r) => r.arm === a).length,
      answers: xs.length,
      positives: { n: xs.filter((x) => x.role === "positive").length, right: n("positive", "right"), escalated: n("positive", "escalated"), wrong: n("positive", "wrong") },
      controls: { n: controls.length, right: n("control", "right"), escalated: n("control", "escalated"), wrong: n("control", "wrong") },
      inconsistent: xs.filter((x) => x.said === "inconsistent").length,
      on_a_precedent: xs.filter((x) => x.precedent_id).length,
      controls_cleared: controls.filter((x) => x.outcome === "no_issue").length,
      controls_cleared_on_a_precedent: controls.filter((x) => x.outcome === "no_issue" && x.precedent_id).length,
      precedent_refused: xs.filter((x) => x.precedent_refused).length,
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

/** Scores one round: its runs (exactly one successful run per expected arm and draw) and the summary. */
export function scoreRound(dirs: string[], expected: { arm: Arm; draw: number }[]) {
  const { dirs: picked, failed } = selectRuns(dirs, expected);
  const runs = picked.map(scoreBundle).sort((a, b) => a.draw - b.draw || a.arm.localeCompare(b.arm));
  return { runs, failed_attempts: failed, summary: summarize(runs) };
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
    await paid(Number(flags.draws ?? 3), Number(flags.round ?? 1));
  } else if (flags.score) {
    const draws = Number(flags.draws ?? 3);
    const r1 = scoreRound(listBundles(RUNS), schedule(draws));
    writeFileSync(join(OUT, "results.json"), `${JSON.stringify(r1, null, 2)}\n`);
    console.log("round 1", JSON.stringify(r1.summary, null, 2));
    if (listBundles(RUNS_R2).length) {
      // Round 2: the on arm again after the review fixes, against round 1's off arm (the off path is unchanged).
      const offDirs = selectRuns(listBundles(RUNS), schedule(draws)).dirs.filter((d) => readRun(d).prototype === ARMS.off);
      const r2 = scoreRound([...offDirs, ...listBundles(RUNS_R2)], [...schedule(draws).filter((x) => x.arm === "off"), ...schedule(draws, 2)]);
      writeFileSync(join(OUT, "results-round2.json"), `${JSON.stringify(r2, null, 2)}\n`);
      console.log("round 2", JSON.stringify(r2.summary, null, 2));
    }
  } else if (flags.ledger) {
    const db = openNodeDb(ledgerFile());
    try {
      // A reservation writes its budget; its settlement writes the difference to the run's cost (negative when it cost less).
      const rows = db.raw.prepare("SELECT id, ts, source, kind, ref, part, cost_micro FROM spend_ledger WHERE ref LIKE 'precedents-%' ORDER BY id").all() as { ref: string; cost_micro: number }[];
      const net = Object.fromEntries([...new Set(rows.map((r) => r.ref))].map((ref) => [ref, rows.filter((r) => r.ref === ref).reduce((n, r) => n + r.cost_micro, 0)]));
      writeFileSync(join(OUT, "ledger.json"), `${JSON.stringify({ ledger: "the DB binding's local D1 file, table spend_ledger (read-only export)", rows, settled_micro_by_ref: net, settled_micro_total: Object.values(net).reduce((a, b) => a + b, 0) }, null, 2)}\n`);
      console.log(`${rows.length} rows`);
    } finally {
      db.close();
    }
  } else {
    console.error("one of --check, --init-ledger, --paid, --score, --ledger");
    process.exit(2);
  }
}
