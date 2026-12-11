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

/** A hard-limit or guarantee phrasing that is fine only when the sentence names the Console limit as the hard stop, or says the app's limit is not one. */
const HARD_PHRASE = /\bhard (cap|ceiling|limit|stop|bound)s?\b|\bguarantee[sd]?\b|\b(never|cannot|can't|will not|won't) (exceeds?|pass(es)?|go(es)? over|spend (more|past))\b/i;
const ABOUT_SPEND = /spend|spent|cost|\$|\bcaps?\b|limit|threshold|budget|bill|ledger|reserv/i;
const NAMES_CONSOLE_OR_DENIES = /\bConsole\b|\bnot (a |an )?(hard|bound|guarantee)|\bno (hard|guarantee)|\bsoft\b/i;

/**
 * The sentences of `text` (markdown or a rendered page) that claim the app's own spend caps are a hard
 * limit or a guarantee: any SPEND_CLAIM wording, and any sentence about spend that calls a limit a hard
 * stop, limit or bound, a guarantee, or says spend never or cannot exceed it, unless that sentence
 * names the Anthropic Console limit or says the limit is soft or not hard.
 */
export function spendClaims(text: string): string[] {
  const plain = text.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/[ \t]+/g, " ");
  return plain.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) =>
    SPEND_CLAIM.test(s) || (HARD_PHRASE.test(s) && ABOUT_SPEND.test(s) && !NAMES_CONSOLE_OR_DENIES.test(s)));
}

/** The Worker's generic error page (src/worker/index.ts): a check that reads it has checked nothing. */
export const ERROR_PAGE = /Something went wrong/;
