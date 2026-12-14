/**
 * Reviewer precedents (migrations/0012_check_precedents.sql, src/worker/precedents.ts,
 * src/prototypes/proto-b/precedents.ts): a reviewer's resolution of a needs-a-person check,
 * recorded for one issuer, clause and check kind; handed by code to a later deal's plan while the
 * issuer's policy text is unchanged; revocable; and the answers closed on one, which a reviewer may
 * override. Off by default: with the switch off, the agent, its tools and /review are unchanged.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype } from "../src/harness/harness.js";
import { verifyAudit } from "../src/obs/audit.js";
import type { Db } from "../src/obs/db.js";
import type { MessagesClient } from "../src/obs/model.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { reviewLoopReport } from "../src/obs/review-loop.js";
import { NODE_INDEXES, PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { matchPrecedents, planPrecedents, policySha256, renderPrecedents, type Precedent } from "../src/prototypes/proto-b/precedents.js";
import { B_MODEL, makeB } from "../src/prototypes/proto-b/core.js";
import { signIdentity, randomNonce } from "../src/worker/auth.js";
import { resolveCheck } from "../src/worker/check-review.js";
import { handle, type Env } from "../src/worker/index.js";
import { liveB } from "../src/worker/live-b.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { overridePrecedentAnswer, precedentsSection, precedentsView, recordPrecedent, revokePrecedent } from "../src/worker/precedents.js";
import type { World } from "../src/world/world.js";
import { CHECK, FIXTURE_DEALS, REVIEWER, RULINGS, SETTLED_AT, amendedWorld, fixtureWorld, seedPrecedents } from "../scripts/precedents/fixture.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { freshDb, world } from "./helpers.js";

const fx = fixtureWorld(world);
const AS_OF = world.manifest.as_of_date;
const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const env = (db: Db, on: boolean): Env => ({ DB: db, DEMO_MODE: "1", LIVE_RUNS: "off", ...(on ? { PRECEDENTS: "on" } : {}) });
const get = async (db: Db, on: boolean) => (await handle(new Request("http://x/review"), env(db, on), noFetch)).text();
const postRes = (db: Db, path: string, fields: Record<string, string>, on = true) =>
  handle(new Request(`http://x${path}`, { method: "POST", body: new URLSearchParams(fields) }), env(db, on), noFetch);
const post = async (db: Db, path: string, fields: Record<string, string>, on = true) => (await postRes(db, path, fields, on)).text();
const seed = async () => (await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a/.test(r.path)) })).db;

/** A Messages client that plays one scripted reply per turn (the last one again after that), and keeps every request. */
function scripted(turns: unknown[][]): MessagesClient & { requests: Anthropic.MessageCreateParamsNonStreaming[] } {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    requests,
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        requests.push(structuredClone(params));
        const content = turns[Math.min(requests.length - 1, turns.length - 1)];
        const stop = content.some((b) => (b as { type: string }).type === "tool_use") ? "tool_use" : "end_turn";
        return { id: "msg_t", type: "message", role: "assistant", model: B_MODEL, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } } as unknown as Anthropic.Message;
      },
    },
  };
}
let tu = 0;
const dispose = (input: Record<string, unknown>) => ({ type: "tool_use", id: `toolu_t${++tu}`, name: "dispose_check", input });
const toolResults = (req: Anthropic.MessageCreateParamsNonStreaming) => req.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b): b is Anthropic.ToolResultBlockParam => b.type === "tool_result");
const lastResult = (req: Anthropic.MessageCreateParamsNonStreaming) => { const r = toolResults(req).at(-1)!; return { error: Boolean(r.is_error), text: JSON.stringify(r.content) }; };
const firstText = (req: Anthropic.MessageCreateParamsNonStreaming) => String(req.messages[0].content);

/** The agent with precedents on, as the live switch builds it (system "B", so the queue lists its runs). */
const withPrecedents = (db: Db) => makeB({ id: "proto-b", system: "B", model: B_MODEL, precedents: db }, NODE_INDEXES);
async function run(db: Db, w: World, p = withPrecedents(db), deal = "D-102", client: MessagesClient, prefix = "prc") {
  return runPrototype(p, { world: w, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds(prefix) }), entities: [`deal:${deal}`], split: "dev", git_sha: "test", client });
}
const logsOf = async (db: Db, runId: string, kind: string) => (await db.prepare(`SELECT json_extract(json, '$.attributes."clarity.b.json"') AS j FROM events WHERE run_id = ? AND event = 'log' AND json_extract(json, '$.attributes."clarity.b.kind"') = ? ORDER BY seq`).bind(runId, kind).all<{ j: string }>()).results.map((r) => JSON.parse(r.j));

