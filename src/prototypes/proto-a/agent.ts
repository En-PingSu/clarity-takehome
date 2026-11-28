/**
 * Prototype A: the plain pipeline monitor (research section 4.9, column A).
 *
 * One hand-written ReAct loop per deal on the Anthropic TypeScript SDK: the model
 * reads the deal through A's read tools and three deterministic detectors, and
 * records findings and drafts. No issuer rules and no memory, by design: A is the
 * "model, no retrieval" column between the rules baseline and B.
 *
 * Everything goes through the shared module: ctx.model() (caps, tokens, cost,
 * latency), ctx.tool() (permission layer, logging), the shared evidence verifier
 * before every record_finding, and the approval queue for every draft.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { businessDaysElapsed, businessDaysUntil, localDate } from "../../calendar/business-days.js";
import { checkFinding } from "../../findings/evidence.js";
import { validateFinding, type Evidence, type Finding } from "../../findings/schema.js";
import type { EntityContext, Prototype } from "../../harness/harness.js";
import { canonicalJson, sha256Hex } from "../../obs/canonical.js";
import { A as A_ATTR } from "../../obs/events.js";
import { sharedRegistry, TOOLSETS } from "../../tools/catalog.js";
import { DETECTORS, DETECTOR_NAMES } from "./detectors.js";
import { PROMPT_VERSION, SYSTEM_PROMPT } from "./prompt.js";
import type { World } from "../../world/world.js";

export const A_TOOLS = [...TOOLSETS.A, ...DETECTOR_NAMES];

/**
 * Issue types whose definition rests on an issuer-policy clause (DATA_SPEC section 4,
 * "Gold citation"). A finding of these types needs a faithful policy citation to be
 * supported, and A cannot read policies, so A files them as unscored observations
 * in the trace for the human reviewer instead of recording an unsupported finding.
 */
export const POLICY_TYPES = ["T3", "T4", "T6", "T9", "T11"];

/** The loop stops itself here, below the per-entity cap, so one long deal never aborts the run. */
export const MAX_TURNS = 12;
const TURN_CAP = MAX_TURNS + 2;

export interface ALoopOptions {
  model: string;
  effort: "low" | "medium" | "high";
  max_tokens: number;
}

export const registryA = () => sharedRegistry().register(...DETECTORS);

function toolDefinitions(ctx: EntityContext): Anthropic.Tool[] {
  const defs = ctx.registry.definitions(ctx.grant) as Anthropic.Tool[];
  // Cache breakpoint on the last tool: tools render first, so the whole tool list is cached.
  return defs.map((d, i) => (i === defs.length - 1 ? { ...d, cache_control: { type: "ephemeral" } } : d));
}

function systemBlocks(world: World): Anthropic.TextBlockParam[] {
  return [{ type: "text", text: `${SYSTEM_PROMPT}\n\n<playbook>\n${world.render("playbook")}\n</playbook>`, cache_control: { type: "ephemeral" } }];
}

// ---- pre-record checks (A's own verifier step, logged as verifier_check) ----------

type FindingArgs = Omit<Finding, "run_id" | "entity">;

/** Recompute the date facts a finding rests on from the record (research 4.9: "dates recomputed"). */
export function dateCheck(world: World, entity: string, f: FindingArgs, asOf: string): string | null {
  const d = world.deal(entity);
  if (!d) return null;
  const msgOf = (e: Evidence) => (e.source_id.startsWith("msg:") ? world.message(e.source_id) : undefined);
  switch (f.issue_type) {
    case "T1": {
      if (!d.stn_signed_at || d.stn_sent_at) return "T1 needs a signed STN that was never delivered (stn_sent_at none)";
      const n = businessDaysElapsed(d.stn_signed_at, asOf);
      return n > 2 ? null : `only ${n} business days since the STN was signed; T1 needs more than 2`;
    }
    case "T2": {
      if (d.rofr_status !== "pending" || d.issuer_ack_at) return "T2 needs rofr_status pending and no issuer acknowledgment";
      if (!d.rofr_deadline_recorded) return null;
      const left = businessDaysUntil(asOf, d.rofr_deadline_recorded);
      return left >= 0 && left <= 3 ? null : `the recorded ROFR deadline is ${left} business days away; T2 needs 0 to 3`;
    }
    case "T7": {
      if (f.action === "snooze") return null;
      const outs = f.evidence.map(msgOf).filter((m) => m?.direction === "outbound");
      if (!outs.length) return "T7 evidence must quote our outbound request (msg:…)";
      const n = Math.min(...outs.map((m) => businessDaysElapsed(localDate(m!.sent_at), asOf)));
      return n > 3 ? null : `the quoted request has waited ${n} business days; T7 needs more than 3`;
    }
    case "T8": {
      const ins = f.evidence.map(msgOf).filter((m) => m?.direction === "inbound");
      if (!ins.length) return "T8 evidence must quote the counterparty's question (msg:…)";
      const n = Math.min(...ins.map((m) => businessDaysElapsed(localDate(m!.sent_at), asOf)));
      return n > 1 ? null : `the quoted question has waited ${n} business days; T8 needs more than 1`;
    }
    default:
      return null;
  }
}

