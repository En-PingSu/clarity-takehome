/**
 * The shared spend ledger (src/obs/spend-ledger.ts) for Node scripts that call a model. It lives in
 * the same local D1 database that `wrangler dev` serves (state in .wrangler/), so local live runs,
 * local sandbox runs and scripts all read and write one ledger. It replaces runs/cost-ledger.jsonl.
 *
 * A script reserves its worst case before its first model call and settles at its real cost when it
 * ends. It refuses to start when the ledger cannot be read (for example before `npm run db:migrate`),
 * or when this month's ledger total plus the reservation would pass the script cap: --monthly-cap-usd,
 * else CLARITY_MONTHLY_CAP_USD, else no cap (the reservation is still written).
 */
import { getPlatformProxy } from "wrangler";
import type { Db } from "../../src/obs/db.js";
import { SpendLedgerUnreadable, reserveSpend, settleSpend, type Reservation } from "../../src/obs/spend-ledger.js";
import { randomIds } from "../../src/obs/recorder.js";

export interface ScriptLedger {
  db: Db;
  /** Reserves `usd` for one run named `label`; exits the process (code 3) on a refusal. */
  reserve(label: string, usd: number): Promise<Reservation>;
  /** Settles a reservation at the run's real cost. A failed write is reported and leaves the reservation counted. */
  settle(r: Reservation, actualUsd: number): Promise<void>;
  close(): Promise<void>;
}

/** The script cap: a positive number of US dollars, or Infinity when none is set. A malformed value throws. */
export function scriptCapUsd(flag: string | true | undefined, env = process.env.CLARITY_MONTHLY_CAP_USD): number {
  const v = flag ?? env;
  if (v === undefined || v === "") return Infinity;
  const n = typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--monthly-cap-usd (or CLARITY_MONTHLY_CAP_USD) must be a number of US dollars above 0, got ${JSON.stringify(v)}`);
  return n;
}

export async function openScriptLedger(capUsd: number): Promise<ScriptLedger> {
  const proxy = await getPlatformProxy<{ DB: unknown }>({ persist: true });
  const db = proxy.env.DB as Db;
  return {
    db,
    async reserve(label, usd) {
      let r;
      try {
        r = await reserveSpend(db, { source: "script", ref: `${label}:${randomIds.shortId("res")}`, parts: { run: usd }, cap_usd: capUsd });
      } catch (e) {
        if (!(e instanceof SpendLedgerUnreadable)) throw e;
        console.error(`${e.message}\nthe shared spend ledger is the local D1 table spend_ledger; run \`npm run db:migrate\` first. Not starting.`);
        await proxy.dispose();
        process.exit(3);
      }
      if (!r.ok) {
        console.error(`this month's shared spend ledger total ($${r.spent_usd.toFixed(4)}) plus this run's $${usd.toFixed(2)} would pass the $${capUsd} cap; not starting`);
        await proxy.dispose();
        process.exit(3);
      }
      return r.reservation;
    },
    async settle(r, actualUsd) {
      try {
        await settleSpend(db, r, "run", actualUsd);
      } catch (e) {
        console.error(`spend ledger settlement failed; the reservation of $${r.parts.run} stays counted: ${(e as Error).message}`);
      }
    },
    close: () => proxy.dispose(),
  };
}

/**
 * For a script that keeps its own round ledger and cap (the graph and realism experiments): reserve
 * the most this invocation can spend (its round's remaining headroom) in the shared ledger before the
 * first model call, and settle at what it spent when it ends. The local D1 is opened only for those
 * two writes, so a long run does not hold it. A run that dies before settling leaves its reservation
 * counted: the month's total is overstated, never understated.
 */
export async function reserveShared(label: string, usd: number, capFlag?: string | true): Promise<{ settle(actualUsd: number): Promise<void> }> {
  const opened = await openScriptLedger(scriptCapUsd(capFlag));
  const r = await opened.reserve(label, Math.max(0, usd));
  await opened.close();
  return {
    async settle(actualUsd) {
      try {
        const again = await openScriptLedger(Infinity);
        try { await again.settle(r, actualUsd); } finally { await again.close(); }
      } catch (e) {
        console.error(`spend ledger settlement failed; the reservation of $${r.parts.run} stays counted: ${(e as Error).message}`);
      }
    },
  };
}
