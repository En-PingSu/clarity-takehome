/**
 * One spend ledger for every entry point that can call a model (migrations/0009 and 0010):
 * live runs and deal-sandbox runs (src/worker/live.ts, gatedRun), Clef's shadow calls, and the
 * Node scripts (scripts/lib/spend-ledger.ts). Before this, the live gate summed model calls across
 * two databases and the scripts kept their own file; now each of them reads and writes this table.
 *
 * Fail closed: every read throws `SpendLedgerUnreadable` when the table cannot be read (a missing
 * table included), and callers refuse to start a run. Nothing here treats an error as zero spend.
 *
 * Amounts are stored as integer microdollars, so sums and the cap check are exact.
 *
 * A run reserves its cap before it starts, one row per part. `reserveSpend` checks the cap
 * and writes every part in one statement, so two runs that start together cannot both pass a cap
 * that only one of them fits under. Once a part's real cost is known, `settleSpend` writes the
 * difference, computed in SQL from the reserve row. Each (reservation, part) settles at most once:
 * the database refuses a second settlement, so a retried write cannot drive the balance down. A
 * part that never settles keeps its whole reservation.
 *
 * Soft, not hard: the ledger is the application's own count. A run can spend past its reservation
 * by about one call (budget.ts), so the monthly cap is a soft threshold. The hard stop is the
 * provider's spend limit on the key (the Anthropic Console workspace limit, docs/deploy.md step 1.4).
 *
 * Identity. Each reservation's ref is a fresh UUID (`newReservationRef`). A retry of the same
 * reservation (same ref) succeeds only when the rows on record are that reservation: the same
 * source, run id, month and exact parts, none settled yet. Anything else is a distinct refusal
 * ("conflict" or "settled"), never a success. A settlement needs an open reserve row of its part.
 *
 * Month rule: a part's settlement is written under its reservation's ts, so a run's whole spend
 * counts in the month its reservation was made, even when it ends after midnight on the first.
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
  /** The run this reservation pays for, when known at reservation time (live and sandbox runs). */
  run_id?: string | null;
  /** US dollars per part, as reserved (rounded to the microdollar). */
  parts: Record<string, number>;
}

export type ReserveResult =
  | { ok: true; reservation: Reservation; retried?: boolean }
  /** The cap refused it. */
  | { ok: false; reason: "cap"; spent_usd: number }
  /** The ref is on record for a different reservation (source, run, month or parts differ). */
  | { ok: false; reason: "conflict"; detail: string }
  /** The ref is this reservation, but at least one part is already settled: the work it paid for has run. */
  | { ok: false; reason: "settled"; detail: string };

/** A fresh reservation ref: a UUID, so two starts never share one. */
export const newReservationRef = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

/** The first day of `iso`'s UTC month, as an ISO time: the start of a monthly cap's window. */
export const monthStartIso = (iso = new Date().toISOString()) => `${iso.slice(0, 7)}-01T00:00:00.000Z`;

/** US dollars to integer microdollars; refuses anything that is not a finite number. */
export function toMicro(v: number, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`spend ledger: ${what} must be a finite number of US dollars, got ${String(v)}`);
  return Math.round(v * 1e6);
}
const fromMicro = (m: number) => m / 1e6;

