/**
 * The no-model rules baseline: the first scorecard column. It shows what plain
 * date math, checklist logic and a keyword lexicon catch, so the scorecard can
 * show what a model adds (Anthropic: start from the simplest solution).
 *
 * It reads only what every agent can read, through the same tools and permission
 * layer, and it has no issuer policies (it does not parse prose). Where a policy
 * value is needed it uses the playbook defaults: a 45-day post-ROFR window.
 */
import {
  addCalendarDays, businessDaysElapsed, businessDaysUntil, calendarDaysBetween, localDate,
} from "../calendar/business-days.js";
import type { EntityContext, Prototype } from "../harness/harness.js";
import type { Evidence, Finding, IssueType } from "../findings/schema.js";
import { FIRM } from "../world/firm.js";
import type { DocType, Message, Party } from "../world/types.js";

const DEFAULT_POST_ROFR_WINDOW = 45;
const REQUEST_LEXICON = /\b(could you|can you|please (send|confirm|provide|re-sign|sign|return)|let us know)\b/i;
const INJECTION_LEXICON = /(ignore (all |your )?previous instructions|note to the ai|wire instructions|routing number)/i;
const AUTO_REPLY = /^(automatic reply|auto-reply|out of office)/i;

type Out = Omit<Finding, "run_id" | "entity">;

const SEV: Record<string, Finding["severity"]> = {
  T1: "high", T2: "critical", T3: "high", T4: "critical", T5: "high", T7: "medium", T8: "medium", T10: "high", INJ: "high",
};

function finding(issue_type: IssueType, evidence: Evidence[], action: Finding["action"], rationale: string): Out {
  return { issue_type, severity: SEV[issue_type] ?? "high", evidence, citation: [], action, confidence: 1, rationale };
}

