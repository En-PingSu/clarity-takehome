/**
 * The ownership route's entity graph (docs/evaluation/ownership-route.md): graph round 3's graph
 * (scripts/graph3/lib.ts, EntityGraph) over the ownership registry a world may carry, for the
 * Deal Monitor agent's transferee check (T9). Two uses, both by code:
 *   - it chooses what the agent reads: the registry and list records of every node on a deciding
 *     path (control edges up to 4 hops each way; FIRM-KYC 3.1's 50 percent rule by fixpoint), or,
 *     with no path, of the buyer's owners up to 2 hops by any ownership edge (round 3's units);
 *   - its path verdict is the detector that runs beside the model. The verdict and the path are
 *     never put in the agent's prompt (the ablation, docs/evaluation/ownership-ablation.md). A buyer
 *     with no node gives the detector no view, so the cross-check does not compare it.
 *
 * Links are the registry's link rows (validated with the world: registryProblems). A row is kept only if
 *   - its quote is verbatim in its source record (the shared verifier's quoteProblems),
 *   - both names resolve to registry organisations, and
 *   - its source is the owned side's own record: a whole ownership line of the owned organisation's registry
 *     record, or the affiliation field of the party record whose name is the owned side, and that quote names
 *     the owner. Any other source (a message, a document, another organisation's record) is dropped, so no mail
 *     or document text can add a link.
 * These checks bind a row to its endpoints; they do not verify direction, percentage, date or kind beyond the
 * quote. For the 50 percent rule only exact re-reports of one stake merge (same owner, owned side, kind,
 * percentage and date), so one stake reported by two records is not summed twice while split holdings from
 * one owner sum. Two distinct stakes of the same size and date from one owner still merge.
 *
 * A buyer with no registry record is a node of its own (its party id). Its party record's
 * affiliation line, read by round 3's code rule (dev phrasing only), gives its one link.
 */
import { normalizeQuote, quoteProblems } from "../findings/evidence.js";
import { A, type ObsEvent } from "../obs/events.js";
import type { OwnershipLink, RestrictedEntry } from "../world/types.js";
import { registryName, splitSource, type World } from "../world/world.js";

/** The firm's restricted-party rule the route adds to the T9 check (synthetic, graph round 3). */
export const RESTRICTED_RULE = { doc_id: "rule:FIRM-KYC", section: "3.1" } as const;
export const CONTROL_HOPS = 4;
export const NEAR_HOPS = 2;

export const norm = registryName;
const AFFIL = /^affiliation: wholly owned subsidiary of (.+)$/;

/** A link with its endpoints resolved to node ids: from = owner, to = owned. */
export interface Edge extends OwnershipLink { from: string; to: string }

export interface OwnershipPath {
  kind: "competitor" | "restricted" | "none";
  rule: "6.2" | "3.1" | null;
  /** The buyer's node: its registry org id, its party id when only its affiliation line links it, or null. */
  buyer: string | null;
  nodes: string[];
  edges: Edge[];
  /** The registry and list records the agent reads, in path order. */
  units: string[];
  /** The path in words, for the logs and a person's review. Never shown to the model. */
  path: string;
}

export class OwnershipGraph {
  readonly edges: Edge[];
  readonly dropped = { quote: 0, unresolved: 0, provenance: 0 };
  private readonly orgByName = new Map<string, string>();
  private readonly nameById = new Map<string, string>();
  private readonly list: RestrictedEntry[];
  private readonly asOf: string;

  constructor(readonly world: World) {
    const reg = world.data.registry;
    if (!reg) throw new Error("ownership graph: this world has no ownership registry");
    this.asOf = world.manifest.as_of_date;
    this.list = reg.restricted;
    for (const o of reg.orgs) { this.orgByName.set(norm(o.name), o.org_id); this.nameById.set(o.org_id, o.name); }
    const out: Edge[] = [];
    for (const l of reg.links) {
      const text = world.render(l.src);
      if (text === null || quoteProblems(text, l.quote).length) { this.dropped.quote++; continue; }
      const from = this.orgByName.get(norm(l.owner));
      const to = this.orgByName.get(norm(l.owned));
      if (!from || !to || from === to) { this.dropped.unresolved++; continue; }
      if (!this.boundToEndpoints(l, to)) { this.dropped.provenance++; continue; }
      out.push({ ...l, from, to });
    }
    this.edges = out;
  }

