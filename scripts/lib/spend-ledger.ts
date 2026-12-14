/**
 * The shared spend ledger (src/obs/spend-ledger.ts) for Node scripts that call a model. It lives in
 * the same local D1 database that `wrangler dev` serves (this repo's wrangler.toml, top-level
 * environment, state in this repo's .wrangler/state/v3), so local live runs, local sandbox runs and
 * scripts all read and write one ledger. Remote bindings are off: a script never reaches a deployed
 * database. It replaces runs/cost-ledger.jsonl.
 *
 * One cap per ledger: a script's monthly cap is the same MONTHLY_SPEND_CAP_USD the local Worker
 * enforces on this ledger. --monthly-cap-usd (or CLARITY_MONTHLY_CAP_USD) can only lower it.
 *
 * A script reserves its cap before its first model call and settles at its real cost when it
 * ends. It refuses to start when the ledger cannot be read (for example before `npm run db:migrate`),
 * when the ledger's cap is not set, or when this month's ledger total plus the reservation would pass
 * the cap. The cap is a soft threshold: a script's own per-call checks are estimates, so its spend can
 * pass its reservation by about one call. The hard stop is the provider's spend limit on the key.
 *
 * reserveShared can also reach the same table without the proxy (CLARITY_SHARED_LEDGER=local-file,
 * reserveSharedFile below), for a sandbox where the proxy cannot listen on 127.0.0.1.
 */
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import type { Db } from "../../src/obs/db.js";
import { SpendLedgerUnreadable, newReservationRef, reserveSpend, settleSpend, type Reservation } from "../../src/obs/spend-ledger.js";
import { randomIds } from "../../src/obs/recorder.js";
import { REPO_ROOT } from "../../src/world/load-node.js";

export interface ScriptLedger {
  db: Db;
  /** The monthly cap this script works under: the ledger's, or a lower override. */
  cap_usd: number;
  /** Reserves `usd` for one run named `label`; exits the process (code 3) on a refusal. */
  reserve(label: string, usd: number): Promise<Reservation>;
  /** Settles a reservation at the run's real cost. A failed write is reported and leaves the reservation counted. */
  settle(r: Reservation, actualUsd: number): Promise<void>;
  close(): Promise<void>;
}

const positive = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** A lower cap asked for by --monthly-cap-usd or CLARITY_MONTHLY_CAP_USD, or undefined. A malformed value throws. */
export function scriptCapOverride(flag: string | true | undefined, env = process.env.CLARITY_MONTHLY_CAP_USD): number | undefined {
  const v = flag ?? env;
  if (v === undefined || v === "") return undefined;
  const n = positive(v);
  if (n === null) throw new Error(`--monthly-cap-usd (or CLARITY_MONTHLY_CAP_USD) must be a number of US dollars above 0, got ${JSON.stringify(v)}`);
  return n;
}

/**
 * The cap a script works under: the ledger's own cap (the local Worker's MONTHLY_SPEND_CAP_USD), or
 * an override that lowers it. An override above the ledger's cap, or a ledger with no cap, throws.
 */
export function scriptCapUsd(ledgerCap: unknown, override?: number): number {
  const cap = positive(ledgerCap);
  if (cap === null) throw new Error(`the local ledger's cap (MONTHLY_SPEND_CAP_USD in wrangler.toml [vars]) is not a number above 0, got ${JSON.stringify(ledgerCap)}`);
  if (override === undefined) return cap;
  if (override > cap) throw new Error(`--monthly-cap-usd ${override} is above the ledger's cap of $${cap}; an override can only lower it`);
  return override;
}

/** The local proxy, pinned to this repo's config (top-level environment) and state, with no remote bindings. */
export const LOCAL_PROXY_OPTIONS = { configPath: join(REPO_ROOT, "wrangler.toml"), persist: { path: join(REPO_ROOT, ".wrangler", "state", "v3") }, remoteBindings: false } as const;

