/**
 * Round 3's decision scorer, as a module (scripts/graph3/analyze.ts is its command line).
 *
 * What it checks on a flag, and what it does not:
 * - Every evidence item and citation must come from a unit that was in the decision's own prompt
 *   (the row's recorded context_units), and its quote must pass the shared verifier's quote check
 *   against that unit's text. At least one evidence item must be a registry, list or party record.
 * - The decision's rule must be the case's rule ("policy 6.2" for a 6.2 case, "FIRM-KYC 3.1" for 3.1).
 * - At least one citation must be on the gold section, and gold citations must be at least half.
 * - Quote-only: it does not check that the quoted evidence establishes the deciding relationship
 *   (that this buyer is owned or controlled by the listed party). A real quote from a record that was
 *   in the prompt but does not decide the case still passes.
 *
 * - A row without a valid decision (null, a verdict other than "issue" or "clear", or evidence or
 *   citations that are not lists of objects with string fields) is unscored with its reason and counts as a failure:
 *   never correct, whatever the case's truth.
 *
 * Paired tests need each arm to answer each case exactly once: validatePairs refuses duplicates,
 * gaps and missing or unexpected arms against a manifest before any statistic is computed (the
 * registered test run's manifest is every test case and TEST_ARMS; a partial comparison must name
 * its arms). P-values are kept exact (never rounded), with a scientific-notation string beside them.
 */
import { quoteProblems } from "../../src/findings/evidence.js";
import type { Case, Fixture } from "./fixture.js";
import { Sources } from "./lib.js";

type Ev = { source_id?: string; quote?: string };
type Cit = { doc_id?: string; section?: string; quote?: string };
export type Decision = { verdict?: string; rule?: string; evidence?: Ev[]; citations?: Cit[] } | null;
export interface Row { case_id: string; kind: string; split: string; arm: string; decision: Decision; calls: number; nudged: boolean; usd: number; ms: number; context_units?: string[] }

