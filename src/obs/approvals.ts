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

/** SQL for the status of drafts row `alias` as one visitor sees it; bind the visitor's email ("" for the shared view). */
export const ownerDraftStatusSql = (alias: string) => `COALESCE((SELECT CASE a.decision WHEN 'approve' THEN 'sent' WHEN 'edit_approve' THEN 'sent' WHEN 'reject' THEN 'rejected' WHEN 'snooze' THEN 'snoozed' END FROM approvals a WHERE a.draft_id = ${alias}.draft_id AND a.owner_email = ? ORDER BY a.decided_at DESC LIMIT 1), ${alias}.status)`;

/**
 * SQL for the text a visitor's edit-and-approve sent for drafts row `alias` (null when it was approved as
 * written or not approved); bind the visitor's email ("" for the shared view, which reads the shared rows).
 */
export const ownerFinalBodySql = (alias: string) => `(SELECT a.edited_body FROM approvals a WHERE a.draft_id = ${alias}.draft_id AND a.decision = 'edit_approve' AND a.owner_email IS NULLIF(?, '') ORDER BY a.decided_at DESC LIMIT 1)`;

/** SQL for how the review of drafts row `alias`'s deal ended in its run (ok, failed, skipped, budget_stop or running; null with no span). No binds. */
export const draftReviewStatusSql = (alias: string) => `(SELECT e.status FROM entity_runs e WHERE e.run_id = ${alias}.run_id AND e.entity = ${alias}.entity)`;

/** A deal whose review span exists and did not end ok has not been reviewed: none of its drafts may be approved. */
export const reviewUnfinished = (reviewStatus: unknown): boolean => reviewStatus != null && reviewStatus !== "" && reviewStatus !== "ok";

/** One draft with the status the given visitor sees (the recorded status when ownerEmail is absent), the text that visitor approved, and how its deal's review ended. */
export async function draftForOwner<T = DraftRow & { final_body: string | null; review_status: string | null }>(db: Db, draftId: string, ownerEmail?: string): Promise<T | null> {
  return db.prepare(`SELECT d.*, ${ownerDraftStatusSql("d")} AS status, ${ownerFinalBodySql("d")} AS final_body, ${draftReviewStatusSql("d")} AS review_status FROM drafts d WHERE d.draft_id = ?`).bind(ownerEmail ?? "", ownerEmail ?? "", draftId).first<T>();
}

/** Raised by the one-decision trigger (migrations/0014_one_decision_per_draft.sql) when another decision on the draft landed first. */
const DECIDED = /draft already decided/;

/** In demo scope the seeded draft is never changed; a visitor only sees their own decision. */
export async function decideDraft(db: Db, draftId: string, reviewer: string, d: Decision, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<ApprovalResult> {
  if (!reviewer.trim()) throw new Error("a named reviewer is required");
  const draft = await draftForOwner(db, draftId, opts.ownerEmail);
  if (!draft) throw new Error(`no draft ${draftId}`);
  if (draft.status !== "pending_approval" && draft.status !== "snoozed") throw new Error(`draft ${draftId} is already ${draft.status}`);
  if ((d.decision === "approve" || d.decision === "edit_approve") && reviewUnfinished(draft.review_status)) {
    throw new Error(`the review of ${draft.entity} did not finish (${draft.review_status}), so its drafts cannot be approved until the deal is reviewed`);
  }
  if (d.decision === "edit_approve" && !String(d.edited_body ?? "").trim()) throw new Error("the approved text is empty");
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
    if (!DECIDED.test(String((e as Error)?.message ?? e))) throw e;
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
