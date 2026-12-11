/**
 * One paid turn of the realism citation run (scripts/realism/real-rules-eval.ts --cite). Before the
 * call, a soft estimate of its largest cost (input at 3.5 characters per token plus 10%, the whole
 * 8,000-token output allowance) must fit in what is left of --max-usd; if it does not, no call is
 * sent. It is an estimate, so the cap is a soft threshold. A call that may have been billed without a
 * usable answer leaves its estimate in the task ledger (scripts/lib/unknown-spend.ts).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { worstCaseUsd } from "../../src/graph/round2.js";
import { costUsd, normalizeUsage, type NormalizedUsage } from "../../src/obs/pricing.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../lib/unknown-spend.js";

export const turnEstimate = (params: Anthropic.MessageCreateParamsNonStreaming): number => worstCaseUsd(String(params.model), (JSON.stringify(params).length / 3.5) * 1.1, 8_000);

export async function citeTurn(
  client: { messages: { create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> } },
  ledger: string, entry: Record<string, unknown>, spent: number, maxUsd: number, params: Anthropic.MessageCreateParamsNonStreaming,
): Promise<{ estimate: number; answered: { msg: Anthropic.Message; usage: NormalizedUsage; usd: number } | null }> {
  const estimate = turnEstimate(params);
  if (spent + estimate > maxUsd) return { estimate, answered: null };
  const msg = await sendRecordingUnknown(ledger, estimate, entry, () => client.messages.create(params));
  const usage = priceRecordingUnknown(ledger, estimate, entry, () => normalizeUsage(msg.usage as never));
  return { estimate, answered: { msg, usage, usd: costUsd(String(params.model), usage) } };
}
