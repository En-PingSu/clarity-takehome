/**
 * Miss analysis, retrieval probe (no model calls). For every positive real-agreement question:
 * the full BM25 rank of the best labelled section for the fixed plan-style query, for the
 * none check's broader query, and for the question as written; and which query terms the
 * labelled section contains. Prints one row per question and writes
 * eval/realism/miss-analysis/probe.json.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/miss-probe.ts [--only qid,qid] [--queries file.json]
 *
 * --queries names a JSON object {qid: [query, ...]}: extra queries (for example a follow-up
 * search in other words) whose label rank is reported too.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ftsQuery } from "../../src/prototypes/proto-b/clause-search.js";
import { broaderQuery } from "../../src/prototypes/proto-b/terms.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";
import { loadCorpus } from "./retrieval-round-lib.js";

const { flags } = parseArgs();
const only = typeof flags.only === "string" ? new Set(flags.only.split(",")) : null;
const extra: Record<string, string[]> = typeof flags.queries === "string" ? JSON.parse(readFileSync(flags.queries, "utf8")) : {};
const { questions, search, halfOf, world } = await loadCorpus();

async function rankOf(issuer: string, query: string, expected: string[]): Promise<{ rank: number | null; of: number; best: string | null }> {
  const hits = await search.bm25(issuer, query, 1000);
  const i = hits.findIndex((h) => expected.includes(h.section));
  return { rank: i < 0 ? null : i + 1, of: hits.length, best: i < 0 ? null : hits[i].section };
}
/** The fts tokens of a query (prefix terms) and whether each occurs in a text. */
function termsIn(query: string, text: string): { hit: string[]; miss: string[] } {
  const toks = (ftsQuery(query) ?? "").split(" OR ").map((t) => t.replace(/^"|"\*$/g, ""));
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ");
  const has = (t: string) => words.some((w) => w.startsWith(t));
  return { hit: toks.filter(has), miss: toks.filter((t) => !has(t)) };
}

const rows: Record<string, unknown>[] = [];
for (const q of questions) {
  if (!q.expected.length || (only && !only.has(q.qid))) continue;
  const doc = `policy:${q.issuer_id}`;
  const fixed = await rankOf(q.issuer_id, q.query, q.expected);
  const broad = await rankOf(q.issuer_id, broaderQuery(q.query), q.expected);
  const asked = await rankOf(q.issuer_id, q.question, q.expected);
  const labelText = q.expected.map((s) => world.sectionText(doc, s) ?? "").join("\n");
  const best = fixed.best ?? q.expected[0];
  const t = termsIn(q.query, world.sectionText(doc, best) ?? labelText);
  const extras: Record<string, unknown>[] = [];
  for (const x of extra[q.qid] ?? []) extras.push({ query: x, ...(await rankOf(q.issuer_id, x, q.expected)) });
  const row = { qid: q.qid, half: halfOf(q.qid), kind: q.kind, sections: world.policy(doc)!.sections.length, expected: q.expected, fixed, broader: broad, question: asked, label_terms: { section: best, ...t }, extras };
  rows.push(row);
  console.log(`${q.qid.padEnd(28)} ${halfOf(q.qid).padEnd(4)} fixed ${String(fixed.rank ?? "-").padStart(3)}/${fixed.of}  broader ${String(broad.rank ?? "-").padStart(3)}/${broad.of}  question ${String(asked.rank ?? "-").padStart(3)}/${asked.of}  label ${best} matches [${t.hit.join(" ")}] lacks [${t.miss.join(" ")}]${extras.map((e) => `\n    + "${e.query}" -> ${e.rank ?? "-"}/${e.of}`).join("")}`);
}
const out = join(REPO_ROOT, "eval/realism/miss-analysis");
mkdirSync(out, { recursive: true });
if (!only) writeFileSync(join(out, "probe.json"), `${JSON.stringify({ schema: "clarity-miss-probe/v1", rows }, null, 1)}\n`);
