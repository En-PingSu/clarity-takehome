/**
 * The review-loop report (src/obs/review-loop.ts): approvals and overrides made through the real
 * review paths (decideDraft, overrideDecision), then read back as the report's numbers.
 */
import { describe, expect, it } from "vitest";
import { decideDraft, nextUtcDay } from "../src/obs/approvals.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { reviewLoopReport } from "../src/obs/review-loop.js";
import { BASELINE } from "../src/baseline/rules.js";
import { runPrototype } from "../src/harness/harness.js";
import { PROTO_C_MOCK } from "../src/prototypes/proto-c.js";
import { scriptedClient } from "../src/prototypes/proto-c-mock.js";
import { overrideDecision } from "../src/worker/review.js";
import { loadSplits } from "../src/world/load-node.js";
import { freshDb, runToBundle, world } from "./helpers.js";

async function seeded() {
  const db = freshDb();
  await runToBundle(BASELINE, world.deals().map((d) => `deal:${d.deal_id}`), [new D1Sink(db)]);
  const msgs = loadSplits().dev.messages.map((m) => `msg:${m}`);
  await runPrototype(PROTO_C_MOCK, { world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds("c") }), entities: msgs, split: "dev", git_sha: "test", client: scriptedClient() as never });
  const { results } = await db.prepare("SELECT draft_id, ts FROM drafts ORDER BY draft_id").all<{ draft_id: string; ts: string }>();
  return { db, drafts: results };
}

const after = (ts: string, ms: number) => new Date(Date.parse(ts) + ms);

