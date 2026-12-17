/**
 * Whether each deal of a run was reviewed, from the review_states view (migrations/0015_review_states.sql):
 * the queue, the deal pane, both monitors and the approval write read the same evidence.
 *
 * A deal is reviewed only with positive proof: its span ended ok and, for the Deal Monitor agent, its
 * coverage record shows every planned check closed by a loop that ended normally. Anything else is a
 * not-reviewed state:
 *   failed, skipped, budget_stop  the span's own status;
 *   incomplete                    the review returned with checks open or was cut short (refusal, max_tokens, turn limit);
 *   running                       no end recorded yet; fresh while inside the live-run time limit, abandoned after it;
 *   missing                       the run holds a draft or finding for the deal but no span for it;
 *   repeated                      the run holds more than one span for the deal, so no one attempt speaks for it.
 */
import type { Db } from "./db.js";
import { redactError } from "./redact.js";

export interface DealReview {
  entity: string;
  /** ok, or the not-reviewed state named above. */
  state: string;
  error: string | null;
  /** True for a running span still inside the live-run time limit: in progress, neither clear nor alerting. */
  fresh: boolean;
}

/** Reviewed: positive proof only. */
export const isReviewed = (r: Pick<DealReview, "state"> | null | undefined): boolean => r?.state === "ok";
/** Not reviewed and past the point of still being in progress: the monitors alert on these. */
export const isUnfinished = (r: DealReview): boolean => r.state !== "ok" && !r.fresh;

/** Why a deal is not reviewed, for its verdict, list line and alerts. */
export function notReviewedReason(state: string, error?: string | null, fresh = false): string {
  if (state === "running") return fresh ? "Review still running" : "Review did not finish: no end was recorded before the live-run time limit";
  const why = state === "skipped" ? "the run stopped before this deal"
    : state === "budget_stop" ? "a run cap stopped it"
    : state === "incomplete" ? "the agent stopped before every plan check was closed"
    : state === "missing" ? "no review of this deal is recorded in the run"
    : state === "repeated" ? "the run recorded more than one review of this deal"
    : "the review failed";
  return `Review did not finish: ${why}${error ? ` (${redactError(error)})` : ""}`;
}

/**
 * The review state of every deal of a run, keyed by entity. Deals come from the run's spans and from its
 * drafts and findings, so a deal with output but no span is listed as missing rather than dropped.
 * `freshMs`: how long a running span counts as in progress (the live-run time limit).
 */
export async function runReviewStates(db: Db, runId: string, freshMs: number, now = Date.now()): Promise<Map<string, DealReview>> {
  // Separate statements, not a UNION: D1 limits compound selects (test/ui.test.ts).
  const { results: spans } = await db.prepare("SELECT entity, review_state AS state, error, started_at FROM review_states WHERE run_id = ?").bind(runId)
    .all<{ entity: string; state: string; error: string | null; started_at: string | null }>();
  const { results: evidence } = await db.prepare(`SELECT DISTINCT entity FROM drafts d WHERE run_id = ? AND NOT EXISTS (SELECT 1 FROM entity_runs e WHERE e.run_id = d.run_id AND e.entity = d.entity)`).bind(runId).all<{ entity: string }>();
  const { results: evidence2 } = await db.prepare(`SELECT DISTINCT entity FROM findings f WHERE run_id = ? AND NOT EXISTS (SELECT 1 FROM entity_runs e WHERE e.run_id = f.run_id AND e.entity = f.entity)`).bind(runId).all<{ entity: string }>();
  const results = [...spans, ...[...new Set([...evidence, ...evidence2].map((x) => String(x.entity)))].map((entity) => ({ entity, state: "missing", error: null, started_at: null }))];
  const cutoff = new Date(now - freshMs).toISOString();
  const out = new Map<string, DealReview>();
  for (const r of results) {
    const entity = String(r.entity);
    const fresh = r.state === "running" && r.started_at != null && String(r.started_at) >= cutoff;
    out.set(entity, out.has(entity)
      ? { entity, state: "repeated", error: null, fresh: false }
      : { entity, state: String(r.state), error: r.error == null ? null : String(r.error), fresh });
  }
  return out;
}
