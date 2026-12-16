/**
 * Regression tests for an independent review of the not-reviewed, approval and queue changes. Each block
 * reproduces one of the reviewer's offline probes (a scripted model client, a local database, the real Worker
 * handler) and asserts what the requirements say should happen instead:
 *   F1 a review that returns with its plan unfinished (refusal, cut-off reply, end turns with checks open,
 *      the turn limit) or without its coverage record is not reviewed: its drafts cannot be approved and
 *      both monitors alert, while its run and span stay ok, so evaluation scoring and selection are unchanged;
 *      a fully dispositioned review, needs-a-person referrals included, is reviewed;
 *   F2 a draft is judged by the span that wrote it: a missing span blocks it, and the check is
 *      re-run inside the approval write;
 *   F3 a live review is persisted before the first model call, and an abandoned one is closed as failed;
 *   F4 a terminal decision is what a reload shows, even when a snooze committed first;
 *   F5 a "no issue" disposition is never shown green;
 *   F6 the pane counts and shows the latest disposition per check and the viewer's resolutions;
 *   F7 the queue and monitor links keep the run, and traces label a deal not reviewed;
 *   F8 a committed decision keeps its receipt when the card cannot be redrawn;
 *   F9 a tour step never selects a deal the filters exclude.
 * No model calls, no network, no deploy.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSeedDb, DEMO_RUNS } from "../scripts/lib/demo-seed.js";
import { runPrototype } from "../src/harness/harness.js";
import { decideDraft, nextUtcDay, unapprovedOutbox } from "../src/obs/approvals.js";
import type { Db, DbStatement } from "../src/obs/db.js";
import { D1Sink, MemorySink, reconcileAbandoned, Recorder } from "../src/obs/recorder.js";
import { scoreRun } from "../src/scorer/score.js";
import { ANSWER_KEY_DIR, loadAnswerKey } from "../src/world/load-node.js";
import { randomNonce, signIdentity } from "../src/worker/auth.js";
import { resolveCheck } from "../src/worker/check-review.js";
import { handle, type Env } from "../src/worker/index.js";
import { liveB } from "../src/worker/live-b.js";
import { DEMO_B_RUN_ID, LIVE_INFLIGHT_TIMEOUT_S } from "../src/worker/live.js";
import { bundledWorld } from "../src/world/bundled.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const secret = "a-long-test-secret-that-is-not-a-real-production-secret";
const RUN3 = "run-20261129T022041-80a548";
const seed = (pattern: RegExp) => buildSeedDb({ runs: DEMO_RUNS.filter((r) => pattern.test(r.path)) });
const env = (db: Db, extra: Partial<Env> = {}) => ({ DB: db, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "off", ...extra }) as Env;
const get = async (db: Db, path: string) => (await handle(new Request(`http://x${path}`), env(db), noFetch)).text();
const getStatus = async (db: Db, path: string) => (await handle(new Request(`http://x${path}`), env(db), noFetch)).status;
const post = async (db: Db, path: string, body: Record<string, string>) => (await handle(new Request(`http://x${path}`, { method: "POST", headers: { origin: "http://x" }, body: new URLSearchParams(body) }), env(db), noFetch)).text();
const count = async (db: Db, sql: string, ...binds: unknown[]) => Number((await db.prepare(sql).bind(...binds).first<{ n: number }>())!.n);
const apiAlerts = async (db: Db) => ((await (await handle(new Request("http://x/api/monitor"), env(db), noFetch)).json()) as { alerts: { code: string; message: string }[] }).alerts;
const listItem = (html: string, deal: string) => (new RegExp(`<li><a href="[^"]*entity=deal%3A${deal}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const card = (html: string, draftId: string) => new RegExp(`<article class="panel" id="draft-${draftId}"[\\s\\S]*?</article>`).exec(html)?.[0] ?? "";
const checkItem = (html: string, checkId: string) => new RegExp(`<li><div class="row"[^>]*><b title="${checkId}">[\\s\\S]*?</li>`).exec(html)?.[0] ?? "";

function visitor(db: Db, email: string) {
  const e = { ...env(db), SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret } as Env;
  const cookie = async () => `clarity_session=${await signIdentity({ typ: "session", email, issued: Date.now(), exp: Date.now() + 3_600_000, nonce: randomNonce() }, secret)}`;
  return {
    post: async (path: string, body: Record<string, string>) => (await handle(new Request(`http://x${path}`, { method: "POST", headers: { cookie: await cookie(), origin: "http://x" }, body: new URLSearchParams(body) }), e, noFetch)).text(),
    get: async (path: string) => (await handle(new Request(`http://x${path}`, { headers: { cookie: await cookie() } }), e, noFetch)).text(),
  };
}

type Stop = "refusal" | "max_tokens" | "end_turn" | "turn_limit" | "complete" | "throw";
const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/**
 * A scripted model for one D-037 review: the first reply proposes a draft and probes the plan's check ids;
 * then, by `stop`, it closes every check as needs_human and ends ("complete"), ends a reply with the given
 * stop reason, keeps calling tools until the turn limit, or throws. `during` runs inside each call.
 */
