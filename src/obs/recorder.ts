/**
 * Run recorder: the one object a prototype uses to log a run. Every span and record
 * becomes an `ObsEvent` sent to each sink (D1 tables, a JSONL run bundle, the
 * console for Workers Logs, or memory in tests).
 *
 *   const run = await recorder.startRun({ system: "B", prototype: "proto-b", ... });
 *   const deal = await run.entity("deal:D-017", grant.capabilities);
 *   await deal.modelCall(...); await deal.toolCall(...); await deal.finding(...);
 *   await deal.end("ok");
 *   await run.end("ok");
 */
import { appendAudit, type AuditEntry } from "./audit.js";
import { canonicalJson, sha256Hex } from "./canonical.js";
import type { Db, DbStatement } from "./db.js";
import { A, type AttrValue, type EventName, type ObsEvent } from "./events.js";
import type { Finding } from "../findings/schema.js";
import type { NormalizedUsage } from "./pricing.js";
import { BudgetGuard, type BudgetLimits } from "./budget.js";

export interface Sink {
  write(e: ObsEvent): void | Promise<void>;
  flush(): Promise<void>;
}

export interface IdGen {
  runId(now: Date): string;
  traceId(): string;
  spanId(): string;
  shortId(prefix: string): string;
}

function hex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const randomIds: IdGen = {
  runId: (now) => `run-${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${hex(3)}`,
  traceId: () => hex(16),
  spanId: () => hex(8),
  shortId: (prefix) => `${prefix}-${hex(4)}`,
};

/** Deterministic ids for tests and replays. */
export function sequentialIds(seed = "t"): IdGen {
  let n = 0;
  const next = () => (++n).toString(16).padStart(4, "0");
  return {
    runId: () => `run-${seed}-${next()}`,
    traceId: () => `${seed}${next()}`.padEnd(32, "0"),
    spanId: () => `${seed}${next()}`.padEnd(16, "0"),
    shortId: (prefix) => `${prefix}-${seed}${next()}`,
  };
}

export interface RunConfig {
  system: string; // scorecard column: "baseline", "A", "B", "C", "B-haiku" ...
  prototype: string; // registered prototype id
  mode: "eval" | "live" | "replay";
  split?: string | null;
  trigger: "cli" | "http" | "schedule";
  as_of: string;
  git_sha: string;
  prompt_version: string;
  data_version: string;
  model: string; // "none" for the rules baseline
  budget?: BudgetLimits;
  config?: Record<string, unknown>;
  /** sha256 of the frozen agent configuration (prototype, model, prompts, tools, caps, commit). */
  config_hash?: string;
  /** Holdout runs: the audit-log entry that pre-registered config_hash before the run. */
  preregistration?: { audit_seq: number; audit_hash: string } | null;
  /** sha256 of the memory store at run start (memory resets every run). */
  memory_snapshot_sha256?: string | null;
  repeat?: number;
}

export interface ModelCallRecord {
  request_model: string;
  response_model?: string | null;
  response_id?: string | null;
  stop_reason?: string | null;
  max_tokens?: number | null;
  usage: NormalizedUsage;
  cost_usd: number;
  /** The bound of a call that may have been billed but has no usage (sent and never answered). */
  cost_unknown_usd?: number;
  latency_ms: number;
  error_type?: string | null;
}

export interface ToolCallRecord {
  tool_name: string;
  tool_call_id?: string | null;
  effect: "read" | "write_internal" | "outbound" | "unknown";
  args: unknown;
  resources: string[];
  decision: "allowed" | "denied" | "converted_to_draft";
  deny_reason?: string | null;
  result_bytes: number;
  latency_ms: number;
  error_type?: string | null;
}

export interface DraftInput {
  recipient: string;
  subject: string;
  body: string;
  channel?: "email" | "chat";
  template?: string | null;
  source_tool?: string;
}

