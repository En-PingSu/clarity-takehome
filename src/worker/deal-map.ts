/** A readable, one-hop relationship view over the bundled deal world and recorded B data. */
import type { Db } from "../obs/db.js";
import { oneHop, type Via } from "../graph/link-table.js";
import { bundledWorld } from "../world/bundled.js";
import { esc } from "../scorer/html.js";
import { issueLabel } from "../issue-labels.js";
import { formatDate, formatEvidenceSource } from "./queue-format.js";
import { layout, linkBtn, pageHead, type LayoutOpts } from "./ui.js";

type Group = "People and parties" | "Documents and checklist" | "Emails" | "Events and deadlines" | "Findings" | "Policy clauses";
export interface MapNode { id: string; group: Group; label: string; href: string; title: string; severity?: string; detail?: string; summary?: string }
export interface MapEdge { from: string; to: string; label: string; severity?: string }
export interface DealMap { dealId: string; dealLabel: string; nodes: MapNode[]; edges: MapEdge[]; clauses: { id: string; label: string; text: string }[] }

const GROUPS: Group[] = ["People and parties", "Documents and checklist", "Emails", "Events and deadlines", "Findings", "Policy clauses"];
const VIA: Record<Via, { label: string; inbound: boolean }> = { refers: { label: "refers to", inbound: false }, definition: { label: "defines", inbound: true }, used_by: { label: "defines", inbound: false }, child: { label: "contains", inbound: false }, parent: { label: "contains", inbound: true }, next_part: { label: "continues in", inbound: false }, prev_part: { label: "continues in", inbound: true }, amended_by: { label: "amends", inbound: true }, amends: { label: "amends", inbound: false } };
const MAX_PER_GROUP = 6;
const OTHER_CONNECTIONS_SHOWN = 10;

const truncate = (s: string, n = 38) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
const ACRONYM: Record<string, string> = { Kyc: "KYC", W9: "W-9" };
const friendlyDocType = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (x) => x.toUpperCase()).replace(/\b(Kyc|W9)\b/g, (x) => ACRONYM[x]);
const mapHref = (run: string, entity: string, fragment = "") => `/b/deal-map?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}${fragment}`;
const anchorId = (id: string) => `source-${id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
const sourceHref = (run: string, entity: string, id: string) => mapHref(run, entity, `#${anchorId(id)}`);

const eventDetail = (event: { ts: string; detail: string }) => `${formatDate(event.ts.slice(0, 10))}: ${event.detail}`;
const checklistDetail = (item: { doc_type: string; status: string; note: string | null }, party?: string) => `${friendlyDocType(item.doc_type)}${party ? ` from ${party}` : ""}: ${item.status}${item.note ? `. ${item.note}` : ""}`;

const partyQualifier = (partyId: string | null | undefined, deal: { buyer_id: string; seller_id: string }, date: string) => {
  const party = partyId ? bundledWorld().party(partyId) : undefined;
  if (!party) return formatDate(date);
  const role = partyId === deal.buyer_id ? "buyer" : partyId === deal.seller_id ? "seller" : party.role.replace(/_/g, " ");
  return `${party.name.split(" ")[0]} (${role})`;
};
const emailNode = (id: string, message: { from_name: string; sent_at: string; subject: string; body: string }, run: string, entity: string): MapNode => {
  const date = formatDate(message.sent_at.slice(0, 10));
  const subject = truncate(message.subject.replace(/^Re:\s*/i, ""), 22);
  return { id, group: "Emails", label: `Email from ${message.from_name.split(" ")[0]}, ${date} · ${subject}`, href: sourceHref(run, entity, id), title: id, summary: `${message.from_name} · ${date} · ${message.subject}`, detail: `From ${message.from_name}, ${date}. ${message.subject}\n\n${message.body}` };
};

