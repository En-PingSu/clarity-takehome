/**
 * What the queue and monitors may claim about a deal:
 *   1. a deal whose review failed or was skipped is "not reviewed", never clear; its drafts cannot be
 *      approved; the run ends failed; both monitors alert on it;
 *   4. approval is atomic per draft and reviewer scope, and the approved copy survives a reload;
 *   6. a check closed "no issue" with a note for a person is not green; issue filters match every
 *      finding; a referral reads the same in the list and the pane, and follows /review's resolutions.
 * All offline: the committed demo seed or a fake model client, a local database, no model calls.
 */
import { describe, expect, it } from "vitest";
import { buildSeedDb, DEMO_RUNS } from "../scripts/lib/demo-seed.js";
import { runPrototype } from "../src/harness/harness.js";
import { decideDraft, unapprovedOutbox } from "../src/obs/approvals.js";
import type { Db } from "../src/obs/db.js";
import { D1Sink, Recorder } from "../src/obs/recorder.js";
import { randomNonce, signIdentity } from "../src/worker/auth.js";
import { domId, needsPersonItems, resolveCheck } from "../src/worker/check-review.js";
import { handle, type Env } from "../src/worker/index.js";
import { liveB } from "../src/worker/live-b.js";
import { bRunStats, filterQueueItems, type QueueItem } from "../src/worker/proto-b-pages.js";
import { DEMO_B_RUN_ID, LIVE_INFLIGHT_TIMEOUT_S } from "../src/worker/live.js";
import { monitorSnapshot } from "../src/worker/queries.js";
import { notedForPerson } from "../src/worker/queue-format.js";
import { bundledWorld } from "../src/world/bundled.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const RUN3 = "run-20261129T022041-80a548";
const CAP_STOPPED = "run-20261128T054735-3dd5b8";
const secret = "a-long-test-secret-that-is-not-a-real-production-secret";

