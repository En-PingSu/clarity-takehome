/**
 * Unblinds the rescore and computes its measures and tests (docs/evaluation/heldout-fix-prereg.md,
 * sections 5 and 6, all post hoc). No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/rescore-report.ts --unblind
 *
 * Refuses unless reader A read every blinded question, every split between the readers is adjudicated,
 * and the seal's sha256 matches the one blinded.json recorded. Copies the seal into
 * eval/realism/heldout-fix/seal.json and writes eval/realism/heldout-fix/summary.json.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { parseArgs } from "../../lib/common.js";
import { gradeRecords, JUDGE_CACHE, testsOf, type Graded, type Rec } from "../router-round-report.js";
import { holm } from "../router-round-lib.js";
import { gradeProse, type Judge, type RubricRow } from "../rubric-lib.js";
import { grade, passes, settledLabel, yesReadingLabel } from "../settled-key-lib.js";
import { cohenKappa } from "./settle-lib.js";
import { loadKey, type HeldoutRow } from "./corpus.js";
import { citesEveryGroup, kindOf, type KeyV2Row } from "./fix-lib.js";
import { HELDOUT_REPO_DIR } from "./lib.js";
import { decisionMap, splits } from "./rescore-adjudicate.js";
import { BLINDED, OUT, RUN_FILES, sealPath } from "./rescore-blind.js";
import { loadFacts, loadReadings, type ReadingLine } from "./rescore-read.js";
import { bootstrapDiff, consensus, isComplete, sha256, type BlindQuestion, type Cell, type Seal } from "./rescore-lib.js";

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const issuerOf = (q: string) => q.replace(/-(rofr|assignment|change_of_control)$/, "");

/** One saved record, rescored. */
type Scored = {
  qid: string; arm: string; draw: number; kind: string; half: string; readable: boolean;
  /** Consensus per graded fact, and how it was reached. */
  stated: Record<string, boolean>; how: Record<string, string>;
  complete: boolean;
  /** Variants for the reader sensitivity. null: that reader did not read the question. */
  completeA: boolean; completeB: boolean | null; completeBoth: boolean | null; completeEither: boolean | null;
  contradictedA: string[]; contradictedB: string[] | null; contradictedBoth: string[] | null;
};

export function rescore(opts: { seal: Seal; blinded: BlindQuestion[]; readingsA: ReadingLine[]; readingsB: ReadingLine[]; decisions: Map<string, boolean>; gradedOf: (qid: string) => string[]; halfOf: (qid: string) => string }): Scored[] {
  const A = new Map(opts.readingsA.map((l) => [l.qid, l])), B = new Map(opts.readingsB.map((l) => [l.qid, l]));
  const out: Scored[] = [];
  for (const q of opts.blinded) {
    const graded = opts.gradedOf(q.qid);
    const la = A.get(q.qid), lb = B.get(q.qid) ?? null;
    if (!la) throw new Error(`${q.qid}: reader A has not read it`);
    for (const it of q.items) {
      const s = opts.seal.map[q.qid]?.[it.label];
      if (!s) throw new Error(`${q.qid} ${it.label}: not in the seal`);
      const base = { qid: q.qid, arm: s.arm, draw: s.draw, kind: q.kind, half: opts.halfOf(q.qid) };
      if (it.summary === null) {
        const none = Object.fromEntries(graded.map((f) => [f, false]));
        out.push({ ...base, readable: false, stated: none, how: Object.fromEntries(graded.map((f) => [f, "no answer"])), complete: false, completeA: false, completeB: lb ? false : null, completeBoth: lb ? false : null, completeEither: lb ? false : null, contradictedA: [], contradictedB: lb ? [] : null, contradictedBoth: lb ? [] : null });
        continue;
      }
      const ca = (f: string): Cell => { const c = la.cells[it.label]?.[f]; if (!c) throw new Error(`${q.qid} ${it.label}/${f}: reader A gave no verdict`); return c; };
      const cb = (f: string): Cell | undefined => (lb ? lb.cells[it.label]?.[f] : undefined);
      if (lb) for (const f of graded) if (!cb(f)) throw new Error(`${q.qid} ${it.label}/${f}: reader B gave no verdict`);
      const stated: Record<string, boolean> = {}, how: Record<string, string> = {};
      for (const f of graded) {
        const c = consensus(ca(f), cb(f), opts.decisions.get(`${q.qid}|${it.label}|${f}`));
        stated[f] = c.stated; how[f] = c.how;
      }
      const st = (pick: (f: string) => boolean) => isComplete(Object.fromEntries(graded.map((f) => [f, pick(f)])), graded);
      const isS = (c: Cell | undefined) => c?.verdict === "stated";
      const isC = (c: Cell | undefined) => c?.verdict === "contradicted";
      out.push({
        ...base, readable: true, stated, how, complete: st((f) => stated[f]),
        completeA: st((f) => isS(ca(f))),
        completeB: lb ? st((f) => isS(cb(f))) : null,
        completeBoth: lb ? st((f) => isS(ca(f)) && isS(cb(f))) : null,
        completeEither: lb ? st((f) => isS(ca(f)) || isS(cb(f))) : null,
        contradictedA: graded.filter((f) => isC(ca(f))),
        contradictedB: lb ? graded.filter((f) => isC(cb(f))) : null,
        contradictedBoth: lb ? graded.filter((f) => isC(ca(f)) && isC(cb(f))) : null,
      });
    }
  }
  return out;
}

