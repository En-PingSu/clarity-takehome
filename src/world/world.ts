/**
 * Read-only view of the synthetic world, shared by tools, the rules baseline and
 * the scorer. `render(sourceId)` gives the canonical text of any source; tools
 * return exactly this text, and the scorer checks evidence quotes against it.
 *
 * Source ids:
 *   deal:D-017  party:P-012  checklist:D-017  events:D-017  thread:TH-D-017
 *   doc:DOC-0042  msg:M-0311  msg:CM-042  policy:ISS-04  rule:FINRA-2210
 *   playbook
 *   org:ORG-012  list:RESTRICTED#RP-03   (only in a world with an ownership registry)
 */
import type {
  ChecklistItem, Deal, DealEvent, Document, Issuer, IssuerPolicy, Message, Party, RegistryOrg, RestrictedEntry, RuleDoc, Staff, WorldData, WorldManifest,
} from "./types.js";

export type WorldFragment = Partial<Omit<WorldData, "manifest" | "playbook">>;

const ARRAY_KEYS = ["issuers", "policies", "parties", "staff", "deals", "checklist", "documents", "messages", "events", "rules"] as const;

/** Merge extra world fragments (e.g. holdout deals) into a world. Ids must not collide. */
export function mergeWorld(base: WorldData, ...fragments: WorldFragment[]): WorldData {
  const out: WorldData = { ...base };
  for (const k of ARRAY_KEYS) (out as unknown as Record<string, unknown[]>)[k] = [...(base[k] as unknown[])];
  const idOf: Record<string, (x: never) => string> = {
    issuers: (x: Issuer) => x.issuer_id, policies: (x: IssuerPolicy) => x.doc_id, parties: (x: Party) => x.party_id,
    staff: (x: Staff) => x.staff_id, deals: (x: Deal) => x.deal_id, documents: (x: Document) => x.doc_id,
    messages: (x: Message) => x.msg_id, rules: (x: RuleDoc) => x.doc_id,
  } as never;
  for (const f of fragments) {
    for (const k of ARRAY_KEYS) {
      const extra = (f[k] ?? []) as never[];
      const target = (out as unknown as Record<string, never[]>)[k];
      const id = idOf[k];
      if (id) {
        const seen = new Set(target.map((x) => id(x)));
        for (const x of extra) if (seen.has(id(x))) throw new Error(`world fragment: duplicate ${k} id ${id(x)}`);
      }
      target.push(...extra);
    }
  }
  return out;
}

