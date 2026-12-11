/**
 * One spend ledger for every entry point that can call a model (migrations/0009_spend_ledger.sql):
 * live runs and deal-sandbox runs (src/worker/live.ts, gatedRun), Clef's shadow calls, and the
 * Node scripts (scripts/lib/spend-ledger.ts). Before this, the live gate summed model calls across
 * two databases and the scripts kept their own file; now each of them reads and writes this table.
 *
 * Fail closed: every read throws `SpendLedgerUnreadable` when the table cannot be read (a missing
 * table included), and callers refuse to start a run. Nothing here treats an error as zero spend.
 *
 * A run reserves its worst case before it starts. `reserveSpend` checks the cap and writes the
 * reservation in one statement, so two runs that start together cannot both pass a cap that only
 * one of them fits under. Once the run's real cost is known, `settleSpend` writes the difference.
 * A run that never settles keeps its whole reservation.
 */
import type { Db } from "./db.js";

export type SpendSource = "live" | "sandbox" | "clef" | "script";

export class SpendLedgerUnreadable extends Error {
  constructor(readonly cause: unknown) {
    super(`spend ledger could not be read: ${String((cause as Error)?.message ?? cause)}`);
    this.name = "SpendLedgerUnreadable";
  }
}

/** A reservation: the parts it holds (for example the run and Clef's call), each settled on its own. */
export interface Reservation {
  ref: string;
  ts: string;
  source: SpendSource;
  parts: Record<string, number>;
}

export type ReserveResult = { ok: true; reservation: Reservation } | { ok: false; spent_usd: number };

/** The first day of `iso`'s UTC month, as an ISO time: the start of a monthly cap's window. */
export const monthStartIso = (iso = new Date().toISOString()) => `${iso.slice(0, 7)}-01T00:00:00.000Z`;

function usd(v: number, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`spend ledger: ${what} must be a finite number of US dollars, got ${String(v)}`);
  return Math.round(v * 1e6) / 1e6;
}

/** Spend in the ledger since an ISO time (reservations not yet settled count in full). Throws SpendLedgerUnreadable. */
export async function ledgerSpendSince(db: Db, sinceIso: string): Promise<number> {
  let row: { usd: number | null } | null;
  try {
    row = await db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM spend_ledger WHERE ts >= ?").bind(sinceIso).first<{ usd: number | null }>();
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
  const n = Number(row?.usd ?? NaN);
  if (!Number.isFinite(n)) throw new SpendLedgerUnreadable(new Error(`sum is ${String(row?.usd)}`));
  return n;
}

/**
 * Reserves `parts` (summed) under `cap_usd` for the window starting at `since`. The cap check and
 * the insert are one statement. Throws SpendLedgerUnreadable when the ledger cannot be read or written.
 */
export async function reserveSpend(db: Db, o: { source: SpendSource; ref: string; parts: Record<string, number>; cap_usd: number; since?: string; now?: Date; note?: string }): Promise<ReserveResult> {
  const parts = Object.fromEntries(Object.entries(o.parts).map(([k, v]) => [k, usd(v, `reservation part ${k}`)]));
  const total = usd(Object.values(parts).reduce((a, b) => a + b, 0), "reservation");
  if (total < 0) throw new Error("spend ledger: a reservation cannot be negative");
  const cap = o.cap_usd === Infinity ? Number.MAX_SAFE_INTEGER : usd(o.cap_usd, "cap");
  const ts = (o.now ?? new Date()).toISOString();
  const since = o.since ?? monthStartIso(ts);
  let row: { id: number } | null;
  try {
    row = await db.prepare(`INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd, note)
      SELECT ?, ?, 'reserve', ?, ?, ? WHERE (SELECT COALESCE(SUM(cost_usd), 0) FROM spend_ledger WHERE ts >= ?) + ? <= ? RETURNING id`)
      .bind(ts, o.source, o.ref, total, o.note ?? JSON.stringify(parts), since, total, cap).first<{ id: number }>();
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
  if (row) return { ok: true, reservation: { ref: o.ref, ts, source: o.source, parts } };
  return { ok: false, spent_usd: await ledgerSpendSince(db, since) };
}

/**
 * Settles one part of a reservation at its real cost: writes (actual - reserved) under the
 * reservation's ts. Pass actual 0 to release a part that never ran. Refuses a non-finite cost.
 */
export async function settleSpend(db: Db, r: Reservation, part: string, actualUsd: number): Promise<void> {
  if (!Object.hasOwn(r.parts, part)) throw new Error(`spend ledger: reservation ${r.ref} has no part ${part}`);
  const actual = usd(actualUsd, `actual cost of ${part}`);
  if (actual < 0) throw new Error(`spend ledger: actual cost of ${part} cannot be negative`);
  const delta = usd(actual - r.parts[part], "settlement");
  await db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd, note) VALUES (?, ?, 'settle', ?, ?, ?)")
    .bind(r.ts, r.source, r.ref, delta, `${part}: actual ${actual}, reserved ${r.parts[part]}`).run();
}

/** Releases every part of a reservation that never ran (a refusal after the reservation). */
export async function releaseSpend(db: Db, r: Reservation): Promise<void> {
  for (const part of Object.keys(r.parts)) await settleSpend(db, r, part, 0);
}

/** Records spend already made, with no reservation (for example a script's call it could not reserve ahead). */
export async function recordSpend(db: Db, o: { source: SpendSource; ref: string; cost_usd: number; now?: Date; note?: string }): Promise<void> {
  const cost = usd(o.cost_usd, "cost");
  if (cost < 0) throw new Error("spend ledger: a spend cannot be negative");
  await db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, cost_usd, note) VALUES (?, ?, 'spend', ?, ?, ?)")
    .bind((o.now ?? new Date()).toISOString(), o.source, o.ref, cost, o.note ?? null).run();
}

/** Spend since an ISO time by source, for reports. Throws SpendLedgerUnreadable. */
export async function ledgerBySource(db: Db, sinceIso: string): Promise<Record<string, number>> {
  try {
    const { results } = await db.prepare("SELECT source, COALESCE(SUM(cost_usd), 0) AS usd FROM spend_ledger WHERE ts >= ? GROUP BY source ORDER BY source").bind(sinceIso).all<{ source: string; usd: number }>();
    return Object.fromEntries(results.map((r) => [r.source, Number(r.usd)]));
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
}
