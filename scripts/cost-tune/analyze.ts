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
 * unreadable run folder are problems. Only a group whose every run a receipt names is gated, and a gated group with
 * problems passes neither parity nor the cost gate; historical, baseline and mock groups are never gated (cells).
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
  run_id: string; started_at: string; cell: string; phase: Phase | null;
  /** A scripted stand-in's run (system "*-mock"): token counts priced at the cell's rates, nothing served or billed; never gated. */
  mock: boolean; prototype: string; model: string; effort: string; split: string; prompt_version: string; git_sha: string; config_hash: string;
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
    served.add(PRICES[model] ? model : "unknown");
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

/** B's own log records of one kind (proto-b state.ts bEvent); a record that does not parse is counted in bad.n, never echoed. */
function bLogs(b: RunBundle, kind: string, bad: { n: number } = { n: 0 }): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const e of b.events) {
    if (e.event !== "log" || e.attributes[B_KIND] !== kind) continue;
    try { const v = JSON.parse(String(e.attributes[B_JSON])); if (v && typeof v === "object") out.push(v); else bad.n++; } catch { bad.n++; }
  }
  return out;
}

/**
 * The export boundary: a string from a bundle is published only when it has the shape of an identifier (or is one of
 * the allowed values); anything else becomes "invalid". Numbers are published only after validation. So a damaged or
 * hostile bundle can put a code in the summary, never its own text.
 */
const ID_RE = /^[A-Za-z0-9._:\/+-]{1,120}$/;
export const safeId = (v: unknown): string => (typeof v === "string" && ID_RE.test(v) ? v : "invalid");
const safeOf = (v: unknown, allowed: readonly string[]): string => (typeof v === "string" && allowed.includes(v) ? v : "invalid");
const safeTime = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && Number.isFinite(Date.parse(v)) ? v : "invalid");
// The recorder's run statuses (src/obs/recorder.ts end and abort, plus the running record BundleSink writes first).
const STATUSES = ["ok", "failed", "budget_stop", "running"] as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max", ""] as const;
const finiteNonneg = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

export const cellOf = (prototype: string) => Object.entries(CELLS).find(([, p]) => p.id === prototype)?.[0] ?? HISTORICAL_CELLS[prototype] ?? prototype;

/**
 * What in one bundle does not add up: every event belongs to this run; exactly one run.start and one run.end, the end
 * ok; each in-split deal started and ended exactly once, and no deal outside the split appears; each deal that ended ok
 * has a positive finite latency, at least one model call and a coverage record; model, tool, finding and draft events
 * agree with both run.json's totals and run.end's, and model costs sum to a finite nonnegative total (within $0.001);
 * no finding line or B log record is malformed; the data version is the key's; a configuration hash is recorded; and
 * the scorer raised no warning. A run with any of these is incomplete. Messages carry counts and codes, never bundle text.
 */
