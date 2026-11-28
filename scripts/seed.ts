/**
 * Generate the synthetic world and the answer keys, then freeze them.
 *
 *   npm run seed           write data/world, eval/splits.json and eval/answer-key/*
 *   npm run seed:check     regenerate in memory and fail if anything on disk differs
 *                          (proves the data is deterministic and the answer key is frozen)
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { canonicalJson } from "../src/obs/canonical.js";
import { generate } from "../src/world/generate.js";
import { policyMarkdown } from "../src/world/issuers.js";
import { ANSWER_KEY_DIR, REPO_ROOT, WORLD_DIR, WORLD_FILES } from "../src/world/load-node.js";
import { renderRule } from "../src/world/world.js";

const check = process.argv.includes("--check");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const pretty = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

const g = generate();

// data_version: hash of everything an agent can read (manifest excluded, it carries the hash).
const worldBody = Object.fromEntries(WORLD_FILES.map((f) => [f, g.world[f]]));
const dataVersion = `w1-${sha(canonicalJson({ ...worldBody, playbook: g.world.playbook })).slice(0, 12)}`;
g.world.manifest.data_version = dataVersion;
for (const k of Object.values(g.keys)) k.data_version = dataVersion;

const files = new Map<string, string>();
files.set(join(WORLD_DIR, "manifest.json"), pretty(g.world.manifest));
for (const f of WORLD_FILES) files.set(join(WORLD_DIR, `${f}.json`), pretty(g.world[f]));
files.set(join(WORLD_DIR, "playbook.md"), g.world.playbook);
for (const p of g.world.policies) files.set(join(WORLD_DIR, "policies", `${p.issuer_id}.md`), policyMarkdown(p));
for (const r of g.world.rules) files.set(join(WORLD_DIR, "rules", `${r.doc_id.replace("rule:", "")}.md`), `${renderRule(r)}\n`);
files.set(join(REPO_ROOT, "eval/splits.json"), pretty(g.splits));
const keyFiles: Record<string, string> = {};
for (const [name, key] of Object.entries(g.keys)) {
  const body = pretty(key);
  files.set(join(ANSWER_KEY_DIR, `${name}.json`), body);
  keyFiles[`${name}.json`] = sha(body);
}
const keyManifest = { schema: "clarity-answer-key-manifest/v1", data_version: dataVersion, frozen: true, sha256: keyFiles };
files.set(join(ANSWER_KEY_DIR, "MANIFEST.json"), pretty(keyManifest));

if (check) {
  const bad: string[] = [];
  for (const [path, body] of files) {
    if (!existsSync(path)) bad.push(`missing ${relative(REPO_ROOT, path)}`);
    else if (readFileSync(path, "utf8") !== body) bad.push(`differs ${relative(REPO_ROOT, path)}`);
  }
  if (bad.length) {
    console.error(`seed:check FAILED (${bad.length} files):\n  ${bad.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`seed:check ok: ${files.size} files match, data_version ${dataVersion}`);
} else {
  for (const [path, body] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }
  const c = g.world.manifest.counts;
  console.log(`seeded data_version ${dataVersion}: ${c.deals} deals, ${c.issuers} issuers, ${c.deal_emails} deal emails, ${c.rep_comms} rep comms, ${c.documents} documents`);
  console.log(`answer keys frozen in ${relative(REPO_ROOT, ANSWER_KEY_DIR)} (see MANIFEST.json)`);
}