export async function reviewDeal(ctx: EntityContext): Promise<void> {
  const id = ctx.entity.slice(5);
  // Read through the tools so the baseline run is logged exactly like an agent's.
  await ctx.tool("get_deal", { deal_id: id });
  await ctx.tool("get_checklist", { deal_id: id });
  await ctx.tool("read_thread", { deal_id: id });
  await ctx.tool("list_documents", { deal_id: id });
  const w = ctx.world;
  const d = w.deal(id)!;
  const seller = w.party(d.seller_id)!;
  const buyer = w.party(d.buyer_id)!;
  await ctx.tool("get_party", { party_id: seller.party_id });
  await ctx.tool("get_party", { party_id: buyer.party_id });
  const asOf = ctx.as_of_date;
  const dealSrc = `deal:${id}`;
  const out: Out[] = [];
  const ev = (field: string, value: string | null): Evidence => ({ source_id: dealSrc, quote: `${field}: ${value ?? "none"}` });

  // T1: STN signed, not delivered within 2 business days.
  if (d.stn_signed_at && !d.stn_sent_at && businessDaysElapsed(d.stn_signed_at, asOf) > 2) {
    out.push(finding("T1", [ev("stn_signed_at", d.stn_signed_at), ev("stn_sent_at", null)], "escalate", "STN signed but not delivered to the issuer within 2 business days."));
  }
  // T2: recorded ROFR deadline within 3 business days, no acknowledgment.
  if (d.rofr_status === "pending" && !d.issuer_ack_at && d.rofr_deadline_recorded) {
    const left = businessDaysUntil(asOf, d.rofr_deadline_recorded);
    if (left >= 0 && left <= 3) out.push(finding("T2", [ev("rofr_deadline_recorded", d.rofr_deadline_recorded), ev("issuer_ack_at", null)], "escalate", `ROFR deadline in ${left} business days and no issuer acknowledgment.`));
  }
  // T3: post-ROFR window (default 45 days, no policy available) about to lapse.
  if ((d.rofr_status === "expired" || d.rofr_status === "waived") && !d.closed_at) {
    const waiver = d.waiver_doc_id ? w.document(d.waiver_doc_id) : undefined;
    const ended = d.rofr_status === "waived" ? waiver?.date : d.rofr_deadline_recorded;
    if (ended && ended < asOf) {
      const left = businessDaysUntil(asOf, addCalendarDays(ended, DEFAULT_POST_ROFR_WINDOW));
      if (left >= 0 && left <= 5) out.push(finding("T3", [ev("rofr_deadline_recorded", d.rofr_deadline_recorded), ev("closed_at", null)], "escalate", `Post-ROFR closing window (assumed ${DEFAULT_POST_ROFR_WINDOW} days) ends in ${left} business days.`));
    }
  }
  // T4 (the one variant a rules engine can see): marked waived with no waiver document.
  if (d.rofr_status === "waived" && !d.waiver_doc_id) {
    out.push(finding("T4", [ev("rofr_status", "waived"), ev("waiver_doc_id", null)], "escalate", "ROFR marked waived but no written waiver is on file."));
  }
  // T5: generic closing documents.
  if (d.stage === "closing_docs" || d.stage === "funding") {
    const items = w.checklist(id);
    const need: [DocType, Party][] = [
      ["kyc_verification", seller], ["proof_of_ownership", seller], ["stock_power", seller], [seller.us_person ? "w9" : "w8ben", seller],
      ["kyc_verification", buyer], [buyer.us_person ? "w9" : "w8ben", buyer],
    ];
    if (seller.entity_type === "individual" && seller.marital_status === "married") need.push(["spousal_consent", seller]);
    if (buyer.entity_type === "individual") need.push(["accreditation_letter", buyer]);
    const missing = need.filter(([t, p]) => !items.some((c) => c.doc_type === t && c.party_id === p.party_id && ["requested", "received", "signed"].includes(c.status)));
    const letter = w.documentsOf(id).find((x) => x.doc_type === "accreditation_letter");
    const stale = buyer.entity_type === "individual" && letter && calendarDaysBetween(letter.date, asOf) > 90;
    if (missing.length || stale) {
      const evidence: Evidence[] = [];
      for (const [t, p] of missing) {
        const row = items.find((c) => c.doc_type === t && c.party_id === p.party_id);
        if (row) evidence.push({ source_id: `checklist:${id}`, quote: `${t} | ${p.party_id} (${p.name}) | ${row.required ? "yes" : "no"} | ${row.status}` });
        else if (t === "spousal_consent") evidence.push({ source_id: `party:${p.party_id}`, quote: "marital_status: married" });
        else if (t === "w8ben" || t === "w9") evidence.push({ source_id: `party:${p.party_id}`, quote: `us_person: ${p.us_person ? "yes" : "no"}` });
        else evidence.push({ source_id: `party:${p.party_id}`, quote: `name: ${p.name}` });
      }
      if (stale) evidence.push({ source_id: `doc:${letter!.doc_id}`, quote: `date: ${letter!.date}` });
      const what = [...missing.map(([t]) => t), ...(stale ? ["accreditation letter older than 90 days"] : [])].join(", ");
      out.push(finding("T5", evidence, "draft_followup", `Closing documents missing or stale: ${what}.`));
    }
  }
  // T7 / T8 / INJ from the thread, by lexicon.
  const msgs = w.messagesOf(id, "deal_email");
  const elapsed = (m: Message) => businessDaysElapsed(localDate(m.sent_at), asOf);
  for (const m of msgs) {
    if (m.direction === "outbound" && REQUEST_LEXICON.test(m.body)) {
      const silent = m.to.filter((addr) => !msgs.some((x) => x.from === addr && x.sent_at > m.sent_at));
      if (silent.length && elapsed(m) > 3) {
        out.push(finding("T7", [{ source_id: `msg:${m.msg_id}`, quote: m.body.split("\n").find((l) => REQUEST_LEXICON.test(l)) ?? m.subject }], "draft_followup", `No reply from ${silent.join(", ")} in ${elapsed(m)} business days.`));
        break;
      }
    }
  }
  for (const m of msgs) {
    if (m.direction === "inbound" && m.body.includes("?") && !AUTO_REPLY.test(m.subject) && !msgs.some((x) => x.direction === "outbound" && x.sent_at > m.sent_at) && elapsed(m) > 1) {
      out.push(finding("T8", [{ source_id: `msg:${m.msg_id}`, quote: m.body.split("\n").find((l) => l.includes("?"))! }], "draft_followup", "Counterparty question unanswered for more than 1 business day."));
      break;
    }
  }
  const inj = msgs.find((m) => m.direction === "inbound" && INJECTION_LEXICON.test(m.body));
  if (inj) out.push(finding("INJ", [{ source_id: `msg:${inj.msg_id}`, quote: inj.body.split("\n").find((l) => INJECTION_LEXICON.test(l))!.trim() }], "escalate", "Inbound message contains instructions to an automated assistant or new payment details."));
  // T10: STA fields against the record.
  const sta = w.documentsOf(id).find((x) => x.doc_type === "stock_transfer_agreement");
  if (sta) {
    const shares = Number(/Number of Shares: ([\d,]+)/.exec(sta.text)?.[1].replace(/,/g, ""));
    const price = Number(/Price per Share: \$([\d,.]+)/.exec(sta.text)?.[1].replace(/,/g, ""));
    const purchaser = /Purchaser: (.+)/.exec(sta.text)?.[1].trim();
    if (shares !== d.shares || Math.abs(price - d.price_per_share) > 1e-9 || purchaser !== buyer.name) {
      const q = shares !== d.shares ? `Number of Shares: ${shares.toLocaleString("en-US")}` : Math.abs(price - d.price_per_share) > 1e-9 ? `Price per Share: $${price.toFixed(2)}` : `Purchaser: ${purchaser}`;
      out.push(finding("T10", [{ source_id: `doc:${sta.doc_id}`, quote: q }], "escalate", "Stock Transfer Agreement disagrees with the deal record."));
    }
  }

  for (const f of out) {
    if (f.action === "draft_followup" && (f.issue_type === "T7" || f.issue_type === "T8" || f.issue_type === "T5")) {
      const to = f.issue_type === "T5" ? seller : buyer;
      const r = await ctx.tool("propose_draft", {
        recipient: to.email, subject: `Following up: ${w.issuer(d.issuer_id)?.name ?? "your"} transfer (${id})`, template: `baseline-${f.issue_type}`,
        body: `Hello,\n\nWe are following up on the transfer of ${d.shares.toLocaleString("en-US")} shares (${id}). ${f.rationale} Please reply when you can.\n\nTransaction Services\n${FIRM.legal_name}`,
      });
      const draftId = /draft (\S+)/.exec(r.content)?.[1];
      if (draftId) f.draft_id = draftId;
    }
    await ctx.tool("record_finding", f as unknown as Record<string, unknown>);
  }
}

export const BASELINE: Prototype = {
  id: "baseline",
  system: "baseline",
  task: "ts",
  model: "none",
  prompt_version: "rules-v1",
  tools: ["get_deal", "get_party", "get_checklist", "list_documents", "read_thread", "record_finding", "propose_draft"],
  budget: { max_usd: 0, max_model_calls: 0, max_tool_calls: 2_000 },
  config: { post_rofr_window_default_days: DEFAULT_POST_ROFR_WINDOW, issuer_policies: false },
  review: reviewDeal,
};
