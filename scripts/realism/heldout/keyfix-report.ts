/**
 * Unblinds the key v3 re-grade and computes its measures and tests (docs/evaluation/heldout-keyfix-prereg.md,
 * sections 7, 9.3, 10 and 11; all post hoc). No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/keyfix-report.ts --unblind
 *
 * Fail-closed (section 9.3): before the seal is opened, every input digest, every reading's request digest,
 * the readings' completeness, every adjudication decision, the frozen baseline, key v2's baseline and the
 * synthetic gate file are checked; any failure exits 1 and writes nothing. The seal is then checked
 * against the blinded file and the saved records, again before anything is written. Only then are
 * eval/realism/heldout-keyfix/summary.json and the seal's copy (seal.json) written.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { parseArgs } from "../../lib/common.js";
import { gradeRecords, JUDGE_CACHE, testsOf, type Rec } from "../router-round-report.js";
import { holm } from "../router-round-lib.js";
import type { Judge, RubricRow } from "../rubric-lib.js";
import { grade, passes, settledLabel } from "../settled-key-lib.js";
import { cohenKappa } from "./settle-lib.js";
import { loadKey, type HeldoutRow } from "./corpus.js";
import { citesEveryGroup, kindOf, type KeyV2Row } from "./fix-lib.js";
import { build3, FIX3_DIR } from "./fix3-build.js";
import { operativeCoverage, type KeyV3Row } from "./fix3-lib.js";
import { HELDOUT_REPO_DIR } from "./lib.js";
import { ADJUDICATION3, ADJ_FIXTURES_RESULT, DISAGREEMENTS3, checkDecisions, deriveSplits, joinedReadings, loadDecisions3, type Split3 } from "./keyfix-adjudicate.js";
import { BLINDED3, seal3Path, summaryDigest, type BlindedFile3 } from "./keyfix-blind.js";
import { KEYFIX_OUT, KEYFIX_VERSION, quoteCheck, sha256, uniqueMap } from "./keyfix-lib.js";
import { fixtures3ResultPath, gradedIds, loadFacts3, loadReadings3, plan } from "./keyfix-read.js";
import { decisionMap as v2DecisionMap } from "./rescore-adjudicate.js";
import { BLINDED as V2_BLINDED, RUN_FILES } from "./rescore-blind.js";
import { bootstrapDiff, readable, type BlindQuestion, type Cell, type Seal } from "./rescore-lib.js";
import { loadFacts as v2Facts, loadReadings as v2Readings, type ReadingLine } from "./rescore-read.js";
import { pairedBy, rescore } from "./rescore-report.js";

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const issuerOf = (q: string) => q.replace(/-(rofr|assignment|change_of_control)$/, "");
const KINDS = ["change_of_control", "rofr", "assignment"];
/** The synthetic gate file the "not adopted" verdict is read from (prereg 9.3, item 5). */
export const GATE_FILE = "eval/realism/router-round/synthetic.json";
export const GATE_SHA256 = "db1eb0889b0ed53b390581cc098280f7f665be37335169a32fcbc42ef74ec6d2";
/** The baselines that must reproduce before the seal is opened (prereg 9.3, items 3 and 4). */
export const BASELINES = {
  frozen: { change_of_control: [89, 73, 153], whole_router: [208, 190, 408] },
  key_v2: {
    change_of_control: [104, 88, 150], change_of_control_p: 0.050262451171875, whole_router: [263, 238, 405],
    strict: { change_of_control: [147, 148, 150], whole_router: [399, 397, 405] },
    all_groups: { change_of_control: [142, 124, 150], whole_router: [390, 367, 405] },
  },
} as const;