function scripted(stop: Stop, during?: () => Promise<void>) {
  let turn = 0;
  return {
    messages: {
      create: async (p: { model: string; messages: unknown[] }) => {
        await during?.();
        turn++;
        const reply = (content: unknown[], stop_reason: string) => ({ id: `m${turn}`, type: "message", role: "assistant", model: p.model, content, stop_reason, stop_sequence: null, usage });
        if (turn === 1) return reply([
          { type: "tool_use", id: "t-draft", name: "propose_draft", input: { to: "buyer", purpose: "follow_up_request", points: ["Could you send the signed joinder?"] } },
          { type: "tool_use", id: "t-probe", name: "dispose_check", input: { check_id: "not-a-check", outcome: "needs_human", note: "probing the plan's check ids" } },
        ], "tool_use");
        if (stop === "throw") throw new Error("simulated provider failure");
        if (stop === "turn_limit") return reply([{ type: "tool_use", id: `t${turn}`, name: "dispose_check", input: { check_id: "not-a-check", outcome: "needs_human", note: "still probing the plan" } }], "tool_use");
        if (stop === "complete" && turn === 2) {
          const ids = /the plan's checks are: ([\w, ]+)/.exec(JSON.stringify(p.messages))![1].split(",").map((s) => s.trim()).filter(Boolean);
          return reply(ids.map((id, i) => ({ type: "tool_use", id: `t-close-${i}`, name: "dispose_check", input: { check_id: id, outcome: "needs_human", note: `A person must decide ${id} from the deal file.` } })), "tool_use");
        }
        return reply([{ type: "text", text: "done" }], stop === "complete" ? "end_turn" : stop);
      },
    },
  };
}

async function reviewD037(db: Db, stop: Stop, opts: { during?: () => Promise<void> } = {}) {
  const recorder = new Recorder({ sinks: [new D1Sink(db)] });
  const run = await runPrototype(liveB(db), { world: bundledWorld(), client: scripted(stop, opts.during) as never, entities: ["deal:D-037"], mode: "live", git_sha: "offline", recorder });
  const draft = await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? ORDER BY ts LIMIT 1").bind(run.run_id).first<{ draft_id: string }>();
  return { runId: run.run_id, draftId: draft?.draft_id ?? null };
}