/** Per question: draws passing `pick` for R and C0, and d = R - C0. */
export function pairedBy<T extends { qid: string; arm: string }>(xs: T[], qids: string[], pick: (x: T) => boolean): { qid: string; a: number; b: number; d: number }[] {
  return qids.map((q) => {
    const k = (arm: string) => xs.filter((x) => x.qid === q && x.arm === arm && pick(x)).length;
    return { qid: q, a: k("R"), b: k("C0"), d: k("R") - k("C0") };
  });
}
const agreementLevel = (rows: { qid: string; d: number }[]) => [...new Set(rows.map((r) => issuerOf(r.qid)))].map((i) => ({ issuer: i, d: sum(rows.filter((r) => issuerOf(r.qid) === i).map((r) => r.d)) }));
const full = (rows: { qid: string; a: number; b: number; d: number }[], draws = 3) => ({ ...testsOf(rows), router_complete: sum(rows.map((r) => r.a)), control_complete: sum(rows.map((r) => r.b)), of: rows.length * draws, rate_diff_points: rows.length ? r4((100 * sum(rows.map((r) => r.d))) / (rows.length * draws)) : null });

/**
 * What needs no reader and no seal (--partial): the frozen figures recomputed, citations on key v2 beside
 * the frozen key, correct "none", the moved rows, newly eligible rows, agreement counts, cost per measured
 * positive, and how far the readers got. Written when the rescore cannot finish; it never opens the seal.
 */
