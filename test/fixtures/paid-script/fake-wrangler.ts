/**
 * Stands in for wrangler's getPlatformProxy in paid-script tests: the shared spend ledger is a
 * migrated node:sqlite file at FAKE_LEDGER_DB with a $25 monthly threshold, so the scripts reserve and
 * settle as they would against the local D1, and the test reads the file afterwards.
 */
import { fileURLToPath } from "node:url";
import { openNodeDb, type NodeDb } from "../../../src/obs/node-db.js";

let db: NodeDb | null = null;

export async function getPlatformProxy(): Promise<{ env: { DB: NodeDb; MONTHLY_SPEND_CAP_USD: string }; dispose(): Promise<void> }> {
  const path = process.env.FAKE_LEDGER_DB;
  if (!path) throw new Error("FAKE_LEDGER_DB is not set");
  db ??= openNodeDb(path, { migrationsDir: fileURLToPath(new URL("../../../migrations", import.meta.url)) });
  return { env: { DB: db, MONTHLY_SPEND_CAP_USD: "25" }, async dispose() {} };
}
