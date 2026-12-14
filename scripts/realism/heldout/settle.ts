/**
 * Settles the held-out set from the two readers' saved readings, by the pre-registered rules
 * (docs/evaluation/heldout-prereg.md; settle-lib.ts): checks, duplicate clauses, R1 and R2 in code, the
 * adjudicator for R3, the term merger for every settled positive, the graded-term rule in code. Writes the
 * key, the terms rubric, the readings, the agreement measures and the split summary to eval/realism/heldout/.
 * Everything is re-derived from the saved model outputs on every run, so a run with no pending step makes no
 * call and `--check` re-derives the committed files and compares them.
 *
 *   CLARITY_REALISM_DIR=... npx tsx scripts/realism/heldout/settle.ts                       # report pending steps
 *   ... CLARITY_ENV_FILE=... npx tsx scripts/realism/heldout/settle.ts --run adjudicate --mode batch
 *   ... CLARITY_ENV_FILE=... npx tsx scripts/realism/heldout/settle.ts --run merge --mode batch
 *   ... npx tsx scripts/realism/heldout/settle.ts --write [--freeze]                         # no pending step left
 *   ... npx tsx scripts/realism/heldout/settle.ts --check
 *
 * Nothing here runs an agent or a retriever on the set.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import type { IssuerPolicy } from "../../../src/world/types.js";
import { RUBRIC_SCHEMA, type Groups, type Term, type Unit } from "../rubric-lib.js";
import { heldoutDir } from "./build.js";
import { HELDOUT_REPO_DIR, KINDS, sha256 } from "./lib.js";
import { PROMPT_SHA256, READERS, loadSet, readingsDir, type ReaderId } from "./label.js";
import { ADJUDICATOR_MODEL, MERGER_MODEL, STEPS_SHA256, adjudicateParams, aFirst, mergeParams } from "./model-steps.js";
import { loadResult, runBatch, runDirect, type Job } from "./runner.js";
import {
  applyAdjudication, checkModeProblems, checkReading, cohenKappa, repairAddresses, duplicateGroups, expandDuplicates, gradeTerm, jaccard, mechanical, readersAgree,
  type Adjudication, type MergedTerm, type RawReading, type Reading, type RubricTerm,
} from "./settle-lib.js";

export const KEY_SCHEMA = "clarity-realism-heldout-key/v1";
export const KEY_VERSION = "heldout-v1";
type HQ = { qid: string; issuer_id: string; kind: string; split: string; stratum: string; question: string };
type Ref = { qid: string; spans: number; sections: string[] };

const adjDir = () => join(heldoutDir(), "adjudications");
const mergeDir = () => join(heldoutDir(), "merges");

function parseJson<T>(file: string): { ok: true; value: T } | { ok: false; why: string } {
  if (!existsSync(file)) return { ok: false, why: "missing" };
  const r = loadResult(file);
  if (r.stop_reason !== "end_turn") return { ok: false, why: `stop_reason ${r.stop_reason}` };
  try { return { ok: true, value: JSON.parse(r.text) as T }; } catch (e) { return { ok: false, why: `unparsable: ${e instanceof Error ? e.message : String(e)}` }; }
}

/** A keyword group alternative must compile as rubric-lib compiles it; a bad one is dropped, and a group left empty drops the groups. */
function cleanGroups(g: Groups | null | undefined): Groups | null {
  if (!g || !g.length) return null;
  const out = g.map((grp) => grp.map((a) => a.trim().toLowerCase()).filter((a) => { if (!a) return false; try { new RegExp(`(?:^|[^a-z0-9])(?:${a})`, "i"); return true; } catch { return false; } }));
  return out.some((grp) => !grp.length) ? null : out;
}

type RawMerged = { id: string; kind: string; statement: string; sections: string[]; from_1: number[]; from_2: number[]; period: { n: number; unit: Unit; from: Groups | null } | null; match: Groups | null };

