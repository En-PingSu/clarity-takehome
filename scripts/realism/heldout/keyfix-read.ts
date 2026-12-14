/**
 * The key v3 re-grade's readers (docs/evaluation/heldout-keyfix-prereg.md, sections 6.3, 6.4, 8 and 9.1).
 * Each reader grades a question's readable summaries against its graded v3 facts, under the v3 prompt
 * (keyfix-prompt.ts), in one call or two halves (more than 24 pairs). Every call is reserved before it is
 * sent (keyfix-lib.ts paidCallKeyfix). Resumable: a (question, chunk) already read is reused only if its
 * request digest matches the request it would send now.
 *
 *   export CLARITY_REALISM_DIR=<data> CLARITY_ENV_FILE=<anthropic env>
 *   npx tsx scripts/realism/heldout/keyfix-read.ts --init                                   # create the round ledger once
 *   npx tsx scripts/realism/heldout/keyfix-read.ts --fixtures --reader A                    # stage 1
 *   npx tsx scripts/realism/heldout/keyfix-read.ts --reader A --kinds change_of_control     # stage 1
 *   npx tsx scripts/realism/heldout/keyfix-read.ts --reader B --kinds rest                  # stage 2
 *   npx tsx scripts/realism/heldout/keyfix-read.ts --spend                                  # the round ledger's spend
 *
 * Writes eval/realism/heldout-keyfix/fixtures-<reader>.json or readings-<reader>.jsonl.
 */
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { parseArgs } from "../../lib/common.js";
import { apiKeyFromEnvFile } from "../../lib/env-file.js";
import { refusalRetrying } from "../router-round-lib.js";
import { realismDir } from "../lib.js";
import type { Fact } from "./fix-lib.js";
import { BLINDED3, type BlindedFile3 } from "./keyfix-blind.js";
import { CapReached, KEYFIX_OUT, initLedger, ledgerPath, paidCallKeyfix, readLedger, requestDigest, sha256, uniqueMap, type Stage } from "./keyfix-lib.js";
import { READER_SYSTEM_V3 } from "./keyfix-prompt.js";
import { READERS, READ_MAX_TOKENS, VERDICT_TOOL, chunkItems, fixtureVerdict, mergeAttempts, parseVerdicts, readerMessage, seededShuffle, verdictsFromContent, type Cell, type Cells, type Fixture, type ReaderId } from "./rescore-lib.js";

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
export type FactsQ3 = { qid: string; verdict: string; parties: { label: string; name: string }[]; facts: Fact[] };
export const FACTS3 = join(REPO_ROOT, "eval/realism/heldout/fix3/facts.json");
export const FIXTURES3 = join(KEYFIX_OUT, "fixtures.json");
export const readings3Path = (r: ReaderId) => join(KEYFIX_OUT, `readings-${r}.jsonl`);
export const fixtures3ResultPath = (r: ReaderId) => join(KEYFIX_OUT, `fixtures-${r}.json`);

export function loadFacts3(file = FACTS3): Map<string, FactsQ3> {
  return uniqueMap((JSON.parse(readFileSync(file, "utf8")) as { questions: FactsQ3[] }).questions.map((q) => [q.qid, q]), "facts v3 questions");
}
export const gradedIds = (fq: FactsQ3) => fq.facts.filter((f) => f.graded).map((f) => f.id);

/** One call's request: the v3 prompt as a cached system block, the verdict tool, tool_choice auto. */
export function readerParams(reader: ReaderId, text: string): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: READERS[reader], max_tokens: READ_MAX_TOKENS,
    system: [{ type: "text", text: READER_SYSTEM_V3, cache_control: { type: "ephemeral" } }],
    tools: [VERDICT_TOOL as unknown as Anthropic.Tool], tool_choice: { type: "auto" },
    messages: [{ role: "user", content: text }],
  };
}

export type ReadingLine3 = {
  qid: string; chunk: number; chunks: number; reader: ReaderId; model: string; labels: string[]; facts: string[]; request_sha256: string | null;
  cells: Cells; unread: [string, string][]; problems: string[]; long_quotes: number; attempts: number; stop_reasons: string[]; response_ids: string[]; refs: string[]; usd: number; ms: number; at: string;
};

/** A reader's lines, refusing a repeated (question, chunk). */
export function loadReadings3(r: ReaderId, file = readings3Path(r)): Map<string, ReadingLine3> {
  if (!existsSync(file)) return new Map();
  const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l, i) => { try { return JSON.parse(l) as ReadingLine3; } catch { throw new Error(`${file} line ${i + 1} is not JSON`); } });
  for (const l of lines) if (l.reader !== r) throw new Error(`${file}: a line of reader ${l.reader}`);
  return uniqueMap(lines.map((l) => [`${l.qid}#${l.chunk}`, l]), `${file} (question, chunk)`);
}

