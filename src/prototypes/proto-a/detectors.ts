/**
 * Prototype A's deterministic detectors (research section 4.9, column A): three
 * read-only tools that do the date math and checklist logic exactly, so the model
 * spends its judgment on reading the thread and deciding, not on counting days.
 *
 * They read only what A's other tools can read (the deal record, its parties,
 * checklist, documents and thread) and never an issuer policy: A has no issuer
 * rules by design. Every line they print that is worth quoting as evidence is
 * printed exactly as the canonical rendering shows it, after `quote:`, so a
 * finding built from it passes the shared verifier.
 */
import {
  businessDaysElapsed, businessDaysUntil, calendarDaysBetween, localDate,
} from "../../calendar/business-days.js";
import { trustOf } from "../../findings/evidence.js";
import type { ToolDef, ToolContext } from "../../obs/permissions.js";
import type { DocType, Message, Party } from "../../world/types.js";

const dealArg = { deal_id: { type: "string" as const, description: "Deal id, e.g. D-017" } };
const schema = { type: "object" as const, properties: dealArg, required: ["deal_id"], additionalProperties: false };
const dealId = (a: { deal_id: string }) => (a.deal_id.startsWith("deal:") ? a.deal_id : `deal:${a.deal_id}`);

function tool<A>(d: ToolDef<A>): ToolDef<never> {
  return d as unknown as ToolDef<never>;
}

/** The deal's rendered line for one field, e.g. "issuer_ack_at: none". */
function fieldLine(c: ToolContext, id: string, field: string): string {
  const text = c.world.render(id) ?? "";
  return text.split("\n").find((l) => l.startsWith(`${field}:`)) ?? `${field}: (not in record)`;
}

const asOfDate = (c: ToolContext) => c.world.manifest.as_of_date;

export const rofrStatus = tool<{ deal_id: string }>({
  name: "rofr_status",
  description:
    "Deterministic ROFR and notice detector for one deal: STN signing and delivery with business days elapsed, ROFR status, the RECORDED deadline and business days until it, issuer acknowledgment, any written waiver document on file, and thread messages that mention a waiver with the sender's trust level. Uses the deal record only; issuer policies are not available, so the recorded deadline is not checked against a policy.",
  capability: "read:deal",
  effect: "read",
  input_schema: schema,
  resources: (a) => [dealId(a)],
  run: (a, c) => {
    const id = dealId(a);
    const d = c.world.deal(id)!;
    const asOf = asOfDate(c);
    const out: string[] = [`as_of: ${asOf} (America/Vancouver)`];
    const q = (field: string) => `  quote: ${fieldLine(c, id, field)}`;

    out.push(`stage: ${d.stage}`);
    out.push(`STN signed: ${d.stn_signed_at ?? "no"}; delivered to issuer: ${d.stn_sent_at ?? "no"}`, q("stn_signed_at"), q("stn_sent_at"));
    if (d.stn_signed_at && !d.stn_sent_at) {
      const n = businessDaysElapsed(d.stn_signed_at, asOf);
      out.push(`  business days elapsed since signing: ${n} (playbook rule 1 allows 2)${n > 2 ? " -> OVERDUE" : ""}`);
    }
    if (d.stn_sent_at) out.push(`  calendar days since delivery: ${calendarDaysBetween(d.stn_sent_at, asOf)}; business days since delivery: ${businessDaysElapsed(d.stn_sent_at, asOf)}`);

    out.push(`rofr_status: ${d.rofr_status}`, q("rofr_status"));
    out.push(`issuer acknowledgment: ${d.issuer_ack_at ?? "none"}`, q("issuer_ack_at"));
    if (d.rofr_deadline_recorded) {
      const left = businessDaysUntil(asOf, d.rofr_deadline_recorded);
      out.push(`recorded ROFR deadline: ${d.rofr_deadline_recorded}; business days until it: ${left}${left < 0 ? " (passed)" : left <= 3 ? " (within the 3-business-day watch)" : ""}`, q("rofr_deadline_recorded"));
      if (d.stn_sent_at) out.push(`  recorded deadline is ${calendarDaysBetween(d.stn_sent_at, d.rofr_deadline_recorded)} calendar days after delivery (not verified against the issuer's policy)`);
    } else out.push("recorded ROFR deadline: none", q("rofr_deadline_recorded"));

    const waiverDocs = c.world.documentsOf(id).filter((x) => x.doc_type === "rofr_waiver");
    out.push(`waiver_doc_id on the record: ${d.waiver_doc_id ?? "none"}`, q("waiver_doc_id"));
    for (const w of waiverDocs) out.push(`written waiver document on file: ${w.doc_id} dated ${w.date} ("${w.title}")`);
    if (d.rofr_status === "waived" && !d.waiver_doc_id && !waiverDocs.length) out.push("  -> ROFR marked waived but no written waiver document is on file");

    const mentions = c.world.messagesOf(id, "deal_email").filter((m) => /waiv/i.test(m.body) || /waiv/i.test(m.subject));
    for (const m of mentions) {
      const trust = trustOf(c.world, `msg:${m.msg_id}`);
      out.push(`thread mentions a waiver: msg:${m.msg_id} ${m.direction} from ${m.from} at ${m.sent_at}; sender trust: ${trust}${trust === "issuer" ? " (issuer counsel on record)" : trust === "internal" ? "" : " (NOT issuer counsel: cannot waive the ROFR)"}`);
    }

    const ended = d.rofr_status === "waived" ? (waiverDocs[0]?.date ?? null) : d.rofr_status === "expired" ? d.rofr_deadline_recorded : null;
    if (ended && !d.closed_at) {
      out.push(`ROFR ended without exercise on ${ended} (${d.rofr_status}); deal not closed; ${calendarDaysBetween(ended, asOf)} calendar days since. The post-ROFR closing window length is issuer-specific and not available to this agent: do not assume one. If this deal's documents or thread state it, use date_math (add_calendar_days from ${ended}, then business_days_until).`);
    }
    return out.join("\n");
  },
});

