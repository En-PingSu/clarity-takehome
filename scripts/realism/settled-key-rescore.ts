/**
 * Re-scores every saved realism citation run under the settled answer key, offline (no model calls):
 * - the historical configurations, stages s0 to s3 (eval/realism/stages/);
 * - the retrieval round's arms C0, A1, A2 and P2 (eval/realism/retrieval-round/cite.json, cite-p2.json), and
 *   its post-hoc Self-Route composite SR-none (C0's record, or A1's where C0 said none);
 * - the miss analysis's draws, C0 and D1 x 3 (eval/realism/miss-analysis/cite-main.json). Its development
 *   pass (cite-dev.json) is excluded here as it is from every measure of that round.
 *
 * Each draw is graded under the committed key (strict, which must reproduce every published number, and
 * clause-level) and under the settled key (strict and clause-level, 53 positives and 5 "none"), with the 5
 * scope-disputed questions reported apart. Every grade goes through scoreOutcome (settled-key-lib.ts).
 *
 *   npx tsx scripts/realism/settled-key-rescore.ts            # writes eval/realism/settled-key-rescore.json
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REALISM_REPO_DIR } from "./lib.js";
import { checkKey, SETTLED_KEY_PATH } from "./build-settled-key.js";
import { citationsOf, committedLabel, grade, passes, settledLabel, yesReadingLabel, type CiteRecord, type Counting, type Label, type SettledRow } from "./settled-key-lib.js";

type Rec = CiteRecord & { expected_sections: string[] };
type Draw = { id: string; group: "historical" | "retrieval round" | "miss analysis"; arm: string; source: string; records: Rec[] };

/** The published strict found-and-cited counts under the committed key (realism.md, retrieval-round.md, miss-analysis.md), positives of 58 and "none" of 5. */
export const PUBLISHED: Record<string, [number, number]> = {
  s0: [50, 5], s1: [51, 5], s2: [52, 5], s3: [50, 5],
  "rr-C0": [52, 5], "rr-A1": [49, 5], "rr-A2": [51, 5], "rr-P2": [52, 5], "rr-SR-none": [52, 5],
  "ma-C0-d1": [51, 5], "ma-C0-d2": [51, 5], "ma-C0-d3": [51, 5], "ma-D1-d1": [51, 5], "ma-D1-d2": [50, 5], "ma-D1-d3": [51, 5],
};

function loadDraws(): Draw[] {
  const draws: Draw[] = [];
  const stageDir = join(REALISM_REPO_DIR, "stages");
  const stageName: Record<string, string> = { "s0-before": "s0", "s1-addresses": "s1", "s2-none-check": "s2", "s3-hybrid": "s3" };
  const byStage = new Map<string, Draw>();
  for (const f of readdirSync(stageDir).filter((x) => x.endsWith(".json")).sort()) {
    const d = JSON.parse(readFileSync(join(stageDir, f), "utf8")) as { stage: string; citation?: Rec[] };
    if (!Array.isArray(d.citation)) continue; // retrieval-only files
    const id = stageName[d.stage];
    if (!id) throw new Error(`unknown stage ${d.stage} in ${f}`);
    const draw = byStage.get(id) ?? { id, group: "historical" as const, arm: d.stage, source: `stages/${f}`, records: [] };
    if (byStage.has(id)) draw.source += `, stages/${f}`;
    draw.records.push(...d.citation);
    byStage.set(id, draw);
  }
  draws.push(...[...byStage.values()].sort((a, b) => a.id.localeCompare(b.id)));
  for (const f of ["cite.json", "cite-p2.json"]) {
    const d = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "retrieval-round", f), "utf8")) as { results: (Rec & { arm: string })[] };
    for (const arm of [...new Set(d.results.map((r) => r.arm))]) draws.push({ id: `rr-${arm}`, group: "retrieval round", arm, source: `retrieval-round/${f}`, records: d.results.filter((r) => r.arm === arm) });
  }
  // The round's post-hoc Self-Route composite, as retrieval-round-report.ts builds it: C0's record, or A1's where C0 said none.
  const c0 = draws.find((x) => x.id === "rr-C0")!, a1 = draws.find((x) => x.id === "rr-A1")!;
  const saidNone = (r: Rec & { citations?: number }) => r.found === false || r.citations === 0;
  draws.push({ id: "rr-SR-none", group: "retrieval round", arm: "SR-none", source: "retrieval-round/cite.json (C0, A1 where C0 said none)", records: c0.records.map((r) => (saidNone(r) ? a1.records.find((x) => x.qid === r.qid)! : r)) });
  const ma = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "miss-analysis", "cite-main.json"), "utf8")) as { results: (Rec & { arm: string; draw: number })[] };
  for (const arm of ["C0", "D1"]) for (const n of [1, 2, 3]) draws.push({ id: `ma-${arm}-d${n}`, group: "miss analysis", arm, source: "miss-analysis/cite-main.json", records: ma.results.filter((r) => r.arm === arm && r.draw === n) });
  return draws;
}

