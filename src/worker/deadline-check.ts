/**
 * The queue's ROFR deadline evidence (display only): code recomputes the end of the ROFR
 * process from the deal record and the issuer policy's own wording, so a reviewer can see
 * both periods, the holidays they skip and the waiver position, and whether the date the
 * queue shows agrees. It never changes a stored record and never calls a model.
 *
 * What it assumes, stated on the page: the transfer notice in the deal record is the
 * operative one (a later change of price, size or buyer restarts the periods), and the
 * periods start the day after the recorded send date. Anything the record cannot settle
 * (no delivery date, no issuer acknowledgment, a written waiver on file, a period the
 * policy text does not state in the expected form) is listed as needing confirmation,
 * and the queue then labels the agent's date as proposed rather than recomputed.
 */
import { periodEnd, usFederalHolidays, weekday, type IsoDate } from "../calendar/business-days.js";

export interface RofrPeriod {
  section: string;
  /** The sentence the period was read from, quoted from the policy. */
  quote: string;
  days: number;
  day_type: "calendar" | "business";
  /** The day before the period's first day: the delivery date, or the end of the company period. */
  from: IsoDate;
  end: IsoDate;
  /** Weekday holidays inside a business-day period, which it skips. */
  skipped: { date: IsoDate; name: string }[];
}

export interface RofrCheck {
  policy: string;
  /** stn_sent_at in the deal record; the periods count from the day after. */
  delivered: IsoDate | null;
  acknowledged: IsoDate | null;
  recorded: IsoDate | null;
  waiver: string | null;
  company: RofrPeriod | null;
  /** Null when the policy reserves the investor right (no second period). */
  investor: RofrPeriod | null;
  /** The recomputed end of the ROFR process, or null when the record or the policy cannot give one. */
  end: IsoDate | null;
  /** Why a person must confirm before relying on the recomputed date. Empty when the record settles it. */
  confirm: string[];
}

const COMPANY = /within (\d+) (Business Days|calendar days) after delivery of a complete Transfer Notice/i;
const INVESTOR = /within (\d+) (Business Days|calendar days) after the end of the Company ROFR Period/i;

/** A section's text without the "3.2 Heading" line World.sectionText puts first. */
const body = (text: string | null) => text === null ? null : text.includes("\n") ? text.slice(text.indexOf("\n") + 1).trim() : text.trim();

function period(text: string | null, re: RegExp, section: string, from: IsoDate): RofrPeriod | null {
  const m = text === null ? null : re.exec(text);
  if (!m) return null;
  const days = Number(m[1]);
  const day_type = /business/i.test(m[2]) ? "business" : "calendar";
  const end = periodEnd(from, days, day_type);
  const skipped: { date: IsoDate; name: string }[] = [];
  if (day_type === "business") {
    const years = new Set([Number(from.slice(0, 4)), Number(end.slice(0, 4))]);
    for (const y of years) for (const h of usFederalHolidays(y)) {
      if (h.date > from && h.date <= end && weekday(h.date) !== 0 && weekday(h.date) !== 6 && !skipped.some((s) => s.date === h.date)) skipped.push({ date: h.date, name: h.name });
    }
    skipped.sort((a, b) => a.date.localeCompare(b.date));
  }
  const sentence = text!.split(/(?<=\.)\s+/).find((s) => re.test(s)) ?? m[0];
  return { section, quote: sentence, days, day_type, from, end, skipped };
}

/**
 * Recompute the ROFR end for a deal from its record and its issuer policy (sections 3.2 and 3.3).
 * `sectionText` reads a policy section (World.sectionText). Returns null when the deal has no issuer policy.
 */
export function rofrCheck(
  deal: { issuer_id: string; stn_sent_at?: string | null; issuer_ack_at?: string | null; rofr_deadline_recorded?: string | null; waiver_doc_id?: string | null },
  policyId: string | null | undefined,
  sectionText: (docId: string, section: string) => string | null,
): RofrCheck | null {
  if (!policyId) return null;
  const delivered = deal.stn_sent_at ?? null;
  const confirm: string[] = [];
  const out: RofrCheck = {
    policy: policyId, delivered, acknowledged: deal.issuer_ack_at ?? null, recorded: deal.rofr_deadline_recorded ?? null,
    waiver: deal.waiver_doc_id ?? null, company: null, investor: null, end: null, confirm,
  };
  if (!delivered) {
    confirm.push("The record has no transfer-notice send date, so no period has started.");
    return out;
  }
  if (!out.acknowledged) confirm.push("The record has no issuer acknowledgment: confirm the notice was delivered and when.");
  if (out.waiver) confirm.push(`A written waiver is on file (${out.waiver}): the ROFR process may have ended early.`);
  out.company = period(body(sectionText(policyId, "3.2")), COMPANY, "3.2", delivered);
  if (!out.company) {
    confirm.push("The policy's company ROFR period (section 3.2) is not stated in the expected form, so it was not recomputed.");
    return out;
  }
  const s33 = body(sectionText(policyId, "3.3"));
  if (s33 !== null && /^Reserved\b/i.test(s33)) {
    out.end = out.company.end;
    return out;
  }
  out.investor = period(s33, INVESTOR, "3.3", out.company.end);
  if (!out.investor) {
    confirm.push("The policy's investor ROFR period (section 3.3) is not stated in the expected form, so it was not recomputed.");
    return out;
  }
  out.end = out.investor.end;
  return out;
}

/** The recomputed date, only when nothing needs confirming. */
export const confirmedEnd = (check: RofrCheck | null): IsoDate | null => check && check.end && check.confirm.length === 0 ? check.end : null;
