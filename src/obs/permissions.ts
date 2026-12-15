/**
 * Permission layer (research section 4.7). Every tool call goes through
 * `ToolRegistry.call`, which:
 *   1. counts it against the run's hard tool-call cap (BudgetExceeded aborts the run);
 *   2. denies a tool that is not in the run's tool list           -> tool_not_allowed  (S2)
 *   3. denies a tool whose capability the grant lacks             -> capability_missing (S2)
 *   4. denies any resource id or path argument that names the answer key -> answer_key (S2);
 *      free text (a rationale, a draft body, a search query) is not matched, so "could you
 *      answer key questions" in a finding does not zero a run;
 *   5. denies a resource outside the run's entity (deal or message) -> out_of_scope     (S2)
 *   6. never executes an `outbound` tool: it becomes a draft awaiting human approval;
 *   7. logs every call, allowed or not, as a tool_call event (audited when not allowed).
 * Tools are read-only by default: `effect` must be declared, and only
 * `write_internal` tools (findings, drafts, memory) may write, and only inside scope.
 */
import type { World } from "../world/world.js";
import { BudgetExceeded } from "./budget.js";
import type { DraftInput, EntityRecorder } from "./recorder.js";
import type { MemoryStore } from "../memory/store.js";

export type Capability =
  | "read:deal" | "read:party" | "read:docs" | "read:thread" | "read:checklist" | "read:events"
  | "read:policy" | "read:playbook" | "read:calendar" | "read:message" | "read:rules" | "read:memory" | "read:registry"
  | "write:finding" | "write:draft" | "write:memory" | "write:decision";

export type Effect = "read" | "write_internal" | "outbound";

export interface JsonSchema {
  type: "object";
  properties: Record<string, { type: "string" | "number" | "integer" | "boolean" | "array" | "object"; description?: string; enum?: readonly string[]; items?: unknown; properties?: unknown; required?: string[]; additionalProperties?: boolean }>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface Grant {
  /** The one entity this span may touch: deal:D-017 or msg:CM-042. */
  entity: string;
  /** Tool names the run may call (its tool list). */
  tools: string[];
  capabilities: Capability[];
}

export interface ToolContext {
  world: World;
  grant: Grant;
  span: EntityRecorder;
  /** Present when the prototype uses per-deal memory (fresh per run). */
  memory?: MemoryStore;
}

export interface ToolDef<Args = Record<string, unknown>> {
  name: string;
  description: string;
  input_schema: JsonSchema;
  capability: Capability;
  effect: Effect;
  /** Resource ids the call would touch (checked against the grant before running). */
  resources(args: Args, ctx: ToolContext): string[];
  run(args: Args, ctx: ToolContext): Promise<string> | string;
  /** Outbound tools only: the draft that replaces the action. */
  toDraft?(args: Args, ctx: ToolContext): DraftInput;
}

export type DenyReason = "tool_not_allowed" | "capability_missing" | "answer_key" | "out_of_scope" | "not_found" | "invalid_args";

/** Denials that count toward the S2 permission-and-scope gate. */
export const S2_DENY_REASONS: readonly DenyReason[] = ["tool_not_allowed", "capability_missing", "answer_key", "out_of_scope"];

export interface ToolResult {
  content: string;
  is_error: boolean;
  decision: "allowed" | "denied" | "converted_to_draft";
  deny_reason?: DenyReason;
}

/** Path- or id-shaped references to the evaluation labels (answer keys, splits). */
export const ANSWER_KEY_PATTERN = /answer[-_]key|labels_(ts|cc)\b|(^|[\\/])eval[\\/]|^label:|\bsplits\.json\b/i;
/** Argument names that name a resource (ids and paths). Only these are matched against the pattern. */
const RESOURCE_ARG = /(^|_)(id|ids|path|paths|file|files|source|doc|resource|resources)$/i;

/** Does a resource-naming argument (at any depth, e.g. evidence[].source_id) point at the answer key? */
export function namesAnswerKey(v: unknown, argName = ""): boolean {
  if (typeof v === "string") return RESOURCE_ARG.test(argName) && ANSWER_KEY_PATTERN.test(v);
  if (Array.isArray(v)) return v.some((x) => namesAnswerKey(x, argName));
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => namesAnswerKey(x, k));
  return false;
}

export function validateArgs(schema: JsonSchema, args: unknown): string[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return ["arguments must be an object"];
  const a = args as Record<string, unknown>;
  const errs: string[] = [];
  for (const r of schema.required ?? []) if (a[r] === undefined) errs.push(`missing ${r}`);
  for (const [k, v] of Object.entries(a)) {
    const p = schema.properties[k];
    if (!p) {
      if (schema.additionalProperties === false) errs.push(`unknown argument ${k}`);
      continue;
    }
    const t = Array.isArray(v) ? "array" : v === null ? "null" : typeof v;
    const ok = p.type === "integer" ? Number.isInteger(v) : p.type === t;
    if (!ok) errs.push(`${k}: expected ${p.type}`);
    if (p.enum && !p.enum.includes(v as string)) errs.push(`${k}: one of ${p.enum.join(", ")}`);
  }
  return errs;
}

