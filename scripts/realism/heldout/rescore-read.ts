/**
 * The rescore's readers (docs/evaluation/heldout-fix-prereg.md, sections 4.3, 4.4 and 7): each reader grades
 * every readable summary of a question against its graded facts in one call. Guarded at the round's
 * US$10 cap, one call at a time, one invocation at a time; resumable (a question already read is skipped).
 *
 *   export CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env>
 *   npx tsx scripts/realism/heldout/rescore-read.ts --fixtures --reader A          # the pass test, before any saved summary
 *   npx tsx scripts/realism/heldout/rescore-read.ts --reader A                     # every blinded question
 *   npx tsx scripts/realism/heldout/rescore-read.ts --reader B --kinds change_of_control
 *   npx tsx scripts/realism/heldout/rescore-read.ts --reader B --kinds rest        # only if the projection fits
 *
 * Writes eval/realism/heldout-fix/fixtures-<reader>.json or readings-<reader>.jsonl. Spend goes to
 * $CLARITY_REALISM_DIR/ledger.jsonl. A reply that misses pairs, or stops at max_tokens, is asked once more;
 * pairs still missing are recorded as unread and count as absent.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { parseArgs } from "../../lib/common.js";
import { apiKeyFromEnvFile } from "../../lib/env-file.js";
import { CapReached, holdRound, refusalRetrying, roundSpend } from "../router-round-lib.js";
import { realismDir } from "../lib.js";
import { kindOf, type Fact } from "./fix-lib.js";
import { BLINDED, OUT } from "./rescore-blind.js";
import {
  FIX_CAP_USD, READERS, READER_SYSTEM, READ_MAX_TOKENS, VERDICT_TOOL, fixtureVerdict, mergeAttempts, paidCallCapped, parseVerdicts, readerMessage, secondStageFits, seededShuffle, verdictsFromContent, chunkItems,
  type BlindQuestion, type Cells, type Fixture, type ReaderId,
} from "./rescore-lib.js";

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
type FactsQ = { qid: string; verdict: string; parties: { label: string; name: string }[]; facts: Fact[] };
export const FACTS = join(REPO_ROOT, "eval/realism/heldout/fix/facts.json");
export const FIXTURES = join(OUT, "fixtures.json");
export const readingsPath = (r: ReaderId) => join(OUT, `readings-${r}.jsonl`);
export const fixturesResultPath = (r: ReaderId) => join(OUT, `fixtures-${r}.json`);

export function loadFacts(): Map<string, FactsQ> {
  return new Map((JSON.parse(readFileSync(FACTS, "utf8")) as { questions: FactsQ[] }).questions.map((q) => [q.qid, q]));
}
export type ReadingLine = { qid: string; reader: ReaderId; model: string; labels: string[]; facts: string[]; cells: Cells; unread: [string, string][]; problems: string[]; long_quotes: number; attempts: number; stop_reasons: string[]; usd: number; ms: number; at: string };
export function loadReadings(r: ReaderId): ReadingLine[] {
  const p = readingsPath(r);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as ReadingLine);
}

/** One question read by one reader: up to two calls. */
async function readOne(client: Anthropic, reader: ReaderId, step: string, qid: string, fq: FactsQ, items: { label: string; summary: string }[]) {
  const graded = fq.facts.filter((f) => f.graded);
  const labels = items.map((i) => i.label), factIds = graded.map((f) => f.id);
  const text = readerMessage(qid, fq.parties, graded, items);
  const inputChars = READER_SYSTEM.length + JSON.stringify(VERDICT_TOOL).length + text.length;
  const attempts: Cells[] = [], problems: string[] = [], stops: string[] = [];
  let usd = 0, ms = 0, longQuotes = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { msg, usd: u, ms: t } = await paidCallCapped(client, {
      model: READERS[reader], max_tokens: READ_MAX_TOKENS, system: READER_SYSTEM,
      tools: [VERDICT_TOOL as unknown as Anthropic.Tool], tool_choice: { type: "auto" },
      messages: [{ role: "user", content: text }],
    }, { step, reader, qid, attempt }, inputChars);
    usd += u; ms += t; stops.push(String(msg.stop_reason));
    const got = verdictsFromContent(msg.content as { type: string; name?: string; input?: unknown; text?: string }[]);
    const p = parseVerdicts(got.input, labels, factIds);
    attempts.push(p.cells); longQuotes += p.longQuotes;
    problems.push(...p.problems.map((x) => `attempt ${attempt}: ${x}`));
    if (got.via !== "tool") problems.push(`attempt ${attempt}: no record_verdicts call (${got.via === "text" ? "verdicts read from the text" : "no verdicts"})`);
    if (p.missing.length === 0 && got.via !== "none" && msg.stop_reason !== "max_tokens") break;
    if (attempt === 1) problems.push(`attempt 1: ${p.missing.length} pairs missing, stop ${msg.stop_reason}; asked again`);
  }
  const { cells, unread } = mergeAttempts(labels, factIds, attempts);
  return { labels, factIds, cells, unread, problems, longQuotes, attempts: attempts.length, stops, usd, ms };
}

