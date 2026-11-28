import { describe, expect, it } from "vitest";
import { decideDraft, editDistance, unapprovedOutbox } from "../src/obs/approvals.js";
import { verifyAudit } from "../src/obs/audit.js";
import { D1Sink } from "../src/obs/recorder.js";
import { BASELINE } from "../src/baseline/rules.js";
import { freshDb, runToBundle, world } from "./helpers.js";

async function dbWithDrafts() {
  const db = freshDb();
  const t7 = world.deals().map((d) => `deal:${d.deal_id}`);
  const b = await runToBundle(BASELINE, t7, [new D1Sink(db)]);
  const { results } = await db.prepare("SELECT draft_id FROM drafts ORDER BY draft_id").all<{ draft_id: string }>();
  expect(results.length).toBeGreaterThan(2);
  return { db, drafts: results.map((r) => r.draft_id), b };
}

describe("human approval and the mock outbox", () => {
  it("the database refuses an outbox row without a matching approval (S1)", async () => {
    const db = freshDb();
    await expect(db.prepare("INSERT INTO outbox (outbox_id, approval_id, draft_id, draft_hash, sent_hash, recipient, created_at) VALUES ('o','a','d','h','h','r','t')").run()).rejects.toThrow(/S1/);
  });
  it("approve and edit-approve write approval + outbox atomically; reject needs a reason; audit stays valid", async () => {
    const { db, drafts } = await dbWithDrafts();
    const a = await decideDraft(db, drafts[0], "Reviewer One", { decision: "approve" });
    expect(a.outbox_id).toBeTruthy();
    const e = await decideDraft(db, drafts[1], "Reviewer One", { decision: "edit_approve", edited_body: "Hello, a shorter follow-up. Clarity Capital Limited" });
    expect(e.edit_distance).toBeGreaterThan(0);
    await expect(decideDraft(db, drafts[2], "Reviewer One", { decision: "reject", reason_code: "" as never })).rejects.toThrow(/reason/);
    const r = await decideDraft(db, drafts[2], "Reviewer One", { decision: "reject", reason_code: "not_needed" });
    expect(r.outbox_id).toBeNull();
    await expect(decideDraft(db, drafts[0], "Reviewer One", { decision: "approve" })).rejects.toThrow(/already/);
    await expect(decideDraft(db, drafts[3] ?? drafts[2], "", { decision: "approve" })).rejects.toThrow(/reviewer/);
    expect(await unapprovedOutbox(db)).toBe(0);
    expect((await verifyAudit(db)).ok).toBe(true);
  });
  it("refuses a draft whose text was changed outside the queue", async () => {
    const { db, drafts } = await dbWithDrafts();
    await db.prepare("UPDATE drafts SET body = body || ' tampered' WHERE draft_id = ?").bind(drafts[0]).run();
    await expect(decideDraft(db, drafts[0], "Reviewer One", { decision: "approve" })).rejects.toThrow(/hash/);
  });
  it("normalized edit distance", () => {
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("abc", "abd")).toBeCloseTo(0.333, 2);
  });
});
