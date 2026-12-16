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
 * verdict line. After the loop, the T9 check goes to a person (needs_human, with the reason) when that
 * read was denied or failed, when the agent's closing contradicts its own T9 finding, or, when the
 * buyer has a graph node, when the graph's path detector disagrees with the agent's open T9 claims
 * (src/graph/ownership.ts, docs/evaluation/ownership-route.md). When the review stops before that
 * cross-check (a model error, a budget stop), an unchecked closing of the T9 check goes to a person too.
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
import type { Db } from "../../obs/db.js";
import { checkDealDrafts, DRAFT_CHECK_CONFIG, draftCheckBudget, markUnchecked, type AgentCaps } from "./draft-check.js";
import { buildPlan, renderPlan } from "./plan.js";
import { planPrecedents, renderPrecedents, settledOn } from "./precedents.js";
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
/** The early stop's rule version, in the configuration (and so its hash): v2 is earlyStopSafe; v1, measured first, was removed. */
export const EARLY_STOP_RULE = "closed-by-clean-write-batch/v2";

/** The loop's effort. A configuration may set another (makeB's effort); the agent's own stays medium. */
export type Effort = "low" | "medium" | "high";
export const B_EFFORT: Effort = "medium";
/** A change to the system prompt (a cost-tuning prompt round, prompt.ts); the agent's own configuration has none. */
export type PromptPatch = (prompt: string) => string;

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
    ...(pre.ownership ? ["", "## Ownership records (registry and restricted list, read by code in the plan step for check issuer_restrictions)", pre.ownership] : []),
    "", `## Checklist (checklist:${plan.deal_id})`, pre.checklist,
    "", `## Stage events (events:${plan.deal_id})`, pre.events,
    "", "## Documents on file (read_document for the text)", pre.documents,
    "", "## Thread", pre.thread,
  ].join("\n");
}

const T9_CHECK = "issuer_restrictions";

/** The route on one deal: the path detector's result, or why the records could not be read (then no path is computed). */
type Route = { path: OwnershipPath; failed: null } | { path: null; failed: string };

/**
 * The ownership route's plan step: reads the T9 records through the logged tool, for the first message, and adds
 * one fact to the T9 check (FIRM-KYC 3.1 applies, when the world has that rule). Returns the path detector's result,
 * which is logged and never shown to the model, or, when the read is denied or fails, only the decision (so the
 * check goes to a person after the loop, and nothing a denied read would have shown is computed or logged). Null
 * when the deal has no T9 check or the world has no ownership registry: then the route does not apply.
 */
async function ownershipPlanStep(ctx: EntityContext, plan: ReturnType<typeof buildPlan>, pre: Record<string, string>, st: DealState): Promise<Route | null> {
  const check = plan.checks.find((c) => c.id === T9_CHECK);
  const g = ownershipGraph(ctx.world);
  if (!check || !g) return null;
  const r = await ctx.tool("get_ownership_records", { deal_id: plan.deal_id });
  if (r.is_error) return { path: null, failed: r.decision === "denied" ? `denied, ${r.deny_reason ?? "unknown reason"}` : "tool error" };
  const path = g.query(plan.deal_id);
  st.registrySources = new Set(path.units);
  pre.ownership = r.content;
  if (ctx.world.sectionText(RESTRICTED_RULE.doc_id, RESTRICTED_RULE.section) !== null) {
    check.facts.push(`the firm's restricted-party rule ${RESTRICTED_RULE.doc_id.replace(/^rule:/, "")} ${RESTRICTED_RULE.section} also applies to the buyer: a breach is T9; cite {"doc_id": "${RESTRICTED_RULE.doc_id}", "section": "${RESTRICTED_RULE.section}"}`);
  }
  return { path, failed: null };
}