type Rows = { qid: string; a: number; b: number; d: number }[];
export const full = (rows: Rows, draws = 3) => {
  const t = testsOf(rows);
  return { ...t, signflip_p_8: Number(t.signflip_p.toPrecision(8)), router_complete: sum(rows.map((r) => r.a)), control_complete: sum(rows.map((r) => r.b)), of: rows.length * draws, rate_diff_points: rows.length ? r4((100 * sum(rows.map((r) => r.d))) / (rows.length * draws)) : null };
};
export const agreementLevel = (rows: Rows) => [...new Set(rows.map((r) => issuerOf(r.qid)))].map((i) => ({ issuer: i, d: sum(rows.filter((r) => issuerOf(r.qid) === i).map((r) => r.d)) }));
const triple = (x: { router_complete: number; control_complete: number; of: number }) => [x.router_complete, x.control_complete, x.of];
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Every check of prereg 9.3 that comes before the seal, as a pure function of its inputs. Empty passes. */
export function preflight(i: {
  digests: { recorded: Record<string, string>; actual: Record<string, string> };
  requestDigests: { where: string; stored: string | null; planned: string | null }[];
  missingA: string[]; incompleteB: string[]; readingErrors: string[];
  decisionProblems: string[];
  frozen: { change_of_control: number[]; whole_router: number[] };
  keyV2: { change_of_control: number[]; change_of_control_p: number; whole_router: number[]; strict: { change_of_control: number[]; whole_router: number[] }; all_groups: { change_of_control: number[]; whole_router: number[] } };
  gate: { sha256: string; passes: unknown };
}): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(i.digests.recorded)) if (i.digests.actual[k] !== v) out.push(`input digest: ${k} is ${i.digests.actual[k] ?? "missing"}, recorded ${v}`);
  for (const r of i.requestDigests) if (r.stored !== r.planned) out.push(`request digest: ${r.where} was read with ${r.stored}, but re-derives as ${r.planned}`);
  for (const q of i.missingA) out.push(`completeness: reader A has not read ${q}`);
  for (const q of i.incompleteB) out.push(`completeness: reader B's reading of ${q} is incomplete`);
  out.push(...i.readingErrors.map((e) => `readings: ${e}`), ...i.decisionProblems.map((p) => `adjudication: ${p}`));
  const fb = BASELINES.frozen, kb = BASELINES.key_v2;
  if (!same(i.frozen.change_of_control, fb.change_of_control) || !same(i.frozen.whole_router, fb.whole_router)) out.push(`frozen baseline: ${i.frozen.change_of_control} and ${i.frozen.whole_router}, expected ${fb.change_of_control} and ${fb.whole_router}`);
  if (!same(i.keyV2.change_of_control, kb.change_of_control) || Math.abs(i.keyV2.change_of_control_p - kb.change_of_control_p) > 1e-12 || !same(i.keyV2.whole_router, kb.whole_router)) out.push(`key v2 baseline: ${i.keyV2.change_of_control} (p ${i.keyV2.change_of_control_p}) and ${i.keyV2.whole_router}, expected ${kb.change_of_control} (p ${kb.change_of_control_p}) and ${kb.whole_router}`);
  for (const m of ["strict", "all_groups"] as const) for (const p of ["change_of_control", "whole_router"] as const) if (!same(i.keyV2[m][p], kb[m][p])) out.push(`key v2 ${m} citations, ${p}: ${i.keyV2[m][p]}, expected ${kb[m][p]}`);
  if (i.gate.sha256 !== GATE_SHA256) out.push(`gate file: ${GATE_FILE} has sha256 ${i.gate.sha256}, expected ${GATE_SHA256}`);
  if (i.gate.passes !== false) out.push(`gate file: gate.passes is ${JSON.stringify(i.gate.passes)}, not false`);
  return out;
}

/** The seal's checks (prereg 9.3, item 6). Empty passes. */
export function checkSeal(seal: Seal, sealText: string, blinded: BlindedFile3, recs: { qid: string; arm: string; draw: number; answered: boolean; summary: string | null }[]): string[] {
  const out: string[] = [];
  if (sha256(sealText) !== blinded.seal_sha256) return ["the seal's sha256 differs from the one recorded at blinding"];
  let byKey: Map<string, (typeof recs)[number]>;
  try { byKey = uniqueMap(recs.map((r) => [`${r.qid}|${r.arm}|${r.draw}`, r]), "saved records"); } catch (e) { return [(e as Error).message]; }
  const seen = new Set<string>();
  for (const q of blinded.questions) {
    const m = seal.map[q.qid];
    if (!m) { out.push(`${q.qid}: not in the seal`); continue; }
    if (Object.keys(m).length !== q.items.length) out.push(`${q.qid}: the seal has ${Object.keys(m).length} labels, the blinded file ${q.items.length}`);
    for (const it of q.items) {
      const e = m[it.label];
      if (!e) { out.push(`${q.qid} ${it.label}: not in the seal`); continue; }
      const k = `${q.qid}|${e.arm}|${e.draw}`;
      if (seen.has(k)) out.push(`${k}: sealed twice`);
      seen.add(k);
      const r = byKey.get(k);
      if (!r) { out.push(`${k}: no saved record`); continue; }
      if (summaryDigest(readable(r)) !== it.summary_sha256) out.push(`${k}: the saved summary differs from the blinded item ${it.label}`);
    }
  }
  if (Object.keys(seal.map).length !== blinded.questions.length) out.push(`the seal has ${Object.keys(seal.map).length} questions, the blinded file ${blinded.questions.length}`);
  return out;
}

