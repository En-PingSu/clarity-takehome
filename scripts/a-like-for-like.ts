/**
 * Prototype A, like for like (independent review, finding 5). From a-v2 on, A never records a
 * T3, T4, T6, T9 or T11 finding: it files them as unscored observations (a `log` event with
 * clarity.observation), because it cannot cite an issuer policy. Two fair comparisons, from the
 * committed run bundles, no model calls:
 *
 *   1. the rules baseline with the same routing: its T3, T4, T6, T9 and T11 findings withheld;
 *   2. A with its observations scored as findings (they carry no citation, so each is a false flag
 *      unless it matches a label that needs none).
 *
 *   npx tsx scripts/a-like-for-like.ts
 */
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { scoreRun, type RunBundle } from "../src/scorer/score.js";
import type { Finding } from "../src/findings/schema.js";
import { A } from "../src/obs/events.js";
import { POLICY_TYPES } from "../src/prototypes/proto-a/agent.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../src/world/load-node.js";
import { loadBundle } from "./lib/common.js";

const world = loadWorld();
const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "eval/runs/MANIFEST.json"), "utf8")) as { scorecards: { task: string; split: string; runs: string[] }[] };
const pc = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);

function withObservations(b: RunBundle): RunBundle {
  const obs = b.events.filter((e) => e.event === "log" && e.attributes["clarity.observation"] === true);
  const extra: Finding[] = obs.map((e, i) => ({
    run_id: b.run.run_id, finding_id: `obs-${i}`, entity: String(e.attributes["clarity.entity"]), issue_type: String(e.attributes[A.issueType]) as Finding["issue_type"],
    severity: String(e.attributes[A.severity]) as Finding["severity"], evidence: JSON.parse(String(e.attributes[A.evidence] ?? "[]")), citation: [], action: "escalate",
  }));
  return { ...b, findings: [...b.findings, ...extra] };
}
const routedLikeA = (b: RunBundle): RunBundle => ({ ...b, findings: b.findings.filter((f) => !POLICY_TYPES.includes(f.issue_type)) });

console.log("| Split | System | As scored: net (TP / FP) | Like for like: net (TP / FP) | What changed |");
console.log("|---|---|---|---|---|");
for (const sc of manifest.scorecards.filter((s) => s.task === "ts")) {
  const key = loadAnswerKey(join(ANSWER_KEY_DIR, sc.split, "labels_ts.json"));
  for (const id of sc.runs) {
    const b = loadBundle(join(REPO_ROOT, "eval/runs", id));
    if (!["baseline", "A", "A-haiku"].includes(b.run.system)) continue;
    const as = scoreRun(world, key, b);
    const alt = scoreRun(world, key, b.run.system === "baseline" ? routedLikeA(b) : withObservations(b));
    const fpTypes = (r: ReturnType<typeof scoreRun>) => r.verdicts.filter((v) => v.outcome === "fp" || v.outcome === "unsupported").map((v) => v.issue_type).sort().join(" ") || "none";
    const what = b.run.system === "baseline" ? `policy-type findings withheld; false flags left: ${fpTypes(alt)}` : `${alt.counts.findings - as.counts.findings} observations scored; false flags: ${fpTypes(alt)}`;
    console.log(`| ${sc.split} | ${b.run.system} ${id.slice(-6)} | ${pc(as.net_score)} (${as.counts.tp} / ${as.counts.fp + as.counts.unsupported}) | ${pc(alt.net_score)} (${alt.counts.tp} / ${alt.counts.fp + alt.counts.unsupported}) | ${what} |`);
  }
}