/** A question's chunks joined: refuses a missing chunk, or chunks that disagree on the facts or their count. */
export function joinChunks(qid: string, lines: ReadingLine3[]): { qid: string; labels: string[]; facts: string[]; cells: Cells; unread: [string, string][]; long_quotes: number; usd: number } {
  if (!lines.length) throw new Error(`${qid}: not read`);
  const n = lines[0].chunks;
  const idx = lines.map((l) => l.chunk).sort((a, b) => a - b);
  if (lines.some((l) => l.chunks !== n) || idx.join() !== [...Array(n).keys()].join()) throw new Error(`${qid}: chunks ${idx.join(",")} of ${n}`);
  if (lines.some((l) => l.facts.join("|") !== lines[0].facts.join("|"))) throw new Error(`${qid}: its chunks were read against different facts`);
  const labels = lines.flatMap((l) => l.labels);
  uniqueMap(labels.map((l) => [l, true]), `${qid} labels`);
  return { qid, labels, facts: lines[0].facts, cells: Object.assign({}, ...lines.map((l) => l.cells)) as Cells, unread: lines.flatMap((l) => l.unread), long_quotes: sum(lines.map((l) => l.long_quotes)), usd: sum(lines.map((l) => l.usd)) };
}

/** Every planned (question, chunk) of the blinded file for these facts: its items and its request. */
export function plan(blinded: BlindedFile3["questions"], facts: Map<string, FactsQ3>, reader: ReaderId) {
  return blinded.flatMap((q) => {
    const fq = facts.get(q.qid);
    if (!fq) throw new Error(`${q.qid} has no v3 facts`);
    const items = q.items.filter((i): i is typeof i & { summary: string } => i.summary !== null).map((i) => ({ label: i.label, summary: i.summary }));
    const graded = fq.facts.filter((f) => f.graded);
    if (!items.length) return [{ qid: q.qid, kind: q.kind, chunk: 0, chunks: 1, items, params: null as Anthropic.MessageCreateParamsNonStreaming | null, digest: null as string | null, fq }];
    const chunks = chunkItems(items, graded.length);
    return chunks.map((c, i) => {
      const params = readerParams(reader, readerMessage(q.qid, fq.parties, graded, c));
      return { qid: q.qid, kind: q.kind, chunk: i, chunks: chunks.length, items: c, params, digest: requestDigest(params), fq };
    });
  });
}

/** One chunk read by one reader: up to two calls (a reply missing pairs or stopped at max_tokens is asked once more). */
async function readChunk(client: Anthropic, reader: ReaderId, step: string, stage: Stage, qid: string, fq: FactsQ3, items: { label: string; summary: string }[], params: Anthropic.MessageCreateParamsNonStreaming) {
  const labels = items.map((i) => i.label), factIds = gradedIds(fq);
  const inputChars = READER_SYSTEM_V3.length + JSON.stringify(VERDICT_TOOL).length + JSON.stringify(params.messages).length;
  const attempts: Cells[] = [], problems: string[] = [], stops: string[] = [], ids: string[] = [], refs: string[] = [];
  let usd = 0, ms = 0, longQuotes = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await paidCallKeyfix(client, params, { step, stage, reader, qid, attempt }, inputChars);
    usd += r.usd; ms += r.ms; stops.push(String(r.msg.stop_reason)); ids.push(r.msg.id); refs.push(r.ref);
    const got = verdictsFromContent(r.msg.content as { type: string; name?: string; input?: unknown; text?: string }[]);
    const p = parseVerdicts(got.input, labels, factIds);
    attempts.push(p.cells); longQuotes += p.longQuotes;
    problems.push(...p.problems.map((x) => `attempt ${attempt}: ${x}`));
    if (got.via !== "tool") problems.push(`attempt ${attempt}: no record_verdicts call (${got.via === "text" ? "verdicts read from the text" : "no verdicts"})`);
    if (p.missing.length === 0 && got.via !== "none" && r.msg.stop_reason !== "max_tokens") break;
    if (attempt === 1) problems.push(`attempt 1: ${p.missing.length} pairs missing, stop ${r.msg.stop_reason}; asked again`);
  }
  const { cells, unread } = mergeAttempts(labels, factIds, attempts);
  return { labels, factIds, cells, unread, problems, longQuotes, attempts: attempts.length, stops, ids, refs, usd, ms };
}