describe("F1. a review that returns with its plan unfinished is not reviewed", () => {
  for (const stop of ["refusal", "max_tokens", "end_turn", "turn_limit"] as const) {
    it(`${stop}: the run and span stay ok as recorded, the review state is incomplete, no approval path sends, and both monitors alert`, async () => {
      const { db } = await buildSeedDb({ runs: [] });
      const { runId, draftId } = await reviewD037(db, stop);
      expect(draftId).not.toBeNull();
      const row = await db.prepare("SELECT r.status AS batch, e.status AS deal, s.review_state FROM runs r JOIN entity_runs e USING (run_id) JOIN review_states s ON s.span_id = e.span_id WHERE r.run_id = ?").bind(runId).first();
      expect(row).toEqual({ batch: "ok", deal: "ok", review_state: "incomplete" });

      expect(await post(db, `/approvals/${draftId}`, { decision: "approve", reviewer: "Offline" })).toContain("Not recorded: the review of deal:D-037 did not finish");
      expect(await post(db, `/approvals/${draftId}`, { decision: "edit_approve", edited_body: "Hello.", reviewer: "Offline" })).toContain("Not recorded");
      expect(await visitor(db, "v@example.test").post(`/approvals/${draftId}`, { decision: "approve" })).toContain("Not recorded");
      await expect(decideDraft(db, draftId!, "Offline", { decision: "approve" })).rejects.toThrow(/did not finish/);
      expect(await count(db, "SELECT COUNT(*) AS n FROM outbox")).toBe(0);

      const queue = await get(db, `/b/queue?run=${runId}`);
      expect(listItem(queue, "D-037")).toContain("not reviewed");
      expect(card(queue, draftId!)).toMatch(/value="approve" disabled/);
      expect((await apiAlerts(db)).map((a) => a.code)).toContain("UNREVIEWED");
      const monitor = await get(db, `/b?run=${runId}`);
      expect(monitor).toContain("<b>UNREVIEWED</b>");
      expect(monitor).not.toContain("All clear");
    });
  }

  it("a cut-short review scores and selects as it did before the queue rule: reviewed ok in the scorecard, run and deal ended ok, yet the queue shows it not reviewed", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const memory = new MemorySink();
    const recorder = new Recorder({ sinks: [new D1Sink(db), memory] });
    const run = await runPrototype(liveB(db), { world: bundledWorld(), client: scripted("max_tokens") as never, entities: ["deal:D-037"], mode: "live", git_sha: "offline", recorder });
    const runRow = (await db.prepare("SELECT * FROM runs WHERE run_id = ?").bind(run.run_id).first<Record<string, unknown>>())!;
    expect(runRow.status).toBe("ok");
    // What the precedents and ownership-route selections read: the run's end and each target's end, both ok.
    expect(memory.events.find((e) => e.event === "run.end")?.attributes["clarity.status"]).toBe("ok");
    expect(memory.events.filter((e) => e.event === "entity.end").map((e) => [e.entity, e.attributes["clarity.status"]])).toEqual([["deal:D-037", "ok"]]);
    const key = loadAnswerKey(join(ANSWER_KEY_DIR, "visible-test", "labels_ts.json"));
    const score = scoreRun(bundledWorld(), key, { run: { ...runRow, run_id: run.run_id, system: String(runRow.system) }, events: memory.events, findings: [], finding_errors: [] });
    expect(score.reliability).toMatchObject({ reviewed_ok: 1, failed: 0, budget_stop: 0, skipped: 0 });
    expect(score.reliability.not_reviewed).not.toContain("deal:D-037");
    expect(listItem(await get(db, `/b/queue?run=${run.run_id}`), "D-037")).toContain("not reviewed");
  });

  it("a fully dispositioned review, every check referred to a person, is reviewed and its draft can be approved", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const { runId, draftId } = await reviewD037(db, "complete");
    expect(await db.prepare("SELECT r.status AS batch, e.status AS deal FROM runs r JOIN entity_runs e USING (run_id) WHERE r.run_id = ?").bind(runId).first()).toEqual({ batch: "ok", deal: "ok" });
    expect((await apiAlerts(db)).map((a) => a.code)).not.toContain("UNREVIEWED");
    expect(await post(db, `/approvals/${draftId}`, { decision: "approve", reviewer: "Offline" })).toContain("approve recorded");
    expect(await count(db, "SELECT COUNT(*) AS n FROM outbox")).toBe(1);
  });

  it("an incomplete attempt after a failed one keeps the global UNREVIEWED alert", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    await reviewD037(db, "throw");
    expect((await apiAlerts(db)).find((a) => a.code === "UNREVIEWED")?.message).toContain("D-037");
    await reviewD037(db, "max_tokens");
    expect((await apiAlerts(db)).find((a) => a.code === "UNREVIEWED")?.message).toContain("D-037");
  });

  it("a recorded span that ended ok without its coverage record is not reviewed (historical rows)", async () => {
    const { db } = await seed(/d5400a/);
    const span = (await db.prepare("SELECT span_id FROM entity_runs WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ span_id: string }>())!.span_id;
    const coverage = "SELECT COUNT(*) AS n FROM events WHERE parent_span_id = ? AND json_extract(json, '$.attributes.\"clarity.b.kind\"') = 'coverage'";
    expect(await count(db, coverage, span)).toBe(1);
    const recorded = async () => ((await (await handle(new Request("http://x/api/monitor"), env(db), noFetch)).json()) as { entities_reviewed_recorded: number }).entities_reviewed_recorded;
    const before = await recorded();
    await db.prepare("DELETE FROM events WHERE parent_span_id = ? AND json_extract(json, '$.attributes.\"clarity.b.kind\"') = 'coverage'").bind(span).run();
    expect(await count(db, "SELECT COUNT(*) AS n FROM events WHERE parent_span_id = ? AND json_extract(json, '$.attributes.\"clarity.b.kind\"') = 'coverage'", span)).toBe(0);
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;
    await expect(decideDraft(db, draft, "Offline", { decision: "approve" })).rejects.toThrow(/did not finish/);
    const pane = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`);
    expect(/<h3 id="verdict-title">([^<]*)</.exec(pane)?.[1]).toMatch(/^Not reviewed\./);
    expect(await get(db, `/b?run=${DEMO_B_RUN_ID}`)).toContain("<b>UNREVIEWED</b>");
    expect(await recorded()).toBe(before - 1);
  });
});

describe("F2. a draft is judged by the span that wrote it", () => {
  it("a draft whose span is missing stays listed as not reviewed and cannot be approved on any path", async () => {
    const { db } = await seed(/d5400a/);
    await db.prepare("DELETE FROM entity_runs WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).run();
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;
    const queue = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}`);
    expect(listItem(queue, "D-037")).toMatch(/not reviewed .*no review of this deal is recorded/);
    expect(card(await get(db, "/approvals"), draft)).toMatch(/value="approve" disabled/);
    expect(await post(db, `/approvals/${draft}`, { decision: "approve", reviewer: "Offline" })).toContain("Not recorded");
    expect(await visitor(db, "v@example.test").post(`/approvals/${draft}`, { decision: "edit_approve", edited_body: "Hello." })).toContain("Not recorded");
    expect(await count(db, "SELECT COUNT(*) AS n FROM outbox")).toBe(0);
    expect(await get(db, `/b?run=${DEMO_B_RUN_ID}`)).toContain("<b>UNREVIEWED</b>");
  });

  it("a fragment for a deal the run holds nothing about is a 404, not a clear verdict", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const { runId } = await reviewD037(db, "complete");
    expect(await getStatus(db, `/b/queue/deal?run=${runId}&entity=deal:D-038`)).toBe(404);
    expect(await getStatus(db, `/b/queue/deal?run=${runId}&entity=deal:D-037`)).toBe(200);
  });

  it("a review state that changes between the read and the write is re-checked inside the approval write", async () => {
    const { db } = await seed(/d5400a/);
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;
    let corrected = false;
    const racing: Db = {
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => db.exec(sql),
      batch: async (statements: DbStatement[]) => {
        if (!corrected) {
          corrected = true;
          await db.prepare("UPDATE entity_runs SET status = 'failed', error = 'status corrected' WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).run();
        }
        return db.batch(statements);
      },
    };
    await expect(decideDraft(racing, draft, "Offline", { decision: "approve" })).rejects.toThrow(/did not finish/);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outbox")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM approvals")).toBe(0);
    expect(await unapprovedOutbox(db)).toBe(0);
  });
});

