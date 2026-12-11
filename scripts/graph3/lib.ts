/**
 * Graph experiment, round 3 (docs/evaluation/graph-round3-prereg.md): sources, the code
 * extractor (written against the dev phrase pool only), the entity graph, and the frozen
 * retrievers (base, bm25, bm25-2r, graph, graph-llm). No model is called here.
 */
import { join } from "node:path";
import { quoteProblems } from "../../src/findings/evidence.js";
import { openNodeDb, type NodeDb } from "../../src/obs/node-db.js";
import { ClauseSearch, ftsQuery } from "../../src/prototypes/proto-b/clause-search.js";
import { REPO_ROOT, loadWorldData } from "../../src/world/load-node.js";
import { World } from "../../src/world/world.js";
import { AS_OF, renderListEntry, renderOrg, type Case, type Fixture, type StatementType } from "./fixture.js";

export const T9_QUERY = "minimum transfer size prohibited transferees competitor affiliate special purpose vehicles blackout periods"; // plan.ts, check issuer_restrictions
export const T9_LIMIT = 4; // plan.ts: Math.max(3, policy_sections.length) with 6.1 to 6.4

export const norm = (s: string) => s.replace(/\s+/g, " ").replace(/[.,]+$/, "").trim().toLowerCase();

export interface Edge { owner: string; owned: string; kind: StatementType; pct: number | null; date?: string; src: string; quote: string; origin: "code" | "model" }
export interface Unit { id: string; text: string; header: string }

export class Sources {
  readonly units = new Map<string, Unit>();
  readonly orgByName = new Map<string, string>();
  readonly world: World;
  constructor(readonly fx: Fixture) {
    this.world = new World(loadWorldData());
    for (const o of fx.orgs) { this.units.set(`org:${o.org_id}`, { id: `org:${o.org_id}`, text: renderOrg(o), header: `[org:${o.org_id}]` }); this.orgByName.set(norm(o.name), o.org_id); }
    for (const e of fx.list) this.units.set(`list:RESTRICTED#${e.rp_id}`, { id: `list:RESTRICTED#${e.rp_id}`, text: renderListEntry(e), header: `[list:RESTRICTED#${e.rp_id}]` });
    for (const c of fx.cases) {
      this.units.set(c.deal_id, { id: c.deal_id, text: c.deal_text, header: `[${c.deal_id}]` });
      this.units.set(c.party_id, { id: c.party_id, text: c.party_text, header: `[${c.party_id}]` });
    }
    for (const p of this.world.data.policies) for (const s of p.sections) this.units.set(`${p.doc_id}#${s.section}`, { id: `${p.doc_id}#${s.section}`, text: s.text, header: `[${p.doc_id} section ${s.section}] ${s.heading}` });
    this.units.set("rule:FIRM-KYC#3.1", { id: "rule:FIRM-KYC#3.1", text: fx.rule.text, header: `[rule:FIRM-KYC section 3.1] ${fx.rule.heading}` });
  }
  text(id: string): string | null { return this.units.get(id)?.text ?? null; }
}

// ---- the code extractor: dev pool only ------------------------------------------------------------------
const N = "(.+?)";
const RX: { kind: StatementType; re: RegExp; map: (m: RegExpExecArray) => Omit<Edge, "src" | "quote" | "origin" | "kind"> }[] = [
  { kind: "wholly", re: new RegExp(`^${N} is a wholly owned subsidiary of ${N}\\.?$`), map: (m) => ({ owned: m[1], owner: m[2], pct: 100 }) },
  { kind: "minority", re: new RegExp(`^${N} holds a (\\d+(?:\\.\\d+)?)% non-voting minority interest in ${N}\\.?$`), map: (m) => ({ owner: m[1], pct: Number(m[2]), owned: m[3] }) },
  { kind: "holding", re: new RegExp(`^${N} holds (\\d+(?:\\.\\d+)?)% of the outstanding equity of ${N}\\.?$`), map: (m) => ({ owner: m[1], pct: Number(m[2]), owned: m[3] }) },
  { kind: "control", re: new RegExp(`^${N} is controlled by ${N}\\.?$`), map: (m) => ({ owned: m[1], owner: m[2], pct: null }) },
  { kind: "divested", re: new RegExp(`^${N} sold its entire interest in ${N} to ${N} on (\\d{4}-\\d{2}-\\d{2})\\.?$`), map: (m) => ({ owner: m[1], owned: m[2], pct: null, date: m[4] }) },
  { kind: "pending", re: new RegExp(`^${N} has agreed to acquire ${N}; closing is expected on (\\d{4}-\\d{2}-\\d{2})\\.?$`), map: (m) => ({ owner: m[1], owned: m[2], pct: null, date: m[3] }) },
];
const AFFIL = /^affiliation: wholly owned subsidiary of (.+)$/;

