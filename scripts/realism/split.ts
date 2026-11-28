/**
 * Split the 63 real-agreement questions into a tune half and a test half, once, before
 * any change to B (docs/evaluation/realism.md, iteration 7).
 *
 *   npx tsx scripts/realism/split.ts            # writes eval/realism/real-rules-split.json
 *   npx tsx scripts/realism/split.ts --check    # exits 1 if the committed split differs
 *
 * The unit is the agreement, not the question: tuning the segmenter or the search on one
 * question of an agreement would otherwise leak into another question of the same agreement
 * in the test half. Agreements are stratified by source (CUAD, EDGAR) and by the set of
 * question kinds they carry (with negatives apart), shuffled with a fixed seed inside each
 * stratum, and dealt alternately to tune and test, with the alternation carried across
 * strata so the halves come out about even. Nothing here reads B's answers or results.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR, rng, seedOf } from "./lib.js";

export const SPLIT_SEED = "real-rules-split-v1";
export const SPLIT_FILE = join(REALISM_REPO_DIR, "real-rules-split.json");

interface Q { qid: string; issuer_id: string; source: string; kind: string; expected: string[] }

export function makeSplit(questions: Q[], seed = SPLIT_SEED) {
  const byIssuer = new Map<string, Q[]>();
  for (const q of questions) byIssuer.set(q.issuer_id, [...(byIssuer.get(q.issuer_id) ?? []), q]);
  const stratum = (qs: Q[]) => `${qs[0].source}:${[...new Set(qs.map((q) => `${q.kind}${q.expected.length ? "" : "-none"}`))].sort().join("+")}`;
  const strata = new Map<string, string[]>();
  for (const [issuer, qs] of byIssuer) strata.set(stratum(qs), [...(strata.get(stratum(qs)) ?? []), issuer]);
  const next = rng(seedOf(seed));
  const tune: string[] = [];
  const test: string[] = [];
  let turn = 0;
  for (const key of [...strata.keys()].sort()) {
    // Fisher-Yates over the sorted ids, so the result depends only on the seed and the question set.
    const ids = [...strata.get(key)!].sort();
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    for (const id of ids) (turn++ % 2 === 0 ? tune : test).push(id);
  }
  const qids = (issuers: string[]) => questions.filter((q) => issuers.includes(q.issuer_id)).map((q) => q.qid).sort();
  return {
    schema: "clarity-realism-real-rules-split/v1",
    seed,
    method: "by agreement; strata = source x set of question kinds (negatives apart); seeded Fisher-Yates per stratum; dealt alternately, alternation carried across strata",
    strata: Object.fromEntries([...strata.entries()].sort().map(([k, v]) => [k, [...v].sort()])),
    tune: { issuers: [...tune].sort(), questions: qids(tune) },
    test: { issuers: [...test].sort(), questions: qids(test) },
  };
}

export type Split = ReturnType<typeof makeSplit>;
export const loadSplit = (): Split => JSON.parse(readFileSync(SPLIT_FILE, "utf8"));

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags } = parseArgs();
  const questions = (JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-questions.json"), "utf8")) as { questions: Q[] }).questions;
  const text = `${JSON.stringify(makeSplit(questions), null, 2)}\n`;
  if (flags.check) {
    if (readFileSync(SPLIT_FILE, "utf8") !== text) { console.error("real-rules-split.json differs from what the seed produces"); process.exit(1); }
    console.log("real-rules split matches its seed");
  } else {
    writeFileSync(SPLIT_FILE, text);
    const s = JSON.parse(text) as Split;
    console.log(`tune: ${s.tune.issuers.length} agreements, ${s.tune.questions.length} questions; test: ${s.test.issuers.length} agreements, ${s.test.questions.length} questions`);
  }
}
