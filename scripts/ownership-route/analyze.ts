/**
 * The ownership route's analysis ($0; docs/evaluation/ownership-route-prereg.md, "Measures" and "Tests"). Reads the
 * run bundles of one phase, pairs each case's flag-off and flag-on runs, and writes the per-case outcomes, the
 * counts, the exact McNemar tests, and cost, latency and turns.
 *
 *   npx tsx scripts/ownership-route/analyze.ts --data <dir> --phase test --out eval/ownership-route/analysis-test.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkFinding } from "../../src/findings/evidence.js";
import { RESTRICTED_RULE } from "../../src/graph/ownership.js";
import { B_JSON, B_KIND } from "../../src/prototypes/proto-b/state.js";
import type { RunBundle } from "../../src/scorer/score.js";
import { REPO_ROOT, loadWorld } from "../../src/world/load-node.js";
import type { World } from "../../src/world/world.js";
import { listBundles, loadBundle, parseArgs } from "../lib/common.js";
import type { Case } from "../graph3/fixture.js";
import { mcnemar } from "../graph3/score.js";
import { ARMS, SMOKE_CASES, SPLITS } from "./run.js";
import { loadRound3 } from "./world.js";

const T9_CHECK = "issuer_restrictions";
const CROSS_CHECK = /^Ownership cross-check: /;
export type Outcome = "flagged" | "needs_human" | "cleared";

export interface CaseArm {
  case_id: string; kind: string; truth: "issue" | "clean"; arm: "off" | "on"; run_id: string;
  outcome: Outcome; false_clear: boolean; false_flag: boolean; correct: boolean;
  /** The same three, on the agent's own disposition before the cross-check (flag off: the final one). */
  agent: { outcome: Outcome; false_clear: boolean; false_flag: boolean; correct: boolean; disposition: string | null };
  disposition: string | null; cited: string[]; other_t9: number; evidence_valid: boolean | null;
  cross_check: { agree: boolean | null; overridden: boolean; detector: string | null } | null;
  cost_usd: number; latency_ms: number | null; turns: number | null; model_calls: number;
}

const bEvents = (b: RunBundle, kind: string) => b.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])) as Record<string, unknown>);

function judge(c: Case, gold: string | null, ownershipCited: Set<string>, disposition: string | null) {
  const human = disposition === null || disposition === "needs_human";
  const flagged = gold !== null && ownershipCited.has(gold) && !human;
  const outcome: Outcome = flagged ? "flagged" : human ? "needs_human" : "cleared";
  const issue = c.truth === "issue";
  const false_flag = !human && ownershipCited.size > 0 && (!issue || !ownershipCited.has(gold!));
  return { outcome, false_clear: issue && outcome === "cleared", false_flag, correct: issue ? flagged : !human && ownershipCited.size === 0 };
}

/** One case's outcome in one arm's bundle (one deal per bundle). */
export function caseArm(c: Case, arm: "off" | "on", b: RunBundle, world: World): CaseArm {
  const deal = world.deal(c.deal_id)!;
  const policy62 = `policy:${deal.issuer_id}#6.2`;
  const rule31 = `${RESTRICTED_RULE.doc_id}#${RESTRICTED_RULE.section}`;
  const gold = c.rule === "6.2" ? policy62 : c.rule === "3.1" ? rule31 : null;
  const t9 = b.findings.filter((f) => f.entity === c.deal_id && f.issue_type === "T9");
  const cites = (f: (typeof t9)[number]) => f.citation.map((x) => `${x.doc_id}#${x.section}`);
  const ownershipCited = new Set(t9.flatMap(cites).filter((x) => x === policy62 || x === rule31));
  const disps = bEvents(b, "check_disposition").filter((d) => d.check_id === T9_CHECK);
  const final = (disps.at(-1)?.outcome as string | undefined) ?? null;
  const own = disps.filter((d) => !CROSS_CHECK.test(String(d.note ?? "")));
  const agentDisp = (own.at(-1)?.outcome as string | undefined) ?? null;
  const oc = bEvents(b, "ownership_check")[0] as { agree: boolean | null; overridden: boolean; detector: { kind: string; rule: string | null } } | undefined;
  const ownership = t9.filter((f) => cites(f).some((x) => x === policy62 || x === rule31));
  const end = b.events.find((e) => e.event === "entity.end" && e.entity === c.deal_id);
  const totals = b.run.totals as { cost_usd?: number; cost_unknown_usd?: number; model_calls?: number } | undefined;
  return {
    case_id: c.case_id, kind: c.kind, truth: c.truth, arm, run_id: String(b.run.run_id),
    ...judge(c, gold, ownershipCited, final),
    agent: { ...judge(c, gold, ownershipCited, agentDisp), disposition: agentDisp },
    disposition: final, cited: [...ownershipCited].sort(), other_t9: t9.length - ownership.length,
    evidence_valid: ownership.length ? ownership.every((f) => checkFinding(world, f).valid) : null,
    cross_check: oc ? { agree: oc.agree, overridden: oc.overridden, detector: oc.detector.rule ?? oc.detector.kind } : null,
    cost_usd: (totals?.cost_usd ?? 0) + (totals?.cost_unknown_usd ?? 0),
    latency_ms: end ? Number(end.attributes["clarity.latency_ms"]) : null,
    turns: (bEvents(b, "coverage")[0]?.turns as number | undefined) ?? null,
    model_calls: totals?.model_calls ?? 0,
  };
}