/** Maps the merger's Reader 1 / Reader 2 back to A / B, drops out-of-range indices and unknown sections, and makes ids unique. */
function toMerged(qid: string, raw: RawMerged[], a: Reading, b: Reading, ids: Set<string>): MergedTerm[] {
  const seen = new Set<string>();
  return raw.map((t) => {
    const [fa, fb] = aFirst(qid) ? [t.from_1, t.from_2] : [t.from_2, t.from_1];
    let id = t.id.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "term";
    for (let i = 2; seen.has(id); i++) id = `${t.id}-${i}`;
    seen.add(id);
    return {
      id, kind: t.kind, statement: t.statement, sections: [...new Set(t.sections)].filter((s) => ids.has(s)),
      period: t.period ? { n: t.period.n, unit: t.period.unit, from: cleanGroups(t.period.from) } : null,
      match: cleanGroups(t.match),
      from_a: [...new Set(fa)].filter((i) => Number.isInteger(i) && i >= 0 && i < a.terms.length),
      from_b: [...new Set(fb)].filter((i) => Number.isInteger(i) && i >= 0 && i < b.terms.length),
    };
  });
}

type Row = {
  q: HQ; policy: IssuerPolicy; a: Reading; b: Reading; ref: Ref;
  settled: { grade: "positive" | "none" | "scope_disputed"; required: string[]; accepted: string[]; yes_reading?: string[]; rule: string } | null;
  settled_by: "R1" | "R2" | "R3" | null; adjudication: (Adjudication & { reader_1: "A" | "B" }) | null; pending: string | null;
  terms: RubricTerm[] | null;
  /** The same readings without amendment 1's address repair, for the sensitivity counts. */
  unrepaired: { a: Reading; b: Reading } | null;
};

/** Amendment 1 (address repair) is on unless HELDOUT_NO_REPAIR=1, which is only for the sensitivity check. */
const REPAIR = process.env.HELDOUT_NO_REPAIR !== "1";

export function settleAll(): { rows: Row[]; pendingAdj: Row[]; pendingMerge: Row[]; failed: string[] } {
  const { policies, questions } = loadSet() as unknown as { policies: IssuerPolicy[]; questions: HQ[] };
  const refs = new Map((JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "cuad-reference.json"), "utf8")) as { questions: Ref[] }).questions.map((r) => [r.qid, r]));
  const byIssuer = new Map(policies.map((p) => [p.issuer_id, p]));
  const raw = (r: ReaderId, issuer: string) => {
    const p = parseJson<{ questions: RawReading[] }>(join(readingsDir(r), `${issuer}.json`));
    if (!p.ok) throw new Error(`reader ${r} ${issuer}: ${p.why}`);
    return new Map(p.value.questions.map((q) => [q.qid, q]));
  };
  const rawA = new Map<string, Map<string, RawReading>>(), rawB = new Map<string, Map<string, RawReading>>();
  const rows: Row[] = [];
  const failed: string[] = [];
  for (const q of questions) {
    const policy = byIssuer.get(q.issuer_id)!;
    if (!rawA.has(q.issuer_id)) { rawA.set(q.issuer_id, raw("a", q.issuer_id)); rawB.set(q.issuer_id, raw("b", q.issuer_id)); }
    const ra = rawA.get(q.issuer_id)!.get(q.qid), rb = rawB.get(q.issuer_id)!.get(q.qid);
    if (!ra || !rb) throw new Error(`${q.qid}: a reader gave no reading`);
    const groups = duplicateGroups(policy);
    const prepare = (raw: RawReading): Reading => {
      if (!REPAIR) return expandDuplicates(checkReading(raw, policy), groups);
      const { reading, repaired } = repairAddresses(raw, policy);
      return { ...expandDuplicates(checkReading(reading, policy), groups), repaired };
    };
    const a = prepare(ra), b = prepare(rb);
    const unrepaired = REPAIR ? { a: expandDuplicates(checkReading(ra, policy), groups), b: expandDuplicates(checkReading(rb, policy), groups) } : null;
    const row: Row = { q, policy, a, b, ref: refs.get(q.qid)!, settled: null, settled_by: null, adjudication: null, pending: null, terms: null, unrepaired };
    const m = mechanical(a, b);
    if (m.grade !== "adjudicate") {
      row.settled = { grade: m.grade, required: m.required, accepted: m.accepted, rule: m.rule };
      row.settled_by = m.grade === "none" ? "R1" : "R2";
    } else {
      const adj = parseJson<Adjudication>(join(adjDir(), `${q.qid}.json`));
      if (adj.ok) {
        row.adjudication = { ...adj.value, reader_1: aFirst(q.qid) ? "A" : "B" };
        row.settled = applyAdjudication(a, b, adj.value);
        row.settled_by = "R3";
        row.settled.rule = `${row.settled.rule} (R3 because ${m.why})`;
      } else {
        row.pending = `adjudicate (${m.why})`;
        if (adj.why !== "missing") failed.push(`${q.qid} adjudication: ${adj.why}`);
      }
    }
    if (row.settled?.grade === "positive") {
      const mg = parseJson<{ terms: RawMerged[] }>(join(mergeDir(), `${q.qid}.json`));
      if (mg.ok) {
        const ids = new Set(policy.sections.map((s) => s.section));
        row.terms = toMerged(q.qid, mg.value.terms, a, b, ids).map((t) => gradeTerm(t, a, b, row.settled!.required));
      } else {
        row.pending = "merge terms";
        if (mg.why !== "missing") failed.push(`${q.qid} merge: ${mg.why}`);
      }
    }
    rows.push(row);
  }
  return { rows, pendingAdj: rows.filter((r) => r.pending?.startsWith("adjudicate")), pendingMerge: rows.filter((r) => r.pending === "merge terms"), failed };
}

