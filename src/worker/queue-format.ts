/** Display-only labels for the approval queue. Stored records remain unchanged. */

import { businessDaysUntil, type IsoDate } from "../calendar/business-days.js";

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const TIMESTAMP = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC", timeZoneName: "short",
});

const STAGES: Record<string, string> = {
  stn_signed: "Transfer notice signed",
  rofr: "ROFR",
  closing_docs: "Closing documents",
  funding: "Funding",
  closed: "Closed",
};

const REJECT_REASONS: Record<string, string> = {
  wrong_recipient: "Wrong recipient",
  wrong_facts: "Wrong facts",
  not_needed: "Not needed",
  tone: "Tone",
  compliance: "Compliance",
  duplicate: "Duplicate",
  other: "Other",
};

const humanize = (value: string) => value.replace(/[_-]+/g, " ").replace(/\b\w/g, (x) => x.toUpperCase());

export function formatDealId(value: string): string {
  return value.replace(/^deal:/, "");
}

export function formatDraftLabel(body: string): string {
  const name = /^Hello ([^,\n]+),/.exec(body)?.[1]?.trim();
  return name ? `Draft to ${name.split(" ")[0]}` : "Draft follow-up";
}

export function formatFindingLabel(index: number, total: number): string {
  return `Finding ${index + 1} of ${total}`;
}

export function formatDate(value: string): string {
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : DATE.format(date);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A calendar date with its weekday and year, e.g. "Mon 30 Nov 2026", for the synthetic world date. */
export function formatWorldDate(value: string): string {
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Says which day the queue's countdowns are counted from: the run's synthetic as-of date, not the visitor's today. */
export function worldDateNote(asOf: string): string {
  return `Synthetic world date: ${formatWorldDate(asOf)}. Deadlines and countdowns are counted from that day, not from today.`;
}

export function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : TIMESTAMP.format(date).replace(/ (AM|PM) UTC$/, (_, m) => ` ${m.toLowerCase()} UTC`);
}

export function formatRejectReason(value: string): string {
  return REJECT_REASONS[value] ?? humanize(value);
}

export function formatStage(value: string): string {
  return STAGES[value] ?? humanize(value);
}

export function formatEvidenceSource(value: string, message?: { from_name: string; sent_at: string } | undefined): string {
  if (value.startsWith("msg:")) {
    return message ? `Email from ${message.from_name.split(" ")[0]}, ${formatDate(message.sent_at.slice(0, 10))}` : "Email";
  }
  if (value.startsWith("checklist:")) return "Closing checklist";
  if (value.startsWith("policy:")) return `Issuer policy ${value.slice("policy:".length)}`;
  if (value.startsWith("deal:")) return `Deal ${formatDealId(value)}`;
  if (value.startsWith("doc:")) return "Deal document";
  if (value.startsWith("events:")) return "Deal events";
  if (value.startsWith("party:")) return "Deal party record";
  return humanize(value.replace(/^[^:]+:/, ""));
}

export interface DealDeadline {
  kind: "closed" | "rofr_true" | "rofr" | "target_close" | "closing_window";
  date: string | null;
  /**
   * For a date the agent supplied (rofr_true, closing_window): "recomputed" when code recomputed the
   * same date from the record and the policy with nothing left to confirm (deadline-check.ts), else "proposed".
   */
  basis?: "recomputed" | "proposed";
  /** A different date code recomputed for the same clock: the shown date needs confirming, and the queue orders by this one. */
  conflict?: string;
  /** Why the clock may not be running (a lapsed notice, a waiver on file): replaces the countdown. */
  hold?: string;
}

const DEADLINE_PREFIX: Record<Exclude<DealDeadline["kind"], "closed">, string> = {
  rofr_true: "Proposed ROFR deadline",
  rofr: "ROFR ends",
  target_close: "Target close",
  closing_window: "Proposed closing window end",
};

function prefixOf(d: DealDeadline): string {
  if (d.kind === "rofr_true" && d.basis === "recomputed") return "Recomputed ROFR deadline";
  if (d.kind === "closing_window" && d.basis === "recomputed") return "Closing window ends";
  return DEADLINE_PREFIX[d.kind as Exclude<DealDeadline["kind"], "closed">];
}

/** An agent-supplied date not recomputed in code; the compact countdown marks it. */
export const isProposed = (d: DealDeadline | null | undefined) => Boolean(d && (d.kind === "rofr_true" || d.kind === "closing_window") && d.basis !== "recomputed");

/** A real calendar date written YYYY-MM-DD (2026-02-31 is not one). */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * The agent's current corrected ROFR end: the last rofr_true_deadline it recorded (memory replaces a
 * fact by key, so a later value supersedes an earlier one), and only if that fact is marked verified
 * and starts with a real calendar date. An unverified value, or one with no verification flag, never
 * becomes the deal's deadline.
 */
