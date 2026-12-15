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
 * (required-terms-judge-cache.json); --judge asks the uncached ones and writes only this round's cache, keeping
 * every verdict it got even when the judge stops early.
 *
 * Before grading, the six draws must be the round's (drawProblems): six distinct runs, each from its own arm, with
 * one model and effort, never resumed, each in-scope question at most once and no other. A draw that stopped at its
 * cap is named with --cap-stopped <file>[,<file>]; its missing questions then count as no record (failed, no terms),
 * as pre-registered. Writes eval/realism/rubric/required-terms-summary.json, with the decision, only when the draws
 * pass and every judge verdict they need is present; otherwise it prints provisional numbers, writes no summary and
 * exits 1. --dir <folder> reads the draws and this round's cache from another folder and writes there (for tests).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REQUIRED_TERMS, isClauseKind, readChecklistFields } from "../../src/prototypes/proto-b/required-terms.js";
import { parseArgs } from "../lib/common.js";
import { RUBRIC_PATH, checkRubric, type RubricFileRow } from "./build-rubric.js";
import { SETTLED_KEY_PATH } from "./build-settled-key.js";
import type { Judge, JudgeAsk } from "./rubric-lib.js";
import { JUDGE_CACHE, RUBRIC_RUN_DIR, gradeDraw, loadCache, type JudgeVerdict, type StructuredRec } from "./rubric-rescore.js";
import { quantile } from "./retrieval-round-lib.js";
import { signFlipExact } from "./router-round-lib.js";
import type { SettledRow } from "./settled-key-lib.js";

export const ROUND_CACHE_NAME = "required-terms-judge-cache.json";
export const SUMMARY_NAME = "required-terms-summary.json";
export const ROUND_CACHE = join(RUBRIC_RUN_DIR, ROUND_CACHE_NAME);
export const OFF_FILES = ["structured-d1.json", "structured-d2.json", "required-terms-off-d3.json"];
export const ON_FILES = ["required-terms-on-d1.json", "required-terms-on-d2.json", "required-terms-on-d3.json"];
/** Each arm's prompt version: the runner's STRUCTURED_PROMPT_VERSION (check off) and REQUIRED_TERMS_PROMPT_VERSION (check on). */
export const ARM_PROMPT_VERSION = { off: "rr-v2-structured", on: "rr-v2-structured-rt" } as const;
/** The lowest strict score of the 14 saved draws (the terms rubric round's H2 floor). */
export const STRICT_FLOOR = 51;

type RequiredTermsRecord = { kind?: string; retried: boolean; first_missing: string[]; final_missing: string[] | null; not_stated: unknown[] };
type Rec = StructuredRec & { kind?: string; usd?: number; ms?: number; retried?: boolean; none_check?: unknown; unfaithful?: unknown[]; required_terms?: RequiredTermsRecord };
type Graded = ReturnType<typeof gradeDraw>;
/** A results file of the clause test's runner, as written (real-rules-eval.ts). */
type DrawFile = { schema?: unknown; run_id?: unknown; git_sha?: unknown; prompt_version?: unknown; model?: unknown; effort?: unknown; structured?: unknown; settled_positives?: unknown; resumed_from?: unknown; required_terms?: unknown; citation?: unknown };
export type Arm = "off" | "on";
/** One of the round's six draws: its file name, its arm, and its contents (null: not on disk). */
export type LoadedDraw = { name: string; arm: Arm; data: DrawFile | null };

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const short = (qid: string) => qid.replace(/^REAL-/, "");

/**
 * Why these draws cannot be compared as the round's, or []. Each must be on disk, a clause-test results file of its
 * own arm (prompt version; the frozen checklist on the on arm and none on the off arm; every on record carries the
 * check's record and no off record does), structured on the settled positives and never resumed. Together: six
 * distinct run ids, and one model and effort. Each draw holds each in-scope question at most once and no other
 * question; a draw short of in-scope questions must be named in `capStopped`, and a named draw must be short.
 */
