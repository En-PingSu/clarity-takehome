/** Node-only loaders for the world, splits and answer keys. Never import from the Worker. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WorldData } from "./types.js";
import { World, mergeWorld, type WorldFragment } from "./world.js";
import type { AnswerKey, Splits } from "./generate.js";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");
export const WORLD_DIR = join(REPO_ROOT, "data/world");
export const ANSWER_KEY_DIR = join(REPO_ROOT, "eval/answer-key");

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;

export const WORLD_FILES = ["issuers", "policies", "parties", "staff", "deals", "checklist", "documents", "messages", "events", "rules"] as const;

export function loadWorldData(dir = WORLD_DIR): WorldData {
  const data: Record<string, unknown> = { manifest: readJson(join(dir, "manifest.json")), playbook: readFileSync(join(dir, "playbook.md"), "utf8") };
  for (const f of WORLD_FILES) data[f] = readJson(join(dir, `${f}.json`));
  // An ownership registry is optional world data; the frozen world has none (src/graph/ownership.ts).
  if (existsSync(join(dir, "registry.json"))) data.registry = readJson(join(dir, "registry.json"));
  return data as unknown as WorldData;
}

/** Load fragments from a directory of *.json files (e.g. holdout deals authored from docs/DATA_SPEC.md). */
export function loadFragments(dir: string): WorldFragment[] {
  if (!existsSync(dir)) throw new Error(`world fragment dir not found: ${dir}`);
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => readJson<WorldFragment>(join(dir, f)));
}

export function loadWorld(opts: { dir?: string; extraDirs?: string[] } = {}): World {
  const base = loadWorldData(opts.dir);
  const frags = (opts.extraDirs ?? []).flatMap(loadFragments);
  return new World(frags.length ? mergeWorld(base, ...frags) : base);
}

export function loadSplits(): Splits {
  return readJson(join(REPO_ROOT, "eval/splits.json"));
}

/** Answer keys are for the scorer only. Agents and tools must never call this. */
export function loadAnswerKey(path: string): AnswerKey {
  return readJson(path);
}