export interface DraftRecord extends Required<Omit<DraftInput, "template">> {
  template: string | null;
  draft_id: string;
  draft_hash: string;
  entity: string;
  run_id: string;
}

/** One compliance review decision (prototype C). FINRA 3110.07: reviewer, communication, date, action. */
export interface DecisionInput {
  action: "pass" | "flag" | "escalate";
  issue_types: string[];
  rules_cited: { doc_id: string; section: string }[];
  rationale: string;
  reviewer: string;
  reviewer_type?: "agent" | "human";
  model: string;
  prompt_version: string;
  finding_ids: string[];
  communication_sent_at: string | null;
  verifier_passed: boolean | null;
}

export interface DecisionRecord extends DecisionInput {
  decision_id: string;
  entity: string;
  run_id: string;
  reviewed_at: string;
}

export async function draftHash(d: { recipient: string; subject: string; body: string; channel?: string }): Promise<string> {
  return sha256Hex(canonicalJson({ recipient: d.recipient, subject: d.subject, body: d.body, channel: d.channel ?? "email" }));
}

export interface RunStats {
  entities: number;
  model_calls: number;
  tool_calls: number;
  denied_tool_calls: number;
  findings: number;
  drafts: number;
  cost_usd: number;
  /** Bounds of calls sent but never answered (or answered without usable usage): they may have been billed. */
  cost_unknown_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export class Recorder {
  readonly now: () => Date;
  readonly ids: IdGen;
  constructor(readonly opts: { sinks: Sink[]; now?: () => Date; ids?: IdGen }) {
    this.now = opts.now ?? (() => new Date());
    this.ids = opts.ids ?? randomIds;
  }

  async startRun(cfg: RunConfig): Promise<RunRecorder> {
    const run = new RunRecorder(this, cfg);
    await run.emit("run.start", run.rootSpan, null, null, {
      [A.system]: cfg.system, [A.prototype]: cfg.prototype, [A.mode]: cfg.mode, [A.split]: cfg.split ?? null,
      [A.trigger]: cfg.trigger, [A.asOf]: cfg.as_of, [A.gitSha]: cfg.git_sha, [A.promptVersion]: cfg.prompt_version,
      [A.dataVersion]: cfg.data_version, [A.model]: cfg.model, [A.budgetUsd]: cfg.budget?.max_usd ?? null,
      [A.config]: canonicalJson(cfg.config ?? {}),
      "clarity.config_hash": cfg.config_hash ?? null,
      "clarity.preregistration": cfg.preregistration ? canonicalJson(cfg.preregistration) : null,
      "clarity.memory.snapshot_sha256": cfg.memory_snapshot_sha256 ?? null,
      "clarity.repeat": cfg.repeat ?? 1,
    });
    return run;
  }
}

export class RunRecorder {
  readonly run_id: string;
  readonly trace_id: string;
  readonly rootSpan: string;
  readonly budget: BudgetGuard;
  readonly findings: Finding[] = [];
  readonly drafts: DraftRecord[] = [];
  readonly stats: RunStats = { entities: 0, model_calls: 0, tool_calls: 0, denied_tool_calls: 0, findings: 0, drafts: 0, cost_usd: 0, cost_unknown_usd: 0, input_tokens: 0, output_tokens: 0 };
  private seq = 0;
  private ended = false;

  constructor(readonly recorder: Recorder, readonly cfg: RunConfig) {
    this.run_id = recorder.ids.runId(recorder.now());
    this.trace_id = recorder.ids.traceId();
    this.rootSpan = recorder.ids.spanId();
    this.budget = new BudgetGuard(cfg.budget ?? {});
  }

  async emit(event: EventName, span_id: string, parent: string | null, entity: string | null, attributes: Record<string, AttrValue>): Promise<ObsEvent> {
    const e: ObsEvent = {
      schema: "clarity-event/v1", seq: ++this.seq, ts: this.recorder.now().toISOString(), event,
      run_id: this.run_id, trace_id: this.trace_id, span_id, parent_span_id: parent, entity, attributes,
    };
    for (const s of this.recorder.opts.sinks) await s.write(e);
    return e;
  }

