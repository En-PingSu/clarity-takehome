/**
 * Grades realism citation runs on the terms rubric (eval/realism/real-rules-rubric-v1.json), beside the
 * settled key's strict and clause-level citation grades and the scope-disputed questions reported apart.
 *
 * 1. Saved runs (every draw settled-key-rescore.ts reads), offline and in code, no model calls. Their
 *    records keep only a short prose summary, so each graded term is graded against that prose
 *    (gradeProse): a period counts when its length, and where graded its trigger, appear in the summary. A
 *    limit with a negation or broadening near its keyword ("vested or unvested", "not unvested"), or a term
 *    whose consent qualifier is flipped ("may be unreasonably withheld"), goes to the judge like a structured
 *    field's; without a cached verdict it is undecided.
 * 2. Structured runs (eval/realism/rubric/structured-*.json, from real-rules-eval.ts --structured), field
 *    by field (gradeStructured), with the model judge for the terms code cannot decide. Judge calls are
 *    cached in eval/realism/rubric/judge-cache.json, so a re-grade is free and repeatable; --judge makes
 *    the calls not yet cached (Haiku, logged in the realism ledger and the shared spend ledger), and
 *    without it those terms stay undecided: not stated, and counted apart from missing. The prose of these runs is
 *    graded too.
 *
 *   npx tsx scripts/realism/rubric-rescore.ts                       # offline: cached judge calls only
 *   CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env> npx tsx scripts/realism/rubric-rescore.ts --judge --judge-max-usd 0.5
 *
 * Writes eval/realism/rubric-rescore.json.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR } from "./lib.js";
import { RUBRIC_PATH, checkRubric, type RubricFileRow } from "./build-rubric.js";
import { SETTLED_KEY_PATH } from "./build-settled-key.js";
import { loadDraws, type Draw, type Rec } from "./settled-key-rescore.js";
import { grade, passes, settledLabel, type SettledRow } from "./settled-key-lib.js";
import { gradeProse, gradeStructured, type CheckedTerm, type Judge, type JudgeAsk, type QuestionTerms } from "./rubric-lib.js";

export const RUBRIC_RUN_DIR = join(REALISM_REPO_DIR, "rubric");
export const JUDGE_CACHE = join(RUBRIC_RUN_DIR, "judge-cache.json");
export type JudgeVerdict = { field: number | null; why: string; model: string; at: string };
export type StructuredRec = Rec & { summary: string | null; terms?: CheckedTerm[] };

const short = (qid: string) => qid.replace(/^REAL-/, "");
type Tally = { pass: number; of: number };
const tally = (xs: boolean[]): Tally => ({ pass: xs.filter(Boolean).length, of: xs.length });

/** The structured runs on disk: eval/realism/rubric/structured-*.json, in name order. */
export function loadStructured(): { id: string; source: string; records: StructuredRec[] }[] {
  if (!existsSync(RUBRIC_RUN_DIR)) return [];
  return readdirSync(RUBRIC_RUN_DIR).filter((f) => /^structured-.*\.json$/.test(f)).sort().map((f) => {
    const d = JSON.parse(readFileSync(join(RUBRIC_RUN_DIR, f), "utf8")) as { citation: StructuredRec[] };
    return { id: f.replace(/\.json$/, ""), source: `rubric/${f}`, records: d.citation };
  });
}

/**
 * Grades one draw: the settled key's strict and clause-level citation grade on the 53 graded positives,
 * and the terms, from prose (every draw) and from structured fields (structured runs: `structuredRun`).
 * The denominators are always the rubric's: a question the draw has no record of fails strict and clause
 * and states none of its terms, and in a structured run a record without a terms array states none from
 * fields. Both are counted (`no_record`, `no_terms`), never dropped.
 */