function partial() {
  const blindedFile = JSON.parse(readFileSync(BLINDED, "utf8")) as { facts_sha256: string; key_v2_sha256: string; seal_sha256: string; questions: BlindQuestion[] };
  const keyText = readFileSync(join(REPO_ROOT, "eval/realism/heldout/fix/key-v2.json"), "utf8");
  if (sha256(keyText) !== blindedFile.key_v2_sha256) throw new Error("key v2 changed after blinding");
  const runs = RUN_FILES.map((f) => JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8")) as { questions: string[]; results: Rec[] });
  const recs = runs.flatMap((r) => r.results), runQs = runs.flatMap((r) => r.questions);
  const frozenKey = new Map(loadKey().map((k) => [k.qid, k]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: RubricRow[] }).questions.map((r) => [r.qid, r]));
  const cache = (existsSync(JUDGE_CACHE) ? (JSON.parse(readFileSync(JUDGE_CACHE, "utf8")) as { verdicts: Record<string, { field: number | null }> }).verdicts : {});
  const fg = gradeRecords(recs, frozenKey, rubric, (a) => (a.key in cache ? cache[a.key].field : undefined));
  const fgx = fg.map((g) => ({ g, qid: g.rec.qid, arm: g.rec.arm }));
  const frozenPos = (kind?: string) => [...new Set(fg.filter((g) => g.grade === "positive" && (!kind || g.rec.kind === kind)).map((g) => g.rec.qid))].sort();
  const frozenNone = (kind: string) => [...new Set(fg.filter((g) => g.grade === "none" && g.rec.kind === kind).map((g) => g.rec.qid))].sort();
  const v2 = new Map((JSON.parse(keyText) as { questions: KeyV2Row[] }).questions.map((k) => [k.qid, k]));
  const v2pos = (kind?: string) => runQs.filter((q) => v2.get(q)!.grade === "positive" && (!kind || kindOf(q) === kind)).sort();
  const v2Strict = (r: Rec) => passes(grade(r, settledLabel(v2.get(r.qid)! as HeldoutRow), "strict"), v2.get(r.qid)!.grade === "positive");
  const faithfulOf = (r: Rec) => r.cited.filter((c) => c.faithful).map((c) => c.section);
  const cite = recs.map((r) => {
    const k = v2.get(r.qid)!;
    return { qid: r.qid, arm: r.arm, strict: k.grade === "positive" && v2Strict(r), allGroups: k.grade === "positive" && v2Strict(r) && citesEveryGroup(faithfulOf(r), k.required_groups), correctNone: k.grade === "none" && passes(grade(r, settledLabel(k as HeldoutRow), "strict"), false), yes: k.grade === "scope_disputed" && passes(grade(r, yesReadingLabel(k as HeldoutRow), "strict"), true) };
  });
  const cpc = (qids: string[], pick: (x: (typeof cite)[number]) => boolean) => full(pairedBy(cite, qids, pick));
  const fpc = (qids: string[], pick: (x: (typeof fgx)[number]) => boolean) => full(pairedBy(fgx, qids, pick));
  const frozenCoc = fpc(frozenPos("change_of_control"), (x) => Boolean(x.g.complete)), frozenAll = fpc(frozenPos(), (x) => Boolean(x.g.complete));
  const costOf = (qids: string[]) => {
    const m = (arm: string, f: (x: Graded) => number) => { const xs = fg.filter((x) => x.rec.arm === arm && qids.includes(x.rec.qid)); return sum(xs.map(f)) / xs.length; };
    return { questions: qids.length, router_usd_per_answer: r4(m("R", (x) => x.rec.usd)), control_usd_per_answer: r4(m("C0", (x) => x.rec.usd)), measured_ratio: r4(m("R", (x) => x.rec.usd) / m("C0", (x) => x.rec.usd)), router_cold_usd_per_answer: r4(m("R", (x) => x.coldUsd)), cold_ratio: r4(m("R", (x) => x.coldUsd) / m("C0", (x) => x.rec.usd)) };
  };
  const kinds = ["change_of_control", "rofr", "assignment"];
  const byKindCite = kinds.map((k) => ({ kind: k, frozen: fpc(frozenPos(k), (x) => x.g.strict), key_v2: cpc(v2pos(k), (x) => x.strict) }));
  const movedToNone = runQs.filter((q) => frozenKey.get(q)!.grade !== "none" && v2.get(q)!.grade === "none");
  const readingsA = loadReadings("A"), readingsB = loadReadings("B");
  const out = {
    schema: "clarity-heldout-fix-partial/v1", version: "heldout-fix-v1", post_hoc: true, seal_opened: false,
    about: "What the rescore could compute without readers or the seal, when the provider's spend limit stopped reader A after 50 of 136 questions. No term-level corrected result is here: that needs every question read and the seal opened.",
    inputs: { run_files: RUN_FILES, key_v2_sha256: blindedFile.key_v2_sha256, seal_sha256: blindedFile.seal_sha256 },
    reading_progress: {
      blinded_questions: blindedFile.questions.length,
      reader_A: { read: readingsA.length, by_kind: Object.fromEntries(kinds.map((k) => [k, readingsA.filter((l) => kindOf(l.qid) === k).length])), usd: r4(sum(readingsA.map((l) => l.usd))), unread_pairs: sum(readingsA.map((l) => l.unread.length)) },
      reader_B: { read: readingsB.length },
    },
    frozen: { reproduced: frozenCoc.router_complete === 89 && frozenCoc.control_complete === 73 && frozenCoc.of === 153 && frozenAll.router_complete === 208 && frozenAll.control_complete === 190 && frozenAll.of === 408, terms_complete_change_of_control: frozenCoc, terms_complete_whole_router: frozenAll },
    citations: {
      strict_change_of_control: { frozen: fpc(frozenPos("change_of_control"), (x) => x.g.strict), key_v2: cpc(v2pos("change_of_control"), (x) => x.strict), key_v2_all_groups: cpc(v2pos("change_of_control"), (x) => x.allGroups) },
      strict_whole_router: { frozen: fpc(frozenPos(), (x) => x.g.strict), key_v2: cpc(v2pos(), (x) => x.strict), key_v2_all_groups: cpc(v2pos(), (x) => x.allGroups) },
      strict_by_kind: byKindCite.map((x, i) => ({ ...x, key_v2_holm_p: holm(byKindCite.map((y) => y.key_v2.signflip_p))[i] })),
      correct_none_change_of_control: { frozen: fpc(frozenNone("change_of_control"), (x) => x.g.correctNone), key_v2: cpc(runQs.filter((q) => kindOf(q) === "change_of_control" && v2.get(q)!.grade === "none"), (x) => x.correctNone) },
      moved_to_none: movedToNone.map((q) => ({ qid: q, ...cpc([q], (x) => x.correctNone) })),
      scope_disputed_yes_reading: runQs.filter((q) => v2.get(q)!.grade === "scope_disputed").map((q) => ({ qid: q, ...cpc([q], (x) => x.yes) })),
    },
    population: {
      run_questions: runQs.length, frozen_positives: frozenPos().length, key_v2_positives: v2pos().length, key_v2_change_of_control_positives: v2pos("change_of_control").length,
      agreements_key_v2_positives: new Set(v2pos().map(issuerOf)).size, agreements_run: new Set(runQs.map(issuerOf)).size,
      agreements_heldout_measured: new Set([...frozenKey.values()].filter((k) => k.half !== "smoke").map((k) => issuerOf(k.qid))).size,
      newly_eligible_without_answers: [...v2.values()].filter((k) => k.grade === "positive" && k.half !== "smoke" && !runQs.includes(k.qid)).map((k) => k.qid),
    },
    cost_per_measured_positive: { change_of_control_frozen_51: costOf(frozenPos("change_of_control")), change_of_control: costOf(v2pos("change_of_control")), all_positives: costOf(v2pos()), all_run_questions: costOf(runQs), stage1_72_questions: costOf(runs[0].questions) },
  };
  writeFileSync(join(OUT, "partial-summary.json"), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify({ reproduced: out.frozen.reproduced, reading: out.reading_progress, citations_coc: out.citations.strict_change_of_control, cost: out.cost_per_measured_positive, population: out.population }, null, 1));
}