/** A fixture database: the source run escalated both checks; a reviewer resolved each one and recorded it as a precedent. */
async function seeded() {
  const db = freshDb();
  const ids = await seedPrecedents(db, fx);
  return { db, ids };
}
const handedIds = async (db: Db, w: World, deal: string) => [...(await planPrecedents(db, w, buildPlan(w, `deal:${deal}`, AS_OF))).handed.values()].flat().map((p) => p.precedent_id);

describe("recording a precedent from a reviewer's resolution", () => {
  it("records a resolved shared-view check as a precedent for one clause it is read against, with the policy hash and an audit entry", async () => {
    const { db, ids } = await seeded();
    const rows = (await db.prepare("SELECT * FROM check_precedents ORDER BY seq").all<Record<string, string>>()).results;
    expect(rows.map((r) => `${r.kind} ${r.issuer_id} ${r.section} ${r.check_id}`)).toEqual(["record ISS-11 6.3 issuer_restrictions", "record ISS-07 6.2 issuer_restrictions"]);
    expect(rows[0].row_id).toBe(ids.spv);
    expect(rows[0].precedent_id).toBe(ids.spv);
    expect(rows[0].note).toBe(RULINGS.spv.ruling);
    expect(rows[0].policy_sha256).toBe(policySha256(fx, "ISS-11"));
    expect(rows[0].policy_version).toBe(fx.policy("policy:ISS-11")!.effective_date);
    expect(rows[0].reviewer).toBe(REVIEWER);
    const audit = (await db.prepare("SELECT action, object_id FROM audit_log WHERE action LIKE 'precedent.%' ORDER BY seq").all<{ action: string; object_id: string }>()).results;
    expect(audit).toEqual([{ action: "precedent.record", object_id: ids.spv }, { action: "precedent.record", object_id: ids.competitor }]);
    expect((await verifyAudit(db)).ok).toBe(true);
  });

  it("refuses a dismissal, a visitor's own resolution, a superseded one, a clause the check is not read against, and a second precedent from one resolution", async () => {
    const { db, ids } = await seeded();
    const runId = "run-pre-0001";
    const src = { run_id: runId, entity: "deal:D-101", check_id: CHECK };
    const opts = { reviewer: REVIEWER, world: fx, now: SETTLED_AT };
    const latest = (await db.prepare("SELECT review_id FROM check_precedents WHERE row_id = ?").bind(ids.spv).first<{ review_id: string }>())!.review_id;
    await expect(recordPrecedent(db, latest, "6.3", opts)).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(recordPrecedent(db, latest, "9.9", opts)).rejects.toThrow(/section 9\.9 is not a clause/);
    const visitor = await resolveCheck(db, src, "visitor@example.com", "resolved", "Mine.", new Date(), { ownerEmail: "visitor@example.com" });
    await expect(recordPrecedent(db, visitor, "6.3", opts)).rejects.toThrow(/only in the shared reviewer view/);
    const dismissed = await resolveCheck(db, src, "Pat", "dismissed", "", new Date());
    await expect(recordPrecedent(db, dismissed, "6.3", opts)).rejects.toThrow(/a dismissal settles nothing/);
    await expect(recordPrecedent(db, latest, "6.3", opts)).rejects.toThrow(/a later resolution .* supersedes/);
    await expect(recordPrecedent(db, "CHK-nope", "6.3", opts)).rejects.toThrow(/no resolution CHK-nope/);
    await expect(recordPrecedent(db, dismissed, "6.3", { ...opts, reviewer: " " })).rejects.toThrow(/reviewer name is required/);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM check_precedents").first<{ n: number }>())!.n).toBe(2);
  });

  it("is append-only, and the table itself refuses a precedent without a resolved review of the same check, and a revoke or override of none", async () => {
    const { db, ids } = await seeded();
    await expect(db.prepare("UPDATE check_precedents SET note = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM check_precedents").run()).rejects.toThrow(/append-only/);
    const review = (await db.prepare("SELECT review_id FROM check_precedents WHERE row_id = ?").bind(ids.spv).first<{ review_id: string }>())!.review_id;
    const raw = (row: string, kind: string, precedent: string, reviewId: string | null, check: string | null, runId: string | null = null) =>
      db.prepare(`INSERT INTO check_precedents (row_id, kind, precedent_id, reviewer, at, note, review_id, issuer_id, policy_doc_id, policy_sha256, section, check_id, run_id, entity)
        VALUES (?, ?, ?, 'Pat', '2026-12-01T00:00:00Z', 'x', ?, ${kind === "record" ? "'ISS-11', 'policy:ISS-11', 'abc', '6.3'" : "NULL, NULL, NULL, NULL"}, ?, ?, ?)`).bind(row, kind, precedent, reviewId, check, runId, runId ? "deal:D-102" : null).run();
    await expect(raw("PRE-x", "record", "PRE-x", review, "stn_delivery")).rejects.toThrow(/only from a resolved review of the same check/);
    await expect(raw("PRE-y", "record", "PRE-y", "CHK-none", CHECK)).rejects.toThrow(/only from a resolved review/);
    await expect(raw("PRV-x", "revoke", "PRE-none", null, null)).rejects.toThrow(/names a recorded precedent/);
    await expect(raw("PRO-x", "override", "PRE-none", null, CHECK, "run-x")).rejects.toThrow(/names a recorded precedent/);
    await expect(raw(ids.spv, "revoke", ids.competitor, null, null)).rejects.toThrow(/that row already exists/);
    await expect(raw("PRV-y", "revoke", ids.spv, review, null)).rejects.toThrow(/CHECK constraint failed/);
  });
});