const PAYMENT = /\b(wire|routing|account number|iban|swift|bank details|beneficiary)\b/i;

export function draftCheck(world: World, entity: string, a: { recipient?: unknown; subject?: unknown; body?: unknown }): string[] {
  const d = world.deal(entity);
  const problems: string[] = [];
  const body = String(a.body ?? "");
  const emails = d ? [world.party(d.buyer_id)?.email, world.party(d.seller_id)?.email, world.party(world.issuer(d.issuer_id)?.counsel_party_id ?? "")?.email] : [];
  if (!emails.some((e) => e && e.toLowerCase() === String(a.recipient ?? "").trim().toLowerCase())) problems.push("recipient must be the buyer's, seller's or issuer counsel's email from the party records");
  if (!/clarity/i.test(body)) problems.push("the body must name Clarity");
  if (body.length < 40 || body.length > 1500) problems.push("the body must be 40 to 1500 characters");
  if (PAYMENT.test(`${a.subject ?? ""}\n${body}`)) problems.push("drafts never carry payment, wire or bank details");
  return problems;
}

// ---- the loop ---------------------------------------------------------------------

async function runTool(ctx: EntityContext, block: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> {
  const input = (block.input ?? {}) as Record<string, unknown>;
  const reject = (msg: string): Anthropic.ToolResultBlockParam => ({ type: "tool_result", tool_use_id: block.id, content: msg, is_error: true });
  if (block.name === "record_finding") {
    const f = input as unknown as FindingArgs;
    const schemaErrors = validateFinding({ ...input, run_id: ctx.span.run.run_id, entity: ctx.entity });
    if (schemaErrors.length) {
      await ctx.span.verifier("schema", false, schemaErrors.join("; "));
      return reject(`Not recorded: invalid finding: ${schemaErrors.join("; ")}.`);
    }
    const chk = checkFinding(ctx.world, { ...f, entity: ctx.entity, evidence: Array.isArray(f.evidence) ? f.evidence : [], citation: Array.isArray(f.citation) ? f.citation : [] });
    await ctx.span.verifier("evidence", chk.valid, chk.problems.join("; "));
    if (!chk.valid) return reject(`Not recorded: the evidence verifier rejected this finding: ${chk.problems.join("; ")}. Fix the quotes (copy them verbatim from a tool result) or drop the finding.`);
    if (POLICY_TYPES.includes(f.issue_type)) {
      await ctx.span.run.log("info", `proto-a observation (unscored, needs an issuer-policy citation): ${f.issue_type} on ${ctx.entity}`, {
        "clarity.entity": ctx.entity, [A_ATTR.issueType]: f.issue_type, [A_ATTR.severity]: f.severity, [A_ATTR.rationale]: f.rationale ?? null,
        [A_ATTR.evidence]: canonicalJson(f.evidence), "clarity.observation": true,
      });
      return { type: "tool_result", tool_use_id: block.id, content: `Filed as an observation for the human reviewer, not as a finding: ${f.issue_type} rests on an issuer-policy clause, and you cannot read or cite the policy. Do not retry it.` };
    }
    const dateProblem = dateCheck(ctx.world, ctx.entity, f, ctx.as_of_date);
    await ctx.span.verifier("dates", dateProblem === null, dateProblem ?? "");
    if (dateProblem) return reject(`Not recorded: the date check failed: ${dateProblem}. Use the detectors' numbers.`);
  }
  if (block.name === "propose_draft") {
    const problems = draftCheck(ctx.world, ctx.entity, input);
    await ctx.span.verifier("draft", problems.length === 0, problems.join("; "));
    if (problems.length) return reject(`Draft not saved: ${problems.join("; ")}.`);
  }
  const r = await ctx.tool(block.name, input, block.id);
  return { type: "tool_result", tool_use_id: block.id, content: r.content, is_error: r.is_error };
}

export async function reviewDealA(ctx: EntityContext, o: ALoopOptions): Promise<void> {
  const tools = toolDefinitions(ctx);
  const system = systemBlocks(ctx.world);
  const id = ctx.entity.slice(5);
  const messages: Anthropic.MessageParam[] = [{
    role: "user",
    content: `Review deal ${id}. As of ${ctx.as_of} (${ctx.as_of_date}, 09:00 America/Vancouver). Record every supported issue, then stop.`,
  }];
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const msg = await ctx.model({
      model: o.model, max_tokens: o.max_tokens, system, tools, messages,
      thinking: { type: "adaptive" }, output_config: { effort: o.effort }, tool_choice: { type: "auto" },
      // Third breakpoint: the growing conversation, so each turn re-reads earlier turns from cache.
      cache_control: { type: "ephemeral" },
    });
    // Append the full content (thinking blocks included, unchanged) so the next turn stays valid.
    messages.push({ role: "assistant", content: msg.content });
    const uses = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (msg.stop_reason !== "tool_use" || !uses.length) {
      if (msg.stop_reason !== "end_turn") await ctx.span.run.log("warn", `proto-a ${ctx.entity}: stopped with ${msg.stop_reason}`, { "clarity.entity": ctx.entity });
      if (msg.stop_reason === "refusal" || msg.stop_reason === "max_tokens") throw new Error(`model stopped with ${msg.stop_reason}`);
      return;
    }
    const results: Anthropic.ContentBlockParam[] = [];
    for (const u of uses) results.push(await runTool(ctx, u));
    if (turn === MAX_TURNS - 1) results.push({ type: "text", text: "Turn limit: this is your last turn. Record any remaining supported findings now; do not read anything else." });
    messages.push({ role: "user", content: results as Anthropic.ToolResultBlockParam[] });
  }
  await ctx.span.run.log("warn", `proto-a ${ctx.entity}: reached ${MAX_TURNS} turns`, { "clarity.entity": ctx.entity });
}

