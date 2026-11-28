/**
 * B's issuer-rule retrieval: SQLite FTS5 (BM25) over clause-level policy sections,
 * filtered to the deal's issuer. The same SQL runs on D1 in the Worker
 * (`policy_sections` / `policy_sections_fts`, loaded by `npm run db:load`) and on an
 * in-memory node:sqlite database built from the world in CLI runs and tests.
 *
 * Keyword only by default (BM25 on the query as written). The hybrid search (realism.md,
 * iteration 10) is one option away, `{ ...HYBRID }`: measured on the real agreements it put the
 * labelled clause in front of the model more often (53 against 50 of 58) but B cited it less
 * often (50 against 52: more sections shown, more off-label citations), at 15% more cost, so B
 * ships with it off. The hybrid search runs two retrievers over the same index.
 *   1. BM25 on the query as written: its top `limit` sections, in its order;
 *   2. BM25 on the query in other words: every term group the query touches expanded to the
 *      other words agreements use for it (terms.ts: "controlling interest", "by operation of
 *      law", "option to purchase"). Its 2 best sections that the first list did not return are
 *      added after the first list.
 * The fusion is by rank, never by score (the two BM25 scores come from different queries). It
 * is a union that keeps the keyword list whole rather than reciprocal rank fusion: RRF, at
 * every k and weight tried, displaced deciding clauses from the synthetic policies' keyword
 * top k (dev: 107 of 109 deciding sections delivered, 84 to 100 with RRF), while the union
 * keeps them and adds the clause worded differently (realism.md). RRF stays available as
 * `{ fusion: "rrf" }` for that comparison. A query that touches no term group is searched once.
 * A dense (embedding) retriever was tried and rejected (realism.md). The retrieval-noise mode ("others") is keyword-only, so
 * its bm25 scores stay comparable with the true hits' in mergeByScore.
 *
 * Each hit is one numbered section, so a citation names exactly one clause.
 */
import type { Db } from "../../obs/db.js";
import { aliasesOf } from "./addresses.js";
import type { World } from "../../world/world.js";
import { broaderQuery } from "./terms.js";

export interface ClauseHit {
  doc_id: string;
  issuer_id: string;
  section: string;
  heading: string;
  text: string;
  /** Lower is a better match: FTS5 bm25() (a hit added by the hybrid union takes the last keyword hit's), or minus the RRF score with fusion "rrf". */
  score: number;
}

const STOP = new Set(["the", "a", "an", "of", "to", "and", "or", "in", "on", "for", "is", "be", "by", "any", "with", "that", "this", "as", "at", "it", "its", "may", "must", "not", "no", "what", "does", "do", "how", "when", "which"]);

/**
 * Turn free text into a safe FTS5 query: alphanumeric tokens, stop words dropped,
 * a light suffix strip, each token a quoted prefix term, OR-joined. Nothing from the
 * caller reaches FTS5 syntax unquoted.
 */
export function ftsQuery(text: string): string | null {
  const toks = [...new Set(text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((t) => t.length > 1 && !STOP.has(t)))]
    .map((t) => (t.length > 5 ? t.replace(/(ing|ed|es|s)$/, "") : t));
  return toks.length ? toks.map((t) => `"${t}"*`).join(" OR ") : null;
}

/** How deep each retriever's list goes before fusion, and the RRF constant (the usual 60). */
export const FUSE_DEPTH = 20;
export const RRF_K = 60;

/** Reciprocal rank fusion of ranked lists of hits, keyed by doc and section; ties keep the first list's order. */
export function rrfFuse(lists: ClauseHit[][], k = RRF_K, weights: number[] = lists.map(() => 1)): ClauseHit[] {
  const by = new Map<string, { h: ClauseHit; s: number; first: number }>();
  lists.forEach((l, li) => l.forEach((h, i) => {
    const key = `${h.doc_id}#${h.section}`;
    const e = by.get(key) ?? { h, s: 0, first: li * 1_000 + i };
    e.s += weights[li] / (k + i + 1);
    by.set(key, e);
  }));
  return [...by.values()].sort((a, b) => b.s - a.s || a.first - b.first).map((e) => ({ ...e.h, score: -e.s }));
}

/**
 * hybrid: false is keyword only. fusion "union" (default) adds `extra` (default 2) sections from
 * the other-words list after the keyword top k; "rrf" fuses the two lists by reciprocal rank
 * (k rrfK, the other-words list weighted altWeight; altOnlyNewTerms searches only the added words).
 */
export interface SearchOptions { hybrid: boolean; fusion?: "union" | "rrf"; extra?: number; rrfK?: number; altWeight?: number; altOnlyNewTerms?: boolean }
export const HYBRID: SearchOptions = { hybrid: true, fusion: "union", extra: 2 };
/** B's search: keyword only (the hybrid is off by default; see the header). */
export const KEYWORD: SearchOptions = { hybrid: false };