// ---- outputs ----------------------------------------------------------------------------------------

const pct = (x: number, n: number) => (n ? Math.round((x / n) * 1000) / 10 : null);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const shortReading = (r: Reading) => ({ verdict: r.verdict, required: r.required, acceptable: r.acceptable, scope: r.scope });

function keyFile(rows: Row[]) {
  const questions = rows.map((r) => ({
    qid: r.q.qid, half: r.q.split, source: "cuad", kind: r.q.kind, stratum: r.q.stratum,
    grade: r.settled!.grade, required: r.settled!.required, accepted: r.settled!.accepted,
    ...(r.settled!.yes_reading ? { yes_reading: r.settled!.yes_reading } : {}),
    terms: (r.terms ?? []).filter((t) => t.graded).map((t) => t.statement),
    rule: r.settled!.rule, settled_by: r.settled_by,
    readers_agree: readersAgree(r.a, r.b).agree, disagreement: readersAgree(r.a, r.b).disagreement,
    adjudication: r.adjudication,
    committed: r.ref.sections, cuad_labelled: r.ref.spans > 0,
    readings: { a: shortReading(r.a), b: shortReading(r.b) },
  }));
  const count = (f: (q: (typeof questions)[number]) => boolean) => questions.filter(f).length;
  return {
    schema: KEY_SCHEMA, version: KEY_VERSION,
    about: "The held-out answer key: 234 questions on 78 unused CUAD contracts, settled from two blind model readings (A claude-sonnet-5-5, B claude-opus-5-5) by the pre-registered rules (docs/evaluation/heldout-prereg.md): R1 both none, R2 both yes with a common required clause, R3 a third model (claude-fable-5-2) adjudicates. Rows have the settled key's shape: settled-key-lib.ts's settledLabel and grade score a citation record against them unchanged. `committed` is CUAD's own spans mapped to sections, kept only as a reference reading; `half` is the agreement's split (smoke, A, B). Never run an agent or retriever on these questions before the router round's pre-registration is committed.",
    prompt_sha256: PROMPT_SHA256, steps_sha256: STEPS_SHA256, readers: READERS, adjudicator: ADJUDICATOR_MODEL,
    counts: {
      questions: questions.length, positive: count((q) => q.grade === "positive"), none: count((q) => q.grade === "none"), scope_disputed: count((q) => q.grade === "scope_disputed"),
      by_kind: Object.fromEntries(KINDS.map((k) => [k, { positive: count((q) => q.kind === k && q.grade === "positive"), none: count((q) => q.kind === k && q.grade === "none"), scope_disputed: count((q) => q.kind === k && q.grade === "scope_disputed") }])),
      settled_by: { R1: count((q) => q.settled_by === "R1"), R2: count((q) => q.settled_by === "R2"), R3: count((q) => q.settled_by === "R3") },
    },
    questions,
  };
}