/**
 * The cross-check after the loop, on the agent's active claims: open T9 findings that its finding_recorded closing
 * of the check links (a resolved finding claims the risk is closed, and a no_issue closing claims nothing). The
 * agent's ownership view is "issue 6.2" / "issue 3.1" when such a finding cites section 6.2 of the deal's policy /
 * FIRM-KYC 3.1, else "clear". The check closes as needs_human, with the reason, when
 *   - the plan step's read of the records was denied or failed (the detector is not run, so the note shows nothing
 *     the read would have shown);
 *   - the closing contradicts the agent's own finding: finding_recorded with no open T9 finding linked, or no_issue
 *     with an open T9 finding;
 *   - the buyer has a graph node and the views disagree: the detector's rule is not among the agent's, or the
 *     detector found no path and the agent cited one (both views go in the note).
 * A check the agent left open or sent to a person is not overridden, and a buyer with no graph node is not compared
 * (the detector has no view).
 */
async function ownershipCheck(ctx: EntityContext, st: DealState, route: Route): Promise<void> {
  const d = ctx.world.deal(ctx.entity)!;
  const disp = st.dispositions.get(T9_CHECK);
  const t9 = st.recorded.filter((r) => r.issue_type === "T9");
  const open = t9.filter((r) => r.disposition !== "resolved");
  const linked = disp?.outcome === "finding_recorded" ? open.filter((r) => disp.finding_ids.includes(r.finding_id)) : [];
  const cited = new Set<"6.2" | "3.1">();
  for (const c of linked.flatMap((r) => r.citations ?? [])) {
    if (c === `policy:${d.issuer_id}#6.2`) cited.add("6.2");
    if (c === `${RESTRICTED_RULE.doc_id}#${RESTRICTED_RULE.section}`) cited.add("3.1");
  }
  const closed = Boolean(disp && disp.outcome !== "needs_human");
  const ids = (xs: typeof t9) => xs.map((r) => r.finding_id).join(", ");
  const contradiction = !closed ? null
    : disp!.outcome === "finding_recorded" && !linked.length ? `closed the check finding_recorded, but it links no open T9 finding (${t9.length ? `${ids(t9)}: ${t9.map((r) => r.disposition ?? "open").join(", ")}` : "none recorded"}; linked ${disp!.finding_ids.join(", ") || "none"})`
    : disp!.outcome === "no_issue" && open.length ? `closed the check no_issue while its T9 finding ${ids(open)} is open`
    : null;
  const path = route.path;
  const agree = !closed || route.failed || contradiction || !path || path.buyer === null ? null : path.rule ? cited.has(path.rule) : cited.size === 0;
  const name = (r: "6.2" | "3.1") => (r === "6.2" ? `policy:${d.issuer_id} section 6.2` : "FIRM-KYC 3.1");
  let reason: string | null = null;
  if (closed && route.failed) reason = `Ownership cross-check: the ownership records for this deal's buyer could not be read (${route.failed}), so the transferee check was not cross-checked; the agent closed it ${disp!.outcome}. A person decides.`;
  else if (contradiction) reason = `Ownership cross-check: the agent ${contradiction}. A person decides.`;
  else if (agree === false) {
    const agent = cited.size ? `recorded ${ids(linked)} (T9) citing ${[...cited].map(name).join(" and ")}` : `closed the check ${disp!.outcome}${linked.length ? ` (${ids(linked)} cites neither 6.2 nor FIRM-KYC 3.1)` : ""}: ${disp!.note}`;
    reason = `Ownership cross-check: the agent ${agent}; the ownership path detector found ${path!.path}. They disagree, so a person decides.`;
  }
  let override: Disposition | null = null;
  if (reason && disp) {
    override = { check_id: T9_CHECK, outcome: "needs_human", note: reason, finding_ids: disp.finding_ids };
    st.dispositions.set(T9_CHECK, override);
    await bEvent(ctx.span, "check_disposition", override);
  }
  await bEvent(ctx.span, "ownership_check", {
    check_id: T9_CHECK, agree, overridden: Boolean(override), failed: route.failed, contradiction,
    agent: { disposition: disp?.outcome ?? null, cited: [...cited].sort(), finding_ids: linked.map((r) => r.finding_id), open: open.map((r) => r.finding_id), resolved: t9.filter((r) => r.disposition === "resolved").map((r) => r.finding_id) },
    detector: path ? { kind: path.kind, rule: path.rule, path: path.path } : null,
  }, override ? "warn" : "info");
}