/** Code-built edges from every registry record and every buyer's affiliation field, each quote-checked. */
export function codeEdges(src: Sources): { edges: Edge[]; rejected: number; unparsed: number } {
  const edges: Edge[] = [];
  let rejected = 0, unparsed = 0;
  for (const o of src.fx.orgs) for (const line of o.lines) {
    const hit = RX.map((r) => ({ r, m: r.re.exec(line) })).find((x) => x.m);
    if (!hit) { unparsed++; continue; }
    const e: Edge = { ...hit.r.map(hit.m!), kind: hit.r.kind, src: `org:${o.org_id}`, quote: line, origin: "code" };
    if (quoteProblems(src.text(e.src)!, e.quote).length) { rejected++; continue; }
    edges.push(e);
  }
  for (const c of src.fx.cases) {
    const line = c.party_text.split("\n").find((l) => l.startsWith("affiliation:"))!;
    const m = AFFIL.exec(line);
    if (!m) { if (line !== "affiliation: none") unparsed++; continue; }
    const name = /^name: (.+)$/m.exec(c.party_text)![1];
    edges.push({ owner: m[1], owned: name, kind: "wholly", pct: 100, src: c.party_id, quote: line, origin: "code" });
  }
  return { edges, rejected, unparsed };
}

// ---- the entity graph ----------------------------------------------------------------------------------
export interface REdge extends Edge { from: string; to: string } // org ids: from = owner, to = owned
const controls = (e: REdge) => {
  if (e.kind === "minority") return false;
  if (e.kind === "holding") return (e.pct ?? 0) > 50;
  if (e.kind === "divested") return Boolean(e.date && e.date > AS_OF);
  if (e.kind === "pending") return Boolean(e.date && e.date <= AS_OF);
  return true; // wholly, control
};
const equity = (e: REdge): number => {
  if (e.kind === "divested") return e.date && e.date > AS_OF ? 100 : 0;
  if (e.kind === "pending") return 0;
  return e.pct ?? 0;
};

export interface GraphResult { kind: "competitor" | "restricted" | "none"; rule: "6.2" | "3.1" | null; nodes: string[]; edges: REdge[]; facts: string[]; units: string[] }

