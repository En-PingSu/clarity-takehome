/**
 * Workflow on the selected deal of the approval queue (src/worker/deal-work.ts, migrations/0016_deal_work.sql),
 * from an independent review's probes on the committed demo seed:
 *   - a draft snooze needed no date and never ended: a blank date was accepted, and a snooze whose date had
 *     passed still read "snoozed";
 *   - a deal had no owner, next action, due date or snooze of its own, apart from the agent's output;
 *   - the agent's own snooze of D-015 (until 1 December, a day after the run's date) counted as open work.
 * The clock is the UTC day. No model calls, no network, no deploy.
 */
import { describe, expect, it } from "vitest";
import { buildSeedDb, DEMO_RUNS } from "../scripts/lib/demo-seed.js";
import { decideDraft, nextUtcDay, snoozeDateProblem, utcToday } from "../src/obs/approvals.js";
import type { Db } from "../src/obs/db.js";
import { randomNonce, signIdentity } from "../src/worker/auth.js";
import { dealWorkProblems, saveDealWork, workState } from "../src/worker/deal-work.js";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { monitorSnapshot } from "../src/worker/queries.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const secret = "a-long-test-secret-that-is-not-a-real-production-secret";
const seed = () => buildSeedDb({ runs: DEMO_RUNS.filter((r) => r.path.endsWith(DEMO_B_RUN_ID)) });
const env = (db: Db, extra: Partial<Env> = {}) => ({ DB: db, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "off", ...extra }) as Env;
const queue = (entity = "deal:D-037") => `/b/queue?run=${DEMO_B_RUN_ID}&entity=${encodeURIComponent(entity)}`;
const get = async (db: Db, path: string) => (await handle(new Request(`http://x${path}`), env(db), noFetch)).text();
const post = (db: Db, path: string, body: Record<string, string>, e: Env = env(db), headers: Record<string, string> = {}) =>
  handle(new Request(`http://x${path}`, { method: "POST", headers: { origin: "http://x", ...headers }, body: new URLSearchParams(body) }), e, noFetch);
const count = async (db: Db, sql: string, ...binds: unknown[]) => Number((await db.prepare(sql).bind(...binds).first<{ n: number }>())!.n);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const listItem = (html: string, deal: string) => text(new RegExp(`<li><a href="[^"]*entity=deal%3A${deal}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "");
const snoozedGroup = (html: string) => /<li class="queue-clear queue-waiting">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";
const needAction = (html: string) => Number(/(\d+) need action/.exec(html)?.[1] ?? NaN);
const workPanel = (html: string) => /<section class="panel deal-work"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
const draftOf = async (db: Db, entity: string) => (await db.prepare("SELECT draft_id FROM drafts WHERE run_id = ? AND entity = ? ORDER BY ts LIMIT 1").bind(DEMO_B_RUN_ID, entity).first<{ draft_id: string }>())!.draft_id;
const work = (over: Record<string, string> = {}) => ({ run: DEMO_B_RUN_ID, entity: "deal:D-037", assignee: "Sara", next_action: "Confirm the waiver with the deal owner", due_date: "2027-01-08", snooze_until: "", reviewer: "Sara", ...over });

function visitor(db: Db, email: string) {
  const e = env(db, { SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret });
  const cookie = async () => `clarity_session=${await signIdentity({ typ: "session", email, issued: Date.now(), exp: Date.now() + 3_600_000, nonce: randomNonce() }, secret)}`;
  return {
    post: async (path: string, body: Record<string, string>) => post(db, path, body, e, { cookie: await cookie() }),
    get: async (path: string) => (await handle(new Request(`http://x${path}`, { headers: { cookie: await cookie() } }), e, noFetch)).text(),
  };
}

