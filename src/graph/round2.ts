/**
 * Graph experiment, round 2 (docs/evaluation/graph-experiment.md, entry 3, frozen before
 * any round-2 result): the pieces the new retriever variants share.
 *
 *   nameMatches   a defined term or a right / trigger name against the question's words
 *   wholeSection  every part of the section a hit belongs to, in document order
 *   ModelEdge     a rights-and-triggers edge built by a model, kept only if its quote passes
 *                 the shared verifier's quoteProblems, and always labelled origin "model"
 */
import { quoteProblems } from "../findings/evidence.js";
import { costUsd, normalizeUsage } from "../obs/pricing.js";
import { ftsQuery } from "../prototypes/proto-b/clause-search.js";
import type { IssuerPolicy } from "../world/types.js";

/** Tokens as ClauseSearch's ftsQuery makes them (lowercase, alphanumeric, stop words dropped, light suffix strip). */
export function tokens(text: string): string[] {
  const q = ftsQuery(text);
  return q ? q.split(" OR ").map((t) => t.replace(/^"|"\*$/g, "")) : [];
}

/** A name matches when at least half of its tokens (and at least one) equal a question token on their first 5 characters. */
export function nameMatches(name: string, questionTokens: string[]): boolean {
  const nt = tokens(name);
  if (!nt.length) return false;
  const q = new Set(questionTokens.map((t) => t.slice(0, 5)));
  const hit = nt.filter((t) => q.has(t.slice(0, 5))).length;
  return hit >= 1 && hit * 2 >= nt.length;
}

/** The base id of a section ("14.7/p3" -> "14.7"). */
export const baseOf = (id: string) => id.split("/p")[0];

/** Replace each hit by its whole section (the base and every /pN part), in document order, without repeats. */
export function wholeSection(sectionIds: string[], hits: string[]): string[] {
  const bases = [...new Set(hits.map(baseOf))];
  const out: string[] = [];
  for (const b of bases) for (const id of sectionIds) if (baseOf(id) === b && (id === b || /^\d+$/.test(id.slice(b.length + 2)))) out.push(id);
  return [...new Set(out)];
}

/**
 * Dollars for a call of `inputTokens` in and `outputTokens` out, through the shared pricing
 * (normalized usage, no cache). The spend guards in scripts/graph/ run before every model call and
 * refuse it when the round's logged spend plus this would pass --max-total-usd. Callers price output
 * at the call's max_tokens, the most output it can bill, but estimate input at 3.5 characters per
 * token, a heuristic rather than a strict bound, so the result is an estimate and the guards are soft
 * thresholds. Throws rather than return a value that is not a positive
 * finite number, so a broken estimate can never disarm a guard.
 */
export function worstCaseUsd(model: string, inputTokens: number, outputTokens: number): number {
  const usd = costUsd(model, normalizeUsage({ input_tokens: Math.ceil(inputTokens), output_tokens: Math.ceil(outputTokens) }));
  if (!Number.isFinite(usd) || usd <= 0) throw new Error(`cost estimate for ${model} is ${usd}: refusing to run without a working spend guard`);
  return usd;
}

/** Where the citation run writes its result: the committed file only for a complete run, a separate partial file when it stopped early. */
export function citeResultPath(stoppedBefore: string | null): string {
  return stoppedBefore === null ? "eval/graph/graph-cite-r2.json" : "eval/graph/graph-cite-r2.partial.json";
}

/** The rights-layer edges file in $CLARITY_GRAPH_DIR: rights-edges.json, which round 2 reads, only for a full build; a --only build gets its own file. */
export function rightsEdgesFile(partial: boolean): string {
  return partial ? "rights-edges.only.json" : "rights-edges.json";
}

export type ModelEdgeKind = "right" | "trigger";
export interface ModelEdge {
  doc_id: string;
  section: string;
  kind: ModelEdgeKind;
  /** The right ("right of first refusal", "termination right") or the trigger ("change of control", "transfer"). */
  name: string;
  quote: string;
  origin: "model";
  model: string;
}

/** Why a model edge must be dropped: the section is not in the policy, the name is empty, or the quote fails the shared verifier. */
export function modelEdgeProblems(policy: IssuerPolicy, e: Pick<ModelEdge, "section" | "name" | "quote">): string[] {
  const s = policy.sections.find((x) => x.section === e.section);
  if (!s) return [`no section ${e.section} in ${policy.doc_id}`];
  if (!e.name?.trim()) return ["empty name"];
  return quoteProblems(s.text, e.quote ?? "");
}