function rubricFile(rows: Row[]) {
  const pos = rows.filter((r) => r.settled!.grade === "positive");
  const questions = pos.map((r) => ({
    qid: r.q.qid, half: r.q.split, kind: r.q.kind, required: r.settled!.required,
    terms: (r.terms ?? []).map((t): Term & { from_a: number[]; from_b: number[] } => {
      const ta = t.from_a.map((i) => r.a.terms[i]), tb = t.from_b.map((i) => r.b.terms[i]);
      return {
        id: t.id, kind: t.kind as Term["kind"], statement: t.statement, sections: t.sections,
        ...(t.period ? { period: { n: t.period.n, unit: t.period.unit, ...(t.period.from ? { from: t.period.from } : {}) } } : {}),
        ...(!t.period && t.match ? { match: t.match } : {}),
        audit: ta.length ? ta.map((x) => x.statement).join(" / ") : null,
        second: tb.length ? { section: tb[0].section, excerpt: tb[0].quote } : null,
        graded: t.graded, why_optional: t.why_optional, from_a: t.from_a, from_b: t.from_b,
      };
    }),
  }));
  const terms = questions.flatMap((q) => q.terms);
  return {
    schema: RUBRIC_SCHEMA, version: "heldout-rubric-v1", settled_key_version: KEY_VERSION,
    about: "The terms rubric for the held-out key's graded positives, in the committed rubric's shape (rubric-lib.ts grades it unchanged). The term merger (claude-sonnet-5-5) linked the two readers' terms; code decided grading (settle-lib.ts gradeTerm): graded when both readers state it, one of its sections lies in a required clause, each reader has a verbatim quote for it, and both readers' wording carries its keyword groups (a period: the same length and unit). `audit` holds reader A's words and `second` reader B's (the committed rubric's field names); from_a and from_b index each reader's terms in readings-a.json and readings-b.json.",
    merger: MERGER_MODEL,
    counts: { questions: questions.length, terms: terms.length, graded: terms.filter((t) => t.graded).length, optional: terms.filter((t) => !t.graded).length, questions_without_graded_terms: questions.filter((q) => !q.terms.some((t) => t.graded)).map((q) => q.qid) },
    questions,
  };
}

function readingsFile(rows: Row[], reader: ReaderId) {
  return {
    schema: "clarity-realism-heldout-readings/v1", reader, model: READERS[reader], prompt_sha256: PROMPT_SHA256,
    about: "One blind reader's checked readings: amendment 1's address repair (settle-lib.ts repairAddresses; `repaired`), then checkReading (`problems`), then expandDuplicates (`duplicates_added`). Raw model outputs are kept outside the repo.",
    questions: rows.map((r) => (reader === "a" ? r.a : r.b)),
  };
}

