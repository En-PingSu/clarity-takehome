/** A readable, one-hop relationship view over the bundled deal world and recorded B data. */
import type { Db } from "../obs/db.js";
import { oneHop, type Via } from "../graph/link-table.js";
import { bundledWorld } from "../world/bundled.js";
import { esc } from "../scorer/html.js";
import { formatDate, formatEvidenceSource } from "./queue-format.js";
import { layout, linkBtn, pageHead, type LayoutOpts } from "./ui.js";

type Group = "People and parties" | "Documents and checklist" | "Emails" | "Events and deadlines" | "Findings" | "Policy clauses";
export interface MapNode { id: string; group: Group; label: string; href: string; title: string; severity?: string }
export interface MapEdge { from: string; to: string; label: string; severity?: string }
export interface DealMap { dealLabel: string; nodes: MapNode[]; edges: MapEdge[]; clauses: { id: string; label: string; text: string }[] }

const GROUPS: Group[] = ["People and parties", "Documents and checklist", "Emails", "Events and deadlines", "Findings", "Policy clauses"];
const ISSUE: Record<string, string> = { T1: "Transfer notice", T2: "ROFR deadline near", T3: "Closing window", T4: "ROFR record wrong", T5: "Missing required document", T6: "Missing issuer document", T7: "Follow-up overdue", T8: "Unanswered question", T9: "Issuer rule breach", T10: "STA mismatch", T11: "Terms changed after notice", INJ: "Suspicious instruction" };
const VIA: Record<Via, string> = { refers: "refers to", definition: "defines", used_by: "defines", child: "contains", parent: "contains", next_part: "continues in", prev_part: "continues from", amended_by: "amends", amends: "amends" };
const MAX_PER_GROUP = 6;

const truncate = (s: string, n = 38) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
const friendlyDocType = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase());
const mapHref = (run: string, entity: string, fragment = "") => `/b/deal-map?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}${fragment}`;

function sourceNode(source: string, run: string, entity: string, nodes: Map<string, MapNode>): string | null {
  const w = bundledWorld();
  if (source === entity) return entity;
  if (nodes.has(source)) return source;
  if (source.startsWith("msg:")) {
    const message = w.message(source);
    if (!message) return null;
    nodes.set(source, { id: source, group: "Emails", label: `Email from ${message.from_name.split(" ")[0]}, ${formatDate(message.sent_at.slice(0, 10))}`, href: `/runs/${encodeURIComponent(run)}`, title: source });
    return source;
  }
  if (source.startsWith("doc:")) {
    const doc = w.document(source);
    if (!doc) return null;
    nodes.set(source, { id: source, group: "Documents and checklist", label: truncate(doc.title), href: mapHref(run, entity, `#source-${encodeURIComponent(source)}`), title: source });
    return source;
  }
  if (source.startsWith("checklist:") || source.startsWith("events:")) {
    const id = source.startsWith("events:") ? "events" : "checklist";
    nodes.set(source, { id: source, group: source.startsWith("events:") ? "Events and deadlines" : "Documents and checklist", label: id === "events" ? "Deal events" : "Closing checklist", href: mapHref(run, entity, `#source-${id}`), title: source });
    return source;
  }
  return null;
}

