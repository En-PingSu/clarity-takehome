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
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { configHash, runPrototype } from "../src/harness/harness.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { appendAudit } from "../src/obs/audit.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder } from "../src/obs/recorder.js";
import { holdoutPaths } from "../src/world/holdout.js";
import { loadAnswerKey, loadSplits, loadWorld } from "../src/world/load-node.js";
import { RUNS_DIR, gitSha, parseArgs } from "./lib/common.js";
import { withLocalD1 } from "./lib/d1.js";

const { flags } = parseArgs();
const id = String(flags.prototype ?? "baseline");
const p = PROTOTYPES[id];
if (!p) {
  console.error(`unknown prototype ${id}; registered: ${Object.keys(PROTOTYPES).join(", ")}`);
  process.exit(2);
}
const split = String(flags.split ?? "dev");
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
  const hash = await configHash(p, sha);
  preregistration = await withLocalD1(async (db) => {
    const prior = await db.prepare("SELECT seq FROM audit_log WHERE action = 'holdout.preregister' AND object_id = ?").bind(hash).first();
    if (prior && !flags.rerun) {
      console.error(`configuration ${hash.slice(0, 12)} already ran on the holdout (audit seq ${(prior as { seq: number }).seq}); pass --rerun to run again (all runs are reported)`);
      process.exit(2);
    }
    const [row] = await appendAudit(db, [{
      ts: new Date().toISOString(), actor_type: "system", actor_id: "holdout-runner", action: "holdout.preregister", object_type: "config", object_id: hash,
      payload: { config_hash: hash, prototype: p.id, system: p.system, model: p.model, prompt_version: p.prompt_version, git_sha: sha, holdout_key_sha256: createHash("sha256").update(keyText).digest("hex") },
    }]);
    return { audit_seq: row.seq, audit_hash: row.hash };
  });
  console.log(`pre-registered config ${hash.slice(0, 12)} at audit seq ${preregistration.audit_seq}`);
} else if (split === "dev" || split === "visible-test") {
  world = loadWorld();
  const s = loadSplits()[split];
  entities = p.task === "ts" ? s.deals.map((d) => `deal:${d}`) : s.messages.map((m) => `msg:${m}`);
} else {
  console.error(`unknown split ${split}: dev, visible-test or holdout`);
  process.exit(2);
}
if (typeof flags.entities === "string") entities = flags.entities.split(",");

const repeat = Number(flags.repeat ?? 1);
const client = process.env.ANTHROPIC_API_KEY && p.model !== "none" ? new Anthropic() : undefined;
for (let i = 0; i < repeat; i++) {
  const sink = new BundleSink(RUNS_DIR);
  const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [sink] }), entities, split, git_sha: sha, client, repeat: i + 1, preregistration });
  const s = run.stats;
  console.log(`${p.system} ${run.run_id}: ${s.entities} entities, ${s.findings} findings, ${s.drafts} drafts, ${s.tool_calls} tool calls (${s.denied_tool_calls} denied), ${s.model_calls} model calls, $${s.cost_usd.toFixed(4)} -> ${sink.bundleDir}`);
}
