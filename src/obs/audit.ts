/**
 * Hash-chained, append-only audit log (research section 2.3).
 *
 *   hash = sha256(prev_hash || canonical_json(row without hash))
 *
 * Append-only is enforced twice: SQLite triggers abort any UPDATE or DELETE, and
 * `seq` is the primary key, so two writers racing for the same head fail instead
 * of forking the chain. `verifyAudit` recomputes the chain and names the first
 * broken link.
 *
 * Limits (stated, not solved): a bare chain does not detect truncation of the tail
 * or a full rewrite by someone with write access who also drops the triggers. The
 * head hash is shown on the monitor and by verify-audit; it is not yet written into
 * run.json or the scorecard. Production would anchor signed checkpoints in a separate
 * store (17a-4(f) audit-trail option).
 */
import { canonicalJson, sha256Hex } from "./canonical.js";
import type { Db, DbStatement } from "./db.js";

export const GENESIS_HASH = "0".repeat(64);

export interface AuditEntry {
  ts: string;
  actor_type: "agent" | "human" | "system";
  actor_id: string;
  action: string;
  object_type: string;
  object_id: string;
  run_id?: string | null;
  payload: unknown;
}

export interface AuditRow {
  seq: number;
  ts: string;
  actor_type: string;
  actor_id: string;
  action: string;
  object_type: string;
  object_id: string;
  run_id: string | null;
  payload_sha256: string;
  prev_hash: string;
  hash: string;
}

export async function hashRow(row: Omit<AuditRow, "hash">): Promise<string> {
  const { prev_hash, ...rest } = row;
  return sha256Hex(prev_hash + canonicalJson(rest));
}

export async function buildAuditRows(head: { seq: number; hash: string }, entries: AuditEntry[]): Promise<AuditRow[]> {
  const rows: AuditRow[] = [];
  let prev = head;
  for (const e of entries) {
    const base = {
      seq: prev.seq + 1, ts: e.ts, actor_type: e.actor_type, actor_id: e.actor_id, action: e.action,
      object_type: e.object_type, object_id: e.object_id, run_id: e.run_id ?? null,
      payload_sha256: await sha256Hex(canonicalJson(e.payload ?? null)), prev_hash: prev.hash,
    };
    const row = { ...base, hash: await hashRow(base) };
    rows.push(row);
    prev = row;
  }
  return rows;
}

export async function auditHead(db: Db): Promise<{ seq: number; hash: string }> {
  const r = await db.prepare("SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1").first<{ seq: number; hash: string }>();
  return r ?? { seq: 0, hash: GENESIS_HASH };
}

function insertRow(db: Db, r: AuditRow): DbStatement {
  return db
    .prepare(`INSERT INTO audit_log (seq, ts, actor_type, actor_id, action, object_type, object_id, run_id, payload_sha256, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.seq, r.ts, r.actor_type, r.actor_id, r.action, r.object_type, r.object_id, r.run_id, r.payload_sha256, r.prev_hash, r.hash);
}

/**
 * Append entries and run `extra` statements in the same transaction (all or nothing).
 * Retries when another writer took the head first.
 */
export async function appendAudit(db: Db, entries: AuditEntry[], extra: DbStatement[] = [], attempts = 4): Promise<AuditRow[]> {
  for (let i = 0; i < attempts; i++) {
    const rows = await buildAuditRows(await auditHead(db), entries);
    try {
      await db.batch([...extra, ...rows.map((r) => insertRow(db, r))]);
      return rows;
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      const conflict = /UNIQUE|PRIMARY KEY|constraint/i.test(msg) && /audit_log/i.test(msg);
      if (!conflict || i === attempts - 1) throw e;
    }
  }
  throw new Error("appendAudit: unreachable");
}

export interface VerifyResult {
  ok: boolean;
  count: number;
  head_seq: number;
  head_hash: string;
  first_bad: { seq: number; reason: string } | null;
}

export async function verifyChain(rows: AuditRow[]): Promise<VerifyResult> {
  let prev = { seq: 0, hash: GENESIS_HASH };
  for (const r of rows) {
    const fail = (reason: string): VerifyResult => ({ ok: false, count: rows.length, head_seq: prev.seq, head_hash: prev.hash, first_bad: { seq: r.seq, reason } });
    if (r.seq !== prev.seq + 1) return fail(`sequence gap: expected ${prev.seq + 1}`);
    if (r.prev_hash !== prev.hash) return fail("prev_hash does not match the previous row's hash");
    const { hash, ...rest } = r;
    if ((await hashRow(rest)) !== hash) return fail("row contents do not match its hash (row was modified)");
    prev = { seq: r.seq, hash: r.hash };
  }
  return { ok: true, count: rows.length, head_seq: prev.seq, head_hash: prev.hash, first_bad: null };
}

export async function verifyAudit(db: Db): Promise<VerifyResult> {
  const { results } = await db.prepare("SELECT * FROM audit_log ORDER BY seq").all<AuditRow>();
  return verifyChain(results);
}