function main() {
  const { flags } = parseArgs();
  if (flags.partial) return partial();
  if (!flags.unblind) throw new Error("--unblind: this reads the seal; run it only after the readings and the adjudication are committed");
  const blindedFile = JSON.parse(readFileSync(BLINDED, "utf8")) as { seal_sha256: string; facts_sha256: string; key_v2_sha256: string; questions: BlindQuestion[] };
  const factsText = readFileSync(join(REPO_ROOT, "eval/realism/heldout/fix/facts.json"), "utf8");
  const keyText = readFileSync(join(REPO_ROOT, "eval/realism/heldout/fix/key-v2.json"), "utf8");
  if (sha256(factsText) !== blindedFile.facts_sha256 || sha256(keyText) !== blindedFile.key_v2_sha256) throw new Error("the corrected facts or key changed after blinding");
  const readingsA = loadReadings("A"), readingsB = loadReadings("B");
  const all = new Set(blindedFile.questions.map((q) => q.qid));
  const missingA = [...all].filter((q) => !readingsA.some((l) => l.qid === q));
  if (missingA.length) throw new Error(`reader A has not read ${missingA.length} questions`);
  const sp = splits(), dm = decisionMap();
  const undecided = sp.filter((s) => !dm.has(`${s.qid}|${s.label}|${s.fact}`));
  if (undecided.length) throw new Error(`${undecided.length} splits are not adjudicated`);
  const sealText = readFileSync(sealPath(), "utf8");
  if (sha256(sealText) !== blindedFile.seal_sha256) throw new Error("the seal's sha256 differs from the one recorded at blinding");
  const seal = JSON.parse(sealText) as Seal;
  writeFileSync(join(OUT, "seal.json"), sealText);

  // ---- frozen, recomputed (prereg 5.3) ----
  const runs = RUN_FILES.map((f) => JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8")) as { questions: string[]; results: Rec[] });
  const recs = runs.flatMap((r) => r.results);
  const runQs = runs.flatMap((r) => r.questions);
  const frozenRows = loadKey(), frozenKey = new Map(frozenRows.map((k) => [k.qid, k]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: RubricRow[] }).questions.map((r) => [r.qid, r]));
  const cache = (existsSync(JUDGE_CACHE) ? (JSON.parse(readFileSync(JUDGE_CACHE, "utf8")) as { verdicts: Record<string, { field: number | null }> }).verdicts : {});
  const judge: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);
  const fg = gradeRecords(recs, frozenKey, rubric, judge);
  const frozenPos = (kind?: string) => [...new Set(fg.filter((g) => g.grade === "positive" && (!kind || g.rec.kind === kind)).map((g) => g.rec.qid))];
  const fgx = fg.map((g) => ({ g, qid: g.rec.qid, arm: g.rec.arm }));
  const frozenCoc = full(pairedBy(fgx, frozenPos("change_of_control"), (x) => Boolean(x.g.complete)));
  const frozenAll = full(pairedBy(fgx, frozenPos(), (x) => Boolean(x.g.complete)));
  const reproduced = frozenCoc.router_complete === 89 && frozenCoc.control_complete === 73 && frozenCoc.of === 153 && frozenAll.router_complete === 208 && frozenAll.control_complete === 190 && frozenAll.of === 408;

  // ---- corrected ----
  const facts = loadFacts();
  const v2 = new Map((JSON.parse(keyText) as { questions: KeyV2Row[] }).questions.map((k) => [k.qid, k]));
  const gradedOf = (qid: string) => facts.get(qid)!.facts.filter((f) => f.graded).map((f) => f.id);
  const scored = rescore({ seal, blinded: blindedFile.questions, readingsA, readingsB, decisions: dm, gradedOf, halfOf: (q) => frozenKey.get(q)!.half });
  const v2pos = (kind?: string) => [...all].filter((q) => v2.get(q)!.grade === "positive" && (!kind || kindOf(q) === kind)).sort();
  const cocQ = v2pos("change_of_control"), allQ = v2pos();
  const movedApart = [...all].filter((q) => v2.get(q)!.grade !== "positive").sort();
  const pc = (qids: string[], pick: (s: Scored) => boolean) => pairedBy(scored, qids, pick);
  const primaryRows = pc(cocQ, (s) => s.complete), allRows = pc(allQ, (s) => s.complete);
  const kinds = ["change_of_control", "rofr", "assignment"];
  const byKind = kinds.map((k) => ({ kind: k, ...full(pc(v2pos(k), (s) => s.complete)) }));
  const kindHolm = holm(byKind.map((x) => x.signflip_p));
  const halves = Object.fromEntries(["A", "B"].map((h) => [h, { change_of_control: full(primaryRows.filter((r) => frozenKey.get(r.qid)!.half === h)), all: full(allRows.filter((r) => frozenKey.get(r.qid)!.half === h)) }]));
  const readB = new Set(readingsB.map((l) => l.qid));
  const variant = (qids: string[], pick: (s: Scored) => boolean | null) => full(pc(qids, (s) => Boolean(pick(s))));
  const bOnlyQ = (qids: string[]) => qids.filter((q) => readB.has(q));
  const c53 = movedApart.filter((q) => kindOf(q) === "change_of_control" && frozenKey.get(q)!.grade === "positive");

  // ---- citations on key v2 (prereg 5.2) ----
  const v2Strict = (r: Rec) => passes(grade(r, settledLabel(v2.get(r.qid)! as HeldoutRow), "strict"), v2.get(r.qid)!.grade === "positive");
  const faithfulOf = (r: Rec) => r.cited.filter((c) => c.faithful).map((c) => c.section);
  const citeRecs = recs.map((r) => ({ qid: r.qid, arm: r.arm, strict: v2.get(r.qid)!.grade === "positive" ? v2Strict(r) : false, allGroups: v2.get(r.qid)!.grade === "positive" ? v2Strict(r) && citesEveryGroup(faithfulOf(r), v2.get(r.qid)!.required_groups) : false, correctNone: v2.get(r.qid)!.grade === "none" ? passes(grade(r, settledLabel(v2.get(r.qid)! as HeldoutRow), "strict"), false) : null, yes: v2.get(r.qid)!.grade === "scope_disputed" ? passes(grade(r, yesReadingLabel(v2.get(r.qid)! as HeldoutRow), "strict"), true) : null }));
  const cpc = (qids: string[], pick: (x: (typeof citeRecs)[number]) => boolean) => pairedBy(citeRecs, qids, pick);
  const runCocNone = runQs.filter((q) => kindOf(q) === "change_of_control" && frozenKey.get(q)!.grade === "none" && v2.get(q)!.grade === "none");
  const movedToNone = runQs.filter((q) => frozenKey.get(q)!.grade !== "none" && v2.get(q)!.grade === "none");

  // ---- contradictions and facts stated (prereg 5.1) ----
  const perArm = (arm: string, qids: string[]) => {
    const xs = scored.filter((s) => s.arm === arm && qids.includes(s.qid));
    return {
      summaries: xs.length, readable: xs.filter((s) => s.readable).length, complete: xs.filter((s) => s.complete).length,
      facts_stated: sum(xs.map((s) => Object.values(s.stated).filter(Boolean).length)), facts_of: sum(xs.map((s) => Object.keys(s.stated).length)),
      contradicted_reader_A: xs.filter((s) => s.contradictedA.length).length,
      contradicted_reader_B: xs.filter((s) => s.contradictedB !== null).length ? xs.filter((s) => (s.contradictedB ?? []).length).length : null,
      contradicted_both: xs.filter((s) => s.contradictedBoth !== null).length ? xs.filter((s) => (s.contradictedBoth ?? []).length).length : null,
      read_by_B: xs.filter((s) => s.completeB !== null).length,
    };
  };

  // ---- reader agreement ----
  const pairsFact: [string, string][] = [], pairsSummary: [string, string][] = [];
  for (const s of scored) {
    if (s.completeB === null || !s.readable) continue;
    const la = readingsA.find((l) => l.qid === s.qid)!, lb = readingsB.find((l) => l.qid === s.qid)!;
    const label = Object.entries(seal.map[s.qid]).find(([, e]) => e.arm === s.arm && e.draw === s.draw)![0];
    for (const f of gradedOf(s.qid)) pairsFact.push([la.cells[label][f].verdict === "stated" ? "s" : "n", lb.cells[label][f].verdict === "stated" ? "s" : "n"]);
    pairsSummary.push([String(s.completeA), String(s.completeB)]);
  }
  const adjudicated = scored.flatMap((s) => Object.entries(s.how).filter(([, h]) => h === "adjudicated").map(([f]) => s.stated[f]));

  // ---- the frozen keyword result against the corrected result, where a frozen term maps one to one ----
  const oneToOne: { qid: string; frozen: string; fact: string }[] = [];
  for (const q of all) {
    const fq = facts.get(q)!;
    const graded = fq.facts.filter((f) => f.graded);
    const uses = new Map<string, number>();
    for (const f of graded) for (const id of f.from) uses.set(id, (uses.get(id) ?? 0) + 1);
    const frozenGraded = new Set((rubric.get(q)?.terms ?? []).filter((t) => t.graded).map((t) => t.id));
    for (const f of graded) if (f.from.length === 1 && uses.get(f.from[0]) === 1 && frozenGraded.has(f.from[0])) oneToOne.push({ qid: q, frozen: f.from[0], fact: f.id });
  }
  const cross = { frozen_stated_corrected_stated: 0, frozen_stated_corrected_not: 0, frozen_missing_corrected_stated: 0, frozen_missing_corrected_not: 0 };
  for (const s of scored) {
    if (!s.readable) continue;
    const r = recs.find((x) => x.qid === s.qid && x.arm === s.arm && x.draw === s.draw)!;
    const p = gradeProse(rubric.get(s.qid)!, r.summary, judge);
    const notStated = new Set([...p.missing, ...p.undecided]);
    for (const m of oneToOne.filter((o) => o.qid === s.qid)) {
      const fz = !notStated.has(m.frozen), cr = s.stated[m.fact];
      cross[fz ? (cr ? "frozen_stated_corrected_stated" : "frozen_stated_corrected_not") : (cr ? "frozen_missing_corrected_stated" : "frozen_missing_corrected_not")]++;
    }
  }

  // ---- cost per measured positive (steering input; descriptive) ----
  const costOf = (qids: string[]) => {
    const g = (arm: string) => fg.filter((x) => x.rec.arm === arm && qids.includes(x.rec.qid));
    const m = (xs: Graded[], f: (x: Graded) => number) => (xs.length ? sum(xs.map(f)) / xs.length : NaN);
    const R = g("R"), C = g("C0");
    return { router_usd: r4(m(R, (x) => x.rec.usd)), control_usd: r4(m(C, (x) => x.rec.usd)), ratio: r4(m(R, (x) => x.rec.usd) / m(C, (x) => x.rec.usd)), router_cold_usd: r4(m(R, (x) => x.coldUsd)), cold_ratio: r4(m(R, (x) => x.coldUsd) / m(C, (x) => x.rec.usd)) };
  };

  // ---- the verdict questions (prereg section 6) ----
  const primary = full(primaryRows), whole = full(allRows);
  const frozenP = frozenCoc.signflip_p;
  const moves = {
    corrected_sum_d: primary.sum_d, frozen_sum_d: frozenCoc.sum_d,
    corrected_rates: { router: primary.router_complete, control: primary.control_complete, of: primary.of }, frozen_rates: { router: 89, control: 73, of: 153 },
    sign_changes: Math.sign(primary.sum_d) !== Math.sign(frozenCoc.sum_d),
    p_crosses_005: (primary.signflip_p < 0.05) !== (frozenP < 0.05), corrected_p: primary.signflip_p, frozen_p: frozenP,
    point_estimate_points: { corrected: primary.rate_diff_points, frozen: frozenCoc.rate_diff_points, moves_5_or_more: Math.abs((primary.rate_diff_points ?? 0) - (frozenCoc.rate_diff_points ?? 0)) >= 5 },
  };
  const rofrHolm = kindHolm[kinds.indexOf("rofr")], asgHolm = kindHolm[kinds.indexOf("assignment")];
  const panel = {
    "1_change_of_control_lead": primary.sum_d > 0 ? (primary.signflip_p >= 0.05 ? "holds: whole-agreement context leads on change of control, not significant" : "becomes: content gain, synthetic gate failed (the router is still not adopted)") : "dropped: no lead on change of control",
    "2_reranking_rofr_assignment": rofrHolm >= 0.05 && asgHolm >= 0.05 ? "holds, as 'no clear improvement' (each kind's Holm-adjusted p >= 0.05)" : `does not hold: Holm-adjusted p ROFR ${rofrHolm.toPrecision(3)}, assignment ${asgHolm.toPrecision(3)}`,
    "3_not_adopted": "holds: the synthetic gate failed on every draw",
  };

  const newlyEligible = [...v2.values()].filter((k) => k.grade === "positive" && k.half !== "smoke" && !runQs.includes(k.qid)).map((k) => k.qid);
  const out = {
    schema: "clarity-heldout-fix-summary/v1", version: "heldout-fix-v1", post_hoc: true,
    inputs: { run_files: RUN_FILES, facts_sha256: blindedFile.facts_sha256, key_v2_sha256: blindedFile.key_v2_sha256, seal_sha256: blindedFile.seal_sha256 },
    frozen: { reproduced, change_of_control: frozenCoc, whole_router: frozenAll },
    population: {
      rescored_questions: all.size, summaries: scored.length, no_answer: scored.filter((s) => !s.readable).length,
      change_of_control_positives: cocQ.length, all_positives: allQ.length, reported_apart: movedApart,
      agreements_all_positives: new Set(allQ.map(issuerOf)).size, agreements_run: new Set(runQs.map(issuerOf)).size,
      newly_eligible_without_answers: newlyEligible,
      read_by_A: readingsA.length, read_by_B: readingsB.length, b_kinds: [...new Set(readingsB.map((l) => kindOf(l.qid)))],
      unread_pairs: { A: sum(readingsA.map((l) => l.unread.length)), B: sum(readingsB.map((l) => l.unread.length)) },
      long_quotes: { A: sum(readingsA.map((l) => l.long_quotes)), B: sum(readingsB.map((l) => l.long_quotes)) },
    },
    measures: Object.fromEntries(["R", "C0"].map((arm) => [arm, { change_of_control: perArm(arm, cocQ), all_positives: perArm(arm, allQ), rofr: perArm(arm, v2pos("rofr")), assignment: perArm(arm, v2pos("assignment")) }])),
    tests: {
      primary_change_of_control: primary,
      whole_router: whole,
      by_kind: byKind.map((x, i) => ({ ...x, holm_p: kindHolm[i] })),
      agreement_level: { change_of_control: { agreements: agreementLevel(primaryRows).length, ...testsOf(agreementLevel(primaryRows)) }, whole_router: { agreements: agreementLevel(allRows).length, ...testsOf(agreementLevel(allRows)) } },
      halves,
      bootstrap: { change_of_control: bootstrapDiff(primaryRows, 3), whole_router: bootstrapDiff(allRows, 3), resamples: 10_000, seed: "heldout-fix-v1" },
      strict_citations_key_v2: { change_of_control: full(cpc(cocQ, (x) => x.strict)), whole_router: full(cpc(allQ, (x) => x.strict)) },
      strict_all_groups_key_v2: { change_of_control: full(cpc(cocQ, (x) => x.allGroups)), whole_router: full(cpc(allQ, (x) => x.allGroups)) },
      correct_none_change_of_control: { questions: runCocNone.length, ...full(cpc(runCocNone, (x) => x.correctNone === true)) },
      moved_to_none: movedToNone.map((q) => ({ qid: q, ...full(cpc([q], (x) => x.correctNone === true)) })),
    },
    reader_sensitivity: {
      change_of_control: {
        reader_A_alone: variant(cocQ, (s) => s.completeA),
        reader_B_alone: variant(bOnlyQ(cocQ), (s) => s.completeB), b_questions: bOnlyQ(cocQ).length,
        both_must_credit: variant(bOnlyQ(cocQ), (s) => s.completeBoth),
        either_credits: variant(bOnlyQ(cocQ), (s) => s.completeEither),
        with_c53_yes_facts: c53.length ? full(pc([...cocQ, ...c53], (s) => s.complete)) : null,
      },
      whole_router: {
        reader_A_alone: variant(allQ, (s) => s.completeA),
        reader_B_alone: variant(bOnlyQ(allQ), (s) => s.completeB), b_questions: bOnlyQ(allQ).length,
        both_must_credit_where_B_read_else_A: variant(allQ, (s) => s.completeBoth ?? s.completeA),
        either_credits_where_B_read_else_A: variant(allQ, (s) => s.completeEither ?? s.completeA),
      },
      c53_apart: c53.map((q) => ({ qid: q, ...full(pc([q], (s) => s.complete)), yes_reading_strict: full(cpc([q], (x) => x.yes === true)) })),
    },
    reader_agreement: {
      per_fact: { pairs: pairsFact.length, raw: pairsFact.length ? r4(pairsFact.filter(([x, y]) => x === y).length / pairsFact.length) : null, kappa: pairsFact.length ? r4(cohenKappa(pairsFact)) : null },
      per_summary_complete: { pairs: pairsSummary.length, raw: pairsSummary.length ? r4(pairsSummary.filter(([x, y]) => x === y).length / pairsSummary.length) : null, kappa: pairsSummary.length ? r4(cohenKappa(pairsSummary)) : null },
      adjudications: { count: adjudicated.length, decided_stated: adjudicated.filter(Boolean).length, decided_not: adjudicated.filter((x) => !x).length },
    },
    frozen_vs_corrected_one_to_one_terms: { mapped_terms: oneToOne.length, ...cross },
    cost_per_measured_positive: { change_of_control: costOf(cocQ), all_positives: costOf(allQ) },
    does_the_change_of_control_result_move: moves,
    panel_wording: panel,
    per_question: allRows.map((r) => ({ ...r, kind: kindOf(r.qid), half: frozenKey.get(r.qid)!.half })),
  };
  writeFileSync(join(OUT, "summary.json"), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify({ reproduced, frozen_coc: [frozenCoc.router_complete, frozenCoc.control_complete, frozenCoc.of, frozenCoc.signflip_p], primary: [primary.router_complete, primary.control_complete, primary.of, primary.sum_d, primary.signflip_p], whole: [whole.router_complete, whole.control_complete, whole.of, whole.sum_d, whole.signflip_p], panel }, null, 1));
  console.log(`wrote ${join(OUT, "summary.json")}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