function agreementFile(rows: Row[]) {
  const block = (rs: Row[]) => {
    const pairs = rs.map((r) => [r.a.verdict, r.b.verdict] as [string, string]);
    const bothYes = rs.filter((r) => r.a.verdict === "yes" && r.b.verdict === "yes");
    const ta = rs.reduce((s, r) => s + r.a.terms.length, 0), tb = rs.reduce((s, r) => s + r.b.terms.length, 0);
    const linkedA = rs.reduce((s, r) => s + new Set((r.terms ?? []).filter((t) => t.from_b.length).flatMap((t) => t.from_a)).size, 0);
    const linkedB = rs.reduce((s, r) => s + new Set((r.terms ?? []).filter((t) => t.from_a.length).flatMap((t) => t.from_b)).size, 0);
    const mergedA = rs.filter((r) => r.terms).reduce((s, r) => s + r.a.terms.length, 0), mergedB = rs.filter((r) => r.terms).reduce((s, r) => s + r.b.terms.length, 0);
    const verdicts: Record<string, number> = {};
    for (const [x, y] of pairs) verdicts[`${x}/${y}`] = (verdicts[`${x}/${y}`] ?? 0) + 1;
    const ref = (f: (r: Row) => boolean) => ({ labelled: rs.filter((r) => r.ref.spans > 0 && f(r)).length, not_labelled: rs.filter((r) => r.ref.spans === 0 && f(r)).length });
    const terms = rs.flatMap((r) => r.terms ?? []);
    return {
      questions: rs.length,
      verdicts_a_by_b: verdicts,
      verdict_agreement_pct: pct(pairs.filter(([x, y]) => x === y).length, pairs.length),
      verdict_kappa: r3(cohenKappa(pairs)),
      readers_agree: { n: rs.filter((r) => readersAgree(r.a, r.b).agree).length, pct: pct(rs.filter((r) => readersAgree(r.a, r.b).agree).length, rs.length), rule: "the committed comparison: same verdict, and each reader's required sections acceptable to the other" },
      required_jaccard_both_yes: { n: bothYes.length, mean: bothYes.length ? r3(bothYes.reduce((s, r) => s + jaccard(r.a.required, r.b.required), 0) / bothYes.length) : null, exact_same: bothYes.filter((r) => jaccard(r.a.required, r.b.required) === 1).length },
      settled_by: { R1: rs.filter((r) => r.settled_by === "R1").length, R2: rs.filter((r) => r.settled_by === "R2").length, R2_clause_level: rs.filter((r) => r.settled?.rule.startsWith("R2 (clause")).length, R3: rs.filter((r) => r.settled_by === "R3").length },
      r3_outcomes: { positive: rs.filter((r) => r.settled_by === "R3" && r.settled!.grade === "positive").length, none: rs.filter((r) => r.settled_by === "R3" && r.settled!.grade === "none").length, disputed: rs.filter((r) => r.settled_by === "R3" && r.settled!.grade === "scope_disputed").length },
      final: { positive: rs.filter((r) => r.settled!.grade === "positive").length, none: rs.filter((r) => r.settled!.grade === "none").length, scope_disputed: rs.filter((r) => r.settled!.grade === "scope_disputed").length },
      terms: {
        reader_a: ta, reader_b: tb,
        a_linked_to_b_pct: pct(linkedA, mergedA), b_linked_to_a_pct: pct(linkedB, mergedB),
        rubric_terms: terms.length, graded: terms.filter((t) => t.graded).length, optional: terms.filter((t) => !t.graded).length,
        positives_without_graded_term: rs.filter((r) => r.settled!.grade === "positive" && !(r.terms ?? []).some((t) => t.graded)).length,
      },
      against_cuad: {
        note: "CUAD's lawyer label for the category (labelled or not) against each reader's verdict and the settled grade; a reference only, since CUAD's categories differ from the reworded questions.",
        reader_a_yes: ref((r) => r.a.verdict !== "none"), reader_a_none: ref((r) => r.a.verdict === "none"),
        reader_b_yes: ref((r) => r.b.verdict !== "none"), reader_b_none: ref((r) => r.b.verdict === "none"),
        settled_positive: ref((r) => r.settled!.grade === "positive"), settled_none: ref((r) => r.settled!.grade === "none"), settled_disputed: ref((r) => r.settled!.grade === "scope_disputed"),
      },
      checks: {
        reader_a_problems: rs.reduce((s, r) => s + r.a.problems.length, 0), reader_b_problems: rs.reduce((s, r) => s + r.b.problems.length, 0),
        reader_a_bad_quotes: rs.reduce((s, r) => s + r.a.terms.filter((t) => !t.quote_ok).length, 0), reader_b_bad_quotes: rs.reduce((s, r) => s + r.b.terms.filter((t) => !t.quote_ok).length, 0),
        reader_a_bad_periods: rs.reduce((s, r) => s + r.a.terms.filter((t) => t.period_ok === false).length, 0), reader_b_bad_periods: rs.reduce((s, r) => s + r.b.terms.filter((t) => t.period_ok === false).length, 0),
        duplicates_added: rs.reduce((s, r) => s + r.a.duplicates_added.length + r.b.duplicates_added.length, 0),
        reader_a_repairs: rs.reduce((s, r) => s + r.a.repaired.length, 0), reader_b_repairs: rs.reduce((s, r) => s + r.b.repaired.length, 0),
      },
    };
  };
  const without = (rs: Row[]) => {
    const u = rs.filter((r) => r.unrepaired).map((r) => r.unrepaired!);
    const m = u.map((x) => mechanical(x.a, x.b));
    return {
      questions: u.length,
      readers_agree: u.filter((x) => readersAgree(x.a, x.b).agree).length,
      verdict_kappa: r3(cohenKappa(u.map((x) => [x.a.verdict, x.b.verdict] as [string, string]))),
      R1: m.filter((x) => x.grade === "none").length, R2: m.filter((x) => x.grade === "positive").length, to_R3: m.filter((x) => x.grade === "adjudicate").length,
      reader_a_problems: u.reduce((s, x) => s + x.a.problems.length, 0), reader_b_problems: u.reduce((s, x) => s + x.b.problems.length, 0),
      reader_a_bad_quotes: u.reduce((s, x) => s + x.a.terms.filter((t) => !t.quote_ok).length, 0), reader_b_bad_quotes: u.reduce((s, x) => s + x.b.terms.filter((t) => !t.quote_ok).length, 0),
    };
  };
  return {
    schema: "clarity-realism-heldout-agreement/v1",
    without_address_repair: {
      note: "Amendment 1's sensitivity: the same readings checked and settled mechanically without the address repair (what R1 and R2 would settle, and how many rows would go to R3).",
      overall: without(rows),
      by_kind: Object.fromEntries(KINDS.map((k) => [k, without(rows.filter((r) => r.q.kind === k))])),
    },
    about: "How far the two blind readers agree, per question kind and overall, and how the key was settled. Measures are fixed in docs/evaluation/heldout-prereg.md section 9.",
    overall: block(rows),
    by_kind: Object.fromEntries(KINDS.map((k) => [k, block(rows.filter((r) => r.q.kind === k))])),
  };
}

