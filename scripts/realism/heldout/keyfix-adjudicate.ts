/**
 * Blind adjudication of the key v3 readers' splits (docs/evaluation/heldout-keyfix-prereg.md, sections 6.5
 * and 9.2). No model call: the adjudicator is a separate session that sees only the view this writes.
 *
 *   npx tsx scripts/realism/heldout/keyfix-adjudicate.ts --build                  # disagreements.json and adjudicator-view.json
 *   npx tsx scripts/realism/heldout/keyfix-adjudicate.ts --record <answers.json>  # binds the adjudicator's answers into adjudication.json
 *   npx tsx scripts/realism/heldout/keyfix-adjudicate.ts --check                  # exits 1 on any stale, missing or extra decision
 *   npx tsx scripts/realism/heldout/keyfix-adjudicate.ts --fixture-view           # the adjudicator's own fixtures, without expectations
 *   npx tsx scripts/realism/heldout/keyfix-adjudicate.ts --fixture-record <answers.json>
 *
 * A split is a summary and graded fact where one reader says `stated` and the other does not. The view
 * shows a random id, the question's kind and wording, the parties, the fact, the summary, and both
 * verdicts with their quotes and each quote's provenance check: never a label, arm or draw. Every
 * decision is bound to the sha256 of the split it decides (keyfix-lib.ts splitHash).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import { deadlineText, kindOf } from "./fix-lib.js";
import { HELDOUT_QUESTIONS, type HKind } from "./lib.js";
import { BLINDED3, type BlindedFile3 } from "./keyfix-blind.js";
import { KEYFIX_OUT, quoteCheck, sha256, splitHash, splitsOf, uniqueMap, type SplitCell } from "./keyfix-lib.js";
import { FACTS3, joinChunks, loadFacts3, loadReadings3, type FactsQ3, type ReadingLine3 } from "./keyfix-read.js";
import { seededShuffle } from "./rescore-lib.js";

export const DISAGREEMENTS3 = join(KEYFIX_OUT, "disagreements.json");
export const ADJUDICATION3 = join(KEYFIX_OUT, "adjudication.json");
export const ADJ_VIEW3 = join(KEYFIX_OUT, "adjudicator-view.json");
export const ADJ_FIXTURES = join(KEYFIX_OUT, "adjudicator-fixtures.json");
export const ADJ_FIXTURES_RESULT = join(KEYFIX_OUT, "adjudicator-fixtures-result.json");

export type Split3 = { id: string; hash: string; qid: string; label: string; fact: string; a: SplitCell & { quote_ok: boolean; quote_why: string | null }; b: SplitCell & { quote_ok: boolean; quote_why: string | null } };
export type Decision3 = { stated: boolean; why: string; hash: string };

/** Readings joined per question, for each reader. */
export function joinedReadings(r: "A" | "B", lines = loadReadings3(r)) {
  const byQ = new Map<string, ReadingLine3[]>();
  for (const l of lines.values()) byQ.set(l.qid, [...(byQ.get(l.qid) ?? []), l]);
  return new Map([...byQ].map(([q, ls]) => [q, joinChunks(q, ls)]));
}

/** Every split, derived fresh from the readings and the blinded summaries, with its hash and quote checks. */
export function deriveSplits(blinded: BlindedFile3["questions"], A: ReturnType<typeof joinedReadings>, B: ReturnType<typeof joinedReadings>): Omit<Split3, "id">[] {
  const bq = uniqueMap(blinded.map((q) => [q.qid, q]), "blinded questions");
  const out: Omit<Split3, "id">[] = [];
  for (const [qid, lb] of B) {
    const la = A.get(qid);
    if (!la) throw new Error(`${qid}: read by B but not by A`);
    if (la.facts.join("|") !== lb.facts.join("|") || [...la.labels].sort().join() !== [...lb.labels].sort().join()) throw new Error(`${qid}: the readers read different facts or answers`);
    const summaryOf = (label: string) => { const s = bq.get(qid)?.items.find((i) => i.label === label)?.summary; if (typeof s !== "string") throw new Error(`${qid} ${label}: no blinded summary`); return s; };
    for (const s of splitsOf(qid, lb.labels, lb.facts, la.cells, lb.cells)) {
      const summary = summaryOf(s.label);
      const qa = quoteCheck(s.a.quote, summary, s.a.verdict), qb = quoteCheck(s.b.quote, summary, s.b.verdict);
      out.push({ ...s, hash: splitHash({ ...s, summary }), a: { ...s.a, quote_ok: qa.ok, quote_why: qa.why }, b: { ...s.b, quote_ok: qb.ok, quote_why: qb.why } });
    }
  }
  return out;
}

