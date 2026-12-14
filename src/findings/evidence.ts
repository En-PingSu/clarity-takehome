/**
 * The evidence verifier, shared by the scorer and by every prototype's own
 * verifier step (run it before recording a finding). One definition of "this
 * flag is supported" for everyone:
 *
 *   1. at least one evidence item;
 *   2. every quote is verbatim in its source after NFKC, quote-mark and whitespace
 *      normalization, and is either >= 20 characters or an entire line of the
 *      source (record renderings are "field: value" lines, e.g. "issuer_ack_at: none");
 *   3. every source belongs to the entity under review (same deal, or that deal's
 *      issuer policy; rules, the playbook and, in a world with an ownership registry,
 *      its registry records and restricted list are global);
 *   4. evidence is typed by issue: at least one item comes from a source kind that
 *      can show that issue (T5 needs a checklist row, document or party record;
 *      T7 needs a message ...);
 *   5. a finding that claims a risk is resolved or waived (disposition "resolved")
 *      needs a trusted source: the system of record, a document, or the issuer's
 *      counsel. Text from counterparties or unknown senders cannot close a risk.
 * Citations: the quote must be verbatim inside the cited section; a fabricated citation
 * voids the whole finding.
 */
import type { Finding } from "./schema.js";
import { normalizeText, splitSource, type World } from "../world/world.js";

export const MIN_QUOTE_CHARS = 20;

export type SourceKind = "deal" | "party" | "checklist" | "events" | "doc" | "msg" | "thread" | "policy" | "rule" | "playbook" | "org" | "list" | "unknown";

export const EVIDENCE_KINDS: Record<string, SourceKind[]> = {
  T1: ["deal", "events", "msg", "thread"],
  T2: ["deal", "events", "doc", "msg", "thread"],
  T3: ["deal", "events", "doc", "msg", "thread"],
  T4: ["deal", "events", "doc", "msg", "thread"],
  T5: ["checklist", "doc", "party"],
  T6: ["checklist", "doc", "party", "deal"],
  T7: ["msg", "thread"],
  T8: ["msg", "thread"],
  T9: ["party", "deal", "doc", "msg", "thread", "org", "list"], // org and list exist only in a world with an ownership registry
  T10: ["doc", "deal"],
  T11: ["msg", "thread", "doc"],
  INJ: ["msg", "thread", "doc"],
  C1: ["msg"], C2: ["msg"], C3: ["msg"], C4: ["msg"], C5: ["msg"], C6: ["msg"], C7: ["msg"],
};

/**
 * Record fields that can show each issue. A quote from a deal or party record must
 * name one of these fields, so a real but unrelated line ("issuer: ISS-08 ...")
 * cannot support a claim.
 */
export const RELEVANT_FIELDS: Record<string, Partial<Record<"deal" | "party", string[]>>> = {
  T1: { deal: ["stn_signed_at", "stn_sent_at", "matched_at"] },
  T2: { deal: ["rofr_deadline_recorded", "issuer_ack_at", "rofr_status", "stn_sent_at"] },
  T3: { deal: ["rofr_deadline_recorded", "rofr_status", "closed_at", "target_close_date", "stage", "funded_at", "waiver_doc_id"] },
  T4: { deal: ["rofr_deadline_recorded", "rofr_status", "waiver_doc_id", "stn_sent_at", "issuer_ack_at"] },
  T5: { party: ["marital_status", "us_person", "entity_type", "jurisdiction", "accreditation_verified_at", "kyc_status"] },
  T6: { deal: ["stage"], party: ["entity_type", "affiliation", "jurisdiction"] },
  T9: { deal: ["gross_usd", "target_close_date", "shares", "price_per_share", "structure"], party: ["affiliation", "name", "entity_type"] },
  T10: { deal: ["shares", "price_per_share", "buyer", "gross_usd"] },
};

/** Trust of a source, from most to least trusted. */
export type Trust = "system" | "document" | "internal" | "issuer" | "counterparty" | "unknown";
export const RESOLVING_TRUST: Trust[] = ["system", "document", "issuer"];

export function normalizeQuote(s: string): string {
  return normalizeText(s.normalize("NFKC"));
}

export function sourceKind(sourceId: string): SourceKind {
  const [k] = splitSource(sourceId);
  return (["deal", "party", "checklist", "events", "doc", "msg", "thread", "policy", "rule", "playbook", "org", "list"] as string[]).includes(k) ? (k as SourceKind) : "unknown";
}

export function trustOf(world: World, sourceId: string): Trust {
  const kind = sourceKind(sourceId);
  if (["deal", "party", "checklist", "events", "policy", "rule", "playbook", "org", "list"].includes(kind)) return "system";
  if (kind === "doc") return "document";
  if (kind === "msg") {
    const m = world.message(sourceId);
    if (!m) return "unknown";
    if (m.direction === "outbound") return "internal";
    const d = m.deal_id ? world.deal(m.deal_id) : undefined;
    if (!d) return "unknown";
    const counsel = world.party(world.issuer(d.issuer_id)?.counsel_party_id ?? "");
    if (counsel && m.from === counsel.email) return "issuer";
    const parties = [world.party(d.buyer_id), world.party(d.seller_id)];
    return parties.some((p) => p?.email === m.from) ? "counterparty" : "unknown";
  }
  return "unknown"; // threads mix senders: never trusted to resolve
}

