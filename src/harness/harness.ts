/**
 * The shared run harness. A prototype registers a `Prototype` and implements
 * `review(ctx)` for one entity (a deal or a rep message). The harness owns
 * everything else, identically for A, B, C and the baseline:
 *   - one run per invocation, one entity span per deal or message;
 *   - a grant per entity built from the prototype's tool list (scope = that entity);
 *   - every tool call through the permission layer, every model call through callModel;
 *   - hard caps: BudgetExceeded aborts the run (run.aborted) and the remaining
 *     entities are logged as skipped, so coverage gaps are visible, never silent;
 *   - an exception in one entity marks that span failed and the run continues.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { BudgetExceeded, type BudgetLimits } from "../obs/budget.js";
import { callModel, type MessagesClient } from "../obs/model.js";
import type { Grant, ToolRegistry, ToolResult } from "../obs/permissions.js";
import type { EntityRecorder, Recorder, RunRecorder } from "../obs/recorder.js";
import { grantFor, sharedRegistry } from "../tools/catalog.js";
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
  /** Call the model through the logged, capped wrapper. Throws if no client was given. */
  model(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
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
  /** Optional extra tools (e.g. B's memory tools); they go through the same permission layer. */
  registry?: () => ToolRegistry;
  review(ctx: EntityContext): Promise<void>;
}

export interface RunOptions {
  world: World;
  recorder: Recorder;
  entities: string[];
  split?: string | null;
  git_sha: string;
  mode?: "eval" | "live" | "replay";
  trigger?: "cli" | "http" | "schedule";
  client?: MessagesClient;
}

export async function runPrototype(p: Prototype, o: RunOptions): Promise<RunRecorder> {
  const registry = p.registry ? p.registry() : sharedRegistry();
  const run = await o.recorder.startRun({
    system: p.system, prototype: p.id, mode: o.mode ?? "eval", split: o.split ?? null, trigger: o.trigger ?? "cli",
    as_of: o.world.manifest.as_of, git_sha: o.git_sha, prompt_version: p.prompt_version, data_version: o.world.manifest.data_version,
    model: p.model, budget: p.budget, config: { tools: p.tools, entities: o.entities.length, ...(p.config ?? {}) },
  });
  let aborted: BudgetExceeded | null = null;
  for (const entity of o.entities) {
    const grant = grantFor(registry, entity, p.tools);
    const span = await run.entity(entity, grant.capabilities);
    if (aborted) {
      await span.end("skipped", `run aborted: ${aborted.message}`);
      continue;
    }
    const ctx: EntityContext = {
      world: o.world, entity, as_of: o.world.manifest.as_of, as_of_date: o.world.manifest.as_of_date, span, grant, registry,
      tool: (name, args, id = null) => registry.call(name, args, { world: o.world, grant, span }, id),
      model: (params) => {
        if (!o.client) throw new Error("no model client configured for this run");
        return callModel(o.client, params, span);
      },
    };
    try {
      await p.review(ctx);
      await span.end("ok");
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        aborted = e;
        await span.budgetStop(e.message);
        await span.end("budget_stop", e.message);
      } else {
        await span.end("failed", (e as Error).message);
      }
    }
  }
  if (aborted) await run.abort(aborted.message, aborted.cap);
  else await run.end("ok");
  return run;
}
