/**
 * Term groups: the other words agreements use for the four kinds of transfer clause B looks
 * for (assignment and transfer, consent, change of control, first refusal and offer, co-sale,
 * periods). General contract vocabulary written by the builder, not taken from any labelled
 * clause. Used by the hybrid search's second retriever (clause-search.ts) and by the second
 * look before "no such clause" (none-check.ts).
 */
export interface TermGroup { name: string; cue: RegExp; terms: string[]; defined: string[] }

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

