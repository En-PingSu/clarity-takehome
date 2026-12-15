/**
 * One measured call of the draft check in the evaluation round (eval.ts), under graph round 3's guard
 * (scripts/graph3/spend.ts). The guard admits a call only when the round ledger's spend plus the call's
 * estimate stays within the cap, so a call is admitted only after the previous one is in the ledger: a
 * check that timed out still waits here until its call is recorded (the deadline aborts the request
 * through its signal, and the reply is raced alone against it, as ctx.model does: an unanswered call is
 * written at its estimate as unknown spend at the deadline, and a later reply is dropped), so that
 * call's cost or estimate is in the ledger before the next guard runs.
 *
 * The ledger is the round's only record of what was spent, so a call is not done until the ledger shows
 * it: its cost for an answer, its estimate as unknown spend for a call that may have been billed, nothing
 * only for the provider's own refusal before inference. When the ledger does not show what the call
 * left there (a write failed), measuredCheck writes $DRAFT_CHECK_DIR/accounting-failed.json and throws
 * AccountingFailed instead of returning an outcome; the round stops (eval.ts), and no later call is
 * admitted while that file exists: the ledger is reconciled by hand first.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { guard, ledgerSpend, paidCall } from "../graph3/spend.js";
import { refusedBeforeInference, untilAborted } from "../../src/obs/model.js";
import { runDraftCheck, type DraftCheckOutcome } from "../../src/prototypes/proto-b/draft-check.js";

type Client = { messages: { create(p: Anthropic.MessageCreateParamsNonStreaming, o?: { signal?: AbortSignal }): Promise<Anthropic.Message> } };

export interface MeasuredCheck {
  outcome: DraftCheckOutcome;
  /** What this call added to the round ledger: its cost, or its estimate as unknown spend. */
  ledger_usd: number;
  /** The call's usage, null when it gave none (an error, or an answer without usage). */
  usage: { input_tokens: number; output_tokens: number } | null;
  /** The ledger row is unknown spend (the call may have been billed without an answer); false for an answer and for a refusal before inference, which leaves no row. */
  unknown: boolean;
}

/** A call's spend could not be recorded: the round must stop, and its shared reservation stay open until the ledger is reconciled. */
export class AccountingFailed extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "AccountingFailed";
  }
}

/** Written when a call's spend could not be recorded; while it exists, no call is admitted. */
export const accountingFailedFile = (dir: string) => join(dir, "accounting-failed.json");

/** Throws AccountingFailed when an earlier call's spend was not recorded. */
export function refuseAfterAccountingFailure(dir: string): void {
  const f = accountingFailedFile(dir);
  if (existsSync(f)) throw new AccountingFailed(`${f} exists: an earlier call's spend was not recorded. Reconcile the round ledger and the shared reservation it names, then take the file away.`);
}

export async function measuredCheck(
  dir: string, cap: number, client: Client, params: Anthropic.MessageCreateParamsNonStreaming, entry: { step: string; model: string; [k: string]: unknown },
  sources: ReadonlySet<string>, opts: { timeoutMs?: number } = {},
): Promise<MeasuredCheck> {
  refuseAfterAccountingFailure(dir);
  // Throws CapReached before anything is sent.
  const { worst } = guard(dir, params.model, JSON.stringify({ system: params.system, tools: params.tools, messages: params.messages }).length, params.max_tokens, cap);
  const before = ledgerSpend(dir);
  let settled: { usd: number; usage: MeasuredCheck["usage"] } | { error: unknown } | null = null;
  const ask = async (p: Anthropic.MessageCreateParamsNonStreaming, signal: AbortSignal) => {
    try {
      // The deadline's signal reaches the request, so an aborted call is cancelled, not left running; the reply is raced alone against it.
      const r = await paidCall(dir, worst, entry, { messages: { create: (q) => untilAborted(client.messages.create(q, { signal }), signal) } }, p);
      settled = { usd: r.usd, usage: { input_tokens: r.msg.usage.input_tokens, output_tokens: r.msg.usage.output_tokens } };
      return r.msg;
    } catch (e) {
      settled = { error: e };
      throw e;
    }
  };
  const outcome = await runDraftCheck(ask, params, { sources, timeoutMs: opts.timeoutMs });
  const s = settled as { usd: number; usage: MeasuredCheck["usage"] } | { error: unknown } | null;
  // What the ledger must now show for this call, from how it settled.
  const refused = s !== null && "error" in s && refusedBeforeInference(s.error);
  const expected = s === null || refused ? 0 : "usd" in s ? s.usd : Math.round(worst * 1e6) / 1e6;
  let added = NaN;
  try {
    added = ledgerSpend(dir) - before;
  } catch { /* an unreadable ledger is an accounting failure too */ }
  if (!(Math.abs(added - expected) <= 1e-9)) {
    const why = `the round ledger shows ${Number.isFinite(added) ? `$${added.toFixed(6)}` : "nothing readable"} for this call, not the $${expected.toFixed(6)} it should have recorded${s && "error" in s ? ` (the call failed: ${(s.error as Error)?.name ?? typeof s.error})` : ""}`;
    let marked = "";
    try {
      writeFileSync(accountingFailedFile(dir), `${JSON.stringify({ at: new Date().toISOString(), fixture: entry.fixture ?? null, repeat: entry.repeat ?? null, expected_usd: expected, ledger_shows_usd: Number.isFinite(added) ? added : null, reason: why }, null, 2)}\n`, { flag: "wx" });
    } catch (e) {
      marked = `; ${accountingFailedFile(dir)} could not be written either (${(e as Error)?.name ?? typeof e})`;
    }
    throw new AccountingFailed(why + marked, s && "error" in s ? s.error : undefined);
  }
  return { outcome, ledger_usd: Math.round(added * 1e6) / 1e6, usage: s && "usage" in s ? s.usage : null, unknown: s !== null && "error" in s && !refused };
}