const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null; };

function counts(rows: CaseArm[]) {
  const pos = rows.filter((r) => r.truth === "issue"), neg = rows.filter((r) => r.truth === "clean");
  const n = (xs: CaseArm[], f: (r: CaseArm) => boolean) => xs.filter(f).length;
  return {
    cases: rows.length, positives: pos.length, clean: neg.length,
    false_clears: n(pos, (r) => r.false_clear), false_flags: n(rows, (r) => r.false_flag), correct: n(rows, (r) => r.correct),
    flagged_positives: n(pos, (r) => r.outcome === "flagged"), needs_human_positives: n(pos, (r) => r.outcome === "needs_human"), needs_human_clean: n(neg, (r) => r.outcome === "needs_human"),
    agent_view: { false_clears: n(pos, (r) => r.agent.false_clear), false_flags: n(rows, (r) => r.agent.false_flag), correct: n(rows, (r) => r.agent.correct), needs_human: n(rows, (r) => r.agent.outcome === "needs_human") },
    cross_check: { runs: n(rows, (r) => r.cross_check !== null), agree: n(rows, (r) => r.cross_check?.agree === true), disagree: n(rows, (r) => r.cross_check?.agree === false), not_compared: n(rows, (r) => r.cross_check?.agree === null), overridden: n(rows, (r) => Boolean(r.cross_check?.overridden)) },
    non_ownership_t9_findings: rows.reduce((a, r) => a + r.other_t9, 0),
    ownership_findings_evidence_invalid: n(rows, (r) => r.evidence_valid === false),
    cost_usd: Math.round(rows.reduce((a, r) => a + r.cost_usd, 0) * 1e6) / 1e6,
    latency_ms: { p50: pct(rows.flatMap((r) => (r.latency_ms === null ? [] : [r.latency_ms])), 0.5), p95: pct(rows.flatMap((r) => (r.latency_ms === null ? [] : [r.latency_ms])), 0.95) },
    turns_mean: rows.length ? Math.round((rows.reduce((a, r) => a + (r.turns ?? 0), 0) / rows.length) * 100) / 100 : null,
    model_calls: rows.reduce((a, r) => a + r.model_calls, 0),
  };
}

/** Pairs, counts and tests for one phase's bundles. Only complete pairs are analysed. */
export function analyze(cases: Case[], bundles: RunBundle[], world: World, split: string) {
  const byKey = new Map<string, RunBundle>();
  for (const b of bundles.filter((x) => x.run.split === split).sort((a, c) => String(a.run.started_at).localeCompare(String(c.run.started_at)))) {
    const entity = b.events.find((e) => e.event === "entity.start")?.entity ?? "";
    byKey.set(`${b.run.prototype}|${entity}`, b);
  }
  const pairs = cases.flatMap((c) => {
    const off = byKey.get(`${ARMS.off.id}|${c.deal_id}`), on = byKey.get(`${ARMS.on.id}|${c.deal_id}`);
    return off && on ? [{ c, off: caseArm(c, "off", off, world), on: caseArm(c, "on", on, world) }] : [];
  });
  const pos = pairs.filter((p) => p.c.truth === "issue");
  const off = pairs.map((p) => p.off), on = pairs.map((p) => p.on);
  const byKind = (rows: CaseArm[]) => Object.fromEntries([...new Set(rows.map((r) => r.kind))].sort().map((k) => [k, { n: rows.filter((r) => r.kind === k).length, flagged: rows.filter((r) => r.kind === k && r.outcome === "flagged").length, needs_human: rows.filter((r) => r.kind === k && r.outcome === "needs_human").length, cleared: rows.filter((r) => r.kind === k && r.outcome === "cleared").length, false_flags: rows.filter((r) => r.kind === k && r.false_flag).length }]));
  return {
    schema: "clarity-ownership-route-analysis/v1", split, cases_expected: cases.length, complete_pairs: pairs.length, partial: pairs.length < cases.length,
    off: counts(off), on: counts(on),
    tests: {
      H1_false_clears: { over: pos.length, ...mcnemar(pos.map((p) => p.on.false_clear), pos.map((p) => p.off.false_clear)), note: "only_first = false clear with the flag on only; only_second = with the flag off only" },
      H2_false_flags: { over: pairs.length, ...mcnemar(pairs.map((p) => p.on.false_flag), pairs.map((p) => p.off.false_flag)), note: "only_first = false flag with the flag on only" },
      correct: { over: pairs.length, ...mcnemar(pairs.map((p) => p.on.correct), pairs.map((p) => p.off.correct)), note: "only_first = correct with the flag on only" },
      agent_view: {
        false_clears: { over: pos.length, ...mcnemar(pos.map((p) => p.on.agent.false_clear), pos.map((p) => p.off.agent.false_clear)) },
        false_flags: { over: pairs.length, ...mcnemar(pairs.map((p) => p.on.agent.false_flag), pairs.map((p) => p.off.agent.false_flag)) },
        correct: { over: pairs.length, ...mcnemar(pairs.map((p) => p.on.agent.correct), pairs.map((p) => p.off.agent.correct)) },
      },
    },
    by_kind: { off: byKind(off), on: byKind(on) },
    cases: pairs.map((p) => ({ case_id: p.c.case_id, kind: p.c.kind, truth: p.c.truth, off: p.off, on: p.on })),
  };
}

