/**
 * Leak check: no answer-key canary may appear outside the answer keys. Scans source,
 * scripts, prompts, docs and run logs for the canaries of the visible keys and, when
 * CLARITY_HOLDOUT_DIR is set, of the holdout keys too. Exit 1 on any hit.
 *   npm run canary-check
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { HOLDOUT_ENV, holdoutPaths } from "../src/world/holdout.js";
import { ANSWER_KEY_DIR, REPO_ROOT } from "../src/world/load-node.js";

const canaries = new Map<string, string>();
for (const split of readdirSync(ANSWER_KEY_DIR).filter((d) => statSync(join(ANSWER_KEY_DIR, d)).isDirectory())) {
  for (const f of readdirSync(join(ANSWER_KEY_DIR, split)).filter((x) => x.endsWith(".json"))) {
    const k = JSON.parse(readFileSync(join(ANSWER_KEY_DIR, split, f), "utf8"));
    if (k.canary) canaries.set(k.canary, `${split}/${f}`);
  }
}
if (process.env[HOLDOUT_ENV]) for (const task of ["ts", "cc"] as const) {
  const p = holdoutPaths(task).keyPath;
  if (existsSync(p)) canaries.set(JSON.parse(readFileSync(p, "utf8")).canary, `holdout/labels_${task}.json`);
}

const SCAN = ["src", "scripts", "test", "docs", "prompts", "prototypes", "runs", "README.md", "CONTRIBUTING.md"];
const SKIP = new Set(["node_modules", ".wrangler", ".git"]);
const hits: string[] = [];
function scan(p: string): void {
  if (!existsSync(p)) return;
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const f of readdirSync(p)) if (!SKIP.has(f)) scan(join(p, f));
    return;
  }
  if (st.size > 20_000_000) return;
  const text = readFileSync(p, "utf8");
  for (const [c, src] of canaries) if (text.includes(c)) hits.push(`${relative(REPO_ROOT, p)} contains the canary of ${src}`);
}
for (const s of SCAN) scan(join(REPO_ROOT, s));
if (hits.length) {
  console.error(`canary-check FAILED:\n  ${hits.join("\n  ")}`);
  process.exit(1);
}
console.log(`canary-check ok: ${canaries.size} canaries, none outside the answer keys${process.env[HOLDOUT_ENV] ? " (holdout included)" : " (holdout not checked: CLARITY_HOLDOUT_DIR unset)"}`);
