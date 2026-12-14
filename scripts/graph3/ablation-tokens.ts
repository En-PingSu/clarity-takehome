/**
 * The ablation's token rule and its retrieval-only results ($0; docs/evaluation/ownership-ablation-prereg.md).
 *
 * For each test case and each smoke case, and for each reference arm (graph, graph-llm): T is the
 * input tokens of the reference arm's decision call, counted by the provider's free token-counting
 * endpoint with the call's model, system prompt, tool and message; for a test case it is checked
 * against the archived call's input_tokens (eval/graph/round3/ledger.jsonl). k is the smallest number
 * of round 3's BM25 units for which the BM25 call's count reaches T. Counting calls are not model
 * calls and cost nothing; their number is recorded. Writes $ABL_DIR/tokmatch.json and refuses to
 * overwrite it.
 *
 *   ABL_DIR=/path/outside/repo CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/ablation-tokens.ts
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { B_MODEL } from "../../src/prototypes/proto-b/agent.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import { SMOKE_CASES, bm25Available, bm25Context, smallestK, tokKey, type TokMatch } from "./ablation.js";
import { DECISION_TOOL, SYSTEM, userMessage } from "./decide.js";
import type { Case, Fixture } from "./fixture.js";
import { groupsMet, renderContext, Retrievers, Sources, type Context, type Edge } from "./lib.js";

export const FIXTURE_SHA256 = "fecae73dc78d6fb8803c5551495b0791c08006f715141438166fe96b1f63dc7e";
export const LLM_EDGES_SHA256 = "b020dca1fb7457fc16face5ae50263867a7fffc3a1b817cb75eb59495f6e51b4";
export const R3_RECORDS = join(REPO_ROOT, "eval", "graph", "round3");

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** Loads the round's fixture and Haiku edges from dir, refusing any file that is not round 3's. */
export function loadRound(dir: string): { fx: Fixture; llm: Edge[] } {
  for (const [f, want] of [["fixture.json", FIXTURE_SHA256], ["llm-edges.json", LLM_EDGES_SHA256]] as const) {
    const got = sha(join(dir, f));
    if (got !== want) throw new Error(`${join(dir, f)} has sha256 ${got}, not round 3's ${want}`);
  }
  return { fx: JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture, llm: (JSON.parse(readFileSync(join(dir, "llm-edges.json"), "utf8")) as { edges: Edge[] }).edges };
}