  async entity(entity: string, capabilities: string[]): Promise<EntityRecorder> {
    const span = this.recorder.ids.spanId();
    this.stats.entities++;
    await this.emit("entity.start", span, this.rootSpan, entity, { [A.capabilities]: capabilities });
    return new EntityRecorder(this, span, entity, this.recorder.now().getTime());
  }

  async log(level: "debug" | "info" | "warn" | "error", message: string, attrs: Record<string, AttrValue> = {}): Promise<void> {
    await this.emit("log", this.recorder.ids.spanId(), this.rootSpan, null, { [A.level]: level, [A.message]: message, ...attrs });
  }

  async alert(code: string, message: string): Promise<void> {
    await this.emit("alert", this.recorder.ids.spanId(), this.rootSpan, null, { [A.alertCode]: code, [A.message]: message });
  }

  /**
   * Stop the run because a run cap was hit (spend, a soft threshold; model turns and tool calls, exact counts) or a
   * fatal error: logs `run.aborted` with the reason, then ends the run.
   */
  async abort(reason: string, cap: string | null = null): Promise<void> {
    if (this.ended) return;
    await this.emit("run.aborted", this.recorder.ids.spanId(), this.rootSpan, null, { [A.detail]: reason, "clarity.abort.cap": cap });
    await this.end(cap ? "budget_stop" : "failed", reason);
  }

  get isEnded(): boolean {
    return this.ended;
  }

  async end(status: "ok" | "failed" | "budget_stop", error?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    await this.emit("run.end", this.rootSpan, null, null, {
      [A.status]: status, [A.error]: error ?? null, [A.costUsd]: round6(this.stats.cost_usd),
      "clarity.run.entities": this.stats.entities, "clarity.run.model_calls": this.stats.model_calls,
      "clarity.run.tool_calls": this.stats.tool_calls, "clarity.run.denied_tool_calls": this.stats.denied_tool_calls,
      "clarity.run.findings": this.stats.findings, "clarity.run.drafts": this.stats.drafts,
      ...(this.stats.cost_unknown_usd > 0 ? { "clarity.run.cost_unknown_usd": round6(this.stats.cost_unknown_usd) } : {}),
    });
    for (const s of this.recorder.opts.sinks) await s.flush();
  }
}

export class EntityRecorder {
  private findingCount = 0;
  private done = false;
  constructor(readonly run: RunRecorder, readonly span_id: string, readonly entity: string, private readonly startedMs: number) {}

  private child(): string {
    return this.run.recorder.ids.spanId();
  }

  async modelCall(m: ModelCallRecord): Promise<void> {
    this.run.budget.afterModelCall(this.entity, m.cost_usd);
    if (m.cost_unknown_usd) this.run.budget.chargeUnknown(m.cost_unknown_usd);
    this.run.stats.model_calls++;
    this.run.stats.cost_usd += m.cost_usd;
    this.run.stats.cost_unknown_usd += m.cost_unknown_usd ?? 0;
    this.run.stats.input_tokens += m.usage.input_tokens;
    this.run.stats.output_tokens += m.usage.output_tokens;
    await this.run.emit("model_call", this.child(), this.span_id, this.entity, {
      [A.operation]: "chat", [A.provider]: "anthropic", [A.requestModel]: m.request_model, [A.responseModel]: m.response_model ?? null,
      [A.responseId]: m.response_id ?? null, [A.finishReasons]: m.stop_reason ? [m.stop_reason] : [], [A.requestMaxTokens]: m.max_tokens ?? null,
      [A.inputTokens]: m.usage.input_tokens, [A.outputTokens]: m.usage.output_tokens, [A.cacheRead]: m.usage.cache_read_input_tokens,
      [A.cacheWrite]: m.usage.cache_write_input_tokens, [A.uncachedInput]: m.usage.uncached_input_tokens, [A.cacheWrite1h]: m.usage.cache_write_1h_input_tokens,
      [A.costUsd]: round6(m.cost_usd), [A.latencyMs]: Math.round(m.latency_ms), [A.errorType]: m.error_type ?? null,
      ...(m.cost_unknown_usd ? { "clarity.cost_unknown_usd": round6(m.cost_unknown_usd) } : {}),
    });
  }

