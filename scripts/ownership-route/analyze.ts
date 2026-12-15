/**
 * The ownership route's analysis ($0; docs/evaluation/ownership-route-prereg.md, "Measures" and "Tests"). Reads the
 * run bundles of one phase, pairs each case's flag-off and flag-on runs, and writes the per-case outcomes, the
 * counts, the exact McNemar tests, and cost, latency and turns.
 *
 *   npx tsx scripts/ownership-route/analyze.ts --data <dir> --phase test --out eval/graph/ownership-route/recount-test.json
 *
 * Version 2 (after the review of the measured round; docs/evaluation/ownership-route.md, "Recount"). The registered
 * analysis (eval/graph/ownership-route/analysis-test.json, version 1) stays as it was written. Version 2 differs in:
 *   - credit: a hit needs an open T9 finding citing the gold section that the check's final finding_recorded closing
 *     links. A resolved finding, a no_issue closing, or a closing that links other findings is not a hit; an open
 *     ownership finding still counts toward false flags whatever the closing;
 *   - the agent's own view: its closing is the disposition before the cross-check's override, read from the
 *     structured events (the override is the last T9 disposition when ownership_check says overridden), not from
 *     the note's wording;
 *   - attempts: only complete attempts of this world and arm pair (run.ts attemptProblems). Of several complete
 *     attempts of one case and arm, the first pairs; every other attempt is listed with its cost;
 *   - evidence validity is checked with the registry records the run read (registryReads), as the scorer does.
 * After the second review: an attempt must also be this round's configuration, the expected deal and a whole run
 * (attemptProblems); a complete attempt whose case has no complete partner is listed under unpaired_complete (when
 * there is one), and all spend must equal paired plus unpaired spend to the microdollar. Scripted stand-in runs
 * (run.ts --mock) are analysed only with --mock, which reads <data>/runs-mock and labels the output mock.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkFinding } from "../../src/findings/evidence.js";
import type { Finding } from "../../src/findings/schema.js";
import { registryReads, RESTRICTED_RULE } from "../../src/graph/ownership.js";
import { B_JSON, B_KIND } from "../../src/prototypes/proto-b/state.js";
import type { RunBundle } from "../../src/scorer/score.js";
import { REPO_ROOT, loadSplits, loadWorldData } from "../../src/world/load-node.js";
import type { World } from "../../src/world/world.js";
import { bundleSpendUsd, listBundles, loadBundle, parseArgs } from "../lib/common.js";
import type { Case } from "../graph3/fixture.js";
import { mcnemar } from "../graph3/score.js";
import { ARMS, SMOKE_CASES, SPLITS, attemptProblems, worldAt, type AttemptSpec } from "./run.js";
import { buildOwnershipWorld, loadRound3 } from "./world.js";

const T9_CHECK = "issuer_restrictions";
export type Outcome = "flagged" | "needs_human" | "cleared";
type Closing = { outcome: string; finding_ids: string[] } | null;

export interface CaseArm {
  case_id: string; kind: string; truth: "issue" | "clean"; arm: "off" | "on"; run_id: string;
  outcome: Outcome; false_clear: boolean; false_flag: boolean; correct: boolean;
  /** The same three, on the agent's own disposition before the cross-check (flag off: the final one). */
  agent: { outcome: Outcome; false_clear: boolean; false_flag: boolean; correct: boolean; disposition: string | null; contradiction: boolean };
  /** cited: the ownership sections of the open T9 findings the final closing links (what is credited). */
  disposition: string | null; cited: string[]; other_t9: number; evidence_valid: boolean | null;
  /** T9 findings by disposition; ownership_*: those citing 6.2 of the deal's policy or FIRM-KYC 3.1. */
  t9: { open: number; resolved: number; ownership_open: number; ownership_resolved: number };
  cross_check: { agree: boolean | null; overridden: boolean; detector: string | null; failed: string | null; contradiction: string | null } | null;
  cost_usd: number; latency_ms: number | null; turns: number | null; model_calls: number;
}

const bEvents = (b: RunBundle, kind: string) => b.events.filter((e) => e.event === "log" && e.attributes[B_KIND] === kind).map((e) => JSON.parse(String(e.attributes[B_JSON])) as Record<string, unknown>);

