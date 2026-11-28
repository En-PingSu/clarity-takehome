/**
 * Score run bundles against a frozen answer key. Deterministic: same bundles and
 * key give the same scorecard byte for byte.
 *
 *   npm run score                                   # ts / visible-test, latest run of every system
 *   npm run score -- --split dev                    # dev split, with per-finding detail
 *   npm run score -- --task cc                      # prototype C's messages
 *   npm run score -- --latest 3                     # last 3 runs per system (repeats, pass^3)
 *   npm run score -- runs/<id> runs/<id2>           # explicit bundles (grouped by system)
 *   CLARITY_HOLDOUT_DIR=/outside/repo npm run score -- --split holdout
 *
 * The holdout is the headline unseen number: its key and deals live outside the
 * repo. Its scorecard also reports the visible-test vs holdout gap per system and
 * how many agent versions (distinct configuration hashes) each system tried.
 * Writes eval/scorecards/<task>-<split>.json and .html (or --out <prefix>).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { scorecardPage } from "../src/scorer/html.js";
import { buildScorecard, type RunBundle, type Scorecard } from "../src/scorer/score.js";
import { holdoutPaths } from "../src/world/holdout.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../src/world/load-node.js";
import { listBundles, loadBundle, parseArgs } from "./lib/common.js";

const { flags, positional } = parseArgs();
const task = String(flags.task ?? "ts") as "ts" | "cc";
const split = String(flags.split ?? "visible-test");
let keyPath: string;
const extraDirs: string[] = [];
if (split === "holdout") {
  const h = holdoutPaths(task);
  keyPath = h.keyPath;
  extraDirs.push(h.worldDir);
} else keyPath = typeof flags["answer-key"] === "string" ? resolve(REPO_ROOT, flags["answer-key"]) : join(ANSWER_KEY_DIR, split, `labels_${task}.json`);
if (typeof flags["world-extra"] === "string") extraDirs.push(resolve(REPO_ROOT, flags["world-extra"]));
const keyText = readFileSync(keyPath, "utf8");
const key = loadAnswerKey(keyPath);
// Realism tests: --world-dir scores against a modified world kept outside the repo, --runs-dir reads bundles from there.
const world = loadWorld({ extraDirs, ...(typeof flags["world-dir"] === "string" ? { dir: resolve(flags["world-dir"]) } : {}) });
const latest = Number(flags.latest ?? (split === "holdout" ? 1_000 : 1));

const allBundles = listBundles(typeof flags["runs-dir"] === "string" ? resolve(flags["runs-dir"]) : undefined).map(loadBundle);
let bundles: RunBundle[];
if (positional.length) bundles = positional.map((d) => loadBundle(resolve(REPO_ROOT, d)));
else {
  const keyEntities = new Set(key.entities.map((e) => e.entity));
  const fit = allBundles.filter((b) => b.run.status !== "running" && String(b.run.split ?? "") === split
    && b.events.some((e) => e.event === "entity.start" && keyEntities.has(e.entity ?? "")));
  const bySystem = new Map<string, RunBundle[]>();
  for (const b of fit.sort((a, c) => String(a.run.started_at).localeCompare(String(c.run.started_at)))) bySystem.set(b.run.system, [...(bySystem.get(b.run.system) ?? []), b]);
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

const sc = buildScorecard(world, key, { path: split === "holdout" ? "$CLARITY_HOLDOUT_DIR/" + relative(dirname(keyPath), keyPath) : relative(REPO_ROOT, keyPath), sha256: createHash("sha256").update(keyText).digest("hex") }, systems, { detail: Boolean(flags.detail) || undefined });
for (const c of sc.columns) {
  c.header.agent_versions_tried = new Set(allBundles.filter((b) => b.run.system === c.system && b.run.config_hash).map((b) => String(b.run.config_hash))).size;
}
if (split === "holdout") {
  const vis = join(REPO_ROOT, "eval/scorecards", `${task}-visible-test.json`);
  if (existsSync(vis)) {
    const v = JSON.parse(readFileSync(vis, "utf8")) as Scorecard;
    sc.visible_vs_holdout = sc.columns.map((c) => {
      const vc = v.columns.find((x) => x.system === c.system);
      const gap = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? null : Math.round((a - b) * 10_000) / 10_000);
      return { system: c.system, net_score_gap: gap(vc?.headline.net_score, c.headline.net_score), recall_gap: gap(vc?.headline.recall_weighted, c.headline.recall_weighted) };
    });
  } else sc.warnings.push(`no ${task}-visible-test scorecard to compare with; run npm run score first`);
}
const prefix = typeof flags.out === "string" ? resolve(REPO_ROOT, flags.out) : join(REPO_ROOT, "eval/scorecards", `${task}-${split}`);
mkdirSync(dirname(prefix), { recursive: true });
writeFileSync(`${prefix}.json`, `${JSON.stringify(sc, null, 2)}\n`);
writeFileSync(`${prefix}.html`, scorecardPage(sc));

const pc = (x: number | null | undefined) => (x === null || x === undefined ? "  n/a" : `${(x * 100).toFixed(1).padStart(5)}%`);
console.log(`scorecard ${task}/${split} (${key.labels.length} labels, ${key.entities.length} entities) -> ${relative(REPO_ROOT, prefix)}.{json,html}`);
console.log("system        S1    S2    net     recall  precis  falseA  evid    cite    citeP   goldSrc $/entity  p50/p95 ms     versions  neutral/dropped");
for (const c of sc.columns) {
  const h = c.headline;
  console.log(`${c.system.padEnd(12)}  ${h.s1_pass ? "pass" : "FAIL"}  ${h.s2_pass ? "pass" : "FAIL"}  ${pc(h.net_score)}  ${pc(h.recall_weighted)}  ${pc(h.precision)}  ${pc(h.false_alarm_rate)}  ${pc(h.evidence_validity)}  ${pc(h.citation_accuracy)}  ${pc(h.citation_precision)}  ${pc(h.evidence_gold_source)}  ${h.cost_per_entity_usd === null ? "n/a" : `$${h.cost_per_entity_usd.toFixed(4)}`}  ${h.p50_latency_ms === null ? "n/a" : Math.round(h.p50_latency_ms)}/${h.p95_latency_ms === null ? "n/a" : Math.round(h.p95_latency_ms)}  ${c.header.agent_versions_tried}  ${h.neutral_findings ?? "n/a"}/${h.dropped_findings ?? "n/a"}`);
}
for (const g of sc.visible_vs_holdout ?? []) console.log(`gap ${g.system}: net score ${pc(g.net_score_gap)}, recall ${pc(g.recall_gap)} (visible-test minus holdout)`);
for (const w of sc.warnings) console.log(`warning: ${w}`);