describe("draft snooze: a real date, and the draft comes back on it", () => {
  it("refuses a blank, malformed, past or same-day date", async () => {
    const now = new Date("2026-12-16T12:00:00Z");
    expect(snoozeDateProblem("", now)).toMatch(/needs a date/);
    expect(snoozeDateProblem("2026-02-30", now)).toMatch(/needs a date/);
    expect(snoozeDateProblem("2026-12-16", now)).toMatch(/after today \(2026-12-16, UTC\)/);
    expect(snoozeDateProblem("2026-12-17", now)).toBeNull();
    const { db } = await seed();
    const draft = await draftOf(db, "deal:D-037");
    await expect(decideDraft(db, draft, "Sara", { decision: "snooze", snooze_until: "" })).rejects.toThrow(/needs a date/);
    expect(await count(db, "SELECT COUNT(*) AS n FROM approvals")).toBe(0);
    const card = await (await post(db, `/approvals/${draft}`, { decision: "snooze", snooze_until: "", reviewer: "Sara" })).text();
    expect(card).toMatch(/Not recorded: a snooze needs a date/);
  });

  it("shows a snooze with its date while it holds, and awaiting approval again once the date has come, in the shared view and a visitor's", async () => {
    const { db } = await seed();
    const draft = await draftOf(db, "deal:D-037");
    const awaiting = async () => (await monitorSnapshot(db, { monthly_cap_usd: 25, daily_live_run_limit: 10, entities: ["deal:D-037"], replay_demo: true })).pending_approvals;
    const before = await awaiting();
    await decideDraft(db, draft, "Sara", { decision: "snooze", snooze_until: nextUtcDay() });
    expect(await awaiting()).toBe(before - 1);
    let page = await get(db, queue());
    expect(page).toContain(`Snoozed until ${nextUtcDay()} (UTC)`);
    expect(page).toMatch(new RegExp(`id="draft-${draft}"[\\s\\S]*?title="snoozed"`));
    // The same snooze, recorded with a date that has since come (as a later day would see it).
    await db.prepare("UPDATE approvals SET snooze_until = ? WHERE draft_id = ?").bind(utcToday(), draft).run();
    page = await get(db, queue());
    expect(page).toMatch(new RegExp(`id="draft-${draft}"[\\s\\S]*?title="pending_approval"`));
    expect(page).not.toContain("Snoozed until");
    expect(await awaiting()).toBe(before);

    const v = visitor(db, "v@example.test");
    expect(await (await v.post(`/approvals/${draft}`, { decision: "snooze", snooze_until: nextUtcDay() })).text()).toMatch(/snooze recorded/);
    expect(await v.get(queue())).toMatch(new RegExp(`id="draft-${draft}"[\\s\\S]*?title="snoozed"`));
    await db.prepare("UPDATE approvals SET snooze_until = '2000-01-01' WHERE owner_email = 'v@example.test'").run();
    expect(await v.get(queue())).toMatch(new RegExp(`id="draft-${draft}"[\\s\\S]*?title="pending_approval"`));
  });
});