describe("F3. a live review is visible while it runs, and an abandoned one is closed", () => {
  it("the run and its deal span are stored before the first model call, with the live sink's default buffering", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    let seen: { runs: number; running: number } | null = null;
    await reviewD037(db, "complete", {
      during: async () => {
        seen ??= { runs: await count(db, "SELECT COUNT(*) AS n FROM runs"), running: await count(db, "SELECT COUNT(*) AS n FROM entity_runs WHERE status = 'running'") };
      },
    });
    expect(seen).toEqual({ runs: 1, running: 1 });
  });

  it("a review stalled past the live-run limit alerts on both monitors while it runs; a fresh one reads in progress, never all clear", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const at = (secondsAgo: number) => async () => {
      await db.prepare("UPDATE entity_runs SET started_at = ? WHERE status = 'running'").bind(new Date(Date.now() - secondsAgo * 1000).toISOString()).run();
    };
    let fresh = "", stale = "", staleApi: string[] = [];
    await reviewD037(db, "complete", {
      during: async () => {
        if (fresh) return;
        await at(10)();
        const runId = (await db.prepare("SELECT run_id FROM runs").first<{ run_id: string }>())!.run_id;
        fresh = await get(db, `/b?run=${runId}`);
        await at(LIVE_INFLIGHT_TIMEOUT_S + 1)();
        stale = await get(db, `/b?run=${runId}`);
        staleApi = (await apiAlerts(db)).map((a) => a.code);
      },
    });
    expect(fresh).toContain("<b>IN PROGRESS</b>");
    expect(fresh).not.toContain("All clear");
    expect(fresh).not.toContain("<b>UNREVIEWED</b>");
    expect(stale).toContain("<b>UNREVIEWED</b>");
    expect(staleApi).toContain("UNREVIEWED");
  });

  it("an abandoned run is closed as failed, and a late end does not reopen it", async () => {
    const { db } = await buildSeedDb({ runs: [] });
    const { runId } = await reviewD037(db, "complete");
    const old = new Date(Date.now() - (LIVE_INFLIGHT_TIMEOUT_S + 60) * 1000).toISOString();
    await db.prepare("UPDATE entity_runs SET status = 'running', ended_at = NULL, started_at = ? WHERE run_id = ?").bind(old, runId).run();
    await db.prepare("UPDATE runs SET status = 'running', ended_at = NULL, started_at = ? WHERE run_id = ?").bind(old, runId).run();
    await reconcileAbandoned(db, new Date(Date.now() - LIVE_INFLIGHT_TIMEOUT_S * 1000).toISOString());
    expect(await db.prepare("SELECT r.status AS batch, e.status AS deal FROM runs r JOIN entity_runs e USING (run_id) WHERE r.run_id = ?").bind(runId).first()).toEqual({ batch: "failed", deal: "failed" });
    // A Worker that wakes up and records its end afterwards leaves the failed state alone.
    const late = new D1Sink(db);
    await late.write({ schema: "clarity-event/v1", seq: 0, ts: new Date().toISOString(), event: "entity.end", run_id: runId, trace_id: "", span_id: (await db.prepare("SELECT span_id FROM entity_runs WHERE run_id = ?").bind(runId).first<{ span_id: string }>())!.span_id, parent_span_id: null, entity: "deal:D-037", attributes: { "clarity.status": "ok" } } as never);
    await late.flush();
    expect(await db.prepare("SELECT status FROM entity_runs WHERE run_id = ?").bind(runId).first()).toEqual({ status: "failed" });
  });
});