function sourceNode(source: string, run: string, entity: string, nodes: Map<string, MapNode>): string | null {
  const w = bundledWorld();
  if (source === entity) return entity;
  if (nodes.has(source)) return source;
  if (source.startsWith("msg:")) {
    const message = w.message(source);
    if (!message) return null;
    nodes.set(source, emailNode(source, message, run, entity));
    return source;
  }
  if (source.startsWith("doc:")) {
    const doc = w.document(source);
    if (!doc) return null;
    const deal = w.deal(entity)!;
    const qualifier = partyQualifier(doc.party_id, deal, doc.date);
    nodes.set(source, { id: source, group: "Documents and checklist", label: `${truncate(doc.title, 29)} · ${qualifier}`, href: sourceHref(run, entity, source), title: source, summary: [...new Set([doc.title, formatDate(doc.date), qualifier])].join(" · "), detail: `${formatDate(doc.date)}. ${doc.text}` });
    return source;
  }
  if (source.startsWith("checklist:") || source.startsWith("events:")) {
    const events = source.startsWith("events:");
    const detail = events ? w.eventsOf(entity).map(eventDetail).join("\n") : w.checklist(entity).map((item) => checklistDetail(item, w.party(item.party_id)?.name)).join("\n");
    nodes.set(source, { id: source, group: events ? "Events and deadlines" : "Documents and checklist", label: events ? "Deal events" : "Closing checklist", href: sourceHref(run, entity, source), title: source, summary: events ? "Recorded event timeline" : "Required closing records", detail });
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
  const edges = new Map<string, MapEdge>();
  const add = (node: MapNode) => { if (!nodes.has(node.id)) nodes.set(node.id, node); return node.id; };
  const edge = (from: string, to: string, label: string, severity?: string) => { const key = `${from} ${to} ${label}`; if (!edges.has(key)) edges.set(key, { from, to, label, severity }); };
  const dealId = deal.deal_id;
  const dealLabel = `${dealId} · ${issuer?.name ?? "Issuer"}`;
  add({ id: entity, group: "People and parties", label: dealLabel, href: mapHref(run, entity), title: entity });
  for (const [id, role] of [[deal.buyer_id, "buyer"], [deal.seller_id, "seller"]] as const) {
    const party = w.party(id); if (!party) continue;
    add({ id: `party:${id}`, group: "People and parties", label: `${party.name} · ${role}`, href: sourceHref(run, entity, `party:${id}`), title: `party:${id}`, summary: `${party.name} · ${role}`, detail: `${party.name}, ${role}. ${party.email}` });
    edge(entity, `party:${id}`, role);
  }
  add({ id: `issuer:${deal.issuer_id}`, group: "People and parties", label: `${issuer?.name ?? "Issuer"} · issuer`, href: sourceHref(run, entity, `issuer:${deal.issuer_id}`), title: deal.issuer_id, summary: `${issuer?.name ?? "Issuer"} · issuer`, detail: `${issuer?.name ?? "Issuer"}, ${issuer?.stage ?? ""} ${issuer?.sector ?? ""}`.trim() });
  edge(entity, `issuer:${deal.issuer_id}`, "issuer");

  for (const doc of w.documentsOf(deal.deal_id)) { const qualifier = partyQualifier(doc.party_id, deal, doc.date); add({ id: `doc:${doc.doc_id}`, group: "Documents and checklist", label: `${truncate(doc.title, 29)} · ${qualifier}`, href: sourceHref(run, entity, `doc:${doc.doc_id}`), title: `doc:${doc.doc_id}`, summary: [...new Set([doc.title, formatDate(doc.date), qualifier])].join(" · "), detail: `${formatDate(doc.date)}. ${doc.text}` }); edge(entity, `doc:${doc.doc_id}`, "has"); }
  for (const item of w.checklist(deal.deal_id)) { const id = `checklist:${item.doc_type}:${item.party_id}`; const qualifier = partyQualifier(item.party_id, deal, item.requested_at); add({ id, group: "Documents and checklist", label: `${friendlyDocType(item.doc_type)} · ${qualifier} · ${item.status}`, href: sourceHref(run, entity, id), title: `checklist:${deal.deal_id}`, summary: `${friendlyDocType(item.doc_type)} · ${qualifier} · ${item.status}`, detail: checklistDetail(item, w.party(item.party_id)?.name) }); edge(entity, id, "requires"); }
  for (const message of w.messagesOf(deal.deal_id)) {
    const id = `msg:${message.msg_id}`; add(emailNode(id, message, run, entity));
    const sender = [deal.buyer_id, deal.seller_id].map((party) => w.party(party)).find((party) => party?.email === message.from);
    edge(sender ? `party:${sender.party_id}` : entity, id, sender ? "sent" : "thread");
  }
  for (const event of w.eventsOf(deal.deal_id)) { const id = `event:${event.ts}:${event.type}`; add({ id, group: "Events and deadlines", label: truncate(event.detail), href: sourceHref(run, entity, id), title: `events:${deal.deal_id}`, summary: eventDetail(event), detail: eventDetail(event) }); edge(entity, id, "recorded"); }
  for (const [label, date] of [["ROFR deadline", deal.rofr_deadline_recorded], ["Target close", deal.target_close_date]] as const) if (date) { const id = `deadline:${label.toLowerCase().replace(/ /g, "-")}`; add({ id, group: "Events and deadlines", label: `${label} · ${formatDate(date)}`, href: sourceHref(run, entity, id), title: `deal:${deal.deal_id}`, summary: `${label} · ${formatDate(date)}`, detail: `${label} recorded on the deal: ${formatDate(date)}` }); edge(entity, id, "deadline"); }

  const { results: findings } = await db.prepare("SELECT finding_id, issue_type, severity, evidence_json, citation_json FROM findings WHERE run_id = ? AND entity = ? ORDER BY ts").bind(run, entity).all<{ finding_id: string; issue_type: string; severity: string; evidence_json: string; citation_json: string }>();
  const cites = new Map<string, { doc: string; section: string }>();
  for (const finding of findings) {
    const id = `finding:${finding.finding_id}`;
    add({ id, group: "Findings", label: `${issueLabel(finding.issue_type)} (${finding.severity})`, href: `/b/queue?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}#queue-verdict`, title: `finding:${finding.finding_id}`, severity: finding.severity });
    edge(entity, id, "flags", finding.severity);
    for (const evidence of JSON.parse(finding.evidence_json || "[]") as { source_id: string }[]) { const source = sourceNode(evidence.source_id, run, entity, nodes); if (source) edge(source, id, "evidence for", finding.severity); }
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
      const via = VIA[next.via];
      if (via.inbound) edge(nextId, clauseId, via.label); else edge(clauseId, nextId, via.label);
      if (nextSection) clauses.push({ id: nextId, label: `§${nextSection.section} ${nextSection.heading}`, text: nextSection.text });
    }
  }
  return { dealId, dealLabel, nodes: [...nodes.values()], edges: [...edges.values()], clauses: [...new Map(clauses.map((x) => [x.id, x])).values()] };
}