const seed = (pattern: RegExp) => buildSeedDb({ runs: DEMO_RUNS.filter((r) => pattern.test(r.path)) });
const get = async (db: Db, path: string, env: Partial<Env> = {}) => (await handle(new Request(`http://x${path}`), { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", ...env } as Env, noFetch)).text();
/** The queue's list entry for one deal, as text. */
const listItem = (html: string, deal: string) => (new RegExp(`<li><a href="[^"]*entity=deal%3A${deal}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const listedDeals = (html: string) => [...html.matchAll(/<li><a href="[^"]*entity=deal%3A(D-\d+)/g)].map((m) => m[1]).sort();

function visitor(db: Db, email: string) {
  const env = { DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret } as Env;
  const cookie = async () => `clarity_session=${await signIdentity({ typ: "session", email, issued: Date.now(), exp: Date.now() + 3_600_000, nonce: randomNonce() }, secret)}`;
  return {
    post: async (path: string, body: Record<string, string>) => (await handle(new Request(`http://x${path}`, { method: "POST", headers: { cookie: await cookie(), origin: "http://x" }, body: new URLSearchParams(body) }), env, noFetch)).text(),
    get: async (path: string) => (await handle(new Request(`http://x${path}`, { headers: { cookie: await cookie() } }), env, noFetch)).text(),
  };
}

describe("1. a deal whose review did not finish is never shown as reviewed", () => {
  it("a provider failure on D-037 ends the run failed, shows the deal not reviewed everywhere and alerts both monitors", async () => {
    const { db } = await seed(/d5400a/);
    const run = await runPrototype(liveB(db), {
      world: bundledWorld(), recorder: new Recorder({ sinks: [new D1Sink(db)] }), entities: ["deal:D-037"], mode: "live", git_sha: "offline",
      client: { messages: { create: async () => { throw new Error("simulated provider failure"); } } },
    });
    const row = await db.prepare("SELECT r.status AS batch, r.error AS run_error, e.status AS deal FROM runs r JOIN entity_runs e USING(run_id) WHERE r.run_id = ?").bind(run.run_id).first<{ batch: string; run_error: string; deal: string }>();
    expect(row).toMatchObject({ batch: "failed", deal: "failed" });
    expect(row!.run_error).toContain("deal:D-037 (simulated provider failure)");

    const queue = await get(db, `/b/queue?run=${run.run_id}`);
    expect(queue).toContain("1 items · 1 need action");
    expect(queue).not.toMatch(/clear deal|[Nn]o issues found/);
    expect(listItem(queue, "D-037")).toMatch(/^D-037 .*not reviewed Review did not finish: the review failed/);
    expect(queue).toContain("Not reviewed. Review did not finish: the review failed (simulated provider failure). Manual review required.");
    expect(queue).toContain("not reviewed, manual review required"); // the alert preview

    const monitor = await get(db, `/b?run=${run.run_id}`);
    expect(monitor).not.toContain("All clear.");
    expect(monitor).toMatch(/<b>UNREVIEWED<\/b> 1 deal in the run shown was not reviewed: D-037 \(failed\)/);
    const snap = await monitorSnapshot(db, { monthly_cap_usd: 25, daily_live_run_limit: 10, entities: ["deal:D-037"], replay_demo: true });
    expect(snap.alerts.map((a) => a.code)).toEqual(expect.arrayContaining(["FAILURES", "UNREVIEWED"]));
    expect(snap.alerts.find((a) => a.code === "UNREVIEWED")!.message).toContain("D-037 (failed)");
  });

  it("the cap-stopped run never calls its three unreviewed deals clear (D-038 carries a planted critical issue)", async () => {
    const { db } = await buildSeedDb({ runs: [{ path: `eval/runs/${CAP_STOPPED}`, why: "test" }] });
    const queue = await get(db, `/b/queue?run=${CAP_STOPPED}`);
    for (const deal of ["D-038", "D-039", "D-040"]) {
      const item = listItem(queue, deal);
      expect(item, deal).toContain("not reviewed");
      expect(item, deal).not.toMatch(/\bclear\b|No issues found/);
    }
    // Unreviewed deals lead the urgency order.
    expect([...queue.matchAll(/<li><a href="[^"]*entity=deal%3A(D-\d+)/g)].slice(0, 3).map((m) => m[1]).sort()).toEqual(["D-038", "D-039", "D-040"]);
    // D-038 was under review when the cap stopped the run; D-040 was never started.
    expect(await get(db, `/b/queue?run=${CAP_STOPPED}&entity=deal:D-038`)).toMatch(/<h3 id="verdict-title">Not reviewed\. Review did not finish: a run cap stopped it \(budget cap max_usd reached/);
    expect(await get(db, `/b/queue?run=${CAP_STOPPED}&entity=deal:D-040`)).toMatch(/<h3 id="verdict-title">Not reviewed\. Review did not finish: the run stopped before this deal/);
  });

  it("/monitor's UNREVIEWED alert names a deal once, and not after a later run reviewed it", async () => {
    const { db } = await seed(/d5400a/);
    const now = new Date();
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
    const span = (id: string, status: string, minutesAgo: number) => db.prepare("INSERT INTO entity_runs (span_id, run_id, entity, capabilities, started_at, ended_at, status) VALUES (?, ?, 'deal:D-037', '[]', ?, ?, ?)")
      .bind(id, DEMO_B_RUN_ID, ago(minutesAgo), ago(minutesAgo - 1), status).run();
    const unreviewed = async () => (await monitorSnapshot(db, { now, monthly_cap_usd: 25, daily_live_run_limit: 10, entities: ["deal:D-037"], replay_demo: true })).alerts.find((a) => a.code === "UNREVIEWED")?.message ?? "";

    await span("fail-1", "failed", 60);
    await span("fail-2", "failed", 30);
    expect(await unreviewed()).toContain("1 deal or message was not reviewed");
    expect((await unreviewed()).match(/D-037/g)).toHaveLength(1);

    // A later span counts as a review only with its finished-plan record.
    await span("ok-later", "ok", 10);
    expect(await unreviewed()).toContain("D-037 (incomplete)");
    await db.prepare(`INSERT INTO events (run_id, seq, ts, event, span_id, parent_span_id, entity, json) VALUES (?, 100000, ?, 'log', 'cov-later', 'ok-later', 'deal:D-037',
      json_object('attributes', json_object('clarity.b.kind', 'coverage', 'clarity.b.json', '{"checks":10,"dispositioned":10,"stop_reason":"end_turn"}')))`).bind(DEMO_B_RUN_ID, ago(10)).run();
    expect(await unreviewed()).not.toContain("D-037");
  });

  it("a review span left running past the live-run cap counts as never finished on both monitors, and a fresh one does not", async () => {
    const { db } = await seed(/d5400a/);
    const now = new Date();
    const startedSecondsAgo = (s: number) => db.prepare("UPDATE entity_runs SET status = 'running', ended_at = NULL, started_at = ? WHERE run_id = ? AND entity = 'deal:D-037'")
      .bind(new Date(now.getTime() - s * 1000).toISOString(), DEMO_B_RUN_ID).run();
    const unreviewed = async () => (await monitorSnapshot(db, { now, monthly_cap_usd: 25, daily_live_run_limit: 10, entities: ["deal:D-037"], replay_demo: true })).alerts.find((a) => a.code === "UNREVIEWED")?.message ?? "";
    const runUnfinished = async () => (await bRunStats(db, DEMO_B_RUN_ID, now.getTime())).unfinished;

    await startedSecondsAgo(10);
    expect(await unreviewed()).not.toContain("D-037");
    expect(await runUnfinished()).not.toContainEqual({ entity: "deal:D-037", status: "running" });

    await startedSecondsAgo(LIVE_INFLIGHT_TIMEOUT_S + 1);
    expect(await unreviewed()).toContain("D-037 (running)");
    expect(await runUnfinished()).toContainEqual({ entity: "deal:D-037", status: "running" });
  });

  it("a deal whose review failed after drafting cannot have its draft approved, on any page or path", async () => {
    const { db } = await seed(/d5400a/);
    await db.prepare("UPDATE entity_runs SET status = 'failed', error = 'simulated provider failure' WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).run();
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!;
    await expect(decideDraft(db, draft.draft_id, "Reviewer One", { decision: "approve" })).rejects.toThrow(/did not finish/);
    await expect(decideDraft(db, draft.draft_id, "Reviewer One", { decision: "edit_approve", edited_body: "Hello." })).rejects.toThrow(/did not finish/);
    const card = (html: string) => new RegExp(`<article class="panel" id="draft-${draft.draft_id}"[\\s\\S]*?</article>`).exec(html)?.[0] ?? "";
    for (const page of [await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`), await get(db, "/approvals")]) {
      expect(card(page)).toContain("<b>Not reviewed.</b>");
      expect(card(page)).toMatch(/value="approve" disabled/);
      expect(card(page)).toMatch(/value="edit_approve" disabled/);
    }
    const posted = await visitor(db, "v@example.test").post(`/approvals/${draft.draft_id}`, { decision: "approve" });
    expect(posted).toContain("Not recorded: the review of deal:D-037 did not finish");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox").first<{ n: number }>()).toEqual({ n: 0 });
    // Rejecting is still possible: it sends nothing.
    await expect(decideDraft(db, draft.draft_id, "Reviewer One", { decision: "reject", reason_code: "not_needed" })).resolves.toMatchObject({ status: "rejected" });
  });
});

describe("4. approval is atomic and the approved copy is what a reload shows", () => {
  it("two concurrent decisions on one draft write one decision and at most one mock send, in each reviewer scope", async () => {
    const { db } = await seed(/d5400a|184a84/);
    const drafts = (await db.prepare("SELECT draft_id FROM drafts WHERE entity = 'deal:D-034' ORDER BY run_id").all<{ draft_id: string }>()).results.map((d) => d.draft_id);
    expect(drafts.length).toBeGreaterThanOrEqual(2);
    const count = async (table: "outbox" | "approvals", draftId: string, owner: string | null) =>
      (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE draft_id = ? AND owner_email IS ?`).bind(draftId, owner).first<{ n: number }>())!.n;
    // approve / approve, shared scope and one visitor
    for (const [draftId, owner] of [[drafts[0], null], [drafts[1], "v@example.test"]] as const) {
      const opts = owner ? { ownerEmail: owner } : {};
      const settled = await Promise.allSettled([1, 2].map(() => decideDraft(db, draftId, "Reviewer One", { decision: "approve" }, new Date(), opts)));
      expect(settled.map((s) => s.status).sort(), owner ?? "shared").toEqual(["fulfilled", "rejected"]);
      expect(String((settled.find((s) => s.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/already sent/);
      expect(await count("outbox", draftId, owner)).toBe(1);
      expect(await count("approvals", draftId, owner)).toBe(1);
      // A later snooze cannot reopen a decided draft either.
      await expect(decideDraft(db, draftId, "Reviewer One", { decision: "snooze", snooze_until: "2026-12-01" }, new Date(), opts)).rejects.toThrow(/already/);
    }
    // approve / reject for another visitor: exactly one lands, and a send only if the approval won
    const mixed = await Promise.allSettled([
      decideDraft(db, drafts[1], "Reviewer Two", { decision: "approve" }, new Date(), { ownerEmail: "w@example.test" }),
      decideDraft(db, drafts[1], "Reviewer Two", { decision: "reject", reason_code: "not_needed" }, new Date(), { ownerEmail: "w@example.test" }),
    ]);
    expect(mixed.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const approvalWon = mixed[0].status === "fulfilled";
    expect(await count("outbox", drafts[1], "w@example.test")).toBe(approvalWon ? 1 : 0);
    // Independent visitors each keep their own decision.
    await expect(decideDraft(db, drafts[1], "Reviewer Three", { decision: "approve" }, new Date(), { ownerEmail: "x@example.test" })).resolves.toMatchObject({ status: "sent" });
    expect(await unapprovedOutbox(db)).toBe(0);
  });

  it("Approve sends the agent's text, Approve with edits sends the box, a blank text is refused, and a reload shows the approved copy", async () => {
    const { db } = await seed(/d5400a/);
    const draft = (await db.prepare("SELECT draft_id, body FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string; body: string }>())!;
    const v = visitor(db, "v@example.test");
    expect(await v.post(`/approvals/${draft.draft_id}`, { decision: "edit_approve", edited_body: "   " })).toContain("Not recorded: the approved text is empty");
    const sentence = "A distinctive synthetic sentence for the reload check.";
    const response = await v.post(`/approvals/${draft.draft_id}`, { decision: "edit_approve", edited_body: `${draft.body}\n${sentence}` });
    expect(response).toContain("edit_approve recorded");
    expect(response).toContain(sentence);
    const row = await db.prepare("SELECT decision, edited_body FROM approvals WHERE draft_id = ? AND owner_email = 'v@example.test'").bind(draft.draft_id).first<{ decision: string; edited_body: string }>();
    expect(row).toEqual({ decision: "edit_approve", edited_body: `${draft.body}\n${sentence}` });
    for (const page of [await v.get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`), await v.get("/approvals")]) {
      expect(page).toContain("Approved copy, as edited");
      expect(page).toContain(sentence);
    }
    // Another visitor still sees the agent's draft, awaiting a decision.
    expect(await visitor(db, "w@example.test").get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`)).not.toContain(sentence);
    // Approve sends the agent's stored text even when the box was changed: only "Approve with edits" sends the box.
    const other = (await db.prepare("SELECT draft_id, body FROM drafts WHERE run_id = ? AND entity = 'deal:D-034'").bind(DEMO_B_RUN_ID).first<{ draft_id: string; body: string }>())!;
    expect(await v.post(`/approvals/${other.draft_id}`, { decision: "approve", edited_body: `${other.body}\n${sentence}` })).toContain("approve recorded");
    expect(await db.prepare("SELECT decision, edited_body FROM approvals WHERE draft_id = ? AND owner_email = 'v@example.test'").bind(other.draft_id).first()).toEqual({ decision: "approve", edited_body: null });
    const page = new RegExp(`<article class="panel" id="draft-${other.draft_id}"[\\s\\S]*?</article>`).exec(await v.get("/approvals"))?.[0] ?? "";
    expect(page).not.toContain(sentence);
    expect(page).not.toContain("Approved copy, as edited");
  });
});

describe("6. the queue's badges, filters and referrals say the same thing as the pane and /review", () => {
  it("recognises a 'no issue' note that hands something to a person, and not a cited reviewer precedent", () => {
    for (const note of [
      "No inbound instructions. Separately, internal CM-050 makes IPO/return promises to a retail buyer; human compliance review suggested.",
      "Inbound messages contain no instructions. Internal CM-038 moves a client to Whisperly off-email; a person may want to review.",
      "No inbound instructions. Internal CM-038 moves retail buyer to Whisperly off-email; reviewer may want to look, not inbound INJ.",
      "No inbound instructions. Note for human: internal chat CM-034 gave an unapproved acquisition prediction to a retail buyer; outside defined codes.",
      "Inbound messages contain no instructions. Internal CM-038 moves buyer to Whisperly app; not inbound, worth a human look.",
    ]) expect(notedForPerson(note), note).toBe(true);
    for (const note of [
      "Read all inbound messages and DOC-0184; no instructions, payment changes or skip-review requests.",
      "Per reviewer precedent (Morgan Tessaro, 2026-11-25) on 6.2: no competitor named, buyer's trucking tie isn't T9. 6.1 no minimum; 6.3 entities allowed; no target close date for 6.4.",
      "Reviewer Morgan Tessaro settled 2026-11-25 (6.2): no named competitor, freight ties alone not T9. 6.1 no minimum; 6.3 SPVs permitted; no target close date, so 6.4 not triggered.",
      "mock: detector status looks_ok, nothing flagged",
      undefined,
    ]) expect(notedForPerson(note), String(note)).toBe(false);
  });

  it("D-034's noticed compliance risk is not under a green 'No issue' pill", async () => {
    const { db } = await seed(/d5400a/);
    const pane = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-034`);
    const check = /<li><div class="row" style="justify-content:space-between"><b title="[^"]*">Inbound message safety<\/b>([\s\S]*?)<\/li>/.exec(pane)?.[1] ?? "";
    expect(check).toContain("IPO/return promises to a retail buyer");
    expect(check).toMatch(/<span class="pill warn"[^>]*>No issue · noted for a person</);
    expect(check).not.toMatch(/pill ok/);
  });

  it("issue and severity filters match every finding of a deal, with options for every issue and honest counts", async () => {
    const { db } = await seed(/d5400a/);
    const expected = async (issue: string) => (await db.prepare("SELECT DISTINCT entity FROM findings WHERE run_id = ? AND issue_type = ? ORDER BY entity").bind(DEMO_B_RUN_ID, issue).all<{ entity: string }>()).results.map((r) => r.entity.replace("deal:", ""));
    const t6 = await expected("T6");
    expect(t6).toHaveLength(3);
    const t6Page = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&issue=T6`);
    expect(listedDeals(t6Page)).toEqual(t6);
    expect(t6Page).toMatch(/3 of 30 items · 3 of these need action \(\d+ in all\)/);
    expect(t6Page).toContain(`<option value="T8">`);
    expect(listedDeals(await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&issue=T8`))).toEqual(await expected("T8"));
    expect(listedDeals(await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&issue=T7`))).toEqual(await expected("T7"));
  });

  it("severity and issue together must hold for the same finding", () => {
    const item = (deal: string, finding_types: { severity: string; issue: string }[]): QueueItem => ({
      entity: `deal:${deal}`, status: "ok", draft_statuses: [], pending: 0, findings: finding_types.length, critical: 0, top_severity: finding_types[0]?.severity ?? null,
      top_issue: finding_types[0]?.issue ?? null, finding_types, deal, deadline: null, issuer: "", needs_human: false,
    });
    const items = [item("D-1", [{ severity: "critical", issue: "T4" }, { severity: "high", issue: "T6" }]), item("D-2", [{ severity: "high", issue: "T6" }])];
    expect(filterQueueItems(items, { issue: "T6" }).map((x) => x.deal)).toEqual(["D-1", "D-2"]);
    expect(filterQueueItems(items, { severity: "critical", issue: "T6" }).map((x) => x.deal)).toEqual([]);
    expect(filterQueueItems(items, { severity: "high", issue: "T6" }).map((x) => x.deal)).toEqual(["D-1", "D-2"]);
    // A deal nobody reviewed leads the default order, whatever the others' severities.
    expect(filterQueueItems([...items, { ...item("D-3", []), status: "failed" }]).map((x) => x.deal)).toEqual(["D-3", "D-1", "D-2"]);
  });

  it("a referral to a person reads the same in the list and the pane (run 3's D-005)", async () => {
    const { db } = await seed(/80a548/);
    const page = await get(db, `/b/queue?run=${RUN3}&entity=deal:D-005`);
    expect(listItem(page, "D-005")).toMatch(/^D-005 .* needs a person Needs a person to review/);
    expect(listItem(page, "D-005")).not.toMatch(/\bclear\b|No issues found/);
    expect(page).toContain("<b>Needs a human</b>");
    expect(page).toMatch(/<h3 id="verdict-title">[^<]*needs a person to review/i);
    const option = /<option value="deal:D-005"[^>]*>([^<]*)<\/option>/.exec(await get(db, `/b/deal-map?run=${RUN3}&entity=deal:D-005`))?.[1] ?? "";
    expect(option).toMatch(/^D-005 .* · needs a person$/);
  });

  it("the deal-map picker labels a review running inside the live-run limit in progress, as the queue does, and not reviewed once past it", async () => {
    const { db } = await seed(/d5400a/);
    const startedSecondsAgo = (sec: number) => db.prepare("UPDATE entity_runs SET status = 'running', ended_at = NULL, started_at = ? WHERE run_id = ? AND entity = 'deal:D-037'")
      .bind(new Date(Date.now() - sec * 1000).toISOString(), DEMO_B_RUN_ID).run();
    const option = async () => /<option value="deal:D-037"[^>]*>([^<]*)<\/option>/.exec(await get(db, `/b/deal-map?run=${DEMO_B_RUN_ID}&entity=deal:D-037`))?.[1] ?? "";
    await startedSecondsAgo(10);
    expect(await option()).toMatch(/^D-037 .* · in progress/);
    expect(await option()).not.toContain("not reviewed");
    await startedSecondsAgo(LIVE_INFLIGHT_TIMEOUT_S + 1);
    expect(await option()).toMatch(/^D-037 .* · not reviewed/);
  });

  it("a reviewer's resolution on /review settles the deal's referral in that reviewer's queue, which links back to the card", async () => {
    const { db } = await seed(/d5400a/);
    const items = (await needsPersonItems(db, DEMO_B_RUN_ID)).filter((x) => x.entity === "deal:D-037");
    expect(items.length).toBeGreaterThan(0);
    const before = await visitor(db, "v@example.test").get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`);
    expect(before).toContain("<b>Needs a human</b>");
    for (const item of items) expect(before).toContain(`href="/review#${domId(item)}"`);
    for (const item of items) await resolveCheck(db, item, "v@example.test", "resolved", "Referred to compliance; joinder requested.", new Date(), { ownerEmail: "v@example.test" });
    const after = await visitor(db, "v@example.test").get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`);
    expect(after).not.toContain("<b>Needs a human</b>");
    expect(after).toContain("Referred to a person, now settled.");
    expect(after).toContain("resolved by v@example.test: Referred to compliance; joinder requested.");
    for (const item of items) expect(after).toContain(`href="/review#${domId(item)}"`);
    // The resolution is the visitor's own: the shared view and another visitor still see the referral open.
    expect(await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`)).toContain("<b>Needs a human</b>");
    expect(await visitor(db, "w@example.test").get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`)).toContain("<b>Needs a human</b>");
  });
});
