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
 * (live.ts) checks once that `policy_sections` holds exactly the world's clauses and finds a known one (bIndexSeeded), and
 * refuses with 503 if the demo database is not seeded.
 * The parity check between the two (hits, order, scores, B's first request) is
 * scripts/b-d1-parity.ts; results in docs/deploy.md.
 */
import type { Db } from "../obs/db.js";
import type { Prototype } from "../harness/harness.js";
import { ClauseSearch } from "../prototypes/proto-b/clause-search.js";
import { B_MODEL, makeB } from "../prototypes/proto-b/core.js";
import type { World } from "../world/world.js";

const sectionKey = (r: { doc_id: string; section: string }) => `${r.doc_id}\u0000${r.section}`;

/**
 * Whether the seeded clause index is this world's: `policy_sections` holds exactly the world's clauses, each with
 * the same issuer, heading and text (a stale seed with the same row count fails), and the FTS5 table finds a known
 * clause (an index whose rebuild was skipped fails).
 */
export async function bIndexSeeded(db: Db, world: World): Promise<boolean> {
  const want = world.data.policies.flatMap((p) => p.sections.map((s) => ({ doc_id: p.doc_id, issuer_id: p.issuer_id, section: s.section, heading: s.heading, text: s.text })));
  const { results: have } = await db.prepare("SELECT doc_id, issuer_id, section, heading, text FROM policy_sections").all<{ doc_id: string; issuer_id: string; section: string; heading: string; text: string }>();
  if (have.length !== want.length) return false;
  const byKey = new Map(have.map((r) => [sectionKey(r), r]));
  for (const w of want) {
    const r = byKey.get(sectionKey(w));
    if (!r || r.issuer_id !== w.issuer_id || r.heading !== w.heading || r.text !== w.text) return false;
  }
  // A known hit: the longest word of the first clause's heading must find that clause.
  const probe = want.find((w) => /[A-Za-z]{4,}/.test(w.heading));
  if (!probe) return true;
  const word = [...probe.heading.matchAll(/[A-Za-z]{4,}/g)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0];
  const { results: hits } = await db.prepare(`SELECT s.doc_id, s.section FROM policy_sections_fts f JOIN policy_sections s ON s.rowid = f.rowid WHERE policy_sections_fts MATCH ?`).bind(`"${word}"`).all<{ doc_id: string; section: string }>();
  return hits.some((h) => sectionKey(h) === sectionKey(probe));
}

/**
 * B (the submission's configuration: same id, system, model, prompt, tools, budget and config) over a D1 clause index.
 * With `precedents` (the Worker's PRECEDENTS var is "on"), the agent also reads reviewer precedents from the same D1
 * (check_precedents); that changes its prompt and configuration hash. Off by default.
 */
export function liveB(db: Db, opts: { precedents?: boolean } = {}): Prototype {
  return makeB({ id: "proto-b", system: "B", model: B_MODEL, ...(opts.precedents ? { precedents: db } : {}) }, { clauses: async () => new ClauseSearch(db) });
}
