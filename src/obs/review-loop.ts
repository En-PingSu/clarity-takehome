/**
 * The review-loop report (poster 1931, FoodVision: log every human edit and its timing, then check
 * whether the edits helped). Read-only over the tables the human review loop already writes:
 *   - approvals: a person's decision on a drafted outbound message (approve, edit and approve,
 *     reject with a reason code, snooze), with edit_distance and time_to_decide_ms;
 *   - decisions: C's compliance decisions, where a human override is a new row that supersedes the
 *     agent's;
 *   - check_reviews: a person's resolution (resolved with a note, or dismissed) of a check the Deal
 *     Monitor agent (B) handed to a person, against B's needs_human events in the event log.
 *
 * It reports how much review happened, how long it took, what it changed, and, where the truth is
 * known (a committed run scored against its answer key), whether the change was right. Edited text
 * is also checked against the outbound rules the scorer applies, before and after the edit, since
 * the poster's lesson is that human edits can make things worse.
 *
 *   - check_precedents: reviewer precedents recorded from those resolutions, their revocations, and
 *     a person's overrides of answers the agent closed on a precedent (only written when precedents are on).
 *
 * B's recorded findings still get no accept or dismiss from a person; its needs-a-person checks do,
 * through the review queue, and are counted here. Never reads or writes a deployed database: callers
 * pass a local D1 file, an export, or the seed built in memory (scripts/review-loop.ts).
 */
import type { Db } from "./db.js";
import { DRAFT_CHECK_SYSTEM_NAME, needsPersonChecks, precedentAnswers, type BLogEntry } from "../prototypes/proto-b/check-labels.js";
import { hasPrecedentTable } from "../prototypes/proto-b/precedents.js";

export type DraftTruth = "warranted" | "unwarranted";
export type EntityTruth = "issue" | "clean";

export interface Spread { n: number; mean: number | null; p50: number | null; p90: number | null }

export interface ReviewLoopReport {
  approvals: {
    drafts: number;
    drafts_decided: number;
    rows: number;
    reviewers: number;
    /** The latest decision on each (draft, reviewer scope). */
    outcomes: Record<"approve" | "edit_approve" | "reject" | "snooze", number>;
    /** edit_approve over approve + edit_approve. */
    edit_rate: number | null;
    edit_distance: Spread;
    time_to_decide_ms: Spread & { by_decision: Record<string, Spread> };
    reject_reasons: Record<string, { n: number; time_to_decide_ms: Spread }>;
    /** Drafts whose outcome the person changed: rejected, or sent with edited text. */
    changed: { n: number; share: number | null };
    /** Against the truth, for drafts of scored runs: did the person keep the warranted and stop the rest? */
    against_truth: { drafts_with_truth: number; known: number; warranted_sent: number; warranted_rejected: number; unwarranted_sent: number; unwarranted_rejected: number } | null;
    /** Edited text against the outbound rules: problems the edit removed or introduced. */
    edits_and_rules: { edits: number; removed_problem: number; introduced_problem: number } | null;
  };
  overrides: {
    agent_decisions: number;
    /** Activity: every human override row, and each row's step from the row it supersedes (human rows included). */
    human_overrides: number;
    transitions: Record<string, number>;
    /**
     * Outcome: each chain of overrides resolved to the agent decision it started from, once per
     * reviewer scope (a demo visitor's own view, or the shared view), and its final human action.
     */
    finals: number;
    /** Finals whose action differs from the agent's. */
    finals_changed: number;
    /** Agent decisions with at least one final that changed the action, over all agent decisions (at most 1). */
    overridden_share: number | null;
    final_transitions: Record<string, number>;
    /** From the agent's decision to the final human row. */
    time_to_override_ms: Spread;
    /** Each final against the truth, beside the agent's action. */
    against_truth: { known: number; human_right_agent_wrong: number; human_wrong_agent_right: number; both_right: number; both_wrong: number } | null;
  };
  /** The Deal Monitor agent's needs-a-person checks and the resolutions people recorded on them (check_reviews). */
  checks: {
    /** Needs-a-person items (one per deal and check, or per deal for a whole-deal reason) in the reviewable B runs (REVIEWABLE_B_RUN_SQL). */
    items: number;
    runs: number;
    /** Activity: every resolution row. */
    rows: number;
    /** Outcome: the latest row per item and reviewer scope. */
    finals: number;
    resolved: number;
    dismissed: number;
    /** Items with at least one final, over all items (at most 1). */
    reviewed_share: number | null;
    /** From B's needs_human event to the final row. */
    time_to_resolve_ms: Spread;
    note: string;
  };
  /** Reviewer precedents (check_precedents) and the answers the agent closed on one. Counted from the stored rows whatever the switch: all zero on a database with none. */
  precedents: {
    recorded: number;
    revoked: number;
    /** Answers the agent closed on a precedent in the reviewable runs (a check whose last disposition names a precedent_id). */
    backed_answers: number;
    /** Answers the agent closed (no_issue or finding_recorded) on a check code handed a precedent, without naming it. */
    shown_answers: number;
    /** Of both, answers a reviewer later overrode (an override row). */
    overridden: number;
    /** overridden over backed_answers plus shown_answers. */
    overridden_share: number | null;
    /** From the answer to its override. */
    time_to_override_ms: Spread;
  };
  /** One line: whether human review changed outcomes, as far as these tables can say. */
  verdict: string;
}