/** Retain important graph paths and replace incidental overflow with an honest summary node. */
function compact(nodes: MapNode[], edges: MapEdge[]): MapNode[] {
  const keep = new Set<string>(nodes.filter((n) => n.id.startsWith("finding:") || n.id.startsWith("clause:") || edges.some((e) => e.from === n.id && e.to.startsWith("finding:"))).map((n) => n.id));
  const output: MapNode[] = [];
  for (const group of GROUPS) {
    const groupNodes = nodes.filter((node) => node.group === group && !node.id.startsWith("deal:"));
    const limit = group === "Events and deadlines" ? 5 : MAX_PER_GROUP;
    const visible = groupNodes.filter((node) => keep.has(node.id)).concat(groupNodes.filter((node) => !keep.has(node.id)).slice(0, limit));
    const unique = [...new Map(visible.map((node) => [node.id, node])).values()];
    output.push(...unique);
    const hidden = groupNodes.length - unique.length;
    if (hidden > 0) output.push({ id: `more:${group}`, group, label: `+${hidden} more ${group.toLowerCase()}`, href: "#connections", title: `${hidden} grouped nodes` });
  }
  const deal = nodes.find((n) => n.id.startsWith("deal:"));
  return deal ? [deal, ...output] : output;
}

const ROW = 55, BAND_GAP = 105, PER_ROW = 4;
function placeNodes(nodes: MapNode[]): { position: Map<string, [number, number]>; heads: [Group, number, number][]; height: number } {
  const position = new Map<string, [number, number]>(), heads: [Group, number, number][] = [];
  const members = (group: Group) => nodes.filter((n) => n.group === group && !n.id.startsWith("deal:"));
  const row = (group: Group, x: number, y: number) => { const list = members(group); heads.push([group, x + ((Math.min(Math.max(list.length, 1), PER_ROW) - 1) * 222) / 2, y]); list.forEach((n, i) => position.set(n.id, [x + (i % PER_ROW) * 222, y + Math.floor(i / PER_ROW) * ROW])); return y + (Math.ceil(Math.max(list.length, 1) / PER_ROW) - 1) * ROW; };
  const column = (group: Group, x: number, y: number) => { const list = members(group); heads.push([group, x, y]); list.forEach((n, i) => position.set(n.id, [x, y + i * ROW])); return y + (Math.max(list.length, 1) - 1) * ROW; };
  const peopleBottom = row("People and parties", 225, 105);
  const sideTop = peopleBottom + 145;
  const left = column("Emails", 105, column("Documents and checklist", 105, sideTop) + BAND_GAP);
  const right = column("Findings", 1015, column("Events and deadlines", 1015, sideTop) + BAND_GAP);
  const policyTop = Math.max(left, right) + BAND_GAP;
  const policyBottom = row("Policy clauses", 225, policyTop);
  if (nodes[0]) position.set(nodes[0].id, [560, Math.round((peopleBottom + policyTop) / 2)]);
  return { position, heads, height: policyBottom + 60 };
}
function nodeLines(label: string) { const words = label.split(" "); const lines: string[] = [""]; for (const word of words) { if (`${lines[lines.length - 1]} ${word}`.trim().length > 24) lines.push(word); else lines[lines.length - 1] = `${lines[lines.length - 1]} ${word}`.trim(); } return lines.slice(0, 2); }

