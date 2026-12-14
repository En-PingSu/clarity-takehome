/**
 * The ablation's decision run (docs/evaluation/ownership-ablation-prereg.md): round 3's harness
 * (decide.ts: model, effort, max_tokens, system prompt, tool, message, one nudge) on the ablation's
 * arms. Every call passes round 3's spend guard (spend.ts) on this round's own ledger, with the
 * threshold at ABL_GUARD_USD, below the round's ABL_CAP_USD. The round reserves its headroom in
 * the shared spend ledger first (the local D1 file) and settles at its real cost.
 *
 * Appends to $ABL_DIR/decisions.jsonl (resumable: a case-arm pair already there is skipped). Arms
 * alternate within each case, so a stop at the cap leaves complete pairs.
 *
 *   ABL_DIR=... CLARITY_ENV_FILE=... npx tsx scripts/graph3/ablation-decide.ts --split dev     # the smoke: SMOKE_CASES x SMOKE_ARMS
 *   ABL_DIR=... CLARITY_ENV_FILE=... npx tsx scripts/graph3/ablation-decide.ts --split test    # every test case x ABL_ARMS
 */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { B_MODEL } from "../../src/prototypes/proto-b/agent.js";
import { parseArgs } from "../lib/common.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { ABL_ARMS, ABL_GUARD_USD, SMOKE_ARMS, SMOKE_CASES, ablContext, reserveSharedLocal, tokKey, type AblArm, type TokMatch } from "./ablation.js";
import { loadRound } from "./ablation-tokens.js";
import { DECISION_TOOL, MAX_TOKENS, SYSTEM, openDecisions, userMessage } from "./decide.js";
import { Retrievers, Sources } from "./lib.js";
import { CapReached, guard, ledgerSpend, paidCall } from "./spend.js";

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags } = parseArgs();
  const dir = process.env.ABL_DIR!;
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
  const split = String(flags.split ?? "test");
  if (split !== "test" && split !== "dev") { console.error("--split is test or dev"); process.exit(2); }
  const arms = (flags.arms ? String(flags.arms).split(",") : split === "dev" ? SMOKE_ARMS : [...ABL_ARMS]) as AblArm[];
  for (const a of arms) if (!(ABL_ARMS as readonly string[]).includes(a)) { console.error(`unknown arm ${a}`); process.exit(2); }
  const { fx, llm } = loadRound(dir);
  const src = new Sources(fx);
  const R = await Retrievers.create(src, llm);
  const tok = new Map((JSON.parse(readFileSync(join(dir, "tokmatch.json"), "utf8")) as { matches: TokMatch[] }).matches.map((m) => [tokKey(m.case_id, m.ref), m]));
  const cases = fx.cases.filter((c) => c.split === split && (split === "test" || SMOKE_CASES.includes(c.case_id)));
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const { done, out } = openDecisions(dir); // the lock first, then the pairs already decided
  const startSpend = ledgerSpend(dir);
  const shared = await reserveSharedLocal("graph3-ablation", ABL_GUARD_USD - startSpend);
  let stopped: string | null = null;
  try {
    for (const c of cases) for (const arm of arms) {
      if (done.has(`${c.case_id}|${arm}`)) continue;
      const ctx = await ablContext(R, c, arm, tok);
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: userMessage(src, c, ctx) }];
      let decision: unknown = null;
      let calls = 0, usd = 0, ms = 0, inTok = 0, outTok = 0, stop: string | null = null, nudged = false;
      for (let turn = 0; turn < 2 && decision === null; turn++) {
        const { worst } = guard(dir, B_MODEL, SYSTEM.length + JSON.stringify(DECISION_TOOL).length + JSON.stringify(messages).length, MAX_TOKENS, ABL_GUARD_USD);
        const entry = { step: "decide", model: B_MODEL, case_id: c.case_id, arm, split };
        const { msg, usd: callUsd, ms: dt } = await paidCall(dir, worst, entry, client, { model: B_MODEL, max_tokens: MAX_TOKENS, system: SYSTEM, tools: [DECISION_TOOL] as Anthropic.Tool[], messages, output_config: { effort: "medium" } } as Anthropic.MessageCreateParamsNonStreaming);
        usd += callUsd;
        calls++; ms += dt; stop = msg.stop_reason ?? null;
        inTok += msg.usage.input_tokens; outTok += msg.usage.output_tokens;
        const tu = msg.content.find((b) => b.type === "tool_use");
        if (tu && tu.type === "tool_use") { decision = tu.input; break; }
        messages.push({ role: "assistant", content: msg.content as Anthropic.ContentBlockParam[] }, { role: "user", content: "Call record_decision now." });
        nudged = true;
      }
      appendFileSync(out, `${JSON.stringify({ case_id: c.case_id, kind: c.kind, split, arm, decision, calls, nudged, stop, usd, ms: Math.round(ms), input_tokens: inTok, output_tokens: outTok, context_units: ctx.units, facts: ctx.facts })}\n`);
      console.log(`${c.case_id} ${c.kind} ${arm}: ${(decision as { verdict?: string } | null)?.verdict ?? "no decision"} ($${usd.toFixed(4)}, ${Math.round(ms)} ms, ${inTok} in); round $${ledgerSpend(dir).toFixed(4)}`);
    }
  } catch (e) {
    if (!(e instanceof CapReached)) { await shared.settle(ledgerSpend(dir) - startSpend); throw e; }
    stopped = e.message;
  }
  await shared.settle(ledgerSpend(dir) - startSpend);
  if (stopped) { console.error(`stopped at the guard: ${stopped}`); process.exit(3); }
  console.log(`done: round spend $${ledgerSpend(dir).toFixed(4)}`);
}