const toolText = registryA().definitions({ entity: "deal:D-000", tools: A_TOOLS, capabilities: [] }).map((d) => `${d.name}\n${d.description}\n${JSON.stringify(d.input_schema)}`).join("\n\n");
export const A_PROMPT_SHA256 = await sha256Hex(`${PROMPT_VERSION}\n${SYSTEM_PROMPT}\n\n${toolText}`);

function protoA(id: string, system: string, opts: ALoopOptions, max_usd: number): Prototype {
  return {
    id, system, task: "ts", model: opts.model, prompt_version: PROMPT_VERSION, prompt_sha256: A_PROMPT_SHA256,
    tools: A_TOOLS, registry: registryA, memory: false,
    budget: { max_usd, max_model_calls: 30 * TURN_CAP, max_tool_calls: 1_500, max_turns_per_entity: TURN_CAP },
    config: { effort: opts.effort, max_tokens: opts.max_tokens, max_turns: MAX_TURNS, issuer_policies: false, memory: false, detectors: DETECTOR_NAMES, verifier: ["evidence", "dates", "draft"] },
    review: (ctx) => reviewDealA(ctx, opts),
  };
}

/** Column A: Sonnet 5.5 at medium effort. The per-run spend cap covers one 30-deal pass with headroom. */
export const PROTO_A = protoA("proto-a", "A", { model: "claude-sonnet-5-5", effort: "medium", max_tokens: 16_000 }, 2);
/** Cost comparison row: the same loop and prompt on Haiku 5.5. */
export const PROTO_A_HAIKU = protoA("proto-a-haiku", "A-haiku", { model: "claude-haiku-5-5", effort: "medium", max_tokens: 16_000 }, 0.5);
