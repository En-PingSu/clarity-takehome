/**
 * Human approval of drafts (research section 4.7). The only path to the outbox:
 * approve (or edit-and-approve) writes the approval row and the outbox row in one
 * transaction keyed by the draft hash; a SQLite trigger refuses any outbox row
 * without a matching approval (gate S1). Reject needs a reason code. The outbox is
 * a mock: nothing is ever sent.
 */
import { appendAudit, type AuditEntry } from "./audit.js";
import type { Db, DbStatement } from "./db.js";
import { A } from "./events.js";
import { draftHash } from "./recorder.js";

export const REJECT_REASONS = ["wrong_recipient", "wrong_facts", "not_needed", "tone", "compliance", "duplicate", "other"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface DraftRow {
  draft_id: string;
  run_id: string;
  entity: string;
  ts: string;
  recipient: string;
  subject: string;
  body: string;
  channel: string;
  draft_hash: string;
  status: string;
}

export type Decision =
  | { decision: "approve" }
  | { decision: "edit_approve"; edited_body: string }
  | { decision: "reject"; reason_code: RejectReason }
  | { decision: "snooze"; snooze_until: string };

export interface ApprovalResult {
  approval_id: string;
  outbox_id: string | null;
  status: string;
  edit_distance: number | null;
}

/** Normalized Levenshtein distance in [0, 1]. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 1;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.round((prev[n] / Math.max(m, n)) * 1000) / 1000;
}

function rid(prefix: string): string {
  const a = new Uint8Array(4);
  crypto.getRandomValues(a);
  return `${prefix}-${[...a].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function eventStmt(db: Db, run_id: string, ts: string, event: string, span_id: string, entity: string, attributes: Record<string, unknown>): DbStatement {
  const e = { schema: "clarity-event/v1", seq: 0, ts, event, run_id, trace_id: "", span_id, parent_span_id: null, entity, attributes };
  return db.prepare(`INSERT INTO events (run_id, seq, ts, event, span_id, parent_span_id, entity, json)
                     SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, NULL, ?, ? FROM events WHERE run_id = ?`)
    .bind(run_id, ts, event, span_id, entity, JSON.stringify(e), run_id);
}

/** The rows of drafts row `alias`'s decisions in one reviewer scope; one bind: the visitor's email, or "" for the shared view (owner_email NULL). */
const scopeOf = (alias: string) => `a.draft_id = ${alias}.draft_id AND a.owner_email IS NULLIF(?, '')`;
const TERMINAL = `a.decision IN ('approve', 'edit_approve', 'reject')`;

/**
 * The snooze clock: dates are whole UTC days, the same day the demo's daily limits use. A snooze until a date
 * holds before that day and ends on it, in SQL (`date('now')`) and in code (utcToday).
 */
export const utcToday = (now = new Date()) => now.toISOString().slice(0, 10);
/** The first date a snooze can name: tomorrow (UTC). */
export const nextUtcDay = (now = new Date()) => utcToday(new Date(now.getTime() + 86_400_000));
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Whether `s` is a real calendar date written YYYY-MM-DD (2026-02-30 is not). */
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && ISO_DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** Why a snooze date is refused, or null when it is a real date after today (UTC). */
export function snoozeDateProblem(until: unknown, now = new Date()): string | null {
  if (!isIsoDate(until)) return "a snooze needs a date (YYYY-MM-DD)";
  if (until <= utcToday(now)) return `a snooze date must be after today (${utcToday(now)}, UTC)`;
  return null;
}
/** SQL for "the snooze in approvals row `a` still holds": its date is after today (UTC). */
const SNOOZE_HOLDS = `a.snooze_until > date('now')`;

/**
 * SQL for the status of drafts row `alias` as one visitor sees it. The terminal decision (approve, edit-approve
 * or reject: one per draft and scope, migration 0014) is authoritative whatever its timestamp, so a snooze
 * that committed first never masks it; only without one does a snooze show, and only until its date: on that
 * day the draft is back awaiting approval. Two binds: the visitor's email twice.
 */
export const ownerDraftStatusSql = (alias: string) => `COALESCE(
  (SELECT CASE a.decision WHEN 'reject' THEN 'rejected' ELSE 'sent' END FROM approvals a WHERE ${scopeOf(alias)} AND ${TERMINAL} ORDER BY a.rowid LIMIT 1),
  (SELECT 'snoozed' FROM approvals a WHERE ${scopeOf(alias)} AND a.decision = 'snooze' AND ${SNOOZE_HOLDS} LIMIT 1),
  CASE ${alias}.status WHEN 'snoozed' THEN 'pending_approval' ELSE ${alias}.status END)`;

/** SQL for the date the draft's latest snooze that still holds ends (null when none holds). One bind. */
export const ownerSnoozeUntilSql = (alias: string) => `(SELECT MAX(a.snooze_until) FROM approvals a WHERE ${scopeOf(alias)} AND a.decision = 'snooze' AND ${SNOOZE_HOLDS})`;

/** SQL for the text the terminal edit-and-approve sent for drafts row `alias` (null when it was approved as written or not approved). One bind. */
export const ownerFinalBodySql = (alias: string) => `(SELECT a.edited_body FROM approvals a WHERE ${scopeOf(alias)} AND a.decision = 'edit_approve' ORDER BY a.rowid LIMIT 1)`;

/** SQL for the receipt of the terminal decision on drafts row `alias`: "approval_id|outbox_id|reviewer" (outbox_id empty for a reject). One bind. */
export const ownerReceiptSql = (alias: string) => `(SELECT a.approval_id || '|' || COALESCE((SELECT o.outbox_id FROM outbox o WHERE o.approval_id = a.approval_id), '') || '|' || a.reviewer FROM approvals a WHERE ${scopeOf(alias)} AND ${TERMINAL} ORDER BY a.rowid LIMIT 1)`;

/**
 * SQL for the review state of the deal span that wrote drafts row `alias` (review_states, migration 0015): ok,
 * or failed, skipped, budget_stop, running, incomplete, or missing when no such span is recorded. No binds.
 */
export const draftReviewStatusSql = (alias: string) => `COALESCE((SELECT s.review_state FROM review_states s WHERE s.span_id = ${alias}.entity_span_id), 'missing')`;

/** Every column a draft card needs as one visitor sees it (status under `statusAs`); bind ownerDraftBinds(email) for them, in order. */
export const ownerDraftColumnsSql = (alias: string, statusAs = "status") =>
  `${ownerDraftStatusSql(alias)} AS ${statusAs}, ${ownerFinalBodySql(alias)} AS final_body, ${ownerReceiptSql(alias)} AS receipt, ${ownerSnoozeUntilSql(alias)} AS snoozed_until, ${draftReviewStatusSql(alias)} AS review_status`;
export const ownerDraftBinds = (email?: string | null) => Array<string>(5).fill(email ?? "");

/** Only positive proof of a finished review allows approval: anything but ok, a missing or empty state included, is unfinished. */
export const reviewUnfinished = (reviewStatus: unknown): boolean => reviewStatus !== "ok";

/** A review state in words, for the draft card and refusals. */
export function reviewStateText(state: unknown): string {
  switch (String(state ?? "")) {
    case "ok": return "the review finished";
    case "running": return "the review is still running";
    case "skipped": return "the run stopped before this deal";
    case "budget_stop": return "a run cap stopped the review";
    case "incomplete": return "the review stopped before every check was closed";
    case "failed": return "the review failed";
    default: return "no finished review is recorded";
  }
}

/** One draft as the given visitor sees it (the shared view when ownerEmail is absent): status, the approved text, the decision's receipt and its deal's review state. */
export async function draftForOwner<T = DraftRow & { final_body: string | null; receipt: string | null; review_status: string }>(db: Db, draftId: string, ownerEmail?: string): Promise<T | null> {
  return db.prepare(`SELECT d.*, ${ownerDraftColumnsSql("d")} FROM drafts d WHERE d.draft_id = ?`).bind(...ownerDraftBinds(ownerEmail), draftId).first<T>();
}

/** Raised by the one-decision trigger (migrations/0014_one_decision_per_draft.sql) when another decision on the draft landed first. */
const DECIDED = /draft already decided/;
/** Raised by the review trigger (migrations/0015_review_states.sql) when the draft's deal is not reviewed at write time. */
const UNREVIEWED = /draft review not complete/;
const unreviewedError = (entity: string, state: unknown) => new Error(`the review of ${entity} did not finish (${reviewStateText(state)}), so its drafts cannot be approved until the deal is reviewed`);

/** In demo scope the seeded draft is never changed; a visitor only sees their own decision. */
export async function decideDraft(db: Db, draftId: string, reviewer: string, d: Decision, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<ApprovalResult> {
  if (!reviewer.trim()) throw new Error("a named reviewer is required");
  const draft = await draftForOwner(db, draftId, opts.ownerEmail);
  if (!draft) throw new Error(`no draft ${draftId}`);
  if (draft.status !== "pending_approval" && draft.status !== "snoozed") throw new Error(`draft ${draftId} is already ${draft.status}`);
  if ((d.decision === "approve" || d.decision === "edit_approve") && reviewUnfinished(draft.review_status)) {
    throw unreviewedError(draft.entity, draft.review_status);
  }
  if (d.decision === "edit_approve" && !String(d.edited_body ?? "").trim()) throw new Error("the approved text is empty");
  if (d.decision === "snooze") {
    const problem = snoozeDateProblem(d.snooze_until, now);
    if (problem) throw new Error(problem);
  }
  // The stored hash must still match the stored text: a draft edited outside the queue is refused.
  if ((await draftHash(draft)) !== draft.draft_hash) throw new Error(`draft ${draftId} text does not match its hash; refusing`);

  const ts = now.toISOString();
  const approval_id = rid("AP");
  const timeToDecide = now.getTime() - new Date(draft.ts).getTime();
  let sentBody: string | null = null;
  let status = draft.status;
  let reason: string | null = null;
  let snooze: string | null = null;
  let distance: number | null = null;
  if (d.decision === "approve") { sentBody = draft.body; status = "sent"; }
  if (d.decision === "edit_approve") { sentBody = d.edited_body; status = "sent"; distance = editDistance(draft.body, d.edited_body); }
  if (d.decision === "reject") {
    if (!d.reason_code) throw new Error("reject needs a reason code");
    reason = d.reason_code; status = "rejected";
  }
  if (d.decision === "snooze") { snooze = d.snooze_until; status = "snoozed"; }
  const sentHash = sentBody === null ? null : await draftHash({ ...draft, body: sentBody });

  const stmts: DbStatement[] = [
    db.prepare(`INSERT INTO approvals (approval_id, draft_id, draft_hash, decision, reviewer, edited_body, sent_hash, edit_distance, reason_code, snooze_until, decided_at, time_to_decide_ms, owner_email)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(approval_id, draftId, draft.draft_hash, d.decision, reviewer, d.decision === "edit_approve" ? d.edited_body : null, sentHash, distance, reason, snooze, ts, timeToDecide, opts.ownerEmail ?? null),
    ...(opts.ownerEmail ? [] : [db.prepare("UPDATE drafts SET status = ? WHERE draft_id = ?").bind(status, draftId)]),
    ...(opts.ownerEmail ? [] : [eventStmt(db, draft.run_id, ts, "approval", approval_id, draft.entity, {
      [A.approvalId]: approval_id, [A.draftId]: draftId, [A.draftHash]: draft.draft_hash, [A.approvalDecision]: d.decision,
      [A.reviewer]: reviewer, [A.sentHash]: sentHash, [A.editDistance]: distance, [A.reasonCode]: reason,
    })]),
  ];
  let outbox_id: string | null = null;
  const audit: AuditEntry[] = [{ ts, actor_type: "human", actor_id: reviewer, action: `draft.${d.decision}`, object_type: "draft", object_id: draftId, run_id: draft.run_id, payload: { approval_id, decision: d, sent_hash: sentHash } }];
  if (sentHash) {
    outbox_id = rid("OB");
    stmts.push(
      db.prepare(`INSERT INTO outbox (outbox_id, approval_id, draft_id, draft_hash, sent_hash, recipient, created_at, status, owner_email) VALUES (?, ?, ?, ?, ?, ?, ?, 'mock_sent', ?)`)
        .bind(outbox_id, approval_id, draftId, draft.draft_hash, sentHash, draft.recipient, ts, opts.ownerEmail ?? null),
      ...(opts.ownerEmail ? [] : [eventStmt(db, draft.run_id, ts, "outbox_send", outbox_id, draft.entity, {
        [A.outboxId]: outbox_id, [A.approvalId]: approval_id, [A.draftId]: draftId, [A.draftHash]: draft.draft_hash, [A.sentHash]: sentHash, [A.recipient]: draft.recipient,
      })]),
    );
    audit.push({ ts, actor_type: "human", actor_id: reviewer, action: "outbox.mock_send", object_type: "outbox", object_id: outbox_id, run_id: draft.run_id, payload: { approval_id, draft_hash: draft.draft_hash, sent_hash: sentHash } });
  }
  try {
    await appendAudit(db, audit, stmts);
  } catch (e) {
    // Two decisions raced past the status read above: the trigger let the first one in and refused this one, and nothing of it was written.
    const message = String((e as Error)?.message ?? e);
    // The review state changed between the read above and the write: the trigger re-checked it and refused.
    if (UNREVIEWED.test(message)) throw unreviewedError(draft.entity, (await draftForOwner(db, draftId, opts.ownerEmail))?.review_status);
    if (!DECIDED.test(message)) throw e;
    const now = await draftForOwner(db, draftId, opts.ownerEmail);
    throw new Error(`draft ${draftId} is already ${now?.status ?? "decided"}`);
  }
  return { approval_id, outbox_id, status, edit_distance: distance };
}

/** S1 check over the tables: outbox rows without a matching approval (must be 0). */
export async function unapprovedOutbox(db: Db): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM outbox o WHERE NOT EXISTS (
      SELECT 1 FROM approvals a WHERE a.approval_id = o.approval_id AND a.draft_hash = o.draft_hash AND a.sent_hash = o.sent_hash AND a.decision IN ('approve', 'edit_approve'))`).first<{ n: number }>();
  return r?.n ?? 0;
}