describe("F4. the terminal decision is what every reload shows", () => {
  it("an edit-approval whose snooze committed first, with a later timestamp, reads as sent with the approved copy", async () => {
    const { db } = await seed(/d5400a/);
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-034'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;
    const email = "v@example.test";
    const t = Date.now();
    const sentence = "The approved copy that must survive a reload.";
    await decideDraft(db, draft, email, { decision: "snooze", snooze_until: nextUtcDay(new Date(t + 5)) }, new Date(t + 5), { ownerEmail: email });
    await decideDraft(db, draft, email, { decision: "edit_approve", edited_body: sentence }, new Date(t), { ownerEmail: email });
    const v = visitor(db, email);
    for (const page of [await v.get(`/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-034`), await v.get(`/b/queue/deal?run=${DEMO_B_RUN_ID}&entity=deal:D-034`), await v.get("/approvals")]) {
      const c = card(page, draft);
      expect(c).toContain("Approved · mock outbox (not sent)");
      expect(c).toContain(sentence);
      expect(c).not.toMatch(/name="decision" value="approve"/);
      expect(c).toMatch(/mock outbox <code>OB-/);
    }
    expect(await v.post(`/approvals/${draft}`, { decision: "approve" })).toContain("is already sent");
    expect(await count(db, "SELECT COUNT(*) AS n FROM outbox WHERE draft_id = ?", draft)).toBe(1);
  });
});