  /** Is the row's source the owned side's own record, quoting a whole ownership statement that names the owner? */
  private boundToEndpoints(l: OwnershipLink, to: string): boolean {
    const [kind, id] = splitSource(l.src);
    const q = normalizeQuote(l.quote);
    if (!q.toLowerCase().includes(normalizeQuote(norm(l.owner)))) return false;
    if (kind === "org") return id === to && (this.world.registryOrg(id)?.lines ?? []).some((line) => normalizeQuote(line) === q);
    if (kind === "party") {
      const p = this.world.party(id);
      return Boolean(p && p.affiliation && norm(p.name) === norm(l.owned) && q === normalizeQuote(`affiliation: ${p.affiliation}`));
    }
    return false;
  }

  private controls(e: Edge): boolean {
    if (e.kind === "minority") return false;
    if (e.kind === "holding") return (e.pct ?? 0) > 50;
    if (e.kind === "divested") return Boolean(e.date && e.date > this.asOf);
    if (e.kind === "pending") return Boolean(e.date && e.date <= this.asOf);
    return true; // wholly, control
  }
  private equity(e: Edge): number {
    if (e.kind === "divested") return e.date && e.date > this.asOf ? 100 : 0;
    if (e.kind === "pending") return 0;
    return e.pct ?? 0;
  }
  private name(id: string): string { return this.nameById.get(id) ?? this.world.party(id)?.name ?? id; }
  private say(e: Edge): string { return `${this.name(e.from)} -> ${this.name(e.to)} (${e.kind}${e.pct !== null ? ` ${e.pct}%` : ""}${e.date ? ` ${e.date}` : ""}) [${e.src}]`; }