describe("review-loop report", () => {
  it("says plainly when no human review is recorded", async () => {
    const { db, drafts } = await seeded();
    const r = await reviewLoopReport(db);
    expect(r.approvals).toMatchObject({ drafts: drafts.length, rows: 0, drafts_decided: 0, edit_rate: null, changed: { n: 0, share: null } });
    expect(r.overrides.human_overrides).toBe(0);
    expect(r.overrides.agent_decisions).toBeGreaterThan(0);
    expect(r.verdict).toMatch(/No human review is recorded/);
    expect(r.checks).toMatchObject({ items: 0, rows: 0, finals: 0 });
  });

  it("counts outcomes, edits, timing and reject reasons from the approvals table", async () => {
    const { db, drafts } = await seeded();
    const [d0, d1, d2, d3, d4] = drafts;
    await decideDraft(db, d0.draft_id, "Reviewer One", { decision: "approve" }, after(d0.ts, 60_000));
    await decideDraft(db, d1.draft_id, "Reviewer One", { decision: "edit_approve", edited_body: "Hello, a shorter follow-up. Clarity Capital Limited" }, after(d1.ts, 120_000));
    await decideDraft(db, d2.draft_id, "Reviewer One", { decision: "reject", reason_code: "not_needed" }, after(d2.ts, 30_000));
    await decideDraft(db, d3.draft_id, "Reviewer Two", { decision: "snooze", snooze_until: nextUtcDay(after(d3.ts, 10_000)) }, after(d3.ts, 10_000));
    await decideDraft(db, d3.draft_id, "Reviewer Two", { decision: "reject", reason_code: "wrong_facts" }, after(d3.ts, 90_000));
    const truth = new Map([[d0.draft_id, "warranted" as const], [d2.draft_id, "warranted" as const], [d3.draft_id, "unwarranted" as const], [d4.draft_id, "unwarranted" as const]]);
    const r = await reviewLoopReport(db, { draftTruth: truth, ruleProblems: (_e, text) => (/guarantee/i.test(text) ? ["promissory"] : []) });

    expect(r.approvals.rows).toBe(5);
    expect(r.approvals.reviewers).toBe(2);
    // The latest decision per draft: the snoozed draft was later rejected.
    expect(r.approvals.outcomes).toEqual({ approve: 1, edit_approve: 1, reject: 2, snooze: 0 });
    expect(r.approvals.drafts_decided).toBe(4);
    expect(r.approvals.edit_rate).toBe(0.5);
    expect(r.approvals.edit_distance.n).toBe(1);
    expect(r.approvals.edit_distance.p50).toBeGreaterThan(0);
    expect(r.approvals.time_to_decide_ms).toMatchObject({ n: 5, p50: 60_000, p90: 120_000 });
    expect(r.approvals.time_to_decide_ms.by_decision.reject).toMatchObject({ n: 2, p50: 30_000 });
    expect(Object.keys(r.approvals.reject_reasons)).toEqual(["not_needed", "wrong_facts"]);
    expect(r.approvals.changed).toEqual({ n: 3, share: 0.75 });
    expect(r.approvals.against_truth).toEqual({ drafts_with_truth: 4, known: 3, warranted_sent: 1, warranted_rejected: 1, unwarranted_sent: 0, unwarranted_rejected: 1 });
    expect(r.approvals.edits_and_rules).toEqual({ edits: 1, removed_problem: 0, introduced_problem: 0 });
    expect(r.verdict).toMatch(/^4 draft decisions \(3 changed the outcome\) and 0 override rows, resolving to 0 final decisions \(0 changed the agent's action\)\. Against the truth: 1 warranted drafts rejected, 0 unwarranted drafts sent\.$/);
  });

  it("flags an edit that introduces an outbound-rule problem", async () => {
    const { db, drafts } = await seeded();
    await decideDraft(db, drafts[0].draft_id, "Reviewer One", { decision: "edit_approve", edited_body: "We guarantee this closes on time." });
    const r = await reviewLoopReport(db, { ruleProblems: (_e, text) => (/guarantee/i.test(text) ? ["promissory"] : []) });
    expect(r.approvals.edits_and_rules).toEqual({ edits: 1, removed_problem: 0, introduced_problem: 1 });
  });

  it("reads overrides from the decisions table and checks them against the truth", async () => {
    const { db } = await seeded();
    const { results } = await db.prepare("SELECT decision_id, entity, action, reviewed_at FROM decisions WHERE reviewer_type = 'agent' ORDER BY entity").all<{ decision_id: string; entity: string; action: string; reviewed_at: string }>();
    const flagged = results.filter((d) => d.action !== "pass");
    const passed = results.filter((d) => d.action === "pass");
    expect(flagged.length).toBeGreaterThan(0);
    expect(passed.length).toBeGreaterThan(0);
    await overrideDecision(db, flagged[0].decision_id, "Pat Principal", "pass", "The rep was quoting the client back.", after(flagged[0].reviewed_at, 3_600_000));
    await overrideDecision(db, passed[0].decision_id, "Pat Principal", "flag", "Promises a return.", after(passed[0].reviewed_at, 7_200_000));
    const truth = new Map([[flagged[0].entity, "clean" as const], [passed[0].entity, "clean" as const]]);
    const r = await reviewLoopReport(db, { entityTruth: truth });
    expect(r.overrides.human_overrides).toBe(2);
    expect(r.overrides.agent_decisions).toBe(results.length);
    expect(r.overrides.transitions).toEqual({ [`${flagged[0].action} -> pass`]: 1, "pass -> flag": 1 });
    expect(r.overrides.time_to_override_ms).toMatchObject({ n: 2, p50: 3_600_000, p90: 7_200_000 });
    expect(r.overrides.against_truth).toEqual({ known: 2, human_right_agent_wrong: 1, human_wrong_agent_right: 1, both_right: 0, both_wrong: 0 });
    expect(r.overrides).toMatchObject({ finals: 2, finals_changed: 2, final_transitions: { [`${flagged[0].action} -> pass`]: 1, "pass -> flag": 1 } });
  });

  it("resolves a chain of overrides to the agent's decision: the final row counts once, against the agent's action", async () => {
    const { db } = await seeded();
    const { results } = await db.prepare("SELECT decision_id, entity, action, reviewed_at FROM decisions WHERE reviewer_type = 'agent' AND action = 'pass' ORDER BY entity").all<{ decision_id: string; entity: string; action: string; reviewed_at: string }>();
    const a = results[0];
    const h1 = await overrideDecision(db, a.decision_id, "Pat", "flag", "Promises a return.", after(a.reviewed_at, 1_000));
    await overrideDecision(db, h1, "Pat", "pass", "On reflection, quoting the client.", after(a.reviewed_at, 2_000));
    const r = await reviewLoopReport(db, { entityTruth: new Map([[a.entity, "clean" as const]]) });
    expect(r.overrides.human_overrides).toBe(2); // activity
    expect(r.overrides.transitions).toEqual({ "pass -> flag": 1, "flag -> pass": 1 });
    expect(r.overrides.finals).toBe(1); // outcome: back where the agent was
    expect(r.overrides.finals_changed).toBe(0);
    expect(r.overrides.overridden_share).toBe(0);
    expect(r.overrides.final_transitions).toEqual({ "pass -> pass": 1 });
    expect(r.overrides.time_to_override_ms).toMatchObject({ n: 1, p50: 2_000 });
    expect(r.overrides.against_truth).toEqual({ known: 1, human_right_agent_wrong: 0, human_wrong_agent_right: 0, both_right: 1, both_wrong: 0 });
  });

  it("never reports more than all agent decisions overridden: same-action and parallel visitor overrides", async () => {
    const { db } = await seeded();
    const { results } = await db.prepare("SELECT decision_id, action, reviewed_at FROM decisions WHERE reviewer_type = 'agent' ORDER BY entity").all<{ decision_id: string; action: string; reviewed_at: string }>();
    const flip = (x: string) => (x === "pass" ? "flag" : "pass");
    // Every agent decision: two demo visitors override it in their own views, and one confirms it (same action).
    for (const d of results) {
      await overrideDecision(db, d.decision_id, "A", flip(d.action), "x", after(d.reviewed_at, 1_000), { ownerEmail: "a@example.test" });
      await overrideDecision(db, d.decision_id, "B", flip(d.action), "x", after(d.reviewed_at, 2_000), { ownerEmail: "b@example.test" });
      await overrideDecision(db, d.decision_id, "C", d.action === "pass" ? "pass" : d.action, "x", after(d.reviewed_at, 3_000), { ownerEmail: "c@example.test" });
    }
    const r = await reviewLoopReport(db);
    expect(r.overrides.human_overrides).toBe(3 * results.length);
    expect(r.overrides.finals).toBe(3 * results.length);
    expect(r.overrides.finals_changed).toBe(2 * results.length);
    expect(r.overrides.overridden_share).toBe(1);
  });

  it("reads a database from before owner_email (migration 0005)", async () => {
    const { db } = await seeded();
    // A database from before 0005 predates 0014's one-decision trigger too, which reads owner_email.
    await db.exec("DROP TRIGGER approvals_one_decision; DROP INDEX approvals_owner_draft; ALTER TABLE approvals DROP COLUMN owner_email;");
    const r = await reviewLoopReport(db);
    expect(r.approvals.rows).toBe(0);
  });
});