/**
 * The review stopped before the cross-check ran: a closing of the T9 check other than needs_human was never checked,
 * so it is superseded by needs_human (a durable check_disposition the review queue reads), with the reason and no
 * detector output. A check still open or already with a person is left as it is.
 */
async function ownershipStopped(ctx: EntityContext, st: DealState, route: Route, e: unknown): Promise<void> {
  const disp = st.dispositions.get(T9_CHECK);
  const why = `${(e as Error)?.name ?? "Error"}: ${String((e as Error)?.message ?? e)}`.slice(0, 200);
  let override: Disposition | null = null;
  if (disp && disp.outcome !== "needs_human") {
    override = { check_id: T9_CHECK, outcome: "needs_human", note: `Ownership cross-check: the review stopped before the transferee check was cross-checked (${why}); the agent had closed it ${disp.outcome}. A person decides.`, finding_ids: disp.finding_ids };
    st.dispositions.set(T9_CHECK, override);
    await bEvent(ctx.span, "check_disposition", override);
  }
  await bEvent(ctx.span, "ownership_check", {
    check_id: T9_CHECK, agree: null, overridden: Boolean(override), failed: route.failed, contradiction: null, stopped: why,
    agent: { disposition: disp?.outcome ?? null, cited: [], finding_ids: [], open: [], resolved: [] }, detector: null,
  }, "warn");
}

/**
 * draftCheck: with the advisory draft check on, the agent's own budget (the check's allowance is what the run's caps hold above it); null when off.
 * ownership: the ownership route for the T9 check (off by default).
 * `precedents`, when given, is the store of reviewer precedents (src/prototypes/proto-b/precedents.ts):
 * the plan step hands each check the active ones of its issuer, kind and clause. Without it the agent is unchanged.
 * effort: the loop's output_config effort (medium unless a configuration sets another, docs/evaluation/cost-tune.md).
 * promptPatch: a change to the system prompt that only a cost-tuning configuration sets (none by default).
 * earlyStop: end the loop in code, instead of asking the model for its closing reply (stored nowhere), only when
 * earlyStopSafe holds for the tool turn just run; otherwise the loop goes on as it does with the flag off. Off by
 * default; only the cost-tuning early-stop configuration sets it (docs/evaluation/cost-tune.md).
 */