/** A closing contradicts the run's own T9 finding: finding_recorded linking no open T9 finding, or no_issue with one open. */
const contradicts = (d: Closing, open: Finding[]) =>
  Boolean(d && ((d.outcome === "finding_recorded" && !open.some((f) => d.finding_ids.includes(f.finding_id!))) || (d.outcome === "no_issue" && open.length > 0)));

function judge(c: Case, gold: string | null, d: Closing, open: Finding[], own: (f: Finding) => string[]) {
  const human = !d || d.outcome === "needs_human";
  const credited = new Set(d?.outcome === "finding_recorded" ? open.filter((f) => d.finding_ids.includes(f.finding_id!)).flatMap(own) : []);
  const openOwn = new Set(open.flatMap(own));
  const flagged = !human && gold !== null && credited.has(gold);
  const outcome: Outcome = flagged ? "flagged" : human ? "needs_human" : "cleared";
  const issue = c.truth === "issue";
  const false_flag = !human && openOwn.size > 0 && (!issue || !openOwn.has(gold!));
  return { outcome, false_clear: issue && outcome === "cleared", false_flag, correct: issue ? flagged : !human && openOwn.size === 0, credited };
}

/** One case's outcome in one arm's bundle (one deal per bundle). */
export function caseArm(c: Case, arm: "off" | "on", b: RunBundle, world: World): CaseArm {
  const deal = world.deal(c.deal_id)!;
  const policy62 = `policy:${deal.issuer_id}#6.2`;
  const rule31 = `${RESTRICTED_RULE.doc_id}#${RESTRICTED_RULE.section}`;
  const gold = c.rule === "6.2" ? policy62 : c.rule === "3.1" ? rule31 : null;
  const t9 = b.findings.filter((f) => f.entity === c.deal_id && f.issue_type === "T9");
  const own = (f: Finding) => f.citation.map((x) => `${x.doc_id}#${x.section}`).filter((x) => x === policy62 || x === rule31);
  const open = t9.filter((f) => f.disposition !== "resolved");
  const closing = (d: Record<string, unknown> | undefined): Closing => (d ? { outcome: String(d.outcome), finding_ids: (d.finding_ids as string[] | undefined) ?? [] } : null);
  const disps = bEvents(b, "check_disposition").filter((d) => d.check_id === T9_CHECK);
  const oc = bEvents(b, "ownership_check")[0] as { agree: boolean | null; overridden: boolean; failed?: string | null; contradiction?: string | null; agent: { disposition: string | null }; detector: { kind: string; rule: string | null } | null } | undefined;
  const final = closing(disps.at(-1));
  // The agent's own closing: the cross-check's override, when there is one, is the last T9 disposition.
  const agentClosing = oc?.overridden ? closing(disps.at(-2)) : final;
  if (oc && (agentClosing?.outcome ?? null) !== oc.agent.disposition) throw new Error(`${c.case_id} ${arm}: the agent's closing ${agentClosing?.outcome ?? "none"} is not the cross-check's ${oc.agent.disposition}`);
  const fin = judge(c, gold, final, open, own);
  const ag = judge(c, gold, agentClosing, open, own);
  const reads = registryReads(b.events).get(c.deal_id);
  const ownership = t9.filter((f) => own(f).length > 0);
  const end = b.events.find((e) => e.event === "entity.end" && e.entity === c.deal_id);
  const totals = b.run.totals as { cost_usd?: number; cost_unknown_usd?: number; model_calls?: number } | undefined;
  return {
    case_id: c.case_id, kind: c.kind, truth: c.truth, arm, run_id: String(b.run.run_id),
    outcome: fin.outcome, false_clear: fin.false_clear, false_flag: fin.false_flag, correct: fin.correct,
    agent: { outcome: ag.outcome, false_clear: ag.false_clear, false_flag: ag.false_flag, correct: ag.correct, disposition: agentClosing?.outcome ?? null, contradiction: contradicts(agentClosing, open) },
    disposition: final?.outcome ?? null, cited: [...fin.credited].sort(), other_t9: t9.length - ownership.length,
    evidence_valid: ownership.length ? ownership.every((f) => checkFinding(world, f, reads).valid) : null,
    t9: { open: open.length, resolved: t9.length - open.length, ownership_open: ownership.filter((f) => f.disposition !== "resolved").length, ownership_resolved: ownership.filter((f) => f.disposition === "resolved").length },
    cross_check: oc ? { agree: oc.agree, overridden: oc.overridden, detector: oc.detector ? oc.detector.rule ?? oc.detector.kind : null, failed: oc.failed ?? null, contradiction: oc.contradiction ?? null } : null,
    cost_usd: bundleSpendUsd(b.run as Parameters<typeof bundleSpendUsd>[0]),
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
    agent_view: { false_clears: n(pos, (r) => r.agent.false_clear), false_flags: n(rows, (r) => r.agent.false_flag), correct: n(rows, (r) => r.agent.correct), needs_human: n(rows, (r) => r.agent.outcome === "needs_human"), contradictory_closings: n(rows, (r) => r.agent.contradiction) },
    t9_findings: { open: rows.reduce((a, r) => a + r.t9.open, 0), resolved: rows.reduce((a, r) => a + r.t9.resolved, 0), ownership_open: rows.reduce((a, r) => a + r.t9.ownership_open, 0), ownership_resolved: rows.reduce((a, r) => a + r.t9.ownership_resolved, 0) },
    cross_check: { runs: n(rows, (r) => r.cross_check !== null), agree: n(rows, (r) => r.cross_check?.agree === true), disagree: n(rows, (r) => r.cross_check?.agree === false), not_compared: n(rows, (r) => r.cross_check?.agree === null), overridden: n(rows, (r) => Boolean(r.cross_check?.overridden)), read_failed: n(rows, (r) => Boolean(r.cross_check?.failed)), contradiction: n(rows, (r) => Boolean(r.cross_check?.contradiction)) },
    non_ownership_t9_findings: rows.reduce((a, r) => a + r.other_t9, 0),
    ownership_findings_evidence_invalid: n(rows, (r) => r.evidence_valid === false),
    cost_usd: Math.round(rows.reduce((a, r) => a + r.cost_usd, 0) * 1e6) / 1e6,
    latency_ms: { p50: pct(rows.flatMap((r) => (r.latency_ms === null ? [] : [r.latency_ms])), 0.5), p95: pct(rows.flatMap((r) => (r.latency_ms === null ? [] : [r.latency_ms])), 0.95) },
    turns_mean: rows.length ? Math.round((rows.reduce((a, r) => a + (r.turns ?? 0), 0) / rows.length) * 100) / 100 : null,
    model_calls: rows.reduce((a, r) => a + r.model_calls, 0),
  };
}

