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
 *
 * The ownership route (makeB's ownershipRoute, off by default; proto-b-ownership turns it on): in a
 * world with an ownership registry, the plan step also reads, through get_ownership_records, the
 * registry and list records the ownership graph links to the buyer for the T9 check, with no path or
 * verdict line; after the loop, when the buyer has a graph node, the graph's path detector is
 * compared with the agent's T9 outcome, and a disagreement closes the check as needs_human with
 * both views (src/graph/ownership.ts, docs/evaluation/ownership-route.md).
 *
 * This file is B itself, moved verbatim from agent.ts (deployment adapter, after the freeze): it
 * imports nothing a Worker lacks (node:crypto is in nodejs_compat), so the Worker can run B. How
 * the clause and reflection indexes are opened is the caller's: agent.ts passes in-memory
 * node:sqlite, src/worker/live-b.ts the D1 binding.
 */
import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { EntityContext, Prototype } from "../../harness/harness.js";
import { ownershipGraph, RESTRICTED_RULE, type OwnershipPath } from "../../graph/ownership.js";
import { buildPlan, renderPlan } from "./plan.js";
import { PROMPT_VERSION, systemPrompt, withoutSectionNumbers } from "./prompt.js";
import { boundaryFor } from "./spotlight.js";
import { bEvent, setState, type DealState, type Disposition } from "./state.js";
import { B_TOOLS, bRegistry, CLAUSE_RETRIEVAL, OWNERSHIP_TOOLS, toolDescriptions, type ReflectionProvider, type RetrievalConfig, type SearchProvider } from "./tools.js";

export const B_MODEL = "claude-sonnet-5-5";
/** B stops its own loop here, below the harness cap, so one long deal never aborts the run. */
export const MAX_TURNS = 8;
/** Per-run caps (max_usd is a soft threshold, src/obs/budget.ts). max_usd was 1.6 for visible-test repeat 1, which stopped that run on deal 28 of 30; a 30-deal run costs about $1.75. */
export const BUDGET = { max_usd: 2.0, max_model_calls: 300, max_tool_calls: 2_000, max_turns_per_entity: MAX_TURNS + 2 };
export const LATENCY_BUDGET_MS = 60_000;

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
    ...(pre.ownership ? ["", "## Ownership records (registry and restricted list, read by code in the plan step for check issuer_restrictions)", pre.ownership] : []),
    "", `## Checklist (checklist:${plan.deal_id})`, pre.checklist,
    "", `## Stage events (events:${plan.deal_id})`, pre.events,
    "", "## Documents on file (read_document for the text)", pre.documents,
    "", "## Thread", pre.thread,
  ].join("\n");
}

const T9_CHECK = "issuer_restrictions";

/**
 * The ownership route's plan step: reads the T9 records through the logged tool, for the first message, and adds
 * one fact to the T9 check (FIRM-KYC 3.1 applies, when the world has that rule). Returns the path detector's result, which is logged and never shown to the model; null when
 * the deal has no T9 check or the world has no ownership registry.
 */
async function ownershipPlanStep(ctx: EntityContext, plan: ReturnType<typeof buildPlan>, pre: Record<string, string>): Promise<OwnershipPath | null> {
  const check = plan.checks.find((c) => c.id === T9_CHECK);
  const g = ownershipGraph(ctx.world);
  if (!check || !g) return null;
  const r = await ctx.tool("get_ownership_records", { deal_id: plan.deal_id });
  if (r.is_error) return null;
  pre.ownership = r.content;
  if (ctx.world.sectionText(RESTRICTED_RULE.doc_id, RESTRICTED_RULE.section) !== null) {
    check.facts.push(`the firm's restricted-party rule ${RESTRICTED_RULE.doc_id.replace(/^rule:/, "")} ${RESTRICTED_RULE.section} also applies to the buyer: a breach is T9; cite {"doc_id": "${RESTRICTED_RULE.doc_id}", "section": "${RESTRICTED_RULE.section}"}`);
  }
  return g.query(plan.deal_id);
}

/**
 * The cross-check after the loop. The agent's ownership view is "issue 6.2" / "issue 3.1" when it recorded a T9
 * finding citing section 6.2 of the deal's policy / FIRM-KYC 3.1, else "clear". They disagree when the detector's
 * rule is not among the agent's, or the detector found no path and the agent cited one; then the check closes as
 * needs_human with both views. A check the agent left open or sent to a person, or a buyer with no graph node (the
 * detector has no view), is not compared or overridden.
 */
