/**
 * One measured call of the draft check in the evaluation round (eval.ts), under graph round 3's guard
 * (scripts/graph3/spend.ts). The guard admits a call only when the round ledger's spend plus the call's
 * estimate stays within the cap, so a call is admitted only after the previous one is in the ledger: a
 * check that timed out still waits here until its call has answered or failed, and that call's cost (or
 * its estimate, written as unknown spend) is in the ledger before the next guard runs.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { guard, ledgerSpend, paidCall } from "../graph3/spend.js";
import { runDraftCheck, type DraftCheckOutcome } from "../../src/prototypes/proto-b/draft-check.js";

type Client = { messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> } };

export interface MeasuredCheck {
  outcome: DraftCheckOutcome;
  /** What this call added to the round ledger: its cost, or its estimate as unknown spend. */
  ledger_usd: number;
  /** The call's usage, null when it gave none (an error, or an answer without usage). */
  usage: { input_tokens: number; output_tokens: number } | null;
  /** The ledger row is unknown spend (the call may have been billed without an answer). */
  unknown: boolean;
}

export async function measuredCheck(
  dir: string, cap: number, client: Client, params: Anthropic.MessageCreateParamsNonStreaming, entry: { step: string; model: string; [k: string]: unknown },
  sources: ReadonlySet<string>, opts: { timeoutMs?: number } = {},
): Promise<MeasuredCheck> {
  // Throws CapReached before anything is sent.
  const { worst } = guard(dir, params.model, JSON.stringify({ system: params.system, tools: params.tools, messages: params.messages }).length, params.max_tokens, cap);
  const before = ledgerSpend(dir);
  let call: Promise<unknown> | null = null;
  let usage: MeasuredCheck["usage"] = null;
  let answered = false;
  const ask = (p: Anthropic.MessageCreateParamsNonStreaming) => {
    const sent = paidCall(dir, worst, entry, client, p).then(({ msg }) => {
      answered = true;
      usage = { input_tokens: msg.usage.input_tokens, output_tokens: msg.usage.output_tokens };
      return msg;
    });
    call = sent.catch(() => undefined);
    return sent;
  };
  const outcome = await runDraftCheck(ask, params, { sources, timeoutMs: opts.timeoutMs });
  // The call itself, past a timeout too: its ledger line is written before the next call is admitted.
  if (call) await call;
  return { outcome, ledger_usd: Math.round((ledgerSpend(dir) - before) * 1e6) / 1e6, usage, unknown: call !== null && !answered };
}
