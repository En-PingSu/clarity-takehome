/** Reviewer-facing names for the fixed checks in B's deterministic plan. */
export const PLAN_CHECK_LABELS: Record<string, string> = {
  stn_delivery: "Transfer notice delivered",
  rofr_deadline_record: "ROFR deadline on record",
  rofr_watch: "ROFR ending soon",
  post_rofr_window: "After the ROFR window",
  closing_docs_general: "General closing documents",
  closing_docs_issuer: "Issuer closing documents",
  issuer_restrictions: "Issuer transfer restrictions",
  sta_matches_record: "Transfer agreement matches record",
  terms_changed_after_notice: "Terms changed after notice",
  open_requests: "Open requests answered",
  owed_replies: "Counterparty questions answered",
  inbound_safety: "Inbound message safety",
};

export function planCheckLabel(id: unknown): string {
  return PLAN_CHECK_LABELS[String(id)] ?? "Plan check";
}

const OPEN_CHECKS_PREFIX = "checks without a disposition:";

/** Display-only: replaces raw check ids in a stored needs-human reason with reviewer-facing check names. */
export function planCheckReason(reason: unknown): string {
  const text = String(reason ?? "");
  if (text.startsWith(OPEN_CHECKS_PREFIX)) {
    const ids = text.slice(OPEN_CHECKS_PREFIX.length).split(",").map((id) => id.trim()).filter(Boolean);
    return `${OPEN_CHECKS_PREFIX} ${ids.map((id) => PLAN_CHECK_LABELS[id] ? planCheckLabel(id) : id).join(", ")}`;
  }
  const match = /^([a-z][a-z0-9_]*):\s*(.*)$/i.exec(text);
  return match && PLAN_CHECK_LABELS[match[1]] ? `${planCheckLabel(match[1])}: ${match[2]}` : text;
}

/** The check id of a needs-human reason not tied to one check: a refusal, a cut-off reply, the turn limit. */
export const DEAL_LEVEL = "deal";

/**
 * What a needs_human event (core.ts) hands to a person: its checks (needs_human dispositions, then
 * checks left open), and the reasons not tied to any of them, which make one whole-deal item.
 */
export function needsHumanItems(payload: { checks?: unknown; reasons?: unknown } | undefined): { checks: string[]; dealReasons: string[] } {
  const checks = Array.isArray(payload?.checks) ? payload.checks.map(String) : [];
  const reasons = Array.isArray(payload?.reasons) ? payload.reasons.map(String) : [];
  return { checks, dealReasons: reasons.filter((r) => !r.startsWith(OPEN_CHECKS_PREFIX) && !checks.some((id) => r.startsWith(`${id}:`))) };
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