async function ownershipCheck(ctx: EntityContext, st: DealState, path: OwnershipPath): Promise<void> {
  const d = ctx.world.deal(ctx.entity)!;
  const t9 = st.recorded.filter((r) => r.issue_type === "T9");
  const cited = new Set<"6.2" | "3.1">();
  for (const c of t9.flatMap((r) => r.citations ?? [])) {
    if (c === `policy:${d.issuer_id}#6.2`) cited.add("6.2");
    if (c === `${RESTRICTED_RULE.doc_id}#${RESTRICTED_RULE.section}`) cited.add("3.1");
  }
  const disp = st.dispositions.get(T9_CHECK);
  const agree = !disp || disp.outcome === "needs_human" || path.buyer === null ? null : path.rule ? cited.has(path.rule) : cited.size === 0;
  const name = (r: "6.2" | "3.1") => (r === "6.2" ? `policy:${d.issuer_id} section 6.2` : "FIRM-KYC 3.1");
  let override: Disposition | null = null;
  if (agree === false && disp) {
    const ids = t9.map((r) => r.finding_id).join(", ");
    const agent = cited.size ? `recorded ${ids} (T9) citing ${[...cited].map(name).join(" and ")}` : `closed the check ${disp.outcome}${t9.length ? ` (${ids} cites neither 6.2 nor FIRM-KYC 3.1)` : ""}: ${disp.note}`;
    override = { check_id: T9_CHECK, outcome: "needs_human", note: `Ownership cross-check: the agent ${agent}; the ownership path detector found ${path.path}. They disagree, so a person decides.`, finding_ids: disp.finding_ids };
    st.dispositions.set(T9_CHECK, override);
    await bEvent(ctx.span, "check_disposition", override);
  }
  await bEvent(ctx.span, "ownership_check", {
    check_id: T9_CHECK, agree, overridden: Boolean(override),
    agent: { disposition: disp?.outcome ?? null, cited: [...cited].sort(), finding_ids: t9.map((r) => r.finding_id) },
    detector: { kind: path.kind, rule: path.rule, path: path.path },
  }, override ? "warn" : "info");
}

export async function reviewDeal(ctx: EntityContext, model = B_MODEL, sectionHints = true, ownership = false): Promise<void> {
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
      const m = /^\[(policy:[\w-]+) section ([^\]]+)\]/.exec(block);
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
  const route = ownership ? await ownershipPlanStep(ctx, plan, pre) : null;
  await bEvent(ctx.span, "plan", { deal_id: id, stage: plan.stage, checks: plan.checks.map((c) => ({ id: c.id, status: c.status, issue_types: c.issue_types, facts: c.facts, policy_sections: c.policy_sections })) });
  if (route) {
    const g = ownershipGraph(ctx.world)!;
    await bEvent(ctx.span, "ownership_route", { deal_id: id, buyer_node: route.buyer, units: route.units, detector: { kind: route.kind, rule: route.rule, path: route.path }, links: g.edges.length, links_dropped: g.dropped });
  }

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
  if (route) await ownershipCheck(ctx, st, route);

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

/** Where B's indexes come from: in-memory node:sqlite in Node (agent.ts), the Worker's D1 binding on Cloudflare (src/worker/live-b.ts). */
export interface BIndexes { clauses: SearchProvider; reflections?: ReflectionProvider }

/** ownershipRoute: the ownership route for the T9 check (off by default; see the header and src/graph/ownership.ts). */
export function makeB(opts: { id: string; system: string; model: string; prompt_version?: string; config?: Record<string, unknown>; retrieval?: RetrievalConfig; sectionHints?: boolean; budget?: typeof BUDGET; ownershipRoute?: boolean }, indexes: BIndexes): Prototype {
  const retrieval = opts.retrieval ?? CLAUSE_RETRIEVAL;
  const ownership = opts.ownershipRoute ?? false;
  const registry = () => bRegistry(indexes.clauses, retrieval, indexes.reflections, ownership);
  const hints = opts.sectionHints ?? true;
  const tools = ownership ? [...B_TOOLS, ...OWNERSHIP_TOOLS] : B_TOOLS;
  const text = `${systemPrompt("<playbook>")}\n${toolDescriptions(registry(), tools)}`;
  return {
    id: opts.id, system: opts.system, task: "ts", model: opts.model, prompt_version: opts.prompt_version ?? PROMPT_VERSION,
    prompt_sha256: sha(hints ? text : withoutSectionNumbers(text)),
    tools, memory: true, budget: opts.budget ?? BUDGET, registry,
    config: { pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort: "medium", max_turns: MAX_TURNS, latency_budget_ms: LATENCY_BUDGET_MS, ...(opts.config ?? {}) },
    review: (ctx) => reviewDeal(ctx, opts.model, hints, ownership),
  };
}

