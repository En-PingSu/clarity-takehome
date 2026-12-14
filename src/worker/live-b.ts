/**
 * Prototype B in the Worker (deployment adapter, added after the freeze-2026-11-28 tag).
 *
 * B's code (src/prototypes/proto-b/core.ts) is the same as in Node. Only how its clause index
 * is opened differs: Node builds an in-memory node:sqlite database from the world per process
 * (agent.ts); here the index is the Worker's D1 binding, `policy_sections` and its FTS5 table
 * `policy_sections_fts`, which the demo seed loads (scripts/demo-seed.ts). The query builder,
 * ranking, prompts, tools and plan are untouched: the same ClauseSearch class runs the same SQL.
 *
 * The index is opened as seeded and never loaded or repaired here. Before a live B run, the gate
 * (live.ts) checks once that `policy_sections` holds the world's clauses (bIndexSeeded) and
 * refuses with 503 if the demo database is not seeded.
 * The parity check between the two (hits, order, scores, B's first request) is
 * scripts/b-d1-parity.ts; results in docs/deploy.md.
 */
import type { Db } from "../obs/db.js";
import type { Prototype } from "../harness/harness.js";
import { ClauseSearch } from "../prototypes/proto-b/clause-search.js";
import { B_MODEL, makeB } from "../prototypes/proto-b/core.js";
import type { World } from "../world/world.js";

/** Whether the seeded `policy_sections` table holds every clause of the world's policies. */
export async function bIndexSeeded(db: Db, world: World): Promise<boolean> {
  const expected = world.data.policies.reduce((n, p) => n + p.sections.length, 0);
  const rows = await db.prepare("SELECT COUNT(*) AS n FROM policy_sections").first<{ n: number }>();
  return Number(rows?.n ?? 0) === expected;
}

/**
 * B (the submission's configuration: same id, system, model, prompt, tools, budget and config) over a D1 clause index.
 * With `precedents` (the Worker's PRECEDENTS var is "on"), the agent also reads reviewer precedents from the same D1
 * (check_precedents); that changes its prompt and configuration hash. Off by default.
 */
export function liveB(db: Db, opts: { precedents?: boolean } = {}): Prototype {
  return makeB({ id: "proto-b", system: "B", model: B_MODEL, ...(opts.precedents ? { precedents: db } : {}) }, { clauses: async () => new ClauseSearch(db) });
}