function main() {
  const { flags } = parseArgs();
  if (!flags.unblind) throw new Error("--unblind: run it only after every reading and decision is committed");
  const fail = (what: string, problems: string[]) => { for (const p of problems) console.error(p); console.error(`${what}: ${problems.length} problems; nothing written, the seal ${what === "seal" ? "was not copied" : "was not opened"}`); process.exit(1); };

  // ---- inputs ----
  const blinded = JSON.parse(readFileSync(BLINDED3, "utf8")) as BlindedFile3;
  const fix = build3();
  const factsText = readFileSync(join(FIX3_DIR, "facts.json"), "utf8"), keyText = readFileSync(join(FIX3_DIR, "key-v3.json"), "utf8");
  const recorded: Record<string, string> = { ...blinded.run_files_sha256, "facts-v3": blinded.facts_v3_sha256, "key-v3": blinded.key_v3_sha256 };
  const actual: Record<string, string> = { ...Object.fromEntries(RUN_FILES.map((f) => [f, sha256(readFileSync(join(REPO_ROOT, f)))])), "facts-v3": sha256(factsText), "key-v3": sha256(keyText) };
  if (fix.problems.length || fix.files["facts.json"] !== factsText || fix.files["key-v3.json"] !== keyText) actual["key-v3-build"] = "does not re-derive", recorded["key-v3-build"] = "re-derives";
  const facts = loadFacts3();
  const readingErrors: string[] = [];
  const safe = <T,>(f: () => T, fallback: T): T => { try { return f(); } catch (e) { readingErrors.push((e as Error).message); return fallback; } };
  const linesA = safe(() => loadReadings3("A"), new Map()), linesB = safe(() => loadReadings3("B"), new Map());
  const planA = plan(blinded.questions, facts, "A"), planB = plan(blinded.questions, facts, "B");
  const requestDigests = [
    ...planA.filter((p) => linesA.has(`${p.qid}#${p.chunk}`)).map((p) => ({ where: `A ${p.qid}#${p.chunk}`, stored: linesA.get(`${p.qid}#${p.chunk}`)!.request_sha256, planned: p.digest })),
    ...planB.filter((p) => linesB.has(`${p.qid}#${p.chunk}`)).map((p) => ({ where: `B ${p.qid}#${p.chunk}`, stored: linesB.get(`${p.qid}#${p.chunk}`)!.request_sha256, planned: p.digest })),
  ];
  const plannedKeys = new Set(planA.map((p) => `${p.qid}#${p.chunk}`));
  for (const [k] of [...linesA, ...linesB]) if (!plannedKeys.has(k)) readingErrors.push(`${k}: a reading of no planned call`);
  const missingA = planA.filter((p) => !linesA.has(`${p.qid}#${p.chunk}`)).map((p) => `${p.qid}#${p.chunk}`);
  const bQs = new Set([...linesB.values()].map((l) => l.qid));
  const incompleteB = planB.filter((p) => bQs.has(p.qid) && !linesB.has(`${p.qid}#${p.chunk}`)).map((p) => `${p.qid}#${p.chunk}`);
  const A = safe(() => joinedReadings("A", linesA), new Map()), B = safe(() => joinedReadings("B", linesB), new Map());
  const stored = existsSync(DISAGREEMENTS3) ? (JSON.parse(readFileSync(DISAGREEMENTS3, "utf8")) as { items: Split3[] }).items : null;
  const decisionProblems = stored ? safe(() => checkDecisions(stored, deriveSplits(blinded.questions, A, B), loadDecisions3()), ["could not derive the splits"]) : [`${DISAGREEMENTS3} does not exist`];

  // ---- the frozen baseline (no seal) ----
  const runs = RUN_FILES.map((f) => JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8")) as { questions: string[]; results: Rec[] });
  const recs = runs.flatMap((r) => r.results), runQs = runs.flatMap((r) => r.questions);
  const frozenRows = loadKey(), frozenKey = new Map(frozenRows.map((k) => [k.qid, k]));
  const rubric = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "rubric.json"), "utf8")) as { questions: RubricRow[] }).questions.map((r) => [r.qid, r]));
  const cache = existsSync(JUDGE_CACHE) ? (JSON.parse(readFileSync(JUDGE_CACHE, "utf8")) as { verdicts: Record<string, { field: number | null }> }).verdicts : {};
  const judge: Judge = (a) => (a.key in cache ? cache[a.key].field : undefined);
  const fg = gradeRecords(recs, frozenKey, rubric, judge);
  const fgx = fg.map((g) => ({ g, qid: g.rec.qid, arm: g.rec.arm }));
  const frozenPos = (kind?: string) => [...new Set(fg.filter((g) => g.grade === "positive" && (!kind || g.rec.kind === kind)).map((g) => g.rec.qid))];
  const frozenCoc = full(pairedBy(fgx, frozenPos("change_of_control"), (x) => Boolean(x.g.complete))), frozenAll = full(pairedBy(fgx, frozenPos(), (x) => Boolean(x.g.complete)));

  // ---- key v2's baseline: its committed readings and decisions, through its own scorer and (already public) seal ----
  const v2Blinded = (JSON.parse(readFileSync(V2_BLINDED, "utf8")) as { questions: BlindQuestion[] }).questions;
  const v2Seal = JSON.parse(readFileSync(join(REPO_ROOT, "eval/realism/heldout-fix/seal.json"), "utf8")) as Seal;
  const f2 = v2Facts();
  const scored2 = rescore({ seal: v2Seal, blinded: v2Blinded, readingsA: v2Readings("A"), readingsB: v2Readings("B"), decisions: v2DecisionMap(), gradedOf: (q) => f2.get(q)!.facts.filter((f) => f.graded).map((f) => f.id), halfOf: (q) => frozenKey.get(q)!.half });
  const v2 = new Map((JSON.parse(readFileSync(join(REPO_ROOT, "eval/realism/heldout/fix/key-v2.json"), "utf8")) as { questions: KeyV2Row[] }).questions.map((k) => [k.qid, k]));
  const blindQs = blinded.questions.map((q) => q.qid);
  const v2pos = (kind?: string) => blindQs.filter((q) => v2.get(q)!.grade === "positive" && (!kind || kindOf(q) === kind)).sort();
  const v2Coc = full(pairedBy(scored2, v2pos("change_of_control"), (s) => s.complete)), v2All = full(pairedBy(scored2, v2pos(), (s) => s.complete));
  const faithfulOf = (r: Rec) => r.cited.filter((c) => c.faithful).map((c) => c.section);
  const strictOn = (k: HeldoutRow, r: Rec) => k.grade === "positive" && passes(grade(r, settledLabel(k), "strict"), true);
  const v3 = new Map((JSON.parse(keyText) as { questions: KeyV3Row[] }).questions.map((k) => [k.qid, k]));
  const cite = recs.map((r) => {
    const k2 = v2.get(r.qid)!, k3 = v3.get(r.qid)!;
    const s2 = strictOn(k2, r), s3 = strictOn(k3, r);
    return { qid: r.qid, arm: r.arm, v2Strict: s2, v2AllGroups: s2 && citesEveryGroup(faithfulOf(r), k2.required_groups), v3Strict: s3, v3Operative: k3.grade === "positive" && operativeCoverage(s3, faithfulOf(r), k3) };
  });
  const cpc = (qids: string[], pick: (x: (typeof cite)[number]) => boolean) => full(pairedBy(cite, qids, pick));
  const v2Cite = { strict: { change_of_control: triple(cpc(v2pos("change_of_control"), (x) => x.v2Strict)), whole_router: triple(cpc(v2pos(), (x) => x.v2Strict)) }, all_groups: { change_of_control: triple(cpc(v2pos("change_of_control"), (x) => x.v2AllGroups)), whole_router: triple(cpc(v2pos(), (x) => x.v2AllGroups)) } };

  const gateText = readFileSync(join(REPO_ROOT, GATE_FILE));
  const gate = (JSON.parse(gateText.toString("utf8")) as { gate?: { passes?: unknown } }).gate;
  const problems = preflight({
    digests: { recorded, actual }, requestDigests, missingA, incompleteB, readingErrors, decisionProblems,
    frozen: { change_of_control: triple(frozenCoc), whole_router: triple(frozenAll) },
    keyV2: { change_of_control: triple(v2Coc), change_of_control_p: v2Coc.signflip_p, whole_router: triple(v2All), ...v2Cite },
    gate: { sha256: sha256(gateText), passes: gate?.passes },
  });
  if (problems.length) fail("preflight", problems);

  // ---- the seal (prereg 9.3, item 6) ----
  const sealText = readFileSync(seal3Path(), "utf8");
  const seal = JSON.parse(sealText) as Seal;
  const sealProblems = checkSeal(seal, sealText, blinded, recs.filter((r) => blindQs.includes(r.qid)) as unknown as { qid: string; arm: string; draw: number; answered: boolean; summary: string | null }[]);
  if (sealProblems.length) fail("seal", sealProblems);

  // ---- key v3, scored ----
  const decisions = new Map<string, boolean>();
  const d3 = loadDecisions3();
  for (const s of stored!) decisions.set(`${s.qid}|${s.label}|${s.fact}`, d3.get(s.id)!.stated);
  const asLines = (m: Map<string, { qid: string; labels: string[]; facts: string[]; cells: Record<string, Record<string, Cell>> }>) => [...m.values()] as unknown as ReadingLine[];
  const gradedOf3 = (q: string) => gradedIds(facts.get(q)!);
  const scored3 = rescore({ seal, blinded: blinded.questions, readingsA: asLines(A), readingsB: asLines(B), decisions, gradedOf: gradedOf3, halfOf: (q) => frozenKey.get(q)!.half });
  const v3pos = (kind?: string) => blindQs.filter((q) => v3.get(q)!.grade === "positive" && (!kind || kindOf(q) === kind)).sort();
  const cocQ = v3pos("change_of_control"), allQ = v3pos();
  const apart = blindQs.filter((q) => v3.get(q)!.grade !== "positive").sort();
  type S3 = (typeof scored3)[number];
  const pc = (qids: string[], pick: (s: S3) => boolean) => pairedBy(scored3, qids, pick);
  const readB = new Set(B.keys());
  const bAll = (qids: string[]) => qids.every((q) => readB.has(q));
  /** Pairs a reader's two attempts left without a verdict (scored `absent`, as in key v2). */
  const unreadOn = (r: "A" | "B", qids: string[]) => sum(qids.map((q) => (r === "A" ? A : B).get(q)?.unread.length ?? 0));
  const rules: Record<string, (s: S3) => boolean> = {
    adjudicated: (s) => s.complete, reader_A_alone: (s) => s.completeA, reader_B_alone: (s) => Boolean(s.completeB),
    both_must_credit: (s) => Boolean(s.completeBoth ?? s.completeA), either_credits: (s) => Boolean(s.completeEither ?? s.completeA),
  };
  const ruleTable = (qids: string[]) => Object.fromEntries(Object.entries(rules).map(([k, f]) => {
    const q = k === "reader_B_alone" ? qids.filter((x) => readB.has(x)) : qids;
    const rows = pc(q, f);
    return [k, { questions: q.length, ...full(rows), agreement_level: { agreements: agreementLevel(rows).length, ...testsOf(agreementLevel(rows)) } }];
  }));
  const primaryRows = pc(cocQ, (s) => s.complete), allRows = pc(allQ, (s) => s.complete);
  const primary = full(primaryRows), whole = full(allRows);
  const byKind = KINDS.map((k) => ({ kind: k, ...full(pc(v3pos(k), (s) => s.complete)) }));
  const kindHolm = holm(byKind.map((x) => x.signflip_p));
  const halves = Object.fromEntries(["A", "B"].map((h) => [h, { change_of_control: full(primaryRows.filter((r) => frozenKey.get(r.qid)!.half === h)), whole_router: full(allRows.filter((r) => frozenKey.get(r.qid)!.half === h)) }]));
  const cocRules = ruleTable(cocQ), wholeRules = ruleTable(allQ);

  // ---- reader agreement, quotes, contradictions ----
  const labelOf = (s: S3) => Object.entries(seal.map[s.qid]).find(([, e]) => e.arm === s.arm && e.draw === s.draw)![0];
  const agreement = (qids: string[]) => {
    const pf: [string, string][] = [], ps: [string, string][] = [];
    let aPartialBStated = 0, aStatedBNot = 0, bStatedANot = 0;
    for (const s of scored3) {
      if (!qids.includes(s.qid) || !s.readable || s.completeB === null) continue;
      const la = A.get(s.qid)!, lb = B.get(s.qid)!, label = labelOf(s);
      for (const f of gradedOf3(s.qid)) {
        const va = la.cells[label][f].verdict, vb = lb.cells[label][f].verdict;
        pf.push([va === "stated" ? "s" : "n", vb === "stated" ? "s" : "n"]);
        if (va === "partial" && vb === "stated") aPartialBStated++;
        if (va === "stated" && vb !== "stated") aStatedBNot++;
        if (vb === "stated" && va !== "stated") bStatedANot++;
      }
      ps.push([String(s.completeA), String(s.completeB)]);
    }
    const raw = (p: [string, string][]) => (p.length ? r4(p.filter(([x, y]) => x === y).length / p.length) : null);
    return { per_fact: { pairs: pf.length, raw: raw(pf), kappa: pf.length ? r4(cohenKappa(pf)) : null }, per_summary_complete: { pairs: ps.length, raw: raw(ps), kappa: ps.length ? r4(cohenKappa(ps)) : null }, splits: { a_partial_b_stated: aPartialBStated, b_stated_a_not: bStatedANot, a_stated_b_not: aStatedBNot } };
  };
  const quotes = (m: typeof A) => {
    let n = 0, bad = 0;
    const why: Record<string, number> = {};
    for (const q of blinded.questions) {
      const l = m.get(q.qid);
      if (!l) continue;
      for (const it of q.items) {
        if (it.summary === null) continue;
        for (const f of l.facts) {
          const c = l.cells[it.label]?.[f];
          if (!c || c.verdict === "absent") continue;
          n++;
          const r = quoteCheck(c.quote, it.summary, c.verdict);
          if (!r.ok) { bad++; why[r.why!] = (why[r.why!] ?? 0) + 1; }
        }
      }
    }
    return { quotes: n, failed: bad, by_reason: why };
  };
  const adjudicated = scored3.flatMap((s) => Object.entries(s.how).filter(([, h]) => h === "adjudicated").map(([f]) => s.stated[f]));
  const perArm = (arm: string, qids: string[]) => {
    const xs = scored3.filter((s) => s.arm === arm && qids.includes(s.qid));
    return {
      summaries: xs.length, readable: xs.filter((s) => s.readable).length, complete: xs.filter((s) => s.complete).length,
      facts_stated: sum(xs.map((s) => Object.values(s.stated).filter(Boolean).length)), facts_of: sum(xs.map((s) => Object.keys(s.stated).length)),
      contradicted_reader_A: xs.filter((s) => s.contradictedA.length).length,
      contradicted_reader_B: xs.some((s) => s.contradictedB !== null) ? xs.filter((s) => (s.contradictedB ?? []).length).length : null,
      contradicted_both: xs.some((s) => s.contradictedBoth !== null) ? xs.filter((s) => (s.contradictedBoth ?? []).length).length : null,
    };
  };

  // ---- key v2 beside key v3: which draws moved, and on which rows ----
  const graded2 = (q: string) => JSON.stringify(f2.get(q)?.facts.filter((f) => f.graded).map((f) => [f.id, f.actor, f.trigger, f.consequence, f.deadline]) ?? null);
  const graded3 = (q: string) => JSON.stringify(facts.get(q)?.facts.filter((f) => f.graded).map((f) => [f.id, f.actor, f.trigger, f.consequence, f.deadline]) ?? null);
  const factsChanged = new Set(blindQs.filter((q) => graded2(q) !== graded3(q)));
  const key2 = new Map(scored2.map((s) => [`${s.qid}|${s.arm}|${s.draw}`, s.complete]));
  const moved = (qids: string[]) => {
    const out = { facts_changed_rows: { questions: 0, up: { R: 0, C0: 0 }, down: { R: 0, C0: 0 } }, standard_only_rows: { questions: 0, up: { R: 0, C0: 0 }, down: { R: 0, C0: 0 } } };
    for (const q of qids) out[factsChanged.has(q) ? "facts_changed_rows" : "standard_only_rows"].questions++;
    for (const s of scored3) {
      if (!qids.includes(s.qid)) continue;
      const before = key2.get(`${s.qid}|${s.arm}|${s.draw}`);
      if (before === undefined || before === s.complete) continue;
      const g = out[factsChanged.has(s.qid) ? "facts_changed_rows" : "standard_only_rows"];
      g[s.complete ? "up" : "down"][s.arm as "R" | "C0"]++;
    }
    return out;
  };

  // ---- citations under key v3 ----
  const citations = {
    key_v3_strict: { change_of_control: cpc(cocQ, (x) => x.v3Strict), whole_router: cpc(allQ, (x) => x.v3Strict) },
    key_v3_operative_coverage: { change_of_control: cpc(cocQ, (x) => x.v3Operative), whole_router: cpc(allQ, (x) => x.v3Operative) },
    key_v2_strict: { change_of_control: cpc(v2pos("change_of_control"), (x) => x.v2Strict), whole_router: cpc(v2pos(), (x) => x.v2Strict) },
    key_v2_all_groups: { change_of_control: cpc(v2pos("change_of_control"), (x) => x.v2AllGroups), whole_router: cpc(v2pos(), (x) => x.v2AllGroups) },
  };

  // ---- adoption (prereg 10) and panel wording (prereg 11) ----
  const fx = (r: "A" | "B") => (existsSync(fixtures3ResultPath(r)) ? (JSON.parse(readFileSync(fixtures3ResultPath(r), "utf8")) as { result: { passes: boolean } }).result.passes : false);
  const adjFx = existsSync(ADJ_FIXTURES_RESULT) ? (JSON.parse(readFileSync(ADJ_FIXTURES_RESULT, "utf8")) as { result: { passes: boolean } }).result.passes : false;
  const agreeCoc = agreement(cocQ);
  const conclusion = (x: { sum_d: number; signflip_p: number }) => `${Math.sign(x.sum_d)}|${x.signflip_p < 0.05}`;
  const conclusions = Object.fromEntries(Object.entries(cocRules).map(([k, v]) => [k, conclusion(v)]));
  const cond = {
    "1_build_and_regression": fix.problems.length === 0,
    "2_reader_fixtures": fx("A") && fx("B"),
    "3_adjudicator_fixtures": adjFx,
    "4_agreement": (agreeCoc.per_fact.kappa ?? 0) >= 0.8 && (agreeCoc.per_summary_complete.raw ?? 0) >= 0.85,
    "5_primary_same_under_every_rule": new Set(Object.values(conclusions)).size === 1,
    // Read strictly (decided before unblinding): B has read every change-of-control positive and left no pair unread.
    "6_full_second_reader_on_change_of_control": bAll(cocQ) && unreadOn("B", cocQ) === 0,
  };
  const adoption = !cond["1_build_and_regression"] || !cond["2_reader_fixtures"] || !cond["3_adjudicator_fixtures"] ? "not fit" : cond["4_agreement"] && cond["5_primary_same_under_every_rule"] && cond["6_full_second_reader_on_change_of_control"] ? "fit to adopt" : "exploratory only";
  const pRange = (t: Record<string, { signflip_p: number }>) => { const ps = Object.values(t).map((x) => x.signflip_p); return [Math.min(...ps), Math.max(...ps)]; };
  const [cLo, cHi] = pRange(cocRules), [wLo, wHi] = pRange(wholeRules);
  const rofrHolm = kindHolm[KINDS.indexOf("rofr")], asgHolm = kindHolm[KINDS.indexOf("assignment")];
  const wholeAgree = testsOf(agreementLevel(allRows));
  const panel = {
    key: adoption === "fit to adopt" ? "on the held-out key" : "on a corrected key still under review",
    change_of_control: primary.sum_d <= 0 ? "drop the lead" : primary.signflip_p < 0.05 && cond["5_primary_same_under_every_rule"] ? "leads, significant" : (cLo < 0.05) !== (cHi < 0.05) ? `leads; inference depends on reader scoring (p from ${cLo.toPrecision(4)} to ${cHi.toPrecision(4)})` : "leads, not significant",
    pooled: `${whole.router_complete} vs ${whole.control_complete} of ${whole.of}, p ${whole.signflip_p.toPrecision(4)}; agreement-level p ${wholeAgree.signflip_p.toPrecision(4)}${(wLo < 0.05) !== (wHi < 0.05) ? `; across reader rules p from ${wLo.toPrecision(4)} to ${wHi.toPrecision(4)}` : ""}`,
    rofr_assignment: rofrHolm >= 0.05 && asgHolm >= 0.05 ? "no clear improvement" : `does not hold: Holm-adjusted p ROFR ${rofrHolm.toPrecision(3)}, assignment ${asgHolm.toPrecision(3)}`,
    not_adopted: gate?.passes === false ? "kept BM25: the synthetic retrieval gate failed in every draw" : "gate file does not say failed",
  };

  const out = {
    schema: "clarity-heldout-keyfix-summary/v1", version: KEYFIX_VERSION, post_hoc: true,
    inputs: { run_files_sha256: blinded.run_files_sha256, facts_v3_sha256: blinded.facts_v3_sha256, key_v3_sha256: blinded.key_v3_sha256, seal_sha256: blinded.seal_sha256, gate_sha256: GATE_SHA256 },
    baselines: { frozen: { change_of_control: frozenCoc, whole_router: frozenAll }, key_v2: { change_of_control: v2Coc, whole_router: v2All, agreement_level_whole: testsOf(agreementLevel(pairedBy(scored2, v2pos(), (s) => s.complete))) } },
    population: {
      questions: blindQs.length, summaries: scored3.length, no_answer: scored3.filter((s) => !s.readable).length,
      change_of_control_positives: cocQ.length, all_positives: allQ.length, reported_apart: apart, facts_changed_rows: [...factsChanged].sort(),
      read_by_A: A.size, read_by_B: B.size, b_coverage: { change_of_control: cocQ.filter((q) => readB.has(q)).length, rofr: v3pos("rofr").filter((q) => readB.has(q)).length, assignment: v3pos("assignment").filter((q) => readB.has(q)).length },
      unread_pairs: Object.fromEntries((["A", "B"] as const).map((r) => [r, { change_of_control: unreadOn(r, cocQ), rofr: unreadOn(r, v3pos("rofr")), assignment: unreadOn(r, v3pos("assignment")), where: [...(r === "A" ? A : B).values()].filter((l) => l.unread.length).map((l) => ({ qid: l.qid, pairs: l.unread.length })) }])),
      quote_provenance: { A: quotes(A), B: quotes(B) },
      reading_usd: { A: r4(sum([...A.values()].map((l) => l.usd))), B: r4(sum([...B.values()].map((l) => l.usd))) },
    },
    measures: Object.fromEntries(["R", "C0"].map((arm) => [arm, { change_of_control: perArm(arm, cocQ), all_positives: perArm(arm, allQ) }])),
    tests: {
      primary_change_of_control: primary, whole_router: whole,
      by_kind: byKind.map((x, i) => ({ ...x, holm_p: kindHolm[i] })),
      agreement_level: { whole_router: { agreements: agreementLevel(allRows).length, ...wholeAgree } },
      halves,
      bootstrap: { change_of_control: bootstrapDiff(primaryRows, 3, 10_000, "heldout-keyfix-v1"), whole_router: bootstrapDiff(allRows, 3, 10_000, "heldout-keyfix-v1"), resamples: 10_000, seed: "heldout-keyfix-v1" },
      citations,
      c53_apart: apart.map((q) => ({ qid: q, ...full(pc([q], (s) => s.complete)) })),
    },
    reader_rule_sensitivity: { change_of_control: cocRules, whole_router: wholeRules, primary_conclusions: conclusions },
    reader_agreement: { change_of_control: agreeCoc, all_doubly_read: agreement(allQ), adjudications: { count: adjudicated.length, decided_stated: adjudicated.filter(Boolean).length, decided_not: adjudicated.filter((x) => !x).length } },
    side_by_side: {
      change_of_control_complete: { frozen: frozenCoc, key_v2: v2Coc, key_v3: primary },
      whole_router_complete: { frozen: frozenAll, key_v2: v2All, key_v3: whole },
      strict_citations: { key_v2: citations.key_v2_strict, key_v3: citations.key_v3_strict },
      group_coverage: { key_v2_all_groups: citations.key_v2_all_groups, key_v3_operative: citations.key_v3_operative_coverage },
      moved_from_key_v2: { change_of_control: moved(cocQ), whole_router: moved(allQ) },
    },
    adoption: { conditions: cond, verdict: adoption },
    panel_wording: panel,
    per_question: allRows.map((r) => ({ ...r, kind: kindOf(r.qid), half: frozenKey.get(r.qid)!.half, facts_changed: factsChanged.has(r.qid) })),
  };
  writeFileSync(join(KEYFIX_OUT, "summary.json"), `${JSON.stringify(out, null, 1)}\n`);
  writeFileSync(join(KEYFIX_OUT, "seal.json"), sealText);
  console.log(JSON.stringify({ primary: [primary.router_complete, primary.control_complete, primary.of, primary.sum_d, primary.signflip_p], whole: [whole.router_complete, whole.control_complete, whole.of, whole.sum_d, whole.signflip_p], adoption, panel }, null, 1));
  console.log(`wrote ${join(KEYFIX_OUT, "summary.json")}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