export function drawProblems(draws: LoadedDraw[], inScope: ReadonlySet<string>, capStopped: ReadonlySet<string> = new Set()): string[] {
  const problems: string[] = [];
  const frozen = JSON.stringify(REQUIRED_TERMS);
  for (const name of capStopped) if (!draws.some((d) => d.name === name)) problems.push(`--cap-stopped ${name} is not one of the round's draws`);
  for (const { name, arm, data: d } of draws) {
    if (!d) { problems.push(`${name}: not on disk`); continue; }
    const p = (s: string) => problems.push(`${name}: ${s}`);
    if (d.schema !== "clarity-realism-real-rules-results/v1") p(`schema ${JSON.stringify(d.schema)} is not the clause test's results`);
    if (d.prompt_version !== ARM_PROMPT_VERSION[arm]) p(`prompt ${JSON.stringify(d.prompt_version)}, but the ${arm} arm's is ${ARM_PROMPT_VERSION[arm]}`);
    if (d.structured !== true || d.settled_positives !== true) p("not a structured run on the settled positives");
    if (d.resumed_from !== null && d.resumed_from !== undefined) p(`resumed from ${JSON.stringify(d.resumed_from)}; the round's draws are never resumed`);
    if (arm === "on" && JSON.stringify(d.required_terms) !== frozen) p("its checklist is not the frozen one (src/prototypes/proto-b/required-terms.ts)");
    if (arm === "off" && d.required_terms !== undefined) p("carries a checklist, but the off arm has none");
    if (!Array.isArray(d.citation) || d.citation.some((r) => !r || typeof r !== "object" || typeof (r as Rec).qid !== "string")) { p("citation is not a list of records with a qid"); continue; }
    const recs = d.citation as Rec[];
    const seen = new Map<string, number>();
    for (const r of recs) seen.set(r.qid, (seen.get(r.qid) ?? 0) + 1);
    for (const [q, n] of seen) {
      if (n > 1) p(`${q} appears ${n} times`);
      if (!inScope.has(q)) p(`${q} is not one of the ${inScope.size} graded questions`);
    }
    const absent = [...inScope].filter((q) => !seen.has(q)).length;
    if (absent && !capStopped.has(name)) p(`no record for ${absent} of the ${inScope.size} questions; if it stopped at its cap, name it with --cap-stopped`);
    if (!absent && capStopped.has(name)) p("named with --cap-stopped, but it has every question");
    const marked = recs.filter((r) => r.required_terms && typeof r.required_terms === "object" && r.required_terms.kind === r.kind).length;
    if (arm === "on" && marked !== recs.length) p(`${recs.length - marked} of its ${recs.length} records carry no required_terms record of their own kind (answers from the check-off path)`);
    if (arm === "off" && recs.some((r) => r.required_terms !== undefined)) p(`${recs.filter((r) => r.required_terms !== undefined).length} records carry required_terms (answers from the check-on path)`);
  }
  const loaded = draws.filter((d) => d.data);
  const byRun = new Map<string, string[]>();
  for (const d of loaded) {
    if (typeof d.data!.run_id !== "string" || !d.data!.run_id) { problems.push(`${d.name}: no run id`); continue; }
    byRun.set(d.data!.run_id, [...(byRun.get(d.data!.run_id) ?? []), d.name]);
  }
  for (const [run, names] of byRun) if (names.length > 1) problems.push(`run ${run} is in ${names.join(", ")}: the six draws must be six distinct runs`);
  const settings = new Set(loaded.map((d) => `${String(d.data!.model)} at effort ${String(d.data!.effort)}`));
  if (settings.size > 1) problems.push(`the draws do not share one model and effort: ${[...settings].join("; ")}`);
  return problems;
}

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
  // An answer with no recorded final answer (final_missing null) is listed apart, never read as missing nothing.
  const noFinal = rt.filter((r) => r.required_terms!.final_missing === null).map((r) => short(r.qid));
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
        ...(noFinal.length ? { no_final_answer: noFinal } : {}),
        // The raw labels of the answers' not_stated items, as the model gave them (checklistAudit splits them).
        not_stated: count(rt.flatMap((r) => r.required_terms!.not_stated.map((n) => String((n as { term?: unknown } | null)?.term ?? "")))),
      },
    } : {}),
  };
}

/**
 * The on arm's own checklist labels, read as the check reads them (required-terms.ts, readChecklistFields). They are
 * the model's labels, not grades: how many not_stated items there are (raw exclusion entries), how many name a
 * checklist id, the labels that name none, how many have no note, and the answers with no final answer.
 */
export function checklistAudit(draws: Rec[][]) {
  const rt = draws.flat().filter((r) => r.required_terms);
  const items = rt.flatMap((r) => { const k = r.required_terms!.kind ?? r.kind ?? ""; return isClauseKind(k) ? readChecklistFields(k, { not_stated: r.required_terms!.not_stated }).not_stated : []; });
  return {
    exclusion_entries: items.length,
    naming_checklist_ids: items.filter((i) => i.id !== null).length,
    other_labels: items.filter((i) => i.id === null).map((i) => i.term),
    without_note: items.filter((i) => !i.note.trim()).length,
    no_final_answer: rt.filter((r) => r.required_terms!.final_missing === null).map((r) => short(r.qid)),
  };
}

