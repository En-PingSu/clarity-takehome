/**
 * The Deal Monitor agent's needs-a-person checks in the review queue (src/worker/check-review.ts):
 * the items read back from B's events, the /review page, and a reviewer's resolution recorded as
 * an append-only check_reviews row that supersedes the last one, with an audit entry.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype } from "../src/harness/harness.js";
import { verifyAudit } from "../src/obs/audit.js";
import type { Db } from "../src/obs/db.js";
import type { MessagesClient } from "../src/obs/model.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { reviewLoopReport } from "../src/obs/review-loop.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { checkReviews, needsPersonItems, resolveCheck, sectionsNamed } from "../src/worker/check-review.js";
import { handle, type Env } from "../src/worker/index.js";
import { DEMO_B_RUN_ID } from "../src/worker/live.js";
import { DEMO_RUNS, buildSeedDb } from "../scripts/lib/demo-seed.js";
import { freshDb, world } from "./helpers.js";

const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const seed = async () => (await buildSeedDb({ runs: DEMO_RUNS.filter((r) => /d5400a|5bd3dc|5fbc75/.test(r.path)) })).db;
/** Every committed run, holdouts and mock checks included. */
const fullSeed = async () => (await buildSeedDb()).db;
const demoEnv = (db: Db): Env => ({ DB: db, DEMO_MODE: "1", ANONYMOUS_LOCAL: "1", LIVE_RUNS: "off" });
const page = async (db: Db, env: Env = demoEnv(db)) => (await handle(new Request("http://x/review"), env, noFetch)).text();
const postRes = async (db: Db, fields: Record<string, string>, env: Env = demoEnv(db)) =>
  handle(new Request("http://x/review/check", { method: "POST", body: new URLSearchParams(fields) }), env, noFetch);
const post = async (db: Db, fields: Record<string, string>, env: Env = demoEnv(db)) => (await postRes(db, fields, env)).text();
/** A row written straight to check_reviews, as a second writer racing the queue would. */
const rawInsert = (db: Db, id: string, supersedes: string | null, owner: string | null = null, verb = "INSERT", at: { check?: string; seq?: number } = {}) =>
  db.prepare(`${verb} INTO check_reviews (seq, review_id, run_id, entity, check_id, reviewed_at, reviewer, resolution, note, supersedes, owner_email) VALUES (?, ?, ?, 'deal:D-025', ?, '2026-12-01T00:00:00.000Z', 'Pat', 'resolved', 'x', ?, ?)`)
    .bind(at.seq ?? null, id, DEMO_B_RUN_ID, at.check ?? "stn_delivery", supersedes, owner).run();
const seqs = async (db: Db) => (await db.prepare("SELECT seq, review_id FROM check_reviews ORDER BY seq").all<{ seq: number; review_id: string }>()).results;

/**
 * Runs the /review page's own script against a stand-in page holding a section of `pageVersion`,
 * and reports whether HTMX would swap in a response carrying `body` (what htmx:beforeSwap decides).
 */
function swapDecision(html: string, pageVersion: number, body: string, retarget: string | null = "#needs-person-section"): boolean {
  const script = /<script>(document\.body\.addEventListener\('htmx:beforeSwap'[\s\S]*?)<\/script>/.exec(html)![1];
  let handler: ((e: unknown) => void) | undefined;
  const document = {
    body: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === "htmx:beforeSwap") handler = fn; } },
    getElementById: (id: string) => (id === "needs-person-section" ? { dataset: { version: String(pageVersion) } } : null),
  };
  new Function("document", script)(document);
  const detail = { shouldSwap: true, xhr: { responseText: body, getResponseHeader: (h: string) => (h === "HX-Retarget" ? retarget : null) } };
  handler!({ detail });
  return detail.shouldSwap;
}
const counts = async (db: Db) => db.prepare(`SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM decisions) AS decisions, (SELECT COUNT(*) FROM findings) AS findings,
  (SELECT COUNT(*) FROM drafts) AS drafts, (SELECT COUNT(*) FROM approvals) AS approvals`).first<Record<string, number>>();

/** A Messages client that plays one reply on every turn. */
const always = (blocks: unknown[], stop: string = "end_turn"): MessagesClient => ({
  messages: { create: async () => ({ id: "msg_t", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: blocks, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }) as unknown as Anthropic.Message },
});
async function bRun(db: Db, entities: string[], client: MessagesClient, prefix: string) {
  return runPrototype(PROTO_B, { world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds(prefix) }), entities, split: "dev", git_sha: "test", client });
}