export function gradeDraw(key: SettledRow[], rubric: RubricFileRow[], records: StructuredRec[], judge?: Judge, asks?: JudgeAsk[], structuredRun = records.some((r) => Array.isArray(r.terms))) {
  const recs = new Map(records.map((r) => [r.qid, r]));
  const rows = new Map(key.map((r) => [r.qid, r]));
  const none = (row: RubricFileRow) => { const g = row.terms.filter((t) => t.graded); return { graded: g.length, stated: 0, complete: g.length === 0 }; };
  const noRecord: string[] = [], noTerms: string[] = [];
  const per = rubric.map((row) => {
    const r = recs.get(row.qid);
    if (!r) {
      noRecord.push(short(row.qid));
      const prose = { ...none(row), missing: row.terms.filter((t) => t.graded).map((t) => t.id), undecided: [] as string[] };
      const structured: QuestionTerms | null = structuredRun ? { ...none(row), terms: row.terms.filter((t) => t.graded).map((t) => ({ id: t.id, kind: t.kind, result: "missing" as const, by: null, field: null, note: "no record" })) } : null;
      return { qid: row.qid, half: row.half, strict: false, clause: false, prose, structured };
    }
    const label = settledLabel(rows.get(row.qid)!);
    const strict = passes(grade(r, label, "strict"), true);
    const clause = passes(grade(r, label, "clause"), true);
    const prose = gradeProse(row, r.summary, judge, asks);
    if (structuredRun && !Array.isArray(r.terms)) noTerms.push(short(row.qid));
    const structured: QuestionTerms | null = structuredRun ? gradeStructured(row, Array.isArray(r.terms) ? r.terms : [], judge, asks) : null;
    return { qid: row.qid, half: row.half, strict, clause, prose, structured };
  });
  const sum = (xs: { graded: number; stated: number }[]) => ({ stated: xs.reduce((a, x) => a + x.stated, 0), of: xs.reduce((a, x) => a + x.graded, 0) });
  const st = per.filter((p) => p.structured);
  const terms = (pick: (p: (typeof per)[number]) => { graded: number; stated: number; complete: boolean } | null, undecidedOf: (p: (typeof per)[number]) => number) => {
    const xs = per.map(pick).filter((x): x is { graded: number; stated: number; complete: boolean } => x !== null);
    return {
      complete: tally(xs.map((x) => x.complete)),
      terms_stated: sum(xs),
      terms_undecided: per.filter((p) => pick(p)).reduce((a, p) => a + undecidedOf(p), 0),
      strict_and_complete: per.filter((p) => pick(p) && p.strict && pick(p)!.complete).length,
      strict_but_incomplete: per.filter((p) => pick(p) && p.strict && !pick(p)!.complete).map((p) => short(p.qid)),
    };
  };
  return {
    questions: per.length,
    no_record: noRecord,
    ...(structuredRun ? { no_terms: noTerms } : {}),
    strict: tally(per.map((p) => p.strict)),
    clause: tally(per.map((p) => p.clause)),
    prose: terms((p) => p.prose, (p) => p.prose.undecided.length),
    structured: st.length ? terms((p) => p.structured, (p) => p.structured!.terms.filter((t) => t.result === "undecided").length) : null,
    per_question: per.map((p) => ({
      qid: short(p.qid), strict: p.strict, clause: p.clause,
      prose: { stated: p.prose.stated, of: p.prose.graded, missing: p.prose.missing, ...(p.prose.undecided.length ? { undecided: p.prose.undecided } : {}) },
      ...(p.structured ? { structured: { stated: p.structured.stated, of: p.structured.graded, not_stated: p.structured.terms.filter((t) => t.result !== "stated").map((t) => `${t.id}:${t.result}`), judged: p.structured.terms.filter((t) => t.by === "judge").map((t) => `${t.id}:${t.result}`) } } : {}),
    })),
  };
}

/** The two cases the reviews found, per draw: Pretzel Time's 60-day period and Vested Shares on E03. */
function watched(g: ReturnType<typeof gradeDraw>) {
  const q = (id: string) => g.per_question.find((p) => p.qid === id);
  const stated = (id: string, term: string) => {
    const p = q(id);
    if (!p) return null;
    return { prose: p.prose.missing.includes(term) ? false : p.prose.undecided?.includes(term) ? "undecided" : true, structured: p.structured ? (p.structured.not_stated.includes(`${term}:undecided`) ? "undecided" : !p.structured.not_stated.some((x) => x.startsWith(`${term}:`))) : null, strict: p.strict };
  };
  return { "C06-rofr exercise-60": stated("C06-rofr", "exercise-60"), "E03-rofr vested-only": stated("E03-rofr", "vested-only") };
}

export function loadCache(): Record<string, JudgeVerdict> {
  return existsSync(JUDGE_CACHE) ? (JSON.parse(readFileSync(JUDGE_CACHE, "utf8")).verdicts as Record<string, JudgeVerdict>) : {};
}