export type ReportResult = {
  /** refused: the draws are not the round's; incomplete: a judge verdict is missing; complete: the summary was written. */
  status: "refused" | "incomplete" | "complete";
  problems: string[];
  /** Judge asks with no cached verdict (distinct keys): their terms are undecided, so nothing is decided. */
  pending: string[];
  /** Cached verdicts the grading used whose reply was unreadable: the frozen parser scores them as not stated (null). */
  unreadable: string[];
  /** Terms retries on the on arm, and how many of those answers state every graded term from the fields. */
  retried: { answers: number; complete_after: number } | null;
  audit: ReturnType<typeof checklistAudit> | null;
  summary: Record<string, unknown> | null;
};

export async function report(opts: { dir?: string; judge?: { maxUsd: number; capFlag?: string | true } | null; capStopped?: string[]; log?: (line: string) => void } = {}): Promise<ReportResult> {
  const dir = opts.dir ?? RUBRIC_RUN_DIR;
  const log = opts.log ?? ((line: string) => console.log(line));
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };
  const rubric = JSON.parse(readFileSync(RUBRIC_PATH, "utf8"));
  const problems = checkRubric(rubric);
  if (problems.length) throw new Error(`the rubric does not match its own provenance:\n${problems.join("\n")}`);
  const rows = rubric.questions as RubricFileRow[];
  const load = (name: string, arm: Arm): LoadedDraw => {
    const p = join(dir, name);
    return { name, arm, data: existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as DrawFile) : null };
  };
  const loaded = [...OFF_FILES.map((f) => load(f, "off")), ...ON_FILES.map((f) => load(f, "on"))];
  const capStopped = new Set(opts.capStopped ?? []);
  const refused = drawProblems(loaded, new Set(rows.map((r) => r.qid)), capStopped);
  const none = { pending: [], unreadable: [], retried: null, audit: null, summary: null };
  if (refused.length) {
    for (const p of refused) log(`refused: ${p}`);
    log("decision: none (these are not the round's six draws); no summary written");
    return { status: "refused", problems: refused, ...none };
  }
  const draws = loaded.map((d) => ({ file: `rubric/${d.name}`, arm: d.arm, run_id: d.data!.run_id as string, git_sha: d.data!.git_sha as string, prompt_version: d.data!.prompt_version as string, records: d.data!.citation as Rec[] }));

  const roundCachePath = join(dir, ROUND_CACHE_NAME);
  const roundCache: Record<string, JudgeVerdict> = existsSync(roundCachePath) ? JSON.parse(readFileSync(roundCachePath, "utf8")).verdicts : {};
  const cache = { ...loadCache(), ...roundCache };
  const used = new Set<string>();
  const judge: Judge = (a) => { if (!(a.key in cache)) return undefined; used.add(a.key); return cache[a.key].field; };

  if (opts.judge) {
    const asks: JudgeAsk[] = [];
    for (const d of draws) gradeDraw(key.questions, rows, d.records, judge, asks, true);
    const pending = [...new Map(asks.map((a) => [a.key, a])).values()];
    if (pending.length) {
      const { askJudge } = await import("./rubric-judge.js");
      const fresh = await askJudge(pending, opts.judge.maxUsd, opts.judge.capFlag);
      Object.assign(roundCache, fresh);
      Object.assign(cache, fresh);
      // Every verdict the judge got is kept, also when it stopped early, so a later run asks only the rest.
      if (Object.keys(fresh).length) writeFileSync(roundCachePath, `${JSON.stringify({ schema: "clarity-realism-rubric-judge-cache/v1", note: `The required-terms round's judge verdicts (scripts/realism/required-terms-report.ts), in the shape of ${JUDGE_CACHE.replace(/^.*eval\//, "eval/")}, which is read but never written here.`, verdicts: Object.fromEntries(Object.entries(roundCache).sort(([a], [b]) => a.localeCompare(b))) }, null, 1)}\n`);
      log(`judge: ${Object.keys(fresh).length} new verdicts`);
    }
  }

  const asked: JudgeAsk[] = [];
  const grade = (d: (typeof draws)[number]) => ({ d, g: gradeDraw(key.questions, rows, d.records, judge, asked, true) });
  const offG = draws.filter((d) => d.arm === "off").map(grade);
  const onG = draws.filter((d) => d.arm === "on").map(grade);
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
  const tests = {
    fields_complete: paired(perQuestion(offG.map((x) => x.g), complete), perQuestion(onG.map((x) => x.g), complete)),
    strict: paired(perQuestion(offG.map((x) => x.g), (q) => q.strict), perQuestion(onG.map((x) => x.g), (q) => q.strict)),
    clause: paired(perQuestion(offG.map((x) => x.g), (q) => q.clause), perQuestion(onG.map((x) => x.g), (q) => q.clause)),
    prose_complete: paired(perQuestion(offG.map((x) => x.g), (q) => q.prose.stated === q.prose.of), perQuestion(onG.map((x) => x.g), (q) => q.prose.stated === q.prose.of)),
  };
  const offStats = armStats(offG.map((x) => x.d.records)), onStats = armStats(onG.map((x) => x.d.records));
  const costRatio = offStats.usd_per_question ? onStats.usd_per_question / offStats.usd_per_question : Infinity;
  const pending = [...new Set(asked.map((a) => a.key))].sort();
  const unreadable = [...used].filter((k) => cache[k].field === null && cache[k].why.startsWith("unreadable reply")).sort();
  const retriedRecs = onG.flatMap(({ d, g }) => d.records.filter((r) => r.required_terms?.retried).map((r) => g.per_question.find((q) => q.qid === short(r.qid))!));
  const retried = { answers: retriedRecs.length, complete_after: retriedRecs.filter(complete).length };
  const audit = checklistAudit(onG.map((x) => x.d.records));

  for (const [arm, gs] of [["off", offG], ["on", onG]] as const) for (const x of gs) { const r = drawRow(x); log(`${arm} ${r.file.padEnd(38)} strict ${r.strict}/${r.of} clause ${r.clause}  fields complete ${r.fields_complete} (${r.fields_terms_stated}/${r.terms_of} terms, ${r.fields_undecided} undecided)  prose complete ${r.prose_complete}  $${r.stats.usd}`); }
  log(`fields complete: off ${tests.fields_complete.off}, on ${tests.fields_complete.on} of ${3 * rows.length}; sum d ${tests.fields_complete.sum_d}, sign-flip p ${tests.fields_complete.signflip_p.toPrecision(3)}`);
  log(`cost per question: off $${offStats.usd_per_question}, on $${onStats.usd_per_question} (x${Math.round(costRatio * 100) / 100})`);
  log(`terms retries: ${retried.answers}, of which ${retried.complete_after} state every graded term on the terms rubric`);
  log(`not_stated items (the model's own labels): ${audit.exclusion_entries}, ${audit.naming_checklist_ids} naming a checklist id${audit.other_labels.length ? `, others ${JSON.stringify(audit.other_labels)}` : ""}, ${audit.without_note} without a note${audit.no_final_answer.length ? `; no final answer: ${audit.no_final_answer.join(", ")}` : ""}`);
  if (unreadable.length) log(`judge: ${unreadable.length} cached verdicts are unreadable replies, scored as not stated (null) by the frozen parser; they are verdicts, not missing ones`);
  if (pending.length) {
    log(`provisional: ${pending.length} judge verdicts are missing (run with --judge); their terms would read as not stated. No decision and no summary written.`);
    return { status: "incomplete", problems: [], pending, unreadable, retried, audit, summary: null };
  }

  const decision = decide({ complete: tests.fields_complete, strict: tests.strict, clause: tests.clause }, onG.map((x) => x.g.strict.pass), costRatio, onStats.p95_s);
  const out = {
    schema: "clarity-realism-required-terms/v1", rubric_version: rubric.version, settled_key_version: key.version,
    note: "The clause test's structured answer with the required-terms check off and on (src/prototypes/proto-b/required-terms.ts), 3 draws each, on the settled key's 53 graded positives, graded on the terms rubric by rubric-rescore.ts's gradeDraw. Paired tests are by question over the 3 draws per arm (d = on's passing draws minus off's), exact two-sided sign-flip. Pre-registration: docs/evaluation/required-terms-prereg.md.",
    complete_run: true, undecided_judge_questions: asked.length,
    off: { draws: offG.map(drawRow), stats: offStats }, on: { draws: onG.map(drawRow), stats: onStats },
    tests, cost_ratio_on_over_off: Math.round(costRatio * 100) / 100, decision,
    ...(capStopped.size ? { cap_stopped: [...capStopped].sort() } : {}),
  };
  writeFileSync(join(dir, SUMMARY_NAME), `${JSON.stringify(out, null, 1)}\n`);
  log(`decision: ${decision.outcome}`);
  return { status: "complete", problems: [], pending, unreadable, retried, audit, summary: out };
}

async function main() {
  const { flags } = parseArgs();
  if (flags["cap-stopped"] === true || flags.dir === true) { console.error("--cap-stopped and --dir each take a value"); process.exit(2); }
  const r = await report({
    dir: typeof flags.dir === "string" ? flags.dir : undefined,
    judge: flags.judge ? { maxUsd: Number(flags["judge-max-usd"] ?? 0.2), capFlag: flags["monthly-cap-usd"] } : null,
    capStopped: typeof flags["cap-stopped"] === "string" ? flags["cap-stopped"].split(",") : [],
  });
  if (r.status !== "complete") process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
