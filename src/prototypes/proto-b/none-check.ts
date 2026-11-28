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

interface TermGroup { name: string; cue: RegExp; terms: string[]; defined: string[] }

export const TERM_GROUPS: TermGroup[] = [
  { name: "transfer", cue: /\b(assign|transfer|sell|sale|dispos|convey)/i,
    terms: ["assign", "assignment", "assignee", "transfer", "transferee", "delegate", "convey", "dispose", "disposition", "sell", "sale", "pledge", "encumber", "operation of law", "successor", "permitted transferee"],
    defined: ["Transfer", "Assignment", "Permitted Transfer", "Permitted Transferee"] },
  { name: "consent", cue: /\b(consent|approv|permission)/i,
    terms: ["consent", "approval", "approve", "prior written", "withheld", "unreasonably", "permission"], defined: [] },
  { name: "control", cue: /\b(control|merger|merge|acqui|substantially all)/i,
    terms: ["control", "controlling", "change in control", "merger", "merge", "consolidation", "consolidate", "acquisition", "acquire", "reorganization", "substantially all", "majority", "voting", "ownership", "owners", "equity", "beneficial", "stock", "shares", "securities"],
    defined: ["Change of Control", "Change in Control", "Control", "Controlling Interest", "Sale Event", "Acquisition", "Deemed Liquidation Event", "Liquidation Event"] },
  { name: "first_refusal", cue: /\b(first refusal|first offer|first negotiation|option|purchase)/i,
    terms: ["first refusal", "first offer", "first negotiation", "option", "purchase", "repurchase", "buy", "call", "put", "preemptive", "bona fide", "match", "same terms", "offeree", "offered"],
    defined: ["Right of First Refusal", "Offered Shares", "Offered Securities", "Transfer Notice", "Proposed Transfer"] },
  { name: "co_sale", cue: /\b(co-?sale|participat|tag)/i,
    terms: ["co-sale", "cosale", "tag-along", "tag along", "participate", "participation", "pro rata", "proportionate"], defined: ["Co-Sale", "Right of Co-Sale", "Co-Sale Notice"] },
  { name: "timing", cue: /\b(days|period|exercise|notice)\b/i,
    terms: ["days", "period", "notice", "exercise", "elect", "election", "deadline", "within", "expire"], defined: [] },
];

/** The groups a query touches. */
export const groupsOf = (query: string) => TERM_GROUPS.filter((g) => g.cue.test(query));

/** The query in other words: the original terms plus every term of each group it touches. */
export function broaderQuery(query: string): string {
  const extra = groupsOf(query).flatMap((g) => g.terms);
  return [...new Set([query, ...extra])].join(" ");
}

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
