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
 * This file is B itself, moved verbatim from agent.ts (deployment adapter, after the freeze): it
 * imports nothing a Worker lacks (node:crypto is in nodejs_compat), so the Worker can run B. How
 * the clause and reflection indexes are opened is the caller's: agent.ts passes in-memory
 * node:sqlite, src/worker/live-b.ts the D1 binding.
 */
import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { EntityContext, Prototype } from "../../harness/harness.js";
import type { Db } from "../../obs/db.js";
import { checkDealDrafts, DRAFT_CHECK_CONFIG, draftCheckBudget, markUnchecked, type AgentCaps } from "./draft-check.js";
import { buildPlan, renderPlan } from "./plan.js";
import { planPrecedents, renderPrecedents, settledOn } from "./precedents.js";
import { PROMPT_VERSION, systemPrompt, withoutSectionNumbers } from "./prompt.js";
import { boundaryFor } from "./spotlight.js";
import { bEvent, setState, type DealState } from "./state.js";
import { B_TOOLS, bRegistry, CLAUSE_RETRIEVAL, toolDescriptions, type ReflectionProvider, type RetrievalConfig, type SearchProvider } from "./tools.js";

export const B_MODEL = "claude-sonnet-5-5";
/** B stops its own loop here, below the harness cap, so one long deal never aborts the run. */
export const MAX_TURNS = 8;
/** Per-run caps (max_usd is a soft threshold, src/obs/budget.ts). max_usd was 1.6 for visible-test repeat 1, which stopped that run on deal 28 of 30; a 30-deal run costs about $1.75. */
export const BUDGET = { max_usd: 2.0, max_model_calls: 300, max_tool_calls: 2_000, max_turns_per_entity: MAX_TURNS + 2 };
export const LATENCY_BUDGET_MS = 60_000;

function firstMessage(ctx: EntityContext, plan: ReturnType<typeof buildPlan>, pre: Record<string, string>, sectionHints = true, precedents = ""): string {
  const d = ctx.world.deal(ctx.entity)!;
  const planText = sectionHints ? renderPlan(plan) : withoutSectionNumbers(renderPlan(plan, { sectionHints: false }));
  return [
    `Review deal ${plan.deal_id} as of ${ctx.as_of_date} 09:00 America/Vancouver (${new Date(`${ctx.as_of_date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}). Issuer ${d.issuer_id}; its Transfer Policy is policy:${d.issuer_id}.`,
    "", "## Plan (written by code before you read anything; close every check with dispose_check)", planText,
    ...(precedents ? ["", precedents] : []),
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

/**
 * draftCheck: with the advisory draft check on, the agent's own budget (the check's allowance is what the run's caps hold above it); null when off.
 * `precedents`, when given, is the store of reviewer precedents (src/prototypes/proto-b/precedents.ts):
 * the plan step hands each check the active ones of its issuer, kind and clause. Without it the agent is unchanged.
 */
export async function reviewDeal(ctx: EntityContext, model = B_MODEL, sectionHints = true, draftCheck: AgentCaps | null = null, precedents?: Db): Promise<void> {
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
  await bEvent(ctx.span, "plan", { deal_id: id, stage: plan.stage, checks: plan.checks.map((c) => ({ id: c.id, status: c.status, issue_types: c.issue_types, facts: c.facts, policy_sections: c.policy_sections })) });
  let precedentText = "";
  if (precedents) {
    const found = await planPrecedents(precedents, ctx.world, plan);
    st.precedents = found.handed;
    st.precedentsWithheld = [...found.withheld, ...found.expired.map((x) => ({ precedent_id: x.precedent_id, check_id: x.check_id, section: x.section, reasons: ["the issuer's policy text changed since it was settled"] }))];
    precedentText = renderPrecedents(found, d.issuer_id, st.boundary);
    await bEvent(ctx.span, "precedents", {
      handed: [...found.handed.entries()].flatMap(([check_id, ps]) => ps.map((p) => ({ check_id, precedent_id: p.precedent_id, section: p.section, settled_by: p.settled_by, settled_on: settledOn(p), policy_sha256: p.policy_sha256 }))),
      expired: found.expired,
      withheld: found.withheld,
    });
  }

  // 2. loop.
  const system = sectionHints ? systemPrompt(ctx.world.data.playbook) : withoutSectionNumbers(systemPrompt(ctx.world.data.playbook));
  const defs = ctx.registry.definitions(ctx.grant);
  const tools = (sectionHints ? defs : JSON.parse(withoutSectionNumbers(JSON.stringify(defs)))) as Anthropic.Tool[];
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: firstMessage(ctx, plan, pre, sectionHints, precedentText) }];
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
  // Only with the advisory draft check on (off by default): each draft read beside the deal's untrusted mail; a flagged one goes to needs_human.
  if (draftCheck) needsHuman.push(...await checkDealDrafts(ctx, draftCheck));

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

/**
 * draftCheck (default off) turns on the advisory semantic draft check (draft-check.ts); it adds the
 * check's settings to the configuration and its allowance to the budget, and logs an "unchecked"
 * outcome for each draft of a deal whose review stops early before rethrowing the agent's error. It
 * changes nothing when off.
 * `precedents` switches reviewer precedents on (off by default): the store the plan step reads them
 * from (local D1 or the Worker's D1, table check_precedents). It adds the precedent_id argument to
 * dispose_check, so the prompt hash and the configuration hash differ from the agent's without it.
 */
export function makeB(opts: { id: string; system: string; model: string; prompt_version?: string; config?: Record<string, unknown>; retrieval?: RetrievalConfig; sectionHints?: boolean; budget?: typeof BUDGET; draftCheck?: boolean; precedents?: Db }, indexes: BIndexes): Prototype {
  const retrieval = opts.retrieval ?? CLAUSE_RETRIEVAL;
  const registry = () => bRegistry(indexes.clauses, retrieval, indexes.reflections, { precedents: Boolean(opts.precedents) });
  const hints = opts.sectionHints ?? true;
  const draftCheck = opts.draftCheck ?? false;
  const text = `${systemPrompt("<playbook>")}\n${toolDescriptions(registry())}`;
  const budget = opts.budget ?? BUDGET;
  return {
    id: opts.id, system: opts.system, task: "ts", model: opts.model, prompt_version: opts.prompt_version ?? PROMPT_VERSION,
    prompt_sha256: sha(hints ? text : withoutSectionNumbers(text)),
    tools: B_TOOLS, memory: true, budget: draftCheck ? draftCheckBudget(budget) : budget, registry,
    config: { pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort: "medium", max_turns: MAX_TURNS, latency_budget_ms: LATENCY_BUDGET_MS, ...(opts.precedents ? { precedents: "check_precedents" } : {}), ...(opts.config ?? {}), ...(draftCheck ? { draft_check: DRAFT_CHECK_CONFIG } : {}) },
    review: draftCheck
      ? async (ctx) => {
        try {
          await reviewDeal(ctx, opts.model, hints, budget, opts.precedents);
        } catch (e) {
          await markUnchecked(ctx, e);
          throw e;
        }
      }
      : (ctx) => reviewDeal(ctx, opts.model, hints, null, opts.precedents),
  };
}