/** Builds the display graph from persisted findings and sources already available to the Worker. */
export async function buildDealMap(db: Db, run: string, entity: string): Promise<DealMap | null> {
  const w = bundledWorld();
  const deal = w.deal(entity);
  if (!deal) return null;
  const issuer = w.issuer(deal.issuer_id);
  const nodes = new Map<string, MapNode>();
  const edges: MapEdge[] = [];
  const add = (node: MapNode) => { if (!nodes.has(node.id)) nodes.set(node.id, node); return node.id; };
  const edge = (from: string, to: string, label: string, severity?: string) => edges.push({ from, to, label, severity });
  const dealLabel = `${issuer?.name ?? "Issuer"} deal`;
  add({ id: entity, group: "People and parties", label: dealLabel, href: mapHref(run, entity), title: entity });
  for (const [id, role] of [[deal.buyer_id, "buyer"], [deal.seller_id, "seller"]] as const) {
    const party = w.party(id); if (!party) continue;
    add({ id: `party:${id}`, group: "People and parties", label: `${party.name} · ${role}`, href: mapHref(run, entity, `#source-party-${id}`), title: `party:${id}` });
    edge(entity, `party:${id}`, role);
  }
  add({ id: `issuer:${deal.issuer_id}`, group: "People and parties", label: `${issuer?.name ?? "Issuer"} · issuer`, href: mapHref(run, entity, "#issuer-policy"), title: deal.issuer_id });
  edge(entity, `issuer:${deal.issuer_id}`, "issuer");

  for (const doc of w.documentsOf(deal.deal_id)) { add({ id: `doc:${doc.doc_id}`, group: "Documents and checklist", label: truncate(doc.title), href: mapHref(run, entity, `#source-doc-${doc.doc_id}`), title: `doc:${doc.doc_id}` }); edge(entity, `doc:${doc.doc_id}`, "has"); }
  for (const item of w.checklist(deal.deal_id)) { const id = `checklist:${item.doc_type}:${item.party_id}`; add({ id, group: "Documents and checklist", label: `${friendlyDocType(item.doc_type)} · ${item.status}`, href: mapHref(run, entity, "#source-checklist"), title: `checklist:${deal.deal_id}` }); edge(entity, id, "requires"); }
  for (const message of w.messagesOf(deal.deal_id)) {
    const id = `msg:${message.msg_id}`; add({ id, group: "Emails", label: `Email from ${message.from_name.split(" ")[0]}, ${formatDate(message.sent_at.slice(0, 10))}`, href: `/runs/${encodeURIComponent(run)}`, title: id });
    const sender = [deal.buyer_id, deal.seller_id].map((party) => w.party(party)).find((party) => party?.email === message.from);
    edge(sender ? `party:${sender.party_id}` : entity, id, sender ? "sent" : "thread");
  }
  for (const event of w.eventsOf(deal.deal_id)) { const id = `event:${event.ts}:${event.type}`; add({ id, group: "Events and deadlines", label: truncate(event.detail), href: mapHref(run, entity, "#source-events"), title: `events:${deal.deal_id}` }); edge(entity, id, "recorded"); }
  for (const [label, date] of [["ROFR deadline", deal.rofr_deadline_recorded], ["Target close", deal.target_close_date]] as const) if (date) { const id = `deadline:${label}`; add({ id, group: "Events and deadlines", label: `${label} · ${formatDate(date)}`, href: mapHref(run, entity, "#source-events"), title: `deal:${deal.deal_id}` }); edge(entity, id, "deadline"); }

  const { results: findings } = await db.prepare("SELECT finding_id, issue_type, severity, evidence_json, citation_json FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(run, entity).all<{ finding_id: string; issue_type: string; severity: string; evidence_json: string; citation_json: string }>();
  const cites = new Map<string, { doc: string; section: string }>();
  for (const finding of findings) {
    const id = `finding:${finding.finding_id}`;
    add({ id, group: "Findings", label: `${ISSUE[finding.issue_type] ?? "Deal issue"} (${finding.severity})`, href: `/b/queue?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}#queue-verdict`, title: `finding:${finding.finding_id}`, severity: finding.severity });
    edge(entity, id, "flags", finding.severity);
    for (const evidence of JSON.parse(finding.evidence_json || "[]") as { source_id: string }[]) { const source = sourceNode(evidence.source_id, run, entity, nodes); if (source) edge(source, id, "flags", finding.severity); }
    for (const citation of JSON.parse(finding.citation_json || "[]") as { doc_id: string; section: string }[]) {
      if (!citation.doc_id.startsWith("policy:")) continue;
      const clauseId = `clause:${citation.doc_id}:${citation.section}`;
      const section = w.policy(citation.doc_id)?.sections.find((x) => x.section === citation.section);
      add({ id: clauseId, group: "Policy clauses", label: `§${citation.section} ${section?.heading ?? "Policy clause"}`, href: mapHref(run, entity, `#${encodeURIComponent(clauseId)}`), title: `${citation.doc_id} §${citation.section}` });
      edge(id, clauseId, "cites", finding.severity); cites.set(clauseId, { doc: citation.doc_id, section: citation.section });
    }
  }
  const clauses: { id: string; label: string; text: string }[] = [];
  for (const [clauseId, cite] of cites) {
    const section = w.policy(cite.doc)?.sections.find((x) => x.section === cite.section);
    if (section) clauses.push({ id: clauseId, label: `§${section.section} ${section.heading}`, text: section.text });
    for (const next of await oneHop(db, cite.doc, [cite.section])) {
      const nextId = `clause:${cite.doc}:${next.section}`;
      const nextSection = w.policy(cite.doc)?.sections.find((x) => x.section === next.section);
      add({ id: nextId, group: "Policy clauses", label: `§${next.section} ${nextSection?.heading ?? "Policy clause"}`, href: mapHref(run, entity, `#${encodeURIComponent(nextId)}`), title: `${cite.doc} §${next.section}` });
      edge(clauseId, nextId, VIA[next.via]);
      if (nextSection) clauses.push({ id: nextId, label: `§${nextSection.section} ${nextSection.heading}`, text: nextSection.text });
    }
    // `oneHop` intentionally follows retrieval-oriented links. The map also shows a
    // direct inbound cross-reference, which is often the useful relationship for a reader.
    const { results: direct } = await db.prepare("SELECT kind, src, dst FROM policy_links WHERE doc_id = ? AND (src = ? OR dst = ?) AND kind IN ('refers', 'contains', 'amends', 'next_part')").bind(cite.doc, cite.section, cite.section).all<{ kind: string; src: string; dst: string }>();
    for (const link of direct) {
      const other = link.src === cite.section ? link.dst : link.src;
      const otherId = `clause:${cite.doc}:${other}`;
      const otherSection = w.policy(cite.doc)?.sections.find((x) => x.section === other);
      if (!otherSection) continue;
      add({ id: otherId, group: "Policy clauses", label: `§${other} ${otherSection.heading}`, href: mapHref(run, entity, `#${encodeURIComponent(otherId)}`), title: `${cite.doc} §${other}` });
      edge(link.src === cite.section ? clauseId : otherId, link.src === cite.section ? otherId : clauseId, link.kind === "amends" ? "amends" : link.kind === "refers" ? "refers to" : "contains");
      clauses.push({ id: otherId, label: `§${otherSection.section} ${otherSection.heading}`, text: otherSection.text });
    }
  }
  const visibleNodes = compact(nodes, edges);
  const visible = new Set(visibleNodes.map((node) => node.id));
  return { dealLabel, nodes: visibleNodes, edges: edges.filter((edge) => visible.has(edge.from) && visible.has(edge.to)), clauses: [...new Map(clauses.map((x) => [x.id, x])).values()] };
}

/** Retain important graph paths and replace incidental overflow with an honest summary node. */
function compact(nodes: Map<string, MapNode>, edges: MapEdge[]): MapNode[] {
  const keep = new Set<string>([...nodes.values()].filter((n) => n.id.startsWith("finding:") || n.id.startsWith("clause:") || n.id.startsWith("msg:") && edges.some((e) => e.to === n.id && e.from.startsWith("finding:"))).map((n) => n.id));
  const output: MapNode[] = [];
  for (const group of GROUPS) {
    const groupNodes = [...nodes.values()].filter((node) => node.group === group && !node.id.startsWith("deal:"));
    const visible = groupNodes.filter((node) => keep.has(node.id)).concat(groupNodes.filter((node) => !keep.has(node.id)).slice(0, MAX_PER_GROUP));
    const unique = [...new Map(visible.map((node) => [node.id, node])).values()];
    output.push(...unique);
    const hidden = groupNodes.length - unique.length;
    if (hidden > 0) output.push({ id: `more:${group}`, group, label: `+${hidden} more ${group.toLowerCase()}`, href: "#connections", title: `${hidden} grouped nodes` });
  }
  const deal = [...nodes.values()].find((n) => n.id.startsWith("deal:"));
  return deal ? [deal, ...output] : output;
}

const POS: Record<Group, [number, number]> = { "People and parties": [225, 105], "Documents and checklist": [105, 250], Emails: [105, 500], "Events and deadlines": [1015, 250], Findings: [1015, 500], "Policy clauses": [225, 705] };
function point(group: Group, index: number): [number, number] { const [x, y] = POS[group]; return group === "People and parties" || group === "Policy clauses" ? [x + (index % 4) * 222, y + Math.floor(index / 4) * 55] : [x, y + index * 55]; }
function nodeLines(label: string) { const words = label.split(" "); const lines: string[] = [""]; for (const word of words) { if (`${lines[lines.length - 1]} ${word}`.trim().length > 24) lines.push(word); else lines[lines.length - 1] = `${lines[lines.length - 1]} ${word}`.trim(); } return lines.slice(0, 2); }

function svg(map: DealMap): string {
  const position = new Map<string, [number, number]>(); position.set(map.nodes[0]?.id ?? "", [560, 390]);
  for (const group of GROUPS) map.nodes.filter((n) => n.group === group && !n.id.startsWith("deal:")).forEach((n, i) => position.set(n.id, point(group, i)));
  const drawEdge = (e: MapEdge) => { const a = position.get(e.from), b = position.get(e.to); if (!a || !b) return ""; const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2; return `<g class="map-edge${e.severity ? ` severity-${esc(e.severity)}` : ""}" data-edge="${esc(`${e.from} ${e.to}`)}"><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/><text x="${x}" y="${y - 4}" text-anchor="middle">${esc(e.label)}</text></g>`; };
  const drawNode = (n: MapNode) => { const [x, y] = position.get(n.id)!; const lines = nodeLines(n.label); const cx = x - 80, cy = y - 21; return `<a class="map-node${n.id.startsWith("deal:") ? " deal" : ""}${n.severity ? ` severity-${esc(n.severity)}` : ""}" data-node="${esc(n.id)}" href="${esc(n.href)}" title="${esc(n.title)}"><rect x="${cx}" y="${cy}" width="160" height="42"/><text x="${x}" y="${y - (lines.length - 1) * 7}" text-anchor="middle">${lines.map((line, i) => `<tspan x="${x}" dy="${i ? 14 : 0}">${esc(line)}</tspan>`).join("")}</text></a>`; };
  return `<div class="map-scroll" tabindex="0"><svg class="deal-map-svg" viewBox="0 0 1120 760" role="img" aria-labelledby="map-title map-desc"><title id="map-title">Connections for ${esc(map.dealLabel)}</title><desc id="map-desc">A relationship map. Use the Connections list below for the complete text equivalent.</desc>${GROUPS.map((g) => { const [x, y] = POS[g]; return `<text class="map-group" x="${x}" y="${y - 42}" text-anchor="middle">${esc(g)}</text>`; }).join("")}${map.edges.map(drawEdge).join("")}${map.nodes.map(drawNode).join("")}</svg></div>`;
}

export function renderDealMap(map: DealMap, run: string, entity: string): string {
  const node = new Map(map.nodes.map((n) => [n.id, n]));
  const connectionRows = map.edges.map((e) => `<tr class="${e.severity ? `severity-${esc(e.severity)}` : ""}"><td>${esc(node.get(e.from)?.label ?? "Deal")}</td><td>${esc(e.label)}</td><td>${esc(node.get(e.to)?.label ?? "Source")}</td></tr>`).join("");
  const policy = map.clauses.length ? `<section class="panel map-policy" id="issuer-policy"><div class="panel-head"><h2>Cited policy text</h2><span class="small muted">One linked clause out</span></div><div class="pad stack">${map.clauses.map((clause) => `<article id="${esc(clause.id)}"><h3>${esc(clause.label)}</h3><p class="small-clause">${esc(clause.text)}</p></article>`).join("")}</div></section>` : "";
  return `${pageHead({ label: "Relationship view", title: map.dealLabel, lede: "A display of the recorded deal, its sources and the policy clauses the agent cited.", aside: linkBtn(`/b/queue?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}`, "Back to approval queue") })}<div class="map-content">
<section class="panel deal-map-panel"><div class="pad"><div class="legend" aria-label="Map legend"><span><i class="map-dot deal"></i>Selected deal</span><span><i class="map-dot finding"></i>Finding path</span><span><i class="map-dot"></i>Recorded relationship</span><span class="muted">Select a node to open its source</span></div>${svg(map)}</div></section>
<section class="section map-connections" id="connections" aria-labelledby="connections-title"><div class="section-title"><h2 id="connections-title">Connections</h2><span class="small muted">Text equivalent of the map</span></div><div class="scroll panel"><table><thead><tr><th>From</th><th>Relationship</th><th>To</th></tr></thead><tbody>${connectionRows || "<tr><td colspan=\"3\">No recorded connections for this deal.</td></tr>"}</tbody></table></div></section>${policy}
</div>
<script>document.querySelectorAll('.map-node').forEach((n)=>{const on=()=>document.querySelectorAll('[data-edge]').forEach((e)=>e.classList.toggle('active',e.dataset.edge.includes(n.dataset.node)));const off=()=>document.querySelectorAll('[data-edge]').forEach((e)=>e.classList.remove('active'));n.addEventListener('mouseenter',on);n.addEventListener('mouseleave',off);n.addEventListener('focus',on);n.addEventListener('blur',off)});</script>`;
}