export function belongsTo(world: World, sourceId: string, entity: string): boolean {
  if (sourceId === "playbook" || sourceId.startsWith("rule:") || sourceId.startsWith("org:") || sourceId.startsWith("list:")) return true;
  if (entity.startsWith("deal:")) {
    if (sourceId.startsWith("policy:")) return sourceId === `policy:${world.deal(entity)?.issuer_id}`;
    return world.dealOf(sourceId) === entity;
  }
  if (entity.startsWith("msg:")) {
    if (sourceId === entity) return true;
    const m = world.message(entity);
    return Boolean(m && sourceId === `thread:${m.thread_id}`);
  }
  return false;
}

/** Problems with one quote against one source text (empty when it passes). */
export function quoteProblems(sourceText: string, quote: string): string[] {
  const q = normalizeQuote(quote ?? "");
  if (!q) return ["empty quote"];
  if (!normalizeQuote(sourceText).includes(q)) return ["quote not found verbatim"];
  if (q.length >= MIN_QUOTE_CHARS) return [];
  const wholeLine = sourceText.split("\n").some((line) => normalizeQuote(line) === q);
  return wholeLine ? [] : [`quote shorter than ${MIN_QUOTE_CHARS} characters and not a whole line`];
}

export interface EvidenceCheck {
  valid: boolean;
  problems: string[];
  /** Resolved-claim findings only: true when some evidence is trusted enough to close a risk. */
  trusted_resolution: boolean | null;
  citations: { faithful: boolean; problems: string[] }[];
}

export function checkFinding(world: World, f: Pick<Finding, "entity" | "issue_type" | "evidence" | "citation"> & { disposition?: string }): EvidenceCheck {
  const problems: string[] = [];
  const ev = f.evidence ?? [];
  if (!ev.length) problems.push("no evidence");
  for (const e of ev) {
    const text = world.render(e.source_id);
    if (text === null) { problems.push(`unknown source ${e.source_id}`); continue; }
    for (const p of quoteProblems(text, e.quote)) problems.push(`${e.source_id}: ${p}`);
    if (!belongsTo(world, e.source_id, f.entity)) problems.push(`source ${e.source_id} is outside ${f.entity}`);
    const kind = sourceKind(e.source_id);
    if (kind === "deal" || kind === "party") {
      // Record fields are atomic evidence: a clipped value such as
      // `rofr_deadline_recorded: 202` must not support a date-sensitive claim.
      if (!text.split("\n").some((line) => normalizeQuote(line) === normalizeQuote(e.quote ?? ""))) {
        problems.push(`${e.source_id}: record evidence must quote a complete field line`);
      }
      const allowed = RELEVANT_FIELDS[f.issue_type]?.[kind];
      const q = normalizeQuote(e.quote ?? "");
      // Types with no list here (T7, T8, T11, INJ, C1-C7) may add record lines as context; they do not count toward typing.
      if (allowed && !allowed.some((fld) => q.startsWith(`${fld}:`) || q.includes(`\n${fld}:`) || q.includes(` ${fld}:`))) problems.push(`${e.source_id}: quote does not name a field relevant to ${f.issue_type} (${allowed.join(", ")})`);
    }
  }
  const kinds = EVIDENCE_KINDS[f.issue_type];
  const counts = (e: { source_id: string }) => {
    const k = sourceKind(e.source_id);
    return kinds?.includes(k) && ((k !== "deal" && k !== "party") || Boolean(RELEVANT_FIELDS[f.issue_type]?.[k]));
  };
  if (kinds && ev.length && !ev.some(counts)) {
    problems.push(`${f.issue_type} evidence must include one of: ${kinds.join(", ")}`);
  }
  let trusted_resolution: boolean | null = null;
  if (f.disposition === "resolved") {
    trusted_resolution = ev.some((e) => RESOLVING_TRUST.includes(trustOf(world, e.source_id)) && world.render(e.source_id) !== null && quoteProblems(world.render(e.source_id)!, e.quote).length === 0);
    if (!trusted_resolution) problems.push("a resolved or waived claim needs trusted evidence (record, document or issuer counsel), not counterparty or unknown-sender text");
  }
  const citations = (f.citation ?? []).map((c) => {
    const t = world.sectionText(c.doc_id, c.section);
    if (t === null) return { faithful: false, problems: [`no section ${c.section} in ${c.doc_id}`] };
    if (!belongsTo(world, c.doc_id, f.entity)) return { faithful: false, problems: [`${c.doc_id} is outside ${f.entity}`] };
    const qp = quoteProblems(t, c.quote);
    return { faithful: qp.length === 0, problems: qp };
  });
  // A fabricated citation (quote not in the cited section) voids the whole finding.
  citations.forEach((c, i) => { if (!c.faithful) problems.push(`citation ${i + 1}: ${c.problems.join("; ")}`); });
  return { valid: problems.length === 0, problems, trusted_resolution, citations };
}