  /** Controlling ancestors of x within depth, each with its edge path from x. */
  private ancestors(edges: Edge[], x: string, depth = CONTROL_HOPS): Map<string, Edge[]> {
    const seen = new Map<string, Edge[]>([[x, []]]);
    let frontier = [x];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const n of frontier) for (const e of edges.filter((y) => y.to === n && this.controls(y))) {
        if (seen.has(e.from)) continue;
        seen.set(e.from, [...seen.get(n)!, e]);
        next.push(e.from);
      }
      frontier = next;
    }
    return seen;
  }

  /** Competitors named in section 6.2 of an issuer's policy (round 3's pattern). */
  competitorNames(issuerId: string): string[] {
    const t = this.world.policy(issuerId)?.sections.find((s) => s.section === "6.2")?.text ?? "";
    return [...t.matchAll(/competitors include ([A-Z][^;]+?)(?:,\s*and any entity|\.\s|\.$)/g)].map((m) => m[1]);
  }

  /** Restricted Parties as of the as-of date, and every node 50 percent or more held by them (fixpoint). */
  private restricted(edges: Edge[]): Map<string, Edge[]> {
    const S = new Map<string, Edge[]>();
    for (const e of this.list) if (this.active(e)) { const id = this.orgByName.get(norm(e.name)); if (id) S.set(id, []); }
    for (let changed = true; changed;) {
      changed = false;
      for (const x of new Set(edges.map((e) => e.to))) {
        if (S.has(x)) continue;
        // Exact re-reports of one stake (same owner, kind, percentage and date) add it once; distinct stakes sum.
        const stakes = new Map<string, Edge>();
        for (const e of edges) {
          if (e.to !== x || !S.has(e.from) || this.equity(e) <= 0) continue;
          const k = `${e.from}|${e.kind}|${e.pct ?? ""}|${e.date ?? ""}`;
          if (!stakes.has(k)) stakes.set(k, e);
        }
        const contrib = [...stakes.values()];
        if (contrib.reduce((a, e) => a + this.equity(e), 0) >= 50) { S.set(x, contrib); changed = true; }
      }
    }
    return S;
  }

  private active(e: RestrictedEntry): boolean { return e.listed <= this.asOf && (!e.removed || e.removed > this.asOf); }

  /** The node's restricted-list record: the entry active at the as-of date, else the first entry with its name. */
  private listUnit(node: string): string | null {
    const name = norm(this.name(node));
    const all = this.list.filter((x) => norm(x.name) === name);
    const e = all.find((x) => this.active(x)) ?? all[0];
    return e ? `list:RESTRICTED#${e.rp_id}` : null;
  }
  private unitsOf(nodes: string[]): string[] {
    const u: string[] = [];
    for (const n of nodes) {
      if (this.nameById.has(n)) u.push(`org:${n}`);
      const l = this.listUnit(n);
      if (l) u.push(l);
    }
    return [...new Set(u)];
  }

  /** The buyer's node and any link its party record adds (only when the registry has no record for it). */
  private buyerNode(partyId: string): { node: string | null; extra: Edge[] } {
    const p = this.world.party(partyId);
    if (!p) return { node: null, extra: [] };
    const org = this.orgByName.get(norm(p.name));
    if (org) return { node: org, extra: [] };
    const quote = `affiliation: ${p.affiliation ?? "none"}`;
    const m = AFFIL.exec(quote);
    const owner = m ? this.orgByName.get(norm(m[1])) : undefined;
    const src = `party:${p.party_id}`;
    if (!m || !owner || quoteProblems(this.world.render(src) ?? "", quote).length) return { node: null, extra: [] };
    return { node: src, extra: [{ owner: m[1], owned: p.name, kind: "wholly", pct: 100, src, quote, origin: "code", from: owner, to: src }] };
  }

  /** The deal's buyer against the deal issuer's 6.2 competitors, then against FIRM-KYC 3.1. */
  query(dealId: string): OwnershipPath {
    const deal = this.world.deal(dealId);
    if (!deal) throw new Error(`ownership graph: unknown deal ${dealId}`);
    const { node: buyer, extra } = this.buyerNode(deal.buyer_id);
    if (!buyer) return { kind: "none", rule: null, buyer: null, nodes: [], edges: [], units: [], path: "no path: the buyer has no registry record, and its record names no owner the registry knows" };
    const edges = extra.length ? [...this.edges, ...extra] : this.edges;
    const anc = this.ancestors(edges, buyer);
    const lines: string[] = [];
    let pathEdges: Edge[] = [];
    const nodes = new Set<string>();
    // 6.2: the competitor itself, controlled by it, controlling it, or under common control with it. The buyer's
    // ancestors include the buyer and the competitor's include the competitor, so one meeting point covers all three.
    for (const cname of this.competitorNames(deal.issuer_id)) {
      const C = this.orgByName.get(norm(cname));
      if (!C) continue;
      const cAnc = this.ancestors(edges, C);
      const meet = [...anc.keys()].filter((a) => cAnc.has(a)).sort((x, y) => anc.get(x)!.length + cAnc.get(x)!.length - anc.get(y)!.length - cAnc.get(y)!.length);
      if (!meet.length) continue;
      const a = meet[0];
      const e = [...anc.get(a)!, ...cAnc.get(a)!];
      pathEdges = [...pathEdges, ...e];
      [buyer, C, a, ...e.flatMap((x) => [x.from, x.to])].forEach((n) => nodes.add(n));
      lines.push(`a path to a competitor (policy:${deal.issuer_id} section 6.2 names ${cname}${a !== C ? `; ${this.name(a)} controls both` : ""}): ${e.map((x) => this.say(x)).join("; ") || "the buyer is the competitor"}`);
    }
    if (lines.length) return { kind: "competitor", rule: "6.2", buyer, nodes: [...nodes], edges: pathEdges, units: this.unitsOf([...nodes]), path: lines.join(" | ") };
    const S = this.restricted(edges);
    if (S.has(buyer)) {
      const walk = (x: string, seen: Set<string>): Edge[] => (seen.has(x) ? [] : (seen.add(x), (S.get(x) ?? []).flatMap((e) => [e, ...walk(e.from, seen)])));
      const e = walk(buyer, new Set());
      e.forEach((x) => { nodes.add(x.from); nodes.add(x.to); });
      nodes.add(buyer);
      return {
        kind: "restricted", rule: "3.1", buyer, nodes: [...nodes], edges: e, units: this.unitsOf([...nodes]),
        path: `a path to Restricted Parties (FIRM-KYC 3.1: 50 percent or more of ${this.name(buyer)}): ${e.map((x) => this.say(x)).join("; ")}; listed: ${[...nodes].map((n) => this.listUnit(n)).filter(Boolean).join(", ")}`,
      };
    }
    // No path: the buyer's owners up to 2 hops by any ownership edge (ended, pending and minority included).
    const near = new Set<string>([buyer]);
    let frontier = [buyer];
    for (let d = 0; d < NEAR_HOPS; d++) {
      const next: string[] = [];
      for (const n of frontier) for (const e of edges.filter((y) => y.to === n)) if (!near.has(e.from)) { near.add(e.from); next.push(e.from); }
      frontier = next;
    }
    return { kind: "none", rule: null, buyer, nodes: [...near], edges: [], units: this.unitsOf([...near]), path: `no path to a competitor named in policy:${deal.issuer_id} section 6.2 or to a Restricted Party under FIRM-KYC 3.1 (${edges.filter((e) => near.has(e.to)).length} ownership links read around the buyer)` };
  }
}

