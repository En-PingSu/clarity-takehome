/**
 * Reconcile the deal sandbox's pre-ledger spend into the main database's spend ledger, once, at the
 * cutover to migrations/0009 (docs/deploy.md, "Spend ledger", steps for the next redeploy).
 *
 *   npx tsx scripts/ledger-reconcile-sandbox.ts <local copy of the sandbox database (.sqlite)> > reconcile.sql
 *
 * Reads the copy read-only and prints INSERT statements for the main database: one 'backfill' row per
 * model call of a live-mode run in the sandbox database, ref 'sandbox_model_call:<span id>'. Every
 * statement ends ON CONFLICT DO NOTHING, so applying the file twice adds nothing the second time, and
 * each statement skips itself once the main ledger has a non-backfill row from before the call (the
 * new code already counts spend from then on). It never opens a deployed database: the author makes
 * the copy and applies the output (`wrangler d1 execute <main> --file reconcile.sql`).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface SandboxCall { span_id: string; ts: string; started_at: string; cost_usd: number }

const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** The SQL that adds these calls to the main ledger, idempotently. */
export function reconcileSql(calls: SandboxCall[]): string {
  const lines = ["-- Sandbox spend before the shared ledger, reconciled into the main ledger. Idempotent."];
  for (const c of calls) {
    const micro = Math.round(c.cost_usd * 1e6);
    if (!Number.isFinite(micro) || micro <= 0) continue;
    lines.push(`INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note) SELECT ${q(c.ts)}, 'backfill', 'spend', ${q(`sandbox_model_call:${c.span_id}`)}, '', ${micro}, 'sandbox model_calls' WHERE ${q(c.started_at)} < COALESCE((SELECT MIN(ts) FROM spend_ledger WHERE source <> 'backfill'), '9999') ON CONFLICT(ref, part, kind) DO NOTHING;`);
  }
  return `${lines.join("\n")}\n`;
}

export function sandboxCalls(path: string): SandboxCall[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(`SELECT m.span_id, m.ts, r.started_at, m.cost_usd FROM model_calls m JOIN runs r ON r.run_id = m.run_id
      WHERE r.mode = 'live' AND m.cost_usd IS NOT NULL AND m.cost_usd > 0 ORDER BY m.ts, m.span_id`).all() as unknown as SandboxCall[];
  } finally {
    db.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const path = process.argv[2] ? resolve(process.argv[2]) : "";
  if (!path || !existsSync(path)) {
    console.error("usage: npx tsx scripts/ledger-reconcile-sandbox.ts <local copy of the sandbox database (.sqlite)>");
    process.exit(2);
  }
  process.stdout.write(reconcileSql(sandboxCalls(path)));
}
