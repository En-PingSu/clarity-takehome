import { join } from "node:path";
import { openNodeDb } from "../src/obs/node-db.js";
import { REPO_ROOT, loadWorld } from "../src/world/load-node.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { MemorySink, Recorder, sequentialIds, type Sink } from "../src/obs/recorder.js";
import type { RunBundle } from "../src/scorer/score.js";
import type { Finding } from "../src/findings/schema.js";

export const world = loadWorld();
export const freshDb = () => openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });

export async function runToBundle(p: Prototype, entities: string[], extraSinks: Sink[] = [], split = "visible-test"): Promise<RunBundle> {
  const mem = new MemorySink();
  const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem, ...extraSinks], ids: sequentialIds(p.id.slice(0, 3)) }), entities, split, git_sha: "test" });
  return { run: { run_id: run.run_id, system: p.system, split, status: "ok" }, events: mem.events, findings: run.findings as Finding[], finding_errors: [] };
}

/** A rate limiter that allows every request: paid routes refuse without one. */
export const allowLimiter = { limit: async () => ({ success: true }) };

/** Wording that would claim the app's own spend caps are a hard limit or a guarantee: the Anthropic Console limit is the only hard stop. */
export const SPEND_CLAIM = /hard (cap|ceiling)|Hard caps|cannot spend past|cannot pass its own|holds even if every limit|Each run is capped at|worst[- ]case|a true ceiling|Upper bound on one call|up to \$0\.(25|50)\b/i;
