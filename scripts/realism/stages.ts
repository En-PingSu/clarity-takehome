/**
 * Compare B's real-rules citation step across the retrieval-fixes stages (realism.md,
 * iterations 7 to 10), on the tune half, the test half and all 63 questions.
 *
 *   npx tsx scripts/realism/stages.ts --build-s0 --old-ledger <old realism dir>/ledger.jsonl   # once: the "before" stage
 *   npx tsx scripts/realism/stages.ts                                                          # report every stage
 *
 * A stage is the set of files eval/realism/stages/<stage>-{tune,test,all}.json (citation runs
 * of real-rules-eval.ts --cite --stage <stage> --half <half>) and <stage>-retrieval-all.json
 * (its retrieval-only run). Questions are merged across a stage's files; a stage is reported
 * on a half only when every question of that half has a record.
 *
 * s0-before is built from the committed results that the README's 50 of 58 comes from: the
 * CUAD full run with its 5 retried questions replaced by the retry run, plus the EDGAR run.
 *
 * Per stage and half: found and cited (scorer/2.0.0 rule: on-label citations not outnumbered),
 * correct "none", false and off-label citations, citation precision, retries, searches and
 * turns, p50/p95 seconds per question against the 60 s budget, cost per question. Then two
 * retrieval layers on the stage's fixed first query (the labelled section id in the top 3; the
 * labelled text inside the returned text), a retrieval-miss by reading-miss table, and the
 * questions that changed outcome since the previous stage, with ranks before and after.
 * Writes eval/realism/real-rules-stages.json.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeText } from "../../src/world/world.js";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR } from "./lib.js";
import { loadSplit } from "./split.js";

export interface Rec { qid: string; source: string; kind: string; positive: boolean; outcome: string; citations: number; correct: number; off_label: number; false_citations: number; retried?: boolean; searches: number; turns: number; ms: number; usd?: number; found: boolean | null; cited_sections?: string[]; none_check?: unknown }
interface Ret { qid: string; rank: number | null; top: string[]; span_in_top3?: boolean | null; first_shown_hit?: boolean | null }

const STAGES = join(REALISM_REPO_DIR, "stages");
const { flags } = parseArgs();

/** Found and cited the labelled clause, with on-label citations not outnumbered by the rest (scorer/2.0.0). */
export const strictFound = (r: Rec) => r.positive && r.correct > 0 && r.correct >= r.citations - r.correct;
export const right = (r: Rec) => (r.positive ? strictFound(r) : r.outcome === "correct_none");