/** The adjudicator's view of one split: no label, arm or draw. */
export function viewOf(it: { id: string; qid: string; fact: string; a: Split3["a"]; b: Split3["b"] }, fq: FactsQ3, summary: string) {
  const f = fq.facts.find((x) => x.id === it.fact);
  if (!f || !f.graded) throw new Error(`${it.qid}: ${it.fact} is not a graded fact`);
  const kind = kindOf(it.qid) as HKind;
  return {
    id: it.id, kind, question: HELDOUT_QUESTIONS[kind].question,
    parties: fq.parties.map((p) => `${p.label} = ${p.name}`).join("; "),
    fact: { id: f.id, actor: f.actor, trigger: f.trigger ?? "none beyond the question's own subject", consequence: f.consequence, ...(f.deadline ? { deadline: deadlineText(f.deadline) } : {}), in_one_sentence: f.statement },
    answer: summary,
    reader_1: { verdict: it.a.verdict, quote: it.a.quote, quote_check: it.a.quote_ok ? "verbatim" : `failed: ${it.a.quote_why}` },
    reader_2: { verdict: it.b.verdict, quote: it.b.quote, quote_check: it.b.quote_ok ? "verbatim" : `failed: ${it.b.quote_why}` },
  };
}

export function loadDecisions3(file = ADJUDICATION3): Map<string, Decision3> {
  if (!existsSync(file)) return new Map();
  const d = (JSON.parse(readFileSync(file, "utf8")) as { decisions: Record<string, Decision3> }).decisions;
  return new Map(Object.entries(d));
}

/** Problems with the stored disagreements and decisions against a fresh derivation (prereg 9.2). Empty passes. */
export function checkDecisions(stored: Split3[], fresh: Omit<Split3, "id">[], decisions: Map<string, Decision3>): string[] {
  const out: string[] = [];
  const key = (s: { qid: string; label: string; fact: string }) => `${s.qid}|${s.label}|${s.fact}`;
  let st: Map<string, Split3>, fr: Map<string, Omit<Split3, "id">>;
  try { st = uniqueMap(stored.map((s) => [key(s), s]), "stored splits"); uniqueMap(stored.map((s) => [s.id, s]), "stored split ids"); fr = uniqueMap(fresh.map((s) => [key(s), s]), "derived splits"); } catch (e) { return [(e as Error).message]; }
  for (const [k, s] of fr) { const o = st.get(k); if (!o) out.push(`${k}: a split the stored file lacks`); else if (o.hash !== s.hash) out.push(`${k}: the stored split's hash differs from a fresh derivation`); }
  for (const k of st.keys()) if (!fr.has(k)) out.push(`${k}: stored, but no longer a split`);
  for (const s of stored) {
    const d = decisions.get(s.id);
    if (!d) out.push(`${s.id}: no decision`);
    else if (typeof d.stated !== "boolean" || !d.why) out.push(`${s.id}: a malformed decision`);
    else if (d.hash !== s.hash) out.push(`${s.id}: the decision is bound to another split (stale)`);
  }
  for (const id of decisions.keys()) if (!stored.some((s) => s.id === id)) out.push(`${id}: a decision for no split`);
  return out;
}

/** The adjudicator's raw answers ({ "<id>": { "stated": bool, "why": "..." } }) checked against the ids it was shown. */
export function readAnswers(file: string, ids: string[]): Map<string, { stated: boolean; why: string }> {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, { stated?: unknown; why?: unknown }>;
  const out = new Map<string, { stated: boolean; why: string }>();
  for (const [id, v] of Object.entries(raw)) {
    if (!ids.includes(id)) throw new Error(`answer for unknown id ${id}`);
    if (typeof v?.stated !== "boolean" || typeof v.why !== "string" || !v.why.trim()) throw new Error(`${id}: an answer needs "stated" (true or false) and "why"`);
    out.set(id, { stated: v.stated, why: v.why.trim() });
  }
  const missing = ids.filter((i) => !out.has(i));
  if (missing.length) throw new Error(`no answer for ${missing.join(", ")}`);
  return out;
}

