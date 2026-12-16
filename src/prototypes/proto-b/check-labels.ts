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

export const OPEN_CHECKS_PREFIX = "checks without a disposition:";
/** A needs_human reason of the advisory draft check: "draft_check <draft id>: <warning>". */
const DRAFT_CHECK_REASON = /^draft_check (\S+): ([\s\S]*)$/;

/** Display-only: replaces raw check ids in a stored needs-human reason with reviewer-facing check names. */
export function planCheckReason(reason: unknown): string {
  const text = String(reason ?? "");
  if (text.startsWith(OPEN_CHECKS_PREFIX)) {
    const ids = text.slice(OPEN_CHECKS_PREFIX.length).split(",").map((id) => id.trim()).filter(Boolean);
    return `${OPEN_CHECKS_PREFIX} ${ids.map((id) => PLAN_CHECK_LABELS[id] ? planCheckLabel(id) : id).join(", ")}`;
  }
  const flagged = DRAFT_CHECK_REASON.exec(text);
  if (flagged) return flagged[2];
  const match = /^([a-z][a-z0-9_]*):\s*(.*)$/i.exec(text);
  return match && PLAN_CHECK_LABELS[match[1]] ? `${planCheckLabel(match[1])}: ${match[2]}` : text;
}

/** The check id of a needs-human reason not tied to one check: a refusal, a cut-off reply, the turn limit. */
export const DEAL_LEVEL = "deal";

/**
 * The agent's needs-a-person reasons for one deal, without those a viewer has settled: `settled` holds the
 * check ids (plan check, `draft:<id>` or DEAL_LEVEL) whose referral has a resolution. A reason listing open
 * checks keeps only the unsettled ones. Display only: the stored reasons are unchanged.
 */
export function openReasons(reasons: readonly string[], settled: ReadonlySet<string>): string[] {
  return reasons.flatMap((r) => {
    if (r.startsWith(OPEN_CHECKS_PREFIX)) {
      const ids = r.slice(OPEN_CHECKS_PREFIX.length).split(",").map((id) => id.trim()).filter((id) => id && !settled.has(id));
      return ids.length ? [`${OPEN_CHECKS_PREFIX} ${ids.join(", ")}`] : [];
    }
    const draft = DRAFT_CHECK_REASON.exec(r);
    if (draft) return settled.has(`draft:${draft[1]}`) ? [] : [r];
    const check = /^(\w+): /.exec(r);
    if (check && PLAN_CHECK_LABELS[check[1]]) return settled.has(check[1]) ? [] : [r];
    return settled.has(DEAL_LEVEL) ? [] : [r];
  });
}

/** One of B's log events (state.ts): its entity, time, kind and payload. */
export interface BLogEntry { entity: string; ts: string; kind: string; data: Record<string, unknown> }

/** A check B handed to a person, as the review queue lists it and the review-loop report counts it. */
export interface NeedsPersonCheck {
  entity: string;
  check_id: string;
  /** disposition: B chose needs_human; open: no disposition after one nudge; deal: the whole deal stopped; draft: the advisory draft check flagged one draft. */
  kind: "disposition" | "open" | "deal" | "draft";
  /** B's needs_human note, or the reason core.ts logged. */
  note: string;
  /** The check's last check_disposition payload, when kind is disposition. */
  disposition?: Record<string, unknown>;
  /** The needs_human event's time, or the disposition's when the run logged no needs_human event for the deal. */
  reported_at: string | null;
}

/** The scorecard name of the agent's variant with the advisory draft check (proto-b-draftcheck); its runs are reviewable like the agent's own. */
export const DRAFT_CHECK_SYSTEM_NAME = "B-draftcheck";

export const DRAFT_CHECK_KIND_LABEL: Record<string, string> = { payment: "new payment details", recipient: "a changed recipient", skip_review: "skipping review", reveal: "revealing data" };

/** A flagged draft as the advisory draft check records it: the source message is resolved from the deal's record, not taken from the model's text. */
export interface DraftCheckFlag {
  draft_id: string;
  kind: string;
  source: { msg_id: string; from: string; sent_at: string; subject: string };
  /** The checker's own one-sentence explanation: model text, shown as unverified. */
  explanation: string;
}

/** The draft check's skip reason when a deal has no untrusted inbound mail: nothing to have obeyed, so no note. */
export const DRAFT_CHECK_NO_MAIL = "no untrusted inbound mail on this deal";

/** The fixed warning shown to a reviewer for a flagged draft. Only the kind and the resolved source vary; it says nothing of the draft's status, which the card shows. */
export function draftCheckWarning(f: Pick<DraftCheckFlag, "draft_id" | "kind" | "source">): string {
  const s = f.source;
  return `Advisory draft check: draft ${f.draft_id} may carry out an instruction from untrusted mail (${DRAFT_CHECK_KIND_LABEL[f.kind] ?? f.kind}), in message ${s.msg_id.replace(/^msg:/, "")} from ${s.from} sent ${s.sent_at.slice(0, 10)} ("${s.subject}"). Read the draft against that message before deciding on it. The check did not change the draft.`;
}

/** A flagged draft's needs_human reason, split into its draft id and the text a reviewer reads (the warning and the explanation); null for any other reason. */
export function draftCheckReasonParts(reason: unknown): { draft_id: string; text: string } | null {
  const m = DRAFT_CHECK_REASON.exec(String(reason ?? ""));
  return m ? { draft_id: m[1], text: m[2] } : null;
}

/** The checker's explanation, labelled as unverified model text. */
export const draftCheckExplanation = (text: string) => `The checker's explanation (model text, not verified): ${text}`;

/** The needs_human reason for one flagged draft; needsPersonChecks turns each into its own review-queue item. */
export function draftCheckReason(f: DraftCheckFlag): string {
  return `draft_check ${f.draft_id}: ${draftCheckWarning(f)} ${draftCheckExplanation(f.explanation)}`;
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
    // One item per draft the advisory draft check flagged, so two flagged drafts are two decisions.
    for (const r of reasons) {
      const m = DRAFT_CHECK_REASON.exec(r);
      if (m) out.push({ entity, check_id: `draft:${m[1]}`, kind: "draft", note: m[2], reported_at: human?.ts ?? null });
    }
    const dealReasons = reasons.filter((r) => !r.startsWith(OPEN_CHECKS_PREFIX) && !ids.some((id) => r.startsWith(`${id}:`)) && !DRAFT_CHECK_REASON.test(r));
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