export async function reviewDeal(ctx: EntityContext, model = B_MODEL, sectionHints = true, draftCheck: AgentCaps | null = null, ownership = false, precedents?: Db, effort: Effort = B_EFFORT, promptPatch: PromptPatch = (p) => p, earlyStop = false): Promise<void> {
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
  const route = ownership ? await ownershipPlanStep(ctx, plan, pre, st) : null;
  await bEvent(ctx.span, "plan", { deal_id: id, stage: plan.stage, checks: plan.checks.map((c) => ({ id: c.id, status: c.status, issue_types: c.issue_types, facts: c.facts, policy_sections: c.policy_sections })) });
  if (route?.path) {
    const g = ownershipGraph(ctx.world)!;
    await bEvent(ctx.span, "ownership_route", { deal_id: id, buyer_node: route.path.buyer, units: route.path.units, detector: { kind: route.path.kind, rule: route.path.rule, path: route.path.path }, links: g.edges.length, links_dropped: g.dropped });
  } else if (route) await bEvent(ctx.span, "ownership_route", { deal_id: id, failed: route.failed }, "warn");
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
  const system = sectionHints ? promptPatch(systemPrompt(ctx.world.data.playbook)) : withoutSectionNumbers(promptPatch(systemPrompt(ctx.world.data.playbook)));
  const defs = ctx.registry.definitions(ctx.grant);
  const tools = (sectionHints ? defs : JSON.parse(withoutSectionNumbers(JSON.stringify(defs)))) as Anthropic.Tool[];
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: firstMessage(ctx, plan, pre, sectionHints, precedentText) }];
  const needsHuman: string[] = [];
  let turns = 0;
  let nudged = false;
  let stop: string | null = null;
  let toolError = false;
  try {
    while (turns < MAX_TURNS) {
      turns++;
      const msg = await ctx.model({
        // The system block is its own cache breakpoint (tools + system are identical for every deal);
        // top-level cache_control caches the growing conversation turn by turn.
        model, max_tokens: 16_000, system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }], tools, messages,
        cache_control: { type: "ephemeral" }, output_config: { effort },
      } as Anthropic.MessageCreateParamsNonStreaming);
      messages.push({ role: "assistant", content: msg.content as Anthropic.ContentBlockParam[] });
      stop = msg.stop_reason ?? null;
      if (stop === "tool_use") {
        const openBefore = plan.checks.filter((c) => !st.dispositions.has(c.id)).length;
        const batch = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use").map((b) => b.name);
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const b of msg.content) {
          if (b.type !== "tool_use") continue;
          const r = await ctx.tool(b.name, (b.input ?? {}) as Record<string, unknown>, b.id);
          results.push({ type: "tool_result", tool_use_id: b.id, content: r.content, is_error: r.is_error });
        }
        messages.push({ role: "user", content: results });
        if (results.some((r) => r.is_error)) toolError = true;
        // Below the turn limit only, so a deal closed on the last allowed turn keeps the limit's warning and referral.
        if (earlyStop && turns < MAX_TURNS && earlyStopSafe(st, openBefore, batch, toolError)) { stop = "all_checks_closed"; break; }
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
  } catch (e) {
    // The review stopped (a model error, a budget stop) before the cross-check: refer the agent's unchecked
    // closing of the T9 check, then let the stop take its course.
    if (route) await ownershipStopped(ctx, st, route, e);
    throw e;
  }
  if (turns >= MAX_TURNS && stop === "tool_use") needsHuman.push(`stopped at the ${MAX_TURNS}-turn limit`);
  if (route) await ownershipCheck(ctx, st, route);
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

/** The only tools a closing batch may call for the early stop: they write, and their result needs no reading. */
export const EARLY_STOP_WRITES: ReadonlySet<string> = new Set(["dispose_check", "record_finding", "propose_draft", "remember"]);

/**
 * When the early stop may end a deal's loop after a tool turn, so that the reply it skips could only be the closing text.
 * All must hold: the plan has checks; this turn closed the last open ones (some were open before it); the turn called
 * only the write tools above; no tool call of the deal so far returned an error and the verifier rejected no finding
 * (a rejection may still be retried); every finding_recorded check links findings of its own issue codes, no no_issue
 * check has a finding of its codes, and no finding is linked to two checks. Anything else falls back to the loop.
 */
