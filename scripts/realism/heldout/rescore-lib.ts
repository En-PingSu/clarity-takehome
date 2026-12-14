/**
 * The blind rescore of the router round's saved answers against the corrected facts
 * (docs/evaluation/heldout-fix-prereg.md, sections 4 to 7): blinding, the readers' prompt and verdict
 * parsing, consensus, the fixture pass rule, the spend guard at this round's cap, and the paired
 * statistics' seeded bootstrap. No model call is made here; rescore-read.ts makes them.
 *
 * Blinding: each measured positive's six saved summaries (two arms x three draws) are shuffled and
 * relabelled S1 to S6 by a seed drawn at blinding time; the questions are shuffled too. The map back to
 * arm and draw (the seal) is written outside the repo and read only at unblinding. A reader sees the
 * question's wording, the parties, the graded facts and the summaries: never the arm, draw, route,
 * citations, cost, the contract text or another reader's verdicts.
 */
import { createHash, createHmac } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { ApiUsage } from "../../../src/obs/pricing.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../../lib/unknown-spend.js";
import { guard, record, roundLedger } from "../router-round-lib.js";
import { deadlineText, kindOf, type Fact } from "./fix-lib.js";
import { HELDOUT_QUESTIONS, type HKind } from "./lib.js";

export const RESCORE_VERSION = "heldout-fix-v1";
/** The round's cap (prereg section 7): every model call of the rescore, fixtures included. */
export const FIX_CAP_USD = 10;
/** Kept back when deciding reader B's second stage (prereg section 7). */
export const SECOND_STAGE_RESERVE_USD = 1;
export const READERS = { A: "claude-opus-5-5", B: "claude-fable-5-2" } as const;
export type ReaderId = keyof typeof READERS;
export const READ_MAX_TOKENS = 4000;
export const VERDICTS = ["stated", "partial", "absent", "contradicted"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const MAX_QUOTE_WORDS = 15;
/**
 * Amendment 1 (before blinding): a question with more answer-fact pairs than this is read in two calls,
 * the first half of its answers and then the rest, with the same prompt, so a reply fits max_tokens.
 */
export const SPLIT_PAIRS = 24;
export const ARMS = ["C0", "R"] as const;
export const DRAWS = [1, 2, 3] as const;

// ---- blinding -------------------------------------------------------------------------------------

/** A saved record, as much of it as blinding needs. */
export type SavedRec = { qid: string; arm: string; draw: number; route: string; answered: boolean; summary: string | null };
/** One summary as a reader sees it. A null summary (no answer) is not read; its facts count as not stated. */
export type BlindItem = { label: string; summary: string | null };
export type BlindQuestion = { qid: string; kind: string; items: BlindItem[] };
export type SealEntry = { arm: string; draw: number; route: string };
export type Seal = { schema: string; version: string; seed: string; map: Record<string, Record<string, SealEntry>> };

/** A record's summary, or null when it has none to read. */
export const readable = (r: Pick<SavedRec, "answered" | "summary">): string | null => (r.answered && r.summary && r.summary.trim() ? r.summary.trim() : null);

/** A permutation fixed by (seed, salt): items ordered by HMAC-SHA-256(seed, salt + key). */
export function seededShuffle<T>(xs: T[], seed: string, salt: string, key: (x: T) => string): T[] {
  const h = (k: string) => createHmac("sha256", seed).update(`${salt}\u0000${k}`).digest("hex");
  const keyed = xs.map((x) => ({ x, k: key(x) }));
  if (new Set(keyed.map((o) => o.k)).size !== keyed.length) throw new Error(`seededShuffle(${salt}): repeated keys`);
  return keyed.map((o) => ({ ...o, h: h(o.k) })).sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0)).map((o) => o.x);
}

/**
 * Blinds the saved records of the given questions. Each question must have exactly one record per arm
 * and draw (2 x 3); anything else refuses, so a missing or repeated record cannot be blinded silently.
 */