export class ClauseSearch {
  constructor(private readonly db: Db, readonly opts: SearchOptions = KEYWORD) {}

  /** Index every policy section of the world (idempotent). */
  static async load(db: Db, world: World, opts: SearchOptions = KEYWORD): Promise<ClauseSearch> {
    const stmts = [db.prepare("DELETE FROM policy_sections")];
    for (const p of world.data.policies) for (const s of p.sections) {
      stmts.push(db.prepare("INSERT INTO policy_sections (doc_id, issuer_id, section, heading, text) VALUES (?, ?, ?, ?, ?)").bind(p.doc_id, p.issuer_id, s.section, s.heading, s.text));
    }
    stmts.push(db.prepare("INSERT INTO policy_sections_fts(policy_sections_fts) VALUES ('rebuild')"));
    await db.batch(stmts);
    return new ClauseSearch(db, opts);
  }

  /**
   * Best-matching sections of the issuer's policy. mode "others" searches every OTHER
   * issuer's policy instead: the MeMo experiment's retrieval-noise setting uses it to mix
   * same-topic clauses of the wrong issuer into a result (docs/evaluation/memo-experiment.md).
   */
  async search(issuerId: string, query: string, limit = 3, mode: "issuer" | "others" = "issuer"): Promise<ClauseHit[]> {
    const n = Math.max(1, Math.min(8, limit));
    const wider = this.opts.hybrid && mode === "issuer" ? broaderQuery(query) : query;
    if (wider === query) return this.bm25(issuerId, query, n, mode);
    const alt = this.opts.altOnlyNewTerms ? wider.slice(query.length).trim() : wider;
    const kw = await this.bm25(issuerId, query, FUSE_DEPTH, mode);
    const ex = await this.bm25(issuerId, alt, FUSE_DEPTH, mode);
    if ((this.opts.fusion ?? "union") === "union") {
      const top = kw.slice(0, n);
      // An added hit ranks after the keyword list: it takes the last keyword hit's score, so a merge by score keeps this order.
      const last = top.at(-1)?.score;
      return [...top, ...ex.filter((h) => !top.some((t) => t.section === h.section && t.doc_id === h.doc_id)).slice(0, this.opts.extra ?? 2).map((h) => ({ ...h, score: last ?? h.score }))];
    }
    return rrfFuse([kw, ex], this.opts.rrfK ?? RRF_K, [1, this.opts.altWeight ?? 1]).slice(0, n);
  }

  /** One BM25 retriever: the best `n` sections for the query (heading weighted 2, text 1). */
  async bm25(issuerId: string, query: string, n: number, mode: "issuer" | "others" = "issuer"): Promise<ClauseHit[]> {
    const q = ftsQuery(query);
    if (!q) return [];
    const { results } = await this.db.prepare(
      `SELECT s.doc_id, s.issuer_id, s.section, s.heading, s.text, bm25(policy_sections_fts, 2.0, 1.0) AS score
         FROM policy_sections_fts JOIN policy_sections s ON s.rowid = policy_sections_fts.rowid
        WHERE policy_sections_fts MATCH ? AND ${mode === "issuer" ? "s.issuer_id = ?" : "s.issuer_id <> ?"}
        ORDER BY score, s.doc_id, s.section LIMIT ?`,
    ).bind(q, issuerId, Math.max(1, n)).all<ClauseHit>();
    return results;
  }
}

/**
 * When the agreement prints its own clause numbers inside an index section (a flat text, a
 * long section cut into parts, an attached form), say so above the text, so the model cites
 * the index id. Empty on the synthetic policies, whose ids are their own numbers.
 */
function numbering(h: ClauseHit): string {
  const a = aliasesOf(h.section, h.text);
  return a.length ? `(the agreement's own clause numbers printed in this section: ${a.join(", ")}; cite it as section ${h.section})\n` : "";
}

/** Render hits as citation-ready blocks (the quote must be copied verbatim from the text). `docId` names the deal issuer's policy in the citation hint (default: the first hit's). */
export function renderHits(hits: ClauseHit[], docId = hits[0]?.doc_id): string {
  if (!hits.length) return "(no matching section)";
  return `${hits.map((h) => `[${h.doc_id} section ${h.section}] ${h.heading}\n${numbering(h)}${h.text}`).join("\n\n")}\n\nCite a section as {"doc_id": "${docId}", "section": "<section>", "quote": "<a verbatim sentence of at least 20 characters from that section>"}.`;
}

/** Interleave true hits with noise hits by bm25 score (lower is better); ties keep the true hit first. */
export function mergeByScore<T extends { score: number }>(hits: T[], noise: T[]): T[] {
  return [...hits.map((h, i) => ({ h, k: 0, i })), ...noise.map((h, i) => ({ h, k: 1, i }))].sort((a, b) => a.h.score - b.h.score || a.k - b.k || a.i - b.i).map((x) => x.h);
}
