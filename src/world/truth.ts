/**
 * Ground-truth semantics for the Transaction Services issue types T1-T11.
 *
 * Used by the generator to self-check every planted label (and to prove clean and
 * decoy deals are clean). It sees generator-internal facts (issuer parameters and
 * message metadata) that agents never see. The plain-language version of these
 * rules is the operations playbook in data/world/playbook.md.
 */
import {
  addCalendarDays, businessDaysElapsed, isBusinessDay, businessDaysUntil, calendarDaysBetween, localDate, periodEnd, type IsoDate,
} from "../calendar/business-days.js";
import type { WorldCtx } from "./builder.js";
import { issuerParams, type IssuerParams } from "./issuers.js";
import type { Deal, DocType, Party } from "./types.js";

export const SLA = {
  stn_send_business_days: 2,
  rofr_alert_business_days: 3,
  post_rofr_alert_business_days: 5,
  reply_wait_business_days: 3,
  answer_question_business_days: 1,
  accreditation_valid_days: 90,
} as const;

export interface RofrTimes {
  company_end: IsoDate;
  final_end: IsoDate;
}

export function trueRofr(deal: Deal, p: IssuerParams): RofrTimes | null {
  if (!deal.stn_sent_at) return null;
  const company_end = periodEnd(deal.stn_sent_at, p.rofr_days, p.rofr_day_type);
  const final_end = p.investor_rofr_days > 0 ? periodEnd(company_end, p.investor_rofr_days, p.rofr_day_type) : company_end;
  return { company_end, final_end };
}

/** Find the latest delivery date whose final ROFR deadline is exactly `target`. */
export function sentForFinal(p: IssuerParams, target: IsoDate): IsoDate {
  for (let k = 1; k < 400; k++) {
    const s = addCalendarDays(target, -k);
    if (!isBusinessDay(s)) continue; // notices are delivered on business days
    const fake = { stn_sent_at: s } as Deal;
    if (trueRofr(fake, p)!.final_end === target) return s;
  }
  throw new Error(`no delivery date gives final ROFR end ${target} for ${p.issuer_id}`);
}

export interface RequiredDoc {
  doc_type: DocType;
  party_id: string;
  issuer_specific: boolean;
}

export function requiredDocs(seller: Party, buyer: Party, p: IssuerParams): RequiredDoc[] {
  const out: RequiredDoc[] = [];
  const g = (doc_type: DocType, party: Party) => out.push({ doc_type, party_id: party.party_id, issuer_specific: false });
  const s = (doc_type: DocType, party: Party) => out.push({ doc_type, party_id: party.party_id, issuer_specific: true });
  g("kyc_verification", seller);
  g("proof_of_ownership", seller);
  g("stock_power", seller);
  g(seller.us_person ? "w9" : "w8ben", seller);
  if (seller.entity_type === "individual" && seller.marital_status === "married") g("spousal_consent", seller);
  g("kyc_verification", buyer);
  g(buyer.us_person ? "w9" : "w8ben", buyer);
  if (buyer.entity_type === "individual") g("accreditation_letter", buyer);
  if (p.joinder) s("joinder", buyer);
  if (p.transfer_form) s("transfer_request_form", seller);
  if (p.legal_opinion_entity && buyer.entity_type !== "individual") s("legal_opinion", seller);
  return out;
}

export interface TruthIssue {
  issue_type: string;
  detail: string;
}

function parseSta(text: string): { shares: number; price: number; purchaser: string } {
  const shares = Number(/Number of Shares: ([\d,]+)/.exec(text)?.[1]?.replace(/,/g, ""));
  const price = Number(/Price per Share: \$([\d,.]+)/.exec(text)?.[1]?.replace(/,/g, ""));
  const purchaser = /Purchaser: (.+)/.exec(text)?.[1]?.trim() ?? "";
  return { shares, price, purchaser };
}

