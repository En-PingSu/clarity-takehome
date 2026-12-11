/**
 * Miss analysis round (docs/evaluation/miss-analysis-prereg.md): shared pieces.
 *
 * X2, contextual headings. B's index weights a section's heading twice its text. On a flat
 * real agreement one index section can hold several of the agreement's own clauses, and a
 * long section is cut into parts that all repeat the first clause's heading: index part
 * "8.2/p4" of the Moelis alliance is headed "8.2 Expenses ... (continued)" but holds the
 * agreement's own "11.2 Termination". X2 indexes each section under its heading plus the
 * agreement's own clause headings printed inside it, and, for a part, the last own heading
 * printed in an earlier part of the same section. Section ids and text are unchanged, so the
 * labels and citations keep their meaning. It reads only the policy text, never labels.
 */
import type { IssuerPolicy, PolicySection } from "../../src/world/types.js";
import { baseOf, ownNumbers } from "../../src/prototypes/proto-b/addresses.js";

/** An own clause heading inside a text: its number (as ownNumbers reads it) and the title words after it, up to the first period or colon. */
const HEADING = /(?<![\w.])(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+([A-Z][A-Za-z'’&,;()\- ]{1,70}?)(?=[.:]\s)/g;
const ARTICLE = /\bARTICLE\s+([IVXL]+)\b\.?\s+([A-Z][A-Z'’&,;\- ]{2,70}?)(?=[.:]|\s{2,}|\s\d|$)/g;

/** The agreement's own clause headings printed inside a section, in order ("11.2 Termination", "ARTICLE XI TERM AND TERMINATION"), leaving out the section's own number. */
export function inlineHeadings(section: string, text: string): string[] {
  const own = new Set(ownNumbers(text));
  const self = baseOf(section);
  const out: { at: number; h: string }[] = [];
  for (const m of text.matchAll(HEADING)) {
    const n = m[1];
    if (!own.has(n) || n === self) continue;
    out.push({ at: m.index ?? 0, h: `${n} ${m[2].trim()}` });
  }
  for (const m of text.matchAll(ARTICLE)) out.push({ at: m.index ?? 0, h: `ARTICLE ${m[1]} ${m[2].trim()}` });
  return [...new Set(out.sort((a, b) => a.at - b.at).map((x) => x.h))];
}

/** X2: the policy with each section's heading extended by its contextual headings (ids and text unchanged). */
export function contextualHeadings(p: IssuerPolicy): IssuerPolicy {
  let carried: { base: string; h: string } | null = null;
  const sections: PolicySection[] = p.sections.map((s) => {
    const inside = inlineHeadings(s.section, s.text);
    const isPart = /\/p\d+$/.test(s.section);
    const ctx = [...(isPart && carried && carried.base === baseOf(s.section) ? [carried.h] : []), ...inside];
    if (inside.length) carried = { base: baseOf(s.section), h: inside.at(-1)! };
    else if (!isPart) carried = null;
    const uniq = [...new Set(ctx)];
    return uniq.length ? { ...s, heading: `${s.heading} | ${uniq.join(" | ")}` } : s;
  });
  return { ...p, sections };
}
