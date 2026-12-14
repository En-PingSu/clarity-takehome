/**
 * Prototype B in Node (CLI runs, tests, scorecards): B's code is in core.ts; this file opens its
 * clause and reflection indexes as in-memory node:sqlite databases built from the world and
 * registers the configurations (B, B-nohints, B-mock and the MeMo variants), unchanged.
 * The Worker builds B over its D1 binding instead (src/worker/live-b.ts).
 */
import { join } from "node:path";
import { openNodeDb } from "../../obs/node-db.js";
import { REPO_ROOT } from "../../world/load-node.js";
import type { World } from "../../world/world.js";
import { ClauseSearch } from "./clause-search.js";
import { BUDGET, B_MODEL, makeB, type BIndexes } from "./core.js";
import { PROMPT_VERSION } from "./prompt.js";
import { REFLECTIONS_VERSION, ReflectionSearch } from "./reflections.js";
import { loadReflections } from "./reflections-file.js";
import type { RetrievalConfig } from "./tools.js";
import { XREF_MAX } from "./xref.js";

export { B_MODEL, BUDGET, LATENCY_BUDGET_MS, MAX_TURNS, makeB, reviewDeal } from "./core.js";

let searchPromise: { world: World; p: Promise<ClauseSearch> } | null = null;
/** In-memory node:sqlite with the shared migration (same FTS5 table the Worker's D1 has). */
function nodeClauseSearch(world: World): Promise<ClauseSearch> {
  if (!searchPromise || searchPromise.world !== world) {
    searchPromise = { world, p: ClauseSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), world) };
  }
  return searchPromise.p;
}

let reflectionPromise: { world: World; version: string; p: Promise<ReflectionSearch> } | null = null;
/** B-reflections: the reflection file indexed in an in-memory node:sqlite (migration 0003, FTS5). */
function nodeReflectionSearch(world: World, version = REFLECTIONS_VERSION): Promise<ReflectionSearch> {
  if (!reflectionPromise || reflectionPromise.world !== world || reflectionPromise.version !== version) {
    reflectionPromise = { world, version, p: ReflectionSearch.load(openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") }), world, loadReflections(version).reflections) };
  }
  return reflectionPromise.p;
}

/** B's indexes in Node: in-memory node:sqlite, built from the world once per world. */
export const NODE_INDEXES: BIndexes = { clauses: nodeClauseSearch, reflections: (w) => nodeReflectionSearch(w) };

export const PROTO_B = makeB({ id: "proto-b", system: "B", model: B_MODEL }, NODE_INDEXES);
/**
 * Ablation (independent review, finding 6): B with every policy section number removed from its
 * system prompt, plan and tool definitions, so it must find the deciding clause through retrieval. Not the submission.
 */
export const PROTO_B_NOHINTS = makeB({
  id: "proto-b-nohints", system: "B-nohints", model: B_MODEL, prompt_version: `${PROMPT_VERSION}-nohints`, sectionHints: false,
  config: { ablation: "no policy section numbers in prompt, plan or tool definitions" }, budget: { ...BUDGET, max_usd: 1.0 },
}, NODE_INDEXES);

/**
 * B's pipeline with a scripted stand-in for the model (mock-client.ts): used to build
 * and test the loop, verifier, drafts, pages and scorecard without an API key. Its
 * numbers measure the plumbing, never B's quality; it is its own scorecard column.
 */
export const PROTO_B_MOCK = makeB({ id: "proto-b-mock", system: "B-mock", model: "mock-scripted", config: { mock: true } }, NODE_INDEXES);

/**
 * The MeMo experiment (docs/evaluation/memo-experiment.md): B with search_issuer_rules
 * over the checked policy reflections instead of the raw clauses (B-refl), and B and
 * B-refl with retrieval noise: 4 same-query hits from other issuers' policies mixed into
 * every search result (B-noise4, B-refl-noise4). Prompt, plan, verifier, tools and budget
 * are B's; only the retrieval differs. B's default (PROTO_B) is unchanged.
 */
export const MEMO_NOISE = 4;
/** The experiment's per-run cap: B's, with max_usd raised so a 30-deal visible-test run (about $1.9 to $2.3) is never cut short. */
export const MEMO_BUDGET = { ...BUDGET, max_usd: 2.6 };
const memo = (retrieval: RetrievalConfig) => ({ retrieval: retrieval.kind === "reflections" ? "fts5-reflection" : "fts5-clause", ...(retrieval.kind === "reflections" ? { reflections_version: REFLECTIONS_VERSION } : {}), retrieval_noise: retrieval.noise, experiment: "memo" });
export const PROTO_B_REFL = makeB({ id: "proto-b-refl", system: "B-refl", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "reflections", noise: 0 }, config: memo({ kind: "reflections", noise: 0 }) }, NODE_INDEXES);
export const PROTO_B_NOISE = makeB({ id: "proto-b-noise4", system: "B-noise4", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "clauses", noise: MEMO_NOISE }, config: memo({ kind: "clauses", noise: MEMO_NOISE }) }, NODE_INDEXES);
/**
 * Cross-reference following (docs/evaluation/xref-round.md): the Deal Monitor agent with the flag on. Each issuer-rule search
 * (the plan step's and the model's) keeps its keyword hits exactly as they are and appends up to XREF_MAX
 * sections they refer to or whose defined terms they use, as supporting text (xref.ts). Prompt, plan,
 * verifier, tools and budget are the agent's own. The agent's default (PROTO_B) has the flag off.
 */
export const PROTO_B_XREF = makeB({ id: "proto-b-xref", system: "B-xref", model: B_MODEL, retrieval: { kind: "clauses", noise: 0, xref: XREF_MAX }, config: { retrieval_xref: XREF_MAX, experiment: "xref" } }, NODE_INDEXES);
export const PROTO_B_REFL_NOISE = makeB({ id: "proto-b-refl-noise4", system: "B-refl-noise4", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "reflections", noise: MEMO_NOISE }, config: memo({ kind: "reflections", noise: MEMO_NOISE }) }, NODE_INDEXES);
