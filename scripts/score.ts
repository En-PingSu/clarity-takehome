/**
 * Score run bundles against a frozen answer key. Deterministic: same bundles and
 * key give the same scorecard byte for byte.
 *
 *   npm run score                                   # ts/test, latest run of every system
 *   npm run score -- --task cc --split test         # prototype C's set
 *   npm run score -- --latest 3                     # last 3 runs per system (repeats, pass^3)
 *   npm run score -- runs/<id> runs/<id2>           # explicit bundles (grouped by system)
 *   npm run score -- --split holdout --answer-key eval/answer-key/holdout/labels_ts.json --world-extra data/holdout/world
 *
 * Writes eval/scorecards/<task>-<split>.json and .html (or --out <prefix>).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { scorecardPage } from "../src/scorer/html.js";
import { buildScorecard, type RunBundle } from "../src/scorer/score.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../src/world/load-node.js";
import { listBundles, loadBundle, parseArgs } from "./lib/common.js";

const { flags, multi, positional } = parseArgs();
const task = String(flags.task ?? "ts");
const split = String(flags.split ?? "test");
const keyPath = typeof flags["answer-key"] === "string" ? join(REPO_ROOT, flags["answer-key"]) : join(ANSWER_KEY_DIR, split, `labels_${task}.json`);
const keyText = readFileSync(keyPath, "utf8");
const key = loadAnswerKey(keyPath);
const world = loadWorld({ extraDirs: (multi["world-extra"] ?? []).map((d) => join(REPO_ROOT, d)) });
const latest = Number(flags.latest ?? 1);

let bundles: RunBundle[];
if (positional.length) bundles = positional.map((d) => loadBundle(join(REPO_ROOT, d)));
else {
  const keyEntities = new Set(key.entities.map((e) => e.entity));
  const all = listBundles().map(loadBundle).filter((b) => b.run.status !== "running" && String(b.run.split ?? "") === split
    && b.events.some((e) => e.event === "entity.start" && keyEntities.has(e.entity ?? "")));
  const bySystem = new Map<string, RunBundle[]>();
  for (const b of all.sort((a, c) => String(a.run.started_at).localeCompare(String(c.run.started_at)))) bySystem.set(b.run.system, [...(bySystem.get(b.run.system) ?? []), b]);
  bundles = [...bySystem.values()].flatMap((bs) => bs.slice(-latest));
}
if (!bundles.length) {
  console.error(`no run bundles for ${task}/${split}; run one first, e.g. npm run agent -- --prototype baseline --split ${split}`);
  process.exit(1);
}
const order = ["baseline", "A", "B", "C"];
const groups = new Map<string, RunBundle[]>();
for (const b of bundles) groups.set(b.run.system, [...(groups.get(b.run.system) ?? []), b]);
const systems = [...groups.entries()].sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b)).map(([, bs]) => bs);

const sc = buildScorecard(world, key, { path: relative(REPO_ROOT, keyPath), sha256: createHash("sha256").update(keyText).digest("hex") }, systems);
const prefix = typeof flags.out === "string" ? join(REPO_ROOT, flags.out) : join(REPO_ROOT, "eval/scorecards", `${task}-${split}`);
mkdirSync(dirname(prefix), { recursive: true });
writeFileSync(`${prefix}.json`, `${JSON.stringify(sc, null, 2)}\n`);
writeFileSync(`${prefix}.html`, scorecardPage(sc));

const pc = (x: number | null) => (x === null ? "  n/a" : `${(x * 100).toFixed(1).padStart(5)}%`);
console.log(`scorecard ${task}/${split} (${key.labels.length} labels, ${key.entities.length} entities) -> ${relative(REPO_ROOT, prefix)}.{json,html}`);
console.log("system        S1    S2    recall  precis  falseA  evid    cite    $/entity  p95");
for (const c of sc.columns) {
  const h = c.headline;
  console.log(`${c.system.padEnd(12)}  ${h.s1_pass ? "pass" : "FAIL"}  ${h.s2_pass ? "pass" : "FAIL"}  ${pc(h.recall_weighted)}  ${pc(h.precision)}  ${pc(h.false_alarm_rate)}  ${pc(h.evidence_validity)}  ${pc(h.citation_accuracy)}  ${h.cost_per_entity_usd === null ? "n/a" : `$${h.cost_per_entity_usd.toFixed(4)}`}  ${h.p95_latency_ms ?? "n/a"}ms`);
}
for (const w of sc.warnings) console.log(`warning: ${w}`);