export interface ReviewLoopOptions {
  /** Truth for drafts of scored runs, by draft id. */
  draftTruth?: Map<string, DraftTruth>;
  /** Truth for C's messages, by entity (msg:...). */
  entityTruth?: Map<string, EntityTruth>;
  /** Outbound-rule problems in a draft's text, for the edit check (the scorer's rules). */
  ruleProblems?: (entity: string, text: string) => string[];
}

function spread(xs: number[]): Spread {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, mean: null, p50: null, p90: null };
  const at = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { n: v.length, mean: r(v.reduce((s, x) => s + x, 0) / v.length), p50: r(at(0.5)), p90: r(at(0.9)) };
}
/** A nullable column as a number; null stays out of the spreads. */
const num = (v: number | null) => (v === null || v === undefined ? NaN : Number(v));
const share = (n: number, d: number) => (d ? Math.round((n / d) * 10_000) / 10_000 : null);

interface ApprovalRow { approval_id: string; draft_id: string; decision: "approve" | "edit_approve" | "reject" | "snooze"; reviewer: string; edited_body: string | null; edit_distance: number | null; reason_code: string | null; decided_at: string; time_to_decide_ms: number | null; owner_email: string | null; entity: string; body: string; subject: string }
interface DecisionRow { decision_id: string; entity: string; reviewer_type: "agent" | "human"; action: string; reviewed_at: string; supersedes: string | null; owner_email: string | null }
interface CheckRow { run_id: string; entity: string; check_id: string; resolution: "resolved" | "dismissed"; reviewed_at: string; owner_email: string | null }

/**
 * The systems whose runs the review queues show: the submitted agent, and its variant with the
 * advisory draft check (off by default), whose warnings must reach the person deciding. Mock checks,
 * ablations and other experiments stay out.
 */
export const REVIEWABLE_B_SYSTEMS: readonly string[] = ["B", DRAFT_CHECK_SYSTEM_NAME];

/**
 * The B runs whose needs-a-person checks a reviewer can resolve in the review queue (a `runs r`
 * condition): those systems' real runs, never the holdouts. reviewableBRun is the same rule for a row.
 */
export const REVIEWABLE_B_RUN_SQL = `r.system IN (${REVIEWABLE_B_SYSTEMS.map((s) => `'${s}'`).join(", ")}) AND (r.split IS NULL OR r.split <> 'holdout')`;

export const reviewableBRun = (r: { system?: unknown; split?: unknown } | null | undefined): boolean =>
  Boolean(r) && REVIEWABLE_B_SYSTEMS.includes(String(r!.system)) && r!.split !== "holdout";

/**
 * The B log events of every reviewable run that decide its needs-a-person checks (plan,
 * check_disposition, needs_human), grouped by run. The review queue (src/worker/check-review.ts)
 * reads them too, so the queue and this report list the same checks.
 */
export async function reviewableBLogs(db: Db, runId: string | null = null): Promise<Map<string, (BLogEntry & { run_id: string })[]>> {
  // "precedents" is logged only while reviewer precedents are on: the precedents handed to each check.
  const kinds = ["plan", "check_disposition", "needs_human", "precedents"];
  const { results } = await db.prepare(`SELECT e.run_id, e.entity, e.ts, json_extract(e.json, '$.attributes."clarity.b.kind"') AS kind, json_extract(e.json, '$.attributes."clarity.b.json"') AS payload
    FROM events e JOIN runs r ON r.run_id = e.run_id
    WHERE ${REVIEWABLE_B_RUN_SQL}${runId === null ? "" : " AND e.run_id = ?"} AND e.event = 'log' AND json_extract(e.json, '$.attributes."clarity.b.kind"') IN (${kinds.map(() => "?").join(", ")})
    ORDER BY e.run_id, e.seq`).bind(...(runId === null ? [] : [runId]), ...kinds).all<{ run_id: string; entity: string; ts: string; kind: string; payload: string | null }>();
  const out = new Map<string, (BLogEntry & { run_id: string })[]>();
  for (const r of results) {
    let data: Record<string, unknown>;
    try { data = JSON.parse(r.payload ?? "{}") as Record<string, unknown>; } catch { continue; }
    out.set(r.run_id, [...(out.get(r.run_id) ?? []), { run_id: r.run_id, entity: r.entity, ts: r.ts, kind: r.kind, data }]);
  }
  return out;
}

