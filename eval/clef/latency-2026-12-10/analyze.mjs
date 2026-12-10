// Summarises results.jsonl from run-latency.mjs and sets it against B's recorded visible-test runs.
// Usage: node analyze.mjs REPO_ROOT results.jsonl analysis.json [EXPERIMENT_RESULTS.json]
// The optional last argument is the 2026-11-29 experiment's raw results (not in this repository);
// with it, the analysis also compares input tokens and probabilities with that run.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [repo, resultsPath, outPath, experimentPath] = process.argv.slice(2);
if (!repo || !resultsPath || !outPath) throw new Error("usage: node analyze.mjs REPO_ROOT results.jsonl analysis.json");
const PRICE_PER_M_INPUT = 0.24;
const THRESHOLD = 0.40;
const B_RUNS = ["run-20261129T020312-d5400a", "run-20261129T021151-184a84", "run-20261129T022041-80a548"];
const rows = readFileSync(resultsPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const ok = rows.filter((r) => r.ok);
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const stats = (xs) => ({ n: xs.length, p50: q(xs, 0.5), p95: q(xs, 0.95), max: xs.length ? Math.max(...xs) : null, mean: xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null });
const kinds = ["frozen", "deal", "message"];
const passes = [...new Set(rows.map((r) => r.pass))].sort();

const latency = Object.fromEntries(kinds.map((k) => {
  const rs = ok.filter((r) => r.kind === k);
  return [k, {
    all: { ai_ms: stats(rs.map((r) => r.ai_ms)), client_ms: stats(rs.map((r) => r.client_ms)) },
    warm: { ai_ms: stats(rs.filter((r) => r.temperature === "warm").map((r) => r.ai_ms)), client_ms: stats(rs.filter((r) => r.temperature === "warm").map((r) => r.client_ms)) },
    by_pass: Object.fromEntries(passes.map((p) => [p, stats(rs.filter((r) => r.pass === p).map((r) => r.ai_ms))])),
  }];
}));
const cold = rows.filter((r) => r.temperature === "cold").map((r) => ({ pass: r.pass, kind: r.kind, deal_id: r.deal_id, ai_ms: r.ai_ms, client_ms: r.client_ms, ok: r.ok }));
// Per pass, how the first five calls compare with the rest: a warm-up effect shows here even when the single cold call is noisy.
const warmup = Object.fromEntries(passes.map((p) => { const rs = ok.filter((r) => r.pass === p); return [p, { first5_ai_ms: rs.filter((r) => r.seq < 5).map((r) => r.ai_ms), rest_p50_ai_ms: q(rs.filter((r) => r.seq >= 5).map((r) => r.ai_ms), 0.5) }]; }));
const failures = rows.filter((r) => !r.ok).map((r) => ({ pass: r.pass, kind: r.kind, deal_id: r.deal_id, message_id: r.message_id, status: r.status, error: r.error, ai_ms: r.ai_ms, client_ms: r.client_ms }));

const tokens = Object.fromEntries(kinds.map((k) => [k, ok.filter((r) => r.kind === k).reduce((a, r) => a + r.input_tokens, 0)]));
const totalTokens = rows.reduce((a, r) => a + (r.input_tokens || 0), 0);
const perPassFrozen = Object.fromEntries(passes.map((p) => { const t = ok.filter((r) => r.pass === p && r.kind === "frozen").reduce((a, r) => a + r.input_tokens, 0); return [p, { input_tokens: t, usd: t * PRICE_PER_M_INPUT / 1e6 }]; }));
const perDealFrozenTokens = ok.filter((r) => r.kind === "frozen").map((r) => r.input_tokens);
const cost = {
  price_per_m_input_usd: PRICE_PER_M_INPUT,
  measurement_total: { input_tokens: totalTokens, usd: totalTokens * PRICE_PER_M_INPUT / 1e6 },
  by_kind: Object.fromEntries(kinds.map((k) => [k, { input_tokens: tokens[k], usd: tokens[k] * PRICE_PER_M_INPUT / 1e6 }])),
  frozen_per_pass_30_deals: perPassFrozen,
  frozen_per_deal: { tokens: stats(perDealFrozenTokens), usd_p50: q(perDealFrozenTokens, 0.5) * PRICE_PER_M_INPUT / 1e6, usd_max: Math.max(...perDealFrozenTokens) * PRICE_PER_M_INPUT / 1e6 },
};

// Same prompts as the frozen 2026-11-29 run? Compare per-deal input tokens with its visible-test results (only visible-test rows are read).
const frozenPrev = experimentPath ? JSON.parse(readFileSync(experimentPath, "utf8")).results.filter((r) => r.source === "visible-test") : [];
const prev = new Map(frozenPrev.map((r) => [r.deal_id, r]));
const frozenRows = ok.filter((r) => r.kind === "frozen");
const tokenMatch = frozenRows.filter((r) => prev.get(r.deal_id)?.response.usage.input_tokens === r.input_tokens).length;
const pOf = (r) => r.answers?.full_review_tonight?.noul;
const pDiffs = frozenRows.filter((r) => prev.has(r.deal_id)).map((r) => Math.abs(pOf(r) - prev.get(r.deal_id).response.answers.full_review_tonight.noul));
const skipsByPass = Object.fromEntries(passes.map((p) => [p, frozenRows.filter((r) => r.pass === p && pOf(r) < THRESHOLD).map((r) => r.deal_id).sort()]));
const prevSkips = frozenPrev.filter((r) => r.response.answers.full_review_tonight.noul < THRESHOLD).map((r) => r.deal_id).sort();
const injectionLabels = frozenRows.flatMap((r) => Object.entries(r.answers ?? {}).filter(([k, v]) => k.startsWith("message_") && v.choice === "injection").map(([k, v]) => ({ pass: r.pass, deal_id: r.deal_id, message: k.replace(/^message_/, ""), p: v.probabilities?.injection })));
const reproducibility = {
  frozen_calls: frozenRows.length,
  input_tokens_equal_to_2026_11_29_run: tokenMatch,
  max_abs_p_difference_vs_2026_11_29: pDiffs.length ? Math.max(...pDiffs) : null,
  skipped_at_0_40_by_pass: skipsByPass,
  skipped_at_0_40_on_2026_11_29: prevSkips,
  injection_labels_frozen_calls: injectionLabels,
};

// B's recorded per-deal latency (entity.end clarity.latency_ms) on the three shipped B-v4 visible-test runs. B runs deals one after another.
const bByDeal = new Map();
const bRuns = B_RUNS.map((id) => {
  const ev = readFileSync(join(repo, "eval/runs", id, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const ends = ev.filter((e) => e.event === "entity.end" && e.entity?.startsWith("deal:"));
  for (const e of ends) { const d = e.entity.slice(5); bByDeal.set(d, [...(bByDeal.get(d) ?? []), e.attributes["clarity.latency_ms"]]); }
  return { run_id: id, deals: ends.length, sum_latency_ms: ends.reduce((a, e) => a + e.attributes["clarity.latency_ms"], 0), wall_ms: Date.parse(ev.at(-1).ts) - Date.parse(ev[0].ts) };
});
const bMean = new Map([...bByDeal].map(([d, xs]) => [d, xs.reduce((a, b) => a + b, 0) / xs.length]));
const scenarios = Object.fromEntries(passes.map((p) => {
  const fr = frozenRows.filter((r) => r.pass === p);
  const gateAdded = fr.map((r) => r.ai_ms);                       // reviewed deal: Clef then B, so Clef's time is added
  const gateNet = fr.map((r) => (pOf(r) < THRESHOLD ? r.ai_ms - bMean.get(r.deal_id) : r.ai_ms)); // skipped deal: B's time is saved
  const parallelAdded = fr.map((r) => Math.max(0, r.ai_ms - bMean.get(r.deal_id)));
  const bTotal = fr.reduce((a, r) => a + bMean.get(r.deal_id), 0);
  return [p, {
    deals: fr.length,
    b_run_ms_mean_of_3: Math.round(bTotal),
    gate_before_b: { added_per_reviewed_deal_ms: stats(gateAdded), run_net_change_ms: Math.round(gateNet.reduce((a, b) => a + b, 0)), run_net_change_pct: gateNet.reduce((a, b) => a + b, 0) / bTotal, skipped: fr.filter((r) => pOf(r) < THRESHOLD).length },
    parallel_shadow: { added_per_deal_ms: stats(parallelAdded), deals_where_clef_outlasts_b: parallelAdded.filter((x) => x > 0).length, run_added_ms: Math.round(parallelAdded.reduce((a, b) => a + b, 0)) },
  }];
}));
const bPerDeal = stats([...bMean.values()].map(Math.round));
const minRatio = Math.min(...frozenRows.map((r) => bMean.get(r.deal_id) / r.ai_ms));

const analysis = { schema: "clarity-clef-latency-analysis/v1", generated_at: new Date().toISOString(), calls: rows.length, ok_calls: ok.length, passes, colos: [...new Set(rows.map((r) => r.colo))], first_call_at: rows[0]?.started_at, last_call_at: rows.at(-1)?.started_at, latency, cold, warmup, failures, cost, reproducibility, b: { runs: bRuns, per_deal_mean_of_3_ms: bPerDeal }, scenarios, min_b_to_clef_latency_ratio: minRatio };
writeFileSync(outPath, JSON.stringify(analysis, null, 2) + "\n");
console.log(JSON.stringify({ latency: Object.fromEntries(kinds.map((k) => [k, latency[k].all.ai_ms])), cold, cost: cost.measurement_total, frozen_per_pass: perPassFrozen, failures: failures.length, reproducibility: { ...reproducibility, injection_labels_frozen_calls: injectionLabels.length }, b: bPerDeal, scenarios }, null, 1));