export class EntityGraph {
  readonly edges: REdge[];
  readonly dropped: number;
  constructor(readonly src: Sources, raw: Edge[]) {
    const out: REdge[] = [];
    let dropped = 0;
    for (const e of raw) {
      const from = src.orgByName.get(norm(e.owner));
      const to = src.orgByName.get(norm(e.owned));
      if (!from || !to || from === to) { dropped++; continue; }
      out.push({ ...e, from, to });
    }
    this.edges = out;
    this.dropped = dropped;
  }
  private into(x: string) { return this.edges.filter((e) => e.to === x); }
  private from(x: string) { return this.edges.filter((e) => e.from === x); }
  /** Controlling ancestors of x within depth, with the edge path to each. */
  ancestors(x: string, depth = 4): Map<string, REdge[]> {
    const seen = new Map<string, REdge[]>([[x, []]]);
    let frontier = [x];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const n of frontier) for (const e of this.into(n).filter(controls)) {
        if (seen.has(e.from)) continue;
        seen.set(e.from, [...seen.get(n)!, e]);
        next.push(e.from);
      }
      frontier = next;
    }
    return seen;
  }
  competitorNames(issuerId: string): string[] {
    const t = this.src.text(`policy:${issuerId}#6.2`) ?? "";
    return [...t.matchAll(/competitors include ([A-Z][^;]+?)(?:,\s*and any entity|\.\s|\.$)/g)].map((m) => m[1]);
  }
  restricted(): Map<string, REdge[]> {
    const S = new Map<string, REdge[]>();
    for (const e of this.src.fx.list) if (e.listed <= AS_OF && (!e.removed || e.removed > AS_OF)) { const id = this.src.orgByName.get(norm(e.name)); if (id) S.set(id, []); }
    for (let changed = true; changed;) {
      changed = false;
      const owned = new Set(this.edges.map((e) => e.to));
      for (const x of owned) {
        if (S.has(x)) continue;
        const contrib = this.into(x).filter((e) => S.has(e.from) && equity(e) > 0);
        if (contrib.reduce((a, e) => a + equity(e), 0) >= 50) { S.set(x, contrib); changed = true; }
      }
    }
    return S;
  }
  private listUnit(org: string): string | null {
    const name = this.src.fx.orgs.find((o) => o.org_id === org)!.name;
    const e = this.src.fx.list.find((x) => x.name === name);
    return e ? `list:RESTRICTED#${e.rp_id}` : null;
  }
  private name(id: string) { return this.src.fx.orgs.find((o) => o.org_id === id)!.name; }
  private say(e: REdge) { return `${this.name(e.from)} -> ${this.name(e.to)} (${e.kind}${e.pct !== null ? ` ${e.pct}%` : ""}${e.date ? ` ${e.date}` : ""}) [${e.src}]`; }

  query(c: Case): GraphResult {
    const buyer = c.buyer_org;
    const anc = this.ancestors(buyer);
    const facts: string[] = [];
    let pathEdges: REdge[] = [];
    const nodes = new Set<string>();
    // 6.2: the competitor itself, controlled by it, controlling it, or under common control with it.
    for (const cname of this.competitorNames(c.issuer_id)) {
      const C = this.src.orgByName.get(norm(cname));
      if (!C) continue;
      const cAnc = this.ancestors(C);
      // The buyer's ancestors include the buyer and C's include C, so one meeting point covers all
      // three cases: C controls the buyer (a = C), the buyer controls C (a = buyer), common control.
      const meet = [...anc.keys()].filter((a) => cAnc.has(a)).sort((x, y) => anc.get(x)!.length + cAnc.get(x)!.length - anc.get(y)!.length - cAnc.get(y)!.length);
      if (meet.length) {
        const a = meet[0];
        const e = [...anc.get(a)!, ...cAnc.get(a)!];
        pathEdges = [...pathEdges, ...e];
        [buyer, C, a, ...e.flatMap((x) => [x.from, x.to])].forEach((n) => nodes.add(n));
        facts.push(`graph path (code, as of ${AS_OF}): ${e.map((x) => this.say(x)).join("; ") || "the buyer is the competitor"}; policy:${c.issuer_id} section 6.2 names ${cname} as a competitor${a !== C ? ` and ${this.name(a)} controls both` : ""}.`);
      }
    }
    if (facts.length) return { kind: "competitor", rule: "6.2", nodes: [...nodes], edges: pathEdges, facts, units: this.unitsOf([...nodes]) };
    // FIRM-KYC 3.1: the 50 percent rule, by fixpoint.
    const S = this.restricted();
    if (S.has(buyer)) {
      const walk = (x: string, seen: Set<string>): REdge[] => (seen.has(x) ? [] : (seen.add(x), (S.get(x) ?? []).flatMap((e) => [e, ...walk(e.from, seen)])));
      const e = walk(buyer, new Set());
      e.forEach((x) => { nodes.add(x.from); nodes.add(x.to); });
      nodes.add(buyer);
      facts.push(`graph path (code, as of ${AS_OF}): Restricted Parties hold 50% or more of ${this.name(buyer)}: ${e.map((x) => this.say(x)).join("; ")}; listed: ${[...nodes].map((n) => this.listUnit(n)).filter(Boolean).join(", ")}.`);
      return { kind: "restricted", rule: "3.1", nodes: [...nodes], edges: e, facts, units: this.unitsOf([...nodes]) };
    }
    // No path: the buyer's owners up to 2 hops by any ownership edge (ended, pending and minority included).
    const near = new Set<string>([buyer]);
    let frontier = [buyer];
    for (let d = 0; d < 2; d++) { const next: string[] = []; for (const n of frontier) for (const e of this.into(n)) if (!near.has(e.from)) { near.add(e.from); next.push(e.from); } frontier = next; }
    facts.push(`graph (code, as of ${AS_OF}): no path from the buyer to a competitor named in policy:${c.issuer_id} section 6.2 or to a Restricted Party under FIRM-KYC 3.1 (${this.edges.filter((e) => near.has(e.to)).length} ownership edges read around the buyer).`);
    return { kind: "none", rule: null, nodes: [...near], edges: [], facts, units: this.unitsOf([...near]) };
  }
  private unitsOf(nodes: string[]): string[] {
    const u: string[] = [];
    for (const n of nodes) { u.push(`org:${n}`); const l = this.listUnit(n); if (l) u.push(l); }
    return [...new Set(u)];
  }
}

