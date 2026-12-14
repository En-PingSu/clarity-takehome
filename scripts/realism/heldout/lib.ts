/**
 * Shared pieces of the held-out real-agreement set (docs/evaluation/heldout-set.md): the reworded
 * question templates, the seeds, the paths and the small text helpers used by select.ts, build.ts,
 * label.ts and settle.ts.
 *
 * The set is built from CUAD v1 contracts that the first 63 questions never used. Its agreement text
 * lives outside the repo (CLARITY_REALISM_DIR/heldout/); the repo keeps the selection, the questions,
 * both readings, the settled key, the rubric and the sha256 of every frozen file.
 *
 * Nothing here, and nothing in this folder, runs an agent or a retriever on the set: the set stays
 * unseen until the router round's pre-registration is committed.
 */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { REALISM_REPO_DIR, realismDir } from "../lib.js";

export const HELDOUT_REPO_DIR = join(REALISM_REPO_DIR, "heldout");
export const HELDOUT_SEED = "heldout-v1";

/** CUAD v1 (CC BY 4.0). Defaults to the realism download layout; CUAD_JSON overrides it. */
export function cuadJsonPath(): string {
  const p = process.env.CUAD_JSON ?? join(realismDir(), "downloads/cuad/extracted/CUAD_v1/CUAD_v1.json");
  if (!existsSync(p)) throw new Error(`CUAD v1 JSON not found at ${p}; set CUAD_JSON`);
  return p;
}

export type CuadContract = { title: string; paragraphs: { context: string; qas: { id: string; answers: { text: string; answer_start: number }[] }[] }[] };
export const loadCuad = (): CuadContract[] => (JSON.parse(readFileSync(cuadJsonPath(), "utf8")) as { data: CuadContract[] }).data;
export const cuadAnswers = (c: CuadContract) => new Map(c.paragraphs[0].qas.map((q) => [q.id.split("__").at(-1)!, q.answers]));

/** The same citation the committed set uses (build-real-rules.ts, which runs its build on import, so it is restated here). */
export const CUAD_CITATION = "The Atticus Project, Contract Understanding Atticus Dataset (CUAD) v1, 2021, https://zenodo.org/records/4595826 (doi:10.5281/zenodo.4595826), CC BY 4.0. Hendrycks, Burns, Chen and Ball, \"CUAD: An Expert-Annotated NLP Dataset for Legal Contract Review\", NeurIPS 2021, arXiv:2103.06268.";

export const CUAD_CATEGORY = { rofr: "Rofr/Rofo/Rofn", assignment: "Anti-Assignment", change_of_control: "Change Of Control" } as const;

/**
 * The reworded templates of the question audit (data/clarity-question-audit/report.md, section 7), used
 * verbatim. The queries are the committed set's queries per kind (build-real-rules.ts), unchanged: they
 * belong to the systems under test, not to the set.
 */
export const HELDOUT_QUESTIONS = {
  rofr: {
    question:
      "Does any party have a right of first refusal, first offer or first negotiation — a right to be offered, or to match, an interest that another party proposes to sell, transfer or issue — and within what period after notice must it exercise it? Give each holder's period if there are several. Options that a party may exercise at its own election (puts, calls, purchase options on termination) are not included.",
    query: "right of first refusal first offer first negotiation transfer offer purchase same terms notice exercise days",
  },
  assignment: {
    question: "Can each party assign or transfer this agreement, or its interest in it, without the other party's consent? Answer for each party.",
    query: "assign assignment transfer consent prior written approval",
  },
  change_of_control: {
    question:
      "If a party itself undergoes a change of control — a merger, a sale of all or substantially all of its assets, or a transfer of control of its own shares — what does the agreement require or allow: the other party's consent or notice, a right to terminate, a purchase right, or treatment as a transfer? (Shares a party holds in another company are not covered.)",
    query: "change of control merger acquisition sale substantially all assets stock control",
  },
} as const;
export type HKind = keyof typeof HELDOUT_QUESTIONS;
export const KINDS = Object.keys(HELDOUT_QUESTIONS) as HKind[];

/** The filer's key from a CUAD title ("GLUMOBILEINC_03_27_2019-EX-..." -> "GLUMOBILE"): letters before the date, legal suffixes dropped. */
export function companyKey(name: string): string {
  const head = name.split(/[_]/)[0].toUpperCase().replace(/[^A-Z0-9]/g, "");
  return head.replace(/(INCORPORATED|INC|CORPORATION|CORP|COMPANY|CO|LTD|LLC|LP|PLC|HOLDINGS?|GROUP|SA|NV|AG)+$/g, "") || head;
}
/** The same key from an EDGAR company name ("Kiromic Biopharma, Inc." -> "KIROMICBIOPHARMA"). */
export const edgarCompanyKey = (name: string) => companyKey(name.replace(/[ ,.]/g, ""));

const WORD = /[a-z0-9]+/g;
/** 8-word shingles of a text, hashed to 32-bit numbers (lower case, punctuation dropped). */
export function shingles(text: string, k = 8): Set<number> {
  const w = text.toLowerCase().match(WORD) ?? [];
  const out = new Set<number>();
  for (let i = 0; i + k <= w.length; i++) {
    let h = 2166136261;
    for (let j = i; j < i + k; j++) {
      for (const ch of w[j]) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      h = Math.imul(h ^ 32, 16777619);
    }
    out.add(h >>> 0);
  }
  return out;
}

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** Fisher-Yates over a sorted copy with a seeded PRNG, so the order depends only on the seed and the items. */
export function seededShuffle<T>(items: T[], next: () => number, key: (t: T) => string): T[] {
  const a = [...items].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
