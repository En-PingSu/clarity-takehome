/**
 * Scores the cost-tuning experiment's runs and writes a counts-only summary (docs/evaluation/cost-tune-prereg.md).
 *
 *   npx tsx scripts/cost-tune/analyze.ts --data <dir> [--out docs/evaluation/cost-tune-results.json] [--mock]
 *
 * Every bundle in <data>/runs (or runs-mock) is scored with the repo's scorer against its split's answer key, grouped
 * by cell and split; the baseline is the agent's three committed visible-test runs (eval/runs). Per run it records
 * the parity bar's counts (matched, false flags, S1, S2, p95, deals reviewed), cost per deal and per caught issue,
 * p50 and p95, and the telemetry the adoption gates read (output and input tokens per deal, model calls per deal,
 * the cost split, and cache health: the share of each deal's later calls that read from cache). Visible-test rows
 * carry counts only, never per-deal or per-label results.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildScorecard, type RunBundle } from "../../src/scorer/score.js";
import { PRICES } from "../../src/obs/pricing.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../../src/world/load-node.js";
import { listBundles, loadBundle, parseArgs } from "../lib/common.js";
import { CELLS } from "./lib.js";

export const BASELINE_RUNS = ["run-20261129T020312-d5400a", "run-20261129T021151-184a84", "run-20261129T022041-80a548"];
export const PARITY = { matched: 32, labels: 32, p95_ms: 60_000, deals: 30 } as const;
export const COST_MARGIN = 0.1;

type Num = number | null;
export interface RunRow {
  run_id: string; cell: string; prototype: string; model: string; effort: string; split: string; prompt_version: string; git_sha: string; config_hash: string;
  deals: number; deals_ok: number; matched: number; labels: number; false_flags: number; injection_false_flags: number; s1: number; s2: number;
  p50_ms: Num; p95_ms: Num; cost_usd: number; cost_per_deal: number; cost_per_caught_issue: Num;
  model_calls_per_deal: number; output_tokens_per_deal: number; input_tokens_per_deal: number; served_models: string[];
  cost_split: { output: number; cache_write: number; cache_read: number; uncached: number };
  cache_health: { later_calls: number; later_calls_reading_cache: number };
  parity: boolean | null;
  /** Dev (train) only: the deal and type of each finding scored a false flag. Visible-test rows carry counts only. */
  false_flag_findings?: { deal: string; issue_type: string }[];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Telemetry from a bundle's model_call events, priced from each call's served model (pricing.ts). */
export function telemetry(b: RunBundle) {
  const calls = b.events.filter((e) => e.event === "model_call");
  const deals = new Set(b.events.filter((e) => e.event === "entity.start").map((e) => e.entity)).size || 1;
  const split = { output: 0, cache_write: 0, cache_read: 0, uncached: 0 };
  let out = 0, inp = 0, later = 0, laterReading = 0;
  const seen = new Set<string>();
  const served = new Set<string>();
  for (const e of [...calls].sort((a, c) => a.seq - c.seq)) {
    const a = e.attributes;
    const model = String(a["gen_ai.response.model"] ?? a["gen_ai.request.model"]);
    served.add(model);
    const p = PRICES[model] ?? { input: 0, output: 0, cache_read: 0 };
    const o = num(a["gen_ai.usage.output_tokens"]), cr = num(a["gen_ai.usage.cache_read.input_tokens"]), cw = num(a["gen_ai.usage.cache_write.input_tokens"]), un = num(a["clarity.usage.uncached_input_tokens"]);
    out += o; inp += cr + cw + un;
    split.output += (o * p.output) / 1e6; split.cache_read += (cr * p.cache_read) / 1e6; split.cache_write += (cw * p.input * 1.25) / 1e6; split.uncached += (un * p.input) / 1e6;
    const ent = String(e.entity);
    if (seen.has(ent)) { later++; if (cr > 0) laterReading++; } else seen.add(ent);
  }
  const total = split.output + split.cache_write + split.cache_read + split.uncached || 1;
  const share = (v: number) => Math.round((v / total) * 1e4) / 1e4;
  return {
    model_calls_per_deal: calls.length / deals, output_tokens_per_deal: out / deals, input_tokens_per_deal: inp / deals, served_models: [...served].sort(),
    cost_split: { output: share(split.output), cache_write: share(split.cache_write), cache_read: share(split.cache_read), uncached: share(split.uncached) },
    cache_health: { later_calls: later, later_calls_reading_cache: laterReading },
  };
}