describe("your work on the selected deal", () => {
  it("records an owner, next action and due date apart from the agent's output, and shows them in the pane and the list", async () => {
    const { db } = await seed();
    const before = await get(db, queue());
    const verdict = /<section id="queue-verdict"[\s\S]*?<\/section>/.exec(before)?.[0];
    const rows = async () => [await count(db, "SELECT COUNT(*) AS n FROM findings"), await count(db, "SELECT COUNT(*) AS n FROM drafts"), await count(db, "SELECT COUNT(*) AS n FROM approvals")];
    const agentRows = await rows();
    expect(workPanel(before)).toMatch(/no work recorded/);
    expect(text(workPanel(before))).toContain("the agent never reads this, and it changes no finding, draft or verdict");

    const res = await post(db, "/b/queue/work", work());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${queue()}#work`);
    const page = await get(db, queue());
    expect(text(workPanel(page))).toMatch(/Owner Sara · next: Confirm the waiver with the deal owner · due 2027-01-08/);
    expect(listItem(page, "D-037")).toContain("Yours: owner Sara · due 2027-01-08");
    // The agent's output is untouched: same verdict, same findings, drafts and decisions.
    expect(/<section id="queue-verdict"[\s\S]*?<\/section>/.exec(page)?.[0]).toBe(verdict);
    expect(await rows()).toEqual(agentRows);
    expect(await count(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'deal_work.save'")).toBe(1);
    // A later save is a new row; the latest is what shows.
    await post(db, "/b/queue/work", work({ assignee: "Akshay", due_date: "2026-12-01" }));
    expect(listItem(await get(db, queue()), "D-037")).toContain("Yours: owner Akshay · overdue 2026-12-01");
    expect(await count(db, "SELECT COUNT(*) AS n FROM deal_work")).toBe(2);
    await expect(db.prepare("UPDATE deal_work SET assignee = 'x'").run()).rejects.toThrow(/append-only/);
  });

  it("refuses a bad due date, a past snooze, a multi-line field or a deal the run does not hold, and writes nothing", async () => {
    const { db } = await seed();
    for (const [over, why] of [
      [{ due_date: "2027-13-01" }, /due date: a date/],
      [{ snooze_until: utcToday() }, /a snooze date must be after today/],
      [{ next_action: "line one\nline two" }, /next action: one line/],
      [{ entity: "deal:D-999" }, /no deal deal:D-999/],
      [{ run: "run-nope" }, /not a run the approval queue shows/],
      [{ reviewer: "" }, /a named reviewer is required/],
    ] as [Record<string, string>, RegExp][]) {
      const res = await post(db, "/b/queue/work", work(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(await res.text()).toMatch(why);
    }
    expect(await count(db, "SELECT COUNT(*) AS n FROM deal_work")).toBe(0);
    expect(dealWorkProblems({ assignee: "x".repeat(121) })).toEqual(["owner: at most 120 characters"]);
  });

  it("takes a snoozed deal off the work list until its date and brings it back on that day", async () => {
    const { db } = await seed();
    const before = await get(db, queue("deal:D-034"));
    const open = needAction(before);
    expect(listItem(before, "D-037")).not.toBe("");
    expect(snoozedGroup(before)).not.toContain("D-037");

    await post(db, "/b/queue/work", work({ snooze_until: nextUtcDay() }));
    const snoozed = await get(db, queue("deal:D-034"));
    expect(needAction(snoozed)).toBe(open - 1);
    expect(snoozedGroup(snoozed)).toContain("D-037");
    expect(listItem(snoozed, "D-037")).toContain(`snoozed until ${nextUtcDay()}`);
    expect(workPanel(await get(db, queue()))).toContain(`snoozed until ${nextUtcDay()}`);

    // The day comes: a snooze saved yesterday until today (rows are append-only, so the test starts over).
    await db.prepare("DELETE FROM deal_work").run();
    const yesterday = new Date(Date.now() - 86_400_000);
    await saveDealWork(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-037" }, { assignee: "Sara", snooze_until: nextUtcDay(yesterday) }, "Sara", yesterday);
    const back = await get(db, queue("deal:D-034"));
    expect(needAction(back)).toBe(open);
    expect(snoozedGroup(back)).not.toContain("D-037");
    expect(listItem(back, "D-037")).toContain(`back from a snooze (${utcToday()})`);
    expect(workState({ snooze_until: "2027-01-02" }, "2027-01-01")).toEqual({ kind: "snoozed", until: "2027-01-02" });
    expect(workState({ snooze_until: "2027-01-02" }, "2027-01-02")).toEqual({ kind: "back", until: "2027-01-02" });
  });

  it("never hides a deal nobody reviewed, even when it is snoozed", async () => {
    const { db } = await seed();
    await post(db, "/b/queue/work", work({ snooze_until: nextUtcDay() }));
    await db.prepare("UPDATE entity_runs SET status = 'failed', error = 'simulated provider failure' WHERE run_id = ? AND entity = 'deal:D-037'").bind(DEMO_B_RUN_ID).run();
    const page = await get(db, queue("deal:D-034"));
    expect(snoozedGroup(page)).not.toContain("D-037");
    expect(listItem(page, "D-037")).toMatch(/not reviewed/);
  });

  it("keeps a visitor's work to that visitor, refuses it signed out, and clears it on reset", async () => {
    const { db } = await seed();
    const a = visitor(db, "a@example.test");
    const b = visitor(db, "b@example.test");
    expect((await a.post("/b/queue/work", work({ reviewer: "" }))).status).toBe(303);
    expect(await count(db, "SELECT COUNT(*) AS n FROM deal_work WHERE owner_email = 'a@example.test' AND recorded_by = 'a@example.test'")).toBe(1);
    expect(listItem(await a.get(queue()), "D-037")).toContain("Yours: owner Sara");
    expect(text(workPanel(await a.get(queue())))).toContain("Recorded for you only");
    expect(listItem(await b.get(queue()), "D-037")).not.toContain("Yours:");
    expect(listItem(await get(db, queue()), "D-037")).not.toContain("Yours:");
    const signedOut = await post(db, "/b/queue/work", work(), env(db, { SIGNIN_URL: "https://signin.example.test", SIGNIN_SECRET: secret }));
    expect(signedOut.status).toBe(401);
    await a.post("/approvals/reset", {});
    expect(await count(db, "SELECT COUNT(*) AS n FROM deal_work")).toBe(0);
  });
});

describe("the agent's own snooze is not open work", () => {
  it("lists D-015, whose only finding is the agent's snooze until 1 December (the run's date is 30 November), as snoozed, not as needing action", async () => {
    const { db } = await seed();
    const page = await get(db, queue("deal:D-034"));
    expect(snoozedGroup(page)).toContain("D-015");
    expect(listItem(page, "D-015")).toContain("the agent snoozed it until 2026-12-01 (run date 2026-11-30)");
    // Its finding is still the agent's output, shown in its pane as recorded.
    expect(await get(db, queue("deal:D-015"))).toContain("snooze until then");
  });
});
