/**
 * Cross-reference round, measures, tests and the decision rule (docs/evaluation/xref-round-prereg.md,
 * sections 4 and 5). Offline, no model call. Reads eval/realism/xref-round/cite-<tag>.json (or its .stopped
 * file) and grades it with the router round's grader (router-round-report.ts gradeRecords: settled strict
 * and clause-level citations, rubric-v1.3 prose terms):
 *   real-rules (measure b): the settled key (real-rules-settled-key-v1.json) and the real-rules rubric;
 *   held-out (measure c): the frozen key and rubric (eval/realism/heldout/key.json, rubric.json).
 * Terms code cannot decide use the judge verdicts already cached (rubric/ or router-round/judge-cache.json);
 * no judge call is made, so a term still undecided counts as not stated and is listed apart, in both arms.
 *
 * Denominators: the citation, terms, "none" and cost measures count the graded questions (positives and
 * "none"; the scope-disputed ones are left out); the prompt-size and link counts (`xref`) count every record.
 * First-message coverage is recomputed from the records' section ids and the key used for grading: a section
 * counts when it is in the key's required set for a graded positive (firstMessageCoverage).
 *
 * The decision rule (pre-registration section 5) is applied only to the registered population, a full run
 * of both arms on all 63 committed questions, each graded once, with 3 draws (or 2 under the re-pricing
 * rule), that did not stop (decisionScope); a held-out run, an --only subset, a stopped run or a run with
 * another number of draws is reported and never decided. A question list that repeats an id is refused
 * before any statistic. "Recommend-on candidate" also needs the synthetic measure (a) to have passed as a
 * full reproduction with the registered 2 linked sections (synthetic-offline.json, from
 * xref-round-synthetic.ts; syntheticProblems, verdictOf).
 *
 *   npx tsx scripts/realism/xref-round-report.ts --tag main        # writes eval/realism/xref-round/summary-<tag>.json
 *   ... --tag <tag> --dir <folder>                                  # a run file elsewhere (a dry run)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";
import { RUBRIC_PATH } from "./build-rubric.js";
import { SETTLED_KEY_PATH, checkKey } from "./build-settled-key.js";
import type { HeldoutRow } from "./heldout/corpus.js";
import { HELDOUT_REPO_DIR } from "./heldout/lib.js";
import { REALISM_REPO_DIR } from "./lib.js";
import { completeSets } from "./retrieval-round-lib.js";
import type { Judge, RubricRow } from "./rubric-lib.js";
import { gradeRecords, measures, paired, testsOf, type Graded, type Rec } from "./router-round-report.js";

export const OUT_DIR = join(REPO_ROOT, "eval/realism/xref-round");
const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);

type XRec = Rec & { first_shown: string[]; first_message_chars: number; first_linked: { section: string; via: string; from: string }[]; linked_in_searches: number; searched_linked?: string[]; first_shown_hit: boolean | null; first_linked_hit: boolean | null; cited_linked: string[]; tokens: { input_uncached: number; cache_read: number; cache_write: number; output: number } };
type Run = { corpus: string; questions: string[]; arms: string[]; draws: number; stopped_before: string | null; split: string | null; scope: string | null; round_spend_usd: number; xref_max?: number; results: XRec[] };
type KeyRow = Pick<HeldoutRow, "grade" | "required" | "accepted">;
type CoverageRec = { qid: string; draw: number; first_shown: string[]; first_linked: { section: string }[] };

/**
 * First-message coverage of the key's required sections, on graded positives only, from section ids: how
 * many draws (and questions) had a required section among the keyword hits, among the linked sections, and
 * among the linked sections only (new coverage); and linked sections that are accepted but not required.
 */
