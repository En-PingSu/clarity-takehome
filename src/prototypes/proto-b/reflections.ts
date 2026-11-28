/**
 * Policy reflections for the MeMo experiment (docs/evaluation/memo-experiment.md).
 *
 * MeMo (Memory as a Model, arXiv 2605.15156) distills a corpus into "reflections":
 * self-contained question-and-answer pairs built in five steps (fact extraction,
 * consolidation, verification and rewriting, entity surfacing, cross-document
 * synthesis), then trains a small memory model on them. We borrow the reflections
 * and not the training: scripts/memo/build-reflections.ts runs the five steps once
 * over the issuer policies and writes data/reflections/<version>/reflections.json,
 * and B-reflections searches those pairs with FTS5 instead of the raw clauses.
 *
 * Every reflection names the clauses it came from, so a finding still cites the real
 * clause text. This file holds the code checks that every reflection must pass
 * (sources exist, the answer is supported by its source clauses, the question can be
 * read alone) and the FTS5 search over the pairs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../../obs/db.js";
import type { IssuerPolicy } from "../../world/types.js";
import type { World } from "../../world/world.js";
import { REPO_ROOT } from "../../world/load-node.js";
import { ftsQuery, type ClauseHit } from "./clause-search.js";

export type ReflectionStep = "direct" | "indirect" | "merged" | "entity" | "cross";

export interface Reflection {
  reflection_id: string;
  issuer_id: string;
  doc_id: string;
  step: ReflectionStep;
  question: string;
  answer: string;
  /** Section numbers of the issuer's policy the answer rests on ("3.2"). */
  sources: string[];
}

export interface ReflectionFile {
  schema: "clarity-policy-reflections/v1";
  version: string;
  data_version: string;
  generator_model: string;
  built_at: string;
  prompt_sha256: string;
  cost_usd: number;
  counts: Record<string, unknown>;
  reflections: Reflection[];
}

export const REFLECTIONS_VERSION = "v1";
export const reflectionsPath = (version = REFLECTIONS_VERSION) => join(REPO_ROOT, "data", "reflections", version, "reflections.json");

export function loadReflections(version = REFLECTIONS_VERSION): ReflectionFile {
  return JSON.parse(readFileSync(reflectionsPath(version), "utf8")) as ReflectionFile;
}

// ---- code checks -------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
const STOP = new Set(["the", "and", "that", "this", "with", "from", "under", "what", "which", "when", "does", "must", "will", "have", "been", "into", "only", "also", "than", "then", "their", "there", "they", "were", "would", "could", "should", "such", "each", "after", "before", "about", "other", "within", "upon", "policy", "transfer", "company", "company's"]);

/** Numbers stated in a text: digit groups ($1,000,000 -> 1000000; 2026-01-15 -> 2026, 1, 15) and number words. */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.push(Number(m[0].replace(/,/g, "")));
  for (const m of text.toLowerCase().matchAll(/\b[a-z]+\b/g)) if (NUMBER_WORDS[m[0]] !== undefined) out.push(NUMBER_WORDS[m[0]]);
  return out.filter((n) => Number.isFinite(n));
}

const sectionNumbers = (text: string) => new Set([...text.matchAll(/\b(?:section|sections)\s+(\d+\.\d+)(?:\s*(?:,|and|or)\s*(\d+\.\d+))*/gi)].flatMap((m) => m[0].match(/\d+\.\d+/g) ?? []));

export interface ReflectionCheck {
  ok: boolean;
  problems: string[];
}

/**
 * The code check every reflection must pass before it is kept:
 *   sources       every source section exists in the issuer's policy (and there is at least one);
 *   numbers       every number in the answer appears in its source clauses or in the question
 *                 (section numbers such as "3.2" must be sources or named in the sources' text);
 *   units         "calendar days" / "Business Days" in the answer appear in the source clauses;
 *   names         capitalized multi-word names in the answer appear in the sources or the issuer's name;
 *   overlap       at least half the answer's content words appear in the sources, the question or the issuer name;
 *   self-contained the question names the issuer and has no dangling reference ("this section",
 *                 "the above", a leading pronoun).
 */
