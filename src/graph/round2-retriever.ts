/**
 * Graph experiment, round 2: the frozen retriever variants (docs/evaluation/graph-experiment.md,
 * entry 3), shared by the retrieval test (scripts/graph/graph-eval-r2.ts) and the citation run
 * (scripts/graph/graph-cite-r2.ts), so both give the model exactly the same sections.
 *
 *   hop1cap3      round 1's capped one hop (reference)
 *   parts-cap3    one hop with next_part links between /pN parts, at most 3 added
 *   whole         each top-3 hit replaced by its whole section
 *   terms-cap3    sections that define or use a defined term matching the question, at most 3
 *   rights-cap3   sections holding a model-built right / trigger matching the question, at most 3
 * and, for each, the same-size BM25 control: FTS5 top 3 + the number of sections it added.
 * Node-only (it opens LadybugDB for the store check).
 */
import { join } from "node:path";
import type { Db } from "../obs/db.js";
import { openNodeDb } from "../obs/node-db.js";
import { ClauseSearch } from "../prototypes/proto-b/clause-search.js";
import { REPO_ROOT } from "../world/load-node.js";
import type { IssuerPolicy, WorldData } from "../world/types.js";
import { World } from "../world/world.js";
import { buildPolicyGraph, type PolicyGraph } from "./extract.js";
import { capByQuery, fullRanking, type RankedSection } from "./expand.js";
import { GraphDb } from "./graph-db.js";
import { loadLinks, oneHop } from "./link-table.js";
import { nameMatches, tokens, wholeSection, type ModelEdge } from "./round2.js";

export const GRAPH_VARIANTS = ["hop1cap3", "parts-cap3", "whole", "terms-cap3", "rights-cap3"] as const;
export type GraphVariant = (typeof GRAPH_VARIANTS)[number];

export interface Round2Sets {
  top3: string[];
  /** Every matching section, best BM25 first (ClauseSearch without its limit). */
  ranking: RankedSection[];
  sets: Record<GraphVariant, string[]>;
  controls: Record<GraphVariant, string[]>;
  matched_terms: string[];
  matched_rights: string[];
  parts_sql_equals_cypher: boolean;
}

export class Round2Retriever {
  private constructor(
    readonly world: World,
    readonly search: ClauseSearch,
    private readonly base: Db,
    private readonly parts: Db,
    private readonly gdb: GraphDb,
    readonly baseGraphs: PolicyGraph[],
    readonly partGraphs: PolicyGraph[],
    private readonly policies: IssuerPolicy[],
    private readonly namesByDoc: Map<string, string[]>,
  ) {}

  static async create(policies: IssuerPolicy[], rights: ModelEdge[]): Promise<Round2Retriever> {
    const world = new World({ manifest: { as_of: "2026-11-30T16:00:00Z", data_version: "real-rules" }, playbook: "", issuers: [], policies, parties: [], staff: [], deals: [], checklist: [], documents: [], messages: [], events: [], rules: [] } as unknown as WorldData);
    const open = async (graphs: PolicyGraph[]) => {
      const db = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
      const search = await ClauseSearch.load(db, world);
      await loadLinks(db, graphs);
      return { db, search };
    };
    const baseGraphs = policies.map((p) => buildPolicyGraph(p));
    const partGraphs = policies.map((p) => buildPolicyGraph(p, { nextParts: true }));
    const base = await open(baseGraphs);
    const parts = await open(partGraphs);
    // The model layer lives in the same link table, labelled origin "model".
    if (rights.length) {
      await parts.db.batch(rights.map((e) => parts.db.prepare("INSERT OR IGNORE INTO policy_links (doc_id, issuer_id, kind, src, dst, quote, basis, origin, resolved) VALUES (?, ?, ?, ?, ?, ?, 'text', 'model', NULL)")
        .bind(e.doc_id, e.doc_id.replace(/^policy:/, ""), e.kind, e.section, e.name, e.quote)));
    }
    const names = new Map<string, string[]>();
    for (const e of rights) names.set(e.doc_id, [...new Set([...(names.get(e.doc_id) ?? []), e.name])]);
    return new Round2Retriever(world, base.search, base.db, parts.db, await GraphDb.create(partGraphs), baseGraphs, partGraphs, policies, names);
  }