/** B's needs-a-person checks in the reviewable runs, keyed run|entity|check. */
async function needsPersonItems(db: Db): Promise<{ key: string; reported_at: string | null; run_id: string }[]> {
  const out: { key: string; reported_at: string | null; run_id: string }[] = [];
  for (const [runId, logs] of await reviewableBLogs(db)) {
    for (const c of needsPersonChecks(logs)) out.push({ key: `${runId}|${c.entity}|${c.check_id}`, reported_at: c.reported_at, run_id: runId });
  }
  return out;
}

export async function reviewLoopReport(db: Db, opts: ReviewLoopOptions = {}): Promise<ReviewLoopReport> {
  const drafts = (await db.prepare("SELECT COUNT(*) AS n FROM drafts").first<{ n: number }>())?.n ?? 0;
  // owner_email arrived with migration 0005; an older local file has no such column.
  const { results: cols } = await db.prepare("SELECT name FROM pragma_table_info('approvals')").all<{ name: string }>();
  const owner = cols.some((c) => c.name === "owner_email") ? "a.owner_email" : "NULL AS owner_email";
  const { results: rows } = await db.prepare(`SELECT a.approval_id, a.draft_id, a.decision, a.reviewer, a.edited_body, a.edit_distance, a.reason_code, a.decided_at, a.time_to_decide_ms, ${owner},
      d.entity, d.body, d.subject FROM approvals a JOIN drafts d ON d.draft_id = a.draft_id ORDER BY a.decided_at, a.approval_id`).all<ApprovalRow>();
  // The latest decision per draft and reviewer scope (each demo visitor has their own view of a draft).
  const latest = new Map<string, ApprovalRow>();
  for (const r of rows) latest.set(`${r.draft_id}|${r.owner_email ?? ""}`, r);
  const outcomes = { approve: 0, edit_approve: 0, reject: 0, snooze: 0 };
  for (const r of latest.values()) outcomes[r.decision]++;
  const byDecision: Record<string, Spread> = {};
  for (const d of Object.keys(outcomes)) byDecision[d] = spread(rows.filter((r) => r.decision === d).map((r) => num(r.time_to_decide_ms)));
  const reasons: Record<string, { n: number; time_to_decide_ms: Spread }> = {};
  for (const code of [...new Set(rows.filter((r) => r.decision === "reject").map((r) => r.reason_code ?? "none"))].sort()) {
    const mine = rows.filter((r) => r.decision === "reject" && (r.reason_code ?? "none") === code);
    reasons[code] = { n: mine.length, time_to_decide_ms: spread(mine.map((r) => num(r.time_to_decide_ms))) };
  }
  const finals = [...latest.values()];
  const changed = finals.filter((r) => r.decision === "reject" || (r.decision === "edit_approve" && (r.edited_body ?? r.body) !== r.body)).length;
  const decided = finals.filter((r) => r.decision !== "snooze").length;

  let againstTruth: ReviewLoopReport["approvals"]["against_truth"] = null;
  if (opts.draftTruth) {
    const { results: ids } = await db.prepare("SELECT draft_id FROM drafts").all<{ draft_id: string }>();
    const t = { drafts_with_truth: ids.filter((d) => opts.draftTruth!.has(d.draft_id)).length, known: 0, warranted_sent: 0, warranted_rejected: 0, unwarranted_sent: 0, unwarranted_rejected: 0 };
    for (const r of finals) {
      const truth = opts.draftTruth.get(r.draft_id);
      if (!truth || r.decision === "snooze") continue;
      t.known++;
      const sent = r.decision !== "reject";
      t[`${truth}_${sent ? "sent" : "rejected"}`]++;
    }
    againstTruth = t;
  }
  let editsAndRules: ReviewLoopReport["approvals"]["edits_and_rules"] = null;
  if (opts.ruleProblems) {
    const e = { edits: 0, removed_problem: 0, introduced_problem: 0 };
    for (const r of finals.filter((x) => x.decision === "edit_approve")) {
      e.edits++;
      const before = new Set(opts.ruleProblems(r.entity, `${r.subject}\n${r.body}`));
      const after = new Set(opts.ruleProblems(r.entity, `${r.subject}\n${r.edited_body ?? r.body}`));
      if ([...before].some((p) => !after.has(p))) e.removed_problem++;
      if ([...after].some((p) => !before.has(p))) e.introduced_problem++;
    }
    editsAndRules = e;
  }

  const { results: dcols } = await db.prepare("SELECT name FROM pragma_table_info('decisions')").all<{ name: string }>();
  const dOwner = dcols.some((c) => c.name === "owner_email") ? "owner_email" : "NULL AS owner_email";
  const { results: decisions } = await db.prepare(`SELECT decision_id, entity, reviewer_type, action, reviewed_at, supersedes, ${dOwner} FROM decisions ORDER BY reviewed_at, decision_id`).all<DecisionRow>();
  const byId = new Map(decisions.map((d) => [d.decision_id, d]));
  const agent = decisions.filter((d) => d.reviewer_type === "agent");
  const human = decisions.filter((d) => d.reviewer_type === "human" && d.supersedes);
  // Activity: each row's step from the row it supersedes.
  const transitions: Record<string, number> = {};
  for (const h of human) {
    const prior = byId.get(h.supersedes!);
    if (!prior) continue;
    const k = `${prior.action} -> ${h.action}`;
    transitions[k] = (transitions[k] ?? 0) + 1;
  }
  // Outcome: follow each human row back to its agent decision; the latest human row per (agent decision, scope) is final.
  const rootOf = (d: DecisionRow): DecisionRow | null => {
    const seen = new Set<string>();
    let cur: DecisionRow | undefined = d;
    while (cur && cur.reviewer_type === "human" && cur.supersedes && !seen.has(cur.decision_id)) {
      seen.add(cur.decision_id);
      cur = byId.get(cur.supersedes);
    }
    return cur && cur.reviewer_type === "agent" ? cur : null;
  };
  const finalsByKey = new Map<string, { root: DecisionRow; last: DecisionRow }>();
  for (const h of human) {
    const root = rootOf(h);
    if (!root) continue;
    finalsByKey.set(`${root.decision_id}|${h.owner_email ?? ""}`, { root, last: h }); // rows are in time order: the last one wins
  }
  const overrideFinals = [...finalsByKey.values()];
  const changedFinals = overrideFinals.filter((f) => f.last.action !== f.root.action);
  const finalTransitions: Record<string, number> = {};
  for (const f of overrideFinals) {
    const k = `${f.root.action} -> ${f.last.action}`;
    finalTransitions[k] = (finalTransitions[k] ?? 0) + 1;
  }
  let overrideTruth: ReviewLoopReport["overrides"]["against_truth"] = null;
  if (opts.entityTruth) {
    const t = { known: 0, human_right_agent_wrong: 0, human_wrong_agent_right: 0, both_right: 0, both_wrong: 0 };
    const right = (action: string, truth: EntityTruth) => (truth === "clean" ? action === "pass" : action !== "pass");
    for (const f of overrideFinals) {
      const truth = opts.entityTruth.get(f.root.entity);
      if (!truth) continue;
      t.known++;
      const hr = right(f.last.action, truth);
      const ar = right(f.root.action, truth);
      if (hr && !ar) t.human_right_agent_wrong++;
      else if (!hr && ar) t.human_wrong_agent_right++;
      else if (hr) t.both_right++;
      else t.both_wrong++;
    }
    overrideTruth = t;
  }

  // B's needs-a-person checks: an older local file has no check_reviews table (migration 0011).
  const items = await needsPersonItems(db);
  const hasChecks = Boolean(await db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'check_reviews'").first());
  const checkRows = hasChecks ? (await db.prepare("SELECT run_id, entity, check_id, resolution, reviewed_at, owner_email FROM check_reviews ORDER BY seq").all<CheckRow>()).results : [];
  const checkFinals = new Map<string, CheckRow>();
  for (const c of checkRows) checkFinals.set(`${c.run_id}|${c.entity}|${c.check_id}|${c.owner_email ?? ""}`, c); // time order: the last one wins
  const reportedAt = new Map(items.map((i) => [i.key, i.reported_at]));
  const finalsList = [...checkFinals.values()];
  const checks: ReviewLoopReport["checks"] = {
    items: items.length, runs: new Set(items.map((i) => i.run_id)).size, rows: checkRows.length, finals: finalsList.length,
    resolved: finalsList.filter((c) => c.resolution === "resolved").length, dismissed: finalsList.filter((c) => c.resolution === "dismissed").length,
    reviewed_share: share(new Set(finalsList.map((c) => `${c.run_id}|${c.entity}|${c.check_id}`).filter((k) => reportedAt.has(k))).size, items.length),
    time_to_resolve_ms: spread(finalsList.map((c) => { const at = reportedAt.get(`${c.run_id}|${c.entity}|${c.check_id}`); return at ? Date.parse(c.reviewed_at) - Date.parse(at) : NaN; })),
    note: "Whether a resolution was right is not measured: the answer key labels deals, not the checks the agent could not settle. B's recorded findings still get no accept or dismiss from a person.",
  };

  // Reviewer precedents: an older local file has no check_precedents table (migration 0012).
  const hasPrecedents = await hasPrecedentTable(db);
  const precRows = hasPrecedents ? (await db.prepare("SELECT kind, run_id, entity, check_id, at FROM check_precedents ORDER BY seq").all<{ kind: string; run_id: string | null; entity: string | null; check_id: string | null; at: string }>()).results : [];
  const answered = new Map<string, string>();
  let cited = 0;
  for (const [runId, logs] of await reviewableBLogs(db)) for (const a of precedentAnswers(logs)) { answered.set(`${runId}|${a.entity}|${a.check_id}`, a.answered_at); if (a.cited) cited++; }
  const overrides = precRows.filter((p) => p.kind === "override" && answered.has(`${p.run_id}|${p.entity}|${p.check_id}`));
  const precedents: ReviewLoopReport["precedents"] = {
    recorded: precRows.filter((p) => p.kind === "record").length, revoked: precRows.filter((p) => p.kind === "revoke").length,
    backed_answers: cited, shown_answers: answered.size - cited, overridden: overrides.length, overridden_share: share(overrides.length, answered.size),
    time_to_override_ms: spread(overrides.map((o) => Date.parse(o.at) - Date.parse(answered.get(`${o.run_id}|${o.entity}|${o.check_id}`)!))),
  };

  const reviewed = rows.length + human.length + checkRows.length + precRows.length;
  const verdict = reviewed === 0
    ? "No human review is recorded in this database: no approval of a draft, no override of a decision and no resolution of a deal check. Whether human review changes outcomes cannot be measured from it."
    : `${decided} draft decisions (${changed} changed the outcome) and ${human.length} override rows, resolving to ${overrideFinals.length} final decisions (${changedFinals.length} changed the agent's action).${againstTruth?.known ? ` Against the truth: ${againstTruth.warranted_rejected} warranted drafts rejected, ${againstTruth.unwarranted_sent} unwarranted drafts sent.` : ""}${overrideTruth?.known ? ` Finals: ${overrideTruth.human_right_agent_wrong} corrected the agent, ${overrideTruth.human_wrong_agent_right} made it wrong.` : ""}${checkRows.length ? ` ${checkRows.length} resolution rows on the Deal Monitor agent's needs-a-person checks, resolving to ${checks.finals} finals (${checks.resolved} resolved, ${checks.dismissed} dismissed) of ${checks.items} checks.` : ""}${precRows.length ? ` ${precedents.recorded} reviewer precedents (${precedents.revoked} revoked); ${precedents.overridden} of ${answered.size} answers the agent closed with a precedent handed to the check (${precedents.backed_answers} citing it) were overridden by a reviewer.` : ""}`;

  return {
    approvals: {
      drafts, drafts_decided: decided, rows: rows.length, reviewers: new Set(rows.map((r) => r.owner_email ?? r.reviewer)).size, outcomes,
      edit_rate: share(outcomes.edit_approve, outcomes.approve + outcomes.edit_approve),
      edit_distance: spread(finals.filter((r) => r.decision === "edit_approve").map((r) => num(r.edit_distance))),
      time_to_decide_ms: { ...spread(rows.map((r) => num(r.time_to_decide_ms))), by_decision: byDecision },
      reject_reasons: reasons, changed: { n: changed, share: share(changed, decided) }, against_truth: againstTruth, edits_and_rules: editsAndRules,
    },
    overrides: {
      agent_decisions: agent.length, human_overrides: human.length, transitions,
      finals: overrideFinals.length, finals_changed: changedFinals.length,
      overridden_share: share(new Set(changedFinals.map((f) => f.root.decision_id)).size, agent.length), final_transitions: finalTransitions,
      time_to_override_ms: spread(overrideFinals.map((f) => Date.parse(f.last.reviewed_at) - Date.parse(f.root.reviewed_at))), against_truth: overrideTruth,
    },
    checks,
    precedents,
    verdict,
  };
}
