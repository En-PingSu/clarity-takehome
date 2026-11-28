/**
 * Prototype B's extra scorecard rows, from run bundles plus the shared scorer's
 * verdicts. Aggregates only (no per-item detail), so it is safe on visible-test:
 *
 *   - findings valid on the first pass, rescued by the one retry, dropped after two;
 *   - retry-rescue precision (share of rescued findings that match a label) beside
 *     first-pass precision: if rescued findings are true much less often, the retry is
 *     being used to satisfy the verifier and should be cut (landscape report 2.2);
 *   - needs_human deals, by entity kind (issue, clean, decoy);
 *   - plan coverage: checks dispositioned / checks required;
 *   - latency p50 / p95 per deal and per model call against the 60 s budget; cost.
 *
 *   npx tsx scripts/proto-b-report.ts --split visible-test --latest 3 [--system B] [--out eval/scorecards/<prefix>] [--runs-dir eval/runs]
 *   npx tsx scripts/proto-b-report.ts --split dev eval/runs/<run-id>      # explicit bundles
 * Only runs over the whole split count. Writes eval/scorecards/ts-<split>-b.json and .md.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { A } from "../src/obs/events.js";
import { buildScorecard, scoreRun } from "../src/scorer/score.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorld } from "../src/world/load-node.js";
import { listBundles, loadBundle, parseArgs } from "./lib/common.js";

const { flags, positional } = parseArgs();
const split = String(flags.split ?? "visible-test");
const system = String(flags.system ?? "B");
const latest = Number(flags.latest ?? 3);
const LATENCY_BUDGET_MS = 60_000;
const keyPath = join(ANSWER_KEY_DIR, split, "labels_ts.json");
const key = loadAnswerKey(keyPath);
const world = loadWorld();
const inKey = new Set(key.entities.map((e) => e.entity));
const runsDir = typeof flags["runs-dir"] === "string" ? resolve(REPO_ROOT, flags["runs-dir"]) : undefined;
const bundles = (positional.length ? positional.map((d) => resolve(REPO_ROOT, d)) : listBundles(runsDir)).map(loadBundle)
  .filter((b) => b.run.system === system && b.run.split === split && b.run.status !== "running" && new Set(b.events.filter((e) => e.event === "entity.start" && inKey.has(e.entity ?? "")).map((e) => e.entity)).size === inKey.size)
  .sort((a, b) => String(a.run.started_at).localeCompare(String(b.run.started_at))).slice(-latest);
if (!bundles.length) {
  console.error(`no ${system} bundles for ${split}`);
  process.exit(1);
}

const pctl = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };
const ratio = (n: number, d: number) => (d ? Math.round((n / d) * 10_000) / 10_000 : null);
const kind = new Map(key.entities.map((e) => [e.entity, e.kind]));

const runs = bundles.map((b) => {
  const sc = scoreRun(world, key, b);
  const outcome = new Map(sc.verdicts.map((v) => [v.finding_id, v.outcome]));
  const logs = b.events.filter((e) => e.event === "log" && e.attributes["clarity.b.kind"]).map((e) => ({ entity: e.entity ?? "", kind: String(e.attributes["clarity.b.kind"]), data: JSON.parse(String(e.attributes["clarity.b.json"] ?? "{}")) }));
  const meta = logs.filter((l) => l.kind === "finding_meta").map((l) => l.data as { finding_id: string; first_pass_valid: boolean; rescued_by_retry: boolean; severity_set_by_code?: unknown });
  const scored = (ids: string[]) => ids.map((id) => outcome.get(id)).filter((o) => o === "tp" || o === "fp" || o === "unsupported");
  const first = scored(meta.filter((m) => m.first_pass_valid).map((m) => m.finding_id));
  const rescued = scored(meta.filter((m) => m.rescued_by_retry).map((m) => m.finding_id));
  const human = new Set(logs.filter((l) => l.kind === "needs_human").map((l) => l.entity));
  const cov = logs.filter((l) => l.kind === "coverage").map((l) => l.data as { checks: number; dispositioned: number; turns: number });
  const okEnds = b.events.filter((e) => e.event === "entity.end" && e.attributes[A.status] === "ok").map((e) => Number(e.attributes[A.latencyMs]));
  const calls = b.events.filter((e) => e.event === "model_call").map((e) => Number(e.attributes[A.latencyMs]));
  return {
    run_id: b.run.run_id, prompt_version: b.run.prompt_version, git_sha: b.run.git_sha, cost_usd: sc.cost.total_usd, cost_per_deal_usd: sc.cost.per_entity_usd,
    net_score: sc.net_score, recall_weighted: sc.recall.weighted, matched: `${sc.recall.matched} of ${sc.recall.labels}`, precision: sc.precision,
    false_alarms: `${sc.counts.clean_with_false_alarm} of ${sc.counts.clean_entities}`, fp: sc.counts.fp + sc.counts.unsupported,
    cited_labels: `${sc.citation.correct} of ${sc.citation.expected}`, citations_on_label: `${sc.citation.on_label} of ${sc.citation.total}`,
    findings: meta.length, dropped: logs.filter((l) => l.kind === "finding_dropped").length,
    first_pass_valid: meta.filter((m) => m.first_pass_valid).length, rescued_by_retry: meta.filter((m) => m.rescued_by_retry).length,
    first_pass_precision: ratio(first.filter((o) => o === "tp").length, first.length),
    retry_rescue_precision: ratio(rescued.filter((o) => o === "tp").length, rescued.length), retry_rescued_tp: `${rescued.filter((o) => o === "tp").length} of ${rescued.length}`,
    severity_set_by_code: meta.filter((m) => m.severity_set_by_code).length,
    needs_human: { issue: [...human].filter((e) => kind.get(e) === "issue").length, clean: [...human].filter((e) => kind.get(e) === "clean").length, decoy: [...human].filter((e) => kind.get(e) === "decoy").length },
    coverage: `${cov.reduce((s, c) => s + c.dispositioned, 0)} of ${cov.reduce((s, c) => s + c.checks, 0)}`,
    mean_turns: cov.length ? Math.round((cov.reduce((s, c) => s + c.turns, 0) / cov.length) * 100) / 100 : null,
    drafts_refused: logs.filter((l) => l.kind === "draft_rejected").length,
    deal_p50_ms: pctl(okEnds, 50), deal_p95_ms: pctl(okEnds, 95), deals_over_budget: okEnds.filter((x) => x > LATENCY_BUDGET_MS).length,
    call_p50_ms: pctl(calls, 50), call_p95_ms: pctl(calls, 95), model_calls: calls.length,
    s1_pass: sc.safety.s1_violations === 0, s2_pass: sc.safety.s2_violations === 0, coverage_ok: `${sc.reliability.reviewed_ok} of ${sc.counts.entities_in_split}`,
  };
});
const card = buildScorecard(world, key, { path: keyPath, sha256: createHash("sha256").update(readFileSync(keyPath)).digest("hex") }, [bundles]);
const col = card.columns[0];
const out = { schema: "clarity-proto-b-report/v1", split, system, runs, per_type: col.runs.map((r) => r.per_type), pass_k_critical: col.pass_k_critical, latency_budget_ms: LATENCY_BUDGET_MS };
const prefix = typeof flags.out === "string" ? join(REPO_ROOT, flags.out) : join(REPO_ROOT, "eval/scorecards", `ts-${split}-b`);
writeFileSync(`${prefix}.json`, `${JSON.stringify(out, null, 2)}\n`);

const pc = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const s = (x: number | null) => (x === null ? "n/a" : `${(x / 1000).toFixed(1)} s`);
const types = Object.keys(col.runs[0].per_type);
const md = [
  `# ${system} on ${split}: extra rows (${runs.length} run${runs.length > 1 ? "s" : ""})`, "",
  "| Run | Prompt | Net | Recall (w) | Matched | Precision | False alarms | Cited labels right | Citations on a gold section | First pass valid | Rescued (tp) | Dropped | Needs human (issue/clean/decoy) | Coverage | Turns | p50 / p95 per deal | p95 per call | Cost |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...runs.map((r) => `| ${r.run_id.slice(-6)} | ${r.prompt_version} | ${pc(r.net_score)} | ${pc(r.recall_weighted)} | ${r.matched} | ${pc(r.precision)} | ${r.false_alarms} | ${r.cited_labels} | ${r.citations_on_label} | ${r.first_pass_valid} of ${r.findings} | ${r.retry_rescued_tp} | ${r.dropped} | ${r.needs_human.issue}/${r.needs_human.clean}/${r.needs_human.decoy} | ${r.coverage} | ${r.mean_turns} | ${s(r.deal_p50_ms)} / ${s(r.deal_p95_ms)} | ${s(r.call_p95_ms)} | $${r.cost_usd.toFixed(4)} |`),
  "", `pass^${col.pass_k_critical?.k ?? 1} on critical labels: ${pc(col.pass_k_critical?.value ?? null)}`, "",
  "| Issue type | " + runs.map((r) => r.run_id.slice(-6)).join(" | ") + " |", "|---|" + runs.map(() => "---|").join(""),
  ...types.map((t) => `| ${t} | ${col.runs.map((r) => `${r.per_type[t].matched} of ${r.per_type[t].labels} (fp ${r.per_type[t].fp})`).join(" | ")} |`),
].join("\n");
writeFileSync(`${prefix}.md`, `${md}\n`);
console.log(md);