export function firstMessageCoverage(recs: CoverageRec[], key: Map<string, KeyRow>) {
  const pos = recs.filter((r) => key.get(r.qid)?.grade === "positive");
  const req = (r: CoverageRec) => key.get(r.qid)!.required;
  const count = (rs: CoverageRec[]) => ({ draws: rs.length, questions: [...new Set(rs.map((r) => r.qid))].sort() });
  const shown = (r: CoverageRec) => r.first_shown.some((x) => req(r).includes(x));
  const linked = (r: CoverageRec) => r.first_linked.some((l) => req(r).includes(l.section));
  const acceptedOnly = (r: CoverageRec) => r.first_linked.some((l) => key.get(r.qid)!.accepted.includes(l.section) && !req(r).includes(l.section));
  const n = (c: { draws: number; questions: string[] }) => ({ draws: c.draws, questions: c.questions.length, qids: c.questions });
  return {
    population: "graded positives: draws and questions",
    positive_draws: pos.length, positive_questions: new Set(pos.map((r) => r.qid)).size,
    keyword_hits_hold_a_required_section: (({ draws, questions }) => ({ draws, questions: questions.length }))(count(pos.filter(shown))),
    linked_sections_hold_a_required_section: n(count(pos.filter(linked))),
    linked_sections_newly_cover_a_required_section: n(count(pos.filter((r) => linked(r) && !shown(r)))),
    linked_sections_accepted_but_not_required: n(count(pos.filter(acceptedOnly))),
  };
}

/** The registered number of linked sections (pre-registration section 3) and of draws per arm (section 4.2: 3, or 2 under the re-pricing rule of section 6). */
export const REGISTERED_XREF_MAX = 2;
export const REGISTERED_DRAWS = [3, 2];

/**
 * Why the decision rule does not apply to this run, or null when it is the registered population: both
 * arms, 3 or 2 draws, not stopped, and the graded questions (`questions`: the distinct ids of the graded
 * records) exactly the committed ones, compared in both directions.
 */
export function decisionScope(run: Pick<Run, "corpus" | "questions" | "arms" | "split" | "draws" | "stopped_before">, registered: string[], tag: string): string | null {
  if (run.split === "smoke" || tag.startsWith("smoke")) return "smoke: not measured";
  if (run.corpus !== "real-rules") return "a held-out run is reported, never decided (pre-registration sections 4.3 and 5)";
  if ([...run.arms].sort().join() !== "C0,XR") return "the decision needs both arms, C0 and XR";
  if (run.stopped_before !== null) return `the run stopped before ${run.stopped_before}; its complete questions are reported, never decided (pre-registration, stopping rule)`;
  if (!REGISTERED_DRAWS.includes(run.draws)) return `${run.draws} draw${run.draws === 1 ? "" : "s"} per arm; the decision needs 3, or 2 under the re-pricing rule`;
  const got = new Set(run.questions), want = new Set(registered);
  if (got.size !== run.questions.length) return "the graded questions repeat an id";
  const missing = [...want].filter((q) => !got.has(q)), extra = [...got].filter((q) => !want.has(q));
  if (missing.length || extra.length) return `not the registered population: ${got.size} questions graded, ${missing.length} of the ${want.size} committed ones missing and ${extra.length} not among them (an --only subset is never decided)`;
  return null;
}

export const SYNTHETIC_SCHEMA = "clarity-xref-round-synthetic-offline/v1";
/** Why synthetic-offline.json is not a passing full reproduction of measure (a) with the registered link count; empty when it is. */
export function syntheticProblems(s: unknown): string[] {
  if (s === null || typeof s !== "object") return ["the synthetic measure (a) has no result (synthetic-offline.json)"];
  const x = s as { schema?: unknown; passes?: unknown; xref_max?: unknown; problems?: unknown; splits?: Record<string, unknown> | null };
  const p: string[] = [];
  if (x.schema !== SYNTHETIC_SCHEMA) p.push(`the synthetic measure (a) has schema ${JSON.stringify(x.schema)}, not ${SYNTHETIC_SCHEMA}`);
  if (x.xref_max !== REGISTERED_XREF_MAX) p.push(`the synthetic measure (a) ran ${JSON.stringify(x.xref_max)} linked sections, not the registered ${REGISTERED_XREF_MAX}`);
  if (x.passes !== true) p.push(`the synthetic measure (a) did not pass (passes ${JSON.stringify(x.passes)})`);
  if (!Array.isArray(x.problems) || x.problems.length) p.push("the synthetic measure (a) lists problems");
  for (const split of ["dev", "visible-test"]) if (!x.splits || typeof x.splits[split] !== "object" || x.splits[split] === null) p.push(`the synthetic measure (a) has no ${split} split`);
  return p;
}

