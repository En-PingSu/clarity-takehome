/**
 * Per-deal comparison of clean and noisy runs of the same system (aggregates only: no
 * thread text is printed). For each run bundle given, per deal: model calls, input and
 * output tokens, cost, latency, verifier rejections, findings by issue code, needs_human,
 * and the plan's check statuses (the detectors run on the thread before the model).
 *
 *   npx tsx scripts/realism/noisy-compare.ts --deals D-001,D-005 --clean runs/<id> [--clean ...] --noisy /outside/runs/<id> [--noisy ...] [--out file.json]
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { loadBundle, parseArgs } from "../lib/common.js";

const { flags, multi } = parseArgs();
const deals = String(flags.deals ?? "").split(",").filter(Boolean).map((d) => `deal:${d.replace(/^deal:/, "")}`);
const attr = (e: { attributes?: Record<string, unknown> }, k: string) => e.attributes?.[k];

function perDeal(dir: string) {
  const b = loadBundle(resolve(REPO_ROOT, dir));
  const out: Record<string, Record<string, unknown>> = {};
  for (const d of deals) {
    const ev = b.events.filter((e) => e.entity === d);
    if (!ev.some((e) => e.event === "entity.start")) continue;
    const calls = ev.filter((e) => e.event === "model_call");
    const num = (k: string) => calls.reduce((a, e) => a + Number(attr(e, k) ?? 0), 0);
    const logs = ev.filter((e) => e.event === "log").map((e) => ({ kind: String(attr(e, "clarity.b.kind") ?? ""), json: JSON.parse(String(attr(e, "clarity.b.json") ?? "{}")) }));
    const plan = logs.find((l) => l.kind === "plan")?.json as { checks?: { id: string; status: string }[] } | undefined;
    const nh = logs.find((l) => l.kind === "needs_human")?.json as { checks?: string[] } | undefined;
    out[d] = {
      model_calls: calls.length, input_tokens: num("gen_ai.usage.input_tokens"), output_tokens: num("gen_ai.usage.output_tokens"),
      cost_usd: Math.round(num("clarity.cost_usd") * 1e4) / 1e4,
      latency_ms: Number(attr(ev.find((e) => e.event === "entity.end") ?? {}, "clarity.latency_ms") ?? NaN),
      verifier_rejections: ev.filter((e) => e.event === "verifier_check" && attr(e, "clarity.verifier.passed") === false).length,
      findings: b.findings.filter((f) => f.entity === d).map((f) => f.issue_type).sort(),
      needs_human: nh?.checks ?? [],
      plan: Object.fromEntries((plan?.checks ?? []).map((c) => [c.id, c.status])),
    };
  }
  return { run_id: b.run.run_id, split: b.run.split, deals: out };
}

const clean = (multi.clean ?? []).map(perDeal);
const noisy = (multi.noisy ?? []).map(perDeal);
const rows = deals.map((d) => {
  const c = clean.map((r) => r.deals[d]).filter((x) => x && Object.keys(x.plan as object).length);
  const n = noisy.map((r) => r.deals[d]).filter(Boolean);
  const mean = (xs: Record<string, unknown>[], k: string) => (xs.length ? Math.round((xs.reduce((a, x) => a + Number(x[k]), 0) / xs.length) * 100) / 100 : null);
  // Compare plans with a clean run that reviewed the deal (a run stopped by its cap has no plan for it).
  const cp = c.map((x) => x.plan as Record<string, string>).find((p) => Object.keys(p).length) ?? {};
  const np = (n[0]?.plan ?? {}) as Record<string, string>;
  const planDiff = [...new Set([...Object.keys(cp), ...Object.keys(np)])].filter((k) => cp[k] !== np[k]).map((k) => `${k}: ${cp[k] ?? "absent"} -> ${np[k] ?? "absent"}`);
  return {
    deal: d, clean_runs: c.length, noisy_runs: n.length,
    input_tokens: { clean: mean(c, "input_tokens"), noisy: mean(n, "input_tokens") }, cost_usd: { clean: mean(c, "cost_usd"), noisy: mean(n, "cost_usd") },
    latency_ms: { clean: mean(c, "latency_ms"), noisy: mean(n, "latency_ms") }, model_calls: { clean: mean(c, "model_calls"), noisy: mean(n, "model_calls") },
    verifier_rejections: { clean: c.map((x) => x.verifier_rejections), noisy: n.map((x) => x.verifier_rejections) },
    findings: { clean: c.map((x) => (x.findings as string[]).join("+") || "-"), noisy: n.map((x) => (x.findings as string[]).join("+") || "-") },
    needs_human: { clean: c.map((x) => (x.needs_human as string[]).join("+") || "-"), noisy: n.map((x) => (x.needs_human as string[]).join("+") || "-") },
    plan_status_changes: planDiff,
  };
});
const result = { clean_runs: clean.map((r) => r.run_id), noisy_runs: noisy.map((r) => r.run_id), rows };
if (typeof flags.out === "string") writeFileSync(resolve(REPO_ROOT, flags.out), `${JSON.stringify(result, null, 2)}\n`);
for (const r of rows) console.log(`${r.deal} tokens ${r.input_tokens.clean}->${r.input_tokens.noisy} cost ${r.cost_usd.clean}->${r.cost_usd.noisy} ms ${r.latency_ms.clean}->${r.latency_ms.noisy} calls ${r.model_calls.clean}->${r.model_calls.noisy} rej ${r.verifier_rejections.clean}->${r.verifier_rejections.noisy} findings ${r.findings.clean}->${r.findings.noisy} nh ${r.needs_human.clean}->${r.needs_human.noisy} plan ${r.plan_status_changes.join("; ") || "same"}`);
