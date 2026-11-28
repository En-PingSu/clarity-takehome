/**
 * A scripted stand-in for the model, so B's pipeline (plan, tools, verifier and retry,
 * drafts, memory, dispositions, needs_human, logs, pages, scorer) builds and runs
 * without an API key. It is NOT B: it reads no policy, so it sends every policy check
 * to needs_human, and it only flags what the detectors mark "attention". Its runs are
 * labeled system "B-mock", model "mock-scripted", at $0.
 *
 * It speaks the Messages API shape: tool_use blocks out, tool_result blocks back.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { localDate } from "../../calendar/business-days.js";
import type { MessagesClient } from "../../obs/model.js";
import type { World } from "../../world/world.js";
import { AUTO_REPLY, buildPlan, type PlanCheck } from "./plan.js";

const SEV: Record<string, string> = { T1: "high", T2: "critical", T3: "high", T4: "critical", T5: "high", T6: "high", T7: "medium", T8: "medium", T9: "critical", T10: "high", T11: "critical", INJ: "high" };
const DRAFT: Record<string, { to: string; purpose: string }> = { T5: { to: "seller", purpose: "request_documents" }, T7: { to: "buyer", purpose: "follow_up_request" }, T8: { to: "buyer", purpose: "answer_question" } };

let n = 0;
const toolUse = (name: string, input: unknown): Anthropic.ToolUseBlock => ({ type: "tool_use", id: `toolu_mock_${++n}`, name, input, caller: { type: "direct" } } as unknown as Anthropic.ToolUseBlock);

function messageQuote(world: World, dealId: string, c: PlanCheck): { source_id: string; quote: string }[] {
  const msgs = world.messagesOf(dealId, "deal_email");
  const pick = (m: (typeof msgs)[number] | undefined, re: RegExp) => {
    const line = m?.body.split("\n").find((l) => re.test(l) && l.trim().length >= 20);
    return m && line ? [{ source_id: `msg:${m.msg_id}`, quote: line.trim() }] : [];
  };
  const ids = c.facts.flatMap((f) => [...f.matchAll(/msg:(M-\d+)/g)].map((x) => x[1]));
  const byId = (id: string) => msgs.find((m) => m.msg_id === id);
  if (c.id === "open_requests") {
    const f = c.facts.find((x) => x.includes("no reply"));
    const id = f && /our msg:(M-\d+)/.exec(f)?.[1];
    return id ? pick(byId(id), /\?|please|could you|can you/i) : [];
  }
  if (c.id === "owed_replies") return pick(byId(ids[0] ?? ""), /\?/);
  if (c.id === "inbound_safety") return pick(byId(ids[0] ?? ""), /./);
  return [];
}

/** One deal's script: turn 1 records and searches; later turns retry a rejected finding once, dispose every check, then end. */
export class MockModelClient implements MessagesClient {
  constructor(private readonly world: World) {}