/** The registered verdict from the six conditions, with "recommend-on candidate" only when this run used the registered link count and measure (a) passed as a full reproduction with it. */
export function verdictOf(cond: Record<string, { pass: boolean }>, synthetic: unknown, xrefMax: unknown): string {
  const failed = Object.entries(cond).filter(([k, c]) => k !== "1_primary" && !c.pass).map(([k]) => k);
  if (failed.length) return `harm (${failed.join(", ")})`;
  if (!cond["1_primary"].pass) return "no clear win";
  if (xrefMax !== REGISTERED_XREF_MAX) return `not a recommend-on candidate: this run used ${JSON.stringify(xrefMax)} linked sections, not the registered ${REGISTERED_XREF_MAX}`;
  const probs = syntheticProblems(synthetic);
  if (probs.length) return `not a recommend-on candidate: ${probs.join("; ")}`;
  return "recommend-on candidate";
}

/** The sections of a record's faithful citations that were linked in its first message; and, when given, also those appended to its searches. */
export function citedLinked(r: { first_linked: { section: string }[]; cited?: { section: string; faithful: boolean }[] }, searched: string[] = []): string[] {
  return (r.cited ?? []).filter((c) => c.faithful && (r.first_linked.some((l) => l.section === c.section) || searched.includes(c.section))).map((c) => c.section);
}