function main() {
  const { flags, positional } = parseArgs();
  const facts = loadFacts3();
  if (flags["fixture-view"] || flags["fixture-record"]) {
    const fx = (JSON.parse(readFileSync(ADJ_FIXTURES, "utf8")) as { cases: { id: string; qid: string; fact: string; summary: string; a: SplitCell; b: SplitCell; expect_stated: boolean; rule: string }[] }).cases;
    uniqueMap(fx.map((c) => [c.id, c]), "adjudicator fixtures");
    const views = fx.map((c) => {
      const qa = quoteCheck(c.a.quote, c.summary, c.a.verdict), qb = quoteCheck(c.b.quote, c.summary, c.b.verdict);
      return viewOf({ id: c.id, qid: c.qid, fact: c.fact, a: { ...c.a, quote_ok: qa.ok, quote_why: qa.why }, b: { ...c.b, quote_ok: qb.ok, quote_why: qb.why } }, facts.get(c.qid)!, c.summary);
    });
    if (flags["fixture-view"]) { console.log(JSON.stringify(views, null, 1)); return; }
    if (existsSync(ADJ_FIXTURES_RESULT)) throw new Error(`${ADJ_FIXTURES_RESULT} exists`);
    const ans = readAnswers(String(flags["fixture-record"]), fx.map((c) => c.id));
    const per = fx.map((c) => ({ id: c.id, rule: c.rule, expect_stated: c.expect_stated, got_stated: ans.get(c.id)!.stated, why: ans.get(c.id)!.why, right: ans.get(c.id)!.stated === c.expect_stated }));
    const right = per.filter((p) => p.right).length, falseCredits = per.filter((p) => !p.expect_stated && p.got_stated).length;
    const result = { cases: per.length, right, false_credits: falseCredits, passes: right >= 11 && falseCredits === 0, per };
    writeFileSync(ADJ_FIXTURES_RESULT, `${JSON.stringify({ schema: "clarity-heldout-keyfix-adjudicator-fixtures/v1", at: new Date().toISOString(), fixtures_sha256: sha256(readFileSync(ADJ_FIXTURES)), result }, null, 1)}\n`, { flag: "wx" });
    console.log(`adjudicator fixtures: ${right}/${per.length} right, ${falseCredits} false credits: ${result.passes ? "PASSES" : "FAILS"}`);
    return;
  }
  const blinded = (JSON.parse(readFileSync(BLINDED3, "utf8")) as BlindedFile3).questions;
  const summaryOf = (qid: string, label: string) => blinded.find((q) => q.qid === qid)!.items.find((i) => i.label === label)!.summary!;
  const fresh = () => deriveSplits(blinded, joinedReadings("A"), joinedReadings("B"));
  if (flags.build) {
    if (existsSync(DISAGREEMENTS3)) throw new Error(`${DISAGREEMENTS3} exists`);
    const seed = randomBytes(16).toString("hex");
    const items: Split3[] = seededShuffle(fresh(), seed, "splits", (s) => `${s.qid}|${s.label}|${s.fact}`).map((s, i) => ({ id: `K${String(i + 1).padStart(3, "0")}`, ...s }));
    writeFileSync(DISAGREEMENTS3, `${JSON.stringify({ schema: "clarity-heldout-keyfix-disagreements/v1", facts_v3_sha256: sha256(readFileSync(FACTS3, "utf8")), count: items.length, quote_failures: { A: items.filter((i) => !i.a.quote_ok).length, B: items.filter((i) => !i.b.quote_ok).length }, items }, null, 1)}\n`, { flag: "wx" });
    const view = items.map((it) => viewOf(it, facts.get(it.qid)!, summaryOf(it.qid, it.label)));
    writeFileSync(ADJ_VIEW3, `${JSON.stringify({ about: "The blinded disagreement view for the adjudicator (prereg 6.5): no label, arm or draw.", count: view.length, items: view }, null, 1)}\n`, { flag: "wx" });
    console.log(`${items.length} splits written to ${DISAGREEMENTS3} and ${ADJ_VIEW3}`);
    return;
  }
  const stored = (JSON.parse(readFileSync(DISAGREEMENTS3, "utf8")) as { items: Split3[] }).items;
  if (flags.record) {
    if (existsSync(ADJUDICATION3)) throw new Error(`${ADJUDICATION3} exists`);
    const ans = readAnswers(String(flags.record ?? positional[0]), stored.map((s) => s.id));
    const decisions = Object.fromEntries(stored.map((s) => [s.id, { ...ans.get(s.id)!, hash: s.hash }]));
    writeFileSync(ADJUDICATION3, `${JSON.stringify({ schema: "clarity-heldout-keyfix-adjudication/v1", adjudicator: "claude-opus-5-5, four separate agent sessions (46, 46, 46 and 44 splits in the view's shuffled order), each of whose only tool call was one Read of its input file outside the repo: an instruction preamble, section 5 of the pre-registration and its share of adjudicator-view.json. Decisions were taken from each session's own transcript.", at: new Date().toISOString(), decisions }, null, 1)}\n`, { flag: "wx" });
    console.log(`${stored.length} decisions recorded`);
    return;
  }
  if (flags.check) {
    const problems = checkDecisions(stored, fresh(), loadDecisions3());
    for (const p of problems) console.error(p);
    console.log(`${stored.length} splits; ${problems.length} problems`);
    if (problems.length) process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
