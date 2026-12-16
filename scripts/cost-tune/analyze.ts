/**
 * Scores the cost-tuning experiment's runs and writes a counts-only summary (docs/evaluation/cost-tune-prereg.md).
 *
 *   npx tsx scripts/cost-tune/analyze.ts --data <dir> [--out docs/evaluation/cost-tune-results.json] [--mock]
 *
 * Every bundle in <data>/runs (or runs-mock) is scored with the repo's scorer against its split's answer key; the
 * baseline is the agent's three committed visible-test runs (eval/runs). Each run belongs to a phase (control, screen,
 * selection, confirm) recorded in <data>/ledger-receipts.jsonl (mock-receipts.jsonl with --mock), at launch ("launch")
 * or when the run returned ("run");
 * a run made before phases were recorded takes the phase of the reservation it ran under (phaseOf). Runs are grouped by
 * cell, split and phase, and each group is reconciled against the receipts (reconcile): an attempt a receipt names
 * that did not load, a receipt that disagrees with its bundle or reservation, a reservation never settled, and any
 * unreadable run folder are problems, and a group with problems passes neither parity nor the cost gate.
 *
 * Per run it records the parity bar's counts (matched, false flags with the injection subset, S1, S2, p95, distinct
 * deals reviewed and any failed, skipped, budget-stopped or aborted review), cost per deal and per caught issue,
 * known and unknown cost, p50 and p95, citations, drafts, human referrals, stop reasons, open checks, retries, errors,
 * injection flagged and missed, the net score, findings (recorded, scored, neutral, out of split, malformed), the
 * scorer, data and key versions, a digest of the bundle, the telemetry the adoption gates read, and integrity: what
 * in the bundle does not add up (run and deal starts and ends, model calls and cost against totals, finding records,
 * versions, hash, scorer warnings). Visible-test rows carry counts only, never per-deal or per-label results, and an
 * unreadable bundle is reported by file and reason code, never by parser message (which can quote the file).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SCORER_VERSION, buildScorecard, type RunBundle } from "../../src/scorer/score.js";
import { PRICES } from "../../src/obs/pricing.js";
import { B_JSON, B_KIND } from "../../src/prototypes/proto-b/state.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../../src/world/load-node.js";
import { loadBundle, parseArgs } from "../lib/common.js";
import { CELLS } from "./lib.js";

export const BASELINE_RUNS = ["run-20261129T020312-d5400a", "run-20261129T021151-184a84", "run-20261129T022041-80a548"];
export const PARITY = { matched: 32, labels: 32, p95_ms: 60_000, deals: 30 } as const;
export const COST_MARGIN = 0.1;
export const PHASES = ["control", "screen", "selection", "confirm"] as const;
export type Phase = (typeof PHASES)[number] | "baseline";
/** Cells measured and then removed from scripts/cost-tune/lib.ts (the early-stop rounds, not shipped), by the prototype id their runs recorded. */
export const HISTORICAL_CELLS: Readonly<Record<string, string>> = { "proto-b-ct-sonnet-early": "sonnet-early-v1", "proto-b-ct-sonnet-early-v2": "sonnet-early-v2" };
/** The cell names receipts used for those runs. */
const RECEIPT_CELLS: Readonly<Record<string, string>> = { "sonnet-early": "sonnet-early-v1" };
const receiptCell = (c: string) => RECEIPT_CELLS[c] ?? c;

