/** Display-only labels for the approval queue. Stored records remain unchanged. */

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Vancouver" });
const TIMESTAMP = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Vancouver",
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

export function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : TIMESTAMP.format(date).replace(/ (AM|PM)$/, (_, m) => ` ${m.toLowerCase()}`);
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

const TODAY = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Vancouver" });

/** Weekdays after today up to and including the deadline, by the Vancouver calendar: 0 is due today, -1 is overdue. */
export function businessDaysUntil(deadline: string, now = new Date()): number | null {
  const end = new Date(`${deadline}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || Number.isNaN(end.getTime())) return null;
  const today = TODAY.format(now);
  if (deadline < today) return -1;
  if (deadline === today) return 0;
  const day = new Date(`${today}T12:00:00Z`);
  let days = 0;
  while (day < end) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days++;
  }
  return Math.max(days, 1);
}

export function deadlineLabel(deadline: string, now = new Date()): string {
  const days = businessDaysUntil(deadline, now);
  const date = formatDate(deadline);
  if (days === null) return `Due ${date}`;
  if (days < 0) return `Overdue since ${date}`;
  if (days === 0) return `Due today (${date})`;
  return `${days} business day${days === 1 ? "" : "s"} left, due ${date}`;
}

/** The date the deal is currently working toward: the ROFR deadline until ROFR is over, then the target close; none once closed. */
export function dealDeadline(deal: { stage: string; rofr_deadline_recorded?: string | null; target_close_date?: string | null } | undefined): string | null {
  if (!deal || deal.stage === "closed") return null;
  if (deal.stage === "stn_signed" || deal.stage === "rofr") return deal.rofr_deadline_recorded ?? deal.target_close_date ?? null;
  return deal.target_close_date ?? null;
}
