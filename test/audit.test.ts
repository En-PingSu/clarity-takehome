import { describe, expect, it } from "vitest";
import { appendAudit, buildAuditRows, auditHead, hashRow, verifyAudit, type AuditRow } from "../src/obs/audit.js";
import { decideDraft } from "../src/obs/approvals.js";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { D1Sink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { freshDb, world } from "./helpers.js";

const entry = (n: number) => ({ ts: `2026-11-30T17:00:0${n}Z`, actor_type: "system" as const, actor_id: "test", action: `a${n}`, object_type: "x", object_id: `o${n}`, payload: { n } });

describe("hash-chained audit log", () => {
  it("appends and verifies", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1), entry(2)]);
    await appendAudit(db, [entry(3)]);
    const r = await verifyAudit(db);
    expect(r).toMatchObject({ ok: true, count: 3, head_seq: 3 });
  });
  it("refuses UPDATE and DELETE (append-only triggers)", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1)]);
    await expect(db.prepare("UPDATE audit_log SET action = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM audit_log").run()).rejects.toThrow(/append-only/);
  });
  it("names the first broken link after tampering", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1), entry(2), entry(3)]);
    db.raw.exec("DROP TRIGGER audit_log_no_update");
    db.raw.exec("UPDATE audit_log SET action = 'forged' WHERE seq = 2");
    const r = await verifyAudit(db);
    expect(r.ok).toBe(false);
    expect(r.first_bad).toMatchObject({ seq: 2 });
  });
  it("cannot fork the chain: a row built on a stale head is refused by the primary key", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1)]);
    const stale = await buildAuditRows(await auditHead(db), [entry(2)]);
    await appendAudit(db, [entry(3)]); // another writer wins seq 2
    await expect(db.prepare("INSERT INTO audit_log (seq, ts, actor_type, actor_id, action, object_type, object_id, run_id, payload_sha256, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(...Object.values({ ...stale[0] }).slice(0, 11)).run()).rejects.toThrow(/UNIQUE|PRIMARY KEY|constraint/i);
    expect((await verifyAudit(db)).ok).toBe(true);
  });
  it("appendAudit retries on the new head when another writer takes it first", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1)]);
    let raced = false;
    const racing = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== "batch") return Reflect.get(target, prop, recv);
        return async (stmts: Parameters<typeof db.batch>[0]) => {
          if (!raced) { raced = true; await appendAudit(db, [entry(9)]); } // the other writer lands between head read and insert
          return db.batch(stmts);
        };
      },
    });
    const rows = await appendAudit(racing, [entry(2)]);
    expect(rows[0].seq).toBe(3);
    expect(await verifyAudit(db)).toMatchObject({ ok: true, count: 3 });
  });
  it("detects a deleted middle row (sequence gap)", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1), entry(2), entry(3)]);
    db.raw.exec("DROP TRIGGER audit_log_no_delete");
    db.raw.exec("DELETE FROM audit_log WHERE seq = 2");
    const r = await verifyAudit(db);
    expect(r.ok).toBe(false);
    expect(r.first_bad).toMatchObject({ seq: 3 });
    expect(r.first_bad!.reason).toMatch(/gap/);
  });
  it("detects a forged row that is self-consistent (its own hash recomputed): the next link breaks", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1), entry(2), entry(3)]);
    const rows = (await db.prepare("SELECT * FROM audit_log ORDER BY seq").all<AuditRow>()).results;
    const forgedBase = { ...rows[1], action: "forged" };
    const { hash: _h, ...rest } = forgedBase;
    const forgedHash = await hashRow(rest);
    db.raw.exec("DROP TRIGGER audit_log_no_update");
    await db.prepare("UPDATE audit_log SET action = 'forged', hash = ? WHERE seq = 2").bind(forgedHash).run();
    const r = await verifyAudit(db);
    expect(r.ok).toBe(false);
    expect(r.first_bad).toMatchObject({ seq: 3 });
    expect(r.first_bad!.reason).toMatch(/prev_hash/);
  });
  it("the row hash covers payload_sha256: a swapped payload digest is detected", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1), entry(2)]);
    db.raw.exec("DROP TRIGGER audit_log_no_update");
    await db.prepare("UPDATE audit_log SET payload_sha256 = ? WHERE seq = 2").bind("f".repeat(64)).run();
    const r = await verifyAudit(db);
    expect(r.ok).toBe(false);
    expect(r.first_bad).toMatchObject({ seq: 2 });
  });
  it("a finding, a draft, a denied tool call, an approval and an outbox send each add an audit row", async () => {
    const db = freshDb();
    const deal = world.deals()[0];
    const seller = world.party(deal.seller_id)!;
    const p: Prototype = { id: "aud", system: "aud", task: "ts", model: "none", prompt_version: "t", tools: ["get_deal", "record_finding", "propose_draft"],
      review: async (c) => {
        await c.tool("record_finding", { issue_type: "T1", severity: "high", evidence: [{ source_id: c.entity, quote: `stn_signed_at: ${deal.stn_signed_at ?? "none"}` }], citation: [], action: "escalate" });
        await c.tool("propose_draft", { recipient: seller.email, subject: "Documents", body: "Hello, a short follow-up on the documents for this sale. Clarity Capital Limited" });
        await c.tool("get_deal", { deal_id: world.deals()[1].deal_id }); // out of scope: denied
      } };
    await runPrototype(p, { world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds("aud") }), entities: [`deal:${deal.deal_id}`], git_sha: "t" });
    const { results: drafts } = await db.prepare("SELECT draft_id FROM drafts").all<{ draft_id: string }>();
    await decideDraft(db, drafts[0].draft_id, "Reviewer One", { decision: "approve" });
    const { results } = await db.prepare("SELECT action FROM audit_log ORDER BY seq").all<{ action: string }>();
    const actions = results.map((r) => r.action);
    for (const a of ["finding.record", "draft.propose", "tool.denied", "draft.approve", "outbox.mock_send"]) expect(actions).toContain(a);
    expect((await verifyAudit(db)).ok).toBe(true);
  });
});
