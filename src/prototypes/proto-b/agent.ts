/**
 * Prototype B: the Transaction Services pipeline monitor with issuer-rule retrieval
 * and per-deal memory (research 4.9 column B, landscape 2 and 6).
 *
 * Pattern: ReAct (one tool loop per deal) with a plan written in code and a
 * code-verified, finding-level retry:
 *   1. plan    code reads the deal through the logged tools, runs the detectors and
 *              lists the checks this stage requires (plan.ts); logged as b.plan;
 *   2. loop    Sonnet 5.5 reads, retrieves policy clauses (FTS5), remembers facts,
 *              records findings, proposes drafts and closes each check;
 *   3. verify  record_finding runs the code verifier; one retry with its errors, then
 *              drop (tools.ts); first_pass_valid / rescued_by_retry are logged;
 *   4. close   checks left open get one nudge, then become needs_human; coverage and
 *              needs_human are logged per deal.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { EntityContext, Prototype } from "../../harness/harness.js";
import { openNodeDb } from "../../obs/node-db.js";
import { REPO_ROOT } from "../../world/load-node.js";
import type { World } from "../../world/world.js";
import { ClauseSearch } from "./clause-search.js";
import { buildPlan, renderPlan } from "./plan.js";
import { PROMPT_VERSION, systemPrompt, withoutSectionNumbers } from "./prompt.js";
import { boundaryFor } from "./spotlight.js";
import { bEvent, setState, type DealState } from "./state.js";
import { loadReflections, REFLECTIONS_VERSION, ReflectionSearch } from "./reflections.js";
import { B_TOOLS, bRegistry, CLAUSE_RETRIEVAL, toolDescriptions, type RetrievalConfig } from "./tools.js";

export const B_MODEL = "claude-sonnet-5-5";
/** B stops its own loop here, below the harness cap, so one long deal never aborts the run. */
export const MAX_TURNS = 8;
/** Per-run hard caps. max_usd was 1.6 for visible-test repeat 1, which stopped that run on deal 28 of 30; a 30-deal run costs about $1.75. */
export const BUDGET = { max_usd: 2.0, max_model_calls: 300, max_tool_calls: 2_000, max_turns_per_entity: MAX_TURNS + 2 };
export const LATENCY_BUDGET_MS = 60_000;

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

function firstMessage(ctx: EntityContext, plan: ReturnType<typeof buildPlan>, pre: Record<string, string>, sectionHints = true): string {
  const d = ctx.world.deal(ctx.entity)!;
  const planText = sectionHints ? renderPlan(plan) : withoutSectionNumbers(renderPlan(plan, { sectionHints: false }));
  return [
    `Review deal ${plan.deal_id} as of ${ctx.as_of_date} 09:00 America/Vancouver (${new Date(`${ctx.as_of_date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}). Issuer ${d.issuer_id}; its Transfer Policy is policy:${d.issuer_id}.`,
    "", "## Plan (written by code before you read anything; close every check with dispose_check)", planText,
    ...(pre.reflections ? ["", `## Retrieved policy reflections (checked question-and-answer summaries of policy:${d.issuer_id}, FTS5 in the plan step; each names its source sections, whose text follows)`, pre.reflections] : []),
    ...(pre.clauses ? ["", `## Retrieved policy clauses (policy:${d.issuer_id}, FTS5 in the plan step; search_issuer_rules for more)`, pre.clauses] : []),
    "", "## Deal record (deal:" + plan.deal_id + ")", pre.deal,
    "", `## Seller (party:${d.seller_id})`, pre.seller, "", `## Buyer (party:${d.buyer_id})`, pre.buyer,
    "", `## Checklist (checklist:${plan.deal_id})`, pre.checklist,
    "", `## Stage events (events:${plan.deal_id})`, pre.events,
    "", "## Documents on file (read_document for the text)", pre.documents,
    "", "## Thread", pre.thread,
  ].join("\n");
}

