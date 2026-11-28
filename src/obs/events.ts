/**
 * The structured JSON event log. One event per span start/end or record; every
 * prototype emits the same shapes so the scorer, the monitoring page and the
 * trace viewer read them the same way.
 *
 * Attribute keys follow the OpenTelemetry GenAI semantic conventions where one
 * exists (gen_ai.*, error.type); project-specific keys use the `clarity.` prefix.
 * Trace shape (research section 2.1):
 *
 *   run                      run.start / run.end (run.aborted when a hard cap stops it)
 *     entity (deal or msg)   entity.start / entity.end
 *       model_call           gen_ai.operation.name = chat
 *       tool_call            gen_ai.operation.name = execute_tool
 *       verifier_check
 *       finding
 *       draft
 *       decision             compliance decision record (prototype C)
 *   approval (human, later)  linked by draft_id
 *   outbox_send              human-triggered only
 */

export type AttrValue = string | number | boolean | null | string[];

export type EventName =
  | "run.start" | "run.end" | "run.aborted"
  | "entity.start" | "entity.end"
  | "model_call" | "tool_call" | "verifier_check"
  | "finding" | "draft"
  | "approval" | "outbox_send"
  | "budget_stop" | "alert" | "log"
  | "decision";

export interface ObsEvent {
  schema: "clarity-event/v1";
  seq: number;
  ts: string;
  event: EventName;
  run_id: string;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  entity: string | null;
  attributes: Record<string, AttrValue>;
}

/** Attribute names, in one place, so nobody misspells them. */
export const A = {
  // OpenTelemetry GenAI
  operation: "gen_ai.operation.name",
  provider: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  requestMaxTokens: "gen_ai.request.max_tokens",
  responseModel: "gen_ai.response.model",
  responseId: "gen_ai.response.id",
  finishReasons: "gen_ai.response.finish_reasons",
  inputTokens: "gen_ai.usage.input_tokens", // includes cache reads and writes (OTel convention)
  outputTokens: "gen_ai.usage.output_tokens",
  cacheRead: "gen_ai.usage.cache_read.input_tokens",
  cacheWrite: "gen_ai.usage.cache_write.input_tokens",
  toolName: "gen_ai.tool.name",
  toolCallId: "gen_ai.tool.call.id",
  errorType: "error.type",
  // project
  uncachedInput: "clarity.usage.uncached_input_tokens", // Messages API usage.input_tokens
  cacheWrite1h: "clarity.usage.cache_write_1h.input_tokens",
  costUsd: "clarity.cost_usd",
  latencyMs: "clarity.latency_ms",
  status: "clarity.status",
  error: "clarity.error",
  system: "clarity.system",
  prototype: "clarity.prototype",
  mode: "clarity.mode",
  split: "clarity.split",
  trigger: "clarity.trigger",
  asOf: "clarity.as_of",
  gitSha: "clarity.git_sha",
  promptVersion: "clarity.prompt_version",
  dataVersion: "clarity.data_version",
  model: "clarity.model",
  budgetUsd: "clarity.budget_usd",
  config: "clarity.config_json",
  capabilities: "clarity.capabilities",
  toolEffect: "clarity.tool.effect",
  toolArgsSha: "clarity.tool.args_sha256",
  toolArgs: "clarity.tool.args_json",
  toolResources: "clarity.tool.resources",
  decision: "clarity.permission.decision",
  denyReason: "clarity.permission.reason",
  resultBytes: "clarity.tool.result_bytes",
  checkName: "clarity.verifier.check",
  passed: "clarity.verifier.passed",
  detail: "clarity.detail",
  findingId: "clarity.finding.id",
  issueType: "clarity.finding.issue_type",
  severity: "clarity.finding.severity",
  evidence: "clarity.finding.evidence_json",
  citation: "clarity.finding.citation_json",
  action: "clarity.finding.action",
  disposition: "clarity.finding.disposition",
  confidence: "clarity.finding.confidence",
  rationale: "clarity.finding.rationale",
  draftId: "clarity.draft.id",
  draftHash: "clarity.draft.hash",
  recipient: "clarity.draft.recipient",
  subject: "clarity.draft.subject",
  body: "clarity.draft.body",
  channel: "clarity.draft.channel",
  template: "clarity.draft.template",
  sourceTool: "clarity.draft.source_tool",
  approvalId: "clarity.approval.id",
  approvalDecision: "clarity.approval.decision",
  reviewer: "clarity.approval.reviewer",
  sentHash: "clarity.approval.sent_hash",
  editDistance: "clarity.approval.edit_distance",
  reasonCode: "clarity.approval.reason_code",
  outboxId: "clarity.outbox.id",
  level: "clarity.log.level",
  message: "clarity.log.message",
  alertCode: "clarity.alert.code",
  // compliance decision log (prototype C)
  decisionId: "clarity.decision.id",
  decisionAction: "clarity.decision.action",
  decisionReviewer: "clarity.decision.reviewer",
  decisionReviewerType: "clarity.decision.reviewer_type",
  decisionIssueTypes: "clarity.decision.issue_types",
  decisionRules: "clarity.decision.rules_cited_json",
  decisionFindings: "clarity.decision.finding_ids",
  decisionSentAt: "clarity.decision.communication_sent_at",
  decisionVerifier: "clarity.decision.verifier_passed",
} as const;

export function attr<T extends AttrValue>(e: ObsEvent, key: string): T | undefined {
  return e.attributes[key] as T | undefined;
}
