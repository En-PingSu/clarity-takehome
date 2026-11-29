/**
 * Graph experiment, store (a): the link table. The graph's edges live in one SQLite / D1
 * table (`policy_links`, migrations/0004_policy_links.sql) next to B's `policy_sections`,
 * and are traversed with plain SQL. No new service.
 *
 * One hop from a set of hit sections, section to section, in the shapes the proposal names:
 *   refers      the hit says "Section N"                  hit -refers-> N
 *   definition  a term the hit uses is defined in D       hit -uses-> term <-defines- D
 *   used_by     the hit defines a term that U uses        hit -defines-> term <-uses- U
 *   child       a sub-section (or later part) of the hit  hit -contains-> C
 *   parent      the section that holds the hit            P -contains-> hit
 *   amended_by  a section that amends the hit             A -amends-> hit
 *   amends      a section the hit amends                  hit -amends-> T
 * Incoming cross-references ("which sections cite this one") are not followed: the
 * proposal follows what a hit points at, not everything that points at it.
 */
import type { Db } from "../obs/db.js";
import type { PolicyGraph } from "./extract.js";

/** next_part / prev_part exist only when the graph was built with round 2's next_part links. */
export type Via = "refers" | "definition" | "used_by" | "child" | "parent" | "next_part" | "prev_part" | "amended_by" | "amends";
export const VIA_ORDER: Via[] = ["refers", "definition", "child", "parent", "next_part", "prev_part", "amended_by", "amends", "used_by"];

export interface Neighbour {
  section: string;
  via: Via;
  /** The hit section it was reached from. */
  from: string;
}

export async function loadLinks(db: Db, graphs: PolicyGraph[]): Promise<number> {
  const stmts = [db.prepare("DELETE FROM policy_links")];
  for (const g of graphs) for (const e of g.edges) {
    stmts.push(db.prepare("INSERT INTO policy_links (doc_id, issuer_id, kind, src, dst, quote, basis, origin, resolved) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(e.doc_id, g.issuer_id, e.kind, e.src, e.dst, e.quote, e.basis, e.origin, e.resolved ?? null));
  }
  await db.batch(stmts);
  return stmts.length - 1;
}

/**
 * One query per edge shape, rather than one compound query. D1 rejects the former UNION
 * form once its planner expands the CTE against the seeded link table. Each query has a
 * fixed shape regardless of the number of links or hits.
 */
const ONE_HOP_SQL: { via: Via; sql: string }[] = [
  { via: "refers", sql: "SELECT DISTINCT l.dst AS section, l.src AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.src WHERE l.doc_id = ? AND l.kind = 'refers' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.dst)" },
  { via: "definition", sql: "SELECT DISTINCT d.src AS section, u.src AS \"from\" FROM policy_links u JOIN json_each(?) h ON h.value = u.src JOIN policy_links d ON d.doc_id = u.doc_id AND d.kind = 'defines' AND d.dst = u.dst WHERE u.doc_id = ? AND u.kind = 'uses' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = d.src)" },
  { via: "used_by", sql: "SELECT DISTINCT u.src AS section, d.src AS \"from\" FROM policy_links d JOIN json_each(?) h ON h.value = d.src JOIN policy_links u ON u.doc_id = d.doc_id AND u.kind = 'uses' AND u.dst = d.dst WHERE d.doc_id = ? AND d.kind = 'defines' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = u.src)" },
  { via: "child", sql: "SELECT DISTINCT l.dst AS section, l.src AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.src WHERE l.doc_id = ? AND l.kind = 'contains' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.dst)" },
  { via: "parent", sql: "SELECT DISTINCT l.src AS section, l.dst AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.dst WHERE l.doc_id = ? AND l.kind = 'contains' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.src)" },
  { via: "next_part", sql: "SELECT DISTINCT l.dst AS section, l.src AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.src WHERE l.doc_id = ? AND l.kind = 'next_part' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.dst)" },
  { via: "prev_part", sql: "SELECT DISTINCT l.src AS section, l.dst AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.dst WHERE l.doc_id = ? AND l.kind = 'next_part' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.src)" },
  { via: "amended_by", sql: "SELECT DISTINCT l.src AS section, l.dst AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.dst WHERE l.doc_id = ? AND l.kind = 'amends' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.src)" },
  { via: "amends", sql: "SELECT DISTINCT l.dst AS section, l.src AS \"from\" FROM policy_links l JOIN json_each(?) h ON h.value = l.src WHERE l.doc_id = ? AND l.kind = 'amends' AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE x.value = l.dst)" },
];

/** The one-hop neighbours of `hits` in `docId`, ordered by via, then hit order, then section. */
export async function oneHop(db: Db, docId: string, hits: string[]): Promise<Neighbour[]> {
  if (!hits.length) return [];
  const encoded = JSON.stringify(hits);
  const rows = await Promise.all(ONE_HOP_SQL.map(async ({ via, sql }) => {
    const { results } = await db.prepare(sql).bind(encoded, docId, encoded).all<Omit<Neighbour, "via">>();
    return results.map((r) => ({ ...r, via }));
  }));
  const pos = new Map(hits.map((hit, i) => [hit, i]));
  return rows.flat().sort((a, b) => VIA_ORDER.indexOf(a.via) - VIA_ORDER.indexOf(b.via)
    || pos.get(a.from)! - pos.get(b.from)! || a.section.localeCompare(b.section));
}

/**
 * Sections reachable from `start` in at most `depth` hops over the section-to-section
 * links (refers, contains, amends; followed forward), with a recursive CTE. Used to
 * measure how the reachable set and the latency grow with hop depth.
 */
export async function reachable(db: Db, docId: string, start: string[], depth: number): Promise<{ section: string; hops: number }[]> {
  const { results } = await db.prepare(
    `WITH RECURSIVE r(section, hops) AS (
       SELECT value, 0 FROM json_each(?)
       UNION
       SELECT l.dst, r.hops + 1 FROM r JOIN policy_links l ON l.doc_id = ? AND l.src = r.section AND l.kind IN ('refers', 'contains', 'amends')
        WHERE r.hops < ?
     )
     SELECT section, MIN(hops) AS hops FROM r GROUP BY section HAVING MIN(hops) > 0 ORDER BY hops, section`,
  ).bind(JSON.stringify(start), docId, depth).all<{ section: string; hops: number }>();
  return results;
}
