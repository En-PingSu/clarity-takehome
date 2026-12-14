/**
 * The required-terms round's report (docs/evaluation/required-terms-prereg.md): the clause test's structured
 * answer with the required-terms check off and on, 3 draws each, on the settled key's 53 graded positives,
 * graded on the terms rubric (rubric-rescore.ts's gradeDraw, unchanged).
 *
 *   npx tsx scripts/realism/required-terms-report.ts                    # offline: cached judge verdicts only
 *   CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/required-terms-report.ts --judge --judge-max-usd 0.2
 *
 * Off: eval/realism/rubric/structured-d1.json and -d2.json (the terms rubric round's draws, same code path)
 * and required-terms-off-d3.json. On: required-terms-on-d1.json to -d3.json. Judge verdicts are read from the
 * rubric round's cache (eval/realism/rubric/judge-cache.json, never written here) and from this round's
 * (required-terms-judge-cache.json); --judge asks the uncached ones and writes only this round's cache.
 * Writes eval/realism/rubric/required-terms-summary.json.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "../lib/common.js";
import { RUBRIC_PATH, checkRubric, type RubricFileRow } from "./build-rubric.js";
import { SETTLED_KEY_PATH } from "./build-settled-key.js";
import type { Judge, JudgeAsk } from "./rubric-lib.js";
import { JUDGE_CACHE, RUBRIC_RUN_DIR, gradeDraw, loadCache, type JudgeVerdict, type StructuredRec } from "./rubric-rescore.js";
import { quantile } from "./retrieval-round-lib.js";
import { signFlipExact } from "./router-round-lib.js";
import type { SettledRow } from "./settled-key-lib.js";

export const ROUND_CACHE = join(RUBRIC_RUN_DIR, "required-terms-judge-cache.json");
export const OFF_FILES = ["structured-d1.json", "structured-d2.json", "required-terms-off-d3.json"];
export const ON_FILES = ["required-terms-on-d1.json", "required-terms-on-d2.json", "required-terms-on-d3.json"];
/** The lowest strict score of the 14 saved draws (the terms rubric round's H2 floor). */
export const STRICT_FLOOR = 51;

type Rec = StructuredRec & { usd?: number; ms?: number; retried?: boolean; none_check?: unknown; unfaithful?: unknown[]; required_terms?: { retried: boolean; first_missing: string[]; final_missing: string[] | null; not_stated: { term?: unknown }[] } };
type Graded = ReturnType<typeof gradeDraw>;

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const short = (qid: string) => qid.replace(/^REAL-/, "");

/** Per question, how many of an arm's draws pass `pick` (complete terms from the fields, strict, clause). */
export function perQuestion(draws: Graded[], pick: (q: Graded["per_question"][number]) => boolean): Map<string, number> {
  const m = new Map<string, number>();
  for (const g of draws) for (const q of g.per_question) m.set(q.qid, (m.get(q.qid) ?? 0) + (pick(q) ? 1 : 0));
  return m;
}

/** The paired test, by question: d = on's passing draws minus off's, the exact two-sided sign-flip test on d. */
export function paired(off: Map<string, number>, on: Map<string, number>) {
  const rows = [...new Set([...off.keys(), ...on.keys()])].sort().map((q) => ({ q, d: (on.get(q) ?? 0) - (off.get(q) ?? 0) }));
  const f = signFlipExact(rows.map((r) => r.d));
  return { off: sum([...off.values()]), on: sum([...on.values()]), sum_d: f.sum, nonzero: f.nonzero, signflip_p: f.p, gained: rows.filter((r) => r.d > 0).map((r) => `${r.q} +${r.d}`), lost: rows.filter((r) => r.d < 0).map((r) => `${r.q} ${r.d}`) };
}

/** Whether a draw's fields state one graded term of one question (the rubric round's two watched cases). */
export function statedIn(g: Graded, qid: string, term: string): boolean {
  const s = g.per_question.find((q) => q.qid === qid)?.structured;
  return Boolean(s && !s.not_stated.some((x) => x.startsWith(`${term}:`)));
}

export type Outcome = "works on the seen set" | "no clear gain" | "worse";

/**
 * The pre-registered decision (required-terms-prereg.md, "Decision rule"). Primary: terms complete from the
 * fields gains (sum d > 0) with sign-flip p < 0.05. G1, citations must not drop: strict and clause do not fall
 * with p < 0.05, and every on draw keeps strict at or above 51 of 53. G2, cost: on costs at most twice off per
 * question, with p95 under 30 s.
 */