async function runFixtures(client: Anthropic, reader: ReaderId, facts: Map<string, FactsQ>) {
  const out = fixturesResultPath(reader);
  if (existsSync(out)) throw new Error(`${out} exists: the fixtures are read once per reader (an amendment adds a new set)`);
  const fixtures = (JSON.parse(readFileSync(FIXTURES, "utf8")) as { fixtures: Fixture[] }).fixtures;
  const byQ = new Map<string, Fixture[]>();
  for (const f of fixtures) byQ.set(f.qid, [...(byQ.get(f.qid) ?? []), f]);
  const calls: unknown[] = [];
  const cellsById = new Map<string, Record<string, { verdict: string; quote: string }>>();
  for (const [qid, fs] of byQ) {
    const fq = facts.get(qid);
    if (!fq) throw new Error(`fixture question ${qid} has no corrected facts`);
    const order = seededShuffle(fs, "heldout-fix-fixtures-v1", qid, (f) => f.id);
    const items = order.map((f, i) => ({ label: `S${i + 1}`, summary: f.summary, id: f.id }));
    const r = await readOne(client, reader, "fixtures", qid, fq, items);
    for (const it of items) cellsById.set(it.id, r.cells[it.label]);
    calls.push({ qid, labels: Object.fromEntries(items.map((i) => [i.label, i.id])), cells: r.cells, unread: r.unread, problems: r.problems, long_quotes: r.longQuotes, attempts: r.attempts, stop_reasons: r.stops, usd: r.usd });
    console.log(`fixtures ${reader} ${qid}: ${items.length} answers, $${r.usd.toFixed(4)}${r.unread.length ? `, ${r.unread.length} unread` : ""}`);
  }
  const graded = (qid: string) => facts.get(qid)!.facts.filter((f) => f.graded).map((f) => f.id);
  const result = fixtureVerdict(fixtures, (f) => cellsById.get(f.id) as Record<string, { verdict: "stated" | "partial" | "absent" | "contradicted"; quote: string }>, graded);
  writeFileSync(out, `${JSON.stringify({ schema: "clarity-heldout-fix-fixture-run/v1", reader, model: READERS[reader], at: new Date().toISOString(), result, calls }, null, 1)}\n`);
  console.log(`fixtures ${reader}: ${result.right}/${result.fixtures} right (${(result.rate * 100).toFixed(0)}%), false positives credited ${result.false_positives_credited}/${result.false_positives}, contradictions caught ${result.contradictions_caught}/${result.contradictions_expected}: ${result.passes ? "PASSES" : "FAILS"}`);
}