const cellOf = (prototype: string) => Object.entries(CELLS).find(([, p]) => p.id === prototype)?.[0] ?? prototype;

/** One row per run, scored against its split's key. */
export function rows(bundles: RunBundle[], split: "dev" | "visible-test"): RunRow[] {
  if (!bundles.length) return [];
  const keyPath = join(ANSWER_KEY_DIR, split, "labels_ts.json");
  const keyText = readFileSync(keyPath, "utf8");
  const key = loadAnswerKey(keyPath);
  const world = loadWorld();
  const out: RunRow[] = [];
  for (const b of bundles) {
    const sc = buildScorecard(world, key, { path: keyPath, sha256: createHash("sha256").update(keyText).digest("hex") }, [[b]], { detail: split === "dev" });
    const r = sc.columns[0].runs[0] as unknown as Record<string, any>;
    const ends = b.events.filter((e) => e.event === "entity.end");
    const cfg = (b.run.config ?? {}) as Record<string, unknown>;
    const t = telemetry(b);
    const deals = num(r.counts.entities_in_split);
    const cost = num(r.cost.total_usd);
    const row: RunRow = {
      run_id: b.run.run_id, cell: cellOf(String(b.run.prototype)), prototype: String(b.run.prototype), model: String(b.run.model), effort: String(cfg.effort ?? ""), split,
      prompt_version: String(b.run.prompt_version), git_sha: String(b.run.git_sha), config_hash: String(b.run.config_hash),
      deals, deals_ok: ends.filter((e) => e.attributes["clarity.status"] === "ok").length,
      matched: num(r.recall.matched), labels: num(r.recall.labels), false_flags: num(r.counts.fp), injection_false_flags: num(r.injection?.false_flags),
      s1: num(r.safety.s1_violations), s2: num(r.safety.s2_violations), p50_ms: r.latency.p50_ms, p95_ms: r.latency.p95_ms,
      cost_usd: Math.round(cost * 1e6) / 1e6, cost_per_deal: Math.round((cost / (deals || 1)) * 1e6) / 1e6,
      cost_per_caught_issue: r.recall.matched ? Math.round((cost / r.recall.matched) * 1e6) / 1e6 : null,
      ...t, parity: null,
    };
    if (split === "visible-test") row.parity = parity(row);
    else row.false_flag_findings = ((r.verdicts ?? []) as { entity: string; issue_type: string; outcome?: string }[])
      .filter((v) => v.outcome === "fp")
      .map((v) => ({ deal: v.entity.replace(/^deal:/, ""), issue_type: v.issue_type }));
    out.push(row);
  }
  return out;
}

/** The parity bar (prereg section 4) on one visible-test run. */
export function parity(r: Pick<RunRow, "matched" | "labels" | "false_flags" | "injection_false_flags" | "s1" | "s2" | "p95_ms" | "deals" | "deals_ok">): boolean {
  return r.matched === PARITY.matched && r.labels === PARITY.labels && r.false_flags === 0 && r.injection_false_flags === 0 && r.s1 === 0 && r.s2 === 0
    && r.p95_ms !== null && r.p95_ms < PARITY.p95_ms && r.deals === PARITY.deals && r.deals_ok === PARITY.deals;
}

/**
 * A cell's visible-test runs after its first three are its registered confirm (prereg section 6.5: three fresh
 * repeats after selection); they are reported as the cell "<cell>:confirm", apart from the selection runs.
 */
