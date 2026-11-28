/**
 * The holdout: the headline unseen number. Deals and labels are written by an
 * independent author (a different model) from docs/DATA_SPEC.md alone, after the
 * freeze, and kept OUTSIDE this repository, so neither the builders nor their
 * agents can read or tune on them. Point CLARITY_HOLDOUT_DIR at it:
 *
 *   $CLARITY_HOLDOUT_DIR/world/*.json     world fragments (deals, parties, documents, messages ...)
 *   $CLARITY_HOLDOUT_DIR/labels_ts.json   answer key, with a unique "canary" string
 *   $CLARITY_HOLDOUT_DIR/labels_cc.json   optional, for prototype C
 *
 * Node only.
 */
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { REPO_ROOT } from "./load-node.js";

export const HOLDOUT_ENV = "CLARITY_HOLDOUT_DIR";

export function holdoutDir(): string {
  const d = process.env[HOLDOUT_ENV];
  if (!d) throw new Error(`${HOLDOUT_ENV} is not set: the holdout lives outside the repo (see docs/DATA_SPEC.md)`);
  const abs = resolve(d);
  if (abs === REPO_ROOT || abs.startsWith(REPO_ROOT + sep)) throw new Error(`${HOLDOUT_ENV} points inside the repo (${abs}); the holdout must stay outside it`);
  if (!existsSync(abs)) throw new Error(`${HOLDOUT_ENV} directory not found: ${abs}`);
  return abs;
}

export function holdoutPaths(task: "ts" | "cc"): { dir: string; worldDir: string; keyPath: string } {
  const dir = holdoutDir();
  return { dir, worldDir: join(dir, "world"), keyPath: join(dir, `labels_${task}.json`) };
}
