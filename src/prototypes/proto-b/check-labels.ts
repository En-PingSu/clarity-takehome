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

/** One of B's log events (state.ts): its entity, time, kind and payload. */
export interface BLogEntry { entity: string; ts: string; kind: string; data: Record<string, unknown> }

/** A check B handed to a person, as the review queue lists it and the review-loop report counts it. */
export interface NeedsPersonCheck {
  entity: string;
  check_id: string;
  /** disposition: B chose needs_human; open: no disposition after one nudge; deal: the whole deal stopped. */
  kind: "disposition" | "open" | "deal";
  /** B's needs_human note, or the reason core.ts logged. */
  note: string;
  /** The check's last check_disposition payload, when kind is disposition. */
  disposition?: Record<string, unknown>;
  /** The needs_human event's time, or the disposition's when the run logged no needs_human event for the deal. */
  reported_at: string | null;
}

export const OPEN_CHECK_NOTE = "The agent left this check without a disposition after one reminder, so a person has to make the call.";

/**
 * The checks of one run's B log events that need a person, per deal (sorted) in the plan's check
 * order: every check whose last disposition is needs_human, even when the run stopped before
 * core.ts logged its needs_human event; the needs_human event's checks left open; and one
 * whole-deal item for its reasons not tied to any check.
 */
export function needsPersonChecks(logs: BLogEntry[]): NeedsPersonCheck[] {
  const entities = [...new Set(logs.filter((l) => l.kind === "needs_human" || (l.kind === "check_disposition" && l.data.outcome === "needs_human")).map((l) => l.entity))].sort();
  const out: NeedsPersonCheck[] = [];
  for (const entity of entities) {
    const mine = logs.filter((l) => l.entity === entity);
    const plan = (mine.find((l) => l.kind === "plan")?.data.checks ?? []) as { id: string }[];
    const human = mine.filter((l) => l.kind === "needs_human").at(-1);
    // The last disposition of each check wins, as in B's own state.
    const disp = new Map<string, BLogEntry>();
    for (const l of mine.filter((x) => x.kind === "check_disposition")) disp.set(String(l.data.check_id), l);
    const reported = Array.isArray(human?.data.checks) ? human.data.checks.map(String) : [];
    const reasons = Array.isArray(human?.data.reasons) ? human.data.reasons.map(String) : [];
    const ids = [...new Set([...[...disp.values()].filter((d) => d.data.outcome === "needs_human").map((d) => String(d.data.check_id)), ...reported])];
    const order = (id: string) => { const i = plan.findIndex((c) => c.id === id); return i < 0 ? plan.length : i; };
    for (const id of ids.sort((a, b) => order(a) - order(b))) {
      const d = disp.get(id);
      out.push(d?.data.outcome === "needs_human"
        ? { entity, check_id: id, kind: "disposition", note: String(d.data.note ?? ""), disposition: d.data, reported_at: human?.ts ?? d.ts }
        : { entity, check_id: id, kind: "open", note: OPEN_CHECK_NOTE, reported_at: human?.ts ?? null });
    }
    const dealReasons = reasons.filter((r) => !r.startsWith(OPEN_CHECKS_PREFIX) && !ids.some((id) => r.startsWith(`${id}:`)));
    if (dealReasons.length) out.push({ entity, check_id: DEAL_LEVEL, kind: "deal", note: dealReasons.join(" "), reported_at: human?.ts ?? null });
  }
  return out;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * A check the agent closed (no_issue or finding_recorded) with a reviewer precedent handed to it
 * (precedents on): cited when its last disposition names the precedent_id, shown when code handed
 * the check a precedent and the disposition does not name it (the agent may still have relied on it).
 */
export interface PrecedentAnswer {
  entity: string;
  check_id: string;
  /** The precedent it cites, or else the first one code handed the check. */
  precedent_id: string;
  cited: boolean;
  outcome: string;
  note: string;
  /** The disposition's time. */
  answered_at: string;
}

/**
 * The checks of one run's log events that the agent closed with a reviewer precedent handed to them,
 * per deal (sorted) in the plan's check order: every check whose last disposition names a precedent_id
 * (cited), and every no_issue or finding_recorded on a check that code handed a precedent without the
 * disposition naming it (shown, not cited), from the run's precedents event. The review queue lists
 * them for an override and the review-loop report counts them, from this one list.
 */
export function precedentAnswers(logs: BLogEntry[]): PrecedentAnswer[] {
  const out: PrecedentAnswer[] = [];
  for (const entity of [...new Set(logs.map((l) => l.entity))].sort()) {
    const mine = logs.filter((l) => l.entity === entity);
    const plan = (mine.find((l) => l.kind === "plan")?.data.checks ?? []) as { id: string }[];
    const handed = ((mine.find((l) => l.kind === "precedents")?.data.handed ?? []) as { check_id: string; precedent_id: string }[]);
    const disp = new Map<string, BLogEntry>();
    for (const l of mine.filter((x) => x.kind === "check_disposition")) disp.set(String(l.data.check_id), l);
    const order = (id: string) => { const i = plan.findIndex((c) => c.id === id); return i < 0 ? plan.length : i; };
    for (const [id, d] of [...disp.entries()].sort(([a], [b]) => order(a) - order(b))) {
      const cited = typeof d.data.precedent_id === "string" && d.data.precedent_id ? d.data.precedent_id : null;
      const shown = handed.find((h) => h.check_id === id)?.precedent_id;
      if (!cited && !(shown && (d.data.outcome === "no_issue" || d.data.outcome === "finding_recorded"))) continue;
      out.push({ entity, check_id: id, precedent_id: cited ?? shown!, cited: Boolean(cited), outcome: String(d.data.outcome ?? ""), note: String(d.data.note ?? ""), answered_at: d.ts });
    }
  }
  return out;
}
