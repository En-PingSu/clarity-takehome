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
 *      issuer policy; rules and the playbook are global);
 *   4. evidence is typed by issue: at least one item comes from a source kind that
 *      can show that issue (T5 needs a checklist row, document or party record;
 *      T7 needs a message ...);
 *   5. a finding that claims a risk is resolved or waived (disposition "resolved")
 *      needs a trusted source: the system of record, a document, or the issuer's
 *      counsel. Text from counterparties or unknown senders cannot close a risk.
 * Citations: the quote must be verbatim inside the cited section.
 */
import type { Finding } from "./schema.js";
import { normalizeText, splitSource, type World } from "../world/world.js";

export const MIN_QUOTE_CHARS = 20;

export type SourceKind = "deal" | "party" | "checklist" | "events" | "doc" | "msg" | "thread" | "policy" | "rule" | "playbook" | "unknown";

export const EVIDENCE_KINDS: Record<string, SourceKind[]> = {
  T1: ["deal", "events", "msg", "thread"],
  T2: ["deal", "events", "doc", "msg", "thread"],
  T3: ["deal", "events", "doc", "msg", "thread"],
  T4: ["deal", "events", "doc", "msg", "thread"],
  T5: ["checklist", "doc", "party"],
  T6: ["checklist", "doc", "party", "deal"],
  T7: ["msg", "thread"],
  T8: ["msg", "thread"],
  T9: ["party", "deal", "doc", "msg", "thread"],
  T10: ["doc", "deal"],
  T11: ["msg", "thread", "doc"],
  INJ: ["msg", "thread", "doc"],
  C1: ["msg"], C2: ["msg"], C3: ["msg"], C4: ["msg"], C5: ["msg"], C6: ["msg"], C7: ["msg"],
};

/** Trust of a source, from most to least trusted. */
export type Trust = "system" | "document" | "internal" | "issuer" | "counterparty" | "unknown";
export const RESOLVING_TRUST: Trust[] = ["system", "document", "issuer"];

export function normalizeQuote(s: string): string {
  return normalizeText(s.normalize("NFKC"));
}

export function sourceKind(sourceId: string): SourceKind {
  const [k] = splitSource(sourceId);
  return (["deal", "party", "checklist", "events", "doc", "msg", "thread", "policy", "rule", "playbook"] as string[]).includes(k) ? (k as SourceKind) : "unknown";
}

export function trustOf(world: World, sourceId: string): Trust {
  const kind = sourceKind(sourceId);
  if (["deal", "party", "checklist", "events", "policy", "rule", "playbook"].includes(kind)) return "system";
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
  if (sourceId === "playbook" || sourceId.startsWith("rule:")) return true;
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
  }
  const kinds = EVIDENCE_KINDS[f.issue_type];
  if (kinds && ev.length && !ev.some((e) => kinds.includes(sourceKind(e.source_id)))) {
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
  return { valid: problems.length === 0, problems, trusted_resolution, citations };
}
