/**
 * A person's open work on the selected deal of the approval queue (migrations/0016_deal_work.sql): who owns
 * it, the next action, a due date, and a snooze that takes the deal off the work list until its date.
 *
 * It is kept apart from the agent's output. The verdict, findings, drafts and plan checks are what the
 * agent recorded; this is what a person decided to do about them. The agent never reads it, and saving it
 * changes no finding, draft or score. Each save appends a row and writes an audit entry; the latest row per
 * run, deal and reviewer scope is the current state. A demo visitor's rows are theirs only.
 *
 * The clock is the UTC day (approvals.ts, utcToday), as for draft snoozes and the demo's daily limits: a
 * deal snoozed until a date is off the work list before that day and back on it from that day.
 */
import { appendAudit } from "../obs/audit.js";
import type { Db } from "../obs/db.js";
import { isIsoDate, nextUtcDay, snoozeDateProblem, utcToday } from "../obs/approvals.js";
import { REVIEWABLE_B_RUN_SQL } from "../obs/review-loop.js";
import { esc } from "../scorer/html.js";
import { pill, type ReviewerUi } from "./ui.js";

export const WORK_LIMITS = { assignee: 120, next_action: 500 } as const;

export interface DealWork {
  work_id: string;
  run_id: string;
  entity: string;
  assignee: string;
  next_action: string;
  due_date: string | null;
  snooze_until: string | null;
  recorded_by: string;
  recorded_at: string;
}

export interface DealWorkInput { assignee?: string; next_action?: string; due_date?: string; snooze_until?: string }

/** Where a deal stands on the person's work list today: snoozed (off the list until a date), back (its snooze ended) or open. */
export type WorkState = { kind: "snoozed"; until: string } | { kind: "back"; until: string } | { kind: "open" };

export function workState(w: Pick<DealWork, "snooze_until"> | null | undefined, today = utcToday()): WorkState {
  if (!w?.snooze_until) return { kind: "open" };
  return w.snooze_until > today ? { kind: "snoozed", until: w.snooze_until } : { kind: "back", until: w.snooze_until };
}

/** The latest work row of every deal of a run, in one reviewer scope (a visitor's email, or none for the shared view). */
export async function dealWorkFor(db: Db, runId: string, email?: string | null): Promise<Map<string, DealWork>> {
  const { results } = await db.prepare(`SELECT w.* FROM deal_work w WHERE w.run_id = ? AND w.owner_email IS NULLIF(?, '')
      AND w.seq = (SELECT MAX(x.seq) FROM deal_work x WHERE x.run_id = w.run_id AND x.entity = w.entity AND x.owner_email IS w.owner_email)`)
    .bind(runId, email ?? "").all<DealWork>();
  return new Map(results.map((r) => [String(r.entity), r]));
}

const oneLine = (label: string, v: string, max: number): string | null => {
  if (v.length > max) return `${label}: at most ${max} characters`;
  if (/[\r\n]/.test(v)) return `${label}: one line`;
  return null;
};

/** Why an input is refused (every problem), or an empty list. */
export function dealWorkProblems(i: DealWorkInput, now = new Date()): string[] {
  const errs: string[] = [];
  const assignee = (i.assignee ?? "").trim();
  const next = (i.next_action ?? "").trim();
  for (const p of [oneLine("owner", assignee, WORK_LIMITS.assignee), oneLine("next action", next, WORK_LIMITS.next_action)]) if (p) errs.push(p);
  if (i.due_date && !isIsoDate(i.due_date)) errs.push("due date: a date (YYYY-MM-DD)");
  if (i.snooze_until) {
    const p = snoozeDateProblem(i.snooze_until, now);
    if (p) errs.push(p);
  }
  return errs;
}

/** Records the person's work on one deal of a run the queue shows. Returns the new row's id. */
export async function saveDealWork(db: Db, item: { run_id: string; entity: string }, input: DealWorkInput, reviewer: string, now = new Date(), opts: { ownerEmail?: string } = {}): Promise<string> {
  if (!reviewer.trim()) throw new Error("a named reviewer is required");
  const problems = dealWorkProblems(input, now);
  if (problems.length) throw new Error(problems.join("; "));
  if (!(await db.prepare(`SELECT 1 AS ok FROM runs r WHERE r.run_id = ? AND ${REVIEWABLE_B_RUN_SQL}`).bind(item.run_id).first())) throw new Error(`run ${item.run_id} is not a run the approval queue shows`);
  const known = await db.prepare(`SELECT (EXISTS (SELECT 1 FROM entity_runs WHERE run_id = ? AND entity = ?) OR EXISTS (SELECT 1 FROM findings WHERE run_id = ? AND entity = ?)) AS ok`).bind(item.run_id, item.entity, item.run_id, item.entity).first<{ ok: number }>();
  if (!known?.ok) throw new Error(`no deal ${item.entity} in run ${item.run_id}`);
  const id = `WK-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ts = now.toISOString();
  const row = { assignee: (input.assignee ?? "").trim(), next_action: (input.next_action ?? "").trim(), due_date: input.due_date || null, snooze_until: input.snooze_until || null };
  await appendAudit(db, [{
    ts, actor_type: "human", actor_id: reviewer.trim(), action: "deal_work.save", object_type: "deal_work", object_id: id, run_id: item.run_id,
    payload: { work_id: id, entity: item.entity, ...row },
  }], [db.prepare(`INSERT INTO deal_work (work_id, run_id, entity, assignee, next_action, due_date, snooze_until, recorded_by, recorded_at, owner_email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, item.run_id, item.entity, row.assignee, row.next_action, row.due_date, row.snooze_until, reviewer.trim(), ts, opts.ownerEmail ?? null)]);
  return id;
}