  private rank(doc: string, cands: { section: string; tier: number }[], ranking: RankedSection[], exclude: string[], cap: number): string[] {
    const ids = this.policies.find((p) => p.doc_id === doc)!.sections.map((s) => s.section);
    const score = new Map(ranking.map((r) => [r.section, r.score]));
    const best = new Map<string, number>();
    for (const c of cands) if (!exclude.includes(c.section)) best.set(c.section, Math.min(best.get(c.section) ?? Infinity, c.tier));
    return [...best].map(([section, tier]) => ({ section, tier, s: score.get(section) ?? Infinity, o: ids.indexOf(section) }))
      .sort((a, b) => (a.s === b.s ? 0 : a.s - b.s) || a.tier - b.tier || a.o - b.o)
      .slice(0, cap).map((x) => x.section);
  }

  async sets(issuerId: string, question: string, query: string): Promise<Round2Sets> {
    const doc = `policy:${issuerId}`;
    const top3 = (await this.search.search(issuerId, query, 3)).map((h) => h.section);
    const ranking = await fullRanking(this.base, issuerId, query);
    if (ranking.slice(0, 3).map((r) => r.section).join() !== top3.join()) throw new Error(`${issuerId} "${query}": ranking disagrees with ClauseSearch's top 3`);
    const qTokens = tokens(`${question} ${query}`);
    const partsN = await oneHop(this.parts, doc, top3);
    const partsCy = await this.gdb.oneHop(doc, top3);
    // Term-entry seeds: defined terms whose name matches the question; their definers (tier 0) and users (tier 1).
    const terms = this.baseGraphs.find((g) => g.doc_id === doc)!.terms.filter((t) => nameMatches(t, qTokens));
    const termRows = terms.length ? (await this.base.prepare("SELECT src AS section, kind FROM policy_links WHERE doc_id = ? AND kind IN ('defines', 'uses') AND dst IN (SELECT value FROM json_each(?))").bind(doc, JSON.stringify(terms)).all<{ section: string; kind: string }>()).results : [];
    // Model layer: rights / triggers whose name matches the question.
    const rights = (this.namesByDoc.get(doc) ?? []).filter((n) => nameMatches(n, qTokens));
    const rightRows = rights.length ? (await this.parts.prepare("SELECT src AS section FROM policy_links WHERE doc_id = ? AND origin = 'model' AND kind IN ('right', 'trigger') AND dst IN (SELECT value FROM json_each(?))").bind(doc, JSON.stringify(rights)).all<{ section: string }>()).results : [];
    const sets: Record<GraphVariant, string[]> = {
      hop1cap3: [...top3, ...capByQuery(await oneHop(this.base, doc, top3), ranking, 3).map((n) => n.section)],
      "parts-cap3": [...top3, ...capByQuery(partsN, ranking, 3).map((n) => n.section)],
      whole: wholeSection(this.policies.find((p) => p.doc_id === doc)!.sections.map((s) => s.section), top3),
      "terms-cap3": [...top3, ...this.rank(doc, termRows.map((r) => ({ section: r.section, tier: r.kind === "defines" ? 0 : 1 })), ranking, top3, 3)],
      "rights-cap3": [...top3, ...this.rank(doc, rightRows.map((r) => ({ section: r.section, tier: 0 })), ranking, top3, 3)],
    };
    const all = ranking.map((r) => r.section);
    const controls = Object.fromEntries(GRAPH_VARIANTS.map((v) => [v, all.slice(0, 3 + Math.max(0, sets[v].length - 3))])) as Record<GraphVariant, string[]>;
    return { top3, ranking, sets, controls, matched_terms: terms, matched_rights: rights, parts_sql_equals_cypher: JSON.stringify(partsN) === JSON.stringify(partsCy) };
  }

  async close(): Promise<void> {
    await this.gdb.close();
  }
}
