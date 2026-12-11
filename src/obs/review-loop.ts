/**
 * The review-loop report (poster 1931, FoodVision: log every human edit and its timing, then check
 * whether the edits helped). Read-only over the tables the human review loop already writes:
 *   - approvals: a person's decision on a drafted outbound message (approve, edit and approve,
 *     reject with a reason code, snooze), with edit_distance and time_to_decide_ms;
 *   - decisions: C's compliance decisions, where a human override is a new row that supersedes the
 *     agent's.
 *
 * It reports how much review happened, how long it took, what it changed, and, where the truth is
 * known (a committed run scored against its answer key), whether the change was right. Edited text
 * is also checked against the outbound rules the scorer applies, before and after the edit, since
 * the poster's lesson is that human edits can make things worse.
 *
 * B's findings get no accept or dismiss from a person today, so there is nothing to report for them;
 * the report says so instead of showing zeros. Never reads or writes a deployed database: callers
 * pass a local D1 file, an export, or the seed built in memory (scripts/review-loop.ts).
 */
import type { Db } from "./db.js";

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
  findings: { captured: false; note: string };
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

  const reviewed = rows.length + human.length;
  const verdict = reviewed === 0
    ? "No human review is recorded in this database: no approval of a draft and no override of a decision. Whether human review changes outcomes cannot be measured from it."
    : `${decided} draft decisions (${changed} changed the outcome) and ${human.length} override rows, resolving to ${overrideFinals.length} final decisions (${changedFinals.length} changed the agent's action).${againstTruth?.known ? ` Against the truth: ${againstTruth.warranted_rejected} warranted drafts rejected, ${againstTruth.unwarranted_sent} unwarranted drafts sent.` : ""}${overrideTruth?.known ? ` Finals: ${overrideTruth.human_right_agent_wrong} corrected the agent, ${overrideTruth.human_wrong_agent_right} made it wrong.` : ""}`;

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
    findings: { captured: false, note: "B's findings get no accept, dismiss or edit from a person today (no table records one), so the review of findings cannot be measured." },
    verdict,
  };
}