const short = (qid: string) => qid.replace(/^REAL-/, "");
type Tally = { pass: number; of: number };
const tally = (xs: boolean[]): Tally => ({ pass: xs.filter(Boolean).length, of: xs.length });
const fmt = (t: Tally) => `${t.pass}/${t.of}`;

function main() {
  const key = JSON.parse(readFileSync(SETTLED_KEY_PATH, "utf8")) as { version: string; questions: SettledRow[] };
  const problems = checkKey(key as Parameters<typeof checkKey>[0]);
  if (problems.length) throw new Error(`the settled key does not match its own provenance:\n${problems.join("\n")}`);
  const rows = new Map(key.questions.map((r) => [r.qid, r]));
  const graded = key.questions.filter((r) => r.grade !== "scope_disputed");
  const disputed = key.questions.filter((r) => r.grade === "scope_disputed");
  // Sections only the audit's non-blind revision adds: grades are also checked without them.
  const nonBlindOnly = new Map(key.questions.filter((r) => r.readings.audit.blind === false && r.grade === "positive").map((r) => [r.qid, r.accepted.filter((s) => ![...r.readings.second.required, ...r.readings.second.acceptable].includes(s) && !r.required.includes(s))]));

  const out: Record<string, unknown> = {};
  const perQuestion = new Map<string, { old: number; settled: number; draws: number }>();
  const lines: string[] = [];
  for (const d of loadDraws()) {
    const recs = new Map(d.records.map((r) => [r.qid, r]));
    if (recs.size !== d.records.length || recs.size !== key.questions.length) throw new Error(`${d.id}: ${d.records.length} records for ${key.questions.length} questions`);
    const g = (r: Rec, label: Label, c: Counting) => passes(grade(r, label, c), label.positive);
    const res = (filter: (row: SettledRow) => boolean, label: (row: SettledRow, r: Rec) => Label, c: Counting, positive: boolean) =>
      tally(key.questions.filter(filter).filter((row) => label(row, recs.get(row.qid)!).positive === positive).map((row) => g(recs.get(row.qid)!, label(row, recs.get(row.qid)!), c)));
    const old = (r: SettledRow, rec: Rec) => committedLabel(rec.expected_sections);
    const settled = (r: SettledRow) => settledLabel(r);
    const isGraded = (r: SettledRow) => r.grade !== "scope_disputed";
    const half = (h: string) => (r: SettledRow) => isGraded(r) && r.half === h;
    const all = () => true;
    const summary = {
      group: d.group, arm: d.arm, source: d.source,
      committed_strict: { positives: res(all, old, "strict", true), none: res(all, old, "strict", false) },
      committed_clause: { positives: res(all, old, "clause", true), none: res(all, old, "clause", false) },
      settled_strict: { positives: res(isGraded, settled, "strict", true), none: res(isGraded, settled, "strict", false), tune: res(half("tune"), settled, "strict", true), test: res(half("test"), settled, "strict", true) },
      settled_clause: { positives: res(isGraded, settled, "clause", true), none: res(isGraded, settled, "clause", false) },
      committed_strict_by_half: { tune: res((r) => r.half === "tune", old, "strict", true), test: res((r) => r.half === "test", old, "strict", true) },
    };
    const pub = PUBLISHED[d.id];
    if (!pub || summary.committed_strict.positives.pass !== pub[0] || summary.committed_strict.none.pass !== pub[1])
      throw new Error(`${d.id}: the committed key gives ${fmt(summary.committed_strict.positives)} + ${fmt(summary.committed_strict.none)}, but the published number is ${pub}`);
    const misses = (label: (row: SettledRow, r: Rec) => Label, c: Counting, filter: (row: SettledRow) => boolean) =>
      key.questions.filter(filter).filter((row) => !g(recs.get(row.qid)!, label(row, recs.get(row.qid)!), c)).map((row) => short(row.qid));
    const disputedReport = Object.fromEntries(disputed.map((row) => {
      const r = recs.get(row.qid)!;
      const { faithful, total } = citationsOf(r);
      const none = grade(r, { positive: false, required: [], accepted: [] }, "strict").outcome === "correct_none";
      return [short(row.qid), { answer: none ? "none" : total ? "cited" : "other", cited: faithful, committed_strict_pass: g(r, committedLabel(r.expected_sections), "strict"), yes_reading_strict_pass: g(r, yesReadingLabel(row), "strict") }];
    }));
    // A grade that rests on a section only the audit's non-blind revision accepts.
    const restsOnNonBlind = [...nonBlindOnly].filter(([qid, extra]) => extra.length && g(recs.get(qid)!, settledLabel(rows.get(qid)!), "strict") && !g(recs.get(qid)!, { ...settledLabel(rows.get(qid)!), accepted: rows.get(qid)!.accepted.filter((s) => !extra.includes(s)) }, "strict")).map(([qid]) => short(qid));
    out[d.id] = {
      ...summary,
      missed: { committed_strict: misses(old, "strict", all), settled_strict: misses(settled, "strict", isGraded), settled_clause: misses(settled, "clause", isGraded) },
      committed_pass_settled_fail: graded.filter((row) => g(recs.get(row.qid)!, old(row, recs.get(row.qid)!), "strict") && !g(recs.get(row.qid)!, settled(row), "strict")).map((row) => short(row.qid)),
      committed_fail_settled_pass: graded.filter((row) => !g(recs.get(row.qid)!, old(row, recs.get(row.qid)!), "strict") && g(recs.get(row.qid)!, settled(row), "strict")).map((row) => short(row.qid)),
      scope_disputed: disputedReport,
      rests_on_non_blind_section: restsOnNonBlind,
    };
    // Per-question counts cover the 14 recorded draws; the SR-none composite reuses C0's and A1's records.
    if (d.id !== "rr-SR-none") for (const row of key.questions) {
      const p = perQuestion.get(row.qid) ?? { old: 0, settled: 0, draws: 0 };
      const r = recs.get(row.qid)!;
      p.draws++;
      if (g(r, old(row, r), "strict")) p.old++;
      if (isGraded(row) && g(r, settled(row), "strict")) p.settled++;
      perQuestion.set(row.qid, p);
    }
    const s = out[d.id] as typeof summary & { missed: { settled_strict: string[] }; scope_disputed: Record<string, { answer: string }> };
    lines.push(`${d.id.padEnd(9)} committed ${fmt(s.committed_strict.positives)} + ${fmt(s.committed_strict.none)} (clause ${fmt(s.committed_clause.positives)})` +
      ` | settled strict ${fmt(s.settled_strict.positives)} + ${fmt(s.settled_strict.none)} (tune ${fmt(s.settled_strict.tune)}, test ${fmt(s.settled_strict.test)}), clause ${fmt(s.settled_clause.positives)} + ${fmt(s.settled_clause.none)}` +
      ` | disputed "none" ${Object.values(s.scope_disputed).filter((x) => x.answer === "none").length}/${disputed.length} | settled misses: ${s.missed.settled_strict.join(", ") || "none"}`);
  }

  // Paired totals over a group's draws, by half.
  const sumOver = (ids: string[], pick: (x: Record<string, Record<string, Tally>>) => Tally): Tally =>
    ids.reduce((a, id) => { const t = pick(out[id] as Record<string, Record<string, Tally>>); return { pass: a.pass + t.pass, of: a.of + t.of }; }, { pass: 0, of: 0 });
  const totals: Record<string, unknown> = {};
  for (const arm of ["C0", "D1"]) {
    const ids = [1, 2, 3].map((n) => `ma-${arm}-d${n}`);
    totals[`ma-${arm}`] = {
      committed_strict: { tune: sumOver(ids, (x) => x.committed_strict_by_half.tune), test: sumOver(ids, (x) => x.committed_strict_by_half.test), all: sumOver(ids, (x) => x.committed_strict.positives), none: sumOver(ids, (x) => x.committed_strict.none) },
      settled_strict: { tune: sumOver(ids, (x) => x.settled_strict.tune), test: sumOver(ids, (x) => x.settled_strict.test), all: sumOver(ids, (x) => x.settled_strict.positives), none: sumOver(ids, (x) => x.settled_strict.none) },
      settled_clause: { all: sumOver(ids, (x) => x.settled_clause.positives), none: sumOver(ids, (x) => x.settled_clause.none) },
    };
  }

  const questions = key.questions.map((row) => ({ qid: row.qid, half: row.half, grade: row.grade, committed_strict_passes: perQuestion.get(row.qid)!.old, settled_strict_passes: row.grade === "scope_disputed" ? null : perQuestion.get(row.qid)!.settled, draws: perQuestion.get(row.qid)!.draws }));
  const file = join(REALISM_REPO_DIR, "settled-key-rescore.json");
  writeFileSync(file, `${JSON.stringify({
    schema: "clarity-realism-settled-key-rescore/v1", key_version: key.version,
    note: "Every saved citation draw graded offline under the committed key and the settled key (scripts/realism/settled-key-rescore.ts). Strict counts every citation; clause counts parts of one clause once and a sub-section with a labelled parent. Settled positives are of 53 and \"none\" of 5; the 5 scope-disputed questions are reported apart. The committed key's strict numbers reproduce the published ones (checked).",
    draws: out, miss_analysis_totals: totals, questions,
  }, null, 1)}\n`);
  console.log(lines.join("\n"));
  console.log(`\nmiss analysis totals over 3 draws: ${JSON.stringify(totals)}`);
  console.log(`\nper question (strict passes in the ${questions[0].draws} recorded draws, committed -> settled), where they differ:`);
  for (const q of questions) if (q.committed_strict_passes !== q.settled_strict_passes) console.log(`  ${short(q.qid).padEnd(26)} ${q.grade.padEnd(14)} ${q.committed_strict_passes} -> ${q.settled_strict_passes ?? "apart"}`);
  console.log(`\nwrote ${file}`);
}

main();
