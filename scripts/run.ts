/**
 * Run a registered prototype over a split and write a run bundle to runs/<run_id>/.
 *
 *   npm run agent -- --prototype baseline --split test
 *   npm run agent -- --prototype proto-b --split dev --repeat 3
 *   npm run agent -- --prototype baseline --split holdout --world-extra data/holdout/world --entities deal:H-001,deal:H-002
 *
 * Model calls need ANTHROPIC_API_KEY and a prototype that uses ctx.model(); every
 * call is capped by the prototype's budget and logged with tokens and cost.
 */
import Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../src/harness/harness.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder } from "../src/obs/recorder.js";
import { loadAnswerKey, loadSplits, loadWorld } from "../src/world/load-node.js";
import { RUNS_DIR, gitSha, parseArgs } from "./lib/common.js";

const { flags, multi } = parseArgs();
const id = String(flags.prototype ?? "baseline");
const p = PROTOTYPES[id];
if (!p) {
  console.error(`unknown prototype ${id}; registered: ${Object.keys(PROTOTYPES).join(", ")}`);
  process.exit(2);
}
const split = String(flags.split ?? "test");
const world = loadWorld({ extraDirs: multi["world-extra"] ?? [] });
let entities: string[];
if (typeof flags.entities === "string") entities = flags.entities.split(",");
else if (split === "dev" || split === "test") {
  const s = loadSplits()[split];
  entities = p.task === "ts" ? s.deals.map((d) => `deal:${d}`) : s.messages.map((m) => `msg:${m}`);
} else if (typeof flags["answer-key"] === "string") {
  // Entity ids only; the labels themselves are never passed to the prototype.
  entities = loadAnswerKey(flags["answer-key"]).entities.map((e) => e.entity);
} else {
  console.error(`split ${split}: pass --entities or --answer-key to list the entities`);
  process.exit(2);
}
const repeat = Number(flags.repeat ?? 1);
const client = process.env.ANTHROPIC_API_KEY && p.model !== "none" ? new Anthropic() : undefined;
const sha = gitSha();
for (let i = 0; i < repeat; i++) {
  const sink = new BundleSink(RUNS_DIR);
  const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [sink] }), entities, split, git_sha: sha, client });
  const s = run.stats;
  console.log(`${p.system} ${run.run_id}: ${s.entities} entities, ${s.findings} findings, ${s.drafts} drafts, ${s.tool_calls} tool calls (${s.denied_tool_calls} denied), ${s.model_calls} model calls, $${s.cost_usd.toFixed(4)} -> ${sink.bundleDir}`);
}
