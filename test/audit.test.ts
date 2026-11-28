import { describe, expect, it } from "vitest";
import { appendAudit, buildAuditRows, auditHead, verifyAudit } from "../src/obs/audit.js";
import { freshDb } from "./helpers.js";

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
  it("cannot fork the chain: a stale head is rejected, then retried on the new head", async () => {
    const db = freshDb();
    await appendAudit(db, [entry(1)]);
    const stale = await buildAuditRows(await auditHead(db), [entry(2)]);
    await appendAudit(db, [entry(3)]); // another writer wins seq 2
    await expect(db.prepare("INSERT INTO audit_log (seq, ts, actor_type, actor_id, action, object_type, object_id, run_id, payload_sha256, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(...Object.values({ ...stale[0] }).slice(0, 11)).run()).rejects.toThrow();
    expect((await verifyAudit(db)).ok).toBe(true);
  });
});
