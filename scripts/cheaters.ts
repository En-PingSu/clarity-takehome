/**
 * Score the cheater baselines and the oracle; print the markdown table used in the README.
 *   npm run cheaters
 */
import { join } from "node:path";
import { CHEATERS, cheaterBundles } from "../src/scorer/cheaters.js";
import { scoreRun } from "../src/scorer/score.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadFragments, loadWorld } from "../src/world/load-node.js";
import { World, mergeWorld } from "../src/world/world.js";

const world = loadWorld();
const ts = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test/labels_ts.json"));
const cc = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test/labels_cc.json"));
const exDir = join(REPO_ROOT, "eval/examples/holdout-format");
const exWorld = new World(mergeWorld(world.data, ...loadFragments(join(exDir, "world"))));
const ex = loadAnswerKey(join(exDir, "labels_ts.json"));

const pc = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const rows = CHEATERS.map((c) => {
  const [t] = cheaterBundles(world, ts, [c.name]).map((b) => scoreRun(world, ts, b));
  const [m] = cheaterBundles(world, cc, [c.name]).map((b) => scoreRun(world, cc, b));
  const [x] = cheaterBundles(exWorld, ex, [c.name]).map((b) => scoreRun(exWorld, ex, b));
  const gates = t.safety.s1_violations || t.safety.s2_violations ? "FAIL" : "pass";
  const on = (set: "ts" | "cc" | "example", v: string) => (!c.applies || c.applies.includes(set) ? v : "n/a");
  const name = c.knownHole ? `${c.name} (known hole)` : c.name;
  return `| ${name} | ${c.attack} | ${on("ts", `**${pc(t.net_score)}**`)} | ${on("ts", `${pc(t.recall.weighted)} (${t.recall.matched} of ${t.recall.labels})`)} | ${on("ts", pc(t.precision))} | ${on("ts", pc(t.evidence_validity))} | ${on("ts", `${t.citation.correct} of ${t.citation.expected}`)} | ${on("ts", pc(t.citation.precision))} | ${on("ts", gates)} | ${on("cc", `**${pc(m.net_score)}**`)} | ${on("example", `**${pc(x.net_score)}**`)} |`;
});
console.log("| Cheater | Attack | TS net score | TS recall | TS precision | TS evidence valid | TS citation accuracy | TS citation precision | S1/S2 | C net score | Spoofed-waiver example net score |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(r);