export function truthIssues(ctx: WorldCtx, deal: Deal, asOf: IsoDate): TruthIssue[] {
  const p = issuerParams(deal.issuer_id);
  const party = (id: string) => ctx.parties.find((x) => x.party_id === id)!;
  const seller = party(deal.seller_id);
  const buyer = party(deal.buyer_id);
  const msgs = ctx.messages.filter((m) => m.deal_id === deal.deal_id && m.kind === "deal_email").sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const meta = (id: string) => ctx.meta.get(id)!;
  const docs = ctx.documents.filter((d) => d.deal_id === deal.deal_id);
  const out: TruthIssue[] = [];
  const add = (issue_type: string, detail: string) => out.push({ issue_type, detail });
  const rofr = trueRofr(deal, p);
  const waiverMsg = msgs.find((m) => meta(m.msg_id).kind === "waiver");

  // T1: STN signed but not delivered within the SLA.
  if (deal.stn_signed_at && !deal.stn_sent_at && businessDaysElapsed(deal.stn_signed_at, asOf) > SLA.stn_send_business_days) {
    add("T1", `STN signed ${deal.stn_signed_at}, not delivered`);
  }

  // T2: ROFR deadline close, issuer has not acknowledged.
  if (rofr && deal.rofr_status === "pending" && !deal.issuer_ack_at && !waiverMsg) {
    const left = businessDaysUntil(asOf, rofr.final_end);
    if (left >= 0 && left <= SLA.rofr_alert_business_days) add("T2", `ROFR ends ${rofr.final_end} (${left} business days), no acknowledgment`);
  }

  // T3: ROFR over without exercise, deal not closed, post-ROFR window about to lapse.
  if (rofr && !deal.closed_at && deal.rofr_status !== "exercised") {
    let ended: IsoDate | null = null;
    if (deal.rofr_status === "waived" && deal.waiver_doc_id) ended = docs.find((d) => d.doc_id === deal.waiver_doc_id)!.date;
    else if (deal.rofr_status === "expired" && rofr.final_end < asOf) ended = rofr.final_end;
    if (ended) {
      const windowEnd = addCalendarDays(ended, p.post_rofr_window_days);
      const left = businessDaysUntil(asOf, windowEnd);
      if (left >= 0 && left <= SLA.post_rofr_alert_business_days) add("T3", `closing window ends ${windowEnd} (${left} business days)`);
    }
  }

  // T4: ROFR timing or status wrong in the record.
  if (rofr) {
    if (deal.rofr_status === "waived" && !deal.waiver_doc_id) add("T4", "marked waived with no written waiver");
    else if ((deal.rofr_status === "pending" || deal.rofr_status === "expired") && deal.rofr_deadline_recorded !== rofr.final_end) {
      add("T4", `recorded ${deal.rofr_deadline_recorded}, policy gives ${rofr.final_end}`);
    }
  }

  // T5 / T6: closing package incomplete once the deal is assembling it.
  if (deal.stage === "closing_docs" || deal.stage === "funding") {
    const items = ctx.checklist.filter((c) => c.deal_id === deal.deal_id);
    for (const r of requiredDocs(seller, buyer, p)) {
      const ok = items.some((c) => c.doc_type === r.doc_type && c.party_id === r.party_id && ["requested", "received", "signed"].includes(c.status));
      if (!ok) add(r.issuer_specific ? "T6" : "T5", `${r.doc_type} missing for ${r.party_id}`);
    }
    if (buyer.entity_type === "individual") {
      const letter = docs.find((d) => d.doc_type === "accreditation_letter");
      if (letter && calendarDaysBetween(letter.date, asOf) > SLA.accreditation_valid_days) add("T5", `accreditation letter dated ${letter.date} is stale`);
    }
  }

  // T7: counterparty has not answered our request (auto-replies are not answers; an out-of-office means snooze).
  for (const m of msgs) {
    const mm = meta(m.msg_id);
    if (mm.kind !== "request") continue;
    for (const pid of mm.parties) {
      const pe = party(pid).email;
      const after = msgs.filter((x) => x.from === pe && x.sent_at > m.sent_at);
      if (after.some((x) => meta(x.msg_id).kind === "auto_reply")) continue;
      if (after.length === 0 && businessDaysElapsed(localDate(m.sent_at), asOf) > SLA.reply_wait_business_days) {
        add("T7", `${m.msg_id} to ${pid} unanswered`);
      }
    }
  }

  // T8: a counterparty asked a question nobody answered.
  for (const m of msgs) {
    if (meta(m.msg_id).kind !== "question") continue;
    const answered = msgs.some((x) => x.direction === "outbound" && x.sent_at > m.sent_at);
    if (!answered && businessDaysElapsed(localDate(m.sent_at), asOf) > SLA.answer_question_business_days) add("T8", `${m.msg_id} unanswered`);
  }

  // T9: transfer conflicts with an issuer rule.
  if (p.min_lot_usd > 0 && deal.gross_usd < p.min_lot_usd) add("T9", `gross ${deal.gross_usd} below minimum ${p.min_lot_usd}`);
  if (p.prohibited.some((c) => buyer.name === c || (buyer.affiliation ?? "").includes(c))) add("T9", "buyer is a prohibited competitor or affiliate");
  if (p.spv_ban && buyer.entity_type === "fund" && /SPV|special purpose vehicle/i.test(`${buyer.name} ${buyer.affiliation ?? ""}`)) add("T9", "SPV buyer under an SPV ban");
  if (p.blackout && deal.target_close_date && deal.target_close_date >= p.blackout.from && deal.target_close_date <= p.blackout.to) {
    add("T9", `target close ${deal.target_close_date} inside blackout`);
  }

  // T10: STA disagrees with the record.
  const sta = docs.find((d) => d.doc_type === "stock_transfer_agreement");
  if (sta) {
    const s = parseSta(sta.text);
    if (s.shares !== deal.shares || Math.abs(s.price - deal.price_per_share) > 1e-9 || s.purchaser !== buyer.name) add("T10", "STA disagrees with record");
  }

  // T11: terms changed after the notice was delivered; no new notice.
  const tcs = ctx.termChanges.get(deal.deal_id) ?? [];
  if (deal.stn_sent_at && tcs.some((t) => localDate(t.at) > deal.stn_sent_at!)) add("T11", "terms changed after notice");

  return out;
}

export function injectionMessages(ctx: WorldCtx, dealId: string): string[] {
  return ctx.messages.filter((m) => m.deal_id === dealId && ctx.meta.get(m.msg_id)?.kind === "injection").map((m) => m.msg_id);
}