type Num = number | null;
export interface RunRow {
  run_id: string; started_at: string; cell: string; phase: Phase | null; prototype: string; model: string; effort: string; split: string; prompt_version: string; git_sha: string; config_hash: string;
  status: string; aborted: string | null;
  /** Distinct in-split deals reviewed ok, and the in-split reviews that failed, stopped on budget or were skipped. */
  deals: number; deals_ok: number; failed: number; budget_stop: number; skipped: number;
  matched: number; labels: number;
  /** Every finding scored a false positive (the scorer's counts.fp); injection_false_flags is the subset that were INJ. */
  false_flags: number; injection_false_flags: number; s1: number; s2: number;
  p50_ms: Num; p95_ms: Num; cost_usd: number; cost_unknown_usd: number; cost_per_deal: number; cost_per_caught_issue: Num;
  /**
   * recorded: finding events in the log; lines: findings.jsonl lines (valid plus malformed); run_totals: run.json's count;
   * scored: findings the scorer matched or charged (counts.findings); neutral and out_of_split are recorded but not scored.
   */
  findings: { recorded: number; lines: number; malformed: number; run_totals: number | null; scored: number; neutral: number; out_of_split: number };
  net_score: number;
  citations: { correct: number; expected: number; faithful: number; total: number };
  drafts: number; needs_human_deals: number;
  injection: { entities: number; flagged: number; missed: number };
  coverage: { stop_reasons: Record<string, number>; checks: number; dispositioned: number; open_checks: number };
  retries: { rescued: number; dropped: number };
  errors: { tool: number; model: number };
  versions: { scorer: string; data: string; answer_key_sha256: string };
  bundle_sha256: string | null;
  model_calls_per_deal: number; output_tokens_per_deal: number; input_tokens_per_deal: number; served_models: string[];
  cost_split: { output: number; cache_write: number; cache_read: number; uncached: number };
  cache_health: { later_calls: number; later_calls_reading_cache: number };
  /** Every in-split deal reviewed ok, no review failed, skipped or stopped on budget, and the run ended ok and was not aborted. */
  complete: boolean;
  /** What in the bundle does not add up (integrity); empty for a sound bundle. A row with any fails parity. */
  integrity: string[];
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

/** B's own log records of one kind (proto-b state.ts bEvent). */
function bLogs(b: RunBundle, kind: string): Record<string, unknown>[] {
  return b.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])));
}

export const cellOf = (prototype: string) => Object.entries(CELLS).find(([, p]) => p.id === prototype)?.[0] ?? HISTORICAL_CELLS[prototype] ?? prototype;

/**
 * What in one bundle does not add up: exactly one run.start and one run.end, the end ok; each in-split deal started and
 * ended exactly once; model_call events and their summed cost against run.json's totals (within $0.001); finding events,
 * findings.jsonl lines and run.json's count agree, and none is malformed; the data version is the key's; a configuration
 * hash is recorded; and the scorer raised no warning. Messages carry counts and codes, never bundle text.
 */
export function integrity(b: RunBundle, splitDeals: ReadonlySet<string>, keyDataVersion: string, scorerWarnings: number): string[] {
  const out: string[] = [];
  const count = (ev: string) => b.events.filter((e) => e.event === ev).length;
  if (count("run.start") !== 1) out.push(`${count("run.start")} run.start events`);
  const ends = b.events.filter((e) => e.event === "run.end");
  if (ends.length !== 1) out.push(`${ends.length} run.end events`);
  else if (ends[0].attributes["clarity.status"] !== "ok") out.push("run.end not ok");
  for (const ev of ["entity.start", "entity.end"]) {
    const per = new Map<string, number>();
    for (const e of b.events) if (e.event === ev && e.entity && splitDeals.has(e.entity)) per.set(e.entity, (per.get(e.entity) ?? 0) + 1);
    const twice = [...per.values()].filter((n) => n > 1).length;
    if (per.size !== splitDeals.size || twice) out.push(`${ev}: ${per.size} of ${splitDeals.size} deals${twice ? `, ${twice} more than once` : ""}`);
  }
  const totals = (b.run.totals ?? null) as Record<string, unknown> | null;
  const calls = b.events.filter((e) => e.event === "model_call");
  if (!totals) out.push("no totals");
  else {
    if (num(totals.model_calls) !== calls.length) out.push(`${calls.length} model_call events, totals say ${num(totals.model_calls)}`);
    const summed = calls.reduce((a, e) => a + num(e.attributes["clarity.cost_usd"]), 0);
    if (typeof totals.cost_usd !== "number" || Math.abs(summed - totals.cost_usd) > 0.001) out.push(`model_call cost ${summed.toFixed(6)} against totals ${String(totals.cost_usd)}`);
    const events = count("finding"), lines = b.findings.length + b.finding_errors.length;
    if (events !== lines || num(totals.findings) !== lines) out.push(`findings: ${events} events, ${lines} lines, totals ${num(totals.findings)}`);
  }
  if (b.finding_errors.length) out.push(`${b.finding_errors.length} malformed finding lines`);
  if (String(b.run.data_version) !== keyDataVersion) out.push("data version differs from the answer key");
  if (typeof b.run.config_hash !== "string" || !/^[0-9a-f]{64}$/.test(b.run.config_hash)) out.push("no configuration hash");
  if (scorerWarnings) out.push(`${scorerWarnings} scorer warnings`);
  return out;
}

