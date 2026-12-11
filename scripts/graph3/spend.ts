/**
 * Round 3's spend guard. One ledger ($R3_DIR/ledger.jsonl) for every model call of the round.
 * Before each call: ledger spend plus an estimate of the call's largest cost (input at 3.5 characters
 * per token plus 10%, output at max_tokens; not a bound), priced through normalizeUsage and costUsd by worstCaseUsd, which throws
 * on a non-finite or non-positive estimate. Stops the run if the sum would pass the cap.
 *
 * Every ledger line must parse and carry a finite, non-negative cost_usd, or the ledger is
 * unreadable and the guard refuses (a malformed line never counts as zero). One paid invocation
 * holds the round at a time (`holdRound`, an exclusive lock file in $R3_DIR), so two processes
 * cannot both check the same ledger total before either records its call.
 *
 * Limits of this check: the cap is a soft threshold. The input estimate is characters /
 * 3.5, not a token count, so one call can pass the cap; the clients run with SDK retries off, so one
 * call is billed at most once. The hard stop is the provider's spend limit on the key.
 */
import { appendFileSync, existsSync, openSync, closeSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { worstCaseUsd } from "../../src/graph/round2.js";
import type Anthropic from "@anthropic-ai/sdk";
import { costUsd, normalizeUsage, type ApiUsage } from "../../src/obs/pricing.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../lib/unknown-spend.js";

export const ROUND_CAP_USD = 4.0;
export class CapReached extends Error {}
export class RoundLedgerUnreadable extends Error {}

export function ledgerSpend(dir: string): number {
  const p = join(dir, "ledger.jsonl");
  if (!existsSync(p)) return 0;
  let total = 0;
  readFileSync(p, "utf8").split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    let cost: unknown;
    try {
      cost = (JSON.parse(l) as { cost_usd?: unknown }).cost_usd;
    } catch {
      throw new RoundLedgerUnreadable(`${p} line ${i + 1} is not JSON`);
    }
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) throw new RoundLedgerUnreadable(`${p} line ${i + 1}: cost_usd ${JSON.stringify(cost)} is not a finite amount of US dollars`);
    total += cost;
  });
  return total;
}
export function worstCase(model: string, inputChars: number, maxTokens: number): number {
  return worstCaseUsd(model, (inputChars / 3.5) * 1.1, maxTokens);
}
/** Throws CapReached when spend so far plus this call's estimate would pass the cap (a soft threshold), RoundLedgerUnreadable on a malformed ledger. */
export function guard(dir: string, model: string, inputChars: number, maxTokens: number, cap = ROUND_CAP_USD): { spent: number; worst: number } {
  const spent = ledgerSpend(dir);
  const worst = worstCase(model, inputChars, maxTokens);
  if (spent + worst > cap) throw new CapReached(`round spend $${spent.toFixed(4)} + this call's estimate $${worst.toFixed(4)} would pass the $${cap} cap`);
  return { spent, worst };
}
export function record(dir: string, entry: { step: string; model: string; usage: ApiUsage; ms: number; [k: string]: unknown }): number {
  const cost = costUsd(entry.model, normalizeUsage(entry.usage));
  if (!Number.isFinite(cost)) throw new Error(`cost of a ${entry.model} call is ${cost}`);
  appendFileSync(join(dir, "ledger.jsonl"), `${JSON.stringify({ ts: new Date().toISOString(), ...entry, cost_usd: cost })}\n`);
  return cost;
}

/**
 * Sends one round 3 call and records it in the round ledger at its real cost. A call that may have
 * been billed without a usable answer leaves its estimate there as unknown spend
 * (scripts/lib/unknown-spend.ts), so a resume does not reuse that headroom.
 */
export async function paidCall(
  dir: string, worst: number, entry: { step: string; model: string; [k: string]: unknown },
  client: { messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> } },
  params: Anthropic.MessageCreateParamsNonStreaming,
): Promise<{ msg: Anthropic.Message; usd: number; ms: number }> {
  const ledger = join(dir, "ledger.jsonl");
  const t = performance.now();
  const msg = await sendRecordingUnknown(ledger, worst, entry, () => client.messages.create(params));
  const ms = performance.now() - t;
  const usd = priceRecordingUnknown(ledger, worst, entry, () => record(dir, { ...entry, usage: msg.usage, ms }));
  return { msg, usd, ms };
}

/**
 * Takes the round's lock ($R3_DIR/round.lock, created exclusively) for this process; throws when
 * another invocation holds it. Returns the release function, also run when the process exits. A
 * lock left by a process that died must be removed by hand, after checking no round 3 run is active.
 */
export function holdRound(dir: string): () => void {
  const p = join(dir, "round.lock");
  let fd: number;
  try {
    fd = openSync(p, "wx");
  } catch {
    throw new Error(`${p} exists: another round 3 invocation holds the round. If none is running, remove the file and start again.`);
  }
  writeSync(fd, `${process.pid}\n`);
  closeSync(fd);
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    try { unlinkSync(p); } catch { /* already gone */ }
  };
  process.once("exit", release);
  return release;
}