export function proposedRofrEnd(memory: { key?: unknown; value?: unknown; verified?: unknown }[]): string | null {
  const fact = memory.findLast((m) => m.key === "rofr_true_deadline");
  if (!fact || fact.verified !== true) return null;
  const date = /^\d{4}-\d{2}-\d{2}/.exec(String(fact.value ?? ""))?.[0];
  return date && isIsoDate(date) ? date : null;
}

/** Why the queue did not use a recorded corrected ROFR value, or null when it could. */
export function rejectedRofrReason(fact: { value?: unknown; verified?: unknown }): string | null {
  if (fact.verified !== true) return fact.verified === false ? "unverified" : "no verification flag";
  const date = /^\d{4}-\d{2}-\d{2}/.exec(String(fact.value ?? ""))?.[0];
  if (!date) return "no leading date";
  return isIsoDate(date) ? null : "not a real calendar date";
}

/**
 * The date the deal is working toward. A corrected ROFR end the agent recorded in memory
 * (rofr_true_deadline, when it differs from the recorded one; see proposedRofrEnd) wins, labelled
 * proposed unless it equals `recomputed`, the date code recomputed with nothing left to confirm;
 * else the recorded ROFR deadline while the deal is at stn_signed or rofr; else the target close.
 * Closed deals have no deadline.
 */
export function dealDeadline(
  deal: { stage: string; rofr_deadline_recorded?: string | null; target_close_date?: string | null } | undefined,
  memory: { key?: unknown; value?: unknown; verified?: unknown }[] = [],
  recomputed: string | null = null,
): DealDeadline | null {
  if (!deal) return null;
  if (deal.stage === "closed") return { kind: "closed", date: null };
  const corrected = proposedRofrEnd(memory);
  if (corrected && corrected !== deal.rofr_deadline_recorded) return { kind: "rofr_true", date: corrected, basis: corrected === recomputed ? "recomputed" : "proposed" };
  if ((deal.stage === "stn_signed" || deal.stage === "rofr") && deal.rofr_deadline_recorded) return { kind: "rofr", date: deal.rofr_deadline_recorded };
  return deal.target_close_date ? { kind: "target_close", date: deal.target_close_date } : null;
}

/**
 * The verdict's deadline text, counted from the run's as-of date.
 * Only a deal with open findings gets a countdown (and can read overdue); others get the neutral date.
 */
export function deadlinePhrase(deadline: DealDeadline, asOf: IsoDate, open: boolean): string {
  if (deadline.kind === "closed" || !deadline.date) return "Closed";
  const head = `${prefixOf(deadline)} ${formatDate(deadline.date)}`;
  if (deadline.hold) return `${head} (${deadline.hold})`;
  if (deadline.conflict) return `${head} (code recomputes ${formatDate(deadline.conflict)}: confirm)`;
  if (!open) return head;
  if (deadline.date < asOf) return `${head} (overdue)`;
  if (deadline.date === asOf) return `${head} (due today)`;
  return `${head} (${businessDaysLeft(asOf, deadline.date)})`;
}

/**
 * "N business days left", counted as businessDaysUntil does. Zero is kept: a deadline on a weekend
 * or holiday with no business day before it (Fri Dec 4 to Sat Dec 5) has no working day left.
 */
function businessDaysLeft(asOf: IsoDate, date: IsoDate): string {
  const days = businessDaysUntil(asOf, date);
  return `${days} business day${days === 1 ? "" : "s"} left`;
}

/** The worklist row's compact countdown; same rules as deadlinePhrase, without repeating the deadline wording. */
export function deadlineCountdown(deadline: DealDeadline, asOf: IsoDate, open: boolean): string {
  if (deadline.kind === "closed" || !deadline.date) return "Closed";
  const head = `${prefixOf(deadline)} ${formatDate(deadline.date)}`;
  if (deadline.hold) return `${deadline.hold.charAt(0).toUpperCase()}${deadline.hold.slice(1)}`;
  if (deadline.conflict) return deadline.kind === "rofr" ? "Recorded date conflicts: confirm" : "Proposed date conflicts: confirm";
  if (!open) return head;
  const mark = isProposed(deadline) ? " · proposed" : "";
  if (deadline.date < asOf) return deadline.kind === "target_close" ? `${head} · overdue` : `Overdue${mark}`;
  if (deadline.date === asOf) return `Due today${mark}`;
  return `${businessDaysLeft(asOf, deadline.date)}${mark}`;
}

/**
 * Whether the agent's note on a check it closed as "no issue" hands something to a person: a
 * compliance concern it noticed outside the check's codes (D-034's promise of IPO returns to a retail
 * buyer), or a line asking a person or reviewer to review, look or confirm. A reviewer precedent the
 * note cites is not such a request. Display only: the recorded disposition is unchanged.
 */
export function notedForPerson(note: unknown): boolean {
  const text = String(note ?? "");
  return /\bcomplian(?:ce|t)\b/i.test(text)
    || /\bnote for (?:a )?(?:human|person)\b/i.test(text)
    || /\b(?:a person|human|reviewer)\b(?! precedent)[^.;]*\b(?:review|look|confirm)/i.test(text);
}
