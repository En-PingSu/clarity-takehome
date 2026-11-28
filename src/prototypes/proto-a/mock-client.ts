/**
 * A recorded-shape stand-in for the Messages API, used when no API key is
 * available (and by tests). It exercises A's whole loop, the permission layer,
 * the detectors and the logs without a model: turn 1 reads the deal and runs the
 * three detectors, turn 2 ends without findings. Usage is zero, so mock runs never
 * show spend. Runs that use it are labelled "<system>-mock" and are not scored as A.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { MessagesClient } from "../../obs/model.js";

let seq = 0;

export function mockMessagesClient(): MessagesClient {
  return {
    messages: {
      async create(p: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
        const first = p.messages[0];
        const text = typeof first.content === "string" ? first.content : "";
        const deal = /deal (D-[A-Z0-9-]+)/.exec(text)?.[1] ?? "D-000";
        const turn = p.messages.filter((m) => m.role === "assistant").length;
        const id = () => `toolu_mock_${++seq}`;
        const content: Anthropic.ContentBlock[] = turn === 0
          ? ["get_deal", "rofr_status", "doc_checklist", "days_since_reply", "read_thread"].map((name) => ({ type: "tool_use", id: id(), name, input: { deal_id: deal }, caller: { type: "direct" } }) as unknown as Anthropic.ContentBlock)
          : [{ type: "text", text: "Mock model: no findings recorded.", citations: null } as Anthropic.ContentBlock];
        return {
          id: `msg_mock_${++seq}`, type: "message", role: "assistant", model: p.model, content,
          stop_reason: turn === 0 ? "tool_use" : "end_turn", stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as Anthropic.Message;
      },
    },
  };
}
