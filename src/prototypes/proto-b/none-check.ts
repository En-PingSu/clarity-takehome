/**
 * The second look before "no such clause" (realism.md, iteration 9).
 *
 * B's first search is one fixed query in the policy's likely words. Real agreements word
 * the same right differently ("controlling interest", "by operation of law", "option to
 * purchase"), or define it once in a definitions section and use the defined term after.
 * Before B's answer that a policy has no applicable clause is accepted, code runs one
 * broader search: the same query with every term group it touches expanded to the other
 * words agreements use for it, plus the sections that define the group's terms. The model
 * then reads the sections it has not yet seen and answers again: cite, or confirm none.
 *
 * The trigger is B's own answer (found false, or no citation), never a label. The term
 * groups are general contract vocabulary for the four kinds of transfer clause B looks
 * for, written by the builder; they are not taken from any labelled clause.
 */
import type { World } from "../../world/world.js";
import { renderHits, type ClauseHit, type ClauseSearch } from "./clause-search.js";
import { broaderQuery, groupsOf } from "./terms.js";

export { broaderQuery, groupsOf, TERM_GROUPS } from "./terms.js";

const DEFINITIONS_HEADING = /\b(definitions?|defined terms|interpretation|meaning of terms)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Sections that define the groups' terms: a section where a defined term is introduced
 * (`"Transfer" means`, `"Control" shall have the meaning`, `(the "Change of Control")`), and,
 * failing that, the first section headed Definitions. At most `max`, in policy order.
 */
export function definitionSections(world: World, docId: string, query: string, max = 2): string[] {
  const p = world.policy(docId);
  if (!p) return [];
  const terms = groupsOf(query).flatMap((g) => g.defined);
  const defines = terms.length ? new RegExp(`["“](?:${terms.map(esc).join("|")})["”]\\s*(?:\\)|,|shall mean|means|shall have|has the meaning|shall include|includes|refers)`, "i") : null;
  const hits = defines ? p.sections.filter((s) => defines.test(s.text)).map((s) => s.section) : [];
  if (!hits.length) {
    const head = p.sections.find((s) => DEFINITIONS_HEADING.test(s.heading) || DEFINITIONS_HEADING.test(s.text.slice(0, 120)));
    if (head) hits.push(head.section);
  }
  return hits.slice(0, max);
}

export interface SecondLook { query: string; searched: string[]; definitions: string[]; text: string }

/**
 * Run the second look: the broader query (up to 3 sections not already shown) and the
 * definitions (up to 2 not already shown). `shown` is every section the model has seen.
 */
export async function secondLook(search: ClauseSearch, world: World, issuerId: string, query: string, shown: Set<string>): Promise<SecondLook> {
  const docId = `policy:${issuerId}`;
  const q = broaderQuery(query);
  const searched = (await search.search(issuerId, q, 8)).filter((h) => !shown.has(h.section)).slice(0, 3);
  const defs = definitionSections(world, docId, query).filter((s) => !shown.has(s) && !searched.some((h) => h.section === s));
  const defHits: ClauseHit[] = defs.map((s) => {
    const sec = world.policy(docId)!.sections.find((x) => x.section === s)!;
    return { doc_id: docId, issuer_id: issuerId, section: s, heading: sec.heading, text: sec.text, score: 0 };
  });
  const all = [...searched, ...defHits];
  return { query: q, searched: searched.map((h) => h.section), definitions: defs, text: all.length ? renderHits(all, docId) : "(the broader search and the definitions found no section you have not already seen)" };
}

/** The message that returns a "none" answer for the second look. */
export function secondLookMessage(look: SecondLook): string {
  return [
    "Not recorded yet. Before \"no such clause\" is accepted, code ran one broader search in other words and pulled the definitions of the terms involved. Sections you have not seen yet:",
    "", look.text, "",
    "Agreements often grant the right under other words or through a defined term. If one of these sections is the clause, answer again citing it; if none is, answer again with found false.",
  ].join("\n");
}
