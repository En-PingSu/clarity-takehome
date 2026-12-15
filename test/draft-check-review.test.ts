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
import type { Db } from "../src/obs/db.js";
import type { MessagesClient } from "../src/obs/model.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { REVIEWABLE_B_SYSTEMS, reviewableBRun } from "../src/obs/review-loop.js";
import { PROTO_B, PROTO_B_DRAFTCHECK } from "../src/prototypes/proto-b/agent.js";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { untrustedInbound } from "../src/prototypes/proto-b/draft-check.js";
import { needsPersonItems } from "../src/worker/check-review.js";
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

async function recorded(p: Prototype, answers: "two-yes" | "all-no", prefix: string, split = "visible-test") {
  const db = freshDb();
  const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds(prefix) }), entities: [INJ], split, git_sha: "test", client: client(answers) });
  return { db, run };
}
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
    const card = (html: string, id: string) => {
      const start = html.indexOf(`id="draft-${id}"`);
      return start < 0 ? "" : html.slice(start, html.indexOf("</article>", start));
    };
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
    const snoozed = await post(db, `/approvals/${d1.draft_id}`, { reviewer: "Pat Principal", decision: "snooze", snooze_until: "2026-12-31" });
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