export function blind(recs: SavedRec[], qids: string[], seed: string): { questions: BlindQuestion[]; seal: Seal } {
  if (!/^[0-9a-f]{32,}$/.test(seed)) throw new Error("the blinding seed must be at least 128 bits of hex");
  const map: Seal["map"] = {};
  const questions = qids.map((qid) => {
    const rs = recs.filter((r) => r.qid === qid);
    const cells = ARMS.flatMap((a) => DRAWS.map((d) => `${a}:${d}`));
    const got = rs.map((r) => `${r.arm}:${r.draw}`).sort();
    if (got.join() !== [...cells].sort().join()) throw new Error(`${qid}: expected one record per arm and draw (${cells.join(", ")}), got ${got.join(", ") || "none"}`);
    const order = seededShuffle(rs, seed, `items:${qid}`, (r) => `${r.arm}:${r.draw}`);
    map[qid] = {};
    const items = order.map((r, i) => {
      const label = `S${i + 1}`;
      map[qid][label] = { arm: r.arm, draw: r.draw, route: r.route };
      return { label, summary: readable(r) };
    });
    return { qid, kind: kindOf(qid), items };
  });
  return { questions: seededShuffle(questions, seed, "questions", (q) => q.qid), seal: { schema: "clarity-heldout-fix-seal/v1", version: RESCORE_VERSION, seed, map } };
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// ---- the readers' prompt -------------------------------------------------------------------------

export const READER_SYSTEM = `You check short answers about a contract against facts taken from that contract.

You are given a question about one agreement, the agreement's parties with their defined roles, a list of facts, and several short answers labelled S1, S2 and so on. The answers come from different systems. You are not told which, and it does not matter.

For every answer and every fact, give one verdict:
- stated: the answer asserts the fact: the same actor, the same trigger and the same consequence, and for a deadline the same duration, unit, direction and start event (and the clock time, where the fact gives one). Paraphrase counts. A party may be named by its name or by its defined role. An answer that says "each party", "either party" or "neither party may" states a fact held by one named party, when the trigger fits.
- partial: the answer asserts some of the fact's elements but not all. For example: the right without its trigger; one party's right where the fact is held by each party; a deadline without its start event or without the clock time the fact gives; a period in plain "days" where the fact says business days.
- absent: nothing in the answer bears on the fact.
- contradicted: the answer asserts something incompatible with the fact: a different or swapped actor, a reversed direction (before instead of after), another number, unit or start event, a different consequence, or that the right, restriction, exception or requirement does not exist.

How to read:
1. Words from the fact appearing somewhere in the answer are not enough. They must be asserted together, in the fact's relation: the fact's actor has the fact's consequence when the fact's trigger occurs. One mention cannot state two facts about different parties, different events or different periods unless it truly covers each of them.
2. Text in square brackets inside a fact is context. An answer need not state it, but must not contradict it.
3. A deadline given as "a period the filing redacts" is stated by an answer that says a period or deadline applies without giving its length, or says its length is redacted, omitted or not given. An answer that gives a number for it contradicts it.
4. A deadline given as "the agreement states no period" is stated only by an answer that says no period, deadline or time limit is stated. An answer that gives a number for it contradicts it. An answer that says nothing about a period leaves it absent.
5. A fact with no trigger holds without any condition beyond the question's own subject.
6. Judge each answer on its own, and only against the facts listed. Do not use outside knowledge of the contract. Do not reward length.
7. quote: for stated, partial and contradicted, copy the answer's own supporting or contradicting words, verbatim, at most 15 words. For absent, give an empty string.

Return your verdicts with the record_verdicts tool: exactly one entry for every pair of answer and fact.`;

export const VERDICT_TOOL = {
  name: "record_verdicts",
  description: "Records one verdict for every pair of answer label and fact id.",
  input_schema: {
    type: "object" as const,
    properties: {
      verdicts: {
        type: "array",
        items: {
          type: "object",
          properties: {
            answer: { type: "string", description: "The answer's label, e.g. S1." },
            fact: { type: "string", description: "The fact's id, as given in brackets." },
            verdict: { type: "string", enum: [...VERDICTS] },
            quote: { type: "string", description: "The answer's own words, at most 15, verbatim; empty for absent." },
          },
          required: ["answer", "fact", "verdict", "quote"],
        },
      },
    },
    required: ["verdicts"],
  },
};

const KIND_LABEL: Record<string, string> = { rofr: "right of first refusal, offer or negotiation", assignment: "assignment", change_of_control: "change of control" };

/** The facts block of the prompt: graded facts only, each with its elements and its sentence. */
export function factBlock(facts: Fact[]): string {
  return facts.map((f) => [
    `[${f.id}]`,
    `  actor: ${f.actor}`,
    `  trigger: ${f.trigger ?? "none beyond the question's own subject"}`,
    `  consequence: ${f.consequence}`,
    ...(f.deadline ? [`  deadline: ${deadlineText(f.deadline)}`] : []),
    `  in one sentence: ${f.statement}`,
  ].join("\n")).join("\n\n");
}

/** The reader's message for one question: wording, parties, graded facts, and the readable answers. */
export function readerMessage(qid: string, parties: { label: string; name: string }[], graded: Fact[], items: { label: string; summary: string }[]): string {
  const kind = kindOf(qid);
  const q = HELDOUT_QUESTIONS[kind as HKind];
  if (!q) throw new Error(`${qid}: unknown kind ${kind}`);
  if (!graded.length) throw new Error(`${qid}: no graded fact to read against`);
  if (!items.length) throw new Error(`${qid}: no answer to read`);
  return [
    `Question (${KIND_LABEL[kind]}): ${q.question}`,
    "",
    `Parties: ${parties.map((p) => `${p.label} = ${p.name}`).join("; ")}`,
    "",
    "Facts:",
    factBlock(graded),
    "",
    "Answers:",
    ...items.map((it) => `${it.label}: ${it.summary.replace(/\s+/g, " ")}`),
  ].join("\n");
}

/** The calls one question's answers are read in (amendment 1): one call, or two halves when the pairs exceed SPLIT_PAIRS. */
export function chunkItems<T>(items: T[], nFacts: number): T[][] {
  if (items.length * nFacts <= SPLIT_PAIRS || items.length < 2) return [items];
  const h = Math.ceil(items.length / 2);
  return [items.slice(0, h), items.slice(h)];
}

// ---- parsing a reading -----------------------------------------------------------------------------

/**
 * The verdicts a reply carries: the record_verdicts call's input, or, if the model answered in text, the
 * last JSON object in the text with a "verdicts" array. The readers' models do not accept a forced
 * tool choice, so the tool is offered with tool_choice "auto" and the prompt asks for it.
 */
export function verdictsFromContent(content: { type: string; name?: string; input?: unknown; text?: string }[]): { input: unknown; via: "tool" | "text" | "none" } {
  const tool = content.find((b) => b.type === "tool_use" && b.name === VERDICT_TOOL.name);
  if (tool) return { input: tool.input, via: "tool" };
  const text = content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
  for (let i = text.lastIndexOf("{"); i >= 0; i = text.lastIndexOf("{", i - 1)) {
    if (!/^\{\s*"verdicts"/.test(text.slice(i))) continue;
    for (let j = text.lastIndexOf("}"); j > i; j = text.lastIndexOf("}", j - 1)) {
      try { const o = JSON.parse(text.slice(i, j + 1)); if (Array.isArray(o?.verdicts)) return { input: o, via: "text" }; } catch { /* try a shorter span */ }
    }
  }
  return { input: undefined, via: "none" };
}

export type Cell = { verdict: Verdict; quote: string };
export type Cells = Record<string, Record<string, Cell>>;

/**
 * Reads a record_verdicts input against the expected answer labels and fact ids. Returns the cells, the
 * pairs still missing, and every problem (unknown label or fact, repeated pair, bad verdict, a quote
 * over 15 words). A repeated pair keeps its first verdict; a long quote is kept and counted.
 */
export function parseVerdicts(input: unknown, labels: string[], factIds: string[]): { cells: Cells; missing: [string, string][]; problems: string[]; longQuotes: number } {
  const cells: Cells = Object.fromEntries(labels.map((l) => [l, {}]));
  const problems: string[] = [];
  let longQuotes = 0;
  const list = (input as { verdicts?: unknown })?.verdicts;
  if (!Array.isArray(list)) problems.push("no verdicts array");
  for (const v of Array.isArray(list) ? list : []) {
    const o = v as { answer?: unknown; fact?: unknown; verdict?: unknown; quote?: unknown };
    const label = String(o.answer ?? "").trim(), fact = String(o.fact ?? "").trim().replace(/^\[|\]$/g, "");
    if (!labels.includes(label)) { problems.push(`unknown answer ${JSON.stringify(o.answer)}`); continue; }
    if (!factIds.includes(fact)) { problems.push(`unknown fact ${JSON.stringify(o.fact)}`); continue; }
    if (!VERDICTS.includes(o.verdict as Verdict)) { problems.push(`${label}/${fact}: verdict ${JSON.stringify(o.verdict)}`); continue; }
    if (cells[label][fact]) { problems.push(`${label}/${fact}: repeated`); continue; }
    const quote = typeof o.quote === "string" ? o.quote.trim() : "";
    if (quote.split(/\s+/).filter(Boolean).length > MAX_QUOTE_WORDS) longQuotes++;
    cells[label][fact] = { verdict: o.verdict as Verdict, quote };
  }
  const missing: [string, string][] = labels.flatMap((l) => factIds.filter((f) => !cells[l][f]).map((f): [string, string] => [l, f]));
  return { cells, missing, problems, longQuotes };
}

/**
 * Two attempts into one reading: the second attempt's cells, then the first's for any pair the second
 * missed. A pair neither attempt gave is `absent`, and is listed as unread.
 */
export function mergeAttempts(labels: string[], factIds: string[], attempts: Cells[]): { cells: Cells; unread: [string, string][] } {
  const cells: Cells = Object.fromEntries(labels.map((l) => [l, {}]));
  const unread: [string, string][] = [];
  for (const l of labels) for (const f of factIds) {
    const got = [...attempts].reverse().map((a) => a[l]?.[f]).find(Boolean);
    if (got) cells[l][f] = got; else { cells[l][f] = { verdict: "absent", quote: "" }; unread.push([l, f]); }
  }
  return { cells, unread };
}

// ---- consensus and measures ------------------------------------------------------------------------

export type Consensus = { stated: boolean; how: "both" | "adjudicated" | "A only" | "no answer" };

/**
 * The corrected result for one summary and graded fact (prereg 4.5): stated when both readers say
 * stated; not stated when both say otherwise; the corrector's decision where they split; reader A's
 * verdict where only A read. A split with no decision throws: adjudication must be complete first.
 */
export function consensus(a: Cell | undefined, b: Cell | undefined, decision: boolean | undefined): Consensus {
  if (!a) throw new Error("consensus: reader A's verdict is missing");
  if (!b) return { stated: a.verdict === "stated", how: "A only" };
  const sa = a.verdict === "stated", sb = b.verdict === "stated";
  if (sa === sb) return { stated: sa, how: "both" };
  if (decision === undefined) throw new Error("consensus: the readers split and there is no adjudication");
  return { stated: decision, how: "adjudicated" };
}

/** Complete: every graded fact stated. */
export const isComplete = (stated: Record<string, boolean>, graded: string[]) => graded.length > 0 && graded.every((f) => stated[f] === true);

// ---- fixtures --------------------------------------------------------------------------------------

export type Fixture = {
  id: string;
  qid: string;
  summary: string;
  expect: "complete" | "incomplete";
  /** Graded facts this fixture is written to contradict (prereg 4.4, rule 3). */
  contradicts?: string[];
  /** One of the review's six reproduced false positives (prereg 4.4, rule 2). */
  false_positive?: boolean;
  tests: string;
};

export type FixtureOutcome = { id: string; expect: Fixture["expect"]; got: "complete" | "incomplete"; right: boolean; false_positive: boolean; contradicts: { fact: string; verdict: Verdict }[] };

/** The fixture pass rule (prereg 4.4): >= 90% right, no false positive credited, >= 80% of expected contradictions caught. */
export function fixtureVerdict(fixtures: Fixture[], cellsOf: (f: Fixture) => Record<string, Cell>, gradedOf: (qid: string) => string[]) {
  const per: FixtureOutcome[] = fixtures.map((f) => {
    const c = cellsOf(f), graded = gradedOf(f.qid);
    const got = isComplete(Object.fromEntries(graded.map((g) => [g, c[g]?.verdict === "stated"])), graded) ? "complete" : "incomplete";
    return { id: f.id, expect: f.expect, got, right: got === f.expect, false_positive: !!f.false_positive, contradicts: (f.contradicts ?? []).map((g) => ({ fact: g, verdict: c[g]?.verdict ?? "absent" })) };
  });
  const right = per.filter((p) => p.right).length;
  const fpCredited = per.filter((p) => p.false_positive && p.got === "complete").length;
  const expected = per.flatMap((p) => p.contradicts), caught = expected.filter((x) => x.verdict === "contradicted").length;
  const rate = per.length ? right / per.length : 0, caughtRate = expected.length ? caught / expected.length : 1;
  return {
    fixtures: per.length, right, rate, false_positives: per.filter((p) => p.false_positive).length, false_positives_credited: fpCredited,
    contradictions_expected: expected.length, contradictions_caught: caught, caught_rate: caughtRate,
    passes: rate >= 0.9 && fpCredited === 0 && caughtRate >= 0.8,
    per,
  };
}

// ---- spend -----------------------------------------------------------------------------------------

/**
 * One guarded, recorded call at this round's cap: the router round's paidCall (router-round-lib.ts)
 * with FIX_CAP_USD instead of the router round's cap. No prompt cache is written, so the worst case
 * takes no cache-write factor.
 */
export async function paidCallCapped(client: Pick<Anthropic, "messages">, params: Anthropic.MessageCreateParamsNonStreaming, entry: { step: string; [k: string]: unknown }, inputChars: number, cap = FIX_CAP_USD, ledger = roundLedger()): Promise<{ msg: Anthropic.Message; usd: number; ms: number }> {
  const worst = guard(params.model, inputChars, params.max_tokens, false, cap, ledger);
  const e = { ...entry, model: params.model };
  const t = performance.now();
  const msg = await sendRecordingUnknown(ledger, worst, e, () => client.messages.create(params) as Promise<Anthropic.Message>);
  const ms = performance.now() - t;
  const usd = priceRecordingUnknown(ledger, worst, e, () => record({ ...e, usage: msg.usage as ApiUsage, ms: Math.round(ms) }, ledger));
  return { msg, usd, ms };
}

/** Reader B's second stage (prereg section 7): projected at B's mean cost per change-of-control question x 1.15. */
export function secondStageFits(bCocCosts: number[], nRest: number, spent: number, cap = FIX_CAP_USD): { projected: number; room: number; fits: boolean } {
  if (!bCocCosts.length) return { projected: Infinity, room: cap - spent - SECOND_STAGE_RESERVE_USD, fits: false };
  const mean = bCocCosts.reduce((a, x) => a + x, 0) / bCocCosts.length;
  const projected = mean * 1.15 * nRest, room = cap - spent - SECOND_STAGE_RESERVE_USD;
  return { projected, room, fits: projected <= room };
}

// ---- statistics ------------------------------------------------------------------------------------

/** A deterministic uniform generator in [0, 1) from a string seed (SHA-256 counter mode). */
export function seededUniform(seed: string): () => number {
  let i = 0, buf: Buffer | null = null, off = 0;
  return () => {
    if (!buf || off + 6 > buf.length) { buf = createHash("sha256").update(`${seed}\u0000${i++}`).digest(); off = 0; }
    const x = buf.readUIntBE(off, 6) / 2 ** 48;
    off += 6;
    return x;
  };
}

/**
 * Descriptive 95% interval for the difference in per-draw complete rate (router minus control): resample
 * questions with replacement, `n` times, with a seeded generator (prereg section 6).
 */
export function bootstrapDiff(rows: { a: number; b: number }[], draws: number, n = 10_000, seed = RESCORE_VERSION): { diff: number; lo: number; hi: number } {
  if (!rows.length) return { diff: NaN, lo: NaN, hi: NaN };
  const rate = (rs: { a: number; b: number }[]) => rs.reduce((s, r) => s + r.a - r.b, 0) / (rs.length * draws);
  const u = seededUniform(seed);
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let j = 0; j < rows.length; j++) { const r = rows[Math.floor(u() * rows.length)]; s += r.a - r.b; }
    out.push(s / (rows.length * draws));
  }
  out.sort((x, y) => x - y);
  const q = (p: number) => out[Math.min(out.length - 1, Math.max(0, Math.floor(p * out.length)))];
  return { diff: rate(rows), lo: q(0.025), hi: q(0.975) };
}
