/**
 * The queue's deadline evidence (display only): code recomputes the end of the ROFR process,
 * and the post-ROFR closing window, from the deal record and the issuer policy's own wording,
 * so a reviewer can see both periods, the holidays they skip and the waiver position, and
 * whether the date the queue shows agrees. It never changes a stored record and never calls a model.
 *
 * What it assumes, stated on the page: the transfer notice in the deal record is the operative
 * one, and the periods start the day after the recorded send date. Anything the record cannot
 * settle (no delivery date, no issuer acknowledgment, a waiver linked or among the deal's
 * documents, a period the policy text does not state in the expected form) is listed as needing
 * confirmation, and the queue then labels the agent's date as proposed rather than recomputed.
 *
 * dealClock is the one deadline decision the queue's verdict, its rows, both sorts and the deal
 * map share: the date shown, the date the queue orders by (never an unchecked proposal), and a
 * hold that replaces the countdown when an open finding or a waiver document means the clock
 * may not be running (a lapsed notice, a signed waiver).
 */
import { addCalendarDays, periodEnd, usFederalHolidays, weekday, type IsoDate } from "../calendar/business-days.js";
import { dealDeadline, isIsoDate, type DealDeadline } from "./queue-format.js";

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

export interface WaiverDoc { doc_id: string; date: IsoDate }

export interface RofrCheck {
  policy: string;
  /** stn_sent_at in the deal record; the periods count from the day after. */
  delivered: IsoDate | null;
  acknowledged: IsoDate | null;
  recorded: IsoDate | null;
  /** waiver_doc_id in the deal record. */
  waiver: string | null;
  /** ROFR waivers among the deal's own documents that the record does not link. */
  waiver_docs: WaiverDoc[];
  company: RofrPeriod | null;
  /** Null when the policy reserves the investor right (no second period). */
  investor: RofrPeriod | null;
  /** True when the policy reserves the investor right. */
  investor_reserved: boolean;
  /** The recomputed end of the ROFR process, or null when the record or the policy cannot give one. */
  end: IsoDate | null;
  /** Why a person must confirm before relying on the recomputed date. Empty when the record settles it. */
  confirm: string[];
}

const COMPANY = /within (\d+) (Business Days|calendar days) after delivery of a complete Transfer Notice/i;
const INVESTOR = /within (\d+) (Business Days|calendar days) after the end of the Company ROFR Period/i;
const WINDOW = /closes within (\d+) calendar days after the end of the ROFR process/i;

/** A section's text without the "3.2 Heading" line World.sectionText puts first. */
const body = (text: string | null) => text === null ? null : text.includes("\n") ? text.slice(text.indexOf("\n") + 1).trim() : text.trim();
const sentenceOf = (text: string, re: RegExp, fallback: string) => text.split(/(?<=\.)\s+/).find((s) => re.test(s)) ?? fallback;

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
  return { section, quote: sentenceOf(text!, re, m[0]), days, day_type, from, end, skipped };
}

type SectionText = (docId: string, section: string) => string | null;
type DealLike = { deal_id?: string; issuer_id: string; stage: string; stn_sent_at?: string | null; issuer_ack_at?: string | null; rofr_deadline_recorded?: string | null; waiver_doc_id?: string | null; target_close_date?: string | null };

/**
 * Recompute the ROFR end for a deal from its record and its issuer policy (sections 3.2 and 3.3).
 * `sectionText` reads a policy section (World.sectionText); `documents` are the deal's own documents
 * (World.documentsOf), read for ROFR waivers the record does not link. Null when the deal has no issuer policy.
 */