export async function reviewDeal(ctx: EntityContext, model = B_MODEL, sectionHints = true): Promise<void> {
  const id = ctx.entity.replace(/^deal:/, "");
  // 1. plan: pre-fetch through the logged, permissioned tools, then the detectors.
  const plan = buildPlan(ctx.world, ctx.entity, ctx.as_of_date);
  const st: DealState = { plan, boundary: await boundaryFor(ctx.span.run.run_id, ctx.entity), attempts: new Map(), recorded: [], dispositions: new Map(), drafts: [], draftFor: new Map() };
  setState(ctx.span, st);
  const d = ctx.world.deal(id)!;
  const pre: Record<string, string> = {};
  const read = async (k: string, name: string, args: Record<string, unknown>) => { pre[k] = (await ctx.tool(name, args)).content; };
  await read("deal", "get_deal", { deal_id: id });
  await read("seller", "get_party", { party_id: d.seller_id });
  await read("buyer", "get_party", { party_id: d.buyer_id });
  await read("checklist", "get_checklist", { deal_id: id });
  await read("events", "get_events", { deal_id: id });
  await read("documents", "list_documents", { deal_id: id });
  await read("thread", "read_thread", { deal_id: id });
  // Retrieval in the plan step: one FTS5 query per policy check, run by code through the logged tool.
  // Each section's text is shown once, under "Retrieved policy clauses".
  // Clauses are keyed by section for the deal's issuer and by "doc#section" for any other
  // issuer's clause (only the retrieval-noise setting returns those), so noise never
  // overwrites the issuer's own section. Reflection blocks (B-reflections) are kept apart.
  const clauses = new Map<string, string>();
  const reflections = new Map<string, string>();
  const own = `policy:${d.issuer_id}`;
  for (const c of plan.checks) {
    if (!c.policy_query) continue;
    const out = (await ctx.tool("search_issuer_rules", { issuer_id: d.issuer_id, query: c.policy_query, limit: Math.max(3, c.policy_sections.length) })).content;
    c.retrieved = [];
    for (const block of out.split("\n\n")) {
      const refl = /^\[reflection ([\w-]+);/.exec(block)?.[1];
      if (refl) {
        (c.retrieved_reflections ??= []).push(refl);
        reflections.set(refl, block);
        continue;
      }
      const m = /^\[(policy:[\w-]+) section ([\w.]+)\]/.exec(block);
      if (!m) continue;
      const [, doc, sec] = m;
      c.retrieved.push(doc === own ? sec : `${doc} ${sec}`);
      clauses.set(doc === own ? sec : `${doc}#${sec}`, block);
    }
  }
  const byKey = ([a]: [string, string], [b]: [string, string]) => a.localeCompare(b, "en", { numeric: true });
  if (reflections.size) pre.reflections = [...reflections.entries()].sort(byKey).map(([, t]) => t).join("\n\n");
  pre.clauses = [...clauses.entries()].sort(byKey).map(([, t]) => t).join("\n\n")
    + (clauses.size ? `\n\nCite a section as {"doc_id": "policy:${d.issuer_id}", "section": "<section>", "quote": "<a verbatim sentence of at least 20 characters from that section>"}.` : "");
  await bEvent(ctx.span, "plan", { deal_id: id, stage: plan.stage, checks: plan.checks.map((c) => ({ id: c.id, status: c.status, issue_types: c.issue_types, facts: c.facts, policy_sections: c.policy_sections })) });

  // 2. loop.
  const system = sectionHints ? systemPrompt(ctx.world.data.playbook) : withoutSectionNumbers(systemPrompt(ctx.world.data.playbook));
  const defs = ctx.registry.definitions(ctx.grant);
  const tools = (sectionHints ? defs : JSON.parse(withoutSectionNumbers(JSON.stringify(defs)))) as Anthropic.Tool[];
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: firstMessage(ctx, plan, pre, sectionHints) }];
  const needsHuman: string[] = [];
  let turns = 0;
  let nudged = false;
  let stop: string | null = null;
  while (turns < MAX_TURNS) {
    turns++;
    const msg = await ctx.model({
      // The system block is its own cache breakpoint (tools + system are identical for every deal);
      // top-level cache_control caches the growing conversation turn by turn.
      model, max_tokens: 16_000, system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }], tools, messages,
      cache_control: { type: "ephemeral" }, output_config: { effort: "medium" },
    } as Anthropic.MessageCreateParamsNonStreaming);
    messages.push({ role: "assistant", content: msg.content as Anthropic.ContentBlockParam[] });
    stop = msg.stop_reason ?? null;
    if (stop === "tool_use") {
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const b of msg.content) {
        if (b.type !== "tool_use") continue;
        const r = await ctx.tool(b.name, (b.input ?? {}) as Record<string, unknown>, b.id);
        results.push({ type: "tool_result", tool_use_id: b.id, content: r.content, is_error: r.is_error });
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    if (stop === "refusal") { needsHuman.push("the model declined to review this deal (refusal)"); break; }
    if (stop === "max_tokens") { needsHuman.push("the model's reply was cut off (max_tokens)"); break; }
    const open = plan.checks.filter((c) => !st.dispositions.has(c.id)).map((c) => c.id);
    if (open.length && !nudged && turns < MAX_TURNS) {
      nudged = true;
      messages.push({ role: "user", content: `These checks have no disposition yet: ${open.join(", ")}. Close each one with dispose_check.` });
      continue;
    }
    break;
  }
  if (turns >= MAX_TURNS && stop === "tool_use") needsHuman.push(`stopped at the ${MAX_TURNS}-turn limit`);

  // 4. close: coverage record and needs_human.
  const open = plan.checks.filter((c) => !st.dispositions.has(c.id)).map((c) => c.id);
  if (open.length) needsHuman.push(`checks without a disposition: ${open.join(", ")}`);
  const humanChecks = [...st.dispositions.values()].filter((x) => x.outcome === "needs_human");
  for (const h of humanChecks) needsHuman.push(`${h.check_id}: ${h.note}`);
  await bEvent(ctx.span, "coverage", {
    checks: plan.checks.length, dispositioned: plan.checks.length - open.length, open, turns, nudged, stop_reason: stop,
    findings: st.recorded.length, rescued_by_retry: st.recorded.filter((r) => r.rescued_by_retry).length, drafts: st.drafts.length,
  });
  if (needsHuman.length) await bEvent(ctx.span, "needs_human", { reasons: needsHuman, checks: [...humanChecks.map((h) => h.check_id), ...open] }, "warn");
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function makeB(opts: { id: string; system: string; model: string; prompt_version?: string; config?: Record<string, unknown>; retrieval?: RetrievalConfig; sectionHints?: boolean; budget?: typeof BUDGET }): Prototype {
  const retrieval = opts.retrieval ?? CLAUSE_RETRIEVAL;
  const registry = () => bRegistry(nodeClauseSearch, retrieval, (w) => nodeReflectionSearch(w));
  const hints = opts.sectionHints ?? true;
  const text = `${systemPrompt("<playbook>")}\n${toolDescriptions(registry())}`;
  return {
    id: opts.id, system: opts.system, task: "ts", model: opts.model, prompt_version: opts.prompt_version ?? PROMPT_VERSION,
    prompt_sha256: sha(hints ? text : withoutSectionNumbers(text)),
    tools: B_TOOLS, memory: true, budget: opts.budget ?? BUDGET, registry,
    config: { pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort: "medium", max_turns: MAX_TURNS, latency_budget_ms: LATENCY_BUDGET_MS, ...(opts.config ?? {}) },
    review: (ctx) => reviewDeal(ctx, opts.model, hints),
  };
}