function splitFile(rows: Row[]) {
  const splits = ["smoke", "A", "B"];
  const cell = (rs: Row[]) => ({
    questions: rs.length,
    positive: rs.filter((r) => r.settled!.grade === "positive").length,
    graded_positive: rs.filter((r) => r.settled!.grade === "positive" && (r.terms ?? []).some((t) => t.graded)).length,
    none: rs.filter((r) => r.settled!.grade === "none").length,
    scope_disputed: rs.filter((r) => r.settled!.grade === "scope_disputed").length,
    graded_terms: rs.reduce((s, r) => s + (r.terms ?? []).filter((t) => t.graded).length, 0),
  });
  return {
    schema: "clarity-realism-heldout-split/v1",
    about: "The held-out split by template family (selection.json): smoke is for a harness check and never measured; A and B are halves for any tune-and-test use. A graded positive is a positive with at least one graded term (the terms-complete measure needs one).",
    by_split: Object.fromEntries(splits.map((s) => [s, { all: cell(rows.filter((r) => r.q.split === s)), ...Object.fromEntries(KINDS.map((k) => [k, cell(rows.filter((r) => r.q.split === s && r.q.kind === k))])) }])),
    measured_A_plus_B: { all: cell(rows.filter((r) => r.q.split !== "smoke")), ...Object.fromEntries(KINDS.map((k) => [k, cell(rows.filter((r) => r.q.split !== "smoke" && r.q.kind === k))])) },
    qids: Object.fromEntries(splits.map((s) => [s, rows.filter((r) => r.q.split === s).map((r) => r.q.qid)])),
  };
}

export const OUTPUTS = ["readings-a.json", "readings-b.json", "key.json", "rubric.json", "agreement.json", "split.json"] as const;

