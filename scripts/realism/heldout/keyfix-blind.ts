/**
 * Blinds the router round's saved summaries of the held-out measured positives afresh for the key v3
 * re-grade (docs/evaluation/heldout-keyfix-prereg.md, section 6.2), with a new seed. No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/keyfix-blind.ts
 *
 * Writes eval/realism/heldout-keyfix/blinded.json (labels S1 to S6 per question, questions shuffled; no
 * arm, draw, route, citation or cost) with the sha256 of every input and of every item's summary, and
 * the seal, $CLARITY_REALISM_DIR/seal.json (mode 0600), outside the repo. Refuses if either exists,
 * if key v3 does not re-derive from its source, or if a saved record repeats.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { realismDir } from "../lib.js";
import { build3, FIX3_DIR } from "./fix3-build.js";
import { KEYFIX_OUT, KEYFIX_VERSION, sha256, uniqueMap } from "./keyfix-lib.js";
import { RUN_FILES, rescoredQids, savedRecords } from "./rescore-blind.js";
import { blind, type BlindQuestion } from "./rescore-lib.js";

export const BLINDED3 = join(KEYFIX_OUT, "blinded.json");
export const seal3Path = () => join(realismDir(), "seal.json");
export type BlindedFile3 = {
  schema: string; version: string; built_at: string;
  run_files_sha256: Record<string, string>; facts_v3_sha256: string; key_v3_sha256: string; seal_sha256: string;
  counts: { questions: number; summaries: number; readable: number; no_answer: number };
  questions: (BlindQuestion & { items: { label: string; summary: string | null; summary_sha256: string | null }[] })[];
};

export const summaryDigest = (s: string | null) => (s === null ? null : sha256(s));

function main() {
  const seal = seal3Path();
  if (existsSync(BLINDED3) || existsSync(seal)) throw new Error(`${existsSync(BLINDED3) ? BLINDED3 : seal} exists: the blinding is done once`);
  const fix = build3();
  if (fix.problems.length) throw new Error(`key v3 has ${fix.problems.length} problems; fix them before blinding`);
  for (const [n, t] of Object.entries(fix.files)) if (readFileSync(join(FIX3_DIR, n), "utf8") !== t) throw new Error(`${n} does not re-derive from fix3/facts.src: commit key v3 first`);
  const recs = savedRecords();
  const qids = rescoredQids();
  uniqueMap(qids.map((q) => [q, true]), "rescored questions");
  const wanted = new Set(qids);
  uniqueMap(recs.filter((r) => wanted.has(r.qid)).map((r) => [`${r.qid}|${r.arm}|${r.draw}`, r]), "saved records (question, arm, draw)");
  const { questions, seal: s } = blind(recs, qids, randomBytes(32).toString("hex"));
  const sealText = `${JSON.stringify({ ...s, schema: "clarity-heldout-keyfix-seal/v1", version: KEYFIX_VERSION }, null, 1)}\n`;
  writeFileSync(seal, sealText, { mode: 0o600, flag: "wx" });
  mkdirSync(KEYFIX_OUT, { recursive: true });
  const qs = questions.map((q) => ({ ...q, items: q.items.map((i) => ({ ...i, summary_sha256: summaryDigest(i.summary) })) }));
  const items = qs.flatMap((q) => q.items);
  const out: BlindedFile3 = {
    schema: "clarity-heldout-keyfix-blinded/v1", version: KEYFIX_VERSION, built_at: new Date().toISOString(),
    run_files_sha256: Object.fromEntries(RUN_FILES.map((f) => [f, sha256(readFileSync(join(REPO_ROOT, f)))])),
    facts_v3_sha256: sha256(fix.files["facts.json"]), key_v3_sha256: sha256(fix.files["key-v3.json"]), seal_sha256: sha256(sealText),
    counts: { questions: qs.length, summaries: items.length, readable: items.filter((i) => i.summary !== null).length, no_answer: items.filter((i) => i.summary === null).length },
    questions: qs,
  };
  writeFileSync(BLINDED3, `${JSON.stringify({ about: "The router round's saved summaries of the held-out set's measured positives, blinded afresh for the key v3 re-grade (docs/evaluation/heldout-keyfix-prereg.md, section 6.2), with a seed drawn at blinding time. The map back to arm and draw is sealed outside the repo until every check of section 9.3 passes.", ...out }, null, 1)}\n`, { flag: "wx" });
  console.log(`blinded ${out.counts.questions} questions, ${out.counts.summaries} summaries (${out.counts.no_answer} with no answer); seal written outside the repo (sha256 ${out.seal_sha256.slice(0, 12)}...)`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
