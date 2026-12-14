/**
 * The held-out corpus as the citation scripts read it (docs/evaluation/router-round-prereg.md, section 4):
 * $CLARITY_REALISM_DIR/heldout/{policies,questions}.json, checked against eval/realism/heldout/FROZEN.sha256
 * on every load, with each question's labelled sections taken from the settled key (key.json): a positive's
 * accepted sections, and none for a "none" or disputed row. Only the records' own on-label counts read those
 * sections; grading goes through settled-key-lib.ts against key.json.
 *
 * retrieval-round-lib.ts's loadCorpus reads this when passed "heldout" (router-round-cite.ts, CLARITY_REALISM_CORPUS=heldout).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { IssuerPolicy } from "../../../src/world/types.js";
import type { Question } from "../build-real-rules.js";
import type { SettledRow } from "../settled-key-lib.js";
import { realismDir } from "../lib.js";
import { HELDOUT_REPO_DIR } from "./lib.js";

export type HeldoutRow = SettledRow & { stratum: string; yes_reading?: string[] };
export type HeldoutQuestion = Question & { split: string; stratum: string };

/** The frozen sha256 of each corpus file outside the repo ("external/<name>" in FROZEN.sha256). */
export function frozenExternal(file = join(HELDOUT_REPO_DIR, "FROZEN.sha256")): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of readFileSync(file, "utf8").split("\n")) {
    const m = /^([0-9a-f]{64})\s+external\/(\S+)$/.exec(l.trim());
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

/** Reads one corpus file and refuses unless its sha256 is the frozen one. */
function readFrozen(dir: string, name: string, frozen: Map<string, string>): string {
  const p = join(dir, name);
  if (!existsSync(p)) throw new Error(`held-out corpus file ${p} is missing`);
  const want = frozen.get(name);
  if (!want) throw new Error(`FROZEN.sha256 has no external/${name}`);
  const buf = readFileSync(p);
  const got = createHash("sha256").update(buf).digest("hex");
  if (got !== want) throw new Error(`held-out corpus file ${p} has sha256 ${got}, not the frozen ${want}`);
  return buf.toString("utf8");
}

export function loadKey(): HeldoutRow[] {
  return (JSON.parse(readFileSync(join(HELDOUT_REPO_DIR, "key.json"), "utf8")) as { questions: HeldoutRow[] }).questions;
}

/** The held-out policies and questions, hash-checked, with each question's half (smoke, A or B). */
export function loadHeldoutCorpus(dir = join(realismDir(), "heldout")): { policies: IssuerPolicy[]; questions: HeldoutQuestion[]; halfOf: (qid: string) => string } {
  const frozen = frozenExternal();
  const policies = JSON.parse(readFrozen(dir, "policies.json", frozen)) as IssuerPolicy[];
  readFrozen(dir, "issuers.json", frozen);
  const raw = JSON.parse(readFrozen(dir, "questions.json", frozen)) as { qid: string; issuer_id: string; source: "cuad"; kind: Question["kind"]; split: string; stratum: string; question: string; query: string }[];
  const key = new Map(loadKey().map((r) => [r.qid, r]));
  const questions: HeldoutQuestion[] = raw.map((q) => {
    const row = key.get(q.qid);
    if (!row) throw new Error(`${q.qid} has no row in key.json`);
    if (row.half !== q.split) throw new Error(`${q.qid}: key half ${row.half} differs from the corpus split ${q.split}`);
    return { qid: q.qid, issuer_id: q.issuer_id, source: q.source, kind: q.kind, question: q.question, query: q.query, expected: row.grade === "positive" ? [...row.accepted] : [], labelled_by: "held-out readers (settled)" as unknown as Question["labelled_by"], label_note: `held-out settled key (${row.grade})`, excerpts: [], split: q.split, stratum: q.stratum };
  });
  const half = new Map(questions.map((q) => [q.qid, q.split]));
  return { policies, questions, halfOf: (qid: string) => half.get(qid) ?? "none" };
}