export function render(rows: Row[]): Record<(typeof OUTPUTS)[number], string> {
  const j = (x: unknown) => `${JSON.stringify(x, null, 1)}\n`;
  return {
    "readings-a.json": j(readingsFile(rows, "a")), "readings-b.json": j(readingsFile(rows, "b")),
    "key.json": j(keyFile(rows)), "rubric.json": j(rubricFile(rows)), "agreement.json": j(agreementFile(rows)), "split.json": j(splitFile(rows)),
  };
}

/** The frozen files: the corpus outside the repo (as external/...) and the set's files in the repo. */
export function freezeLines(): string {
  const dir = heldoutDir();
  const ext = ["policies.json", "issuers.json", "questions.json"].map((f) => `${sha256(readFileSync(join(dir, f), "utf8"))}  external/${f}`);
  const repo = ["selection.json", "questions.json", "agreements.json", "cuad-reference.json", ...OUTPUTS, "power.json"].map((f) => `${sha256(readFileSync(join(HELDOUT_REPO_DIR, f), "utf8"))}  eval/realism/heldout/${f}`);
  return `${[...ext, ...repo].join("\n")}\n`;
}

async function main() {
  const { flags } = parseArgs();
  let s = settleAll();
  if (s.failed.length) console.error(`failed model steps (rerun with --retry-failed after moving them aside):\n  ${s.failed.join("\n  ")}`);
  const mode = flags.mode === "direct" ? "direct" : "batch";
  if (flags.run === "adjudicate") {
    const jobs: Job[] = s.pendingAdj.map((r) => ({ id: `adj_${r.q.qid}`, params: adjudicateParams(r.q.question, r.policy, r.q.qid, r.a, r.b), out: join(adjDir(), `${r.q.qid}.json`) }));
    if (mode === "direct") await runDirect(jobs, 4); else await runBatch(jobs, "adjudicate", typeof flags["resume-batch"] === "string" ? flags["resume-batch"] : undefined);
    s = settleAll();
  }
  if (flags.run === "merge") {
    const jobs: Job[] = s.pendingMerge.map((r) => ({ id: `merge_${r.q.qid}`, params: mergeParams(r.q.question, r.policy, r.q.qid, r.settled!.required, r.a, r.b), out: join(mergeDir(), `${r.q.qid}.json`) }));
    if (mode === "direct") await runDirect(jobs, 4); else await runBatch(jobs, "merge", typeof flags["resume-batch"] === "string" ? flags["resume-batch"] : undefined);
    s = settleAll();
  }
  console.log(`questions ${s.rows.length}; settled ${s.rows.filter((r) => r.settled).length}; pending adjudication ${s.pendingAdj.length}; pending term merge ${s.pendingMerge.length}`);
  if (flags.check) {
    // A replay passes only on complete input: a missing saved output, a failed step or a repeated id fails it.
    const expected = (JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "questions.json"), "utf8")) as { questions: unknown[] }).questions.length;
    const problems = checkModeProblems(s, expected);
    if (problems.length) { for (const p of problems) console.error(p); process.exit(1); }
  }
  if (s.pendingAdj.length || s.pendingMerge.length) return;
  const files = render(s.rows);
  if (flags.check) {
    let bad = 0;
    for (const [f, text] of Object.entries(files)) if (readFileSync(join(HELDOUT_REPO_DIR, f), "utf8") !== text) { console.error(`${f}: re-derived file differs from the committed one`); bad++; }
    const frozen = readFileSync(join(HELDOUT_REPO_DIR, "FROZEN.sha256"), "utf8");
    if (frozen !== freezeLines()) { console.error("FROZEN.sha256 does not match the files"); bad++; }
    if (bad) process.exit(1);
    console.log("key, rubric, readings, agreement and split re-derive from the saved model outputs; FROZEN.sha256 matches");
    return;
  }
  if (flags.write) {
    for (const [f, text] of Object.entries(files)) writeFileSync(join(HELDOUT_REPO_DIR, f), text);
    console.log(`wrote ${OUTPUTS.join(", ")}`);
    if (flags.freeze) { writeFileSync(join(HELDOUT_REPO_DIR, "FROZEN.sha256"), freezeLines()); console.log("wrote FROZEN.sha256"); }
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
