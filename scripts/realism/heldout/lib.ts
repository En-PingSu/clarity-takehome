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

// ---- check-mode helpers (held-out review: a replay must fail on incomplete input) ----------------

/** Parses a sha256 manifest ("<hash>  <name>" per line). A repeated name or a malformed line is a problem, never a silent overwrite. */
export function parseManifest(text: string): { entries: Map<string, string>; problems: string[] } {
  const entries = new Map<string, string>();
  const problems: string[] = [];
  text.split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(l.trim());
    if (!m) return void problems.push(`manifest line ${i + 1} is not "<sha256>  <name>"`);
    if (entries.has(m[2])) problems.push(`manifest names ${m[2]} twice`);
    entries.set(m[2], m[1]);
  });
  return { entries, problems };
}

/**
 * Check mode's comparison of rebuilt files against the frozen manifest: every rebuilt file must have an
 * entry, and its sha256 must match. A rebuilt file the manifest does not name is a problem, not a pass.
 */
export function manifestProblems(frozen: Map<string, string>, rebuilt: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [name, hash] of rebuilt) {
    const want = frozen.get(name);
    if (!want) out.push(`${name}: FROZEN.sha256 has no entry for this rebuilt file`);
    else if (want !== hash) out.push(`${name}: rebuilt sha256 differs from FROZEN.sha256`);
  }
  return out;
}

/**
 * Problems with a drawn selection against the committed set: more than one draw from one template family, a
 * family in two splits, a committed agreement's title drawn again, or a committed filer's company drawn again.
 * `committed` is real-rules-questions.json's issuers (name is the CUAD title or the EDGAR company name).
 */
export function selectionProblems(
  drawn: { issuer_id: string; title: string; family: string; split: string }[],
  committed: { name: string; source: string }[],
): string[] {
  const out: string[] = [];
  const byFamily = new Map<string, { issuer_id: string; split: string }[]>();
  for (const a of drawn) byFamily.set(a.family, [...(byFamily.get(a.family) ?? []), a]);
  for (const [f, as] of byFamily) {
    if (as.length > 1) out.push(`family ${f} is drawn ${as.length} times (${as.map((a) => a.issuer_id).join(", ")})`);
    if (new Set(as.map((a) => a.split)).size > 1) out.push(`family ${f} spans splits ${[...new Set(as.map((a) => a.split))].join(", ")}`);
  }
  const titles = new Set(committed.filter((c) => c.source === "cuad").map((c) => c.name));
  const companies = new Set(committed.map((c) => (c.source === "edgar" ? edgarCompanyKey(c.name) : companyKey(c.name))));
  for (const a of drawn) {
    if (titles.has(a.title)) out.push(`${a.issuer_id} is a committed agreement (${a.title})`);
    else if (companies.has(companyKey(a.title))) out.push(`${a.issuer_id} has a committed agreement's filer (${companyKey(a.title)})`);
  }
  return out;
}