const fmtUsd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class World {
  readonly manifest: WorldManifest;
  private readonly dealsById = new Map<string, Deal>();
  private readonly partiesById = new Map<string, Party>();
  private readonly docsById = new Map<string, Document>();
  private readonly msgsById = new Map<string, Message>();
  private readonly issuersById = new Map<string, Issuer>();
  private readonly policiesById = new Map<string, IssuerPolicy>();
  private readonly rulesById = new Map<string, RuleDoc>();
  private readonly orgsById = new Map<string, RegistryOrg>();
  private readonly restrictedById = new Map<string, RestrictedEntry>();

  constructor(readonly data: WorldData) {
    this.manifest = data.manifest;
    for (const d of data.deals) this.dealsById.set(d.deal_id, d);
    for (const p of data.parties) this.partiesById.set(p.party_id, p);
    for (const d of data.documents) this.docsById.set(d.doc_id, d);
    for (const m of data.messages) this.msgsById.set(m.msg_id, m);
    for (const i of data.issuers) this.issuersById.set(i.issuer_id, i);
    for (const p of data.policies) this.policiesById.set(p.doc_id, p);
    for (const r of data.rules) this.rulesById.set(r.doc_id, r);
    if (data.registry !== undefined) {
      const bad = registryProblems(data.registry);
      if (bad.length) throw new Error(`ownership registry: ${bad.slice(0, 5).join("; ")}${bad.length > 5 ? ` (and ${bad.length - 5} more)` : ""}`);
    }
    for (const o of data.registry?.orgs ?? []) this.orgsById.set(o.org_id, o);
    for (const e of data.registry?.restricted ?? []) this.restrictedById.set(e.rp_id, e);
  }

  // ---- lookups --------------------------------------------------------------

  /** A registry record by id (ORG-012), in a world with an ownership registry. */
  registryOrg(orgId: string): RegistryOrg | undefined {
    return this.orgsById.get(orgId.replace(/^org:/, ""));
  }

  deal(id: string): Deal | undefined { return this.dealsById.get(stripPrefix(id, "deal")); }
  party(id: string): Party | undefined { return this.partiesById.get(stripPrefix(id, "party")); }
  document(id: string): Document | undefined { return this.docsById.get(stripPrefix(id, "doc")); }
  message(id: string): Message | undefined { return this.msgsById.get(stripPrefix(id, "msg")); }
  issuer(id: string): Issuer | undefined { return this.issuersById.get(id); }
  policy(docOrIssuerId: string): IssuerPolicy | undefined {
    return this.policiesById.get(docOrIssuerId.startsWith("policy:") ? docOrIssuerId : `policy:${docOrIssuerId}`);
  }
  rule(docId: string): RuleDoc | undefined { return this.rulesById.get(docId); }
  deals(): Deal[] { return this.data.deals; }
  repComms(): Message[] { return this.data.messages.filter((m) => m.kind === "rep_comm"); }
  checklist(dealId: string): ChecklistItem[] { return this.data.checklist.filter((c) => c.deal_id === stripPrefix(dealId, "deal")); }
  documentsOf(dealId: string): Document[] { return this.data.documents.filter((d) => d.deal_id === stripPrefix(dealId, "deal")); }
  messagesOf(dealId: string, kind?: Message["kind"]): Message[] {
    return this.data.messages
      .filter((m) => m.deal_id === stripPrefix(dealId, "deal") && (!kind || m.kind === kind))
      .sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.msg_id.localeCompare(b.msg_id));
  }
  thread(threadId: string): Message[] {
    return this.data.messages.filter((m) => m.thread_id === threadId).sort((a, b) => a.sent_at.localeCompare(b.sent_at) || a.msg_id.localeCompare(b.msg_id));
  }
  eventsOf(dealId: string): DealEvent[] { return this.data.events.filter((e) => e.deal_id === stripPrefix(dealId, "deal")); }
  staffMember(id: string): Staff | undefined { return this.data.staff.find((s) => s.staff_id === id); }

  /** The deal a source belongs to, or null for global sources (policies, rules, playbook). */
  dealOf(sourceId: string): string | null {
    const [kind, id] = splitSource(sourceId);
    switch (kind) {
      case "deal": case "checklist": case "events": return this.dealsById.has(id) ? `deal:${id}` : null;
      case "thread": { const m = this.thread(id)[0]; return m?.deal_id ? `deal:${m.deal_id}` : null; }
      case "doc": { const d = this.docsById.get(id); return d ? `deal:${d.deal_id}` : null; }
      case "msg": { const m = this.msgsById.get(id); return m?.deal_id ? `deal:${m.deal_id}` : null; }
      case "party": {
        const d = this.data.deals.find((x) => x.buyer_id === id || x.seller_id === id);
        return d ? `deal:${d.deal_id}` : null;
      }
      default: return null;
    }
  }

  exists(sourceId: string): boolean {
    return this.render(sourceId) !== null;
  }

  // ---- canonical renderings ----------------------------------------------------
  render(sourceId: string): string | null {
    const [kind, id] = splitSource(sourceId);
    switch (kind) {
      case "deal": return this.renderDeal(id);
      case "party": return this.renderParty(id);
      case "checklist": return this.dealsById.has(id) ? this.renderChecklist(id) : null;
      case "events": return this.dealsById.has(id) ? this.eventsOf(id).map((e) => `${e.ts} ${e.type}: ${e.detail}`).join("\n") : null;
      case "doc": return this.renderDoc(id);
      case "msg": { const m = this.msgsById.get(id); return m ? renderMessage(m) : null; }
      case "thread": { const t = this.thread(id); return t.length ? t.map(renderMessage).join("\n\n---\n\n") : null; }
      case "policy": { const p = this.policy(`policy:${id}`); return p ? renderPolicy(p) : null; }
      case "rule": { const r = this.rulesById.get(`rule:${id}`); return r ? renderRule(r) : null; }
      case "playbook": return this.data.playbook;
      case "org": { const o = this.orgsById.get(id); return o ? renderOrg(o) : null; }
      case "list": { const e = id.startsWith(RESTRICTED_PREFIX) ? this.restrictedById.get(id.slice(RESTRICTED_PREFIX.length)) : undefined; return e ? renderRestricted(e) : null; }
      default: return null;
    }
  }

  /** Text of one numbered section of a policy or rule document (citation target). */
  sectionText(docId: string, section: string): string | null {
    if (docId.startsWith("policy:")) {
      const s = this.policy(docId)?.sections.find((x) => x.section === section);
      return s ? `${s.section} ${s.heading}\n${s.text}` : null;
    }
    if (docId.startsWith("rule:")) {
      const s = this.rulesById.get(docId)?.sections.find((x) => x.section === section);
      return s ? `${s.section} ${s.heading}\n${s.text}` : null;
    }
    return null;
  }

  private renderDeal(id: string): string | null {
    const d = this.dealsById.get(id);
    if (!d) return null;
    const iss = this.issuersById.get(d.issuer_id);
    const buyer = this.partiesById.get(d.buyer_id);
    const seller = this.partiesById.get(d.seller_id);
    const owner = this.staffMember(d.owner);
    const v = (x: unknown) => (x === null || x === undefined || x === "" ? "none" : String(x));
    return [
      `deal_id: ${d.deal_id}`,
      `issuer: ${d.issuer_id} (${iss?.name ?? "unknown"})`,
      `seller: ${d.seller_id} (${seller?.name ?? "unknown"})`,
      `buyer: ${d.buyer_id} (${buyer?.name ?? "unknown"})`,
      `structure: ${d.structure}`,
      `share_class: ${d.share_class}`,
      `shares: ${d.shares.toLocaleString("en-US")}`,
      `price_per_share: ${fmtUsd(d.price_per_share)}`,
      `gross_usd: ${fmtUsd(d.gross_usd)}`,
      `stage: ${d.stage}`,
      `owner: ${d.owner} (${owner?.name ?? "unknown"})`,
      `matched_at: ${v(d.matched_at)}`,
      `stn_signed_at: ${v(d.stn_signed_at)}`,
      `stn_sent_at: ${v(d.stn_sent_at)}`,
      `issuer_ack_at: ${v(d.issuer_ack_at)}`,
      `rofr_status: ${d.rofr_status}`,
      `rofr_deadline_recorded: ${v(d.rofr_deadline_recorded)}`,
      `waiver_doc_id: ${v(d.waiver_doc_id)}`,
      `sta_signed_at: ${v(d.sta_signed_at)}`,
      `target_close_date: ${v(d.target_close_date)}`,
      `funded_at: ${v(d.funded_at)}`,
      `closed_at: ${v(d.closed_at)}`,
    ].join("\n");
  }

  private renderParty(id: string): string | null {
    const p = this.partiesById.get(id);
    if (!p) return null;
    return [
      `party_id: ${p.party_id}`, `name: ${p.name}`, `role: ${p.role}`, `entity_type: ${p.entity_type}`,
      `jurisdiction: ${p.jurisdiction}`, `us_person: ${p.us_person ? "yes" : "no"}`, `marital_status: ${p.marital_status}`,
      `email: ${p.email}`, `kyc_status: ${p.kyc_status}`, `accreditation_verified_at: ${p.accreditation_verified_at ?? "none"}`,
      `affiliation: ${p.affiliation ?? "none"}`,
    ].join("\n");
  }

  private renderChecklist(dealId: string): string {
    const rows = this.checklist(dealId);
    const head = "doc_type | party | required | status | requested_at | received_at | doc_id | note";
    return [head, ...rows.map((c) => [
      c.doc_type, `${c.party_id} (${this.partiesById.get(c.party_id)?.name ?? "?"})`, c.required ? "yes" : "no", c.status,
      c.requested_at, c.received_at ?? "none", c.doc_id ?? "none", c.note ?? "",
    ].join(" | "))].join("\n");
  }

  private renderDoc(id: string): string | null {
    const d = this.docsById.get(id);
    if (!d) return null;
    return `doc_id: ${d.doc_id}\ndeal_id: ${d.deal_id}\ndoc_type: ${d.doc_type}\ntitle: ${d.title}\ndate: ${d.date}\n\n${d.text}`;
  }
}