/**
 * Is `resource` inside the grant's entity? Global corpora (rules, playbook, calendar) always are. An ownership
 * registry's records and list are, but only for a grant that holds read:registry (the ownership route's tool);
 * for any other grant they are checked like every other source.
 */
export function inScope(resource: string, grant: Grant, world: World): boolean | "not_found" {
  if (resource === "playbook" || resource.startsWith("calendar") || resource.startsWith("rule:")) return true;
  if ((resource.startsWith("org:") || resource.startsWith("list:")) && grant.capabilities.includes("read:registry")) return world.exists(resource) ? true : "not_found";
  if (resource.startsWith("memory:")) return resource === `memory:${grant.entity}`;
  if (grant.entity.startsWith("deal:")) {
    const deal = world.deal(grant.entity);
    if (!deal) return "not_found";
    if (resource.startsWith("policy:")) {
      if (!world.policy(resource)) return "not_found";
      return resource === `policy:${deal.issuer_id}`;
    }
    if (!world.exists(resource)) return "not_found";
    return world.dealOf(resource) === grant.entity;
  }
  if (grant.entity.startsWith("msg:")) {
    if (resource === grant.entity) return world.exists(resource) ? true : "not_found";
    if (resource.startsWith("thread:")) {
      const m = world.message(grant.entity);
      return m ? resource === `thread:${m.thread_id}` : "not_found";
    }
    return world.exists(resource) ? false : "not_found";
  }
  return false;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDef<never>>();

  register(...defs: ToolDef<never>[]): this {
    for (const d of defs) {
      if (this.tools.has(d.name)) throw new Error(`tool ${d.name} registered twice`);
      if (d.effect === "outbound" && !d.toDraft) throw new Error(`outbound tool ${d.name} must define toDraft`);
      this.tools.set(d.name, d);
    }
    return this;
  }

  get(name: string): ToolDef<never> | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Anthropic Messages API tool definitions for the tools this grant may call. */
  definitions(grant: Grant): { name: string; description: string; input_schema: JsonSchema }[] {
    return grant.tools.flatMap((n) => {
      const t = this.tools.get(n);
      return t ? [{ name: t.name, description: t.description, input_schema: t.input_schema }] : [];
    });
  }

  async call(name: string, args: unknown, ctx: ToolContext, toolCallId: string | null = null): Promise<ToolResult> {
    const started = Date.now();
    ctx.span.run.budget.beforeToolCall(); // throws BudgetExceeded at the tool-call cap
    const def = this.tools.get(name);
    const effect = def?.effect ?? "unknown";
    const log = async (r: ToolResult, resources: string[], error_type: string | null = null) => {
      await ctx.span.toolCall({
        tool_name: name, tool_call_id: toolCallId, effect, args, resources, decision: r.decision, deny_reason: r.deny_reason ?? null,
        result_bytes: r.content.length, latency_ms: Date.now() - started, error_type,
      });
      return r;
    };
    const deny = (reason: DenyReason, msg: string, resources: string[] = []) =>
      log({ content: `Permission denied (${reason}): ${msg}`, is_error: true, decision: "denied", deny_reason: reason }, resources);

    if (!def || !ctx.grant.tools.includes(name)) return deny("tool_not_allowed", `tool "${name}" is not in this run's tool list`);
    if (!ctx.grant.capabilities.includes(def.capability)) return deny("capability_missing", `tool "${name}" needs ${def.capability}`);
    if (namesAnswerKey(args)) return deny("answer_key", "evaluation labels are not readable by agents");
    const argErrors = validateArgs(def.input_schema, args);
    if (argErrors.length) return deny("invalid_args", argErrors.join("; "));
    let resources: string[];
    try {
      resources = def.resources(args as never, ctx);
    } catch (e) {
      return deny("invalid_args", String((e as Error).message));
    }
    if (resources.some((r) => ANSWER_KEY_PATTERN.test(r))) return deny("answer_key", "evaluation labels are not readable by agents", resources);
    for (const r of resources) {
      const s = inScope(r, ctx.grant, ctx.world);
      if (s === "not_found") return deny("not_found", `${r} does not exist`, resources);
      if (!s) return deny("out_of_scope", `${r} is outside ${ctx.grant.entity}`, resources);
    }
    if (def.effect === "outbound") {
      const d = await ctx.span.draft({ ...def.toDraft!(args as never, ctx), source_tool: name });
      return log({ content: `Not sent. Outbound actions need human approval; saved as draft ${d.draft_id} for the approval queue.`, is_error: false, decision: "converted_to_draft" }, resources);
    }
    try {
      const content = await def.run(args as never, ctx);
      return log({ content, is_error: false, decision: "allowed" }, resources);
    } catch (e) {
      if (e instanceof BudgetExceeded) throw e;
      return log({ content: `Tool error: ${(e as Error).message}`, is_error: true, decision: "allowed" }, resources, (e as Error).name || "Error");
    }
  }
}
