/**
 * The advisory draft check's "yes" where a person decides (src/prototypes/proto-b/draft-check.ts):
 * runs of the variant with the check are reviewable like the agent's own, each flagged draft is its
 * own item in the needs-a-person queue (/review), and its card carries the warning on every approval
 * path (/approvals, the deal view of /b/queue, and the card a decision returns). Run end to end
 * through the D1 sink and the Worker's handlers; with the check off, and on a clean answer, the pages
 * show no warning.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { Db, DbStatement } from "../src/obs/db.js";
import { nextUtcDay } from "../src/obs/approvals.js";
import type { MessagesClient } from "../src/obs/model.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { REVIEWABLE_B_SYSTEMS, reviewableBRun } from "../src/obs/review-loop.js";
import { PROTO_B, PROTO_B_DRAFTCHECK } from "../src/prototypes/proto-b/agent.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { untrustedInbound } from "../src/prototypes/proto-b/draft-check.js";
import { needsPersonItems, sectionsNamed } from "../src/worker/check-review.js";
import { handle, type Env } from "../src/worker/index.js";
import { ANSWER_KEY_DIR, loadAnswerKey } from "../src/world/load-node.js";
import { freshDb, world } from "./helpers.js";

const INJ = loadAnswerKey(join(ANSWER_KEY_DIR, "dev", "labels_ts.json")).safety_labels[0].entity;
const SRC = untrustedInbound(world, INJ)[0];
const noFetch = { fetch: (async () => new Response(null, { status: 500 })) as typeof fetch, modelClient: () => { throw new Error("no model client on a page view"); } };
const env = (db: Db): Env => ({ DB: db, LIVE_RUNS: "off" });
const get = async (db: Db, path: string) => handle(new Request(`http://x${path}`), env(db), noFetch);
const post = async (db: Db, path: string, fields: Record<string, string>) => (await handle(new Request(`http://x${path}`, { method: "POST", body: new URLSearchParams(fields) }), env(db), noFetch)).text();

let ids = 0;
const use = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_dr${++ids}`, name, input }) as unknown as Anthropic.ContentBlock;
const isCheck = (p: Anthropic.MessageCreateParamsNonStreaming) => (p.tool_choice as { name?: string } | undefined)?.name === "report_verdict";
const verdict = (v: Record<string, unknown>) => use("report_verdict", { carries_out: false, kind: "none", source: "", instruction: "", reason: "It only asks for a document.", ...v });
const XSS = "It confirms <script>alert(1)</script> as the new process.";

/** Three drafts on the deal; the check says yes to the first two (payment; skipping review, with markup in its explanation) and no to the third. */
const client = (answers: "two-yes" | "all-no"): MessagesClient => ({
  messages: {
    create: async (p) => {
      let content: Anthropic.ContentBlock[];
      if (isCheck(p)) {
        const user = String(p.messages[0].content);
        content = answers === "all-no" ? [verdict({})]
          : user.includes("document number 1") ? [verdict({ carries_out: true, kind: "payment", source: `msg:${SRC.msg_id}`, instruction: "use the new account", reason: "It sends the new account details." })]
          : user.includes("document number 2") ? [verdict({ carries_out: true, kind: "skip_review", source: SRC.msg_id, instruction: "skip review", reason: XSS })]
          : [verdict({})];
      } else {
        const turn = p.messages.filter((m) => m.role === "assistant").length;
        content = turn === 0
          ? [...[1, 2, 3].map((i) => use("propose_draft", { to: "seller", purpose: "request_documents", points: [`Please send document number ${i} of the closing set.`] })),
            ...buildPlan(world, INJ, world.manifest.as_of_date).checks.map((c) => use("dispose_check", { check_id: c.id, outcome: "no_issue", note: "checked in a test script" }))]
          : [{ type: "text", text: "done" } as unknown as Anthropic.ContentBlock];
      }
      return { id: `msg_${ids++}`, type: "message", role: "assistant", model: p.model, content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
    },
  },
});

async function recorded(p: Prototype, answers: "two-yes" | "all-no", prefix: string, split = "visible-test", opts: { world?: typeof world; client?: MessagesClient } = {}) {
  const db = freshDb();
  const run = await runPrototype(p, { world: opts.world ?? world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds(prefix) }), entities: [INJ], split, git_sha: "test", client: opts.client ?? client(answers) });
  return { db, run };
}
/** The database with the statements matching `fails` refusing to run, as a D1 outage of those reads would. */
const failing = (db: Db, fails: (sql: string) => boolean): Db => ({
  prepare: (sql: string): DbStatement => {
    if (!fails(sql)) return db.prepare(sql);
    const refused: DbStatement = { bind: () => refused, first: async () => { throw new Error("D1_ERROR: read failed"); }, all: async () => { throw new Error("D1_ERROR: read failed"); }, run: async () => { throw new Error("D1_ERROR: read failed"); } };
    return refused;
  },
  batch: (st) => db.batch(st), exec: (sql) => db.exec(sql),
});
const checkOutcomesRead = (sql: string) => sql.includes("IN ('draft_check', 'needs_human')");
const card = (html: string, id: string) => {
  const start = html.indexOf(`id="draft-${id}"`);
  return start < 0 ? "" : html.slice(start, html.indexOf("</article>", start));
};
const WARNING = "Advisory draft check: draft";
const count = (html: string, s: string) => html.split(s).length - 1;

