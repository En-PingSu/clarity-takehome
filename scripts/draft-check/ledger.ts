/**
 * The shared spend ledger's file for the draft check round, picked by name and checked: the local D1
 * file of wrangler.toml's top-level DB binding (localD1File, workerd's name for that binding's
 * database_id), never SANDBOX_DB's, which holds the same tables once migrated. The round reaches it
 * through node:sqlite, as the ownership ablation did, because wrangler's local proxy cannot listen in
 * the sandbox the round ran in.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ledgerSpendSince, monthStartIso } from "../../src/obs/spend-ledger.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { dbBindingId, localD1File, localD1Name } from "../realism/router-round-lib.js";

export function sharedLedgerFile(root = REPO_ROOT): { file: string; database_id: string } {
  const file = localD1File(root);
  const database_id = dbBindingId(root);
  if (basename(file) !== `${localD1Name(database_id)}.sqlite`) throw new Error(`${file} is not the DB binding's local D1 file`);
  const top = readFileSync(join(root, "wrangler.toml"), "utf8").split(/^\[env\./m)[0];
  const sandbox = top.split(/^\[\[d1_databases\]\]\s*$/m).slice(1).find((b) => /^binding\s*=\s*"SANDBOX_DB"\s*$/m.test(b));
  const sandboxId = sandbox ? /^database_id\s*=\s*"([^"]+)"/m.exec(sandbox)?.[1] : undefined;
  if (!sandboxId || sandboxId === database_id || basename(file) === `${localD1Name(sandboxId)}.sqlite`) throw new Error("the ledger file could not be told apart from SANDBOX_DB's");
  const db = openNodeDb(file);
  try {
    if (!db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'").get()) throw new Error(`${file} has no spend_ledger table`);
  } finally {
    db.close();
  }
  return { file, database_id };
}

/** This month's total in the ledger file (reservations not yet settled count in full). */
export async function monthTotal(file: string): Promise<number> {
  const db = openNodeDb(file);
  try { return await ledgerSpendSince(db, monthStartIso()); } finally { db.close(); }
}
