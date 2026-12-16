/**
 * CI check for the committed scorecards (npm run scorecards:check):
 *
 * 1. eval/holdout/MANIFEST.json lists exactly the tracked files under eval/holdout/ (those
 *    scorecards are not regenerated, since scoring needs the holdout keys; `npm run scorecards`
 *    checks each listed file's sha256).
 * 2. eval/scorecards/ is exactly what `npm run scorecards` writes from the committed run bundles:
 *    no tracked file left stale or left over, and no generated file missing from git, ignored or not
 *    (scripts/lib/generated-check.ts). The scorecards are generated into a temporary folder, so the
 *    checkout is never changed, even when the run bundles fail their hash check.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../src/world/load-node.js";
import { checkGeneratedTree, manifestCoverage } from "./lib/generated-check.js";

const hm = JSON.parse(readFileSync(join(REPO_ROOT, "eval/holdout/MANIFEST.json"), "utf8")) as { sets: { dir: string; files: Record<string, string> }[] };
const listed = hm.sets.flatMap((s) => Object.keys(s.files).map((f) => `eval/holdout/${s.dir}/${f}`));
const tracked = execFileSync("git", ["-C", REPO_ROOT, "ls-files", "-z", "--", "eval/holdout"], { encoding: "utf8" }).split("\0").filter(Boolean);
const cov = manifestCoverage(tracked, listed, "eval/holdout/MANIFEST.json");
if (cov.unlisted.length || cov.untracked.length) {
  console.error(`eval/holdout/MANIFEST.json does not match the tracked files:\n${[...cov.unlisted.map((p) => `not in the manifest: ${p}`), ...cov.untracked.map((p) => `listed but not tracked: ${p}`)].join("\n")}`);
  process.exit(1);
}
console.log(`eval/holdout/MANIFEST.json lists exactly the ${listed.length} tracked holdout files`);

const problems = checkGeneratedTree({
  repo: REPO_ROOT,
  dir: "eval/scorecards",
  generate: (outRoot) => execFileSync("npx", ["tsx", "scripts/scorecards.ts", "--out-root", outRoot], { cwd: REPO_ROOT, stdio: "inherit" }),
});
if (problems.length) {
  console.error(`eval/scorecards/ is not what npm run scorecards writes:\n${problems.map((p) => `${p.problem}: ${p.path}`).join("\n")}\nRun npm run scorecards and commit what it writes.`);
  process.exit(1);
}
console.log("eval/scorecards/ regenerates byte for byte, with no missing or left-over file");