function svg(map: DealMap): string {
  const nodes = compact(map.nodes, map.edges);
  const visible = new Set(nodes.map((n) => n.id));
  const edges = map.edges.filter((e) => visible.has(e.from) && visible.has(e.to));
  const { position, heads, height } = placeNodes(nodes);
  const drawEdge = (e: MapEdge) => { const a = position.get(e.from), b = position.get(e.to); if (!a || !b) return ""; const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2; const highlightable = e.severity || ["cites", "defines", "refers to", "amends"].includes(e.label); return `<g class="map-edge${highlightable ? " labelled" : ""}${e.severity ? ` severity-${esc(e.severity)}` : ""}" data-edge="${esc(`${e.from} ${e.to}`)}"><title>${esc(e.label)}</title><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/><text x="${x}" y="${y - 4}" text-anchor="middle">${esc(e.label)}</text></g>`; };
  const drawNode = (n: MapNode) => { const [x, y] = position.get(n.id)!; const lines = nodeLines(n.label); const cx = x - 80, cy = y - 21; return `<a class="map-node${n.id.startsWith("deal:") ? " deal" : ""}${n.severity ? ` severity-${esc(n.severity)}` : ""}" data-node="${esc(n.id)}" href="${esc(n.href)}" title="${esc(n.title)}"><rect x="${cx}" y="${cy}" width="160" height="42"/><text x="${x}" y="${y - (lines.length - 1) * 7}" text-anchor="middle">${lines.map((line, i) => `<tspan x="${x}" dy="${i ? 14 : 0}">${esc(line)}</tspan>`).join("")}</text></a>`; };
  return `<div class="map-scroll" tabindex="0"><svg class="deal-map-svg" viewBox="0 0 1120 ${height}" role="img" aria-labelledby="map-title map-desc"><title id="map-title">Connections for ${esc(map.dealLabel)}</title><desc id="map-desc">A relationship map. Use the Connections list below for the complete text equivalent.</desc>${heads.map(([g, x, y]) => `<text class="map-group" x="${x}" y="${y - 42}" text-anchor="middle">${esc(g)}</text>`).join("")}${edges.map(drawEdge).join("")}${nodes.map(drawNode).join("")}</svg></div>`;
}