export async function openScriptLedger(override?: number): Promise<ScriptLedger> {
  const proxy = await getPlatformProxy<{ DB: unknown; MONTHLY_SPEND_CAP_USD?: string }>(LOCAL_PROXY_OPTIONS);
  const db = proxy.env.DB as Db;
  let capUsd: number;
  try {
    capUsd = scriptCapUsd(proxy.env.MONTHLY_SPEND_CAP_USD, override);
  } catch (e) {
    console.error(`${(e as Error).message}. Not starting.`);
    await proxy.dispose();
    process.exit(3);
  }
  return {
    db,
    cap_usd: capUsd,
    async reserve(label, usd) {
      let r;
      try {
        r = await reserveSpend(db, { source: "script", ref: newReservationRef(label), parts: { run: usd }, cap_usd: capUsd });
      } catch (e) {
        if (!(e instanceof SpendLedgerUnreadable)) throw e;
        console.error(`${e.message}\nthe shared spend ledger is the local D1 table spend_ledger; run \`npm run db:migrate\` first. Not starting.`);
        await proxy.dispose();
        process.exit(3);
      }
      if (!r.ok) {
        console.error(r.reason === "cap" ? `this month's shared spend ledger total ($${r.spent_usd.toFixed(4)}) plus this run's $${usd.toFixed(2)} would pass the $${capUsd} cap; not starting` : `spend reservation refused: ${r.detail}; not starting`);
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
  if (sharedLedgerMode() === "local-file") {
    try {
      const shared = await reserveSharedFile(label, usd, capFlag);
      console.error(`shared spend ledger: reserved $${shared.reservation.parts.run} in ${shared.file} (node:sqlite)`);
      return shared;
    } catch (e) {
      console.error(`${(e as Error).message}; not starting`);
      process.exit(3);
    }
  }
  const opened = await openScriptLedger(scriptCapOverride(capFlag));
  const r = await opened.reserve(label, Math.max(0, usd));
  await opened.close();
  return {
    async settle(actualUsd) {
      try {
        const again = await openScriptLedger();
        try { await again.settle(r, actualUsd); } finally { await again.close(); }
      } catch (e) {
        console.error(`spend ledger settlement failed; the reservation of $${r.parts.run} stays counted: ${(e as Error).message}`);
      }
    },
  };
}

/**
 * How reserveShared reaches the ledger: through wrangler's local proxy (the default), or, with
 * CLARITY_SHARED_LEDGER=local-file, through node:sqlite on the same local D1 file, for a sandbox where
 * the proxy cannot listen on 127.0.0.1. Any other value throws.
 */
export function sharedLedgerMode(env = process.env.CLARITY_SHARED_LEDGER): "proxy" | "local-file" {
  if (env === undefined || env === "") return "proxy";
  if (env === "local-file") return "local-file";
  throw new Error(`CLARITY_SHARED_LEDGER must be unset or "local-file", got ${JSON.stringify(env)}`);
}

/**
 * reserveShared without the proxy: the same reserveSpend and settleSpend on the DB binding's local D1
 * file (localD1File: named from the binding's database_id, never SANDBOX_DB's), under the same cap
 * (the local Worker's MONTHLY_SPEND_CAP_USD, or a lower --monthly-cap-usd). Throws on a refusal.
 */
export async function reserveSharedFile(label: string, usd: number, capFlag?: string | true, root = REPO_ROOT): Promise<{ file: string; reservation: Reservation; settle(actualUsd: number): Promise<void> }> {
  const [{ localD1File, localMonthlyCap }, { openNodeDb }] = await Promise.all([import("../realism/router-round-lib.js"), import("../../src/obs/node-db.js")]);
  const file = localD1File(root);
  const cap = scriptCapUsd(localMonthlyCap(root), scriptCapOverride(capFlag));
  const open = () => {
    const db = openNodeDb(file);
    if (!db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'").get()) { db.close(); throw new Error(`${file} has no spend_ledger table; run npm run db:migrate`); }
    return db;
  };
  const db = open();
  let r: Awaited<ReturnType<typeof reserveSpend>>;
  try { r = await reserveSpend(db, { source: "script", ref: newReservationRef(label), parts: { run: Math.max(0, usd) }, cap_usd: cap }); } finally { db.close(); }
  if (!r.ok) throw new Error(r.reason === "cap" ? `this month's shared spend ledger total ($${r.spent_usd.toFixed(4)}) plus this run's $${usd.toFixed(2)} would pass the $${cap} cap` : `spend reservation refused: ${r.detail}`);
  const reservation = r.reservation;
  return {
    file,
    reservation,
    async settle(actualUsd) {
      try {
        const again = open();
        try { await settleSpend(again, reservation, "run", actualUsd); } finally { again.close(); }
      } catch (e) {
        console.error(`spend ledger settlement failed; the reservation of $${reservation.parts.run} stays counted: ${(e as Error).message}`);
      }
    },
  };
}