/** Archived input tokens of round 3's test decision calls, by case and arm (first call of each pair). */
export function archivedInputTokens(): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of readFileSync(join(R3_RECORDS, "ledger.jsonl"), "utf8").split("\n").filter(Boolean)) {
    const x = JSON.parse(l) as { step?: string; split?: string; case_id?: string; arm?: string; usage?: { input_tokens?: number } };
    if (x.step !== "decide" || !x.case_id || !x.arm) continue;
    const k = tokKey(x.case_id, x.arm);
    if (!m.has(k) && typeof x.usage?.input_tokens === "number") m.set(k, x.usage.input_tokens);
  }
  return m;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.env.ABL_DIR!;
  const out = join(dir, "tokmatch.json");
  if (existsSync(out)) { console.error(`${out} exists; the token match is written once`); process.exit(2); }
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
  const { fx, llm } = loadRound(dir);
  const src = new Sources(fx);
  const R = await Retrievers.create(src, llm);
  const archived = archivedInputTokens();
  // Counting is free; the SDK's retries cover rate limits.
  const client = new Anthropic({ apiKey, maxRetries: 6 });
  let countCalls = 0;
  const count = async (c: Case, ctx: Context) => {
    countCalls++;
    const r = await client.messages.countTokens({ model: B_MODEL, system: SYSTEM, tools: [DECISION_TOOL] as Anthropic.Tool[], messages: [{ role: "user", content: userMessage(src, c, ctx) }] });
    return r.input_tokens;
  };
  const cases = fx.cases.filter((c) => c.split === "test" || SMOKE_CASES.includes(c.case_id));
  const matches: TokMatch[] = [];
  const cells: Record<string, unknown>[] = [];
  for (const c of cases) {
    const row: Record<string, unknown> = { case_id: c.case_id, kind: c.kind, split: c.split, truth: c.truth };
    for (const ref of ["graph", "graph-llm"] as const) {
      const refCtx = await R.context(c, ref);
      const target = await count(c, refCtx);
      const arch = c.split === "test" ? archived.get(tokKey(c.case_id, ref)) ?? null : null;
      const available = bm25Available(R, c);
      const s = await smallestK(target, refCtx.added.length, available, async (k) => count(c, await bm25Context(R, c, k)));
      const ctx = await bm25Context(R, c, s.k);
      matches.push({ case_id: c.case_id, split: c.split, ref, target, archived_target: arch, k: s.k, tokens: s.tokens, units: ctx.units, shortfall: s.shortfall, available, counts: s.counts });
      const arm = ref === "graph" ? "bm25-tok" : "bm25-tok-llm";
      row[ref] = { tokens: target, added: refCtx.added.length, chars: renderContext(src, refCtx).length, chars_noline: renderContext(src, { ...refCtx, facts: [] }).length };
      row[arm] = {
        k: s.k, tokens: s.tokens, over_target: s.tokens - target, chars: renderContext(src, ctx).length,
        complete: c.truth === "issue" ? groupsMet(c.gold_groups, ctx.units) : null,
        clearing: c.truth === "clean" && c.clearing_groups.length ? groupsMet(c.clearing_groups, ctx.units) : null,
      };
      console.log(`${c.case_id} ${c.kind} ${ref}: T=${target}${arch !== null ? ` (archived ${arch})` : ""} -> ${arm} k=${s.k} (${s.tokens} tokens${s.shortfall ? ", SHORTFALL" : ""}); counts ${countCalls}`);
    }
    cells.push(row);
  }
  // Summary on the test half, as round 3's retrieval-only table.
  const test = cells.filter((r) => r.split === "test");
  const pos = test.filter((r) => r.truth === "issue");
  const dec = test.filter((r) => r.truth === "clean" && fx.cases.find((c) => c.case_id === r.case_id)!.clearing_groups.length);
  type Cell = { k: number; tokens: number; over_target: number; chars: number; complete: boolean | null; clearing: boolean | null };
  type RefCell = { tokens: number; added: number; chars: number; chars_noline: number };
  const mean = (a: number[]) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(2));
  const summary: Record<string, unknown> = {};
  for (const [ref, arm] of [["graph", "bm25-tok"], ["graph-llm", "bm25-tok-llm"]] as const) {
    const cell = (r: Record<string, unknown>) => r[arm] as Cell;
    const rc = (r: Record<string, unknown>) => r[ref] as RefCell;
    const ms = matches.filter((m) => m.split === "test" && m.ref === ref);
    summary[arm] = {
      matched_to: ref,
      complete: `${pos.filter((r) => cell(r).complete).length} of ${pos.length}`,
      clearing_present: `${dec.filter((r) => cell(r).clearing).length} of ${dec.length}`,
      by_kind: Object.fromEntries([...new Set(test.map((r) => r.kind as string))].map((k) => { const kr = test.filter((r) => r.kind === k); return [k, kr[0].truth === "issue" ? `${kr.filter((r) => cell(r).complete).length}/${kr.length}` : kr.some((r) => cell(r).clearing !== null) ? `clear-ev ${kr.filter((r) => cell(r).clearing).length}/${kr.length}` : "-"]; })),
      mean_added: mean(test.map((r) => cell(r).k)), ref_mean_added: mean(test.map((r) => rc(r).added)),
      mean_tokens: mean(test.map((r) => cell(r).tokens)), ref_mean_tokens: mean(test.map((r) => rc(r).tokens)),
      mean_over_target: mean(test.map((r) => cell(r).over_target)), max_over_target: Math.max(...test.map((r) => cell(r).over_target)),
      mean_chars: Math.round(mean(test.map((r) => cell(r).chars))), ref_mean_chars: Math.round(mean(test.map((r) => rc(r).chars))), ref_noline_mean_chars: Math.round(mean(test.map((r) => rc(r).chars_noline))),
      shortfalls: ms.filter((m) => m.shortfall).map((m) => m.case_id),
      target_vs_archived: { equal: ms.filter((m) => m.archived_target === m.target).length, differ: ms.filter((m) => m.archived_target !== null && m.archived_target !== m.target).map((m) => `${m.case_id} ${m.target} vs ${m.archived_target}`), missing: ms.filter((m) => m.archived_target === null).length },
    };
  }
  const record = { schema: "clarity-graph-r3-ablation-tokmatch/v1", model: B_MODEL, count_calls: countCalls, rule: "k = the smallest k >= 0 for which the BM25 call's input tokens (counted) reach the reference call's; ties and order as round 3's bm25", summary, matches, cells };
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(JSON.stringify({ count_calls: countCalls, summary }, null, 1));
}