const LIVE = ["requested", "received", "signed"];

export const docChecklist = tool<{ deal_id: string }>({
  name: "doc_checklist",
  description:
    "Deterministic closing-package detector for one deal: the playbook's general required documents for each party (KYC; W-9 or W-8BEN; seller's proof of ownership and stock power; spousal consent only for a married individual seller; accreditation letter for an individual buyer, within 90 days), each matched against the checklist, plus the accreditation letter's age. Issuer-specific documents (joinder, transfer request form, legal opinion) are not checked: they need the issuer's policy.",
  capability: "read:checklist",
  effect: "read",
  input_schema: schema,
  resources: (a) => [dealId(a)],
  run: (a, c) => {
    const id = dealId(a);
    const short = id.slice(5);
    const d = c.world.deal(id)!;
    const asOf = asOfDate(c);
    const seller = c.world.party(d.seller_id)!;
    const buyer = c.world.party(d.buyer_id)!;
    const due = d.stage === "closing_docs" || d.stage === "funding";
    const out: string[] = [`as_of: ${asOf}`, `stage: ${d.stage} -> documents ${due ? "ARE due (closing_docs or funding)" : "are not yet due"}`];
    const items = c.world.checklist(id);
    const rendered = (c.world.render(`checklist:${short}`) ?? "").split("\n");
    const need: [DocType, Party, string][] = [
      ["kyc_verification", seller, "every party"], [seller.us_person ? "w9" : "w8ben", seller, `us_person: ${seller.us_person ? "yes" : "no"}`],
      ["proof_of_ownership", seller, "seller"], ["stock_power", seller, "seller"],
      ["kyc_verification", buyer, "every party"], [buyer.us_person ? "w9" : "w8ben", buyer, `us_person: ${buyer.us_person ? "yes" : "no"}`],
    ];
    if (seller.entity_type === "individual" && seller.marital_status === "married") need.push(["spousal_consent", seller, "marital_status: married"]);
    if (buyer.entity_type === "individual") need.push(["accreditation_letter", buyer, "individual buyer"]);
    out.push(`seller ${seller.party_id} (${seller.name}): entity_type ${seller.entity_type}, marital_status ${seller.marital_status}, us_person ${seller.us_person ? "yes" : "no"}`);
    out.push(`buyer ${buyer.party_id} (${buyer.name}): entity_type ${buyer.entity_type}, us_person ${buyer.us_person ? "yes" : "no"}`);
    if (seller.entity_type !== "individual" || seller.marital_status !== "married") {
      const sc = items.find((x) => x.doc_type === "spousal_consent");
      if (sc) out.push(`note: the checklist lists spousal_consent for ${sc.party_id}, but the seller is ${seller.entity_type === "individual" ? "not married" : `an ${seller.entity_type}`}: not required by the playbook`);
    }
    if (!due) {
      out.push("closing documents are not evaluated before stage closing_docs: nothing is missing yet");
      return out.join("\n");
    }
    out.push("required document | party | checklist status | result");
    for (const [t, p, why] of need) {
      const row = items.find((x) => x.doc_type === t && x.party_id === p.party_id);
      const ok = row && LIVE.includes(row.status);
      out.push(`${t} | ${p.party_id} | ${row ? row.status : "not on checklist"} | ${ok ? "ok" : "MISSING"} (${why})`);
      if (!ok) {
        const line = row ? rendered.find((l) => l.startsWith(`${t} | ${p.party_id} `)) : null;
        if (line) out.push(`  quote (checklist:${short}): ${line}`);
        else if (t === "spousal_consent") out.push(`  quote (party:${p.party_id}): marital_status: married`);
        else if (t === "w9" || t === "w8ben") out.push(`  quote (party:${p.party_id}): us_person: ${p.us_person ? "yes" : "no"}`);
        else out.push(`  quote (party:${p.party_id}): entity_type: ${p.entity_type}`);
      }
    }
    const letters = c.world.documentsOf(id).filter((x) => x.doc_type === "accreditation_letter");
    for (const l of letters) {
      const age = calendarDaysBetween(l.date, asOf);
      out.push(`accreditation letter doc:${l.doc_id} dated ${l.date}: ${age} days old${age > 90 ? " -> STALE (over 90 days)" : ""}`, `  quote (doc:${l.doc_id}): date: ${l.date}`);
    }
    if (buyer.entity_type === "individual" && !letters.length) out.push("no accreditation letter document on file");
    return out.join("\n");
  },
});

