/**
 * Prototype B in the Worker (deployment adapter, added after the freeze-2026-11-28 tag).
 *
 * B's code (src/prototypes/proto-b/core.ts) is the same as in Node. Only how its clause index
 * is opened differs: Node builds an in-memory node:sqlite database from the world per process
 * (agent.ts); here the index is the Worker's D1 binding, `policy_sections` and its FTS5 table
 * `policy_sections_fts`, which the demo seed loads (scripts/demo-seed.ts). The query builder,
 * ranking, prompts, tools and plan are untouched: the same ClauseSearch class runs the same SQL.
 *
 * If the table does not hold the world's clause count, or its FTS5 index answers nothing (a
 * database migrated but not seeded, or seeded without the rebuild), the index is loaded on D1
 * with ClauseSearch.load, the same loader Node uses.
 * The parity check between the two (hits, order, scores, B's first request) is
 * scripts/b-d1-parity.ts; results in docs/deploy.md.
 */
import type { Db } from "../obs/db.js";
import type { Prototype } from "../harness/harness.js";
import { ClauseSearch } from "../prototypes/proto-b/clause-search.js";
import { B_MODEL, makeB } from "../prototypes/proto-b/core.js";
import type { World } from "../world/world.js";

export async function d1ClauseSearch(db: Db, world: World): Promise<ClauseSearch> {
  const expected = world.data.policies.reduce((n, p) => n + p.sections.length, 0);
  const rows = await db.prepare("SELECT COUNT(*) AS n FROM policy_sections").first<{ n: number }>();
  // Every policy has a numbered section that says "transfer"; an index that finds none is empty.
  const indexed = await db.prepare(`SELECT COUNT(*) AS n FROM policy_sections_fts WHERE policy_sections_fts MATCH '"transfer"*'`).first<{ n: number }>();
  return Number(rows?.n ?? 0) === expected && Number(indexed?.n ?? 0) > 0 ? new ClauseSearch(db) : ClauseSearch.load(db, world);
}

/** B (the submission's configuration: same id, system, model, prompt, tools, budget and config) over a D1 clause index. */
export function liveB(db: Db): Prototype {
  return makeB({ id: "proto-b", system: "B", model: B_MODEL }, { clauses: (w) => d1ClauseSearch(db, w) });
}