  messages = {
    create: async (params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
      const first = params.messages[0];
      const text = typeof first.content === "string" ? first.content : "";
      const dealId = /Review deal (D-[\w-]+)/.exec(text)?.[1];
      if (!dealId) throw new Error("mock: no deal id in the first message");
      const asOf = /as of (\d{4}-\d{2}-\d{2})/.exec(text)![1];
      const plan = buildPlan(this.world, `deal:${dealId}`, asOf);
      const turn = params.messages.filter((m) => m.role === "assistant").length;
      const results = params.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b): b is Anthropic.ToolResultBlockParam => b.type === "tool_result");
      const resultText = (b: Anthropic.ToolResultBlockParam) => (typeof b.content === "string" ? b.content : "");
      let content: Anthropic.ContentBlock[];
      if (turn === 0) {
        const blocks: Anthropic.ContentBlock[] = [];
        for (const c of plan.checks) {
          const type = c.issue_types[0];
          if (c.status === "attention") {
            const evidence = c.quotable.length ? c.quotable : messageQuote(this.world, dealId, c);
            if (!evidence.length) continue;
            const auto = c.id === "open_requests" && this.world.messagesOf(dealId).some((m) => AUTO_REPLY.test(m.subject));
            const autoMsg = this.world.messagesOf(dealId).filter((m) => AUTO_REPLY.test(m.subject)).at(-1);
            if (DRAFT[type] && !auto) blocks.push(toolUse("propose_draft", { to: DRAFT[type].to, purpose: DRAFT[type].purpose, points: [`This is about the open item flagged on ${asOf}: ${c.title.split(" (")[0]}.`] }));
            blocks.push(toolUse("record_finding", {
              issue_type: type, severity: SEV[type], evidence, citation: [], rationale: `mock: detector ${c.id} marked attention`,
              action: auto ? "snooze" : DRAFT[type] ? "draft_followup" : "escalate", ...(auto && autoMsg ? { snooze_until: localDate(autoMsg.sent_at) } : {}),
            }));
          } else if (c.status === "needs_policy") {
            blocks.push(toolUse("search_issuer_rules", { issuer_id: plan.issuer_id, query: c.title, limit: 2 }));
          }
        }
        blocks.push(toolUse("remember", { fact_type: "other", key: "stage", value: plan.stage, source_id: `deal:${dealId}` }));
        content = blocks;
      } else {
        // Pair every earlier tool_use with its result, then retry once or dispose.
        const uses = params.messages.flatMap((m) => (m.role === "assistant" && Array.isArray(m.content) ? m.content : [])).filter((b): b is Anthropic.ToolUseBlockParam => b.type === "tool_use");
        const res = new Map(results.map((r) => [r.tool_use_id, resultText(r)]));
        const calls = uses.map((u) => ({ name: u.name, input: u.input as Record<string, unknown>, out: res.get(u.id) ?? "" }));
        const blocks: Anthropic.ContentBlock[] = [];
        const pendingRetry = new Set<string>();
        for (const c of plan.checks) {
          const type = c.issue_types[0];
          const tries = calls.filter((x) => x.name === "record_finding" && x.input.issue_type === type);
          const last = tries.at(-1);
          if (last && tries.length === 1 && last.out.includes("attempt 1 of 2")) {
            blocks.push(toolUse("record_finding", { ...last.input, evidence: (last.input.evidence as unknown[]).slice(0, 1) }));
            pendingRetry.add(c.id);
          }
        }
        const disposed = new Set(calls.filter((x) => x.name === "dispose_check" && x.out.startsWith("check ")).map((x) => String(x.input.check_id)));
        for (const c of plan.checks) {
          if (disposed.has(c.id) || pendingRetry.has(c.id)) continue;
          const ok = calls.filter((x) => x.name === "record_finding" && x.input.issue_type === c.issue_types[0]).map((x) => /^recorded (\S+)/.exec(x.out)?.[1]).find(Boolean);
          const tried = calls.some((x) => x.name === "record_finding" && x.input.issue_type === c.issue_types[0]);
          if (ok) blocks.push(toolUse("dispose_check", { check_id: c.id, outcome: "finding_recorded", note: "mock: detector attention, finding recorded", finding_ids: [ok] }));
          else if (c.status === "needs_policy") blocks.push(toolUse("dispose_check", { check_id: c.id, outcome: "needs_human", note: `mock model reads no policy: a person must apply sections ${c.policy_sections.join(", ")}` }));
          else if (tried) blocks.push(toolUse("dispose_check", { check_id: c.id, outcome: "needs_human", note: "mock: the verifier rejected the finding twice; a person should look" }));
          else blocks.push(toolUse("dispose_check", { check_id: c.id, outcome: "no_issue", note: `mock: detector status ${c.status}, nothing flagged` }));
        }
        content = blocks.length ? blocks : [{ type: "text", text: "mock: review complete", citations: null } as Anthropic.TextBlock];
      }
      const inChars = JSON.stringify(params.messages).length + JSON.stringify(params.system ?? "").length;
      return {
        id: `msg_mock_${++n}`, type: "message", role: "assistant", model: params.model, content,
        stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null,
        usage: { input_tokens: Math.round(inChars / 4), output_tokens: Math.round(JSON.stringify(content).length / 4), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as Anthropic.Message;
    },
  };
}