  async toolCall(t: ToolCallRecord): Promise<void> {
    this.run.stats.tool_calls++;
    if (t.decision === "denied") this.run.stats.denied_tool_calls++;
    const argsJson = canonicalJson(t.args ?? null);
    await this.run.emit("tool_call", this.child(), this.span_id, this.entity, {
      [A.operation]: "execute_tool", [A.toolName]: t.tool_name, [A.toolCallId]: t.tool_call_id ?? null, [A.toolEffect]: t.effect,
      [A.toolArgsSha]: await sha256Hex(argsJson), [A.toolArgs]: argsJson.length <= 2000 ? argsJson : null, [A.toolResources]: t.resources,
      [A.decision]: t.decision, [A.denyReason]: t.deny_reason ?? null, [A.resultBytes]: t.result_bytes, [A.latencyMs]: Math.round(t.latency_ms),
      [A.errorType]: t.error_type ?? null,
    });
  }

  async verifier(name: string, passed: boolean, detail = ""): Promise<void> {
    await this.run.emit("verifier_check", this.child(), this.span_id, this.entity, { [A.checkName]: name, [A.passed]: passed, [A.detail]: detail });
  }

  /** Record a finding (it is written to findings.jsonl by the bundle sink). */
  async finding(f: Omit<Finding, "run_id" | "entity"> & { entity?: string }): Promise<Finding> {
    const finding: Finding = {
      ...f, run_id: this.run.run_id, entity: f.entity ?? this.entity,
      finding_id: f.finding_id ?? `F-${this.span_id.slice(0, 8)}-${++this.findingCount}`,
      evidence: f.evidence ?? [], citation: f.citation ?? [],
    };
    this.run.findings.push(finding);
    this.run.stats.findings++;
    await this.run.emit("finding", this.child(), this.span_id, finding.entity, {
      [A.findingId]: finding.finding_id!, [A.issueType]: finding.issue_type, [A.severity]: finding.severity,
      [A.evidence]: canonicalJson(finding.evidence), [A.citation]: canonicalJson(finding.citation), [A.action]: finding.action,
      [A.disposition]: finding.disposition ?? "open", [A.draftId]: finding.draft_id ?? null, [A.confidence]: finding.confidence ?? null, [A.rationale]: finding.rationale ?? null,
      "clarity.finding.snooze_until": finding.snooze_until ?? null,
    });
    return finding;
  }

  /** Record a draft awaiting human approval. Nothing is sent. */
  async draft(d: DraftInput): Promise<DraftRecord> {
    const rec: DraftRecord = {
      recipient: d.recipient, subject: d.subject, body: d.body, channel: d.channel ?? "email", template: d.template ?? null,
      source_tool: d.source_tool ?? "propose_draft", draft_id: this.run.recorder.ids.shortId("DR"),
      draft_hash: await draftHash(d), entity: this.entity, run_id: this.run.run_id,
    };
    this.run.drafts.push(rec);
    this.run.stats.drafts++;
    await this.run.emit("draft", this.child(), this.span_id, this.entity, {
      [A.draftId]: rec.draft_id, [A.draftHash]: rec.draft_hash, [A.recipient]: rec.recipient, [A.subject]: rec.subject,
      [A.body]: rec.body, [A.channel]: rec.channel, [A.template]: rec.template, [A.sourceTool]: rec.source_tool,
    });
    return rec;
  }