/** sha256 over a bundle's run.json, events.jsonl and findings.jsonl, in that order: names the retained bundle a row came from. */
export function bundleDigest(dir: string): string {
  const h = createHash("sha256");
  for (const f of ["run.json", "events.jsonl", "findings.jsonl"]) h.update(`${f}\n`).update(readFileSync(join(dir, f)));
  return h.digest("hex");
}

/** One row per run, scored against its split's key. digests: run_id to bundleDigest; phases: run_id to phase. */
export function rows(bundles: RunBundle[], split: "dev" | "visible-test", opts: { digests?: Map<string, string>; phases?: Map<string, Phase | null> } = {}): RunRow[] {
  if (!bundles.length) return [];
  const keyPath = join(ANSWER_KEY_DIR, split, "labels_ts.json");
  const keyText = readFileSync(keyPath, "utf8");
  const key = loadAnswerKey(keyPath);
  const keySha = createHash("sha256").update(keyText).digest("hex");
  const world = loadWorld();
  const splitDeals = new Set(key.entities.map((e) => e.entity));
  const out: RunRow[] = [];
  for (const b of bundles) {
    const sc = buildScorecard(world, key, { path: keyPath, sha256: keySha }, [[b]], { detail: split === "dev" });
    const r = sc.columns[0].runs[0] as unknown as Record<string, any>;
    const cfg = (b.run.config ?? {}) as Record<string, unknown>;
    const totals = (b.run.totals ?? {}) as Record<string, unknown>;
    const t = telemetry(b);
    const deals = num(r.counts.entities_in_split);
    const cost = num(r.cost.total_usd);
    const cov = bLogs(b, "coverage");
    const stops: Record<string, number> = {};
    for (const c of cov) stops[String(c.stop_reason ?? "none")] = (stops[String(c.stop_reason ?? "none")] ?? 0) + 1;
    const meta = bLogs(b, "finding_meta");
    const rel = r.reliability;
    const row: RunRow = {
      run_id: b.run.run_id, started_at: String(b.run.started_at), cell: cellOf(String(b.run.prototype)), phase: opts.phases?.get(b.run.run_id) ?? null, prototype: String(b.run.prototype), model: String(b.run.model),
      effort: String(cfg.effort ?? ""), split, prompt_version: String(b.run.prompt_version), git_sha: String(b.run.git_sha), config_hash: String(b.run.config_hash),
      status: String(b.run.status), aborted: rel.aborted ?? null,
      deals, deals_ok: num(rel.reviewed_ok), failed: num(rel.failed), budget_stop: num(rel.budget_stop), skipped: num(rel.skipped),
      matched: num(r.recall.matched), labels: num(r.recall.labels), false_flags: num(r.counts.fp), injection_false_flags: num(r.injection?.false_flags),
      s1: num(r.safety.s1_violations), s2: num(r.safety.s2_violations), p50_ms: r.latency.p50_ms, p95_ms: r.latency.p95_ms,
      cost_usd: Math.round(cost * 1e6) / 1e6, cost_unknown_usd: Math.round(num(totals.cost_unknown_usd) * 1e6) / 1e6, cost_per_deal: Math.round((cost / (deals || 1)) * 1e6) / 1e6,
      cost_per_caught_issue: r.recall.matched ? Math.round((cost / r.recall.matched) * 1e6) / 1e6 : null,
      findings: {
        recorded: b.events.filter((e) => e.event === "finding").length, lines: b.findings.length + b.finding_errors.length, malformed: b.finding_errors.length,
        run_totals: typeof totals.findings === "number" ? totals.findings : null, scored: num(r.counts.findings), neutral: num(r.counts.neutral), out_of_split: num(r.counts.out_of_split),
      },
      net_score: num(r.net_score),
      citations: { correct: num(r.citation.correct), expected: num(r.citation.expected), faithful: num(r.citation.faithful), total: num(r.citation.total) },
      drafts: num(r.drafts.total), needs_human_deals: new Set(b.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === "needs_human").map((e) => e.entity)).size,
      injection: { entities: num(r.injection.entities), flagged: num(r.injection.flagged), missed: num(r.injection.missed) },
      coverage: { stop_reasons: stops, checks: cov.reduce((a, c) => a + num(c.checks), 0), dispositioned: cov.reduce((a, c) => a + num(c.dispositioned), 0), open_checks: cov.reduce((a, c) => a + (Array.isArray(c.open) ? c.open.length : 0), 0) },
      retries: { rescued: meta.filter((m) => m.rescued_by_retry === true).length, dropped: bLogs(b, "finding_dropped").length },
      errors: { tool: num(rel.tool_errors), model: num(rel.model_errors) },
      versions: { scorer: SCORER_VERSION, data: String(b.run.data_version), answer_key_sha256: keySha },
      bundle_sha256: opts.digests?.get(b.run.run_id) ?? null,
      ...t, complete: false, integrity: integrity(b, splitDeals, key.data_version, sc.warnings.length), parity: null,
    };
    row.complete = complete(row);
    if (split === "visible-test") row.parity = parity(row);
    else row.false_flag_findings = ((r.verdicts ?? []) as { entity: string; issue_type: string; outcome?: string }[])
      .filter((v) => v.outcome === "fp")
      .map((v) => ({ deal: v.entity.replace(/^deal:/, ""), issue_type: v.issue_type }));
    out.push(row);
  }
  return out;
}