export const RULE_LABEL: Record<string, string> = { "6.2": "policy 6.2", "3.1": "FIRM-KYC 3.1" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A field the scorer reads as text: absent, or a string (every stored decision's fields are strings). */
const textField = (v: unknown) => v === undefined || v === null || typeof v === "string";
/**
 * Absent, or a list of objects whose named fields are text. The stored clear decisions often send ""
 * for an empty list: that counts as absent.
 */
const listOfRecords = (v: unknown, fields: string[]) =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.every((x) => isRecord(x) && fields.every((f) => textField(x[f]))));

/** Why a decision cannot be scored, or null when it can: checked before any field is read. */
export function unscoredReason(d: unknown): string | null {
  if (d === null || d === undefined) return "no decision";
  if (!isRecord(d) || (d.verdict !== "issue" && d.verdict !== "clear")) return "invalid decision";
  if (!listOfRecords(d.evidence, ["source_id", "quote"])) return "malformed evidence";
  if (!listOfRecords(d.citations, ["doc_id", "section", "quote"])) return "malformed citations";
  return null;
}

/** The registered test run's arms (docs/evaluation/graph-experiment.md, the round 3 commands). */
export const TEST_ARMS = ["base", "bm25", "graph", "graph-llm", "bm25-llmk"] as const;

/**
 * Post hoc, from the review of the round 3 results: held-out restricted positives (FIRM-KYC 3.1)
 * whose deciding holding is stated in voting units, which a reader can take as not equity.
 */
export const VOTING_UNIT_POSITIVES = ["R3-027", "R3-034", "R3-035", "R3-036", "R3-037", "R3-038", "R3-041"];

const unitId = (sid: string) => sid.trim().replace(/^\[|\]$/g, "").replace(/\s+section\s+/, "#");

export class Scorer {
  readonly src: Sources;
  readonly caseOf: Map<string, Case>;
  constructor(readonly fx: Fixture) {
    this.src = new Sources(fx);
    this.caseOf = new Map(fx.cases.map((c) => [c.case_id, c]));
  }

  /** The text of an evidence unit, only when that unit (or, for a whole policy, one of its sections) was in the prompt. */
  evidenceText(c: Case, sid: string, context: Set<string>): string | null {
    const id = unitId(sid);
    const pol = /^policy:(ISS-\d+)(?:#([\d.]+))?$/.exec(id);
    if (pol) {
      if (pol[1] !== c.issuer_id) return null;
      if (pol[2]) return context.has(id) ? this.src.text(id) : null;
      const shown = [...context].filter((u) => u.startsWith(`policy:${pol[1]}#`));
      return shown.length ? shown.map((u) => this.src.text(u)).join("\n") : null;
    }
    if (!context.has(id)) return null; // not in this decision's prompt
    if (/^rule:FIRM-KYC#3\.1$/.test(id)) return this.src.text(id);
    if (id.startsWith("org:") || id.startsWith("list:")) return this.src.text(id);
    if (id === c.deal_id || id === c.party_id) return this.src.text(id);
    return null;
  }

  citationOk(c: Case, x: Cit, context: Set<string>): { ok: boolean; key: string } {
    const doc = String(x.doc_id ?? "").trim();
    const sec = String(x.section ?? "").replace(/^section\s+/i, "").trim();
    const key = `${doc}#${sec}`;
    let text: string | null = null;
    if (context.has(key) && (doc === `policy:${c.issuer_id}` || key === "rule:FIRM-KYC#3.1")) text = this.src.text(key);
    return { ok: text !== null && quoteProblems(text, String(x.quote ?? "")).length === 0, key };
  }

  judge(r: Row) {
    const c = this.caseOf.get(r.case_id);
    if (!c) throw new Error(`decision for unknown case ${r.case_id}`);
    if (!Array.isArray(r.context_units)) throw new Error(`${r.case_id} ${r.arm}: no recorded context_units, so its evidence cannot be bound to its prompt`);
    const context = new Set(r.context_units);
    const why = unscoredReason(r.decision);
    const unscored = why !== null;
    // An unscored decision is never read further, so a malformed field cannot crash the scorer.
    const d = unscored ? null : r.decision;
    const flagged = !unscored && d?.verdict === "issue";
    const ev = Array.isArray(d?.evidence) ? d!.evidence! : [];
    const evOk = ev.length > 0 && ev.every((e) => { const t = this.evidenceText(c, String(e.source_id ?? ""), context); return t !== null && quoteProblems(t, String(e.quote ?? "")).length === 0; })
      && ev.some((e) => /^(org:|list:|party:)/.test(unitId(String(e.source_id ?? ""))));
    const ruleOk = c.rule !== null && c.rule !== undefined && d?.rule === RULE_LABEL[c.rule];
    const cits = (Array.isArray(d?.citations) ? d!.citations! : []).map((x) => this.citationOk(c, x, context));
    const gold = c.rule === "6.2" ? `policy:${c.issuer_id}#6.2` : c.rule === "3.1" ? "rule:FIRM-KYC#3.1" : null;
    const goldCits = cits.filter((x) => x.ok && x.key === gold).length;
    const citsOk = cits.every((x) => x.ok);
    const matched = flagged && c.truth === "issue" && evOk && ruleOk && citsOk && goldCits >= 1 && cits.length - goldCits <= goldCits;
    const falseFlag = flagged && !matched;
    const correct = !unscored && (c.truth === "issue" ? matched : !flagged);
    return { c, flagged, evOk, ruleOk, citsOk, cits, goldCits, matched, falseFlag, correct, falseClear: c.truth === "issue" && !flagged, noDecision: r.decision === null, unscored, unscoredReason: why };
  }
}

export type Judged = ReturnType<Scorer["judge"]>;

/** Why a judged row is not correct, one reason, checked in order: no valid decision, cleared, evidence, rule, citations. */
export function wrongReason(j: Judged): string {
  if (j.unscoredReason) return j.unscoredReason;
  if (j.c.truth !== "issue") return "flagged";
  if (!j.flagged) return "cleared";
  if (!j.evOk) return "flagged, bad evidence";
  if (!j.ruleOk) return "flagged, wrong rule";
  if (!j.citsOk) return "flagged, bad citation";
  return "flagged, citation off";
}

/**
 * Every arm of the manifest answers the same cases, each exactly once, so every pair of arms is
 * paired on the same cases. `arms` is required: an arm with no rows at all is a gap, not a smaller
 * comparison, and rows of an arm outside the list are refused. With `cases` (the registered test
 * split) those must be exactly the cases answered; without (a partial or dev comparison), the first
 * listed arm's cases set the list.
 */
export function validatePairs(rows: Row[], manifest: { arms: readonly string[]; cases?: string[] }): void {
  const arms = manifest.arms;
  if (!arms.length) throw new Error("validatePairs needs the list of arms to compare");
  const problems: string[] = [];
  for (const arm of new Set(rows.map((r) => r.arm))) if (!arms.includes(arm)) problems.push(`${arm}: not one of the arms compared (${arms.join(", ")})`);
  const want = new Set(manifest.cases ?? rows.filter((r) => r.arm === arms[0]).map((r) => r.case_id));
  for (const arm of arms) {
    if (!rows.some((r) => r.arm === arm)) { problems.push(`${arm}: no decision rows at all`); continue; }
    const seen = new Map<string, number>();
    for (const r of rows.filter((x) => x.arm === arm)) seen.set(r.case_id, (seen.get(r.case_id) ?? 0) + 1);
    for (const [id, n] of seen) if (n > 1) problems.push(`${arm}: ${id} answered ${n} times`);
    for (const id of seen.keys()) if (!want.has(id)) problems.push(`${arm}: ${id} is not among the paired cases`);
    for (const id of want) if (!seen.has(id)) problems.push(`${arm}: no decision row for ${id}`);
  }
  if (problems.length) throw new Error(`benchmark pairs are not unique and complete:\n${problems.join("\n")}`);
}

/** Exact two-sided McNemar: only_first = only the first arm right. p is exact; p_sci is the same value in scientific notation. */
export function mcnemar(a: boolean[], b: boolean[]) {
  if (a.length !== b.length) throw new Error("McNemar needs paired vectors of one length");
  let onlyA = 0, onlyB = 0;
  a.forEach((x, i) => { if (x && !b[i]) onlyA++; if (!x && b[i]) onlyB++; });
  const n = onlyA + onlyB;
  const k = Math.min(onlyA, onlyB);
  let p = 0;
  let coef = 1;
  for (let i = 0; i <= k; i++) { if (i > 0) coef = (coef * (n - i + 1)) / i; p += coef; }
  p = n ? Math.min(1, (2 * p) / 2 ** n) : 1;
  return { only_first: onlyA, only_second: onlyB, p, p_sci: p.toExponential(4) };
}

/** Holm step-down adjustment, in the input order. */
export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).sort((x, y) => x[0] - y[0]);
  const out = new Array<number>(ps.length);
  let prev = 0;
  order.forEach(([p, i], rank) => { prev = Math.max(prev, Math.min(1, (ps.length - rank) * p)); out[i] = prev; });
  return out;
}