export function renderDealMap(map: DealMap, run: string, entity: string, controls = ""): string {
  const node = new Map(map.nodes.map((n) => [n.id, n]));
  const linkedLabel = (n: MapNode | undefined, fallback: string) => n ? `<a href="${esc(n.href)}">${esc(n.label)}</a>` : esc(fallback);
  const pathEdge = (e: MapEdge) => Boolean(e.severity) || (e.from.startsWith("clause:") && e.to.startsWith("clause:"));
  const ordered = [...map.edges.filter(pathEdge), ...map.edges.filter((e) => !pathEdge(e))];
  const shownCount = map.edges.filter(pathEdge).length + OTHER_CONNECTIONS_SHOWN;
  const row = (e: MapEdge) => `<tr class="${e.severity ? `severity-${esc(e.severity)}` : ""}"><td>${linkedLabel(node.get(e.from), "Deal")}</td><td>${esc(e.label)}</td><td>${linkedLabel(node.get(e.to), "Source")}</td></tr>`;
  const table = (rows: MapEdge[]) => `<div class="scroll panel"><table><thead><tr><th>From</th><th>Relationship</th><th>To</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`;
  const rest = ordered.slice(shownCount);
  const connections = ordered.length ? `${table(ordered.slice(0, shownCount))}${rest.length ? `<details class="map-more-connections"><summary><b>Show all ${ordered.length} connections</b><span class="small muted">${rest.length} more recorded relationships</span></summary>${table(rest)}</details>` : ""}` : `<div class="scroll panel"><table><tbody><tr><td colspan="3">No recorded connections for this deal.</td></tr></tbody></table></div>`;
  const sourceNodes = map.nodes.filter((n) => n.detail);
  const sourceItems = sourceNodes.map((n) => `<details class="map-source" id="${esc(anchorId(n.id))}"><summary><b>${esc(n.label)}</b><span class="small muted">${esc(n.summary ?? n.group)}</span></summary><p class="small-clause">${esc(n.detail!)}</p></details>`).join("");
  const sources = sourceItems ? `<details class="panel map-sources" id="sources"><summary><b>Sources (${sourceNodes.length})</b><span class="small muted">Recorded deal records</span></summary><div class="pad stack">${sourceItems}</div></details>` : "";
  const policy = map.clauses.length ? `<section class="panel map-policy" id="issuer-policy"><div class="panel-head"><h2>Cited policy text</h2><span class="small muted">One linked clause out</span></div><div class="pad stack">${map.clauses.map((clause) => `<article id="${esc(clause.id)}"><h3>${esc(clause.label)}</h3><p class="small-clause">${esc(clause.text)}</p></article>`).join("")}</div></section>` : "";
  return `${pageHead({ label: "Relationship view", title: map.dealLabel, lede: `Red lines trace each finding from its source to the policy clause it cites on ${esc(map.dealId)}.`, aside: linkBtn(`/b/queue?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}`, "Back to approval queue") })}${controls}<div class="map-content">
<section class="panel deal-map-panel"><div class="pad"><div class="legend" aria-label="Map legend"><span><i class="map-dot deal"></i>Selected deal</span><span><i class="map-dot finding"></i>Finding path</span><span><i class="map-dot"></i>Recorded relationship</span><span class="muted">Select a node to open its source</span></div>${svg(map)}</div></section>
<section class="section map-connections" id="connections" aria-labelledby="connections-title"><div class="section-title"><h2 id="connections-title">Connections</h2><span class="small muted">Text equivalent of the map</span></div>${connections}</section>${sources}${policy}
</div>
<script>{const openSource=()=>{const id=decodeURIComponent(location.hash.slice(1));const target=document.getElementById(id);if(!(target instanceof HTMLDetailsElement)||!target.classList.contains('map-source'))return;const sources=target.closest('.map-sources');if(sources instanceof HTMLDetailsElement)sources.open=true;target.open=true;requestAnimationFrame(()=>target.scrollIntoView({block:'start'}))};document.querySelectorAll('.map-node').forEach((n)=>{const on=()=>document.querySelectorAll('[data-edge]').forEach((e)=>e.classList.toggle('active',e.dataset.edge.split(' ').includes(n.dataset.node)));const off=()=>document.querySelectorAll('[data-edge]').forEach((e)=>e.classList.remove('active'));n.addEventListener('mouseenter',on);n.addEventListener('mouseleave',off);n.addEventListener('focus',on);n.addEventListener('blur',off)});addEventListener('hashchange',openSource);openSource()}</script>`;
}

interface PickerDeal { entity: string; label: string }