export function checkReflection(policy: IssuerPolicy, issuerName: string, r: Pick<Reflection, "question" | "answer" | "sources">): ReflectionCheck {
  const problems: string[] = [];
  const bySection = new Map(policy.sections.map((s) => [s.section, s]));
  const srcs = r.sources.map((s) => bySection.get(s));
  if (!r.sources.length) problems.push("sources: none given");
  if (srcs.some((s) => !s)) problems.push(`sources: ${r.sources.filter((s) => !bySection.has(s)).join(", ")} not in ${policy.doc_id}`);
  const src = srcs.filter((s) => s !== undefined).map((s) => `${s.heading}\n${s.text}`).join("\n");
  const srcLower = src.toLowerCase();
  const q = r.question.trim();
  const a = r.answer.trim();
  if (q.length < 15 || a.length < 2) problems.push("too short");

  // numbers: compare as numbers so "30" and "thirty" match; section refs checked separately.
  const secRefs = sectionNumbers(a);
  const aNoSections = a.replace(/\b(?:section|sections)\s+\d+\.\d+(?:\s*(?:,|and|or)\s*\d+\.\d+)*/gi, " ");
  const allowed = new Set([...numbersIn(src), ...numbersIn(q)]);
  const missing = numbersIn(aNoSections).filter((n) => !allowed.has(n));
  if (missing.length) problems.push(`numbers: ${[...new Set(missing)].join(", ")} not in the source clauses`);
  const known = new Set([...r.sources, ...sectionNumbers(src)]);
  const badRefs = [...secRefs].filter((s) => !known.has(s));
  if (badRefs.length) problems.push(`sections: the answer refers to ${badRefs.join(", ")}, neither a source nor named in one`);

  // units: calendar days versus Business Days must come from the clause.
  if (/\bcalendar days?\b/i.test(a) && !/\bcalendar days?\b/.test(srcLower)) problems.push("units: answer says calendar days, the source does not");
  if (/\bbusiness days?\b/i.test(a) && !/\bbusiness days?\b/.test(srcLower)) problems.push("units: answer says Business Days, the source does not");

  // names: multi-word capitalized names (companies, people) must come from the sources or the issuer's name.
  const issuerLower = issuerName.toLowerCase();
  // Names are matched within a sentence ("No. The Company" is two sentences); "Inc." and the like stay inside a name.
  const sentences = a.replace(/\b(Inc|Corp|Co|Ltd|LLC|L\.P|N\.A)\./g, "$1").split(/[.;:!?]\s+|\n/);
  for (const m of sentences.flatMap((s) => [...s.matchAll(/\b[A-Z][a-zA-Z&'-]*(?:\s+(?:[A-Z][a-zA-Z&'-]*|of|and|&))*\s+[A-Z][a-zA-Z&'-]*\b/g)])) {
    const name = m[0].replace(/^((The|A|An|Under|Yes|No|Only|Each|Every|If|When|Both)\s+)+/, "").replace(/'s$/, "");
    if (!name.includes(" ")) continue;
    const lower = name.toLowerCase();
    if (!srcLower.includes(lower) && !issuerLower.includes(lower) && !lower.includes(issuerLower) && !q.toLowerCase().includes(lower)) problems.push(`names: "${name}" is not in the source clauses`);
  }

  // overlap: a loose guard against answers that drift away from the clause.
  const words = [...new Set(a.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? [])].filter((w) => !STOP.has(w));
  const pool = `${srcLower}\n${q.toLowerCase()}\n${issuerLower}`;
  const stem = (w: string) => w.replace(/(ing|ed|es|s|'s)$/, "");
  const hit = words.filter((w) => pool.includes(stem(w))).length;
  if (words.length >= 4 && hit / words.length < 0.5) problems.push(`overlap: only ${hit} of ${words.length} content words of the answer are in the sources`);

  // self-containment.
  const firstName = issuerName.split(/[ ,]/)[0].toLowerCase();
  if (!q.toLowerCase().includes(firstName) && !q.includes(policy.issuer_id)) problems.push("self-contained: the question does not name the issuer");
  if (/\b(this|that|the above|above|aforementioned|said|preceding|following)\s+(section|clause|paragraph|table|provision|rule)\b/i.test(`${q} ${a}`)) problems.push("self-contained: dangling reference to a section or clause");
  if (/^(?:and |but |so )?(?:it|they|he|she|this|that|these|those|its|their)\b/i.test(q)) problems.push("self-contained: the question starts with a pronoun");
  return { ok: problems.length === 0, problems };
}

// ---- FTS5 search over the reflections ---------------------------------------------------

export interface ReflectionHit extends Reflection {
  score: number;
}

export class ReflectionSearch {
  constructor(private readonly db: Db, private readonly sections: Map<string, ClauseHit>) {}

  /** Index the reflections (FTS5 over question and answer) next to the world's clauses. */
  static async load(db: Db, world: World, reflections: Reflection[]): Promise<ReflectionSearch> {
    const stmts = [db.prepare("DELETE FROM policy_reflections")];
    for (const r of reflections) {
      stmts.push(db.prepare("INSERT INTO policy_reflections (reflection_id, issuer_id, doc_id, step, question, answer, sources) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(r.reflection_id, r.issuer_id, r.doc_id, r.step, r.question, r.answer, r.sources.join(",")));
    }
    stmts.push(db.prepare("INSERT INTO policy_reflections_fts(policy_reflections_fts) VALUES ('rebuild')"));
    await db.batch(stmts);
    const sections = new Map<string, ClauseHit>();
    for (const p of world.data.policies) for (const s of p.sections) sections.set(`${p.doc_id}#${s.section}`, { doc_id: p.doc_id, issuer_id: p.issuer_id, section: s.section, heading: s.heading, text: s.text, score: 0 });
    return new ReflectionSearch(db, sections);
  }

  /**
   * Best-matching reflections, bm25 over question (weight 2) and answer (1); mode "issuer"
   * keeps the issuer, "others" takes every other issuer (the noise test).
   *
   * Coverage-diverse: the five steps produce many near-duplicate pairs about the same
   * clause (a direct pair, its indirect variant, the merged pair, an entity pair), which
   * would fill the top k with one clause. So the search ranks a wider pool (8 per slot)
   * and picks greedily: first, in score order, reflections that add a source clause not
   * yet covered; then the best of the rest.
   */
  async search(issuerId: string, query: string, limit = 3, mode: "issuer" | "others" = "issuer", diverse = true): Promise<ReflectionHit[]> {
    const q = ftsQuery(query);
    if (!q) return [];
    const k = Math.max(1, Math.min(8, limit));
    const { results } = await this.db.prepare(
      `SELECT r.reflection_id, r.issuer_id, r.doc_id, r.step, r.question, r.answer, r.sources, bm25(policy_reflections_fts, 2.0, 1.0) AS score
         FROM policy_reflections_fts JOIN policy_reflections r ON r.rowid = policy_reflections_fts.rowid
        WHERE policy_reflections_fts MATCH ? AND ${mode === "issuer" ? "r.issuer_id = ?" : "r.issuer_id <> ?"}
        ORDER BY score, r.reflection_id LIMIT ?`,
    ).bind(q, issuerId, k * 8).all<Omit<ReflectionHit, "sources"> & { sources: string }>();
    const pool = results.map((r) => ({ ...r, sources: r.sources.split(",").filter(Boolean) }));
    if (!diverse) return pool.slice(0, k);
    const covered = new Set<string>();
    const picked: ReflectionHit[] = [];
    for (const h of pool) {
      if (picked.length >= k) break;
      if (h.sources.some((s) => !covered.has(`${h.doc_id}#${s}`))) { picked.push(h); for (const s of h.sources) covered.add(`${h.doc_id}#${s}`); }
    }
    for (const h of pool) { if (picked.length >= k) break; if (!picked.includes(h)) picked.push(h); }
    return picked.sort((a, b) => a.score - b.score || a.reflection_id.localeCompare(b.reflection_id));
  }

  clause(docId: string, section: string): ClauseHit | undefined {
    return this.sections.get(`${docId}#${section}`);
  }
}

/**
 * Render reflection hits for the model: each reflection with its source sections,
 * then the real text of every source clause once, in the same block format as B's
 * clause search, so a finding cites the clause and never the reflection.
 */
export function renderReflectionHits(hits: ReflectionHit[], clause: (docId: string, section: string) => ClauseHit | undefined, citeDocId = hits[0]?.doc_id): string {
  if (!hits.length) return "(no matching reflection)";
  const refl = hits.map((h) => `[reflection ${h.reflection_id}; source ${h.doc_id} sections ${h.sources.join(", ")}]\nQ: ${h.question}\nA: ${h.answer}`);
  const seen = new Set<string>();
  const clauses: string[] = [];
  for (const h of hits) for (const s of h.sources) {
    const k = `${h.doc_id}#${s}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const c = clause(h.doc_id, s);
    if (c) clauses.push(`[${c.doc_id} section ${c.section}] ${c.heading}\n${c.text}`);
  }
  return `${[...refl, ...clauses].join("\n\n")}\n\nReflections are checked summaries; cite the clause, never the reflection: {"doc_id": "${citeDocId}", "section": "<section>", "quote": "<a verbatim sentence of at least 20 characters from that section>"}.`;
}