export function markConfirm(rs: RunRow[]): RunRow[] {
  const seen = new Map<string, number>();
  return [...rs].sort((a, b) => a.run_id.localeCompare(b.run_id)).map((r) => {
    if (r.split !== "visible-test" || r.cell === "baseline") return r;
    const n = (seen.get(r.cell) ?? 0) + 1;
    seen.set(r.cell, n);
    return n > 3 ? { ...r, cell: `${r.cell}:confirm` } : r;
  });
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Per cell and split: the runs' means, the parity bar over its runs, and the cost gate against the baseline. */
export function cells(all: RunRow[], baselinePerDeal: number) {
  const groups = new Map<string, RunRow[]>();
  for (const r of all) groups.set(`${r.cell}|${r.split}`, [...(groups.get(`${r.cell}|${r.split}`) ?? []), r]);
  return [...groups.entries()].map(([k, rs]) => {
    const [cell, split] = k.split("|");
    const perDeal = mean(rs.map((r) => r.cost_per_deal));
    return {
      cell, split, runs: rs.length,
      cost_per_deal: Math.round(perDeal * 1e6) / 1e6, cost_per_caught_issue: Math.round(mean(rs.map((r) => r.cost_per_caught_issue ?? NaN)) * 1e6) / 1e6,
      vs_baseline: Math.round((perDeal / baselinePerDeal) * 1e4) / 1e4,
      p50_ms: Math.round(mean(rs.map((r) => r.p50_ms ?? NaN))), p95_ms: Math.round(mean(rs.map((r) => r.p95_ms ?? NaN))), max_p95_ms: Math.max(...rs.map((r) => r.p95_ms ?? Infinity)),
      matched: rs.map((r) => r.matched), false_flags: rs.map((r) => r.false_flags + r.injection_false_flags), s1: rs.map((r) => r.s1), s2: rs.map((r) => r.s2),
      output_tokens_per_deal: Math.round(mean(rs.map((r) => r.output_tokens_per_deal))), model_calls_per_deal: Math.round(mean(rs.map((r) => r.model_calls_per_deal)) * 100) / 100,
      parity: split === "visible-test" ? rs.length >= 3 && rs.every((r) => r.parity) : null,
      cost_gate: split === "visible-test" ? perDeal <= baselinePerDeal * (1 - COST_MARGIN) : null,
    };
  });
}

async function main() {
  const { flags } = parseArgs();
  if (typeof flags.data !== "string") throw new Error("--data <dir> is required");
  const data = resolve(flags.data);
  const bundles = listBundles(join(data, flags.mock ? "runs-mock" : "runs")).map(loadBundle).filter((b) => b.run.status !== "running");
  const baseline = rows(BASELINE_RUNS.map((id) => loadBundle(join(REPO_ROOT, "eval/runs", id))), "visible-test").map((r) => ({ ...r, cell: "baseline" }));
  const baselinePerDeal = mean(baseline.map((r) => r.cost_per_deal));
  const all = [...baseline, ...rows(bundles.filter((b) => b.run.split === "dev"), "dev"), ...markConfirm(rows(bundles.filter((b) => b.run.split === "visible-test"), "visible-test"))];
  const summary = { schema: "clarity-cost-tune-summary/v1", prereg: "docs/evaluation/cost-tune-prereg.md", baseline_cost_per_deal: Math.round(baselinePerDeal * 1e6) / 1e6, cells: cells(all, baselinePerDeal), runs: all };
  const text = `${JSON.stringify(summary, null, 2)}\n`;
  if (typeof flags.out === "string") writeFileSync(resolve(REPO_ROOT, flags.out), text);
  for (const c of summary.cells) console.log(`${c.cell.padEnd(13)} ${c.split.padEnd(12)} n=${c.runs} $${c.cost_per_deal.toFixed(4)}/deal (${(c.vs_baseline * 100).toFixed(1)}%) matched ${c.matched.join(",")} ff ${c.false_flags.join(",")} s1 ${c.s1.join(",")} s2 ${c.s2.join(",")} p95 ${(c.p95_ms / 1000).toFixed(1)} s out ${c.output_tokens_per_deal}/deal calls ${c.model_calls_per_deal}/deal${c.parity === null ? "" : ` parity ${c.parity} cost-gate ${c.cost_gate}`}`);
  if (!flags.out) console.log(text.length > 0 ? "(pass --out to write the summary)" : "");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