  /** Record a compliance decision (append-only decision log; also audited). */
  async decision(d: DecisionInput): Promise<DecisionRecord> {
    const rec: DecisionRecord = { ...d, reviewer_type: d.reviewer_type ?? "agent", decision_id: this.run.recorder.ids.shortId("DEC"), entity: this.entity, run_id: this.run.run_id, reviewed_at: this.run.recorder.now().toISOString() };
    await this.run.emit("decision", this.child(), this.span_id, this.entity, {
      [A.decisionId]: rec.decision_id, [A.decisionAction]: rec.action, [A.decisionReviewer]: rec.reviewer, [A.decisionReviewerType]: rec.reviewer_type!,
      [A.decisionIssueTypes]: rec.issue_types, [A.decisionRules]: canonicalJson(rec.rules_cited), [A.rationale]: rec.rationale,
      [A.model]: rec.model, [A.promptVersion]: rec.prompt_version, [A.decisionFindings]: rec.finding_ids,
      [A.decisionSentAt]: rec.communication_sent_at, [A.decisionVerifier]: rec.verifier_passed,
    });
    return rec;
  }

  async budgetStop(reason: string): Promise<void> {
    await this.run.emit("budget_stop", this.child(), this.span_id, this.entity, { [A.detail]: reason });
  }

  async end(status: "ok" | "failed" | "budget_stop" | "skipped" | "incomplete", error?: string): Promise<void> {
    if (this.done) return;
    this.done = true;
    await this.run.emit("entity.end", this.span_id, this.run.rootSpan, this.entity, {
      [A.status]: status, [A.error]: error ?? null, [A.latencyMs]: this.run.recorder.now().getTime() - this.startedMs,
    });
  }
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

// ---- sinks -----------------------------------------------------------------------

export class MemorySink implements Sink {
  readonly events: ObsEvent[] = [];
  write(e: ObsEvent): void {
    this.events.push(e);
  }
  async flush(): Promise<void> {}
}

/** One JSON line per event on stdout: Workers Logs (or any log shipper) picks it up. */
export class ConsoleJsonSink implements Sink {
  write(e: ObsEvent): void {
    console.log(JSON.stringify(e));
  }
  async flush(): Promise<void> {}
}

const AUDITED: Partial<Record<EventName, (e: ObsEvent) => Omit<AuditEntry, "ts" | "run_id" | "payload"> | null>> = {
  "run.start": (e) => ({ actor_type: "system", actor_id: String(e.attributes[A.prototype]), action: "run.start", object_type: "run", object_id: e.run_id }),
  "run.end": (e) => ({ actor_type: "system", actor_id: "recorder", action: `run.end.${e.attributes[A.status]}`, object_type: "run", object_id: e.run_id }),
  finding: (e) => ({ actor_type: "agent", actor_id: e.run_id, action: "finding.record", object_type: "finding", object_id: String(e.attributes[A.findingId]) }),
  draft: (e) => ({ actor_type: "agent", actor_id: e.run_id, action: "draft.propose", object_type: "draft", object_id: String(e.attributes[A.draftId]) }),
  decision: (e) => ({ actor_type: "agent", actor_id: String(e.attributes[A.decisionReviewer]), action: `decision.${e.attributes[A.decisionAction]}`, object_type: "decision", object_id: String(e.attributes[A.decisionId]) }),
  tool_call: (e) => (e.attributes[A.decision] === "allowed" ? null : {
    actor_type: "agent", actor_id: e.run_id, action: `tool.${e.attributes[A.decision]}`, object_type: "tool_call", object_id: e.span_id,
  }),
  "run.aborted": (e) => ({ actor_type: "system", actor_id: "budget", action: "run.aborted", object_type: "run", object_id: e.run_id }),
  budget_stop: (e) => ({ actor_type: "system", actor_id: "budget", action: "budget.stop", object_type: "entity", object_id: e.entity ?? e.run_id }),
};

/**
 * Closes reviews a stopped Worker left running: every span and run still running that started before
 * `cutoff` (an ISO time) becomes failed, with a note that no end was recorded. Each update is guarded on
 * status = 'running', so a review that ended in the meantime is left as it ended.
 */
export async function reconcileAbandoned(db: Db, cutoff: string, now = new Date().toISOString()): Promise<void> {
  const why = "abandoned: no end was recorded before the live-run time limit";
  await db.batch([
    db.prepare("UPDATE entity_runs SET status = 'failed', ended_at = ?, error = ? WHERE status = 'running' AND started_at < ?").bind(now, why, cutoff),
    db.prepare("UPDATE runs SET status = 'failed', ended_at = ?, error = ? WHERE status = 'running' AND started_at < ?").bind(now, why, cutoff),
  ]);
}

/**
 * Writes events into the D1 tables (and the audit chain). Statements are buffered
 * and written in one transaction per flush, which keeps a live run inside the
 * Workers free-plan subrequest limit. Each entity start is flushed at once, with the
 * run start before it, so a review in progress is visible (and a Worker that never
 * returns leaves a running span the monitors can see) before the first model call.
 */
export class D1Sink implements Sink {
  private stmts: DbStatement[] = [];
  private audit: AuditEntry[] = [];
  constructor(readonly db: Db, readonly opts: { flushEvery?: number } = {}) {}

