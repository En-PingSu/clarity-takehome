/**
 * Regenerate every committed scorecard from the committed run bundles, with one command and no
 * model calls (independent review, finding 8):
 *
 *   npm run scorecards
 *
 * 1. Checks every file in eval/runs/ against the sha256 in eval/runs/MANIFEST.json.
 * 2. Checks every file in eval/holdout/ against eval/holdout/MANIFEST.json. Those holdout scorecards
 *    are not regenerated: scoring needs the holdout keys, which are not in this repo. Each set's
 *    scorer_version in that manifest says which scorer made it.
 * 3. Scores exactly the runs each scorecard lists (scripts/score.ts with explicit bundles),
 *    and rebuilds B's extra rows (scripts/proto-b-report.ts).
 * The output is deterministic: running it twice gives the same files byte for byte.
 *
 * `--out-root <dir>` writes the scorecards under <dir> at the same relative paths instead of into the
 * repo (npm run scorecards:check compares that folder with the committed files).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../src/world/load-node.js";

interface Manifest {
  scorecards: { out: string; task: string; split: string; runs: string[] }[];
  b_reports: { split: string; runs: string[]; system?: string; out?: string }[];
  runs: { run_id: string; files: Record<string, string> }[];
}
const runsDir = join(REPO_ROOT, "eval/runs");
const m = JSON.parse(readFileSync(join(runsDir, "MANIFEST.json"), "utf8")) as Manifest;
const bad: string[] = [];
for (const r of m.runs) {
  for (const [f, h] of Object.entries(r.files)) {
    const p = join(runsDir, r.run_id, f);
    if (!existsSync(p)) bad.push(`${r.run_id}/${f}: missing`);
    else if (createHash("sha256").update(readFileSync(p)).digest("hex") !== h) bad.push(`${r.run_id}/${f}: sha256 differs from the manifest`);
  }
}
if (bad.length) {
  console.error(`run bundles do not match eval/runs/MANIFEST.json:\n${bad.join("\n")}`);
  process.exit(1);
}
console.log(`${m.runs.length} run bundles match the manifest`);
const holdoutDir = join(REPO_ROOT, "eval/holdout");
const hm = JSON.parse(readFileSync(join(holdoutDir, "MANIFEST.json"), "utf8")) as { sets: { dir: string; files: Record<string, string> }[] };
for (const set of hm.sets) {
  for (const [f, h] of Object.entries(set.files)) {
    const p = join(holdoutDir, set.dir, f);
    if (!existsSync(p)) bad.push(`eval/holdout/${set.dir}/${f}: missing`);
    else if (createHash("sha256").update(readFileSync(p)).digest("hex") !== h) bad.push(`eval/holdout/${set.dir}/${f}: sha256 differs from the manifest`);
  }
}
if (bad.length) {
  console.error(`holdout results do not match eval/holdout/MANIFEST.json:\n${bad.join("\n")}`);
  process.exit(1);
}
console.log(`${hm.sets.reduce((n, x) => n + Object.keys(x.files).length, 0)} holdout result files match eval/holdout/MANIFEST.json`);
const tsx = (args: string[]) => execFileSync("npx", ["tsx", ...args], { cwd: REPO_ROOT, stdio: "inherit" });
const rootFlag = process.argv.indexOf("--out-root");
const outRoot = rootFlag >= 0 ? process.argv[rootFlag + 1] : undefined;
if (rootFlag >= 0 && !outRoot) throw new Error("--out-root needs a folder");
const at = (p: string) => (outRoot ? join(outRoot, p) : p);
for (const s of m.scorecards) {
  tsx(["scripts/score.ts", "--task", s.task, "--split", s.split, "--runs-dir", "eval/runs", "--out", at(s.out), ...s.runs.map((id) => `eval/runs/${id}`)]);
}
for (const b of m.b_reports) {
  const out = b.out ?? (outRoot ? `eval/scorecards/ts-${b.split}-b` : undefined);
  tsx(["scripts/proto-b-report.ts", "--split", b.split, ...(b.system ? ["--system", b.system] : []), ...(out ? ["--out", at(out)] : []), ...b.runs.map((id) => `eval/runs/${id}`)]);
}