describe("the Deal Monitor agent's needs-a-person checks", () => {
  it("reads each needs_human disposition of the recorded demo run with its note, codes and sections", async () => {
    const db = await seed();
    const items = await needsPersonItems(db, DEMO_B_RUN_ID);
    expect(items.map((x) => `${x.entity} ${x.check_id} ${x.kind}`)).toEqual([
      "deal:D-025 stn_delivery disposition", "deal:D-025 rofr_deadline_record disposition", "deal:D-037 inbound_safety disposition",
    ]);
    const stn = items[0];
    expect(stn.note).toMatch(/^Signed 10-13, sent 10-19: 3 business days elapsed/);
    expect(stn.issue_types).toEqual(["T1"]);
    expect(stn.note_sections).toEqual(["9.1"]);
    expect(items[1].plan_sections).toEqual(["2.2", "3.2", "3.3", "3.4"]);
    expect(items[1].note_sections).toEqual(["9.1"]);
    expect(items[1].reported_at).toMatch(/^2026-/);
  });

  it("keeps only section numbers the issuer's policy has, and never a price or a date", () => {
    expect(sectionsNamed("Notice went to counsel, not the GC in 9.1. Price $2.50, on 10-19; see 3.2 and 99.9.", "policy:ISS-05")).toEqual(["9.1", "3.2"]);
    expect(sectionsNamed("see 9.1", null)).toEqual([]);
  });

  it("shows them first on /review, with the reason, codes, the clause the note names, and links to the trace and the deal", async () => {
    const db = await seed();
    const html = await page(db);
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    const b = main.indexOf("Deal checks that need a person");
    expect(b).toBeGreaterThan(0);
    expect(b).toBeLessThan(main.indexOf("Compliance decisions on rep communications"));
    expect(b).toBeLessThan(main.indexOf('id="dec-'));
    expect(main).toContain('<span class="num crit">3</span><span class="cap">Deal checks needing a person</span>');
    expect(main).toContain("Signed 10-13, sent 10-19: 3 business days elapsed");
    expect(main).toContain("<code>T1</code>");
    expect(main).toContain("Transfer notice delivered");
    expect(main).toContain("Issuer policy ISS-05 · §9.1");
    expect(main).not.toContain("The verifier dropped a");
    expect(main).not.toContain("What the plan recorded for this check");
    expect(main).toContain(`<a href="/runs/${DEMO_B_RUN_ID}">trace</a>`);
    expect(main).toContain(`<a href="/b/queue?run=${DEMO_B_RUN_ID}&amp;entity=deal:D-025">deal</a>`);
    expect(main.match(/hx-post="\/review\/check"/g)).toHaveLength(3);
    // The submitted agent is named by what it is.
    const section = main.slice(b, main.indexOf("Compliance decisions on rep communications"));
    expect(section.replace(/<[^>]+>/g, " ")).not.toMatch(/\bB\b|needs_human/);
  });

  it("lists the unresolved checks of every visible-test run on the full seed, newest run first, and resolves one from an older run", async () => {
    const db = await fullSeed();
    const runs = (await db.prepare("SELECT run_id FROM runs WHERE system = 'B' AND split = 'visible-test' ORDER BY started_at DESC").all<{ run_id: string }>()).results.map((r) => r.run_id);
    expect(runs).toHaveLength(3);
    const html = await page(db);
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    // The seed's 13 needs-a-person checks across its three visible-test runs (eval/review-loop/seed.md).
    expect(main.match(/hx-post="\/review\/check"/g)).toHaveLength(13);
    expect(main).toContain('<span class="num crit">13</span><span class="cap">Deal checks needing a person</span>');
    const firstCard = (runId: string) => main.indexOf(`<input type="hidden" name="run" value="${runId}">`);
    const lastCard = (runId: string) => main.lastIndexOf(`<input type="hidden" name="run" value="${runId}">`);
    for (const r of runs) expect(firstCard(r)).toBeGreaterThan(0);
    expect(lastCard(runs[0])).toBeLessThan(firstCard(runs[1]));
    expect(lastCard(runs[1])).toBeLessThan(firstCard(runs[2]));

    const older = runs[2];
    const it0 = (await needsPersonItems(db, older))[0];
    const swapped = await post(db, { run: older, entity: it0.entity, check: it0.check_id, reviewer: "Pat Principal", resolution: "resolved", note: "Checked by hand." });
    expect(swapped).toMatch(/resolved recorded \(CHK-H-/);
    // The oldest of the three visible-test runs keeps its ordinal on the card that replaces the listed one.
    expect(swapped).toContain(" · run 1 of 3 · ");
    expect((await checkReviews(db, older)).map((r) => [r.entity, r.check_id])).toEqual([[it0.entity, it0.check_id]]);
    const after = await page(db);
    expect(after).toContain('<span class="num crit">12</span><span class="cap">Deal checks needing a person</span>');
    expect(after).toContain("1 resolved or dismissed");
  });

  it("records a resolution as a new row, a later one supersedes it, and nothing else changes", async () => {
    const db = await seed();
    const before = await counts(db);
    const item = { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "stn_delivery" };
    const first = await post(db, { ...item, reviewer: "Pat Principal", resolution: "dismissed", note: "Counsel copy is fine for this issuer." });
    expect(first).toMatch(/dismissed recorded \(CHK-H-/);
    expect(first).toContain("Dismissed</b> by <code>Pat Principal</code>");
    const second = await post(db, { ...item, reviewer: "Sam Supervisor", resolution: "resolved", note: "Asked the issuer's GC to confirm receipt." });
    expect(second).toMatch(/resolved recorded \(CHK-H-/);

    const rows = await checkReviews(db, DEMO_B_RUN_ID);
    expect(rows.map((r) => [r.reviewer, r.resolution, r.check_id])).toEqual([["Pat Principal", "dismissed", "stn_delivery"], ["Sam Supervisor", "resolved", "stn_delivery"]]);
    expect(rows[0].supersedes).toBeNull();
    expect(rows[1].supersedes).toBe(rows[0].review_id);
    expect(second).toContain(`supersedes <code>${rows[0].review_id}</code>`);
    await expect(db.prepare("UPDATE check_reviews SET resolution = 'dismissed'").run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM check_reviews").run()).rejects.toThrow(/append-only/);

    const audit = await db.prepare("SELECT action, object_id, run_id FROM audit_log WHERE object_type = 'check_review' ORDER BY seq").all<{ action: string; object_id: string; run_id: string }>();
    expect(audit.results).toEqual([
      { action: "check_review.dismissed", object_id: rows[0].review_id, run_id: DEMO_B_RUN_ID },
      { action: "check_review.resolved", object_id: rows[1].review_id, run_id: DEMO_B_RUN_ID },
    ]);
    expect((await verifyAudit(db)).ok).toBe(true);

    // B's events, findings and drafts and C's decisions are untouched.
    expect(await counts(db)).toEqual(before);
    const html = await page(db);
    expect(html).toContain('<span class="num crit">2</span><span class="cap">Deal checks needing a person</span>');
    expect(html).toContain("1 resolved or dismissed");
  });

  it("refuses a resolution without a reviewer, a note, a known resolution or a known check", async () => {
    const db = await fullSeed();
    const item = { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "stn_delivery" };
    expect(await post(db, { ...item, reviewer: "", resolution: "resolved", note: "x" })).toContain("Not recorded: reviewer name is required");
    expect(await post(db, { ...item, reviewer: "Pat", resolution: "resolved", note: " " })).toContain("Not recorded: a note is required to resolve a check");
    expect(await post(db, { ...item, reviewer: "Pat", resolution: "approve", note: "ok" })).toContain("Not recorded: resolution must be one of resolved, dismissed");
    expect(await post(db, { ...item, check: "issuer_restrictions", reviewer: "Pat", resolution: "resolved", note: "ok" })).toContain("Not recorded: no needs-a-person check issuer_restrictions");
    // A holdout run's checks are not shown in the queue, so they cannot be resolved there, and the
    // refusal shows nothing of the check: not its note, its codes or its sections.
    const holdout = "run-20261129T064707-b73d7f";
    const raw = await db.prepare(`SELECT entity, json_extract(json, '$.attributes."clarity.b.json"') AS payload FROM events WHERE run_id = ? AND json_extract(json, '$.attributes."clarity.b.kind"') = 'check_disposition' AND json_extract(json, '$.attributes."clarity.b.json"') LIKE '%needs_human%' LIMIT 1`).bind(holdout).first<{ entity: string; payload: string }>();
    const disp = JSON.parse(raw!.payload) as { check_id: string; note: string };
    expect(await needsPersonItems(db, holdout)).toEqual([]);
    const refused = await post(db, { run: holdout, entity: raw!.entity, check: disp.check_id, reviewer: "Pat", resolution: "resolved", note: "ok" });
    expect(refused).toBe(`<p class="bad">Not recorded: run ${holdout} is not a run of the Deal Monitor agent the review queue shows</p>`);
    expect(refused).not.toContain(disp.note.slice(0, 30));
    expect(await checkReviews(db, DEMO_B_RUN_ID)).toEqual([]);
    expect(await checkReviews(db, holdout)).toEqual([]);
  });

  it("keeps a demo visitor's resolutions to that visitor's view", async () => {
    const db = await seed();
    const item = { run_id: DEMO_B_RUN_ID, entity: "deal:D-037", check_id: "inbound_safety" };
    const mine = await resolveCheck(db, item, "a@example.test", "resolved", "Sent to compliance.", new Date(), { ownerEmail: "a@example.test" });
    expect((await checkReviews(db, DEMO_B_RUN_ID, "a@example.test")).map((r) => r.review_id)).toEqual([mine]);
    expect(await checkReviews(db, DEMO_B_RUN_ID, "b@example.test")).toEqual([]);
    expect(await checkReviews(db, DEMO_B_RUN_ID)).toEqual([]);
    // A second visitor's first row supersedes nothing: it starts from the agent's needs_human.
    await resolveCheck(db, item, "b@example.test", "dismissed", "Not a deal issue.", new Date(), { ownerEmail: "b@example.test" });
    expect((await checkReviews(db, DEMO_B_RUN_ID, "b@example.test"))[0].supersedes).toBeNull();
  });

  it("dismisses without a note, but resolves only with one", async () => {
    const db = await seed();
    const item = { run: DEMO_B_RUN_ID, entity: "deal:D-037", check: "inbound_safety" };
    expect(await post(db, { ...item, reviewer: "Pat", resolution: "resolved", note: "" })).toContain("Not recorded: a note is required to resolve a check");
    expect(await post(db, { ...item, reviewer: "Pat", resolution: "dismissed", note: "" })).toMatch(/dismissed recorded \(CHK-H-/);
    expect((await checkReviews(db, DEMO_B_RUN_ID)).map((r) => [r.resolution, r.note])).toEqual([["dismissed", ""]]);
  });

  it("after a recorded resolution, swaps in the whole section with the card moved to the decided list and the count updated", async () => {
    const db = await seed();
    const res = await postRes(db, { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "stn_delivery", reviewer: "Pat", resolution: "resolved", note: "GC confirmed receipt." });
    expect(res.headers.get("HX-Retarget")).toBe("#needs-person-section");
    expect(res.headers.get("HX-Reswap")).toBe("outerHTML");
    const body = await res.text();
    expect(body.startsWith('<section id="needs-person-section"')).toBe(true);
    const decided = body.slice(body.indexOf("<details open><summary class=\"small\">1 resolved or dismissed</summary>"));
    expect(decided.length).toBeLessThan(body.length);
    // The submitted card is in the opened decided list, with its status line; the other two stay open above it.
    expect(decided).toContain('id="chk-run-20261129T020312-d5400a-deal-D-025-stn_delivery"');
    expect(decided).toMatch(/resolved recorded \(CHK-H-/);
    expect(body.indexOf('id="chk-run-20261129T020312-d5400a-deal-D-037-inbound_safety"')).toBeLessThan(body.indexOf("1 resolved or dismissed"));
    expect(body).toContain('<div class="stat" id="needs-person-stat" hx-swap-oob="true"><span class="num crit">2</span><span class="cap">Deal checks needing a person</span></div>');
    // The page's own stat carries the id the out-of-band swap replaces.
    expect(await page(db)).toContain('<div class="stat" id="needs-person-stat"><span class="num crit">2</span>');
  });

  it("refuses REPLACE overwrites with recursive triggers off, and a second row superseding the same row", async () => {
    const db = await seed();
    expect((await db.prepare("PRAGMA recursive_triggers").first<{ recursive_triggers: number }>())!.recursive_triggers).toBe(0);
    const item = { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" };
    const first = await resolveCheck(db, item, "Pat", "resolved", "original", new Date("2026-12-01T00:00:00Z"));
    // Same review_id (supersedes an id no row has, so only the overwrite guard applies).
    await expect(rawInsert(db, first, "CHK-NONE", null, "INSERT OR REPLACE")).rejects.toThrow(/append-only: that review already exists/);
    await expect(rawInsert(db, first, "CHK-NONE", null, "REPLACE")).rejects.toThrow(/append-only: that review already exists/);
    // A second first row in the shared scope, or a REPLACE that would push the first one out of its unique slot.
    await expect(rawInsert(db, "CHK-X-1", null)).rejects.toThrow(/already superseded/);
    await expect(rawInsert(db, "CHK-X-2", null, null, "INSERT OR REPLACE")).rejects.toThrow(/already superseded/);
    const second = await resolveCheck(db, item, "Sam", "dismissed", "later", new Date("2026-12-01T00:00:00Z"));
    // A racing writer that also read `first` as the latest row cannot fork the chain.
    await expect(rawInsert(db, "CHK-X-3", first)).rejects.toThrow(/already superseded/);
    await expect(rawInsert(db, "CHK-X-4", first, null, "INSERT OR REPLACE")).rejects.toThrow(/already superseded/);
    // A visitor's own chain may start from the same shared row.
    await rawInsert(db, "CHK-V-1", second, "v@example.test");
    const rows = (await db.prepare("SELECT review_id, note, supersedes FROM check_reviews ORDER BY seq").all<{ review_id: string; note: string; supersedes: string | null }>()).results;
    expect(rows).toEqual([{ review_id: first, note: "original", supersedes: null }, { review_id: second, note: "later", supersedes: first }, { review_id: "CHK-V-1", note: "x", supersedes: second }]);
  });

  it("refuses a supersedes link to the row itself, to another check's row, to another visitor's row or to no row", async () => {
    const db = await seed();
    const first = await resolveCheck(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" }, "Pat", "resolved", "original", new Date("2026-12-01T00:00:00Z"));
    const other = await resolveCheck(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "rofr_deadline_record" }, "Pat", "resolved", "other", new Date("2026-12-01T00:00:00Z"));
    const visitor = await resolveCheck(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" }, "v@example.test", "resolved", "mine", new Date("2026-12-01T00:00:00Z"), { ownerEmail: "v@example.test" });
    const bad = /supersedes only an earlier review of the same check/;
    await expect(rawInsert(db, "CHK-SELF", "CHK-SELF")).rejects.toThrow(bad);
    await expect(rawInsert(db, "CHK-CROSS", first, null, "INSERT", { check: "rofr_deadline_record" })).rejects.toThrow(bad);
    await expect(rawInsert(db, "CHK-NONE-1", "CHK-NONE")).rejects.toThrow(bad);
    // The shared view cannot supersede a visitor's row, nor one visitor another's.
    await expect(rawInsert(db, "CHK-SHARED", visitor)).rejects.toThrow(bad);
    await expect(rawInsert(db, "CHK-W", visitor, "w@example.test")).rejects.toThrow(bad);
    // None of those blocked the check's real successor, or the other check's.
    const next = await resolveCheck(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" }, "Sam", "dismissed", "", new Date("2026-12-01T00:00:00Z"));
    expect((await checkReviews(db, DEMO_B_RUN_ID)).map((r) => [r.review_id, r.supersedes])).toEqual([[first, null], [other, null], [next, first]]);
  });

  it("refuses a row whose own seq is not after every existing row, so the latest row is always the last appended", async () => {
    const db = await seed();
    const item = { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" };
    const first = await resolveCheck(db, item, "Pat", "resolved", "one", new Date("2026-12-01T00:00:00Z"));
    const second = await resolveCheck(db, item, "Sam", "dismissed", "two", new Date("2026-12-01T00:00:00Z"));
    const before = await seqs(db);
    expect(before.map((r) => r.seq)).toEqual([1, 2]);
    // A successor of `second` that names a seq below it would otherwise sort before its predecessor.
    await expect(rawInsert(db, "CHK-LOW", second, null, "INSERT", { seq: -1 })).rejects.toThrow(/must come after every existing one/);
    await expect(rawInsert(db, "CHK-ZERO", second, null, "INSERT", { seq: 0 })).rejects.toThrow(/must come after every existing one/);
    await expect(rawInsert(db, "CHK-SAME", second, null, "INSERT", { seq: 2 })).rejects.toThrow(/append-only: that review already exists/);
    expect(await seqs(db)).toEqual(before);
    // A seq above every existing one keeps the order, and the next row still comes after it.
    await rawInsert(db, "CHK-HIGH", second, null, "INSERT", { seq: 10 });
    const third = await resolveCheck(db, item, "Lee", "resolved", "four", new Date("2026-12-01T00:00:00Z"));
    expect((await checkReviews(db, DEMO_B_RUN_ID)).map((r) => r.review_id)).toEqual([first, second, "CHK-HIGH", third]);
    expect((await seqs(db)).at(-1)!.seq).toBeGreaterThan(10);
  });

  it("stamps the section with the reviews it was built from, and the page keeps a newer section when an older response arrives last", async () => {
    const db = await seed();
    const html = await page(db);
    expect(html).toContain('<section id="needs-person-section" data-version="0"');
    // Two cards submitted at once: the first response renders after one row, the second after both.
    const a = await post(db, { run: DEMO_B_RUN_ID, entity: "deal:D-025", check: "stn_delivery", reviewer: "Pat", resolution: "resolved", note: "GC confirmed." });
    const b = await post(db, { run: DEMO_B_RUN_ID, entity: "deal:D-037", check: "inbound_safety", reviewer: "Pat", resolution: "dismissed", note: "" });
    expect(a).toContain('data-version="1"');
    expect(a).toContain('<span class="num crit">2</span>');
    expect(b).toContain('data-version="2"');
    expect(b).toContain('<span class="num crit">1</span>');
    // In order, each response is swapped in; the newer one arriving first means the older is dropped, with its count.
    expect(swapDecision(html, 0, a)).toBe(true);
    expect(swapDecision(html, 1, b)).toBe(true);
    expect(swapDecision(html, 2, a)).toBe(false);
    expect(swapDecision(html, 2, b)).toBe(true);
    // A refused card swaps into its card as before, whatever the section's version.
    expect(swapDecision(html, 2, '<article id="chk-x"><p class="bad">Not recorded</p></article>', null)).toBe(true);
    // The reloaded page carries the newer version.
    expect(await page(db)).toContain('data-version="2"');
  });

  it("lets only one of two simultaneous submissions from the same prior row land, and orders same-millisecond rows by insertion", async () => {
    const db = await seed();
    const item = { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" };
    const at = new Date("2026-12-01T00:00:00Z");
    const settled = await Promise.allSettled([resolveCheck(db, item, "Pat", "resolved", "one", at), resolveCheck(db, item, "Sam", "dismissed", "two", at)]);
    const rows = await checkReviews(db, DEMO_B_RUN_ID);
    // Whichever way the two interleave, the chain never forks: one first row, each row superseded at most once.
    expect(rows.filter((r) => r.supersedes === null)).toHaveLength(1);
    expect(new Set(rows.map((r) => r.supersedes).filter(Boolean)).size).toBe(rows.filter((r) => r.supersedes).length);
    for (const s of settled) if (s.status === "rejected") expect(String(s.reason)).toMatch(/another resolution of this check was recorded first/);
    expect(rows).toHaveLength(settled.filter((s) => s.status === "fulfilled").length);
    // Same timestamp: the later insertion is the latest, whatever its random id.
    const third = await resolveCheck(db, item, "Lee", "resolved", "three", at);
    const after = await checkReviews(db, DEMO_B_RUN_ID);
    expect(after.at(-1)!.review_id).toBe(third);
    expect(after.at(-1)!.supersedes).toBe(rows.at(-1)!.review_id);
    expect(await page(db)).toContain("<b>Resolved</b> by <code>Lee</code>");
  });

  it("lists a mock-client run's needs_human checks, open checks and whole-deal stops alongside the real B runs", async () => {
    const db = freshDb();
    // The mock model reads no policy, so it hands every policy check to a person.
    await bRun(db, ["deal:D-006"], new MockModelClient(world), "m");
    let html = await page(db, { DB: db });
    expect(html).toContain("mock model reads no policy: a person must apply sections");
    // A model that never disposes leaves every check open after one nudge; a refusal stops the deal.
    await bRun(db, ["deal:D-006"], always([{ type: "text", text: "I think this deal is fine." }]), "o");
    const refused = await bRun(db, ["deal:D-008"], always([], "refusal"), "r");
    const items = await needsPersonItems(db, refused.run_id);
    expect(items.map((x) => x.kind)).toContain("deal");
    expect(items.find((x) => x.kind === "deal")!.note).toContain("the model declined to review this deal (refusal)");
    expect(items.filter((x) => x.kind === "open").length).toBeGreaterThan(0);
    html = await page(db, { DB: db });
    expect(html).toContain("What stopped the agent on this deal");
    expect(html).toContain("Whole deal");
    expect(html).toContain("The agent left this check without a disposition after one reminder");
    expect(await post(db, { run: refused.run_id, entity: "deal:D-008", check: "deal", reviewer: "Pat", resolution: "resolved", note: "Reviewed by hand." }, { DB: db })).toMatch(/resolved recorded/);
  });
});

describe("the review-loop report on needs-a-person checks", () => {
  it("counts the checks, the resolution rows and the finals per reviewer scope", async () => {
    const db = await fullSeed();
    const empty = await reviewLoopReport(db);
    expect(empty.checks).toMatchObject({ rows: 0, finals: 0, resolved: 0, dismissed: 0, reviewed_share: 0 });
    // The three visible-test B runs of the seed; its mock and holdout runs are not counted.
    expect(empty.checks).toMatchObject({ items: 13, runs: 3 });
    expect(empty.verdict).toMatch(/no resolution of a deal check/);

    const item = { run_id: DEMO_B_RUN_ID, entity: "deal:D-025", check_id: "stn_delivery" };
    const at = (ms: number) => new Date(Date.parse("2026-12-01T00:00:00Z") + ms);
    await resolveCheck(db, item, "Pat", "dismissed", "Counsel copy is fine.", at(0));
    await resolveCheck(db, item, "Sam", "resolved", "GC confirmed receipt.", at(60_000));
    await resolveCheck(db, { ...item, check_id: "inbound_safety", entity: "deal:D-037" }, "v@example.test", "dismissed", "Not a deal issue.", at(0), { ownerEmail: "v@example.test" });
    const r = await reviewLoopReport(db);
    expect(r.checks).toMatchObject({ items: 13, rows: 3, finals: 2, resolved: 1, dismissed: 1 });
    // 2 of the seed's 13 checks have a final.
    expect(r.checks.reviewed_share).toBe(0.1538);
    expect(r.checks.time_to_resolve_ms.n).toBe(2);
    expect(r.verdict).toMatch(/3 resolution rows on the Deal Monitor agent's needs-a-person checks, resolving to 2 finals \(1 resolved, 1 dismissed\)/);
    // The drafts and decisions parts are unchanged by check resolutions.
    expect(r.approvals).toEqual(empty.approvals);
    expect(r.overrides).toEqual(empty.overrides);
  });

  it("counts a needs_human disposition the queue lists even when its run logged no needs_human event for the deal", async () => {
    const db = await fullSeed();
    // As if the run had stopped after D-037's disposition and before core.ts closed the deal.
    await db.prepare(`DELETE FROM events WHERE run_id = ? AND entity = 'deal:D-037' AND json_extract(json, '$.attributes."clarity.b.kind"') = 'needs_human'`).bind(DEMO_B_RUN_ID).run();
    const html = await page(db);
    expect(html).toContain('id="chk-run-20261129T020312-d5400a-deal-D-037-inbound_safety"');
    expect(html.match(/hx-post="\/review\/check"/g)).toHaveLength(13);
    const before = await reviewLoopReport(db);
    expect(before.checks).toMatchObject({ items: 13, runs: 3 });
    await resolveCheck(db, { run_id: DEMO_B_RUN_ID, entity: "deal:D-037", check_id: "inbound_safety" }, "Pat", "resolved", "Sent to compliance.", new Date("2026-12-01T00:00:00Z"));
    const r = await reviewLoopReport(db);
    expect(r.checks).toMatchObject({ items: 13, finals: 1, reviewed_share: 0.0769 });
    expect(r.checks.time_to_resolve_ms.n).toBe(1);
  });
});