async function readMicro(db: Db, sql: string, ...args: unknown[]): Promise<number> {
  let row: { micro: number | null } | null;
  try {
    row = await db.prepare(sql).bind(...args).first<{ micro: number | null }>();
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
  const n = Number(row?.micro ?? NaN);
  if (!Number.isFinite(n)) throw new SpendLedgerUnreadable(new Error(`sum is ${String(row?.micro)}`));
  return n;
}

/** Spend in the ledger since an ISO time (parts not yet settled count in full). Throws SpendLedgerUnreadable. */
export async function ledgerSpendSince(db: Db, sinceIso: string): Promise<number> {
  return fromMicro(await readMicro(db, "SELECT COALESCE(SUM(cost_micro), 0) AS micro FROM spend_ledger WHERE ts >= ?", sinceIso));
}

/**
 * Reserves `parts` under `cap_usd` for the window starting at `since`. The cap check and the insert
 * of every part are one statement. A retry of a reservation that was written but not acknowledged
 * finds its rows and succeeds, if they are this reservation and still open (see "Identity" above).
 * Throws SpendLedgerUnreadable when the ledger cannot be read or written.
 */
export async function reserveSpend(db: Db, o: { source: SpendSource; ref: string; parts: Record<string, number>; cap_usd: number; since?: string; now?: Date; note?: string; run_id?: string | null }): Promise<ReserveResult> {
  const entries = Object.entries(o.parts).map(([k, v]) => [k, toMicro(v, `reservation part ${k}`)] as const);
  if (!entries.length) throw new Error("spend ledger: a reservation needs at least one part");
  if (entries.some(([k, v]) => v < 0 || !k)) throw new Error("spend ledger: a reservation part needs a name and cannot be negative");
  if (!o.ref) throw new Error("spend ledger: a reservation needs a ref");
  const total = entries.reduce((a, [, v]) => a + v, 0);
  const cap = o.cap_usd === Infinity ? Number.MAX_SAFE_INTEGER : toMicro(o.cap_usd, "cap");
  const ts = (o.now ?? new Date()).toISOString();
  const since = o.since ?? monthStartIso(ts);
  const runId = o.run_id ?? null;
  const values = entries.map(() => "(?, ?)").join(", ");
  let rows: { id: number }[];
  try {
    const r = await db.prepare(`INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, run_id, note)
      SELECT ?, ?, 'reserve', ?, v.column1, v.column2, ?, ? FROM (VALUES ${values}) AS v
      WHERE (SELECT COALESCE(SUM(cost_micro), 0) FROM spend_ledger WHERE ts >= ?) + ? <= ?
        AND NOT EXISTS (SELECT 1 FROM spend_ledger WHERE ref = ?)
      ON CONFLICT(ref, part, kind) DO NOTHING RETURNING id`)
      .bind(ts, o.source, o.ref, runId, o.note ?? null, ...entries.flat(), since, total, cap, o.ref).all<{ id: number }>();
    rows = r.results;
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
  const parts = Object.fromEntries(entries.map(([k, v]) => [k, fromMicro(v)]));
  if (rows.length === entries.length) return { ok: true, reservation: { ref: o.ref, ts, source: o.source, run_id: runId, parts } };
  // Nothing written: the cap refused, or the ref is already on record.
  let existing: { kind: string; part: string; cost_micro: number; source: string; ts: string; run_id: string | null }[];
  try {
    existing = (await db.prepare("SELECT kind, part, cost_micro, source, ts, run_id FROM spend_ledger WHERE ref = ? ORDER BY id").bind(o.ref).all<{ kind: string; part: string; cost_micro: number; source: string; ts: string; run_id: string | null }>()).results;
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
  if (!existing.length) return { ok: false, reason: "cap", spent_usd: await ledgerSpendSince(db, since) };
  const reserves = existing.filter((x) => x.kind === "reserve");
  const want = new Map(entries);
  const differs: string[] = [];
  if (reserves.length !== entries.length || reserves.some((x) => want.get(x.part) !== Number(x.cost_micro))) differs.push("parts");
  if (reserves.some((x) => x.source !== o.source)) differs.push("source");
  if (reserves.some((x) => (x.run_id ?? null) !== runId)) differs.push("run");
  if (reserves.some((x) => x.ts < since || monthStartIso(x.ts) !== monthStartIso(ts))) differs.push("month");
  if (existing.some((x) => x.kind === "spend")) differs.push("kind");
  if (differs.length) return { ok: false, reason: "conflict", detail: `ref ${o.ref} is on record with a different ${differs.join(", ")}` };
  if (existing.some((x) => x.kind === "settle")) return { ok: false, reason: "settled", detail: `reservation ${o.ref} already has a settled part` };
  return { ok: true, retried: true, reservation: { ref: o.ref, ts: reserves[0].ts, source: o.source, run_id: runId, parts } };
}

export class NoOpenReservation extends Error {
  constructor(ref: string, part: string) {
    super(`spend ledger: no reservation ${ref} with a part ${part} on record`);
    this.name = "NoOpenReservation";
  }
}

/**
 * Settles one part of a reservation at its real cost: writes (actual - reserved), computed from the
 * reserve row, under the reservation's ts. Pass actual 0 to release a part that never ran. Returns
 * "settled", or "already_settled" when the part was settled before (that write is not repeated).
 * Throws NoOpenReservation when no reserve row of that ref, part and source is on record, and refuses
 * a non-finite or negative cost and a part the reservation does not hold.
 */
export async function settleSpend(db: Db, r: Reservation, part: string, actualUsd: number): Promise<"settled" | "already_settled"> {
  if (!Object.hasOwn(r.parts, part)) throw new Error(`spend ledger: reservation ${r.ref} has no part ${part}`);
  const actual = toMicro(actualUsd, `actual cost of ${part}`);
  if (actual < 0) throw new Error(`spend ledger: actual cost of ${part} cannot be negative`);
  const written = await db.prepare(`INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, run_id, note)
    SELECT ts, source, 'settle', ref, part, ? - cost_micro, run_id, ? FROM spend_ledger WHERE ref = ? AND part = ? AND kind = 'reserve' AND source = ?
    ON CONFLICT(ref, part, kind) DO NOTHING RETURNING id`)
    .bind(actual, `actual ${fromMicro(actual)}`, r.ref, part, r.source).all<{ id: number }>();
  if (written.results.length) return "settled";
  const prior = await db.prepare("SELECT kind FROM spend_ledger WHERE ref = ? AND part = ? AND source = ? AND kind IN ('reserve', 'settle')").bind(r.ref, part, r.source).all<{ kind: string }>();
  if (!prior.results.some((x) => x.kind === "reserve")) throw new NoOpenReservation(r.ref, part);
  return "already_settled";
}

/** Releases every part of a reservation that never ran (a refusal after the reservation). */
export async function releaseSpend(db: Db, r: Reservation): Promise<void> {
  for (const part of Object.keys(r.parts)) await settleSpend(db, r, part, 0);
}

/** Records spend already made, with no reservation. `ref` must be unique per spend: a retry with the same ref writes nothing. */
export async function recordSpend(db: Db, o: { source: SpendSource; ref: string; cost_usd: number; now?: Date; note?: string }): Promise<void> {
  const cost = toMicro(o.cost_usd, "cost");
  if (cost < 0) throw new Error("spend ledger: a spend cannot be negative");
  await db.prepare("INSERT INTO spend_ledger (ts, source, kind, ref, part, cost_micro, note) VALUES (?, ?, 'spend', ?, '', ?, ?) ON CONFLICT(ref, part, kind) DO NOTHING")
    .bind((o.now ?? new Date()).toISOString(), o.source, o.ref, cost, o.note ?? null).run();
}

/** Spend since an ISO time by source, for reports. Throws SpendLedgerUnreadable. */
export async function ledgerBySource(db: Db, sinceIso: string): Promise<Record<string, number>> {
  try {
    const { results } = await db.prepare("SELECT source, COALESCE(SUM(cost_micro), 0) AS micro FROM spend_ledger WHERE ts >= ? GROUP BY source ORDER BY source").bind(sinceIso).all<{ source: string; micro: number }>();
    return Object.fromEntries(results.map((r) => [r.source, fromMicro(Number(r.micro))]));
  } catch (e) {
    throw new SpendLedgerUnreadable(e);
  }
}