describe("handing precedents to a later deal's plan", () => {
  it("hands each precedent to the deals of its issuer, check and clause, and to no other deal", async () => {
    const { db, ids } = await seeded();
    for (const d of FIXTURE_DEALS) expect(await handedIds(db, fx, d.deal_id), d.deal_id).toEqual([d.kind === "spv" ? ids.spv : ids.competitor]);
    // The template's own issuer is ISS-11: a dev deal of that issuer is handed the same precedent; other issuers' deals none.
    expect(await handedIds(db, fx, "D-024")).toEqual([ids.spv]);
    const others = world.data.deals.filter((d) => d.issuer_id !== "ISS-11" && d.issuer_id !== "ISS-07").slice(0, 5);
    for (const d of others) expect(await handedIds(db, fx, d.deal_id), d.deal_id).toEqual([]);
  });

  it("matches on issuer, check kind and clause, and expires a precedent whose policy text changed", () => {
    const plan = buildPlan(fx, "deal:D-102", AS_OF);
    const check = plan.checks.find((c) => c.id === CHECK)!;
    expect(check.policy_sections).toContain("6.3");
    const p: Precedent = { precedent_id: "PRE-a", review_id: "CHK-a", issuer_id: "ISS-11", policy_doc_id: "policy:ISS-11", policy_version: null, policy_sha256: policySha256(fx, "ISS-11")!, section: "6.3", check_id: CHECK, ruling: "r", settled_by: "Pat", settled_at: SETTLED_AT.toISOString() };
    const handed = (rows: Precedent[]) => [...matchPrecedents(fx, plan, rows).handed.values()].flat().map((x) => x.precedent_id);
    expect(handed([p])).toEqual(["PRE-a"]);
    expect(handed([{ ...p, issuer_id: "ISS-07" }])).toEqual([]);
    expect(handed([{ ...p, check_id: "stn_delivery" }])).toEqual([]);
    expect(handed([{ ...p, section: "9.1" }])).toEqual([]);
    const stale = matchPrecedents(fx, plan, [{ ...p, policy_sha256: "0".repeat(64) }]);
    expect([...stale.handed.values()].flat()).toEqual([]);
    expect(stale.expired).toEqual([{ precedent_id: "PRE-a", check_id: CHECK, section: "6.3", recorded_sha256: "0".repeat(64), current_sha256: policySha256(fx, "ISS-11") }]);
  });

  it("expires every precedent of an issuer when its policy text changes, in the clause or anywhere else, and the panel says so", async () => {
    const { db } = await seeded();
    for (const w of [amendedWorld(fx), amendedWorld(fx, { section: "1.1" })]) {
      for (const d of FIXTURE_DEALS) {
        const found = await planPrecedents(db, w, buildPlan(w, `deal:${d.deal_id}`, AS_OF));
        expect([...found.handed.values()].flat(), d.deal_id).toEqual([]);
        expect(found.expired.map((x) => x.check_id), d.deal_id).toEqual([CHECK]);
      }
      expect((await precedentsView(db, w)).precedents.map((p) => p.status)).toEqual(["expired", "expired"]);
    }
    expect((await precedentsView(db, fx)).precedents.map((p) => p.status)).toEqual(["active", "active"]);
  });

  it("stops handing a revoked precedent, and revokes it at most once", async () => {
    const { db, ids } = await seeded();
    const row = await revokePrecedent(db, ids.spv, "Pat", "The issuer's counsel told us diversified funds need consent.");
    expect(row).toMatch(/^PRV-/);
    expect(await handedIds(db, fx, "D-102")).toEqual([]);
    expect(await handedIds(db, fx, "D-106")).toEqual([ids.competitor]);
    await expect(revokePrecedent(db, ids.spv, "Pat", "again")).rejects.toThrow(/already revoked/);
    await expect(revokePrecedent(db, "PRE-none", "Pat", "x")).rejects.toThrow(/no precedent PRE-none/);
    await expect(revokePrecedent(db, ids.competitor, "Pat", " ")).rejects.toThrow(/say why/);
    expect((await precedentsView(db, fx)).precedents.map((p) => `${p.precedent_id} ${p.status}`)).toEqual([`${ids.competitor} active`, `${ids.spv} revoked`]);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'precedent.revoke'").first<{ n: number }>())!.n).toBe(1);
  });

  it("writes the precedent into the first message and a precedents event, only when the agent is built with them", async () => {
    const { db, ids } = await seeded();
    const on = scripted([[{ type: "text", text: "done" }]]);
    const r = await run(db, fx, withPrecedents(db), "D-102", on);
    const first = firstText(on.requests[0]);
    expect(first).toContain("## Reviewer precedents (trusted: settled by a person in the review queue");
    expect(first).toContain(`- check_id issuer_restrictions, precedent_id ${ids.spv}: policy:ISS-11 section 6.3, settled by ${REVIEWER} on 2026-11-25 in the review queue: "${RULINGS.spv.ruling}"`);
    expect(first).not.toContain(ids.competitor);
    expect(first.indexOf("## Reviewer precedents")).toBeGreaterThan(first.indexOf("## Plan"));
    const [ev] = await logsOf(db, r.run_id, "precedents");
    expect(ev).toEqual({ handed: [{ check_id: CHECK, precedent_id: ids.spv, section: "6.3", settled_by: REVIEWER, settled_on: "2026-11-25", policy_sha256: policySha256(fx, "ISS-11") }], expired: [] });
    const off = scripted([[{ type: "text", text: "done" }]]);
    const r0 = await run(db, fx, PROTO_B, "D-102", off, "prf");
    expect(firstText(off.requests[0])).not.toContain("Reviewer precedents");
    expect(await logsOf(db, r0.run_id, "precedents")).toEqual([]);
    // With the policy text changed, nothing is handed and the event names the expired precedent.
    const amended = amendedWorld(fx);
    const exp = scripted([[{ type: "text", text: "done" }]]);
    const r1 = await run(db, amended, withPrecedents(db), "D-102", exp, "prx");
    expect(firstText(exp.requests[0])).not.toContain("Reviewer precedents");
    expect((await logsOf(db, r1.run_id, "precedents"))[0]).toMatchObject({ handed: [], expired: [{ precedent_id: ids.spv, check_id: CHECK, section: "6.3" }] });
  });
});

