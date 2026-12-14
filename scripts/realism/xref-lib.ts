/**
 * Cross-reference following, the cross-reference round's offline helper (docs/evaluation/xref-round.md).
 * It is not wired into the Deal Monitor agent: the round's paid runs used the citation harness
 * (xref-round-cite.ts), and its synthetic measure re-derives the agent's plan-step retrieval offline
 * (xref-round-synthetic.ts). The agent-level wiring the round first measured with is at commit 11bd1cf;
 * it was withdrawn after review, because its plan step read linked sections back out of rendered text.
 *
 * Given keyword hits, code appends sections of the same policy that a hit explicitly refers to ("Section
 * 3.2") or whose defined terms a hit uses (§3.3 uses "Company ROFR Period", which §3.2 defines), after
 * the hits, as supporting text. The hits stay exactly as they are, in their order; at most XREF_MAX
 * linked sections are added. Nothing is reranked and no model is called.
 *
 * The links are the code-built graph of src/graph/extract.ts, the one the link table stores and the review
 * queue shows as "Related:" (src/graph/link-table.ts). crossRefs returns the link table's one-hop rows of
 * two kinds only, refers and definition, in the same order (refers before definition, then by the hit's
 * rank, then by section). test/xref.test.ts checks it row for row against oneHop.
 */
import { buildPolicyGraph, type PolicyGraph } from "../../src/graph/extract.js";
import { VIA_ORDER, type Neighbour } from "../../src/graph/link-table.js";
import { renderHits, type ClauseHit } from "../../src/prototypes/proto-b/clause-search.js";
import type { IssuerPolicy } from "../../src/world/types.js";
import type { World } from "../../src/world/world.js";

/** At most this many linked sections per search (fixed before any measurement). */
export const XREF_MAX = 2;

/** The two link kinds followed: the hit names the section, or uses a term the section defines. */
export type XrefVia = "refers" | "definition";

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
 * policy are followed (the first hit's: the question's or deal issuer's own policy), and only to sections
 * of that policy. `max` must be an integer from 0 to XREF_MAX; 0 gives none.
 */
export function linkedHits(world: World, hits: ClauseHit[], max: number): LinkedHit[] {
  if (!Number.isInteger(max) || max < 0 || max > XREF_MAX) throw new Error(`linked sections per search must be an integer from 0 to ${XREF_MAX}, got ${max}`);
  if (max === 0 || !hits.length) return [];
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

/** The line that opens the linked sections in a rendered search result. */
export const LINKED_HEADER = "Linked sections (supporting text added by code: a section above refers to each one, or uses a term it defines):";

/** How a linked section relates to the hit it was reached from, written on its block's first line. */
export function linkNote(h: Pick<LinkedHit, "via" | "from">): string {
  return h.via === "refers" ? `(linked: section ${h.from} refers to it)` : `(linked: section ${h.from} uses a term defined here)`;
}

const CITE_FOOTER = "\n\nCite a section as {";

/**
 * The search result the round's XR arm showed: the agent's own rendering of the hits (renderHits, unchanged),
 * then LINKED_HEADER and each linked section's block, its first line carrying linkNote, before the citation
 * footer. With no linked section it is renderHits's output exactly.
 */
export function renderWithLinks(hits: ClauseHit[], linked: LinkedHit[], docId = hits[0]?.doc_id): string {
  const plain = renderHits(hits, docId);
  if (!linked.length || !hits.length) return plain;
  const cut = plain.lastIndexOf(CITE_FOOTER);
  const block = (h: LinkedHit) => {
    const one = renderHits([h], h.doc_id);
    const body = one.slice(0, one.lastIndexOf(CITE_FOOTER));
    const nl = body.indexOf("\n");
    return `${body.slice(0, nl)} ${linkNote(h)}${body.slice(nl)}`;
  };
  return `${plain.slice(0, cut)}\n\n${LINKED_HEADER}\n\n${linked.map(block).join("\n\n")}${plain.slice(cut)}`;
}
