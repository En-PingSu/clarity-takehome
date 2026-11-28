/**
 * Graph experiment: the retriever variants. B's ClauseSearch returns the top 3 sections;
 * a variant adds the hits' one-hop neighbours from the link graph (src/graph/link-table.ts
 * or src/graph/graph-db.ts, which return the same rows).
 *
 *   hop1       every one-hop neighbour (uncapped), in VIA_ORDER
 *   hop1cap3   at most 3 neighbours: those that match the same query first (by BM25), then
 *              the rest in VIA_ORDER. Nothing here reads a label or an answer.
 *
 * The BM25 ranking is ClauseSearch's own query (ftsQuery, the same bm25 weights and order),
 * run without its limit so a neighbour's score is known even outside the top 8.
 */
import type { Db } from "../obs/db.js";
import { ftsQuery } from "../prototypes/proto-b/clause-search.js";
import { VIA_ORDER, type Neighbour } from "./link-table.js";

export interface RankedSection { section: string; score: number }

/** Every section of the issuer's policy that matches the query, best first: ClauseSearch.search without the limit of 8. */
export async function fullRanking(db: Db, issuerId: string, query: string): Promise<RankedSection[]> {
  const q = ftsQuery(query);
  if (!q) return [];
  const { results } = await db.prepare(
    `SELECT s.section AS section, bm25(policy_sections_fts, 2.0, 1.0) AS score
       FROM policy_sections_fts JOIN policy_sections s ON s.rowid = policy_sections_fts.rowid
      WHERE policy_sections_fts MATCH ? AND s.issuer_id = ?
      ORDER BY score, s.doc_id, s.section`,
  ).bind(q, issuerId).all<RankedSection>();
  return results;
}

/** One row per section, keeping its first (highest-priority) way in. */
export function dedupe(neighbours: Neighbour[]): Neighbour[] {
  const seen = new Set<string>();
  return neighbours.filter((n) => (seen.has(n.section) ? false : (seen.add(n.section), true)));
}

/** At most `cap` neighbours: the ones that match the query, best BM25 first, then the others in VIA_ORDER. */
export function capByQuery(neighbours: Neighbour[], ranking: RankedSection[], cap: number): Neighbour[] {
  const score = new Map(ranking.map((r) => [r.section, r.score]));
  return dedupe(neighbours)
    .map((n, i) => ({ n, i, s: score.get(n.section) }))
    .sort((a, b) => (a.s ?? Infinity) - (b.s ?? Infinity) || VIA_ORDER.indexOf(a.n.via) - VIA_ORDER.indexOf(b.n.via) || a.i - b.i)
    .slice(0, cap)
    .map((x) => x.n);
}