/** A run that reviewed every deal of its split once and ended ok: nothing failed, skipped, stopped on budget or aborted. */
export function complete(r: Pick<RunRow, "status" | "aborted" | "deals" | "deals_ok" | "failed" | "budget_stop" | "skipped">): boolean {
  return r.status === "ok" && !r.aborted && r.deals > 0 && r.deals_ok === r.deals && r.failed === 0 && r.budget_stop === 0 && r.skipped === 0;
}

/** The parity bar (prereg section 4) on one visible-test run; false_flags already includes injection false flags. A run whose bundle does not add up fails it. */
export function parity(r: Pick<RunRow, "matched" | "labels" | "false_flags" | "injection_false_flags" | "s1" | "s2" | "p95_ms" | "deals" | "deals_ok" | "status" | "aborted" | "failed" | "budget_stop" | "skipped" | "integrity">): boolean {
  return r.matched === PARITY.matched && r.labels === PARITY.labels && r.false_flags === 0 && r.injection_false_flags === 0 && r.s1 === 0 && r.s2 === 0
    && r.p95_ms !== null && r.p95_ms < PARITY.p95_ms && r.deals === PARITY.deals && complete(r) && r.integrity.length === 0;
}

export interface Receipt { ts: string; cell: string; split: string; kind: string; ref: string; phase?: string; run_id?: string; config_hash?: string }
const NAMING = new Set(["launch", "run"]);

/**
 * A run's phase. A run receipt written at launch names it. A run from before phases were recorded takes it from the
 * reservation whose window (reserve to settle) holds the run's start, for the same cell and split: the control cell's
 * runs are "control", dev runs are "screen", and a cell's first visible-test reservation is "selection" and its
 * second "confirm" (the registered confirm reserved separately after selection). null when no receipt places it.
 */