/** The v3 fixture pass rule (prereg 6.4): key v2's three rules, and at least 14 of the 16 S1-S8 pair fixtures right. */
export function fixtureVerdict3(fixtures: (Fixture & { pair?: string })[], cellsOf: (f: Fixture) => Record<string, Cell>, gradedOf: (qid: string) => string[]) {
  const base = fixtureVerdict(fixtures, cellsOf, gradedOf);
  const pairs = base.per.filter((p) => fixtures.find((f) => f.id === p.id)?.pair);
  const pairRight = pairs.filter((p) => p.right).length;
  return { ...base, pair_fixtures: pairs.length, pair_right: pairRight, passes: base.passes && pairs.length === 16 && pairRight >= 14 };
}

async function runFixtures(client: Anthropic, reader: ReaderId, facts: Map<string, FactsQ3>) {
  const out = fixtures3ResultPath(reader);
  if (existsSync(out)) throw new Error(`${out} exists: the fixtures are read once per reader (an amendment adds a new set)`);
  const fixtures = (JSON.parse(readFileSync(FIXTURES3, "utf8")) as { fixtures: (Fixture & { pair?: string })[] }).fixtures;
  uniqueMap(fixtures.map((f) => [f.id, f]), "fixtures");
  const byQ = new Map<string, Fixture[]>();
  for (const f of fixtures) byQ.set(f.qid, [...(byQ.get(f.qid) ?? []), f]);
  const calls: unknown[] = [];
  const cellsById = new Map<string, Record<string, Cell>>();
  for (const [qid, fs] of byQ) {
    const fq = facts.get(qid);
    if (!fq) throw new Error(`fixture question ${qid} has no v3 facts`);
    for (const f of fs) for (const g of f.contradicts ?? []) if (!gradedIds(fq).includes(g)) throw new Error(`fixture ${f.id}: ${g} is not a graded v3 fact of ${qid}`);
    const order = seededShuffle(fs, "heldout-keyfix-fixtures-v1", qid, (f) => f.id);
    const items = order.map((f, i) => ({ label: `S${i + 1}`, summary: f.summary, id: f.id }));
    const graded = fq.facts.filter((f) => f.graded);
    for (const [ci, chunk] of chunkItems(items, graded.length).entries()) {
      const params = readerParams(reader, readerMessage(qid, fq.parties, graded, chunk));
      const r = await readChunk(client, reader, "fixtures", 1, qid, fq, chunk, params);
      for (const it of chunk) cellsById.set(it.id, r.cells[it.label]);
      calls.push({ qid, chunk: ci, request_sha256: requestDigest(params), labels: Object.fromEntries(chunk.map((i) => [i.label, i.id])), cells: r.cells, unread: r.unread, problems: r.problems, long_quotes: r.longQuotes, attempts: r.attempts, stop_reasons: r.stops, response_ids: r.ids, refs: r.refs, usd: r.usd });
      console.log(`fixtures ${reader} ${qid}#${ci}: ${chunk.length} answers, $${r.usd.toFixed(4)}${r.unread.length ? `, ${r.unread.length} unread` : ""}`);
    }
  }
  const result = fixtureVerdict3(fixtures, (f) => cellsById.get(f.id)!, (qid) => gradedIds(facts.get(qid)!));
  writeFileSync(out, `${JSON.stringify({ schema: "clarity-heldout-keyfix-fixture-run/v1", reader, model: READERS[reader], at: new Date().toISOString(), fixtures_sha256: sha256(readFileSync(FIXTURES3)), result, calls }, null, 1)}\n`);
  console.log(`fixtures ${reader}: ${result.right}/${result.fixtures} right (${(result.rate * 100).toFixed(0)}%), false positives credited ${result.false_positives_credited}/${result.false_positives}, contradictions caught ${result.contradictions_caught}/${result.contradictions_expected}, pairs ${result.pair_right}/${result.pair_fixtures}: ${result.passes ? "PASSES" : "FAILS"}`);
}