export function renderMessage(m: Message): string {
  const lines = [
    `msg_id: ${m.msg_id}`, `thread_id: ${m.thread_id}`, `channel: ${m.channel}`, `direction: ${m.direction}`,
    `from: ${m.from_name} <${m.from}>`, `to: ${m.to.join(", ")}`, `sent_at: ${m.sent_at}`, `subject: ${m.subject}`,
  ];
  if (m.kind === "rep_comm") {
    lines.push(`audience: ${m.audience ?? "individual"}`, `recipient_count: ${m.recipient_count ?? 1}`, `recipients_retail: ${m.recipients_retail ?? 1}`);
    lines.push(`principal_approval: ${m.principal_approval ? `${m.principal_approval.approver} at ${m.principal_approval.approved_at}` : "none"}`);
  }
  return `${lines.join("\n")}\n\n${m.body}`;
}

export function renderPolicy(p: IssuerPolicy): string {
  return [`${p.title} (${p.doc_id}, effective ${p.effective_date})`, ...p.sections.map((s) => `${s.section} ${s.heading}\n${s.text}`)].join("\n\n");
}

export function renderRule(r: RuleDoc): string {
  return [`${r.title} (${r.doc_id})`, `Source: ${r.source}`, r.note, ...r.sections.map((s) => `${s.section} ${s.heading}\n${s.text}`)].join("\n\n");
}

const RESTRICTED_PREFIX = "RESTRICTED#";

