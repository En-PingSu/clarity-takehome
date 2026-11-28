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

/** The one-hop neighbours of `hits` in `docId`, in one SQL statement. Order: via (VIA_ORDER), then hit order, then section. */
export function oneHopSql(n: number): string {
  const ph = Array.from({ length: n }, () => "?").join(", ");
  return `WITH hits(section, pos) AS (SELECT value, key FROM json_each(?)),
  l AS (SELECT kind, src, dst FROM policy_links WHERE doc_id = ?),
  nb(section, via, src) AS (
    SELECT l.dst, 'refers', l.src FROM l JOIN hits h ON h.section = l.src WHERE l.kind = 'refers'
    UNION SELECT d.src, 'definition', u.src FROM l u JOIN hits h ON h.section = u.src JOIN l d ON d.kind = 'defines' AND d.dst = u.dst WHERE u.kind = 'uses'
    UNION SELECT u.src, 'used_by', d.src FROM l d JOIN hits h ON h.section = d.src JOIN l u ON u.kind = 'uses' AND u.dst = d.dst WHERE d.kind = 'defines'
    UNION SELECT l.dst, 'child', l.src FROM l JOIN hits h ON h.section = l.src WHERE l.kind = 'contains'
    UNION SELECT l.src, 'parent', l.dst FROM l JOIN hits h ON h.section = l.dst WHERE l.kind = 'contains'
    UNION SELECT l.dst, 'next_part', l.src FROM l JOIN hits h ON h.section = l.src WHERE l.kind = 'next_part'
    UNION SELECT l.src, 'prev_part', l.dst FROM l JOIN hits h ON h.section = l.dst WHERE l.kind = 'next_part'
    UNION SELECT l.src, 'amended_by', l.dst FROM l JOIN hits h ON h.section = l.dst WHERE l.kind = 'amends'
    UNION SELECT l.dst, 'amends', l.src FROM l JOIN hits h ON h.section = l.src WHERE l.kind = 'amends'
  )
  SELECT nb.section AS section, nb.via AS via, nb.src AS "from" FROM nb JOIN hits h ON h.section = nb.src
   WHERE nb.section NOT IN (${ph})
   ORDER BY CASE nb.via ${VIA_ORDER.map((v, i) => `WHEN '${v}' THEN ${i}`).join(" ")} END, h.pos, nb.section`;
}

export async function oneHop(db: Db, docId: string, hits: string[]): Promise<Neighbour[]> {
  if (!hits.length) return [];
  const { results } = await db.prepare(oneHopSql(hits.length)).bind(JSON.stringify(hits), docId, ...hits).all<Neighbour>();
  return results;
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