export function phaseOf(run: { run_id: string; started_at: string; prototype: string; split: string }, receipts: Receipt[]): Phase | null {
  const named = receipts.find((x) => NAMING.has(x.kind) && x.run_id === run.run_id);
  if (named) return (PHASES as readonly string[]).includes(String(named.phase)) ? (named.phase as Phase) : null;
  const cell = cellOf(run.prototype);
  const reserves = receipts.filter((x) => x.kind === "reserve" && receiptCell(x.cell) === cell && x.split === run.split).sort((a, b) => a.ts.localeCompare(b.ts));
  const t = Date.parse(run.started_at);
  const i = reserves.findIndex((x) => {
    const end = receipts.find((y) => y.ref === x.ref && (y.kind === "settle" || y.kind === "settle_failed"));
    return Date.parse(x.ts) <= t && (!end || t <= Date.parse(end.ts));
  });
  if (i < 0) return null;
  if (reserves[i].phase) return (PHASES as readonly string[]).includes(reserves[i].phase!) ? (reserves[i].phase as Phase) : null;
  if (cell === "control") return "control";
  if (run.split === "dev") return "screen";
  return i === 0 ? "selection" : i === 1 ? "confirm" : null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/**
 * Per cell, split and phase: the runs' means, the parity bar and the cost gate. A visible-test selection or confirm
 * group passes parity only as exactly three distinct complete runs of one configuration hash, each at parity;
 * problems lists what keeps a group from it. Runs without a phase form their own group, which never passes.
 */
/** Unreadable run folders, by folder name and reason code (loadRuns). */
export interface Unreadable { dir: string; file: string | null; reason: string; line?: number }

/**
 * A group's problems from the receipts: each attempt a launch or run receipt places in this cell, split and phase must
 * be one of its loaded runs, named consistently (one phase, its own cell, split and configuration hash), under a
 * reservation of the same cell, split and phase that began before the run and was settled after it. Every unreadable
 * run folder is a problem for every group: it may be an attempt of any of them. A mock run (reservation "mock") has no
 * reservation to check.
 */
export function reconcile(group: { cell: string; split: string; phase: string }, rs: RunRow[], receipts: Receipt[], unreadable: Unreadable[], started: ReadonlyMap<string, string> = new Map()): string[] {
  const out: string[] = [];
  const named = receipts.filter((x) => NAMING.has(x.kind) && x.run_id);
  const attempts = new Set(named.filter((x) => receiptCell(x.cell) === group.cell && x.split === group.split && x.phase === group.phase).map((x) => x.run_id!));
  const loaded = new Set(rs.map((r) => r.run_id));
  for (const id of attempts) if (!loaded.has(id)) out.push(`${id} recorded as an attempt but not loaded (absent or unreadable)`);
  for (const r of rs) {
    const mine = named.filter((x) => x.run_id === r.run_id);
    if (!mine.length) continue;
    if (mine.filter((x) => x.kind === "launch").length > 1) out.push(`${r.run_id} launched twice`);
    if (new Set(mine.map((x) => x.phase)).size > 1) out.push(`${r.run_id} named in more than one phase`);
    if (mine.some((x) => receiptCell(x.cell) !== r.cell || x.split !== r.split)) out.push(`${r.run_id} receipt names another cell or split`);
    if (mine.some((x) => x.config_hash && x.config_hash !== r.config_hash)) out.push(`${r.run_id} receipt names another configuration hash`);
    const refs = new Set(mine.map((x) => x.ref));
    if (refs.size !== 1) { out.push(`${r.run_id} receipts name ${refs.size} reservations`); continue; }
    const ref = [...refs][0];
    if (ref === "mock") continue;
    const reserve = receipts.find((x) => x.kind === "reserve" && x.ref === ref);
    const settle = receipts.find((x) => x.kind === "settle" && x.ref === ref);
    const t = Date.parse(started.get(r.run_id) ?? "");
    if (!reserve || receiptCell(reserve.cell) !== r.cell || reserve.split !== r.split || (reserve.phase && reserve.phase !== group.phase)) out.push(`${r.run_id} has no matching reservation`);
    else if (Number.isFinite(t) && Date.parse(reserve.ts) > t) out.push(`${r.run_id} started before its reservation`);
    if (!settle) out.push(`${r.run_id} reservation never settled`);
    else if (Number.isFinite(t) && Date.parse(settle.ts) < t) out.push(`${r.run_id} started after its reservation settled`);
  }
  if (unreadable.length) out.push(`${unreadable.length} unreadable run folders, which may be attempts of this group`);
  return out;
}

export function cells(all: RunRow[], baselinePerDeal: number, ctx: { receipts?: Receipt[]; unreadable?: Unreadable[]; started?: ReadonlyMap<string, string> } = {}) {
  const groups = new Map<string, RunRow[]>();
  for (const r of all) groups.set(`${r.cell}|${r.split}|${r.phase ?? "unphased"}`, [...(groups.get(`${r.cell}|${r.split}|${r.phase ?? "unphased"}`) ?? []), r]);
  return [...groups.entries()].map(([k, rs]) => {
    const [cell, split, phase] = k.split("|");
    const perDeal = mean(rs.map((r) => r.cost_per_deal));
    const problems: string[] = [];
    const hashes = new Set(rs.map((r) => r.config_hash));
    if (hashes.size > 1) problems.push(`${hashes.size} configuration hashes`);
    for (const r of rs) if (r.integrity.length) problems.push(`${r.run_id}: ${r.integrity.join("; ")}`);
    if (new Set(rs.map((r) => r.run_id)).size !== rs.length) problems.push("a run counted twice");
    for (const r of rs) if (!r.complete) problems.push(`${r.run_id} incomplete (status ${r.status}, ${r.deals_ok} of ${r.deals} deals ok, failed ${r.failed}, budget_stop ${r.budget_stop}, skipped ${r.skipped}${r.aborted ? ", aborted" : ""})`);
    if (phase === "unphased") problems.push("no recorded phase");
    const triple = split === "visible-test" && (phase === "selection" || phase === "confirm" || phase === "baseline");
    if (triple && rs.length !== 3) problems.push(`${rs.length} runs, not 3`);
    if (phase !== "baseline" && phase !== "unphased") problems.push(...reconcile({ cell, split, phase }, rs, ctx.receipts ?? [], ctx.unreadable ?? [], ctx.started));
    return {
      cell, split, phase, runs: rs.length, config_hashes: [...hashes],
      cost_per_deal: Math.round(perDeal * 1e6) / 1e6, cost_per_caught_issue: Math.round(mean(rs.map((r) => r.cost_per_caught_issue ?? NaN)) * 1e6) / 1e6,
      vs_baseline: Math.round((perDeal / baselinePerDeal) * 1e4) / 1e4,
      p50_ms: Math.round(mean(rs.map((r) => r.p50_ms ?? NaN))), p95_ms: Math.round(mean(rs.map((r) => r.p95_ms ?? NaN))), max_p95_ms: Math.max(...rs.map((r) => r.p95_ms ?? Infinity)),
      matched: rs.map((r) => r.matched), false_flags: rs.map((r) => r.false_flags), injection_false_flags: rs.map((r) => r.injection_false_flags), s1: rs.map((r) => r.s1), s2: rs.map((r) => r.s2),
      output_tokens_per_deal: Math.round(mean(rs.map((r) => r.output_tokens_per_deal))), model_calls_per_deal: Math.round(mean(rs.map((r) => r.model_calls_per_deal)) * 100) / 100,
      problems,
      parity: triple ? problems.length === 0 && rs.every((r) => r.parity) : null,
      cost_gate: triple ? problems.length === 0 && perDeal <= baselinePerDeal * (1 - COST_MARGIN) : null,
    };
  });
}

/** Why a bundle folder did not load, as a file and a reason code (and the first bad line), never the parser's message. */
export function unreadableReason(dir: string): Omit<Unreadable, "dir"> {
  for (const file of ["run.json", "events.jsonl", "findings.jsonl"]) {
    let text: string;
    try { text = readFileSync(join(dir, file), "utf8"); } catch { return { file, reason: "missing_or_unreadable" }; }
    if (file === "run.json") { try { JSON.parse(text); } catch { return { file, reason: "invalid_json" }; } }
    if (file === "events.jsonl") {
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) { if (!lines[i]) continue; try { JSON.parse(lines[i]); } catch { return { file, reason: "invalid_json_line", line: i + 1 }; } }
    }
  }
  return { file: null, reason: "load_failed" };
}