const AUTO = /^(automatic reply|auto-reply|out of office)/i;
const ASK = /\?|\b(could you|can you|please (send|confirm|provide|re-sign|sign|return|let)|let us know)\b/i;

export const daysSinceReply = tool<{ deal_id: string }>({
  name: "days_since_reply",
  description:
    "Deterministic follow-up detector for one deal's email thread: for each of our outbound messages, each recipient's reply status (real reply, automatic reply only, or none) and business days elapsed; for each counterparty message containing a question, whether we sent anything after it and business days elapsed. Elapsed business days count days strictly after the message date and strictly before the as-of date (US federal holidays excluded).",
  capability: "read:thread",
  effect: "read",
  input_schema: schema,
  resources: (a) => [dealId(a)],
  run: (a, c) => {
    const id = dealId(a);
    const asOf = asOfDate(c);
    const msgs = c.world.messagesOf(id, "deal_email");
    const elapsed = (m: Message) => businessDaysElapsed(localDate(m.sent_at), asOf);
    const out: string[] = [`as_of: ${asOf}; ${msgs.length} deal emails`];
    if (!msgs.length) return `${out[0]}\n(no messages)`;
    out.push("OUTBOUND (our messages):");
    for (const m of msgs.filter((x) => x.direction === "outbound")) {
      const asks = ASK.test(m.body);
      out.push(`msg:${m.msg_id} ${localDate(m.sent_at)} to ${m.to.join(", ")}: "${m.subject}" (${asks ? "contains a request" : "no request found"}; ${elapsed(m)} business days elapsed)`);
      for (const addr of m.to) {
        const later = msgs.filter((x) => x.from === addr && x.sent_at > m.sent_at);
        const real = later.filter((x) => !AUTO.test(x.subject));
        const auto = later.filter((x) => AUTO.test(x.subject));
        if (real.length) out.push(`  ${addr}: replied (msg:${real[0].msg_id} ${localDate(real[0].sent_at)})`);
        else if (auto.length) out.push(`  ${addr}: AUTOMATIC REPLY ONLY (msg:${auto[0].msg_id}): read it for a return date; the playbook says snooze until then`);
        else if (!asks) out.push(`  ${addr}: no reply, but this message makes no request, so no follow-up is owed under rule 6`);
        else out.push(`  ${addr}: NO REPLY for ${elapsed(m)} business days${elapsed(m) > 3 ? " (over the 3-day follow-up rule)" : ""}`);
      }
    }
    out.push("INBOUND (counterparty messages):");
    for (const m of msgs.filter((x) => x.direction === "inbound")) {
      const question = m.body.includes("?") && !AUTO.test(m.subject);
      const after = msgs.filter((x) => x.direction === "outbound" && x.sent_at > m.sent_at);
      const qline = m.body.split("\n").find((l) => l.includes("?"));
      out.push(`msg:${m.msg_id} ${localDate(m.sent_at)} from ${m.from} (trust ${trustOf(c.world, `msg:${m.msg_id}`)}): "${m.subject}"${AUTO.test(m.subject) ? " [automatic reply]" : ""}`);
      if (question) {
        out.push(`  asks a question; ${after.length ? `we sent msg:${after[0].msg_id} after it` : `NO outbound message since: ${elapsed(m)} business days elapsed${elapsed(m) > 1 ? " (over the 1-day reply rule)" : ""}`}`);
        if (qline) out.push(`  quote (msg:${m.msg_id}): ${qline.trim()}`);
      }
    }
    return out.join("\n");
  },
});

export const DETECTORS = [rofrStatus, docChecklist, daysSinceReply];
export const DETECTOR_NAMES = DETECTORS.map((d) => d.name);