async function pickerDeals(db: Db, run: string): Promise<PickerDeal[]> {
  const { results } = await db.prepare(`WITH finding_stats AS (
      SELECT entity, COUNT(*) AS findings FROM findings WHERE run_id = ? GROUP BY entity
    ), top_finding AS (
      SELECT entity, severity, issue_type FROM (
        SELECT entity, severity, issue_type, ROW_NUMBER() OVER (PARTITION BY entity ORDER BY
          CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, ts) AS position
        FROM findings WHERE run_id = ?
      ) WHERE position = 1
    ), draft_stats AS (
      SELECT entity, SUM(status = 'pending_approval') AS pending FROM drafts WHERE run_id = ? GROUP BY entity
    )
    SELECT e.entity, COALESCE(fs.findings, 0) AS findings, COALESCE(ds.pending, 0) AS pending, tf.severity, tf.issue_type
    FROM entity_runs e LEFT JOIN finding_stats fs ON fs.entity = e.entity LEFT JOIN top_finding tf ON tf.entity = e.entity LEFT JOIN draft_stats ds ON ds.entity = e.entity
    WHERE e.run_id = ? AND e.entity LIKE 'deal:%'`).bind(run, run, run, run).all<{ entity: string; findings: number; pending: number; severity: string | null; issue_type: string | null }>();
  const w = bundledWorld();
  return results.sort((a, b) => {
    const rank = (severity: string | null) => { const value = ["critical", "high", "medium", "low"].indexOf(String(severity)); return value < 0 ? 99 : value; };
    const deadline = (entity: string) => {
      const deal = w.deal(entity);
      return deal?.stage === "stn_signed" || deal?.stage === "rofr" ? deal.rofr_deadline_recorded ?? "9999" : deal?.target_close_date ?? "9999";
    };
    return rank(a.severity) - rank(b.severity) || Number(b.pending) - Number(a.pending) || deadline(a.entity).localeCompare(deadline(b.entity)) || a.entity.localeCompare(b.entity);
  }).map((row) => {
    const deal = w.deal(row.entity);
    const issuer = deal ? w.issuer(deal.issuer_id)?.name ?? "Issuer" : "Issuer";
    const urgency = row.severity ?? (Number(row.pending) ? "awaiting approval" : "clear");
    return { entity: row.entity, label: [`${row.entity.slice(5)} ${issuer}`, urgency, row.issue_type && issueLabel(row.issue_type)].filter(Boolean).join(" · ") };
  });
}

function picker(run: string, deals: PickerDeal[], entity: string): string {
  const index = deals.findIndex((deal) => deal.entity === entity);
  const step = (offset: number, label: string) => index < 0 || deals.length < 2
    ? `<span class="btn disabled" aria-disabled="true">${label}</span>`
    : linkBtn(mapHref(run, deals[(index + offset + deals.length) % deals.length].entity), label);
  return `<section class="panel map-picker" aria-label="Choose a deal"><form method="get" action="/b/deal-map" class="row"><input type="hidden" name="run" value="${esc(run)}"><label class="field"><span>Deal</span><select name="entity" aria-label="Choose a deal">${deals.map((deal) => `<option value="${esc(deal.entity)}"${deal.entity === entity ? " selected" : ""}>${esc(deal.label)}</option>`).join("")}</select></label><button class="btn teal"><span>Go</span></button></form><div class="row map-picker-links">${step(-1, "Previous")}${step(1, "Next")}${linkBtn(`/b/queue?run=${encodeURIComponent(run)}&entity=${encodeURIComponent(entity)}`, "Back to this deal in the queue")}</div></section>`;
}

export async function dealMapPage(db: Db, opts: { run?: string | null; entity?: string | null }): Promise<string> {
  const requested = opts.run ? await db.prepare("SELECT run_id FROM runs WHERE run_id = ?").bind(opts.run).first<{ run_id: string }>() : await db.prepare("SELECT run_id FROM runs WHERE system IN ('B', 'B-mock') ORDER BY CASE system WHEN 'B' THEN 0 ELSE 1 END, started_at DESC LIMIT 1").first<{ run_id: string }>();
  if (!requested) return layout("Relationship view", `${pageHead({ label: "Relationship view", title: "No run available" })}<p class="muted">Run the deal monitor first to see recorded relationships.</p>`, { nav: "map" } as LayoutOpts);
  const deals = await pickerDeals(db, requested.run_id);
  const entity = opts.entity || (deals.find((deal) => deal.entity === "deal:D-037")?.entity ?? deals[0]?.entity ?? `deal:${bundledWorld().deals()[0]?.deal_id}`);
  if (!deals.some((deal) => deal.entity === entity)) return layout("Relationship view", `${pageHead({ label: "Relationship view", title: "Deal not found" })}<p class="muted">Choose a deal from the approval queue.</p>`, { nav: "map" } as LayoutOpts);
  const map = await buildDealMap(db, requested.run_id, entity);
  if (!map) return layout("Relationship view", `${pageHead({ label: "Relationship view", title: "Deal not found" })}<p class="muted">Choose a deal from the approval queue.</p>`, { nav: "map" } as LayoutOpts);
  return layout("Relationship view", renderDealMap(map, requested.run_id, entity, picker(requested.run_id, deals, entity)), { nav: "map" } as LayoutOpts);
}
