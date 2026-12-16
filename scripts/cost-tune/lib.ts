/**
 * The cost-tuning experiment's configurations and guard (docs/evaluation/cost-tune-prereg.md). Each cell is the Deal
 * Monitor agent built by makeB with one model and one effort; "control" is the agent as configured today (proto-b),
 * unchanged. Cells are built here, for the experiment's driver only; none is registered or used by the agent.
 */
import { NODE_INDEXES, PROTO_B } from "../../src/prototypes/proto-b/agent.js";
import { BUDGET, B_MODEL, makeB, type Effort } from "../../src/prototypes/proto-b/core.js";
import { CT1_PROMPT_VERSION, withCt1 } from "../../src/prototypes/proto-b/prompt.js";
import type { Prototype } from "../../src/harness/harness.js";

/** The experiment's soft cap: logged spend of every bundle in its runs folder plus a run's cap must stay within it. */
export const COST_TUNE_CAP_USD = 60;
/** A run's own cap: the agent's, lowered to what is left under COST_TUNE_CAP_USD. */
export const RUN_MAX_USD = BUDGET.max_usd;
export const SPLITS = ["dev", "visible-test"] as const;

const cell = (id: string, model: string, effort: Effort): Prototype =>
  makeB({ id: `proto-b-ct-${id}`, system: `B-ct-${id}`, model, effort, config: { experiment: "cost-tune" } }, NODE_INDEXES);

/** The walk's cells (prereg section 6.2) and the no-change control (section 6.1). */
export const CELLS: Readonly<Record<string, Prototype>> = {
  control: PROTO_B,
  "sonnet-low": cell("sonnet-low", "claude-sonnet-5-5", "low"),
  "haiku-low": cell("haiku-low", "claude-haiku-5-5", "low"),
  "haiku-medium": cell("haiku-medium", "claude-haiku-5-5", "medium"),
  "haiku-high": cell("haiku-high", "claude-haiku-5-5", "high"),
  /** Prompt round 1 (prereg section 6.3) on the walk's best Haiku cell: the T4 rule of prompt.ts's withCt1. */
  "haiku-medium-ct1": makeB({ id: "proto-b-ct-haiku-medium-ct1", system: "B-ct-haiku-medium-ct1", model: "claude-haiku-5-5", effort: "medium", prompt_version: CT1_PROMPT_VERSION, promptPatch: withCt1, config: { experiment: "cost-tune", prompt_round: 1 } }, NODE_INDEXES),
  /** The early-stop round, rule v2 (core.ts earlyStopSafe). Its v1 cell, proto-b-ct-sonnet-early, was measured and then removed: analyze.ts HISTORICAL_CELLS. */
  "sonnet-early-v2": makeB({ id: "proto-b-ct-sonnet-early-v2", system: "B-ct-sonnet-early-v2", model: B_MODEL, effort: "medium", earlyStop: true, config: { experiment: "cost-tune", loop_round: 1 } }, NODE_INDEXES),
};

/**
 * A cell as one run of the experiment runs it: its own max_usd, and the scripted stand-in's system name with --mock
 * (a mock run's cost is the stand-in's token counts priced at the cell's model rates, with no API call; never counted).
 */
export function cellPrototype(name: string, maxUsd: number, mock: boolean): Prototype {
  const base = Object.hasOwn(CELLS, name) ? CELLS[name] : undefined;
  if (!base) throw new Error(`unknown cell ${name}; cells: ${Object.keys(CELLS).join(", ")}`);
  return { ...base, system: mock ? `${base.system}-mock` : base.system, budget: { ...base.budget!, max_usd: maxUsd } };
}