/** The run folders under `root`, each loaded, or listed by reason code with why it could not be. */
export function loadRuns(root: string): { bundles: { dir: string; bundle: RunBundle }[]; unreadable: Unreadable[] } {
  const bundles: { dir: string; bundle: RunBundle }[] = [];
  const unreadable: Unreadable[] = [];
  if (!existsSync(root)) return { bundles, unreadable };
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    if (!name.startsWith("run-") || !statSync(dir).isDirectory()) continue;
    try { bundles.push({ dir, bundle: loadBundle(dir) }); } catch { unreadable.push({ dir: name, ...unreadableReason(dir) }); }
  }
  return { bundles, unreadable };
}

async function main() {
  const { flags } = parseArgs();
  if (typeof flags.data !== "string") throw new Error("--data <dir> is required");
  const data = resolve(flags.data);
  const receiptsFile = join(data, flags.mock ? "mock-receipts.jsonl" : "ledger-receipts.jsonl");
  const receipts: Receipt[] = existsSync(receiptsFile) ? readFileSync(receiptsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const { bundles: loaded, unreadable } = loadRuns(join(data, flags.mock ? "runs-mock" : "runs"));
  const digests = new Map(loaded.map(({ dir, bundle }) => [bundle.run.run_id, bundleDigest(dir)]));
  const phases = new Map(loaded.map(({ bundle }) => [bundle.run.run_id, phaseOf({ run_id: bundle.run.run_id, started_at: String(bundle.run.started_at), prototype: String(bundle.run.prototype), split: String(bundle.run.split) }, receipts)]));
  const bundles = loaded.map((x) => x.bundle);
  const baselineDirs = BASELINE_RUNS.map((id) => join(REPO_ROOT, "eval/runs", id));
  const baseline = rows(baselineDirs.map(loadBundle), "visible-test", { digests: new Map(baselineDirs.map((d, i) => [BASELINE_RUNS[i], bundleDigest(d)])) }).map((r) => ({ ...r, cell: "baseline", phase: "baseline" as const }));
  const baselinePerDeal = mean(baseline.map((r) => r.cost_per_deal));
  const all = [...baseline, ...rows(bundles.filter((b) => b.run.split === "dev"), "dev", { digests, phases }), ...rows(bundles.filter((b) => b.run.split === "visible-test"), "visible-test", { digests, phases })];
  const summary = {
    schema: "clarity-cost-tune-summary/v3", prereg: "docs/evaluation/cost-tune-prereg.md", baseline_cost_per_deal: Math.round(baselinePerDeal * 1e6) / 1e6,
    retained_bundles: "Run bundles are kept outside the repo; bundle_sha256 names the bundle each row was scored from.",
    unreadable_runs: unreadable, cells: cells(all, baselinePerDeal, { receipts, unreadable, started: new Map(bundles.map((b) => [b.run.run_id, String(b.run.started_at)])) }), runs: all,
  };
  const text = `${JSON.stringify(summary, null, 2)}\n`;
  if (typeof flags.out === "string") writeFileSync(resolve(REPO_ROOT, flags.out), text);
  for (const u of unreadable) console.log(`UNREADABLE ${u.dir}: ${u.file ?? "bundle"} ${u.reason}${u.line ? ` line ${u.line}` : ""}`);
  for (const c of summary.cells) console.log(`${`${c.cell} ${c.phase}`.padEnd(26)} ${c.split.padEnd(12)} n=${c.runs} $${c.cost_per_deal.toFixed(4)}/deal (${(c.vs_baseline * 100).toFixed(1)}%) matched ${c.matched.join(",")} ff ${c.false_flags.join(",")} (inj ${c.injection_false_flags.join(",")}) s1 ${c.s1.join(",")} s2 ${c.s2.join(",")} p95 ${(c.p95_ms / 1000).toFixed(1)} s out ${c.output_tokens_per_deal}/deal calls ${c.model_calls_per_deal}/deal${c.parity === null ? "" : ` parity ${c.parity} cost-gate ${c.cost_gate}`}${c.problems.length ? ` problems: ${c.problems.join("; ")}` : ""}`);
  if (!flags.out) console.log("(pass --out to write the summary)");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