export const PROTO_B = makeB({ id: "proto-b", system: "B", model: B_MODEL });
/**
 * Ablation (independent review, finding 6): B with every policy section number removed from its
 * system prompt, plan and tool definitions, so it must find the deciding clause through retrieval. Not the submission.
 */
export const PROTO_B_NOHINTS = makeB({
  id: "proto-b-nohints", system: "B-nohints", model: B_MODEL, prompt_version: `${PROMPT_VERSION}-nohints`, sectionHints: false,
  config: { ablation: "no policy section numbers in prompt, plan or tool definitions" }, budget: { ...BUDGET, max_usd: 1.0 },
});

/**
 * B's pipeline with a scripted stand-in for the model (mock-client.ts): used to build
 * and test the loop, verifier, drafts, pages and scorecard without an API key. Its
 * numbers measure the plumbing, never B's quality; it is its own scorecard column.
 */
export const PROTO_B_MOCK = makeB({ id: "proto-b-mock", system: "B-mock", model: "mock-scripted", config: { mock: true } });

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
export const PROTO_B_REFL = makeB({ id: "proto-b-refl", system: "B-refl", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "reflections", noise: 0 }, config: memo({ kind: "reflections", noise: 0 }) });
export const PROTO_B_NOISE = makeB({ id: "proto-b-noise4", system: "B-noise4", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "clauses", noise: MEMO_NOISE }, config: memo({ kind: "clauses", noise: MEMO_NOISE }) });
export const PROTO_B_REFL_NOISE = makeB({ id: "proto-b-refl-noise4", system: "B-refl-noise4", model: B_MODEL, budget: MEMO_BUDGET, retrieval: { kind: "reflections", noise: MEMO_NOISE }, config: memo({ kind: "reflections", noise: MEMO_NOISE }) });