// ---- retrievers -------------------------------------------------------------------------------------------
/** bm25-llmk is post hoc (added after the retrieval-only results, before any test decision): BM25 sized to graph-llm's units. */
export type Variant = "base" | "bm25" | "bm25-2r" | "graph" | "graph-llm" | "bm25-llmk";
export interface Context { variant: Variant; units: string[]; added: string[]; facts: string[]; graph?: GraphResult }

export class Retrievers {
  private constructor(readonly src: Sources, readonly clauses: ClauseSearch, readonly db: NodeDb, readonly graph: EntityGraph, readonly graphLlm: EntityGraph | null) {}
  static async create(src: Sources, llmEdges: Edge[] | null): Promise<Retrievers> {
    const clauseDb = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
    const clauses = await ClauseSearch.load(clauseDb, src.world);
    const db = openNodeDb(":memory:");
    db.raw.exec("CREATE VIRTUAL TABLE units USING fts5(unit_id UNINDEXED, body)");
    const ins = db.raw.prepare("INSERT INTO units (unit_id, body) VALUES (?, ?)");
    for (const u of src.units.values()) if (u.id.startsWith("org:") || u.id.startsWith("list:")) ins.run(u.id, u.text);
    return new Retrievers(src, clauses, db, new EntityGraph(src, codeEdges(src).edges), llmEdges ? new EntityGraph(src, llmEdges) : null);
  }
  async base(c: Case): Promise<string[]> {
    const hits = await this.clauses.search(c.issuer_id, T9_QUERY, T9_LIMIT);
    return [c.deal_id, c.party_id, ...hits.map((h) => `${h.doc_id}#${h.section}`), "rule:FIRM-KYC#3.1"];
  }
  bm25(query: string, k: number, exclude: Set<string> = new Set()): string[] {
    const q = ftsQuery(query);
    if (!q || k <= 0) return [];
    const rows = this.db.raw.prepare("SELECT unit_id FROM units WHERE units MATCH ? ORDER BY bm25(units), unit_id LIMIT ?").all(q, k + exclude.size) as { unit_id: string }[];
    return rows.map((r) => r.unit_id).filter((u) => !exclude.has(u)).slice(0, k);
  }
  buyerQuery(c: Case): string {
    const name = /^name: (.+)$/m.exec(c.party_text)![1];
    const aff = /^affiliation: (.+)$/m.exec(c.party_text)![1];
    return `${name} ${aff === "none" ? "" : aff}`;
  }
  /** Round-2 query for bm25-2r: the names and ownership lines of the round-1 units (no field labels). */
  private feedback(units: string[]): string {
    return units.map((u) => {
      const t = this.src.text(u) ?? "";
      if (u.startsWith("list:")) return /name: ([^|]+)/.exec(t)?.[1] ?? "";
      return t.split("\n").filter((l) => !/^(org_id|entity_type|jurisdiction|ownership):/.test(l)).map((l) => l.replace(/^name: /, "")).join(" ");
    }).join(" ");
  }
  async context(c: Case, v: Variant): Promise<Context> {
    const base = await this.base(c);
    if (v === "base") return { variant: v, units: base, added: [], facts: [] };
    const g = this.graph.query(c);
    const k = g.units.length;
    if (v === "graph") return { variant: v, units: [...base, ...g.units], added: g.units, facts: g.facts, graph: g };
    if (v === "graph-llm") {
      const gl = this.graphLlm!.query(c);
      return { variant: v, units: [...base, ...gl.units], added: gl.units, facts: gl.facts, graph: gl };
    }
    if (v === "bm25") { const a = this.bm25(this.buyerQuery(c), k); return { variant: v, units: [...base, ...a], added: a, facts: [] }; }
    if (v === "bm25-llmk") { const a = this.bm25(this.buyerQuery(c), this.graphLlm!.query(c).units.length); return { variant: v, units: [...base, ...a], added: a, facts: [] }; }
    const r1 = this.bm25(this.buyerQuery(c), Math.ceil(k / 2));
    const r2 = this.bm25(this.feedback(r1), k - r1.length, new Set(r1));
    const a = [...r1, ...r2];
    return { variant: v, units: [...base, ...a], added: a, facts: [] };
  }
}

export function renderContext(src: Sources, ctx: Context): string {
  const blocks = ctx.units.map((id) => { const u = src.units.get(id)!; return `${u.header}\n${u.text}`; });
  return [...blocks, ...(ctx.facts.length ? ["## Code-written graph lines (computed from the records above and the registry; check them against the records)", ...ctx.facts] : [])].join("\n\n");
}

export const groupsMet = (groups: string[][], units: string[]) => groups.every((g) => g.some((u) => units.includes(u)));