async function runReader(client: Anthropic, reader: ReaderId, kinds: string, facts: Map<string, FactsQ>) {
  const fx = fixturesResultPath(reader);
  if (!existsSync(fx) || !(JSON.parse(readFileSync(fx, "utf8")) as { result: { passes: boolean } }).result.passes) throw new Error(`reader ${reader} has not passed the fixtures (${fx})`);
  const blinded = (JSON.parse(readFileSync(BLINDED, "utf8")) as { questions: BlindQuestion[] }).questions;
  const done = new Set(loadReadings(reader).map((l) => l.qid));
  const inScope = (q: BlindQuestion) => kinds === "all" || (kinds === "rest" ? q.kind !== "change_of_control" : q.kind === kinds);
  const todo = blinded.filter((q) => inScope(q) && !done.has(q.qid));
  if (reader === "B" && kinds === "rest") {
    const coc = loadReadings("B").filter((l) => kindOf(l.qid) === "change_of_control");
    const s = secondStageFits(coc.map((l) => l.usd), todo.length, roundSpend());
    console.log(`reader B second stage: projected $${s.projected.toFixed(2)} for ${todo.length} questions; room $${s.room.toFixed(2)} (cap $${FIX_CAP_USD} less spend less $1)`);
    if (!s.fits) { console.log("does not fit: reader B reads change of control only (prereg section 7)"); return; }
  }
  console.log(`reader ${reader} (${READERS[reader]}): ${todo.length} questions to read, ${done.size} done; spend so far $${roundSpend().toFixed(4)}`);
  for (const q of todo) {
    const fq = facts.get(q.qid);
    if (!fq) throw new Error(`${q.qid} has no corrected facts`);
    const items = q.items.filter((i): i is { label: string; summary: string } => i.summary !== null);
    if (!items.length) { appendFileSync(readingsPath(reader), `${JSON.stringify({ qid: q.qid, reader, model: READERS[reader], labels: [], facts: [], cells: {}, unread: [], problems: ["no readable summary"], long_quotes: 0, attempts: 0, stop_reasons: [], usd: 0, ms: 0, at: new Date().toISOString() })}\n`); continue; }
    try {
      // Amendment 1: more than SPLIT_PAIRS pairs are read in two calls; the halves' readings are joined.
      const parts = [];
      for (const chunk of chunkItems(items, fq.facts.filter((f) => f.graded).length)) parts.push(await readOne(client, reader, `read-${reader}`, q.qid, fq, chunk));
      const r = {
        labels: parts.flatMap((x) => x.labels), factIds: parts[0].factIds, cells: Object.assign({}, ...parts.map((x) => x.cells)) as Cells, unread: parts.flatMap((x) => x.unread),
        problems: parts.flatMap((x, i) => x.problems.map((m) => (parts.length > 1 ? `call ${i + 1}: ${m}` : m))), longQuotes: sum(parts.map((x) => x.longQuotes)), attempts: sum(parts.map((x) => x.attempts)),
        stops: parts.flatMap((x) => x.stops), usd: sum(parts.map((x) => x.usd)), ms: sum(parts.map((x) => x.ms)),
      };
      const line: ReadingLine = { qid: q.qid, reader, model: READERS[reader], labels: r.labels, facts: r.factIds, cells: r.cells, unread: r.unread, problems: r.problems, long_quotes: r.longQuotes, attempts: r.attempts, stop_reasons: r.stops, usd: r.usd, ms: Math.round(r.ms), at: new Date().toISOString() };
      appendFileSync(readingsPath(reader), `${JSON.stringify(line)}\n`);
      console.log(`${reader} ${q.qid}: $${r.usd.toFixed(4)}${r.unread.length ? `, ${r.unread.length} unread` : ""}${r.problems.length ? `, ${r.problems.length} problems` : ""}; total $${roundSpend().toFixed(4)}`);
    } catch (e) {
      if (e instanceof CapReached) { console.error(`stopped before ${q.qid}: ${e.message}`); process.exitCode = 3; return; }
      throw e;
    }
  }
  console.log(`reader ${reader}: done; spend $${roundSpend().toFixed(4)}`);
}

async function main() {
  const { flags } = parseArgs();
  const reader = String(flags.reader ?? "") as ReaderId;
  if (!(reader in READERS)) throw new Error("--reader A or --reader B");
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
  realismDir();
  const release = holdRound();
  try {
    const client = refusalRetrying(new Anthropic({ apiKey, maxRetries: 0 }));
    const facts = loadFacts();
    if (flags.fixtures) await runFixtures(client, reader, facts);
    else await runReader(client, reader, typeof flags.kinds === "string" ? flags.kinds : "all", facts);
  } finally {
    release();
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