export function decide(t: { complete: ReturnType<typeof paired>; strict: ReturnType<typeof paired>; clause: ReturnType<typeof paired> }, onStrictPerDraw: number[], costRatio: number, onP95S: number) {
  const primary = t.complete.sum_d > 0 && t.complete.signflip_p < 0.05;
  const dropped = (x: ReturnType<typeof paired>) => x.sum_d < 0 && x.signflip_p < 0.05;
  const g1 = !dropped(t.strict) && !dropped(t.clause) && onStrictPerDraw.every((s) => s >= STRICT_FLOOR);
  const g2 = costRatio <= 2 && onP95S < 30;
  const worse = (t.complete.sum_d < 0 && t.complete.signflip_p < 0.05) || !g1;
  const outcome: Outcome = worse ? "worse" : primary ? "works on the seen set" : "no clear gain";
  return { outcome, primary, g1_citations_hold: g1, g2_cost_holds: g2 };
}

/** One arm's cost, latency and check counters, from its records. */
export function armStats(draws: Rec[][]) {
  const recs = draws.flat();
  const ms = recs.map((r) => Number(r.ms ?? 0));
  const rt = recs.filter((r) => r.required_terms);
  const count = (xs: string[]) => Object.fromEntries([...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort());
  return {
    records: recs.length,
    usd: Math.round(sum(recs.map((r) => Number(r.usd ?? 0))) * 1e4) / 1e4,
    usd_per_question: recs.length ? Math.round((sum(recs.map((r) => Number(r.usd ?? 0))) / recs.length) * 1e5) / 1e5 : 0,
    p50_s: Math.round(quantile(ms, 0.5) / 100) / 10, p95_s: Math.round(quantile(ms, 0.95) / 100) / 10,
    verifier_retries: recs.filter((r) => r.retried).length,
    none_checks: recs.filter((r) => r.none_check).length,
    unfaithful_citations: sum(recs.map((r) => (Array.isArray(r.unfaithful) ? r.unfaithful.length : 0))),
    unfaithful_fields: sum(recs.map((r) => (r.terms ?? []).filter((t) => !t.faithful).length)),
    ...(rt.length ? {
      required_terms: {
        terms_retries: rt.filter((r) => r.required_terms!.retried).length,
        first_missing: count(rt.flatMap((r) => r.required_terms!.first_missing)),
        still_missing_after_retry: rt.filter((r) => (r.required_terms!.final_missing ?? []).length).map((r) => short(r.qid)),
        not_stated: count(rt.flatMap((r) => r.required_terms!.not_stated.map((n) => String(n?.term ?? "")))),
      },
    } : {}),
  };
}

async function main() {
  const { flags } = parseArgs();
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };
  const rubric = JSON.parse(readFileSync(RUBRIC_PATH, "utf8"));
  const problems = checkRubric(rubric);
  if (problems.length) throw new Error(`the rubric does not match its own provenance:\n${problems.join("\n")}`);
  const rows = rubric.questions as RubricFileRow[];
  const load = (f: string) => {
    const p = join(RUBRIC_RUN_DIR, f);
    if (!existsSync(p)) return null;
    const d = JSON.parse(readFileSync(p, "utf8")) as { run_id: string; git_sha: string; prompt_version: string; citation: Rec[] };
    return { file: `rubric/${f}`, run_id: d.run_id, git_sha: d.git_sha, prompt_version: d.prompt_version, records: d.citation };
  };
  const off = OFF_FILES.map(load), on = ON_FILES.map(load);
  const missing = [...OFF_FILES, ...ON_FILES].filter((_, i) => ![...off, ...on][i]);
  if (missing.length) console.error(`not on disk yet: ${missing.join(", ")}`);

  const roundCache: Record<string, JudgeVerdict> = existsSync(ROUND_CACHE) ? JSON.parse(readFileSync(ROUND_CACHE, "utf8")).verdicts : {};
  const cache = { ...loadCache(), ...roundCache };
  const judge: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);
  const draws = [...off, ...on].filter((d): d is NonNullable<typeof d> => d !== null);

  if (flags.judge) {
    const asks: JudgeAsk[] = [];
    for (const d of draws) gradeDraw(key.questions, rows, d.records, judge, asks, true);
    const pending = [...new Map(asks.map((a) => [a.key, a])).values()];
    if (pending.length) {
      const { askJudge } = await import("./rubric-judge.js");
      const fresh = await askJudge(pending, Number(flags["judge-max-usd"] ?? 0.2), flags["monthly-cap-usd"]);
      Object.assign(roundCache, fresh);
      Object.assign(cache, fresh);
      writeFileSync(ROUND_CACHE, `${JSON.stringify({ schema: "clarity-realism-rubric-judge-cache/v1", note: `The required-terms round's judge verdicts (scripts/realism/required-terms-report.ts), in the shape of ${JUDGE_CACHE.replace(/^.*eval\//, "eval/")}, which is read but never written here.`, verdicts: Object.fromEntries(Object.entries(roundCache).sort(([a], [b]) => a.localeCompare(b))) }, null, 1)}\n`);
      console.log(`judge: ${Object.keys(fresh).length} new verdicts`);
    }
  }

  const asked: JudgeAsk[] = [];
  const grade = (d: NonNullable<ReturnType<typeof load>>) => ({ d, g: gradeDraw(key.questions, rows, d.records, judge, asked, true) });
  const offG = off.filter((d): d is NonNullable<typeof d> => d !== null).map(grade);
  const onG = on.filter((d): d is NonNullable<typeof d> => d !== null).map(grade);
  const drawRow = ({ d, g }: ReturnType<typeof grade>) => ({
    file: d.file, run_id: d.run_id, git_sha: d.git_sha, prompt_version: d.prompt_version, no_record: g.no_record,
    strict: g.strict.pass, clause: g.clause.pass, of: g.questions,
    fields_complete: g.structured?.complete.pass ?? 0, fields_terms_stated: g.structured?.terms_stated.stated ?? 0, terms_of: g.structured?.terms_stated.of ?? 0, fields_undecided: g.structured?.terms_undecided ?? 0,
    partly_right: g.structured?.strict_but_incomplete.length ?? 0,
    prose_complete: g.prose.complete.pass, prose_terms_stated: g.prose.terms_stated.stated,
    watched: { "C06-rofr exercise-60": statedIn(g, "C06-rofr", "exercise-60"), "E03-rofr vested-only": statedIn(g, "E03-rofr", "vested-only") },
    stats: armStats([d.records]),
  });
  const complete = (q: Graded["per_question"][number]) => Boolean(q.structured && q.structured.stated === q.structured.of);
  const full = offG.length === OFF_FILES.length && onG.length === ON_FILES.length;
  const tests = {
    fields_complete: paired(perQuestion(offG.map((x) => x.g), complete), perQuestion(onG.map((x) => x.g), complete)),
    strict: paired(perQuestion(offG.map((x) => x.g), (q) => q.strict), perQuestion(onG.map((x) => x.g), (q) => q.strict)),
    clause: paired(perQuestion(offG.map((x) => x.g), (q) => q.clause), perQuestion(onG.map((x) => x.g), (q) => q.clause)),
    prose_complete: paired(perQuestion(offG.map((x) => x.g), (q) => q.prose.stated === q.prose.of), perQuestion(onG.map((x) => x.g), (q) => q.prose.stated === q.prose.of)),
  };
  const offStats = armStats(offG.map((x) => x.d.records)), onStats = armStats(onG.map((x) => x.d.records));
  const costRatio = offStats.usd_per_question ? onStats.usd_per_question / offStats.usd_per_question : Infinity;
  const decision = full ? decide({ complete: tests.fields_complete, strict: tests.strict, clause: tests.clause }, onG.map((x) => x.g.strict.pass), costRatio, onStats.p95_s) : null;
  const out = {
    schema: "clarity-realism-required-terms/v1", rubric_version: rubric.version, settled_key_version: key.version,
    note: "The clause test's structured answer with the required-terms check off and on (src/prototypes/proto-b/required-terms.ts), 3 draws each, on the settled key's 53 graded positives, graded on the terms rubric by rubric-rescore.ts's gradeDraw. Paired tests are by question over the 3 draws per arm (d = on's passing draws minus off's), exact two-sided sign-flip. Pre-registration: docs/evaluation/required-terms-prereg.md.",
    complete_run: full, undecided_judge_questions: asked.length,
    off: { draws: offG.map(drawRow), stats: offStats }, on: { draws: onG.map(drawRow), stats: onStats },
    tests, cost_ratio_on_over_off: Math.round(costRatio * 100) / 100, decision,
  };
  writeFileSync(join(RUBRIC_RUN_DIR, "required-terms-summary.json"), `${JSON.stringify(out, null, 1)}\n`);
  for (const [arm, gs] of [["off", offG], ["on", onG]] as const) for (const x of gs) { const r = drawRow(x); console.log(`${arm} ${r.file.padEnd(38)} strict ${r.strict}/${r.of} clause ${r.clause}  fields complete ${r.fields_complete} (${r.fields_terms_stated}/${r.terms_of} terms, ${r.fields_undecided} undecided)  prose complete ${r.prose_complete}  $${r.stats.usd}`); }
  console.log(`fields complete: off ${tests.fields_complete.off}, on ${tests.fields_complete.on} of ${3 * rows.length}; sum d ${tests.fields_complete.sum_d}, sign-flip p ${tests.fields_complete.signflip_p.toPrecision(3)}`);
  console.log(`cost per question: off $${offStats.usd_per_question}, on $${onStats.usd_per_question} (x${out.cost_ratio_on_over_off})`);
  if (asked.length) console.log(`${asked.length} judge questions are not cached: run with --judge (those terms are undecided: not stated)`);
  console.log(decision ? `decision: ${decision.outcome}` : "decision: not yet (draws missing)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