describe("dispose_check on a precedent", () => {
  it("accepts a precedent handed to the check when the note cites its clause and the date it was settled, and refuses anything else", async () => {
    const { db, ids } = await seeded();
    const base = { check_id: CHECK, outcome: "no_issue" };
    const client = scripted([
      [dispose({ ...base, precedent_id: ids.competitor, note: "Not barred under 6.3, settled 2026-11-25." })],
      [dispose({ ...base, outcome: "needs_human", precedent_id: ids.spv, note: "Not sure the buyer is a fund under 6.3." })],
      [dispose({ ...base, precedent_id: ids.spv, note: "Halverd is a diversified fund, not a vehicle formed to hold these shares." })],
      [dispose({ ...base, precedent_id: ids.spv, note: "Not barred under section 16.3; a reviewer settled it on 2026-11-25." })],
      [dispose({ ...base, precedent_id: ids.spv, note: "Not barred under §6.3: Halverd is a diversified fund, as a reviewer settled on 2026-11-25 (policy:ISS-11)." })],
      [{ type: "text", text: "done" }],
    ]);
    const r = await run(db, fx, withPrecedents(db), "D-102", client);
    const results = client.requests.slice(1, 6).map(lastResult);
    expect(results[0]).toMatchObject({ error: true });
    expect(results[0].text).toMatch(/was not handed to issuer_restrictions \(handed: PRE-/);
    expect(results[1].text).toMatch(/needs_human does not rest on a precedent/);
    expect(results[2].text).toMatch(/name section 6\.3 and the date a reviewer settled it \(2026-11-25\) in the note/);
    expect(results[3].text).toMatch(/name section 6\.3 in the note/);
    expect(results[4].error).toBe(false);
    const disp = await logsOf(db, r.run_id, "check_disposition");
    expect(disp).toEqual([{ check_id: CHECK, outcome: "no_issue", note: "Not barred under §6.3: Halverd is a diversified fund, as a reviewer settled on 2026-11-25 (policy:ISS-11).", finding_ids: [], precedent_id: ids.spv }]);
  });

  it("has no precedent_id argument unless the agent is built with precedents, and refuses one sent anyway", async () => {
    const schema = (p: typeof PROTO_B) => (p.registry!().definitions({ entity: "deal:D-102", tools: p.tools, capabilities: ["write:decision"] } as never).find((d) => d.name === "dispose_check")!.input_schema as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(schema(PROTO_B))).not.toContain("precedent_id");
    const { db, ids } = await seeded();
    expect(Object.keys(schema(withPrecedents(db)))).toContain("precedent_id");
    const client = scripted([[dispose({ check_id: CHECK, outcome: "no_issue", precedent_id: ids.spv, note: "Diversified fund, not an SPV under 6.3." })], [{ type: "text", text: "done" }]]);
    const r = await run(db, fx, PROTO_B, "D-102", client, "pri");
    expect(lastResult(client.requests[1])).toMatchObject({ error: true });
    expect(lastResult(client.requests[1]).text).toContain("unknown argument precedent_id");
    expect(await logsOf(db, r.run_id, "check_disposition")).toEqual([]);
  });
});

describe("with precedents off, the agent and the queue are unchanged", () => {
  it("builds the agent's prompt hash, configuration and tools exactly as before", () => {
    const again = makeB({ id: "proto-b", system: "B", model: B_MODEL }, NODE_INDEXES);
    expect(again.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    expect(again.config).toEqual(PROTO_B.config);
    expect(PROTO_B.config).not.toHaveProperty("precedents");
    const live = liveB(freshDb());
    expect(live.prompt_sha256).toBe(PROTO_B.prompt_sha256);
    expect(live.config).toEqual(PROTO_B.config);
    const on = liveB(freshDb(), { precedents: true });
    expect(on.prompt_sha256).not.toBe(PROTO_B.prompt_sha256);
    expect(on.config).toMatchObject({ precedents: "check_precedents" });
  });

  it("shows no precedent choice or panel on /review, and refuses the precedent routes with 404", async () => {
    const db = await seed();
    const off = await get(db, false);
    expect(off).not.toContain("precedent_section");
    expect(off).not.toContain("precedents-section");
    for (const path of ["/review/precedents/revoke", "/review/precedents/override"]) expect((await postRes(db, path, { precedent: "PRE-x", reviewer: "Pat", note: "x" }, false)).status).toBe(404);
    // A precedent_section sent to the switched-off queue records the resolution only.
    const msg = await post(db, "/review/check", { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", reviewer: "Pat", resolution: "resolved", note: "GC confirmed the deadline.", precedent_section: "3.2" }, false);
    expect(msg).toMatch(/resolved recorded \(CHK-/);
    expect(msg).not.toContain("precedent");
    expect((await db.prepare("SELECT COUNT(*) AS n FROM check_precedents").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("precedents in the review queue (switch on)", () => {
  it("records a precedent with a resolution, lists it, and revokes it from the panel", async () => {
    const db = await seed();
    const page = await get(db, true);
    expect(page).toContain(`<select name="precedent_section"><option value="">No precedent</option><option value="2.2">Resolve and record as a precedent for §2.2</option>`);
    expect(page).toContain(`id="precedents-section"`);
    expect(page).toContain("No precedent recorded yet.");
    const item = { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", reviewer: "Pat Principal", resolution: "resolved", note: "The ROFR deadline runs from delivery to the Company, per 3.2." };
    const msg = await post(db, "/review/check", { ...item, precedent_section: "3.2" });
    expect(msg).toMatch(/resolved recorded \(CHK-[^)]+\); precedent PRE-[\w-]+ recorded for §3\.2/);
    // A clause the check is not read against: the resolution stands, the precedent is refused.
    expect(await post(db, "/review/check", { ...item, precedent_section: "9.9" })).toMatch(/resolved recorded \(CHK-[^)]+\); no precedent recorded: section 9\.9 is not a clause/);
    const view = await precedentsView(db);
    expect(view.precedents.map((p) => `${p.section} ${p.check_id} ${p.status} ${p.settled_by}`)).toEqual(["3.2 rofr_deadline_record active Pat Principal"]);
    const panel = await get(db, true);
    expect(panel).toContain(view.precedents[0].precedent_id);
    expect(panel).toContain(`hx-post="/review/precedents/revoke"`);
    expect(await post(db, "/review/precedents/revoke", { precedent: view.precedents[0].precedent_id, reviewer: "Sam", note: "" })).toContain("Not recorded: say why the precedent is revoked");
    const revoked = await post(db, "/review/precedents/revoke", { precedent: view.precedents[0].precedent_id, reviewer: "Sam", note: "Policy reading changed." });
    expect(revoked).toMatch(/revocation recorded \(PRV-/);
    expect(revoked).toContain("Revoked by <code>Sam</code>");
    expect(revoked).not.toContain(`hx-post="/review/precedents/revoke"`);
  });

  it("refuses a cross-origin revoke with 403 and records nothing", async () => {
    const db = await seed();
    await post(db, "/review/check", { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", reviewer: "Pat", resolution: "resolved", note: "Per 3.2.", precedent_section: "3.2" });
    const [p] = (await precedentsView(db)).precedents;
    const res = await handle(new Request("http://x/review/precedents/revoke", { method: "POST", headers: { origin: "https://evil.example" }, body: new URLSearchParams({ precedent: p.precedent_id, reviewer: "Sam", note: "Policy reading changed." }) }), env(db, true), noFetch);
    expect(res.status).toBe(403);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM check_precedents WHERE kind = 'revoke'").first<{ n: number }>())!.n).toBe(0);
    expect((await precedentsView(db)).precedents.map((x) => x.status)).toEqual(["active"]);
  });

  it("counts a precedent recorded and revoked through the routes in the review-loop report, and the audit chain verifies", async () => {
    const db = await seed();
    await post(db, "/review/check", { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", reviewer: "Pat", resolution: "resolved", note: "Per 3.2.", precedent_section: "3.2" });
    const [p] = (await precedentsView(db)).precedents;
    expect(await post(db, "/review/precedents/revoke", { precedent: p.precedent_id, reviewer: "Sam", note: "Policy reading changed." })).toMatch(/revocation recorded \(PRV-/);
    expect((await reviewLoopReport(db)).precedents).toMatchObject({ recorded: 1, revoked: 1 });
    expect((await verifyAudit(db)).ok).toBe(true);
  });

  it("is read-only on a signed-in deployment: no precedent choice, a panel without forms, and a forged precedent or a revoke records nothing", async () => {
    const SECRET = "precedents-test-secret-0123456789";
    const signedEnv: Env = { ...env(await seed(), true), SIGNIN_URL: "https://signin.example", SIGNIN_SECRET: SECRET };
    const db = signedEnv.DB as Db;
    // A precedent recorded earlier from the shared view, so the panel has one to list.
    await post(db, "/review/check", { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", reviewer: "Pat", resolution: "resolved", note: "Per 3.2.", precedent_section: "3.2" });
    const [p] = (await precedentsView(db)).precedents;
    const cookie = `clarity_session=${await signIdentity({ typ: "session", email: "ana@example.test", issued: Date.now(), exp: Date.now() + 3_600_000, nonce: randomNonce() }, SECRET)}`;
    const req = (path: string, fields?: Record<string, string>) => handle(new Request(`http://x${path}`, fields ? { method: "POST", headers: { cookie }, body: new URLSearchParams(fields) } : { headers: { cookie } }), signedEnv, noFetch);
    const page = await (await req("/review")).text();
    expect(page).toContain("Signed in as <code>ana@example.test</code>");
    expect(page).not.toContain("precedent_section");
    const panel = page.slice(page.indexOf(`id="precedents-section"`));
    expect(panel).toContain(p.precedent_id);
    expect(panel.slice(0, panel.indexOf("</section>"))).not.toContain("<form");
    const count = async (where: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM check_precedents WHERE ${where}`).first<{ n: number }>())!.n;
    const msg = await (await req("/review/check", { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "rofr_deadline_record", resolution: "resolved", note: "Mine.", precedent_section: "3.2" })).text();
    expect(msg).toMatch(/resolved recorded \(CHK-[^)]+\); no precedent recorded: .*only in the shared reviewer view/);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM check_reviews WHERE owner_email = 'ana@example.test'").first<{ n: number }>())!.n).toBe(1);
    expect(await count("kind = 'record'")).toBe(1);
    const revoke = await (await req("/review/precedents/revoke", { precedent: p.precedent_id, note: "Policy reading changed." })).text();
    expect(revoke).toContain("Not recorded: precedents are recorded and changed only in the shared reviewer view");
    expect(await count("kind = 'revoke'")).toBe(0);
  });

  it("is read-only in a demo visitor's view", () => {
    const html = precedentsSection({ precedents: [{ precedent_id: "PRE-a", issuer_id: "ISS-11", policy_doc_id: "policy:ISS-11", policy_version: null, policy_sha256: "a".repeat(64), section: "6.3", check_id: CHECK, ruling: "r", settled_by: "Pat", settled_at: SETTLED_AT.toISOString(), recorded_by: "Pat", recorded_at: SETTLED_AT.toISOString(), entity: "deal:D-101", run_id: "run-x", status: "active" }], answers: [] }, { email: "v@example.com" } as never);
    expect(html).toContain("PRE-a");
    expect(html).not.toContain("<form");
    expect(html).toContain("only in the shared reviewer view");
  });

  it("lists answers the agent closed on a precedent, takes one override per answer, and the review-loop report counts them", async () => {
    const { db, ids } = await seeded();
    const client = scripted([[dispose({ check_id: CHECK, outcome: "no_issue", precedent_id: ids.spv, note: "Not barred under 6.3: a diversified fund, as a reviewer settled on 2026-11-25." })], [{ type: "text", text: "done" }]]);
    const r = await run(db, fx, withPrecedents(db), "D-102", client);
    const view = await precedentsView(db, fx);
    expect(view.answers.map((a) => `${a.run_id} ${a.entity} ${a.check_id} ${a.outcome} ${a.precedent_id}`)).toEqual([`${r.run_id} deal:D-102 ${CHECK} no_issue ${ids.spv}`]);
    let report = await reviewLoopReport(db);
    expect(report.precedents).toMatchObject({ recorded: 2, revoked: 0, backed_answers: 1, overridden: 0, overridden_share: 0 });
    const answer = { run_id: r.run_id, entity: "deal:D-102", check_id: CHECK };
    await expect(overridePrecedentAnswer(db, { ...answer, check_id: "stn_delivery" }, "Pat", "x")).rejects.toThrow(/not an answer the agent closed on a precedent/);
    await expect(overridePrecedentAnswer(db, answer, "Pat", " ")).rejects.toThrow(/say what the answer should have been/);
    const page = await post(db, "/review/precedents/override", { run: r.run_id, entity: "deal:D-102", check: CHECK, reviewer: "Pat", note: "Halverd's fund was formed for this purchase: T9." });
    expect(page).toMatch(/override recorded \(PRO-/);
    expect(page).toContain("<b>Overridden</b> by <code>Pat</code>");
    await expect(overridePrecedentAnswer(db, answer, "Sam", "again")).rejects.toThrow(/already overridden/);
    report = await reviewLoopReport(db);
    expect(report.precedents).toMatchObject({ recorded: 2, revoked: 0, backed_answers: 1, overridden: 1, overridden_share: 1 });
    expect(report.verdict).toContain("2 reviewer precedents (0 revoked); 1 of 1 answers the agent closed on a precedent were overridden by a reviewer.");
    expect((await verifyAudit(db)).ok).toBe(true);
  });
});
