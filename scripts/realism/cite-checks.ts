/**
 * Input and answer checks of the realism citation runner (real-rules-eval.ts), kept apart so they can be
 * tested without a model.
 *
 * - searchInput: a non-answer tool call is run as a search only when it is search_issuer_rules with a
 *   string issuer_id for this question's issuer and a string query; anything else gets an error result
 *   the model can act on. (Draw 1 of the rubric run crashed on a call without issuer_id, 2026-12-11.)
 * - answerShapeProblems and structuredProblems: the --structured run's checks of the answer's shape and
 *   of every term field's citation (the miss analysis's harness fixes, plus the terms rubric's fields).
 */
import { termShapeProblems, termsOf } from "./rubric-lib.js";

export type SearchCall = { ok: true; query: string; limit: number } | { ok: false; error: string };

/** Reads a non-answer tool call as a search of this question's issuer, or says why it cannot run. */
export function searchInput(name: string, input: unknown, issuer: string): SearchCall {
  if (name !== "search_issuer_rules") return { ok: false, error: `unknown tool ${name}: use search_issuer_rules or answer` };
  const a = (input ?? {}) as { issuer_id?: unknown; query?: unknown; limit?: unknown };
  if (typeof a.issuer_id !== "string" || typeof a.query !== "string") return { ok: false, error: "search_issuer_rules needs issuer_id and query, both text" };
  if (a.issuer_id.replace(/^policy:/, "") !== issuer) return { ok: false, error: `issuer ${a.issuer_id} is out of scope for this question` };
  const limit = typeof a.limit === "number" && Number.isFinite(a.limit) ? a.limit : 3;
  return { ok: true, query: a.query, limit };
}

export type RawAnswer = { found?: unknown; summary?: unknown; citations?: unknown; terms?: unknown };

/** The citations field as sent; a JSON string is read as JSON. */
function citationList(a: RawAnswer): unknown {
  let raw: unknown = a?.citations ?? [];
  if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { /* left as a string: malformed */ } }
  return raw;
}

/** The answer's shape: found a boolean, citations an array of objects with a section and a quote, summary text. */
export function answerShapeProblems(a: RawAnswer): string[] {
  const p: string[] = [];
  if (typeof a?.found !== "boolean") p.push("found must be true or false");
  const raw = citationList(a);
  if (!Array.isArray(raw)) p.push("citations must be an array of {doc_id, section, quote}");
  else if (raw.some((c) => !c || typeof c.section !== "string" || typeof c.quote !== "string")) p.push("every citation needs a section and a quote");
  if (typeof a?.summary !== "string") p.push("summary must be text");
  return p;
}

/**
 * The --structured run's problems with an answer: its shape and its terms' shape first; when both are
 * sound, every term field whose citation fails `citeProblems` (the section exists and the quote is in it).
 */
export function structuredProblems(a: RawAnswer, citeProblems: (section: string, quote: string) => string[]): { shape: string[]; terms: string[] } {
  const shape = [...answerShapeProblems(a), ...termShapeProblems(a?.terms, a?.found)];
  if (shape.length) return { shape, terms: [] };
  return { shape, terms: termsOf(a.terms).flatMap((t, i) => citeProblems(t.section, t.quote).map((p) => `term ${i + 1}: ${p}`)) };
}

/** The run options real-rules-eval.ts reads before it starts, as parseArgs gives them. */
export type RunFlags = { cite?: unknown; structured?: unknown; "required-terms"?: unknown; resume?: unknown; half?: unknown; only?: unknown; "settled-positives"?: unknown; "results-name"?: unknown; stage?: unknown; tag?: unknown };

/**
 * Why the runner's options cannot run, or null. The committed full-run results file
 * (eval/realism/real-rules-results.json) holds all 63 questions, so a subset run must write elsewhere:
 * --structured needs --results-name rubric/<name>.json, and a --cite run over a subset (--half tune|test,
 * --only or --settled-positives) needs a --results-name other than real-rules-results.json, a --tag or a --stage.
 * A results name is a plain file name, optionally in rubric/, so it cannot reach the committed file by another path.
 * --required-terms (the required-terms check, src/prototypes/proto-b/required-terms.ts) needs --structured, takes no
 * value (`--required-terms false` would otherwise read as on), and is never resumed: a draw that stops is reported
 * on the questions it answered (docs/evaluation/required-terms-prereg.md, "A stopped draw").
 */
export function runFlagProblem(f: RunFlags): string | null {
  const name = typeof f["results-name"] === "string" ? f["results-name"] : null;
  // A results name is a file name in eval/realism, or in its rubric/ folder: no other folder, no "..", no absolute path.
  if (f["results-name"] !== undefined && (name === null || !/^(?:rubric\/)?[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name) || name.includes(".."))) return "--results-name must be <name>.json or rubric/<name>.json (no other folder, no '..')";
  if (f.structured && (!f.cite || !name?.startsWith("rubric/") || f.stage || f.tag)) return "--structured needs --cite and --results-name rubric/<name>.json (and no --stage or --tag)";
  // The required-terms check reads the structured answer's fields, so it runs only on that path.
  if (f["required-terms"] !== undefined && f["required-terms"] !== true) return `--required-terms takes no value (got ${JSON.stringify(f["required-terms"])}); leave it out to run without the check`;
  if (f["required-terms"] && !f.structured) return "--required-terms needs --structured";
  if (f["required-terms"] && f.resume !== undefined) return "--required-terms runs are not resumed: a stopped draw is reported on the questions it answered";
  const subset = (f.half !== undefined && f.half !== "all") || f.only !== undefined || f["settled-positives"];
  if (subset && f.cite && typeof f.stage !== "string" && typeof f.tag !== "string" && (!name || name.toLowerCase() === "real-rules-results.json")) return "--cite with --half, --only or --settled-positives runs a subset of the 63 questions: give --results-name <another name>.json (or --tag), so the committed real-rules-results.json is not overwritten";
  return null;
}