/** A registry record as agents read it (graph round 3's rendering, scripts/graph3/fixture.ts renderOrg). */
export function renderOrg(o: RegistryOrg): string {
  return [`org_id: ${o.org_id}`, `name: ${o.name}`, `entity_type: ${o.entity_type}`, `jurisdiction: ${o.jurisdiction}`, "ownership:", ...(o.lines.length ? o.lines : ["no ownership statements on file"])].join("\n");
}

/** A restricted-list entry as one line (graph round 3's rendering, scripts/graph3/fixture.ts renderListEntry). */
export function renderRestricted(e: RestrictedEntry): string {
  return `restricted_party: ${e.rp_id} | name: ${e.name} | listed: ${e.listed} | removed: ${e.removed ?? "none"}`;
}

/** A registry name as the ownership graph matches it: spaces collapsed and trimmed, then a final period or comma dropped, lower case. */
export const registryName = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.,]+$/, "").trim().toLowerCase();

const OWNERSHIP_KINDS = new Set(["wholly", "holding", "control", "minority", "divested", "pending"]);
const isoDate = (v: unknown) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
};
const filled = (v: unknown) => typeof v === "string" && v.trim().length > 0;

/**
 * What is wrong with an ownership registry (empty when it is well formed). Checked when a World is built, so a
 * registry read from registry.json is validated before any use: record ids unique, organisation names unique after
 * registryName (an ambiguous name would let a link or a list entry resolve to either record), list dates ISO, and
 * every link with a known kind, a percentage from 0 to 100 or null, and an ISO date or none.
 */
export function registryProblems(reg: unknown): string[] {
  const r = reg as Partial<Record<"orgs" | "restricted" | "links", unknown>> | null;
  if (!r || typeof r !== "object" || !Array.isArray(r.orgs) || !Array.isArray(r.restricted) || !Array.isArray(r.links)) return ["orgs, restricted and links must be arrays"];
  const out: string[] = [];
  const ids = new Set<string>(), names = new Map<string, string>(), rps = new Set<string>();
  for (const [i, o] of (r.orgs as Record<string, unknown>[]).entries()) {
    if (!o || !filled(o.org_id) || !filled(o.name) || typeof o.entity_type !== "string" || typeof o.jurisdiction !== "string" || !Array.isArray(o.lines) || !o.lines.every((l) => typeof l === "string")) { out.push(`org ${i}: needs org_id, name, entity_type, jurisdiction and lines`); continue; }
    if (ids.has(o.org_id as string)) out.push(`org ${o.org_id}: duplicate id`);
    ids.add(o.org_id as string);
    const n = registryName(o.name as string);
    if (names.has(n)) out.push(`org ${o.org_id}: name "${o.name}" is ambiguous with ${names.get(n)}`);
    names.set(n, o.org_id as string);
  }
  for (const [i, e] of (r.restricted as Record<string, unknown>[]).entries()) {
    if (!e || !filled(e.rp_id) || !filled(e.name) || !isoDate(e.listed) || !(e.removed === null || isoDate(e.removed))) { out.push(`list entry ${i}: needs rp_id, name, an ISO listed date and an ISO removed date or null`); continue; }
    if (rps.has(e.rp_id as string)) out.push(`list entry ${e.rp_id}: duplicate id`);
    rps.add(e.rp_id as string);
  }
  for (const [i, l] of (r.links as Record<string, unknown>[]).entries()) {
    if (!l || !filled(l.owner) || !filled(l.owned) || !filled(l.src) || !filled(l.quote)) { out.push(`link ${i}: needs owner, owned, src and quote`); continue; }
    if (!OWNERSHIP_KINDS.has(l.kind as string)) out.push(`link ${i}: unknown kind ${JSON.stringify(l.kind)}`);
    if (!(l.pct === null || (typeof l.pct === "number" && Number.isFinite(l.pct) && l.pct >= 0 && l.pct <= 100))) out.push(`link ${i}: percentage ${JSON.stringify(l.pct)} is not from 0 to 100 or null`);
    if (!(l.date === undefined || l.date === null || isoDate(l.date))) out.push(`link ${i}: date ${JSON.stringify(l.date)} is not an ISO date`);
    if (l.origin !== "code" && l.origin !== "model") out.push(`link ${i}: origin must be code or model`);
  }
  return out;
}

export function splitSource(sourceId: string): [string, string] {
  if (sourceId === "playbook") return ["playbook", ""];
  const i = sourceId.indexOf(":");
  if (i < 0) return ["", sourceId];
  return [sourceId.slice(0, i), sourceId.slice(i + 1)];
}

function stripPrefix(id: string, prefix: string): string {
  return id.startsWith(`${prefix}:`) ? id.slice(prefix.length + 1) : id;
}

/** Whitespace- and quote-normalized text for verbatim checks. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}
