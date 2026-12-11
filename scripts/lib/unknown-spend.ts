/**
 * Durable unknown spend for the experiment scripts' own ledgers (graph round 3's
 * $R3_DIR/ledger.jsonl, the realism task's ledger.jsonl). Those ledgers are what a resumed run
 * reads to find its headroom, so a call that may have been billed must leave a line there even when
 * it never produced a usable answer: otherwise a resume sees the same headroom and can spend it
 * again. A call is taken as not billed only on the provider's own pre-inference refusal
 * (src/obs/model.ts, refusedBeforeInference); anything else is written at the call's estimate.
 *
 * The estimate is the script's soft pre-call estimate, not a bound: these caps are soft thresholds,
 * and the hard stop is the provider's spend limit on the key (docs/deploy.md step 1.4).
 */
import { appendFileSync } from "node:fs";
import { errorTypeOf, refusedBeforeInference } from "../../src/obs/model.js";

/** Appends an unknown-spend line: `cost_usd` is the estimate, so ledger sums count it as spent. */
export function recordUnknown(ledger: string, estimateUsd: number, entry: Record<string, unknown>, error: unknown): void {
  const cost = Math.round(estimateUsd * 1e6) / 1e6;
  if (!Number.isFinite(cost) || cost < 0) throw new Error(`unknown spend estimate is ${estimateUsd}`);
  appendFileSync(ledger, `${JSON.stringify({ ts: new Date().toISOString(), ...entry, unknown: true, error_type: errorTypeOf(error), cost_usd: cost })}\n`);
}

/** Sends one paid call. If it fails other than by a pre-inference refusal, its estimate is written to the ledger as unknown spend, then the failure is re-thrown. */
export async function sendRecordingUnknown<T>(ledger: string, estimateUsd: number, entry: Record<string, unknown>, send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (!refusedBeforeInference(e)) recordUnknown(ledger, estimateUsd, entry, e);
    throw e;
  }
}

/** Prices an answered call. If its usage cannot be priced, the estimate is written as unknown spend and the failure re-thrown. */
export function priceRecordingUnknown<R>(ledger: string, estimateUsd: number, entry: Record<string, unknown>, price: () => R): R {
  try {
    return price();
  } catch (e) {
    recordUnknown(ledger, estimateUsd, { ...entry, usage_unreadable: true }, e);
    throw e;
  }
}