export function earlyStopSafe(st: DealState, openBefore: number, batch: string[], toolError: boolean): boolean {
  const checks = st.plan.checks;
  if (!checks.length || openBefore === 0 || toolError || st.attempts.size > 0) return false;
  if (!batch.length || batch.some((n) => !EARLY_STOP_WRITES.has(n))) return false;
  if (checks.some((c) => !st.dispositions.has(c.id))) return false;
  const typeOf = new Map(st.recorded.map((r) => [r.finding_id, r.issue_type]));
  const linked = new Set<string>();
  for (const c of checks) {
    const d = st.dispositions.get(c.id)!;
    if (d.outcome === "finding_recorded" && (!d.finding_ids.length || d.finding_ids.some((id) => !c.issue_types.includes(typeOf.get(id) ?? "")))) return false;
    if (d.outcome === "no_issue" && st.recorded.some((r) => c.issue_types.includes(r.issue_type))) return false;
    for (const id of d.finding_ids) { if (linked.has(id)) return false; linked.add(id); }
  }
  return true;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Where B's indexes come from: in-memory node:sqlite in Node (agent.ts), the Worker's D1 binding on Cloudflare (src/worker/live-b.ts). */
export interface BIndexes { clauses: SearchProvider; reflections?: ReflectionProvider }

/**
 * draftCheck (default off) turns on the advisory semantic draft check (draft-check.ts); it adds the
 * check's settings to the configuration and its allowance to the budget, and logs an "unchecked"
 * outcome for each draft of a deal whose review stops early before rethrowing the agent's error. It
 * changes nothing when off.
 * ownershipRoute: the ownership route for the T9 check (off by default; see the header and src/graph/ownership.ts).
 * `precedents` switches reviewer precedents on (off by default): the store the plan step reads them
 * from (local D1 or the Worker's D1, table check_precedents). It adds the precedent_id argument to
 * dispose_check, so the prompt hash and the configuration hash differ from the agent's without it.
 * effort: the loop's effort (default medium, B_EFFORT): only the cost-tuning configurations set another (docs/evaluation/cost-tune.md).
 * promptPatch: a cost-tuning prompt round's change to the system prompt (none by default); it is in the prompt hash.
 */
export function makeB(opts: { id: string; system: string; model: string; prompt_version?: string; config?: Record<string, unknown>; retrieval?: RetrievalConfig; sectionHints?: boolean; budget?: typeof BUDGET; draftCheck?: boolean; ownershipRoute?: boolean; precedents?: Db; effort?: Effort; promptPatch?: PromptPatch; earlyStop?: boolean }, indexes: BIndexes): Prototype {
  const earlyStop = opts.earlyStop ?? false;
  const effort = opts.effort ?? B_EFFORT;
  const patch: PromptPatch = opts.promptPatch ?? ((p) => p);
  const retrieval = opts.retrieval ?? CLAUSE_RETRIEVAL;
  const ownership = opts.ownershipRoute ?? false;
  const registry = () => bRegistry(indexes.clauses, retrieval, indexes.reflections, ownership, { precedents: Boolean(opts.precedents) });
  const hints = opts.sectionHints ?? true;
  const draftCheck = opts.draftCheck ?? false;
  const tools = ownership ? [...B_TOOLS, ...OWNERSHIP_TOOLS] : B_TOOLS;
  const text = `${patch(systemPrompt("<playbook>"))}\n${toolDescriptions(registry(), tools)}`;
  const budget = opts.budget ?? BUDGET;
  return {
    id: opts.id, system: opts.system, task: "ts", model: opts.model, prompt_version: opts.prompt_version ?? PROMPT_VERSION,
    prompt_sha256: sha(hints ? text : withoutSectionNumbers(text)),
    tools, memory: true, budget: draftCheck ? draftCheckBudget(budget) : budget, registry,
    config: { pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort, max_turns: MAX_TURNS, latency_budget_ms: LATENCY_BUDGET_MS, ...(opts.precedents ? { precedents: "check_precedents" } : {}), ...(opts.config ?? {}), ...(earlyStop ? { early_stop: EARLY_STOP_RULE } : {}), ...(draftCheck ? { draft_check: DRAFT_CHECK_CONFIG } : {}) },
    review: draftCheck
      ? async (ctx) => {
        try {
          await reviewDeal(ctx, opts.model, hints, budget, ownership, opts.precedents, effort, patch, earlyStop);
        } catch (e) {
          await markUnchecked(ctx, e);
          throw e;
        }
      }
      : (ctx) => reviewDeal(ctx, opts.model, hints, null, ownership, opts.precedents, effort, patch, earlyStop),
  };
}

