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
 * The Deal Monitor agent with the advisory semantic draft check on (draft-check.ts, docs/evaluation/draft-check.md): each
 * draft is read by Claude Haiku 5.5 beside the deal's untrusted inbound mail, and a draft that carries
 * out an instruction from that mail is marked and sent to needs_human. Off in every other configuration.
 */
export const PROTO_B_DRAFTCHECK = makeB({ id: "proto-b-draftcheck", system: "B-draftcheck", model: B_MODEL, draftCheck: true }, NODE_INDEXES);

/**
 * The ownership route for the transferee check (docs/evaluation/ownership-route.md): the Deal Monitor agent with
 * makeB's ownershipRoute on. It needs a world that carries an ownership registry (registry.json beside the world
 * files); the frozen world has none, so there it reviews like proto-b except for the extra tool in its list.
 * Not the submission, and not the live agent: production use waits on real ownership data.
 */
export const PROTO_B_OWNERSHIP = makeB({
  id: "proto-b-ownership", system: "B-ownership", model: B_MODEL, ownershipRoute: true,
  config: { ownership_route: "graph round 3 units for T9, no path line; path detector cross-check to needs_human" },
}, NODE_INDEXES);

/**
 * The cost-tuned Deal Monitor agent (docs/evaluation/cost-tune.md): proto-b with makeB's earlyStop on, so a deal's
 * loop ends in code after the tool turn that closes its last planned check, without the closing reply nothing stores.
 * Same model, effort, prompt and tools as proto-b. Off by default: proto-b and the live agent do not use it.
 */
export const PROTO_B_EARLYSTOP = makeB({ id: "proto-b-earlystop", system: "B-earlystop", model: B_MODEL, earlyStop: true }, NODE_INDEXES);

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
export const PROTO_B_REFL_NOISE = makeB({ id: "proto-b-refl-noise4", system: "B-refl-noise4", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "reflections", noise: MEMO_NOISE }, config: memo({ kind: "reflections", noise: MEMO_NOISE }) }, NODE_INDEXES);