async function runReader(client: Anthropic, reader: ReaderId, kinds: string, facts: Map<string, FactsQ3>) {
  const fx = fixtures3ResultPath(reader);
  if (!existsSync(fx) || !(JSON.parse(readFileSync(fx, "utf8")) as { result: { passes: boolean } }).result.passes) throw new Error(`reader ${reader} has not passed the fixtures (${fx})`);
  if (kinds !== "change_of_control" && kinds !== "rest") throw new Error("--kinds change_of_control (stage 1) or --kinds rest (stage 2)");
  const stage: Stage = kinds === "change_of_control" ? 1 : 2;
  const blinded = (JSON.parse(readFileSync(BLINDED3, "utf8")) as BlindedFile3).questions;
  uniqueMap(blinded.map((q) => [q.qid, q]), "blinded questions");
  const done = loadReadings3(reader);
  const inScope = (k: string) => (kinds === "rest" ? k !== "change_of_control" : k === kinds);
  const todo = plan(blinded, facts, reader).filter((p) => inScope(p.kind));
  for (const p of todo) {
    const have = done.get(`${p.qid}#${p.chunk}`);
    if (have && have.request_sha256 !== p.digest) throw new Error(`${p.qid}#${p.chunk}: the stored reading's request digest differs from the request this run would send: the inputs changed after it was read`);
  }
  const left = todo.filter((p) => !done.has(`${p.qid}#${p.chunk}`));
  console.log(`reader ${reader} (${READERS[reader]}), stage ${stage}: ${left.length} calls to make, ${todo.length - left.length} done; round spend so far $${readLedger().spend.toFixed(4)}`);
  for (const p of left) {
    const base = { qid: p.qid, chunk: p.chunk, chunks: p.chunks, reader, model: READERS[reader], facts: gradedIds(p.fq), request_sha256: p.digest };
    if (!p.params) {
      appendFileSync(readings3Path(reader), `${JSON.stringify({ ...base, labels: [], cells: {}, unread: [], problems: ["no readable summary"], long_quotes: 0, attempts: 0, stop_reasons: [], response_ids: [], refs: [], usd: 0, ms: 0, at: new Date().toISOString() })}\n`);
      continue;
    }
    try {
      const r = await readChunk(client, reader, `read-${reader}`, stage, p.qid, p.fq, p.items, p.params);
      const line: ReadingLine3 = { ...base, labels: r.labels, cells: r.cells, unread: r.unread, problems: r.problems, long_quotes: r.longQuotes, attempts: r.attempts, stop_reasons: r.stops, response_ids: r.ids, refs: r.refs, usd: r.usd, ms: Math.round(r.ms), at: new Date().toISOString() };
      appendFileSync(readings3Path(reader), `${JSON.stringify(line)}\n`);
      console.log(`${reader} ${p.qid}#${p.chunk}: $${r.usd.toFixed(4)}${r.unread.length ? `, ${r.unread.length} unread` : ""}${r.problems.length ? `, ${r.problems.length} problems` : ""}; round $${readLedger().spend.toFixed(4)}`);
    } catch (e) {
      if (e instanceof CapReached) { console.error(`stopped before ${p.qid}#${p.chunk}: ${e.message}`); process.exitCode = 3; return; }
      throw e;
    }
  }
  console.log(`reader ${reader}: stage ${stage} done; round spend $${readLedger().spend.toFixed(4)}`);
}

/** One invocation per reader at a time ($CLARITY_REALISM_DIR/keyfix-read-<reader>.lock). */
function holdReader(reader: string): () => void {
  const p = join(realismDir(), `keyfix-read-${reader}.lock`);
  let fd: number;
  try { fd = openSync(p, "wx"); } catch { throw new Error(`${p} exists: another invocation is reading for ${reader}. If none is running, remove the file and start again.`); }
  writeSync(fd, `${process.pid}\n`);
  closeSync(fd);
  let held = true;
  const release = () => { if (!held) return; held = false; try { unlinkSync(p); } catch { /* gone */ } };
  process.once("exit", release);
  return release;
}

async function main() {
  const { flags } = parseArgs();
  realismDir();
  if (flags.init) { initLedger(); console.log(`initialized ${ledgerPath()}`); return; }
  if (flags.spend) { const l = readLedger(); console.log(JSON.stringify({ spend_usd: Math.round(l.spend * 1e6) / 1e6, open: l.open, settled: l.settled })); return; }
  const reader = String(flags.reader ?? "") as ReaderId;
  if (!(reader in READERS)) throw new Error("--reader A or --reader B");
  readLedger();
  const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
  if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
  const release = holdReader(reader);
  try {
    const client = refusalRetrying(new Anthropic({ apiKey, maxRetries: 0 }));
    const facts = loadFacts3();
    if (flags.fixtures) await runFixtures(client, reader, facts);
    else await runReader(client, reader, typeof flags.kinds === "string" ? flags.kinds : "", facts);
  } finally {
    release();
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
