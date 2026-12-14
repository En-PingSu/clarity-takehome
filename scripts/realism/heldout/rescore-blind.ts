/**
 * Blinds the router round's saved summaries of the held-out set's measured positives for the rescore
 * (docs/evaluation/heldout-fix-prereg.md, section 4.2). No model call.
 *
 *   CLARITY_REALISM_DIR=<data> npx tsx scripts/realism/heldout/rescore-blind.ts
 *
 * Writes eval/realism/heldout-fix/blinded.json (summaries relabelled S1 to S6 per question, questions
 * shuffled; no arm, draw, route, citation or cost) and the seal, $CLARITY_REALISM_DIR/heldout-fix-seal.json,
 * outside the repo. Refuses if either exists, or if the corrected facts do not re-derive.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { realismDir } from "../lib.js";
import { build } from "./fix-build.js";
import { loadKey } from "./corpus.js";
import { blind, sha256, RESCORE_VERSION, type SavedRec } from "./rescore-lib.js";

export const OUT = join(REPO_ROOT, "eval/realism/heldout-fix");
export const BLINDED = join(OUT, "blinded.json");
export const sealPath = () => join(realismDir(), "heldout-fix-seal.json");
export const RUN_FILES = ["eval/realism/router-round/cite-main.json", "eval/realism/router-round/cite-main-s2.json"];

/** The saved records of both stages. */
export function savedRecords(): SavedRec[] {
  return RUN_FILES.flatMap((f) => (JSON.parse(readFileSync(join(REPO_ROOT, f), "utf8")) as { results: SavedRec[] }).results);
}

/** The questions rescored: the frozen key's measured positives (splits A and B). */
export const rescoredQids = () => loadKey().filter((k) => k.grade === "positive" && k.half !== "smoke").map((k) => k.qid);

function main() {
  const seal = sealPath();
  if (existsSync(BLINDED) || existsSync(seal)) throw new Error(`${existsSync(BLINDED) ? BLINDED : seal} exists: the blinding is done once`);
  const fix = build();
  if (fix.problems.length) throw new Error(`the corrected facts have ${fix.problems.length} problems; fix them before blinding`);
  for (const [n, t] of Object.entries(fix.files)) if (readFileSync(join(REPO_ROOT, "eval/realism/heldout/fix", n), "utf8") !== t) throw new Error(`${n} does not re-derive from facts.src: commit the frozen facts first`);
  const recs = savedRecords();
  const qids = rescoredQids();
  const { questions, seal: s } = blind(recs, qids, randomBytes(32).toString("hex"));
  const sealText = `${JSON.stringify(s, null, 1)}\n`;
  writeFileSync(seal, sealText, { mode: 0o600, flag: "wx" });
  mkdirSync(OUT, { recursive: true });
  const items = questions.flatMap((q) => q.items);
  const out = {
    schema: "clarity-heldout-fix-blinded/v1", version: RESCORE_VERSION, built_at: new Date().toISOString(),
    about: "The router round's saved summaries of the held-out set's measured positives, blinded for the rescore (docs/evaluation/heldout-fix-prereg.md, section 4.2). Labels S1 to S6 and the question order come from a seed drawn at blinding time; the map back to arm and draw is sealed outside the repo until unblinding. A null summary is a record with no answer: it is not read and its facts count as not stated.",
    facts_sha256: sha256(fix.files["facts.json"]), key_v2_sha256: sha256(fix.files["key-v2.json"]), seal_sha256: sha256(sealText),
    run_files: RUN_FILES,
    counts: { questions: questions.length, summaries: items.length, readable: items.filter((i) => i.summary !== null).length, no_answer: items.filter((i) => i.summary === null).length },
    questions,
  };
  writeFileSync(BLINDED, `${JSON.stringify(out, null, 1)}\n`, { flag: "wx" });
  console.log(`blinded ${out.counts.questions} questions, ${out.counts.summaries} summaries (${out.counts.no_answer} with no answer); seal written outside the repo (sha256 ${out.seal_sha256.slice(0, 12)}...)`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
