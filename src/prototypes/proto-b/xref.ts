/**
 * Cross-reference following for the Deal Monitor agent's issuer-rule retrieval: behind a flag
 * (RetrievalConfig.xref), off by default. Pre-registration and results:
 * docs/evaluation/xref-round-prereg.md and docs/evaluation/xref-round.md.
 *
 * When keyword search returns a section that explicitly refers to another section of the same
 * policy ("Section 3.2") or uses a term another section defines (§3.3 uses "Company ROFR Period",
 * which §3.2 defines), code appends that section after the hits as supporting text. The keyword hits
 * stay exactly as they are, in their order; at most `max` linked sections are added after them.
 * Nothing is reranked and no model is called.
 *
 * The links are the code-built graph of src/graph/extract.ts, the one the link table stores and the
 * review queue shows as "Related:" (src/graph/link-table.ts). crossRefs returns the link table's
 * one-hop rows of two kinds only, refers and definition, in the same order (refers before definition,
 * then by the hit's rank, then by section), computed in code from the policy so Node and the Worker
 * need no link table to run it. test/xref.test.ts checks it row for row against oneHop.
 */
import { buildPolicyGraph, type PolicyGraph } from "../../graph/extract.js";
import { VIA_ORDER, type Neighbour } from "../../graph/link-table.js";
import type { IssuerPolicy } from "../../world/types.js";
import type { World } from "../../world/world.js";
import type { ClauseHit } from "./clause-search.js";

/** At most this many linked sections per search in the flag-on configuration (fixed before any measurement). */
export const XREF_MAX = 2;

/** The two link kinds followed: the hit names the section, or uses a term the section defines. */
export const XREF_VIAS = ["refers", "definition"] as const;
export type XrefVia = (typeof XREF_VIAS)[number];

/** A linked section, ready to render after the keyword hits. */
export type LinkedHit = ClauseHit & { via: XrefVia; from: string };

const graphs = new WeakMap<IssuerPolicy, PolicyGraph>();
function graphOf(p: IssuerPolicy): PolicyGraph {
  let g = graphs.get(p);
  if (!g) { g = buildPolicyGraph(p); graphs.set(p, g); }
  return g;
}

/** The refers and definition one-hop rows of `hits` in the policy, as the link table's oneHop returns them for those two kinds. */
export function crossRefs(policy: IssuerPolicy, hits: string[]): Neighbour[] {
  const g = graphOf(policy);
  const inHits = new Set(hits);
  const rows = new Map<string, Neighbour>();
  const add = (section: string, via: XrefVia, from: string) => { if (!inHits.has(section)) rows.set(`${via}|${section}|${from}`, { section, via, from }); };
  for (const e of g.edges) if (e.kind === "refers" && inHits.has(e.src)) add(e.dst, "refers", e.src);
  const definers = new Map<string, string[]>();
  for (const e of g.edges) if (e.kind === "defines") definers.set(e.dst, [...(definers.get(e.dst) ?? []), e.src]);
  for (const e of g.edges) if (e.kind === "uses" && inHits.has(e.src)) for (const d of definers.get(e.dst) ?? []) add(d, "definition", e.src);
  const pos = new Map(hits.map((h, i) => [h, i]));
  return [...rows.values()].sort((a, b) => VIA_ORDER.indexOf(a.via) - VIA_ORDER.indexOf(b.via)
    || pos.get(a.from)! - pos.get(b.from)! || a.section.localeCompare(b.section));
}

/**
 * Up to `max` sections linked from the hits, each once, as hits to append after them. Only hits of one
 * policy are followed (the first hit's: the deal issuer's own policy), and only to sections of that
 * policy. Empty when `max` is 0 or there are no hits.
 */
export function linkedHits(world: World, hits: ClauseHit[], max: number): LinkedHit[] {
  if (max <= 0 || !hits.length) return [];
  const docId = hits[0].doc_id;
  const policy = world.policy(docId);
  if (!policy) return [];
  const own = hits.filter((h) => h.doc_id === docId).map((h) => h.section);
  const out: LinkedHit[] = [];
  for (const n of crossRefs(policy, own)) {
    if (out.length >= max) break;
    if (out.some((x) => x.section === n.section)) continue;
    const s = policy.sections.find((x) => x.section === n.section);
    if (!s) continue;
    out.push({ doc_id: docId, issuer_id: policy.issuer_id, section: s.section, heading: s.heading, text: s.text, score: 0, via: n.via as XrefVia, from: n.from });
  }
  return out;
}

/** The line that opens the linked sections in a search result; the plan step splits on it. */
export const LINKED_HEADER = "Linked sections (supporting text added by code: a section above refers to each one, or uses a term it defines):";

/** How a linked section relates to the hit it was reached from, written on its block's first line. */
export function linkNote(h: Pick<LinkedHit, "via" | "from">): string {
  return h.via === "refers" ? `(linked: section ${h.from} refers to it)` : `(linked: section ${h.from} uses a term defined here)`;
}