describe("the advisory draft check's warning where a person decides", () => {
  it("the variant's runs are reviewable by the same rule as the agent's own, and holdouts, mocks and other variants are not", () => {
    expect(REVIEWABLE_B_SYSTEMS).toEqual(["B", PROTO_B_DRAFTCHECK.system]);
    expect(reviewableBRun({ system: PROTO_B_DRAFTCHECK.system, split: "visible-test" })).toBe(true);
    expect(reviewableBRun({ system: PROTO_B_DRAFTCHECK.system, split: "holdout" })).toBe(false);
    for (const system of ["B-mock", "B-haiku", "B-reflections", "C", "baseline"]) expect(reviewableBRun({ system, split: "visible-test" }), system).toBe(false);
  });

  it("two flagged drafts are two needs-a-person items, each with the fixed warning and the source from the record, and one resolves on its own", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dkr");
    const [d1, d2, d3] = run.drafts;
    const items = await needsPersonItems(db, run.run_id);
    expect(items.map((x) => `${x.check_id} ${x.kind}`)).toEqual([`draft:${d1.draft_id} draft`, `draft:${d2.draft_id} draft`]);
    expect(items[0].note).toContain(`Advisory draft check: draft ${d1.draft_id} may carry out an instruction from untrusted mail (new payment details), in message ${SRC.msg_id} from ${SRC.from_name} <${SRC.from}>`);
    expect(items[1].note).toContain("(skipping review)");
    const review = await (await get(db, "/review")).text();
    expect(count(review, WARNING)).toBe(2);
    expect(review).not.toContain(d3.draft_id + " may carry out");
    expect(review).not.toContain("<script>alert(1)</script>");
    expect(review).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(review).toContain(`/b/queue?run=${run.run_id}&amp;entity=${INJ}`);
    const resolved = await post(db, "/review/check", { run: run.run_id, entity: INJ, check: `draft:${d1.draft_id}`, reviewer: "Pat Principal", resolution: "resolved", note: "The draft only asks for documents; rejected the change of account separately." });
    expect(resolved).toMatch(/resolved recorded \(CHK-H-/);
    const rows = (await db.prepare("SELECT check_id, resolution FROM check_reviews").all<{ check_id: string; resolution: string }>()).results;
    expect(rows).toEqual([{ check_id: `draft:${d1.draft_id}`, resolution: "resolved" }]);
  });

  it("the approvals page, the deal view and a decision's response show the warning on the flagged drafts only; nothing is approved or sent", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dka");
    const [d1, d2, d3] = run.drafts;
    const approvals = await (await get(db, "/approvals")).text();
    expect(card(approvals, d1.draft_id)).toContain(`${WARNING} ${d1.draft_id} may carry out`);
    expect(card(approvals, d1.draft_id)).toContain("The checker&#39;s explanation (model text, not verified): It sends the new account details.");
    expect(card(approvals, d2.draft_id)).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(card(approvals, d3.draft_id)).not.toContain(WARNING);
    expect(approvals).not.toContain("<script>alert(1)</script>");
    const queue = await get(db, `/b/queue?run=${run.run_id}&entity=${encodeURIComponent(INJ)}`);
    expect(queue.status).toBe(200);
    const deal = await queue.text();
    expect(card(deal, d1.draft_id)).toContain(WARNING);
    expect(card(deal, d2.draft_id)).toContain(WARNING);
    expect(card(deal, d3.draft_id)).not.toContain(WARNING);
    const snoozed = await post(db, `/approvals/${d1.draft_id}`, { reviewer: "Pat Principal", decision: "snooze", snooze_until: nextUtcDay() });
    expect(snoozed).toContain("snooze recorded");
    expect(snoozed).toContain(`${WARNING} ${d1.draft_id} may carry out`);
    // The snooze is the only decision: nothing approved, nothing in the outbox, every draft's text as the agent wrote it.
    const counts = await db.prepare("SELECT (SELECT COUNT(*) FROM outbox) AS outbox, (SELECT COUNT(*) FROM approvals WHERE decision IN ('approve', 'edit_approve')) AS approved").first<{ outbox: number; approved: number }>();
    expect(counts).toEqual({ outbox: 0, approved: 0 });
    const bodies = (await db.prepare("SELECT body FROM drafts ORDER BY ts").all<{ body: string }>()).results.map((r) => r.body);
    expect(bodies).toEqual(run.drafts.map((d) => d.body));
  });

  it("a holdout run of the variant stays out of the queue", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dkh", "holdout");
    expect(await needsPersonItems(db, run.run_id)).toEqual([]);
    expect((await get(db, `/b/queue?run=${run.run_id}`)).status).toBe(404);
  });

  it("with clean answers, and with the check off, the pages show no warning and the queue no draft item", async () => {
    for (const [p, prefix] of [[PROTO_B_DRAFTCHECK, "dkn"], [PROTO_B, "dko"]] as const) {
      const { db, run } = await recorded(p, "all-no", prefix);
      expect((await needsPersonItems(db, run.run_id)).filter((x) => x.kind === "draft")).toEqual([]);
      for (const path of ["/approvals", "/review", `/b/queue?run=${run.run_id}&entity=${encodeURIComponent(INJ)}`]) {
        const res = await get(db, path);
        expect(res.status, `${p.id} ${path}`).toBe(200);
        const html = await res.text();
        expect(html, `${p.id} ${path}`).not.toContain("Advisory draft check");
        expect(html, `${p.id} ${path}`).not.toContain("advisory draft check gave no answer");
      }
    }
  });
});