if (flags["build-s0"]) {
  const read = (f: string) => JSON.parse(readFileSync(join(REALISM_REPO_DIR, f), "utf8"));
  const full = read("real-rules-results.json");
  const retry = read("real-rules-results-retry.json");
  const edgar = read("real-rules-results-edgar.json");
  const ret = read("real-rules-retrieval.json");
  const ledger = typeof flags["old-ledger"] === "string" ? readFileSync(flags["old-ledger"], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  // A resumed run's records cost what its whole resume chain spent on them (the full CUAD run resumed a crashed partial run).
  const chain = (run: string, resumed: string | null) => [run, ...(resumed ? [/rr-\d{8}T\d{6}/.exec(resumed)![0]] : [])];
  const cost = (runs: string[], qid: string) => Math.round(ledger.filter((l) => runs.includes(l.run_id) && l.qid === qid).reduce((a, l) => a + Number(l.cost_usd), 0) * 1e6) / 1e6;
  const recs = [
    ...full.citation.map((r: Rec) => { const x = retry.citation.find((y: Rec) => y.qid === r.qid); return x ? { ...x, usd: cost([retry.run_id], r.qid) } : { ...r, usd: cost(chain(full.run_id, full.resumed_from), r.qid) }; }),
    ...edgar.citation.map((r: Rec) => ({ ...r, usd: cost([edgar.run_id], r.qid) })),
  ];
  writeFileSync(join(STAGES, "s0-before-all.json"), `${JSON.stringify({
    schema: "clarity-realism-real-rules-results/v1", stage: "s0-before", half: "all",
    note: `Built by stages.ts from the committed results behind the README's 50 of 58: ${full.run_id} (CUAD) with its 5 retried questions from ${retry.run_id}, and ${edgar.run_id} (EDGAR). Cost per question from the realism task's ledger. The CUAD run's own first query ran over an index of CUAD alone; retrieval_detail is the 31-agreement index (real-rules-retrieval.json).`,
    runs: [full.run_id, retry.run_id, edgar.run_id], citation: recs, retrieval_detail: ret.retrieval_detail,
  }, null, 2)}\n`);
  console.log(`s0-before: ${recs.length} questions`);
  process.exit(0);
}

const split = loadSplit();
const halves = { tune: new Set(split.tune.questions), test: new Set(split.test.questions), all: new Set([...split.tune.questions, ...split.test.questions]) };
const files = existsSync(STAGES) ? readdirSync(STAGES).filter((f) => f.endsWith(".json")) : [];
const stageNames = [...new Set(files.map((f) => f.replace(/-(retrieval-)?(tune|test|all)\.json$/, "")))].sort();

function loadStage(name: string) {
  const recs = new Map<string, Rec>();
  const ret = new Map<string, Ret>();
  const runs: { file: string; run_id?: string; git_sha?: string }[] = [];
  for (const f of files.filter((x) => x.startsWith(`${name}-`))) {
    const d = JSON.parse(readFileSync(join(STAGES, f), "utf8"));
    runs.push({ file: f, run_id: d.run_id, git_sha: d.git_sha });
    for (const r of (d.retrieval_detail ?? []) as Ret[]) if (f.includes("-retrieval-") || !ret.has(r.qid)) ret.set(r.qid, r);
    for (const r of (d.citation ?? []) as Rec[]) recs.set(r.qid, r);
  }
  return { recs, ret, runs };
}

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

function summarize(rs: Rec[], ret: Map<string, Ret>) {
  const pos = rs.filter((r) => r.positive);
  const neg = rs.filter((r) => !r.positive);
  const sum = (k: keyof Rec) => rs.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  // The labelled section is among the sections the first message shows: the top 3, and from stage 3 the hybrid's 2 added sections too.
  const inTop3 = (r: Rec) => { const x = ret.get(r.qid); return Boolean(x && (x.first_shown_hit ?? (x.rank !== null && x.rank <= 3))); };
  const grid = { retrieval_hit_right: 0, retrieval_hit_wrong: 0, retrieval_miss_right: 0, retrieval_miss_wrong: 0 };
  for (const r of pos) grid[`retrieval_${inTop3(r) ? "hit" : "miss"}_${strictFound(r) ? "right" : "wrong"}` as keyof typeof grid]++;
  const spans = pos.map((r) => ret.get(r.qid)?.span_in_top3).filter((x) => x !== undefined && x !== null);
  return {
    questions: rs.length, positives: pos.length, found_and_cited: pos.filter(strictFound).length, found_and_cited_any: pos.filter((r) => r.outcome === "found_and_cited").length,
    negatives: neg.length, correct_none: neg.filter((r) => r.outcome === "correct_none").length,
    said_none_on_positive: pos.filter((r) => r.outcome === "missed").length,
    citations: sum("citations"), on_label: sum("correct"), off_label: sum("off_label"), false_citations: sum("false_citations"),
    citation_precision: sum("citations") ? Math.round((sum("correct") / sum("citations")) * 1000) / 1000 : null,
    retried: rs.filter((r) => r.retried).length, none_checks: rs.filter((r) => r.none_check).length,
    mean_searches: r1(sum("searches") / rs.length), mean_turns: r1(sum("turns") / rs.length),
    p50_s: r1((q(rs.map((r) => r.ms), 0.5) ?? 0) / 1000), p95_s: r1((q(rs.map((r) => r.ms), 0.95) ?? 0) / 1000), over_60s: rs.filter((r) => r.ms > 60_000).length,
    usd: Math.round(sum("usd") * 1e4) / 1e4, usd_per_question: rs.length ? Math.round((sum("usd") / rs.length) * 1e4) / 1e4 : null,
    retrieval_label_in_first_shown: pos.filter(inTop3).length, retrieval_label_text_in_first_shown: spans.length === pos.length ? spans.filter(Boolean).length : null,
    ...grid,
  };
}

const out: Record<string, unknown> = { schema: "clarity-realism-real-rules-stages/v1", split_seed: split.seed, stages: {} as Record<string, unknown> };
let prev: ReturnType<typeof loadStage> | null = null;
let prevName = "";
for (const name of stageNames) {
  const st = loadStage(name);
  const byHalf: Record<string, unknown> = {};
  for (const [h, ids] of Object.entries(halves)) {
    const rs = [...ids].map((id) => st.recs.get(id)).filter((r): r is Rec => Boolean(r));
    byHalf[h] = rs.length === ids.size ? summarize(rs, st.ret) : { complete: false, records: rs.length, of: ids.size };
  }
  const changes = prev ? [...st.recs.values()].flatMap((r) => {
    const p = prev!.recs.get(r.qid);
    if (!p || right(p) === right(r)) return [];
    const half = halves.tune.has(r.qid) ? "tune" : "test";
    return [{ qid: r.qid, half, change: right(r) ? "improved" : "regressed", rank_before: prev!.ret.get(r.qid)?.rank ?? null, rank_after: st.ret.get(r.qid)?.rank ?? null, cited_before: p.cited_sections ?? [], cited_after: r.cited_sections ?? [] }];
  }) : [];
  (out.stages as Record<string, unknown>)[name] = { runs: st.runs, ...byHalf, changes_since: prev ? prevName : null, changes };
  prev = st;
  prevName = name;
}
writeFileSync(join(REALISM_REPO_DIR, "real-rules-stages.json"), `${JSON.stringify(out, null, 2)}\n`);

const fmt = (s: Record<string, unknown>) => ("complete" in s ? `incomplete (${s.records} of ${s.of})` : `${s.found_and_cited} of ${s.positives}${s.negatives ? `, none ${s.correct_none} of ${s.negatives}` : ""}`);
console.log("| Stage | Tune | Test | All 63 | False citations (all) | Citation precision (all) | Label in the first sections shown (all) | p95 s (all) | $ per question (all) |\n|---|---|---|---|---|---|---|---|---|");
for (const [name, s] of Object.entries(out.stages as Record<string, Record<string, Record<string, unknown>>>)) {
  const a = s.all;
  console.log(`| ${name} | ${fmt(s.tune)} | ${fmt(s.test)} | ${fmt(a)} | ${a.false_citations ?? ""} | ${a.citation_precision ?? ""} | ${a.retrieval_label_in_first_shown ?? ""} | ${a.p95_s ?? ""} | ${a.usd_per_question ?? ""} |`);
}
for (const [name, s] of Object.entries(out.stages as Record<string, { changes: { qid: string; half: string; change: string; rank_before: number | null; rank_after: number | null }[]; changes_since: string | null }>)) {
  if (s.changes.length) console.log(`\n${name} vs ${s.changes_since}: ${s.changes.map((c) => `${c.qid} ${c.change} (${c.half}, rank ${c.rank_before ?? "-"} -> ${c.rank_after ?? "-"})`).join("; ")}`);
}