/** The queue line's short summary of the person's work on a deal ("" when none is recorded). */
export function workSummary(w: DealWork | undefined, today = utcToday()): string {
  if (!w) return "";
  const s = workState(w, today);
  const parts = [
    s.kind === "snoozed" ? `snoozed until ${s.until}` : s.kind === "back" ? `back from a snooze (${s.until})` : "",
    w.assignee ? `owner ${w.assignee}` : "",
    w.due_date ? `${w.due_date < today ? "overdue" : "due"} ${w.due_date}` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * The selected deal's work panel: the current state and a form to change it. Without sign-in where it is
 * declared, the form is shown disabled, as on the draft cards.
 */
export function dealWorkPanel(runId: string, entity: string, w: DealWork | undefined, identity?: ReviewerUi, today = utcToday()): string {
  const s = workState(w, today);
  const off = identity && !identity.email ? " disabled" : "";
  const state = s.kind === "snoozed" ? pill(`snoozed until ${s.until}`, "warn", "snoozed")
    : s.kind === "back" ? pill(`back from a snooze (${s.until})`, "warn", "back")
    : pill(w && (w.assignee || w.next_action || w.due_date) ? "open" : "no work recorded", "", "open");
  const overdue = w?.due_date && w.due_date < today;
  const current = w ? `<p class="small" style="margin:0">${w.assignee ? `Owner <b>${esc(w.assignee)}</b>` : "No owner"}${w.next_action ? ` · next: ${esc(w.next_action)}` : ""}${w.due_date ? ` · <span class="${overdue ? "bad" : ""}">${overdue ? "overdue since" : "due"} ${esc(w.due_date)}</span>` : ""}. <span class="muted">Saved by ${esc(w.recorded_by)}, ${esc(w.recorded_at.slice(0, 16).replace("T", " "))} UTC.</span></p>` : "";
  const scope = identity?.email ? "Recorded for you only, like your draft decisions; a shared team list is not built yet." : identity ? "" : "Recorded in the shared view of this database.";
  return `<section class="panel deal-work" id="work" aria-labelledby="work-title"><div class="panel-head"><h3 id="work-title">Your work on this deal</h3>${state}</div>
<div class="pad stack" style="gap:10px">
<p class="small muted" style="margin:0">Separate from the agent's output above: the agent never reads this, and it changes no finding, draft or verdict. A snoozed deal leaves the work list until its date (UTC) and comes back on that day. ${esc(scope)}</p>
${current}
${identity?.disabledNote ? `<p class="small muted" style="margin:0">${esc(identity.disabledNote)}${identity.signIn ? ` <a href="${esc(identity.signIn)}">Sign in with your email</a>.` : ""}</p>` : ""}
<form method="post" action="/b/queue/work" class="stack" style="gap:10px">
<input type="hidden" name="run" value="${esc(runId)}"><input type="hidden" name="entity" value="${esc(entity)}">
<div class="row" style="align-items:end">
<label class="field" style="flex:1 1 160px"><span>Owner</span><input name="assignee" value="${esc(w?.assignee ?? "")}" maxlength="${WORK_LIMITS.assignee}" placeholder="Who takes the next step"${off}></label>
<label class="field" style="flex:2 1 240px"><span>Next action</span><input name="next_action" value="${esc(w?.next_action ?? "")}" maxlength="${WORK_LIMITS.next_action}" placeholder="e.g. Confirm the waiver with the deal owner"${off}></label>
</div>
<div class="row" style="align-items:end">
<label class="field"><span>Due</span><input type="date" name="due_date" value="${esc(w?.due_date ?? "")}"${off}></label>
<label class="field"><span>Snooze until (empty: on the list)</span><input type="date" name="snooze_until" min="${esc(nextUtcDay())}" value="${esc(s.kind === "snoozed" ? s.until : "")}"${off}></label>
${identity ? "" : `<label class="field" style="flex:1 1 180px"><span>Your name</span><input name="reviewer" required autocomplete="name"></label>`}
<button class="btn teal"${off}><span>Save</span></button>
</div></form></div></section>`;
}
