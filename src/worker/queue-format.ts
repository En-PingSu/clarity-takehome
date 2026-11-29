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

export function formatDraftId(value: string): string {
  return `Draft ${value}`;
}

export function formatFindingId(value: string): string {
  return `Finding ${value}`;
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
  if (/^(policy\s+)?policy:/.test(value)) return `Issuer policy ${value.replace(/^(policy\s+)?policy:/, "")}`;
  if (value.startsWith("deal:")) return `Deal ${formatDealId(value)}`;
  if (value.startsWith("doc:")) return "Deal document";
  if (value.startsWith("events:")) return "Deal events";
  if (value.startsWith("party:")) return "Deal party record";
  return humanize(value.replace(/^[^:]+:/, ""));
}

/** Weekdays remaining after today, excluding the deadline itself. */
export function businessDaysUntil(deadline: string, now = new Date()): number | null {
  const end = new Date(`${deadline}T12:00:00Z`);
  if (Number.isNaN(end.getTime())) return null;
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12));
  if (end < day) return -1;
  let days = 0;
  while (true) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day >= end) break;
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days++;
  }
  return days;
}