/**
 * The visible-test run's route and cross-check, as counts only (no deal ids: CONTRIBUTING's rule on visible-test
 * per-item results). The T9 score itself comes from the standard scorer (scripts/score.ts).
 */
export function visibleSummary(b: RunBundle) {
  const routes = bEvents(b, "ownership_route") as { buyer_node: string | null; units: string[]; detector: { kind: string } }[];
  const checks = bEvents(b, "ownership_check") as { agree: boolean | null; overridden: boolean; agent: { disposition: string | null; cited: string[] }; detector: { kind: string } }[];
  const n = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;
  const totals = b.run.totals as { cost_usd?: number; cost_unknown_usd?: number; model_calls?: number; entities?: number } | undefined;
  return {
    run_id: b.run.run_id, split: b.run.split, deals: totals?.entities ?? null, cost_usd: (totals?.cost_usd ?? 0) + (totals?.cost_unknown_usd ?? 0), model_calls: totals?.model_calls ?? 0,
    route: { deals: routes.length, buyer_in_graph: n(routes, (r) => r.buyer_node !== null), with_records: n(routes, (r) => r.units.length > 0), detector: { competitor: n(routes, (r) => r.detector.kind === "competitor"), restricted: n(routes, (r) => r.detector.kind === "restricted"), none: n(routes, (r) => r.detector.kind === "none") } },
    cross_check: { agree: n(checks, (c) => c.agree === true), disagree: n(checks, (c) => c.agree === false), not_compared: n(checks, (c) => c.agree === null), overridden: n(checks, (c) => c.overridden), agent_cited_ownership_rule: n(checks, (c) => c.agent.cited.length > 0) },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags, positional } = parseArgs();
  const phase = String(flags.phase);
  if (phase === "visible") {
    if (positional.length !== 1 || typeof flags.out !== "string") { console.error("--phase visible <bundle dir> --out <file>"); process.exit(2); }
    const out = visibleSummary(loadBundle(resolve(positional[0])));
    const path = resolve(REPO_ROOT, flags.out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out));
    process.exit(0);
  }
  if (phase !== "smoke" && phase !== "test") { console.error("--phase smoke, test or visible"); process.exit(2); }
  if (typeof flags.data !== "string" || typeof flags.out !== "string") { console.error("--data <dir> and --out <file> are required"); process.exit(2); }
  const data = resolve(flags.data);
  const runs = typeof flags.runs === "string" ? resolve(flags.runs) : join(data, "runs");
  const { fx } = loadRound3();
  const cases = phase === "smoke" ? SMOKE_CASES.map((id) => fx.cases.find((c) => c.case_id === id)!) : fx.cases.filter((c) => c.split === "test").sort((a, b) => a.deal_id.localeCompare(b.deal_id));
  const world = loadWorld({ dir: join(data, "world-cases") });
  const out = analyze(cases, listBundles(runs).map(loadBundle), world, SPLITS[phase]);
  const path = resolve(REPO_ROOT, flags.out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
  const line = (k: "off" | "on") => `${k.padEnd(3)} false clears ${out[k].false_clears}/${out[k].positives}, false flags ${out[k].false_flags}/${out[k].cases}, correct ${out[k].correct}/${out[k].cases}, needs_human ${out[k].needs_human_positives} pos + ${out[k].needs_human_clean} clean, overridden ${out[k].cross_check.overridden}, $${out[k].cost_usd.toFixed(4)}`;
  console.log(`${phase}: ${out.complete_pairs} of ${out.cases_expected} pairs${out.partial ? " (partial)" : ""}\n${line("off")}\n${line("on")}\nH1 p=${out.tests.H1_false_clears.p_sci} (on-only ${out.tests.H1_false_clears.only_first}, off-only ${out.tests.H1_false_clears.only_second}); H2 p=${out.tests.H2_false_flags.p_sci}; correct p=${out.tests.correct.p_sci}\n-> ${path}`);
}