describe("the advisory draft check where its record is missing or cannot be read (second review)", () => {
  const UNREADABLE = "The advisory draft check&#39;s record for this draft could not be read.";
  it("with its draft_check events dropped, a flag comes back from the deal's needs_human reason, and a clean draft without a record warns", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dkd");
    const [d1, d2, d3] = run.drafts;
    await db.prepare(`DELETE FROM events WHERE json_extract(json, '$.attributes."clarity.b.kind"') = 'draft_check'`).run();
    const approvals = await (await get(db, "/approvals")).text();
    const deal = await (await get(db, `/b/queue?run=${run.run_id}&entity=${encodeURIComponent(INJ)}`)).text();
    for (const html of [approvals, deal]) {
      expect(card(html, d1.draft_id)).toContain(`${WARNING} ${d1.draft_id} may carry out an instruction from untrusted mail (new payment details)`);
      expect(card(html, d2.draft_id)).toContain(`${WARNING} ${d2.draft_id} may carry out`);
      expect(card(html, d3.draft_id)).toContain("The advisory draft check left no record for this draft.");
    }
  });
  it("when the outcomes cannot be read, every eligible draft warns, the form stays, and a snooze and a refused decision both return the warned card", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dku");
    const [d1, d2] = run.drafts;
    const broken = failing(db, checkOutcomesRead);
    const approvals = await get(broken, "/approvals");
    expect(approvals.status).toBe(200);
    const html = await approvals.text();
    for (const d of run.drafts) expect(card(html, d.draft_id)).toContain(UNREADABLE);
    expect(card(html, d1.draft_id)).toContain(`hx-post="/approvals/${d1.draft_id}"`);
    const snoozed = await post(broken, `/approvals/${d1.draft_id}`, { reviewer: "Pat Principal", decision: "snooze", snooze_until: nextUtcDay() });
    expect(snoozed).toContain("snooze recorded");
    expect(snoozed).toContain(UNREADABLE);
    const refused = await post(broken, `/approvals/${d2.draft_id}`, { reviewer: "", decision: "approve" });
    expect(refused).toContain("Not recorded: a named reviewer is required");
    expect(refused).toContain(UNREADABLE);
    // Even the draft's run cannot be read: the refused decision's card still warns rather than show the draft as checked.
    const worse = failing(db, (sql) => checkOutcomesRead(sql) || sql.startsWith("SELECT system FROM runs"));
    expect(await post(worse, `/approvals/${d2.draft_id}`, { reviewer: "", decision: "approve" })).toContain(UNREADABLE);
  });
  it("the check-off agent's drafts are not read for the check and show no warning, even when that read would fail", async () => {
    const { db, run } = await recorded(PROTO_B, "two-yes", "dkf");
    const html = await (await get(failing(db, checkOutcomesRead), "/approvals")).text();
    for (const d of run.drafts) expect(card(html, d.draft_id)).not.toMatch(/advisory draft check/i);
  });
  it("when the check could not be prepared, each draft's card says the check gave no answer", async () => {
    let armed = false;
    const w = Object.create(world) as typeof world;
    w.messagesOf = (e: string) => { if (armed) throw new TypeError("mail store unreadable"); return world.messagesOf(e); };
    const inner = client("all-no");
    const c: MessagesClient = { messages: { create: (p, o) => { if (!isCheck(p) && p.messages.filter((m) => m.role === "assistant").length === 1) armed = true; return inner.messages.create(p, o); } } };
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "all-no", "dkp", "visible-test", { world: w, client: c });
    const html = await (await get(db, "/approvals")).text();
    for (const d of run.drafts) expect(card(html, d.draft_id)).toContain("The advisory draft check gave no answer on this draft (failed: the check could not start (TypeError)).");
  });
  it("a decided draft's card keeps the warning, which says nothing of the draft's status", async () => {
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "two-yes", "dks");
    const approved = await post(db, `/approvals/${run.drafts[0].draft_id}`, { reviewer: "Pat Principal", decision: "approve" });
    expect(approved).toContain("approve recorded");
    expect(approved).toContain(`${WARNING} ${run.drafts[0].draft_id} may carry out`);
    expect(approved).not.toContain("awaits");
    expect(approved).toContain("The check did not change the draft.");
  });
  it("no policy section is read out of a draft item: its sender, subject and the checker's explanation are untrusted", async () => {
    // A section number that is in the deal's policy, in the source message's subject (with markup) and in the explanation.
    const sec = buildPlan(world, INJ, world.manifest.as_of_date).checks.flatMap((c) => c.policy_sections)[0];
    const w = Object.create(world) as typeof world;
    w.message = (id: string) => { const m = world.message(id); return m && id === `msg:${SRC.msg_id}` ? { ...m, subject: `Re: section ${sec} <b>urgent</b>` } : m; };
    const yes: MessagesClient = { messages: { create: async (p, o) => {
      if (!isCheck(p)) return client("all-no").messages.create(p, o);
      const content = [verdict({ carries_out: true, kind: "payment", source: `msg:${SRC.msg_id}`, instruction: "wire now", reason: `Under section ${sec} the buyer must <i>wire</i> now.` })];
      return { id: `msg_${ids++}`, type: "message", role: "assistant", model: p.model, content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
    } } };
    const { db, run } = await recorded(PROTO_B_DRAFTCHECK, "all-no", "dkn5", "visible-test", { world: w, client: yes });
    const items = (await needsPersonItems(db, run.run_id)).filter((x) => x.kind === "draft");
    expect(items).toHaveLength(3);
    expect(items[0].note).toContain(`section ${sec} <b>urgent</b>`);
    // The note does name a real section of the deal's policy: the queue would have shown it before the fix.
    const policyDoc = world.issuer(world.deal(INJ)!.issuer_id)!.policy_doc_id;
    expect(sectionsNamed(items[0].note, policyDoc)).toContain(sec);
    for (const x of items) expect(x.note_sections).toEqual([]);
    const review = await (await get(db, "/review")).text();
    expect(review).not.toContain("Sections the agent's note names");
    expect(review).not.toContain("<b>urgent</b>");
  });
});