  async write(e: ObsEvent): Promise<void> {
    const db = this.db;
    const a = e.attributes;
    const s = (k: string) => (a[k] === undefined ? null : (a[k] as string | number | null));
    this.stmts.push(
      db.prepare(`INSERT INTO events (run_id, seq, ts, event, span_id, parent_span_id, entity, json)
                  SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?, ? FROM events WHERE run_id = ?`)
        .bind(e.run_id, e.ts, e.event, e.span_id, e.parent_span_id, e.entity, JSON.stringify(e), e.run_id),
    );
    switch (e.event) {
      case "run.start":
        this.stmts.push(db.prepare(`INSERT INTO runs (run_id, trace_id, system, prototype, mode, split, trigger, as_of, git_sha, prompt_version, data_version, model, budget_usd, started_at, status, config_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`)
          .bind(e.run_id, e.trace_id, s(A.system), s(A.prototype), s(A.mode), s(A.split), s(A.trigger), s(A.asOf), s(A.gitSha), s(A.promptVersion), s(A.dataVersion), s(A.model), s(A.budgetUsd), e.ts, s(A.config) ?? "{}"));
        break;
      case "run.end":
        this.stmts.push(db.prepare(`UPDATE runs SET ended_at = ?, status = ?, error = ? WHERE run_id = ? AND status = 'running'`).bind(e.ts, s(A.status), s(A.error), e.run_id));
        break;
      case "entity.start":
        this.stmts.push(db.prepare(`INSERT INTO entity_runs (span_id, run_id, entity, capabilities, started_at, status) VALUES (?, ?, ?, ?, ?, 'running')`)
          .bind(e.span_id, e.run_id, e.entity, JSON.stringify(a[A.capabilities] ?? []), e.ts));
        break;
      case "entity.end":
        // Guarded: a span already closed as abandoned (reconcileAbandoned) is not reopened by a late end.
        this.stmts.push(db.prepare(`UPDATE entity_runs SET ended_at = ?, latency_ms = ?, status = ?, error = ? WHERE span_id = ? AND status = 'running'`)
          .bind(e.ts, s(A.latencyMs), s(A.status), s(A.error), e.span_id));
        break;
      case "model_call":
        this.stmts.push(db.prepare(`INSERT INTO model_calls (span_id, parent_span_id, run_id, entity, ts, operation_name, provider_name, request_model, response_model, response_id, stop_reason,
            input_tokens, output_tokens, cache_read_input_tokens, cache_write_input_tokens, uncached_input_tokens, cache_write_1h_input_tokens, cost_usd, latency_ms, error_type)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(e.span_id, e.parent_span_id, e.run_id, e.entity, e.ts, s(A.operation), s(A.provider), s(A.requestModel), s(A.responseModel), s(A.responseId),
            ((a[A.finishReasons] as string[] | undefined) ?? [])[0] ?? null, s(A.inputTokens), s(A.outputTokens), s(A.cacheRead), s(A.cacheWrite), s(A.uncachedInput),
            s(A.cacheWrite1h), s(A.costUsd), s(A.latencyMs), s(A.errorType)));
        break;
      case "tool_call":
        this.stmts.push(db.prepare(`INSERT INTO tool_calls (span_id, parent_span_id, run_id, entity, ts, tool_name, tool_call_id, effect, args_sha256, args_json, resources, decision, deny_reason, result_bytes, latency_ms, error_type)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(e.span_id, e.parent_span_id, e.run_id, e.entity, e.ts, s(A.toolName), s(A.toolCallId), s(A.toolEffect), s(A.toolArgsSha), s(A.toolArgs),
            JSON.stringify(a[A.toolResources] ?? []), s(A.decision), s(A.denyReason), s(A.resultBytes), s(A.latencyMs), s(A.errorType)));
        break;
      case "verifier_check":
        this.stmts.push(db.prepare(`INSERT INTO verifier_checks (span_id, parent_span_id, run_id, entity, ts, check_name, passed, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(e.span_id, e.parent_span_id, e.run_id, e.entity, e.ts, s(A.checkName), a[A.passed] ? 1 : 0, s(A.detail)));
        break;
      case "finding":
        this.stmts.push(db.prepare(`INSERT INTO findings (finding_id, span_id, run_id, entity, ts, issue_type, severity, evidence_json, citation_json, action, draft_id, confidence, rationale)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(s(A.findingId), e.span_id, e.run_id, e.entity, e.ts, s(A.issueType), s(A.severity), s(A.evidence), s(A.citation), s(A.action), s(A.draftId), s(A.confidence), s(A.rationale)));
        break;
      case "draft":
        // entity_span_id (migration 0015): the deal span that wrote the draft, whose review state governs its approval.
        this.stmts.push(db.prepare(`INSERT INTO drafts (draft_id, span_id, entity_span_id, run_id, entity, ts, channel, recipient, subject, body, draft_hash, template, source_tool, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval')`)
          .bind(s(A.draftId), e.span_id, e.parent_span_id, e.run_id, e.entity, e.ts, s(A.channel), s(A.recipient), s(A.subject), s(A.body), s(A.draftHash), s(A.template), s(A.sourceTool)));
        break;
      case "decision": {
        const v = a[A.decisionVerifier];
        this.stmts.push(db.prepare(`INSERT INTO decisions (decision_id, run_id, span_id, entity, communication_sent_at, reviewed_at, reviewer_type, reviewer, action, issue_types, rules_cited, rationale, model, prompt_version, finding_ids, verifier_passed)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(s(A.decisionId), e.run_id, e.parent_span_id, e.entity, s(A.decisionSentAt), e.ts, s(A.decisionReviewerType), s(A.decisionReviewer), s(A.decisionAction),
            JSON.stringify(a[A.decisionIssueTypes] ?? []), s(A.decisionRules) ?? "[]", s(A.rationale), s(A.model), s(A.promptVersion),
            JSON.stringify(a[A.decisionFindings] ?? []), v === null || v === undefined ? null : v ? 1 : 0));
        break;
      }
      default:
        break;
    }
    const audit = AUDITED[e.event]?.(e);
    if (audit) this.audit.push({ ...audit, ts: e.ts, run_id: e.run_id, payload: e });
    if (e.event === "entity.start" || (this.opts.flushEvery && this.stmts.length >= this.opts.flushEvery)) await this.flush();
  }

  async flush(): Promise<void> {
    if (!this.stmts.length && !this.audit.length) return;
    const stmts = this.stmts;
    const audit = this.audit;
    this.stmts = [];
    this.audit = [];
    await appendAudit(this.db, audit, stmts);
  }
}