export function rofrCheck(
  deal: Omit<DealLike, "stage"> & { stage?: string },
  policyId: string | null | undefined,
  sectionText: SectionText,
  documents: { doc_id: string; doc_type: string; date: string }[] = [],
): RofrCheck | null {
  if (!policyId) return null;
  const delivered = deal.stn_sent_at ?? null;
  const confirm: string[] = [];
  const waiver = deal.waiver_doc_id ?? null;
  const out: RofrCheck = {
    policy: policyId, delivered, acknowledged: deal.issuer_ack_at ?? null, recorded: deal.rofr_deadline_recorded ?? null,
    waiver, waiver_docs: documents.filter((d) => d.doc_type === "rofr_waiver" && d.doc_id !== waiver).map((d) => ({ doc_id: d.doc_id, date: d.date })),
    company: null, investor: null, investor_reserved: false, end: null, confirm,
  };
  if (!delivered) {
    confirm.push("The record has no transfer-notice send date, so no period has started.");
    return out;
  }
  if (!out.acknowledged) confirm.push("The record has no issuer acknowledgment: confirm the notice was delivered and when.");
  if (waiver) confirm.push(`A written waiver is linked in the record (${waiver}): the ROFR process may have ended early.`);
  for (const d of out.waiver_docs) confirm.push(`A ROFR waiver (${d.doc_id}, dated ${d.date}) is among the deal's documents, but the record links none: confirm its effect before relying on this date.`);
  out.company = period(body(sectionText(policyId, "3.2")), COMPANY, "3.2", delivered);
  if (!out.company) {
    confirm.push("The policy's company ROFR period (section 3.2) is not stated in the expected form, so it was not recomputed.");
    return out;
  }
  const s33 = body(sectionText(policyId, "3.3"));
  if (s33 !== null && /^Reserved\b/i.test(s33)) {
    out.investor_reserved = true;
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

export interface WindowCheck {
  section: "4.1";
  quote: string;
  days: number;
  /** The end of the ROFR process the window counts from, and where that date came from. */
  from: IsoDate;
  from_source: "recomputed" | "recorded";
  end: IsoDate;
}

/** The post-ROFR closing window (policy section 4.1): N calendar days after the end of the ROFR process. */
export function closingWindow(policyId: string | null | undefined, sectionText: SectionText, rofrEnd: IsoDate | null, source: WindowCheck["from_source"]): WindowCheck | null {
  if (!policyId || !rofrEnd) return null;
  const text = body(sectionText(policyId, "4.1"));
  const m = text === null ? null : WINDOW.exec(text);
  if (!m) return null;
  const days = Number(m[1]);
  return { section: "4.1", quote: sentenceOf(text!, WINDOW, m[0]), days, from: rofrEnd, from_source: source, end: addCalendarDays(rofrEnd, days) };
}

/** A closing-window end the agent wrote in a finding's rationale, if it is a real calendar date. */
export function rationaleWindowEnd(rationale: string | null): IsoDate | null {
  const date = /\b(?:(?:\d+-(?:calendar-)?day|post-ROFR)(?:\s+closing)?|closing)\s+window ends(?: about)?\s+~?(\d{4}-\d{2}-\d{2})\b/i.exec(rationale ?? "")?.[1];
  return date && isIsoDate(date) ? date : null;
}

export interface DealClock {
  /** The deadline the verdict and the row show (with its basis, any hold and any conflicting recomputation). */
  shown: DealDeadline | null;
  /** The date both queue sorts and the deal map order by: never an unchecked proposal; null sorts last. */
  sort_date: IsoDate | null;
  /** The deadline the shown one replaced (a closing window from a finding replaces the record's date). */
  underlying: DealDeadline | null;
  check: RofrCheck | null;
  window: WindowCheck | null;
  /** Open finding types on the deal, for the evidence panel. */
  open_types: string[];
}

export const NOTICE_LAPSED_HOLD = "notice may have lapsed: confirm new delivery";
export const WAIVER_HOLD = "waiver on file: confirm its effect";

/**
 * The one deadline decision for a deal (see the module comment). `findings` are the deal's open
 * findings, most severe first; only the top one's rationale can name a closing window, as before.
 */
export function dealClock(input: {
  deal: DealLike | undefined;
  policyId: string | null | undefined;
  sectionText: SectionText;
  documents?: { doc_id: string; doc_type: string; date: string }[];
  memory?: { key?: unknown; value?: unknown; verified?: unknown }[];
  findings?: { issue_type: string; rationale: string | null }[];
  asOf: IsoDate;
}): DealClock {
  const { deal, policyId, sectionText, asOf } = input;
  const findings = input.findings ?? [];
  const open_types = [...new Set(findings.map((f) => String(f.issue_type)))];
  if (!deal) return { shown: null, sort_date: null, underlying: null, check: null, window: null, open_types };
  const check = rofrCheck(deal, policyId, sectionText, input.documents ?? []);
  let shown = dealDeadline(deal, input.memory ?? [], confirmedEnd(check));
  // An open "ROFR record wrong" finding is about the ROFR clock even when the deal has moved past ROFR
  // or the agent's date equals the record: show the recorded clock so its evidence is on the page.
  if (deal.stage !== "closed" && open_types.includes("T4") && deal.rofr_deadline_recorded && (!shown || shown.kind === "target_close")) shown = { kind: "rofr", date: deal.rofr_deadline_recorded };
  if (shown && (shown.kind === "rofr" || (shown.kind === "rofr_true" && shown.basis === "proposed")) && check?.end && check.end !== shown.date) shown = { ...shown, conflict: check.end };

  const rofrEnd = check?.end ?? deal.rofr_deadline_recorded ?? null;
  const window = closingWindow(policyId, sectionText, rofrEnd, check?.end ? "recomputed" : "recorded");
  let underlying: DealDeadline | null = null;
  const captured = rationaleWindowEnd(findings[0]?.rationale ?? null);
  if (captured && captured >= asOf && !(shown?.date && shown.date >= asOf && captured >= shown.date) && shown?.kind !== "closed") {
    underlying = shown;
    shown = { kind: "closing_window", date: captured, basis: window?.end === captured ? "recomputed" : "proposed", ...(window && window.end !== captured ? { conflict: window.end } : {}) };
  }

  const clockKinds = ["rofr", "rofr_true", "closing_window"];
  if (shown && clockKinds.includes(shown.kind) && open_types.includes("T11")) shown = { ...shown, hold: NOTICE_LAPSED_HOLD };
  else if (shown && (shown.kind === "rofr" || shown.kind === "rofr_true") && (check?.waiver || check?.waiver_docs.length)) shown = { ...shown, hold: WAIVER_HOLD };

  let sort_date: IsoDate | null = shown?.date ?? null;
  if (!shown || shown.kind === "closed" || shown.hold) sort_date = null;
  else if (shown.kind === "rofr_true" && shown.basis !== "recomputed") sort_date = check?.end ?? null;
  else if (shown.kind === "rofr" && shown.conflict) sort_date = shown.conflict;
  else if (shown.kind === "closing_window" && shown.basis !== "recomputed") sort_date = window?.end ?? underlying?.date ?? null;
  return { shown, sort_date, underlying, check, window, open_types };
}