/**
 * Pairs, counts and tests for one phase's bundles. Only complete attempts of this world, round configuration and
 * arm pair, the first of each case and arm (by start time); every other attempt in the split is listed under
 * `attempts` with its cost: not complete, a later duplicate, or complete with no complete partner (unpaired_complete).
 * `mock`: analyse the scripted stand-in's runs (run.ts --mock) instead of real ones; the output says so.
 */
export function analyze(cases: Case[], bundles: RunBundle[], world: World, split: string, opts: { mock?: boolean } = {}) {
  const mock = opts.mock ?? false;
  const spec: AttemptSpec = { dataVersion: world.manifest.data_version, deals: cases.map((c) => c.deal_id), visible: false, mock };
  const cost = (b: RunBundle) => bundleSpendUsd(b.run as Parameters<typeof bundleSpendUsd>[0]);
  const byKey = new Map<string, RunBundle[]>();
  const rejected: { run_id: string; key: string; problems: string[]; cost_usd: number }[] = [];
  const inSplit = bundles.filter((x) => x.run.split === split).sort((a, c) => String(a.run.started_at).localeCompare(String(c.run.started_at)));
  for (const b of inSplit) {
    const key = `${String(b.run.prototype)}|${b.events.find((e) => e.event === "entity.start")?.entity ?? ""}`;
    const problems = attemptProblems(b, spec);
    if (problems.length) rejected.push({ run_id: String(b.run.run_id), key, problems, cost_usd: cost(b) });
    else byKey.set(key, [...(byKey.get(key) ?? []), b]);
  }
  const duplicates = [...byKey.entries()].flatMap(([key, bs]) => bs.slice(1).map((b) => ({ run_id: String(b.run.run_id), key, cost_usd: cost(b) })));
  const paired: RunBundle[] = [];
  const pairs = cases.flatMap((c) => {
    const off = byKey.get(`${ARMS.off.id}|${c.deal_id}`)?.[0], on = byKey.get(`${ARMS.on.id}|${c.deal_id}`)?.[0];
    if (!off || !on) return [];
    paired.push(off, on);
    return [{ c, off: caseArm(c, "off", off, world), on: caseArm(c, "on", on, world) }];
  });
  const singles = [...byKey.entries()].filter(([, bs]) => !paired.includes(bs[0])).map(([key, bs]) => ({ run_id: String(bs[0].run.run_id), key, cost_usd: cost(bs[0]) }));
  // Every attempt in the split is paired or listed exactly once, and the spend adds up to the microdollar.
  const micro = (x: number) => Math.round(x * 1e6);
  const unpaired = [...rejected, ...duplicates, ...singles];
  const ids = [...paired.map((b) => String(b.run.run_id)), ...unpaired.map((x) => x.run_id)];
  const all = inSplit.reduce((a, b) => a + micro(cost(b)), 0);
  const parts = paired.reduce((a, b) => a + micro(cost(b)), 0) + unpaired.reduce((a, x) => a + micro(x.cost_usd), 0);
  if (new Set(ids).size !== inSplit.length || ids.length !== inSplit.length || all !== parts) throw new Error(`attempts do not add up: ${inSplit.length} in the split, ${paired.length} paired and ${unpaired.length} listed; ${all} µ$ against ${parts} µ$`);
  const usd = (xs: { cost_usd: number }[]) => Math.round(xs.reduce((a, x) => a + x.cost_usd, 0) * 1e6) / 1e6;
  const pos = pairs.filter((p) => p.c.truth === "issue");
  const off = pairs.map((p) => p.off), on = pairs.map((p) => p.on);
  const byKind = (rows: CaseArm[]) => Object.fromEntries([...new Set(rows.map((r) => r.kind))].sort().map((k) => [k, { n: rows.filter((r) => r.kind === k).length, flagged: rows.filter((r) => r.kind === k && r.outcome === "flagged").length, needs_human: rows.filter((r) => r.kind === k && r.outcome === "needs_human").length, cleared: rows.filter((r) => r.kind === k && r.outcome === "cleared").length, false_flags: rows.filter((r) => r.kind === k && r.false_flag).length }]));
  return {
    schema: "clarity-ownership-route-analysis/v2", ...(mock ? { mock: true, note: "the agent's scripted stand-in (run.ts --mock), no model calls: a check of the pipeline, not a measurement" } : {}),
    split, cases_expected: cases.length, complete_pairs: pairs.length, partial: pairs.length < cases.length,
    // unpaired_complete is written only when there is one, so the archived recount (none) reads as before.
    attempts: { in_split: inSplit.length, paired: pairs.length * 2, not_complete: rejected, duplicates, ...(singles.length ? { unpaired_complete: singles } : {}), cost_usd_all: usd(inSplit.map((b) => ({ cost_usd: cost(b) }))), cost_usd_unpaired: usd(unpaired) },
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
  const routes = (bEvents(b, "ownership_route") as { buyer_node?: string | null; units?: string[]; failed?: string; detector?: { kind: string } }[]).filter((r) => !r.failed) as { buyer_node: string | null; units: string[]; detector: { kind: string } }[];
  const failedReads = bEvents(b, "ownership_route").filter((r) => r.failed).length;
  const checks = bEvents(b, "ownership_check") as { agree: boolean | null; overridden: boolean; contradiction?: string | null; agent: { disposition: string | null; cited: string[] }; detector: { kind: string } | null }[];
  const n = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;
  const totals = b.run.totals as { cost_usd?: number; cost_unknown_usd?: number; model_calls?: number; entities?: number } | undefined;
  return {
    run_id: b.run.run_id, split: b.run.split, deals: totals?.entities ?? null, cost_usd: (totals?.cost_usd ?? 0) + (totals?.cost_unknown_usd ?? 0), model_calls: totals?.model_calls ?? 0,
    route: { deals: routes.length + failedReads, read_failed: failedReads, buyer_in_graph: n(routes, (r) => r.buyer_node !== null), with_records: n(routes, (r) => r.units.length > 0), detector: { competitor: n(routes, (r) => r.detector.kind === "competitor"), restricted: n(routes, (r) => r.detector.kind === "restricted"), none: n(routes, (r) => r.detector.kind === "none") } },
    cross_check: { agree: n(checks, (c) => c.agree === true), disagree: n(checks, (c) => c.agree === false), not_compared: n(checks, (c) => c.agree === null), overridden: n(checks, (c) => c.overridden), contradiction: n(checks, (c) => Boolean(c.contradiction)), agent_cited_ownership_rule: n(checks, (c) => c.agent.cited.length > 0) },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags, positional } = parseArgs();
  const phase = String(flags.phase);
  const mock = flags.mock === true;
  if (phase === "visible") {
    if (positional.length !== 1 || typeof flags.out !== "string") { console.error("--phase visible <bundle dir> --out <file> [--mock]"); process.exit(2); }
    const b = loadBundle(resolve(positional[0]));
    const { fx, links } = loadRound3();
    const problems = attemptProblems(b, { dataVersion: buildOwnershipWorld(loadWorldData(), fx, links, { deals: false }).manifest.data_version, deals: loadSplits()["visible-test"].deals.map((d) => `deal:${d}`), visible: true, mock });
    if (problems.length) { console.error(`not a complete visible-test attempt of this round: ${problems.join("; ")}`); process.exit(1); }
    const out = { ...(mock ? { mock: true } : {}), ...visibleSummary(b) };
    const path = resolve(REPO_ROOT, flags.out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out));
    process.exit(0);
  }
  if (phase !== "smoke" && phase !== "test") { console.error("--phase smoke, test or visible"); process.exit(2); }
  if (typeof flags.data !== "string" || typeof flags.out !== "string") { console.error("--data <dir> and --out <file> are required"); process.exit(2); }
  const data = resolve(flags.data);
  const runs = typeof flags.runs === "string" ? resolve(flags.runs) : join(data, mock ? "runs-mock" : "runs");
  const { fx } = loadRound3();
  const cases = phase === "smoke" ? SMOKE_CASES.map((id) => fx.cases.find((c) => c.case_id === id)!) : fx.cases.filter((c) => c.split === "test").sort((a, b) => a.deal_id.localeCompare(b.deal_id));
  const world = worldAt(join(data, "world-cases"), true);
  const out = analyze(cases, listBundles(runs).map(loadBundle), world, SPLITS[phase], { mock });
  const path = resolve(REPO_ROOT, flags.out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
  const line = (k: "off" | "on") => `${k.padEnd(3)} false clears ${out[k].false_clears}/${out[k].positives}, false flags ${out[k].false_flags}/${out[k].cases}, correct ${out[k].correct}/${out[k].cases}, needs_human ${out[k].needs_human_positives} pos + ${out[k].needs_human_clean} clean, overridden ${out[k].cross_check.overridden}, $${out[k].cost_usd.toFixed(4)}`;
  console.log(`${phase}: ${out.complete_pairs} of ${out.cases_expected} pairs${out.partial ? " (partial)" : ""}; ${out.attempts.not_complete.length} incomplete or mismatched and ${out.attempts.duplicates.length} duplicate attempts ($${out.attempts.cost_usd_unpaired.toFixed(4)})\n${line("off")}\n${line("on")}\nH1 p=${out.tests.H1_false_clears.p_sci} (on-only ${out.tests.H1_false_clears.only_first}, off-only ${out.tests.H1_false_clears.only_second}); H2 p=${out.tests.H2_false_flags.p_sci}; correct p=${out.tests.correct.p_sci}\n-> ${path}`);
}
