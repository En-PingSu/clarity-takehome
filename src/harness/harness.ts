/**
 * The shared run harness. A prototype registers a `Prototype` and implements
 * `review(ctx)` for one entity (a deal or a rep message). The harness owns
 * everything else, identically for A, B, C and the baseline:
 *   - one run per invocation, one entity span per deal or message;
 *   - a grant per entity built from the prototype's tool list (scope = that entity);
 *   - every tool call through the permission layer, every model call through callModel;
 *   - run caps: BudgetExceeded aborts the run (run.aborted) and the remaining
 *     entities are logged as skipped, so coverage gaps are visible, never silent;
 *   - an exception in one entity marks that span failed, and a review that returns
 *     { incomplete } (it stopped before its plan was done) marks it incomplete; the run continues,
 *     then ends failed with the entities that did not finish, so a partial run never reads as ok;
 *   - an entity requested twice is refused before the run starts, so each deal has one span.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { BudgetExceeded, type BudgetLimits } from "../obs/budget.js";
import { callModel, type MessagesClient } from "../obs/model.js";
import type { Grant, ToolRegistry, ToolResult } from "../obs/permissions.js";
import type { EntityRecorder, Recorder, RunRecorder } from "../obs/recorder.js";
import { grantFor, sharedRegistry } from "../tools/catalog.js";
import { canonicalJson, sha256Hex } from "../obs/canonical.js";
import { MemoryStore, type MemoryFact } from "../memory/store.js";
import type { World } from "../world/world.js";

export interface EntityContext {
  world: World;
  entity: string;
  as_of: string;
  as_of_date: string;
  span: EntityRecorder;
  grant: Grant;
  registry: ToolRegistry;
  /** Call a tool through the permission layer. */
  tool(name: string, args: Record<string, unknown>, toolCallId?: string | null): Promise<ToolResult>;
  /** Call the model through the logged, capped wrapper. Throws if no client was given. The optional signal cancels the request (callModel). */
  model(params: Anthropic.MessageCreateParamsNonStreaming, opts?: { signal?: AbortSignal }): Promise<Anthropic.Message>;
}

export interface Prototype {
  /** Registry id, e.g. "baseline", "proto-a". */
  id: string;
  /** Scorecard column name, e.g. "baseline", "A", "B", "B-haiku". */
  system: string;
  task: "ts" | "cc";
  model: string; // "none" for no-model systems
  prompt_version: string;
  /** Tool names the prototype may call (see TOOLSETS in tools/catalog.ts). */
  tools: string[];
  budget?: BudgetLimits;
  config?: Record<string, unknown>;
  /** Optional extra tools; they go through the same permission layer. */
  registry?: () => ToolRegistry;
  /** sha256 of the system prompt(s) and tool descriptions, so a prompt change changes the config hash. */
  prompt_sha256?: string;
  /** Use per-deal memory (tools remember / recall). A fresh store is created for every run. */
  memory?: boolean;
  /** Facts every run's memory starts from (default none). */
  memory_seed?: MemoryFact[];
  /** Review one entity. Returning { incomplete } records that the review stopped before it was done. */
  review(ctx: EntityContext): Promise<ReviewOutcome | void>;
}

/** What a review that returned normally but did not finish says about itself. */
export interface ReviewOutcome { incomplete?: string }

export interface RunOptions {
  world: World;
  recorder: Recorder;
  entities: string[];
  split?: string | null;
  git_sha: string;
  mode?: "eval" | "live" | "replay";
  trigger?: "cli" | "http" | "schedule";
  client?: MessagesClient;
  repeat?: number;
  preregistration?: { audit_seq: number; audit_hash: string } | null;
}

/** Hash of everything that defines an agent version. Same hash = same frozen configuration. */
export async function configHash(p: Prototype, git_sha: string): Promise<string> {
  return sha256Hex(canonicalJson({
    id: p.id, system: p.system, task: p.task, model: p.model, prompt_version: p.prompt_version, prompt_sha256: p.prompt_sha256 ?? null,
    tools: p.tools, budget: p.budget ?? null, config: p.config ?? null, memory: p.memory ?? false, memory_seed: p.memory_seed ?? [], git_sha,
  }));
}

export async function runPrototype(p: Prototype, o: RunOptions): Promise<RunRecorder> {
  const repeated = o.entities.filter((e, i) => o.entities.indexOf(e) !== i);
  if (repeated.length) throw new Error(`each entity may be requested once per run; repeated: ${[...new Set(repeated)].join(", ")}`);
  const registry = p.registry ? p.registry() : sharedRegistry();
  const config_hash = await configHash(p, o.git_sha);
  const memory = p.memory ? new MemoryStore(`${config_hash}:${o.repeat ?? 1}:${Date.now()}`, p.memory_seed ?? []) : undefined;
  const run = await o.recorder.startRun({
    config_hash, preregistration: o.preregistration ?? null, repeat: o.repeat ?? 1,
    memory_snapshot_sha256: memory ? await memory.snapshotHash() : null,
    system: p.system, prototype: p.id, mode: o.mode ?? "eval", split: o.split ?? null, trigger: o.trigger ?? "cli",
    as_of: o.world.manifest.as_of, git_sha: o.git_sha, prompt_version: p.prompt_version, data_version: o.world.manifest.data_version,
    model: p.model, budget: p.budget, config: { tools: p.tools, entities: o.entities.length, ...(p.config ?? {}) },
  });
  let aborted: BudgetExceeded | null = null;
  const failed: { entity: string; error: string }[] = [];
  for (const entity of o.entities) {
    const grant = grantFor(registry, entity, p.tools);
    const span = await run.entity(entity, grant.capabilities);
    if (aborted) {
      await span.end("skipped", `run aborted: ${aborted.message}`);
      continue;
    }
    const ctx: EntityContext = {
      world: o.world, entity, as_of: o.world.manifest.as_of, as_of_date: o.world.manifest.as_of_date, span, grant, registry,
      tool: (name, args, id = null) => registry.call(name, args, { world: o.world, grant, span, memory }, id),
      model: (params, mopts) => {
        if (!o.client) throw new Error("no model client configured for this run");
        return mopts?.signal ? callModel(o.client, params, span, { signal: mopts.signal }) : callModel(o.client, params, span);
      },
    };
    try {
      const outcome = await p.review(ctx);
      if (outcome?.incomplete) {
        failed.push({ entity, error: outcome.incomplete });
        await span.end("incomplete", outcome.incomplete);
      } else await span.end("ok");
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        aborted = e;
        await span.budgetStop(e.message);
        await span.end("budget_stop", e.message);
      } else {
        const error = String((e as Error)?.message ?? e);
        failed.push({ entity, error });
        await span.end("failed", error);
      }
    }
  }
  if (aborted) await run.abort(aborted.message, aborted.cap);
  // A run with an entity that was never reviewed is not ok: it ends failed and says which.
  else if (failed.length) await run.end("failed", `${failed.length} of ${o.entities.length} reviews did not finish: ${failed.map((f) => `${f.entity} (${f.error})`).join("; ")}`);
  else await run.end("ok");
  return run;
}