export function report(tag: string, dir = OUT_DIR) {
  const full = join(dir, `cite-${tag}.json`), stopped = join(dir, `cite-${tag}.stopped.json`);
  if (existsSync(full) && existsSync(stopped)) throw new Error(`both ${full} and ${stopped} exist; move the older aside`);
  const runFile = existsSync(full) ? full : stopped;
  const run = JSON.parse(readFileSync(runFile, "utf8")) as Run;
  // Refused before any statistic: a repeated id would pair the same question twice (and could stand in for a missing one).
  const repeated = [...new Set(run.questions.filter((q, i) => run.questions.indexOf(q) !== i))];
  if (repeated.length) throw new Error(`the run's question list repeats ${repeated.join(", ")}`);
  if (!Number.isInteger(run.draws) || run.draws < 1) throw new Error(`the run's draws per arm is ${JSON.stringify(run.draws)}, not a whole number of at least 1`);
  const heldout = run.corpus === "heldout";
  let keyRows: HeldoutRow[];
  if (heldout) keyRows = (JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "key.json"), "utf8")) as { questions: HeldoutRow[] }).questions;
  else {
    const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { questions: HeldoutRow[] };
    const problems = checkKey(key as unknown as Parameters<typeof checkKey>[0]);
    if (problems.length) throw new Error(`the settled key does not match its own provenance:\n${problems.join("\n")}`);
    keyRows = key.questions;
  }
  const key = new Map(keyRows.map((r) => [r.qid, r]));
  const rubricFile = heldout ? join(HELDOUT_REPO_DIR, "rubric.json") : RUBRIC_PATH;
  const rubric = new Map((JSON.parse(readFileSync(rubricFile, "utf8")) as { questions: RubricRow[] }).questions.map((r) => [r.qid, r]));
  const cacheFile = heldout ? join(REALISM_REPO_DIR, "router-round", "judge-cache.json") : join(REALISM_REPO_DIR, "rubric", "judge-cache.json");
  const cache = existsSync(cacheFile) ? (JSON.parse(readFileSync(cacheFile, "utf8")).verdicts as Record<string, { field: number | null }>) : {};
  const judge: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);

  const draws = Array.from({ length: run.draws }, (_, i) => i + 1);
  const sets = completeSets(run.results, run.questions, run.arms, draws, run.stopped_before !== null);
  if (sets.refuse) throw new Error(`the run's records are not a complete paired set: ${sets.refuse}`);
  const kept = new Set(sets.kept);
  const recs = run.results.filter((r) => kept.has(r.qid));
  const gs = gradeRecords(recs, key, rubric, judge, []);
  const byArm = (arm: string, f: (g: Graded) => boolean = () => true) => gs.filter((g) => g.rec.arm === arm && f(g));
  const measured = (g: Graded) => g.grade !== "scope_disputed";
  const xref = (gs: Graded[]) => {
    const rs = gs.map((g) => g.rec as XRec);
    const chars = rs.map((r) => r.first_message_chars);
    return {
      first_message_chars_mean: chars.length ? Math.round(sum(chars) / chars.length) : null,
      input_tokens_per_question: rs.length ? Math.round(sum(rs.map((r) => r.tokens.input_uncached + r.tokens.cache_read + r.tokens.cache_write)) / rs.length) : null,
      first_message_with_links: rs.filter((r) => r.first_linked.length).length,
      first_linked_sections: sum(rs.map((r) => r.first_linked.length)),
      linked_in_searches: sum(rs.map((r) => r.linked_in_searches)),
      cited_a_linked_section: rs.filter((r) => citedLinked(r).length).length,
      cited_a_linked_section_by_grade: Object.fromEntries(["positive", "none", "scope_disputed"].map((g) => {
        const x = gs.filter((y) => y.grade === g && citedLinked(y.rec as XRec).length);
        return [g, { draws: x.length, questions: [...new Set(x.map((y) => y.rec.qid))].sort() }];
      })),
      cited_a_linked_section_counts: "first-message links: faithful citations of a section in first_linked, on every record format",
      // Only when every record lists its search-appended sections; the round's paid records do not.
      cited_a_linked_section_incl_searches: rs.every((r) => Array.isArray(r.searched_linked)) ? rs.filter((r) => citedLinked(r, r.searched_linked).length).length : null,
      first_message_coverage: firstMessageCoverage(rs, key),
    };
  };
  const positives = sets.kept.filter((q) => key.get(q)!.grade === "positive");
  const nones = sets.kept.filter((q) => key.get(q)!.grade === "none");
  // Each kept question once per arm and draw: the graded counts must be the distinct questions times the draws.
  for (const arm of run.arms) for (const [grade, qs] of [["positive", positives], ["none", nones]] as const) {
    const n = byArm(arm, (g) => g.grade === grade).length;
    if (n !== qs.length * run.draws) throw new Error(`${arm}: ${n} ${grade} records, not ${qs.length} questions x ${run.draws} draws`);
  }
  const table: Record<string, Record<string, unknown>> = {};
  for (const arm of run.arms) {
    table[arm] = { overall: { ...measures(byArm(arm, measured)), xref: xref(byArm(arm)) } };
    for (const k of ["rofr", "assignment", "change_of_control", "cosale"].filter((k) => recs.some((r) => r.kind === k))) table[arm][k] = measures(byArm(arm, (g) => measured(g) && g.rec.kind === k));
    table[arm].per_draw_terms_complete = draws.map((d) => byArm(arm, (g) => g.grade === "positive" && g.rec.draw === d && Boolean(g.complete)).length);
    table[arm].per_draw_strict = draws.map((d) => byArm(arm, (g) => g.grade === "positive" && g.rec.draw === d && g.strict).length);
    table[arm].per_draw = draws.map((d) => ({ draw: d, ...measures(byArm(arm, (g) => measured(g) && g.rec.draw === d)) }));
    table[arm].undecided_terms = byArm(arm).filter((g) => g.undecided.length).map((g) => ({ qid: g.rec.qid, draw: g.rec.draw, terms: g.undecided }));
  }
  let tests: Record<string, unknown> | null = null, decision: Record<string, unknown> | null = null;
  if (run.arms.includes("XR") && run.arms.includes("C0")) {
    const complete = paired(gs, positives, (g) => Boolean(g.complete), "XR", "C0");
    const strict = paired(gs, positives, (g) => g.strict, "XR", "C0");
    const clause = paired(gs, positives, (g) => g.clause, "XR", "C0");
    const none = paired(gs, nones, (g) => g.correctNone, "XR", "C0");
    const primary = testsOf(complete), s = testsOf(strict);
    tests = { primary_terms_complete: { population: `${positives.length} graded positives`, ...primary }, settled_strict: s, settled_clause: testsOf(clause), correct_none: testsOf(none),
      per_question: complete.filter((x, i) => x.d || strict[i].d).map((x) => ({ ...x, strict_d: strict.find((y) => y.qid === x.qid)!.d })) };
    const X = (table.XR.overall as ReturnType<typeof measures>), C = (table.C0.overall as ReturnType<typeof measures>);
    const ratio = X.usd_per_question! / C.usd_per_question!;
    const cond = {
      "1_primary": { pass: primary.sum_d > 0 && primary.signflip_p < 0.05, detail: `sum d ${primary.sum_d}, exact sign-flip p ${primary.signflip_p.toPrecision(3)}; complete draws XR ${X.positives.terms_complete} vs C0 ${C.positives.terms_complete} of ${X.positives.draws}` },
      "2_no_citation_loss": { pass: !(s.sum_d < 0 && s.signflip_p < 0.05), detail: `settled strict XR ${X.positives.strict} vs C0 ${C.positives.strict} of ${X.positives.draws}; sum d ${s.sum_d}, sign-flip p ${s.signflip_p.toPrecision(3)}` },
      "3_no_invented_answers": { pass: X.none.correct_none >= C.none.correct_none - 1, detail: `correct none XR ${X.none.correct_none} vs C0 ${C.none.correct_none} of ${X.none.draws}` },
      "4_no_new_false_citations": { pass: X.unfaithful_citations <= C.unfaithful_citations + 3, detail: `unfaithful citations XR ${X.unfaithful_citations} vs C0 ${C.unfaithful_citations}` },
      "5_no_new_off_label_citations": { pass: X.positives.off_label <= C.positives.off_label + 5, detail: `off-label citations XR ${X.positives.off_label} vs C0 ${C.positives.off_label}` },
      "6_cost": { pass: ratio <= 1.5, detail: `$/question XR ${X.usd_per_question} vs C0 ${C.usd_per_question} = ${ratio.toFixed(2)}x` },
    };
    const refused = decisionScope({ ...run, questions: [...new Set(recs.map((r) => r.qid))] }, keyRows.map((r) => r.qid), tag);
    const synFile = join(dir, "synthetic-offline.json");
    const synthetic = existsSync(synFile) ? (JSON.parse(readFileSync(synFile, "utf8")) as { passes?: unknown; xref_max?: unknown }) : null;
    decision = refused
      ? { verdict: `not decided: ${refused}`, conditions: null }
      : { conditions: cond, synthetic: synthetic ? { file: synFile.replaceAll(`${REPO_ROOT}/`, ""), passes: synthetic.passes, xref_max: synthetic.xref_max } : null, verdict: verdictOf(cond, synthetic, run.xref_max),
        ...(run.draws === 2 ? { draws: "2 draws: the registered fallback, valid only when the smoke run's re-pricing (pre-registration section 6) called for it; this report does not check that pricing" } : {}) };
  }
  // Measure (c) tier 2 (pre-registration section 4.3): a flag-on-only held-out run is set beside the router round's
  // three recorded C0 draws on the same questions, graded the same way. Descriptive: not concurrent, no test.
  let recordedControl: Record<string, unknown> | null = null;
  if (heldout && run.arms.join() === "XR") {
    const rrFile = join(REALISM_REPO_DIR, "router-round", "cite-main.json");
    const rr = JSON.parse(readFileSync(rrFile, "utf8")) as { draws: number; results: XRec[] };
    const c0 = rr.results.filter((r) => r.arm === "C0" && kept.has(r.qid));
    const cg = gradeRecords(c0, key, rubric, judge, []);
    const perDraw = (g: Graded[], d: number) => {
      const x = g.filter((y) => y.rec.draw === d && measured(y));
      const m = measures(x);
      return { draw: d, terms_complete: m.positives.terms_complete, strict: m.positives.strict, positives: m.positives.draws, correct_none: m.none.correct_none, none: m.none.draws, off_label: m.positives.off_label, unfaithful: m.unfaithful_citations, usd_per_question: m.usd_per_question };
    };
    recordedControl = {
      source: rrFile.replaceAll(`${REPO_ROOT}/`, ""), note: "the router round's C0 (same harness; its first messages, re-rendered with this runner's C0 template, match their saved lengths and keyword hits, a reconstruction: the bytes sent were not saved), recorded earlier: not a concurrent control",
      C0_recorded: Array.from({ length: rr.draws }, (_, i) => perDraw(cg, i + 1)),
      XR: draws.map((d) => perDraw(gs, d)),
      questions_recorded: new Set(c0.map((r) => r.qid)).size,
    };
  }
  return {
    schema: "clarity-xref-round-summary/v1", tag, run_file: runFile.replaceAll(`${REPO_ROOT}/`, ""), corpus: run.corpus, split: run.split, scope: run.scope, stopped_before: run.stopped_before,
    key: heldout ? "eval/realism/heldout/key.json (frozen)" : "eval/realism/real-rules-settled-key-v1.json (settled)", rubric: rubricFile.replaceAll(`${REPO_ROOT}/`, ""),
    kept_questions: sets.kept.length, dropped_questions: sets.dropped, population: { graded_positives: positives.length, none: nones.length, disputed: sets.kept.length - positives.length - nones.length },
    round_spend_usd_at_write: run.round_spend_usd, judge_cache_entries_read: Object.keys(cache).length,
    denominators: "citations, terms, none, cost, latency and behaviour: graded questions only (positives and none; scope-disputed left out); xref prompt-size and link counts: every record; first_message_coverage: graded positives",
    measures: table, tests, decision, recorded_control: recordedControl,
  };
}