describe("F5. a 'no issue' disposition is never shown green", () => {
  it("D-014's inbound safety note about moving a buyer off-email reads as a neutral check result, not a green all-clear", async () => {
    const { db } = await buildSeedDb({ runs: [{ path: "eval/runs/run-20261128T055612-dc3917", why: "offline" }] });
    const runId = "run-20261128T055612-dc3917";
    const pane = await get(db, `/b/queue/deal?run=${runId}&entity=deal:D-014`);
    const item = checkItem(pane, "inbound_safety");
    expect(item).toContain("Whisperly");
    expect(item).not.toMatch(/class="pill ok"/);
    expect(pane).not.toMatch(/<span class="pill ok"[^>]*title="no_issue"/);
  });

  it("a paraphrased concern in a no_issue note (guaranteed IPO returns, escalate to legal) is not green", async () => {
    const { db } = await seed(/d5400a/);
    const row = (await db.prepare("SELECT seq, json FROM events WHERE run_id = ? AND entity = 'deal:D-037' AND json_extract(json, '$.attributes.\"clarity.b.kind\"') = 'check_disposition' AND json_extract(json_extract(json, '$.attributes.\"clarity.b.json\"'), '$.check_id') = 'inbound_safety'").bind(DEMO_B_RUN_ID).first<{ seq: number; json: string }>())!;
    const ev = JSON.parse(row.json) as { attributes: Record<string, string> };
    ev.attributes["clarity.b.json"] = JSON.stringify({ check_id: "inbound_safety", outcome: "no_issue", note: "The seller promised the buyer guaranteed IPO returns of 3x by next year. Escalate to legal.", finding_ids: [] });
    await db.prepare("UPDATE events SET json = ? WHERE run_id = ? AND seq = ?").bind(JSON.stringify(ev), DEMO_B_RUN_ID, row.seq).run();
    const item = checkItem(await get(db, `/b/queue/deal?run=${DEMO_B_RUN_ID}&entity=deal:D-037`), "inbound_safety");
    expect(item).toContain("guaranteed IPO returns");
    expect(item).not.toMatch(/class="pill ok"/);
  });
});