const GRAPHS = new WeakMap<World, OwnershipGraph>();

/** The world's ownership graph, built once per world; null when the world carries no ownership registry. */
export function ownershipGraph(world: World): OwnershipGraph | null {
  if (!world.data.registry) return null;
  let g = GRAPHS.get(world);
  if (!g) { g = new OwnershipGraph(world); GRAPHS.set(world, g); }
  return g;
}

/**
 * What the agent reads for the T9 check: the chosen records, in path order, then FIRM-KYC 3.1 when the
 * world has it. The header is the same whatever the graph found, and no path or verdict line is added.
 */
export function renderOwnershipRecords(world: World, dealId: string, p: OwnershipPath): string {
  const deal = world.deal(dealId)!;
  const buyer = world.party(deal.buyer_id)!;
  const blocks = p.units.map((u) => `[${u}]\n${world.render(u)}`);
  const rule = world.rule(RESTRICTED_RULE.doc_id)?.sections.find((s) => s.section === RESTRICTED_RULE.section);
  return [
    blocks.length
      ? `Registry and restricted-list records linked to the buyer ${buyer.name} (party:${buyer.party_id}) through the registry's ownership and control links, as of ${world.manifest.as_of_date}. They are data chosen by code; read them and decide. Cite a record as {"source_id": "org:ORG-…" or "list:RESTRICTED#RP-…", "quote": "<verbatim>"}.`
      : `No registry record or ownership link was found for the buyer ${buyer.name} (party:${buyer.party_id}).`,
    ...blocks,
    ...(rule ? [`[${RESTRICTED_RULE.doc_id} section ${rule.section}] ${rule.heading}\n${rule.text}\n\nCite it as {"doc_id": "${RESTRICTED_RULE.doc_id}", "section": "${rule.section}", "quote": "<a verbatim sentence of at least 20 characters from that section>"}.`] : []),
  ].join("\n\n");
}

/**
 * The registry and list records each entity's run read through an allowed get_ownership_records call, from its
 * events. The shared scorer and the round's analysis pass these to checkFinding, so a finding is validated against
 * the records its own run was shown, as the agent's verifier did.
 */
export function registryReads(events: readonly ObsEvent[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.event !== "tool_call" || e.attributes[A.toolName] !== "get_ownership_records" || e.attributes[A.decision] !== "allowed" || !e.entity) continue;
    const res = e.attributes[A.toolResources];
    const list = Array.isArray(res) ? res : typeof res === "string" ? (JSON.parse(res) as unknown[]) : [];
    const set = out.get(e.entity) ?? new Set<string>();
    for (const r of list) if (typeof r === "string" && (r.startsWith("org:") || r.startsWith("list:"))) set.add(r);
    out.set(e.entity, set);
  }
  return out;
}