async function main() {
  const { flags } = parseArgs();
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };
  const rubric = JSON.parse(readFileSync(RUBRIC_PATH, "utf8"));
  const problems = checkRubric(rubric);
  if (problems.length) throw new Error(`the rubric does not match its own provenance:\n${problems.join("\n")}`);
  const rows = rubric.questions as RubricFileRow[];
  const cache = loadCache();
  const cached: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);

  const structured = loadStructured();
  const draws: { id: string; group: string; source: string; records: StructuredRec[] }[] = [
    ...loadDraws().map((d: Draw) => ({ id: d.id, group: d.group, source: d.source, records: d.records as StructuredRec[] })),
    ...structured.map((s) => ({ id: s.id, group: "structured run", source: s.source, records: s.records })),
  ];

  // Collect the judge questions code could not settle (structured fields, and broadened limits in prose), and answer the uncached ones if asked.
  if (flags.judge) {
    const asks: JudgeAsk[] = [];
    for (const d of draws) gradeDraw(key.questions, rows, d.records, cached, asks, d.group === "structured run");
    const pending = [...new Map(asks.map((a) => [a.key, a])).values()];
    if (pending.length) {
      const { askJudge } = await import("./rubric-judge.js");
      const maxUsd = Number(flags["judge-max-usd"] ?? 0.5);
      const fresh = await askJudge(pending, maxUsd, flags["monthly-cap-usd"]);
      Object.assign(cache, fresh);
      writeFileSync(JUDGE_CACHE, `${JSON.stringify({ schema: "clarity-realism-rubric-judge-cache/v1", note: "Model judge verdicts on rubric terms code could not decide (scripts/realism/rubric-judge.ts), keyed by question, term and the exact fields shown. field is the index of the answer field that states the term, or null.", verdicts: Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b))) }, null, 1)}\n`);
      console.log(`judge: ${Object.keys(fresh).length} new verdicts`);
    }
  }

  const out: Record<string, unknown> = {};
  const lines: string[] = [];
  let undecided = 0;
  for (const d of draws) {
    const asks: JudgeAsk[] = [];
    const g = gradeDraw(key.questions, rows, d.records, cached, asks, d.group === "structured run");
    undecided += asks.length;
    out[d.id] = { group: d.group, source: d.source, ...g, watched: watched(g), undecided_judge_questions: asks.length };
    const f = (t: Tally) => `${t.pass}/${t.of}`;
    lines.push(`${d.id.padEnd(22)} strict ${f(g.strict)}  clause ${f(g.clause)}  prose terms complete ${f(g.prose.complete)} (${g.prose.terms_stated.stated}/${g.prose.terms_stated.of} terms, ${g.prose.terms_undecided} undecided)` +
      (g.no_record.length ? `  NO RECORD for ${g.no_record.length} (counted as failed, no terms)` : "") + (g.no_terms?.length ? `  NO FIELDS for ${g.no_terms.length} (no terms from fields)` : "") +
      (g.structured ? `  structured terms complete ${f(g.structured.complete)} (${g.structured.terms_stated.stated}/${g.structured.terms_stated.of} terms, ${g.structured.terms_undecided} undecided)` : ""));
  }
  const file = join(REALISM_REPO_DIR, "rubric-rescore.json");
  writeFileSync(file, `${JSON.stringify({
    schema: "clarity-realism-rubric-rescore/v1", rubric_version: rubric.version, settled_key_version: key.version,
    note: "Every saved citation draw and every structured run graded on the terms rubric (scripts/realism/rubric-rescore.ts), beside the settled key's strict and clause-level grades on its 53 graded positives. prose: graded terms stated in the answer's short summary, in code. structured: graded terms stated by an answer field with a faithful citation, in code or by the cached model judge. complete: every graded term of the question stated. terms_undecided and undecided: terms code grades neither way (a limit with a negation or broadening near its keyword, a flipped consent qualifier, or a structured field code cannot decide) that the cached judge has not answered; they are not stated, and listed apart from missing. The 5 scope-disputed and 5 \"none\" questions have no terms; their grades are in settled-key-rescore.json.",
    draws: out,
  }, null, 1)}\n`);
  console.log(lines.join("\n"));
  if (undecided) console.log(`\n${undecided} judge questions are not cached: run with --judge to answer them (their terms are undecided: not stated, and counted apart)`);
  console.log(`\nwrote ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