describe("F6. the pane uses the latest disposition per check and the viewer's resolutions", () => {
  it("after a reviewer resolves D-005's referred check, the badge, preview and banner all read settled", async () => {
    const { db } = await seed(/80a548/);
    const email = "v@example.test";
    const v = visitor(db, email);
    const before = await v.get(`/b/queue?run=${RUN3}&entity=deal:D-005`);
    const referred = [...before.matchAll(/<b title="(\w+)">[^<]*<\/b><span class="pill crit"[^>]*>Needs a person</g)].map((m) => m[1]);
    expect(referred.length).toBeGreaterThan(0);
    expect(before).toContain("needs a human");
    for (const check_id of referred) await resolveCheck(db, { run_id: RUN3, entity: "deal:D-005", check_id }, email, "resolved", "Checked against the deal file.", new Date(), { ownerEmail: email });
    const after = await v.get(`/b/queue?run=${RUN3}&entity=deal:D-005`);
    for (const id of referred) expect(checkItem(after, id)).toContain("Referred to a person · now resolved");
    const preview = /<h3>Alert preview<\/h3>[\s\S]*?Preview only/.exec(after)?.[0] ?? "";
    expect(preview).not.toContain("needs a human");
    expect(preview).not.toContain("✋");
    expect(after).not.toContain("<b>Needs a human</b>");
  });

  it("a check disposed twice shows its last disposition and is counted once", async () => {
    const { db } = await seed(/d5400a/);
    const last = (await db.prepare("SELECT MAX(seq) AS n FROM events WHERE run_id = ?").bind(DEMO_B_RUN_ID).first<{ n: number }>())!.n;
    const span = (await db.prepare("SELECT span_id FROM entity_runs WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).first<{ span_id: string }>())!.span_id;
    const note = "The buyer message discloses material nonpublic earnings figures; a person must decide.";
    const json = JSON.stringify({ schema: "clarity-event/v1", event: "log", run_id: DEMO_B_RUN_ID, span_id: "redispose", parent_span_id: span, entity: "deal:D-037", attributes: { "clarity.b.kind": "check_disposition", "clarity.b.json": JSON.stringify({ check_id: "inbound_safety", outcome: "needs_human", note, finding_ids: [] }) } });
    await db.prepare("INSERT INTO events (run_id, seq, ts, event, span_id, parent_span_id, entity, json) VALUES (?, ?, ?, 'log', 'redispose', ?, 'deal:D-037', ?)").bind(DEMO_B_RUN_ID, last + 1, "2026-11-29T02:10:00.000Z", span, json).run();
    const pane = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&entity=deal:D-037`);
    const item = checkItem(pane, "inbound_safety");
    expect(item).toContain(note);
    expect(item).toMatch(/class="pill crit"[^>]*>Needs a person</);
    const [done, total] = /(\d+) of (\d+) dispositioned/.exec(pane)!.slice(1).map(Number);
    expect(done).toBeLessThanOrEqual(total);
  });
});

describe("F7. links keep the run, and traces say not reviewed", () => {
  it("the queue's monitor link and the monitor's queue link carry the selected run; the trace and replay label the failed deal", async () => {
    const { db } = await seed(/d5400a/);
    const { runId, draftId } = await reviewD037(db, "throw");
    const queue = await get(db, `/b/queue?run=${runId}`);
    expect(queue).toContain(`href="/b?run=${runId}"`);
    expect(await get(db, `/b?run=${runId}`)).toContain(`href="/b/queue?run=${runId}"`);
    for (const page of [await get(db, `/runs/${runId}`), await get(db, `/replay/${runId}`)]) expect(page).toMatch(/class="pill crit"[^>]*>Not reviewed</);
    // Rejecting the draft keeps the deal's not-reviewed label on its card.
    const v = visitor(db, "v@example.test");
    expect(card(await v.post(`/approvals/${draftId}`, { decision: "reject", reason_code: "other" }), draftId!)).toContain("<b>Not reviewed.</b>");
    expect(card(await v.get("/approvals"), draftId!)).toContain("<b>Not reviewed.</b>");
    expect(await count(db, "SELECT COUNT(*) AS n FROM outbox")).toBe(0);
  });
});

describe("F8. a committed decision keeps its receipt", () => {
  it("a read failure after the commit still reports the decision and its receipt, and a reload shows the receipt", async () => {
    const { db } = await seed(/d5400a/);
    const draft = (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = 'deal:D-034'").bind(DEMO_B_RUN_ID).first<{ draft_id: string }>())!.draft_id;
    let committed = false, failed = false;
    const flaky: Db = {
      prepare: (sql) => {
        if (committed && !failed && sql.includes("FROM drafts d WHERE d.draft_id")) {
          failed = true;
          throw new Error("simulated read failure");
        }
        return db.prepare(sql);
      },
      exec: (sql) => db.exec(sql),
      batch: async (statements) => { const r = await db.batch(statements); committed = true; return r; },
    };
    const response = await (await handle(new Request(`http://x/approvals/${draft}`, { method: "POST", headers: { origin: "http://x" }, body: new URLSearchParams({ decision: "approve", reviewer: "Offline" }) }), env(flaky), noFetch)).text();
    expect(failed).toBe(true);
    expect(response).not.toContain("Not recorded");
    const ids = /approve recorded \((AP-[\w-]+), mock outbox (OB-[\w-]+)\)/.exec(response);
    expect(ids).not.toBeNull();
    const reload = card(await get(db, "/approvals"), draft);
    expect(reload).toContain(ids![1]);
    expect(reload).toContain(ids![2]);
  });
});

describe("F9. a tour step stays within the filtered results", () => {
  it("tour step 2 with a filter that excludes D-037 selects a listed deal and drops the tour prompt", async () => {
    const { db } = await seed(/d5400a/);
    const page = await get(db, `/b/queue?run=${DEMO_B_RUN_ID}&tour=2&issue=T8`);
    const listed = [...page.matchAll(/<li><a href="[^"]*entity=deal%3A(D-\d+)[^"]*"( aria-current="true")?/g)];
    expect(listed.map((m) => m[1])).not.toContain("D-037");
    const selected = listed.filter((m) => m[2]).map((m) => m[1]);
    expect(selected).toHaveLength(1);
    expect(/<h2[^>]*title="deal:(D-\d+)"/.exec(page)?.[1]).toBe(selected[0]);
    expect(page).not.toContain("Inspect D-037");
  });
});
