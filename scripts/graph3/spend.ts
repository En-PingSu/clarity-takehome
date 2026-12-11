/**
 * Round 3's spend guard. One ledger ($R3_DIR/ledger.jsonl) for every model call of the round.
 * Before each call: ledger spend plus a worst case (input at 3.5 characters per token plus 10%,
 * output at max_tokens), priced through normalizeUsage and costUsd by worstCaseUsd, which throws
 * on a non-finite or non-positive estimate. Stops the run if the sum would pass the cap.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { worstCaseUsd } from "../../src/graph/round2.js";
import { costUsd, normalizeUsage, type ApiUsage } from "../../src/obs/pricing.js";

export const ROUND_CAP_USD = 4.0;
export class CapReached extends Error {}

export function ledgerSpend(dir: string): number {
  const p = join(dir, "ledger.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).reduce((a, l) => a + Number(JSON.parse(l).cost_usd ?? 0), 0) : 0;
}
export function worstCase(model: string, inputChars: number, maxTokens: number): number {
  return worstCaseUsd(model, (inputChars / 3.5) * 1.1, maxTokens);
}
/** Throws CapReached when spend so far plus this call's worst case would pass the cap. */
export function guard(dir: string, model: string, inputChars: number, maxTokens: number, cap = ROUND_CAP_USD): { spent: number; worst: number } {
  const spent = ledgerSpend(dir);
  const worst = worstCase(model, inputChars, maxTokens);
  if (spent + worst > cap) throw new CapReached(`round spend $${spent.toFixed(4)} + worst case $${worst.toFixed(4)} would pass the $${cap} cap`);
  return { spent, worst };
}
export function record(dir: string, entry: { step: string; model: string; usage: ApiUsage; ms: number; [k: string]: unknown }): number {
  const cost = costUsd(entry.model, normalizeUsage(entry.usage));
  if (!Number.isFinite(cost)) throw new Error(`cost of a ${entry.model} call is ${cost}`);
  appendFileSync(join(dir, "ledger.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), ...entry, cost_usd: cost })}\n`);
  return cost;
}
