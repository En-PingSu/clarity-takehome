/**
 * Section addresses: the agreement's own clause numbers against the index's section ids.
 *
 * B's index (ClauseSearch) cuts a policy into sections and names each by a section id.
 * On the synthetic policies the id is the policy's own number. On a real agreement it
 * often is not: a flat CUAD text prints "14. TRANSFERS BY YOU 14.1. Definition ..." inside
 * one line, so index section 13 holds the agreement's 14 and 14.1; a long section is cut into
 * parts (5.3/p29); an equity plan that attaches two copies of a form prints the form's 5.3 in
 * three places. The model reads "14.1" in the text and cites it, and the verifier finds no
 * such section (realism.md, iterations 2 and 4).
 *
 * This module maps the agreement's own numbers to the index's ids, warns when an agreement
 * repeats its numbering, and turns a rejected citation into an error that names where the
 * quote really is (a sub-section or part of the cited section, or another section), so B's one
 * verifier retry can fix the address. It reads only the policy text: never labels or answers.
 */
import { quoteProblems } from "../../findings/evidence.js";
import type { IssuerPolicy } from "../../world/types.js";
import type { World } from "../../world/world.js";

/**
 * A clause number printed as a heading: a dotted number ("14.1", "8.2.2", "14.1.") or a
 * plain one followed by a period ("14."), then a capital letter, an opening bracket or a
 * quote. Not a cross-reference: the number must not follow a reference word ("Section
 * 14.3", "Sections 14.3 through 14.8", "under 5.1") or a currency sign.
 */
const OWN_NUMBER = /(?<!(?:\b(?:Sections?|SECTIONS?|Paragraphs?|PARAGRAPHS?|Articles?|ARTICLES?|[Cc]lauses?|[Ss]ubsections?|[Ee]xhibits?|[Ss]chedules?|and|or|through|to|in|under|of|with|per|see|than|by|at|from|each|is|are|was|were|be)|[§$,]|\d)\s{0,3})(?<![\w.])(\d{1,2}(?:\.\d{1,2}){1,3}\.?|\d{1,2}\.)(?=\s+[A-Z("“[])/g;

/** The clause numbers an agreement prints as headings inside one section's text, in order, without a trailing period. */
export function ownNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(OWN_NUMBER)) {
    const n = m[1].replace(/\.$/, "");
    if (/^0/.test(n) || out.includes(n)) continue;
    out.push(n);
  }
  return out;
}

/** "5.3/p29" -> "5.3"; "13#2" -> "13". */
export const baseOf = (section: string) => section.replace(/\/p\d+$/, "").replace(/#\d+$/, "");

/** True when `child` is a part or a numbered sub-section of `parent` in the index ("5.3/p2", "5.3.1", "5.3.1/p2" under "5.3"). */
export function isDescendant(child: string, parent: string): boolean {
  if (child === parent) return false;
  const c = baseOf(child);
  const p = baseOf(parent);
  return c === p ? /\/p\d+$/.test(child) && !/\/p\d+$/.test(parent) : c.startsWith(`${p}.`);
}

/** The agreement's own numbers in this section that differ from the section's index id (the part of `5.3/p29` that the id does not tell you). */
export function aliasesOf(section: string, text: string): string[] {
  return ownNumbers(text).filter((n) => n !== baseOf(section));
}

export interface AddressMap {
  /** Agreement number -> the index sections that print it as a heading. */
  byNumber: Map<string, string[]>;
  /** Agreement numbers printed as headings in more than one place (the agreement repeats its numbering). */
  duplicates: { number: string; sections: string[] }[];
}

export function addressMap(policy: Pick<IssuerPolicy, "sections">): AddressMap {
  const byNumber = new Map<string, string[]>();
  // The preamble holds the title page and any table of contents, whose entries repeat every heading: not clauses.
  for (const s of policy.sections) if (!s.section.startsWith("preamble")) for (const n of ownNumbers(s.text)) byNumber.set(n, [...(byNumber.get(n) ?? []), s.section]);
  // Sections never overlap and a part does not reprint its heading, so a heading number printed in two sections is printed twice.
  const duplicates = [...byNumber.entries()].filter(([, secs]) => secs.length > 1).map(([number, sections]) => ({ number, sections }));
  return { byNumber, duplicates };
}

/** Load-time warnings for a policy whose numbering repeats (a production B checks these when an issuer document is loaded). */
export function addressWarnings(policy: Pick<IssuerPolicy, "doc_id" | "sections">): string[] {
  return addressMap(policy).duplicates.map((d) => `${policy.doc_id}: clause number ${d.number} is printed as a heading in ${d.sections.length} index sections (${d.sections.join(", ")}); a citation of "${d.number}" is ambiguous`);
}

const cache = new WeakMap<IssuerPolicy, AddressMap>();
function mapOf(p: IssuerPolicy): AddressMap {
  let m = cache.get(p);
  if (!m) { m = addressMap(p); cache.set(p, m); }
  return m;
}

/**
 * Where a citation's quote really is, when the citation fails the shared verifier: an
 * address hint to append to the verifier's error, or null when the citation is faithful or
 * the quote is nowhere in the policy (then there is no address to give). Cases:
 *   - the cited id is not in the index but is the agreement's own number: name the index
 *     section(s) that print it, and the one(s) holding the quote;
 *   - the cited section exists but a part or sub-section of it holds the quote (a parent
 *     citation): name that sub-section;
 *   - another section holds the quote: name it.
 * When the quote is in several sections (the agreement repeats its text), all are named.
 */
export function addressHint(world: World, c: { doc_id: string; section: string; quote: string }): string | null {
  const policy = world.policy(c.doc_id);
  if (!policy) return null;
  const cited = world.sectionText(c.doc_id, c.section);
  if (cited !== null && quoteProblems(cited, c.quote).length === 0) return null;
  const holders = policy.sections.filter((s) => quoteProblems(world.sectionText(c.doc_id, s.section)!, c.quote).length === 0).map((s) => s.section);
  const own = mapOf(policy).byNumber.get(c.section.replace(/\.$/, "")) ?? [];
  const parts: string[] = [];
  if (cited === null && own.length) parts.push(`${c.section} is the agreement's own clause number, not an index id; it is printed inside index section${own.length > 1 ? "s" : ""} ${own.join(", ")}${own.length > 1 ? " (the agreement repeats this number)" : ""}`);
  if (holders.length) {
    const sub = cited !== null && holders.every((h) => isDescendant(h, c.section));
    parts.push(sub
      ? `the quote is in ${holders.length > 1 ? "sub-sections" : "sub-section"} ${holders.join(", ")} of ${c.section}, not in ${c.section} itself: cite ${holders.length > 1 ? "one of them" : holders[0]}`
      : `the quote is in index section${holders.length > 1 ? "s" : ""} ${holders.join(", ")}${holders.length > 1 ? " (the agreement repeats this text)" : ""}: cite that section id`);
  }
  return parts.length ? parts.join("; ") : null;
}
