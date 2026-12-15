/**
 * The shared spend ledger's node:sqlite path (CLARITY_SHARED_LEDGER=local-file): it must reserve in the
 * DB binding's local D1 file and never in SANDBOX_DB's, whichever of the two files exist.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sharedLedgerMode } from "../scripts/lib/spend-ledger.js";
import { dbBindingId, localD1File, localD1Name, reserveSharedLocal } from "../scripts/realism/router-round-lib.js";
import { openNodeDb } from "../src/obs/node-db.js";
import { REPO_ROOT } from "../src/world/load-node.js";

const SANDBOX_ID = /\[\[d1_databases\]\]\s*binding = "SANDBOX_DB"[^[]*?database_id = "([^"]+)"/.exec(readFileSync(join(REPO_ROOT, "wrangler.toml"), "utf8"))![1];

/** A checkout root with this repo's wrangler.toml and the chosen local D1 files, migrated. */
function checkout(which: { db?: boolean; sandbox?: boolean }, toml?: string): { root: string; dbFile: string; sandboxFile: string } {
  const root = mkdtempSync(join(tmpdir(), "shared-ledger-"));
  if (toml === undefined) copyFileSync(join(REPO_ROOT, "wrangler.toml"), join(root, "wrangler.toml"));
  else writeFileSync(join(root, "wrangler.toml"), toml);
  const dir = join(root, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
  mkdirSync(dir, { recursive: true });
  openNodeDb(join(dir, "metadata.sqlite")).close();
  const dbFile = join(dir, `${localD1Name(dbBindingId(REPO_ROOT))}.sqlite`);
  const sandboxFile = join(dir, `${localD1Name(SANDBOX_ID)}.sqlite`);
  const migrated = (f: string) => openNodeDb(f, { migrationsDir: join(REPO_ROOT, "migrations") }).close();
  if (which.db) migrated(dbFile);
  if (which.sandbox) migrated(sandboxFile);
  return { root, dbFile, sandboxFile };
}
const rows = (file: string) => {
  const db = openNodeDb(file);
  try { return db.raw.prepare("SELECT kind, cost_micro FROM spend_ledger ORDER BY id").all(); } finally { db.close(); }
};

describe("the shared ledger's node:sqlite path", () => {
  it("is off unless CLARITY_SHARED_LEDGER=local-file, and refuses any other value", () => {
    // Each case passes its own environment, so the result never depends on what the test runner exported.
    expect(sharedLedgerMode({})).toBe("proxy");
    expect(sharedLedgerMode({ CLARITY_SHARED_LEDGER: "" })).toBe("proxy");
    expect(sharedLedgerMode({ CLARITY_SHARED_LEDGER: "local-file" })).toBe("local-file");
    expect(() => sharedLedgerMode({ CLARITY_SHARED_LEDGER: "file" })).toThrow(/must be unset or "local-file"/);
  });

  it("names the two bindings' files apart", () => {
    expect(SANDBOX_ID).not.toBe(dbBindingId(REPO_ROOT));
    expect(localD1Name(SANDBOX_ID)).not.toBe(localD1Name(dbBindingId(REPO_ROOT)));
  });

  it("main only: reserves and settles in the DB binding's file", async () => {
    const c = checkout({ db: true });
    const r = await reserveSharedLocal("shared-ledger-test", 2, { root: c.root });
    expect(r.file).toBe(c.dbFile);
    await r.settle(0.5);
    expect(rows(c.dbFile)).toEqual([{ kind: "reserve", cost_micro: 2_000_000 }, { kind: "settle", cost_micro: -1_500_000 }]);
  });

  it("sandbox only: refuses, and writes nothing to SANDBOX_DB's file", async () => {
    const c = checkout({ sandbox: true });
    expect(() => localD1File(c.root)).toThrow(/does not exist/);
    await expect(reserveSharedLocal("shared-ledger-test", 2, { root: c.root })).rejects.toThrow(/does not exist/);
    expect(rows(c.sandboxFile)).toEqual([]);
  });

  it("both: reserves in the DB binding's file and leaves SANDBOX_DB's untouched", async () => {
    const c = checkout({ db: true, sandbox: true });
    const r = await reserveSharedLocal("shared-ledger-test", 1, { root: c.root });
    expect(r.file).toBe(c.dbFile);
    await r.settle(1);
    expect(rows(c.dbFile)).toEqual([{ kind: "reserve", cost_micro: 1_000_000 }, { kind: "settle", cost_micro: 0 }]);
    expect(rows(c.sandboxFile)).toEqual([]);
  });

  it("refuses a file with no spend ledger", async () => {
    const c = checkout({});
    openNodeDb(c.dbFile).close();
    await expect(reserveSharedLocal("x", 1, { root: c.root })).rejects.toThrow(/no spend_ledger/);
  });

  it("refuses when SANDBOX_DB has the DB binding's id (one shared file), or DB has a preview id", () => {
    const twin = '[[d1_databases]]\nbinding = "DB"\ndatabase_id = "same"\n\n[[d1_databases]]\nbinding = "SANDBOX_DB"\ndatabase_id = "same"\n';
    expect(() => localD1File(checkout({}, twin).root)).toThrow(/SANDBOX_DB binding has the DB binding's id same/);
    const preview = '[[d1_databases]]\nbinding = "DB"\ndatabase_id = "d"\npreview_database_id = "p"\n';
    expect(() => dbBindingId(checkout({}, preview).root)).toThrow(/preview_database_id/);
  });

  // wrangler.toml as Wrangler itself reads it: indentation and single quotes are ordinary TOML. Each case below
  // reproduces a configuration where Wrangler gives DB and SANDBOX_DB one local file, or names DB's file by another
  // id; each must be refused with nothing written to either file.
  const DB_ID = "00000000-0000-0000-0000-000000000000";
  const vars = '\n[vars]\nMONTHLY_SPEND_CAP_USD = "25"\n';
  const refusals: [string, string, RegExp][] = [
    ["an indented preview_database_id on DB, naming SANDBOX_DB's id", `[[d1_databases]]\nbinding = "DB"\ndatabase_id = "${DB_ID}"\n  preview_database_id = "${SANDBOX_ID}"\n\n[[d1_databases]]\nbinding = "SANDBOX_DB"\ndatabase_id = "${SANDBOX_ID}"\n${vars}`, /preview_database_id/],
    ["SANDBOX_DB given DB's id in single quotes", `[[d1_databases]]\nbinding = "DB"\ndatabase_id = "${DB_ID}"\n\n[[d1_databases]]\nbinding = 'SANDBOX_DB'\ndatabase_id = '${DB_ID}'\n${vars}`, /SANDBOX_DB binding has the DB binding's id/],
    ["SANDBOX_DB given DB's id on an indented line", `[[d1_databases]]\nbinding = "DB"\ndatabase_id = "${DB_ID}"\n\n[[d1_databases]]\nbinding = "SANDBOX_DB"\n    database_id = "${DB_ID}"\n${vars}`, /SANDBOX_DB binding has the DB binding's id/],
  ];
  for (const [what, toml, why] of refusals) {
    it(`refuses ${what}, writing to neither file`, async () => {
      const c = checkout({ db: true, sandbox: true }, toml);
      await expect(reserveSharedLocal("shared-ledger-test", 1, { root: c.root })).rejects.toThrow(why);
      expect(rows(c.dbFile)).toEqual([]);
      expect(rows(c.sandboxFile)).toEqual([]);
    });
  }

  it("reads indented, single-quoted keys as Wrangler does: the DB binding's file, and the cap from the same file", async () => {
    const toml = `[[d1_databases]]\n  binding = 'SANDBOX_DB'\n  database_id = '${SANDBOX_ID}'\n\n[[d1_databases]]\n  binding = 'DB'\n  database_id = '${DB_ID}'\n\n[vars]\n  MONTHLY_SPEND_CAP_USD = '1'\n`;
    const c = checkout({ db: true, sandbox: true }, toml);
    await expect(reserveSharedLocal("x", 2, { root: c.root })).rejects.toThrow(/would pass the \$1 cap/);
    const r = await reserveSharedLocal("shared-ledger-test", 0.5, { root: c.root });
    expect(r.file).toBe(c.dbFile);
    await r.settle(0.25);
    expect(rows(c.dbFile)).toEqual([{ kind: "reserve", cost_micro: 500_000 }, { kind: "settle", cost_micro: -250_000 }]);
    expect(rows(c.sandboxFile)).toEqual([]);
  });

  it("refuses a checkout with a wrangler.jsonc beside wrangler.toml (which one Wrangler reads is ambiguous)", async () => {
    const c = checkout({ db: true });
    writeFileSync(join(c.root, "wrangler.jsonc"), "{}");
    await expect(reserveSharedLocal("x", 1, { root: c.root })).rejects.toThrow(/wrangler\.jsonc exists beside wrangler\.toml/);
    expect(rows(c.dbFile)).toEqual([]);
  });

  it("keeps the cap: the ledger's MONTHLY_SPEND_CAP_USD, lowered by --monthly-cap-usd, never raised", async () => {
    const c = checkout({ db: true });
    await expect(reserveSharedLocal("x", 2, { root: c.root, capOverride: 1 })).rejects.toThrow(/would pass the \$1 cap/);
    await expect(reserveSharedLocal("x", 1, { root: c.root, capOverride: 1000 })).rejects.toThrow(/can only lower it/);
    await expect(reserveSharedLocal("x", 1000, { root: c.root })).rejects.toThrow(/would pass the \$25 cap/);
    expect(rows(c.dbFile)).toEqual([]);
  });
});