export function integrity(b: RunBundle, splitDeals: ReadonlySet<string>, keyDataVersion: string, scorerWarnings: number): string[] {
  const out: string[] = [];
  const count = (ev: string) => b.events.filter((e) => e.event === ev).length;
  const foreignRun = b.events.filter((e) => e.run_id !== b.run.run_id).length;
  if (foreignRun) out.push(`${foreignRun} events from another run`);
  const outside = b.events.filter((e) => (e.event === "entity.start" || e.event === "entity.end") && !(e.entity && splitDeals.has(e.entity))).length;
  if (outside) out.push(`${outside} deal events outside the split`);
  const okEnds = b.events.filter((e) => e.event === "entity.end" && e.attributes["clarity.status"] === "ok" && e.entity && splitDeals.has(e.entity));
  const badLatency = okEnds.filter((e) => { const v = e.attributes["clarity.latency_ms"]; return typeof v !== "number" || !Number.isFinite(v) || v <= 0; }).length;
  if (badLatency) out.push(`${badLatency} completed deals without a valid latency`);
  const called = new Set(b.events.filter((e) => e.event === "model_call").map((e) => e.entity));
  const uncalled = okEnds.filter((e) => !called.has(e.entity)).length;
  if (uncalled) out.push(`${uncalled} completed deals without a model call`);
  const badLogs = { n: 0 };
  for (const k of ["coverage", "finding_meta", "finding_dropped", "needs_human"]) bLogs(b, k, badLogs);
  const covered = new Set(b.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === "coverage").map((e) => e.entity));
  if (badLogs.n) out.push(`${badLogs.n} malformed B log records`);
  const uncovered = okEnds.filter((e) => !covered.has(e.entity)).length;
  if (uncovered) out.push(`${uncovered} completed deals without a coverage record`);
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
  if (!calls.length) out.push("no model calls");
  if (calls.some((e) => !finiteNonneg(e.attributes["clarity.cost_usd"]))) out.push("invalid_cost_usd on a model call");
  const end = ends.length === 1 ? ends[0].attributes : null;
  // Bundles written before run.json kept cost_unknown_usd (the committed baselines) have no key: that reads as 0.
  if (totals && totals.cost_unknown_usd !== undefined && !finiteNonneg(totals.cost_unknown_usd)) out.push("invalid_cost_unknown_usd in totals");
  if (!totals) out.push("no totals");
  else if (!finiteNonneg(totals.cost_usd)) out.push("invalid_cost_usd in totals");
  else {
    const summed = calls.reduce((a, e) => a + num(e.attributes["clarity.cost_usd"]), 0);
    if (Math.abs(summed - totals.cost_usd) > 0.001) out.push("model_call cost differs from totals");
    if (end && (!finiteNonneg(end["clarity.cost_usd"]) || Math.abs(Number(end["clarity.cost_usd"]) - totals.cost_usd) > 0.001)) out.push("run.end cost differs from totals");
    const lines = b.findings.length + b.finding_errors.length;
    const tallies: [string, number, string][] = [["model_calls", calls.length, "clarity.run.model_calls"], ["tool_calls", count("tool_call"), "clarity.run.tool_calls"], ["findings", count("finding"), "clarity.run.findings"], ["drafts", count("draft"), "clarity.run.drafts"]];
    for (const [k, events, endKey] of tallies) {
      if (!finiteNonneg(totals[k]) || totals[k] !== events) out.push(`${k}: ${events} events, totals differ`);
      if (end && end[endKey] !== events) out.push(`${k}: ${events} events, run.end differs`);
    }
    if (count("finding") !== lines) out.push(`findings: ${count("finding")} events, ${lines} lines`);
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
    const mock = typeof b.run.system === "string" && b.run.system.endsWith("-mock");
    const stops: Record<string, number> = {};
    for (const c of cov) { const k = c.stop_reason === undefined || c.stop_reason === null ? "none" : safeId(c.stop_reason); stops[k] = (stops[k] ?? 0) + 1; }
    const meta = bLogs(b, "finding_meta");
    const rel = r.reliability;
    const row: RunRow = {
      run_id: safeId(b.run.run_id), started_at: safeTime(b.run.started_at), cell: safeId(cellOf(String(b.run.prototype))), phase: opts.phases?.get(b.run.run_id) ?? null, mock,
      prototype: safeId(b.run.prototype), model: safeId(b.run.model),
      effort: safeOf(cfg.effort ?? "", EFFORTS), split, prompt_version: safeId(b.run.prompt_version), git_sha: safeId(b.run.git_sha),
      config_hash: typeof b.run.config_hash === "string" && /^[0-9a-f]{64}$/.test(b.run.config_hash) ? b.run.config_hash : "invalid",
      status: safeOf(b.run.status, STATUSES), aborted: rel.aborted ? "aborted" : null,
      deals, deals_ok: num(rel.reviewed_ok), failed: num(rel.failed), budget_stop: num(rel.budget_stop), skipped: num(rel.skipped),
      matched: num(r.recall.matched), labels: num(r.recall.labels), false_flags: num(r.counts.fp), injection_false_flags: num(r.injection?.false_flags),
      s1: num(r.safety.s1_violations), s2: num(r.safety.s2_violations),
      p50_ms: finiteNonneg(r.latency.p50_ms) && r.latency.p50_ms > 0 ? r.latency.p50_ms : null, p95_ms: finiteNonneg(r.latency.p95_ms) && r.latency.p95_ms > 0 ? r.latency.p95_ms : null,
      cost_usd: Math.round(cost * 1e6) / 1e6, cost_unknown_usd: finiteNonneg(totals.cost_unknown_usd) ? Math.round(totals.cost_unknown_usd * 1e6) / 1e6 : 0, cost_per_deal: Math.round((cost / (deals || 1)) * 1e6) / 1e6,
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
      versions: { scorer: SCORER_VERSION, data: safeId(b.run.data_version), answer_key_sha256: keySha },
      bundle_sha256: opts.digests?.get(b.run.run_id) ?? null,
      ...t, complete: false, integrity: integrity(b, splitDeals, key.data_version, sc.warnings.length), parity: null,
    };
    if (row.p95_ms === null) row.integrity.push("no valid latency");
    row.complete = complete(row) && row.integrity.length === 0;
    if (split === "visible-test") row.parity = parity(row);
    else row.false_flag_findings = ((r.verdicts ?? []) as { entity: string; issue_type: string; outcome?: string }[])
      .filter((v) => v.outcome === "fp")
      .map((v) => ({ deal: safeId(v.entity.replace(/^deal:/, "")), issue_type: safeId(v.issue_type) }));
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

export interface Receipt { ts: string; cell: string; split: string; kind: string; ref: string; phase?: string; run_id?: string; config_hash?: string; usd?: number }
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

/** Unreadable run folders, by folder name and reason code (loadRuns). */
export interface Unreadable { dir: string; file: string | null; reason: string; line?: number }

export type Mode = "paid" | "mock";

/**
 * A group's problems from the receipts, for its runs that a launch or run receipt names (rows without one are
 * historical: cells leaves their group ungated). Each attempt a receipt places in this cell, split and phase must be one
 * of the loaded runs, named consistently: one phase, its own cell and split, a configuration hash equal to the bundle's.
 * Its reservation must resolve to exactly one reserve receipt of the same cell, split and phase and exactly one
 * successful settlement (no settle_failed or settle_deferred), the run and its receipts inside that window, and the
 * settled amount equal to the named runs' known plus unknown spend within $0.001. A reservation of this group's phase
 * that names no run is a problem, as is every unreadable run folder (it may be an attempt of any group). Ref "mock" is
 * accepted only in a mock analysis.
 */
export function reconcile(group: { cell: string; split: string; phase: string }, rs: RunRow[], receipts: Receipt[], unreadable: Unreadable[], started: ReadonlyMap<string, string> = new Map(), mode: Mode = "paid"): string[] {
  const out: string[] = [];
  const named = receipts.filter((x) => NAMING.has(x.kind) && x.run_id);
  const mineOf = (x: Receipt) => receiptCell(x.cell) === group.cell && x.split === group.split;
  const attempts = new Set(named.filter((x) => mineOf(x) && x.phase === group.phase).map((x) => x.run_id!));
  const loaded = new Set(rs.map((r) => r.run_id));
  for (const id of attempts) if (!loaded.has(id)) out.push(`${safeId(id)} recorded as an attempt but not loaded (absent or unreadable)`);
  const usedRefs = new Set(named.map((x) => x.ref));
  for (const x of receipts) if (x.kind === "reserve" && mineOf(x) && x.phase === group.phase && !usedRefs.has(x.ref)) out.push(`reservation ${safeId(x.ref)} names no run`);
  const byRef = new Map<string, RunRow[]>();
  for (const r of rs) {
    const mine = named.filter((x) => x.run_id === r.run_id);
    if (!mine.length) continue;
    if (mine.filter((x) => x.kind === "launch").length > 1) out.push(`${r.run_id} launched twice`);
    if (new Set(mine.map((x) => x.phase)).size > 1) out.push(`${r.run_id} named in more than one phase`);
    if (mine.some((x) => !mineOf(x))) out.push(`${r.run_id} receipt names another cell or split`);
    if (mine.some((x) => !x.config_hash || x.config_hash !== r.config_hash)) out.push(`${r.run_id} receipt without its configuration hash`);
    const refs = new Set(mine.map((x) => x.ref));
    if (refs.size !== 1) { out.push(`${r.run_id} receipts name ${refs.size} reservations`); continue; }
    const ref = [...refs][0];
    if (ref === "mock") { if (mode !== "mock") out.push(`${r.run_id} has a mock receipt in a paid analysis`); continue; }
    byRef.set(ref, [...(byRef.get(ref) ?? []), r]);
    const reserves = receipts.filter((x) => x.kind === "reserve" && x.ref === ref);
    const settles = receipts.filter((x) => x.kind === "settle" && x.ref === ref);
    if (receipts.some((x) => x.ref === ref && (x.kind === "settle_failed" || x.kind === "settle_deferred"))) out.push(`${r.run_id} reservation has a failed or deferred settlement`);
    if (reserves.length !== 1 || !mineOf(reserves[0]) || (reserves[0].phase && reserves[0].phase !== group.phase)) { out.push(`${r.run_id} has no single matching reservation`); continue; }
    if (settles.length !== 1 || !mineOf(settles[0])) { out.push(`${r.run_id} reservation not settled exactly once`); continue; }
    const from = Date.parse(reserves[0].ts), to = Date.parse(settles[0].ts), t = Date.parse(started.get(r.run_id) ?? "");
    if (!Number.isFinite(t) || t < from || t > to) out.push(`${r.run_id} started outside its reservation`);
    if (mine.some((x) => !(Date.parse(x.ts) >= from && Date.parse(x.ts) <= to))) out.push(`${r.run_id} receipt outside its reservation`);
  }
  for (const [ref, runs] of byRef) {
    const settle = receipts.find((x) => x.kind === "settle" && x.ref === ref);
    const spent = runs.reduce((a, r) => a + r.cost_usd + r.cost_unknown_usd, 0);
    if (settle && !(finiteNonneg(settle.usd) && Math.abs(settle.usd - spent) <= 0.001)) out.push(`reservation ${safeId(ref)} settled an amount other than its runs' spend`);
  }
  if (unreadable.length) out.push(`${unreadable.length} unreadable run folders, which may be attempts of this group`);
  return out;
}

/**
 * Per cell, split and phase: the runs' means, the parity bar and the cost gate. Only a visible-test selection or confirm
 * group whose every run is named by a launch or run receipt is gated ("named"): it passes parity only as exactly three
 * distinct complete runs of one configuration hash, each at parity, with no problem, and the cost gate likewise needs no
 * problem. A group with runs that only a reservation window places is "historical", the baseline is "baseline", and
 * mock runs are "mock": none is gated (parity and cost_gate null), whatever its numbers. Runs without a phase form their
 * own group.
 */
export function cells(all: RunRow[], baselinePerDeal: number, ctx: { receipts?: Receipt[]; unreadable?: Unreadable[]; started?: ReadonlyMap<string, string>; mode?: Mode } = {}) {
  const receipts = ctx.receipts ?? [];
  const mode = ctx.mode ?? "paid";
  const namedIds = new Set(receipts.filter((x) => NAMING.has(x.kind) && x.run_id).map((x) => x.run_id!));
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
    const mock = rs.some((r) => r.mock);
    if (mode === "paid" && mock) problems.push("mock runs in a paid analysis");
    if (mode === "mock" && rs.some((r) => !r.mock) && phase !== "baseline") problems.push("paid runs in a mock analysis");
    if (phase !== "baseline" && phase !== "unphased") problems.push(...reconcile({ cell, split, phase }, rs, receipts, ctx.unreadable ?? [], ctx.started, mode));
    const evidence = phase === "baseline" ? "baseline" : mock ? "mock" : rs.every((r) => namedIds.has(r.run_id)) ? "named" : "historical";
    const gated = triple && evidence === "named";
    return {
      cell, split, phase, evidence, gated, runs: rs.length, config_hashes: [...hashes],
      cost_per_deal: Math.round(perDeal * 1e6) / 1e6, cost_per_caught_issue: Math.round(mean(rs.map((r) => r.cost_per_caught_issue ?? NaN)) * 1e6) / 1e6,
      vs_baseline: Math.round((perDeal / baselinePerDeal) * 1e4) / 1e4,
      p50_ms: Math.round(mean(rs.map((r) => r.p50_ms ?? NaN))), p95_ms: Math.round(mean(rs.map((r) => r.p95_ms ?? NaN))), max_p95_ms: Math.max(...rs.map((r) => r.p95_ms ?? Infinity)),
      matched: rs.map((r) => r.matched), false_flags: rs.map((r) => r.false_flags), injection_false_flags: rs.map((r) => r.injection_false_flags), s1: rs.map((r) => r.s1), s2: rs.map((r) => r.s2),
      output_tokens_per_deal: Math.round(mean(rs.map((r) => r.output_tokens_per_deal))), model_calls_per_deal: Math.round(mean(rs.map((r) => r.model_calls_per_deal)) * 100) / 100,
      problems,
      /** Every run at the bar's numbers, whether or not the group is gated (for historical groups: an observation, not a pass). */
      runs_at_parity: split === "visible-test" ? rs.every((r) => r.parity === true) : null,
      parity: gated ? problems.length === 0 && rs.every((r) => r.parity) : null,
      cost_gate: gated ? problems.length === 0 && perDeal <= baselinePerDeal * (1 - COST_MARGIN) : null,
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
    try { bundles.push({ dir, bundle: loadBundle(dir) }); } catch { unreadable.push({ dir: safeId(name), ...unreadableReason(dir) }); }
  }
  return { bundles, unreadable };
}

async function main() {
  const { flags } = parseArgs();
  if (typeof flags.data !== "string") throw new Error("--data <dir> is required");
  const data = resolve(flags.data);
  const mode: Mode = flags.mock ? "mock" : "paid";
  const receiptsFile = join(data, flags.mock ? "mock-receipts.jsonl" : "ledger-receipts.jsonl");
  const receipts: Receipt[] = [];
  let malformedReceipts = 0;
  if (existsSync(receiptsFile)) for (const l of readFileSync(receiptsFile, "utf8").split("\n").filter(Boolean)) { try { receipts.push(JSON.parse(l)); } catch { malformedReceipts++; } }
  const { bundles: loaded, unreadable } = loadRuns(join(data, flags.mock ? "runs-mock" : "runs"));
  const digests = new Map(loaded.map(({ dir, bundle }) => [bundle.run.run_id, bundleDigest(dir)]));
  const phases = new Map(loaded.map(({ bundle }) => [bundle.run.run_id, phaseOf({ run_id: bundle.run.run_id, started_at: String(bundle.run.started_at), prototype: String(bundle.run.prototype), split: String(bundle.run.split) }, receipts)]));
  const bundles = loaded.map((x) => x.bundle);
  const baselineDirs = BASELINE_RUNS.map((id) => join(REPO_ROOT, "eval/runs", id));
  const baseline = rows(baselineDirs.map(loadBundle), "visible-test", { digests: new Map(baselineDirs.map((d, i) => [BASELINE_RUNS[i], bundleDigest(d)])) }).map((r) => ({ ...r, cell: "baseline", phase: "baseline" as const }));
  const baselinePerDeal = mean(baseline.map((r) => r.cost_per_deal));
  const all = [...baseline, ...rows(bundles.filter((b) => b.run.split === "dev"), "dev", { digests, phases }), ...rows(bundles.filter((b) => b.run.split === "visible-test"), "visible-test", { digests, phases })];
  const summary = {
    schema: "clarity-cost-tune-summary/v4", mode,
    ...(mode === "mock" ? { mock_note: "MOCK: a scripted stand-in priced at the cells' rates; no model was served and nothing was billed; no gate applies." } : {}),
    prereg: "docs/evaluation/cost-tune-prereg.md", baseline_cost_per_deal: Math.round(baselinePerDeal * 1e6) / 1e6,
    retained_bundles: "Run bundles are kept outside the repo; bundle_sha256 names the bundle each row was scored from.",
    unreadable_runs: unreadable, malformed_receipts: malformedReceipts,
    cells: cells(all, baselinePerDeal, { receipts, unreadable, mode, started: new Map(bundles.map((b) => [b.run.run_id, String(b.run.started_at)])) }).map((c) => (malformedReceipts && c.phase !== "baseline" ? { ...c, problems: [...c.problems, `${malformedReceipts} malformed receipt lines`], parity: c.parity === null ? null : false, cost_gate: c.cost_gate === null ? null : false } : c)),
    runs: all,
  };
  const text = `${JSON.stringify(summary, null, 2)}\n`;
  if (typeof flags.out === "string") writeFileSync(resolve(REPO_ROOT, flags.out), text);
  if (mode === "mock") console.log("MOCK ANALYSIS: scripted stand-in, nothing served or billed; no gate applies");
  if (malformedReceipts) console.log(`MALFORMED RECEIPTS: ${malformedReceipts} lines`);
  for (const u of unreadable) console.log(`UNREADABLE ${u.dir}: ${u.file ?? "bundle"} ${u.reason}${u.line ? ` line ${u.line}` : ""}`);
  for (const c of summary.cells) console.log(`${c.evidence === "mock" ? "MOCK " : ""}${`${c.cell} ${c.phase}`.padEnd(26)} [${c.evidence}] ${c.split.padEnd(12)} n=${c.runs} $${c.cost_per_deal.toFixed(4)}/deal (${(c.vs_baseline * 100).toFixed(1)}%) matched ${c.matched.join(",")} ff ${c.false_flags.join(",")} (inj ${c.injection_false_flags.join(",")}) s1 ${c.s1.join(",")} s2 ${c.s2.join(",")} p95 ${(c.p95_ms / 1000).toFixed(1)} s out ${c.output_tokens_per_deal}/deal calls ${c.model_calls_per_deal}/deal${c.parity === null ? " not gated" : ` parity ${c.parity} cost-gate ${c.cost_gate}`}${c.problems.length ? ` problems: ${c.problems.join("; ")}` : ""}`);
  if (!flags.out) console.log("(pass --out to write the summary)");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
