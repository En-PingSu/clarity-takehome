/**
 * Node-only: read a version of the policy reflections file from data/reflections/.
 * Split out of reflections.ts (deployment adapter, after the freeze) so the Worker's bundle of
 * B never imports node:fs or the repo root; the code is unchanged.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../world/load-node.js";
import { REFLECTIONS_VERSION, type ReflectionFile } from "./reflections.js";

export const reflectionsPath = (version = REFLECTIONS_VERSION) => join(REPO_ROOT, "data", "reflections", version, "reflections.json");

export function loadReflections(version = REFLECTIONS_VERSION): ReflectionFile {
  return JSON.parse(readFileSync(reflectionsPath(version), "utf8")) as ReflectionFile;
}