export async function dealMapPage(db: Db, opts: { run?: string | null; entity?: string | null }): Promise<string> {
  const requested = opts.run ? await db.prepare("SELECT run_id FROM runs WHERE run_id = ?").bind(opts.run).first<{ run_id: string }>() : await db.prepare("SELECT run_id FROM runs WHERE system IN ('B', 'B-mock') ORDER BY CASE system WHEN 'B' THEN 0 ELSE 1 END, started_at DESC LIMIT 1").first<{ run_id: string }>();
  if (!requested) return layout("Relationship view", `${pageHead({ label: "Relationship view", title: "No run available" })}<p class="muted">Run the deal monitor first to see recorded relationships.</p>`, { nav: "map" } as LayoutOpts);
  const first = await db.prepare("SELECT entity FROM entity_runs WHERE run_id = ? AND entity LIKE 'deal:%' ORDER BY entity LIMIT 1").bind(requested.run_id).first<{ entity: string }>();
  const entity = opts.entity && bundledWorld().deal(opts.entity) ? opts.entity : first?.entity ?? `deal:${bundledWorld().deals()[0]?.deal_id}`;
  const map = await buildDealMap(db, requested.run_id, entity);
  if (!map) return layout("Relationship view", `${pageHead({ label: "Relationship view", title: "Deal not found" })}<p class="muted">Choose a deal from the approval queue.</p>`, { nav: "map" } as LayoutOpts);
  return layout("Relationship view", renderDealMap(map, requested.run_id, entity), { nav: "map" } as LayoutOpts);
}