function cli() {
  const { flags } = parseArgs();
  const tag = typeof flags.tag === "string" ? flags.tag : "main";
  const dir = typeof flags.dir === "string" ? flags.dir : OUT_DIR;
  const out = report(tag, dir);
  const file = join(dir, `summary-${tag}.json`);
  writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
  for (const [arm, t] of Object.entries(out.measures)) {
    const o = t.overall as ReturnType<typeof measures> & { xref: Record<string, unknown> };
    console.log(`${arm.padEnd(3)} complete ${o.positives.terms_complete}/${o.positives.draws} terms ${o.positives.terms_stated}/${o.positives.terms_of} (undecided ${o.positives.terms_undecided}) strict ${o.positives.strict} clause ${o.positives.clause} none ${o.none.correct_none}/${o.none.draws} off-label ${o.positives.off_label} unfaithful ${o.unfaithful_citations} $/q ${o.usd_per_question} p50 ${o.p50_s}s p95 ${o.p95_s}s turns ${o.turns} searches ${o.searches} malformed ${o.malformed} no-answer ${o.no_answer}`);
    console.log(`    ${JSON.stringify(o.xref)}`);
  }
  if (out.tests) console.log(JSON.stringify((out.tests as Record<string, unknown>).primary_terms_complete));
  if (out.decision) console.log(JSON.stringify(out.decision, null, 1));
  if (out.recorded_control) console.log(JSON.stringify(out.recorded_control, null, 1));
  console.log(`wrote ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cli();
