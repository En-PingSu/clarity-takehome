/**
 * Turn a real agreement (CUAD plain text or an EDGAR HTML exhibit) into the clause
 * sections B's FTS5 index expects: one numbered section per hit, so a citation names
 * one clause. Real contracts are messy (hard-wrapped lines, runs of spaces, headings
 * in many styles, sections thousands of characters long), so this is the part of the
 * realism test the synthetic policies never exercised.
 *
 * Rules:
 *   - a heading line starts with "ARTICLE <n>", "Section <n>" (but not a cross-reference
 *     such as "Section 145 of the General Corporation Law"), or a number such as
 *     "14.", "14.2" or "2.1(a)" followed by text; its number becomes the section id;
 *   - a repeated id gets a suffix (#2, #3);
 *   - a section longer than MAX_CHARS is split at paragraph breaks into parts
 *     "<id>/p2", "<id>/p3" ...; text before the first heading is section "preamble";
 *   - with fewer than 5 headings the text is cut into paragraph groups "para-<n>".
 * Every section keeps its [start, end) character offsets in the source text, so a
 * labelled span (CUAD answer_start) maps to the sections it overlaps.
 */
import { normalizeText } from "../../src/world/world.js";

export const MAX_CHARS = 2_500;

export interface Segment { section: string; heading: string; text: string; start: number; end: number }

const HEADING = /^[ \t]*(?:(ARTICLE|Article)[ \t]+([IVXLC]+|\d+)\b|(?:SECTION|Section)[ \t]+(\d+(?:\.\d+)*[a-z]?)\b(?!\.?\d)(?![ \t]*(?:of|shall|and|or|to|in|is|are|hereof|above|below|as|has|will|may)\b)|(\d{1,2}(?:\.\d{1,2}){0,3})(?:\.|\)|[ \t])(?=[ \t]*[A-Z(])|([IVXL]{1,6})\.[ \t]+(?=[A-Z][A-Z ,&'-]{3,}))/;
const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
const roman = (r: string) => [...r].reduce((acc, c, i, a) => acc + (ROMAN[c] < (ROMAN[a[i + 1]] ?? 0) ? -ROMAN[c] : ROMAN[c]), 0);

/** Collapse whitespace the way B's tools render text (the verifier normalizes the same way). */
export const clean = (s: string) => s.replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();

function headingOf(text: string): string {
  const first = clean(text).split("\n")[0] ?? "";
  return first.length > 90 ? `${first.slice(0, 87)}...` : first;
}

function splitLong(seg: Segment, src: string): Segment[] {
  if (seg.end - seg.start <= MAX_CHARS) return [seg];
  const out: Segment[] = [];
  let a = seg.start;
  let part = 1;
  while (a < seg.end) {
    let b = Math.min(seg.end, a + MAX_CHARS);
    if (b < seg.end) {
      const para = src.lastIndexOf("\n\n", b);
      const line = src.lastIndexOf("\n", b);
      const sentence = src.lastIndexOf(". ", b);
      b = [para, line, sentence + 1].find((x) => x > a + MAX_CHARS / 2) ?? b;
    }
    const text = clean(src.slice(a, b));
    if (text) out.push({ section: part === 1 ? seg.section : `${seg.section}/p${part}`, heading: part === 1 ? seg.heading : `${seg.heading} (continued)`, text, start: a, end: b });
    part++;
    a = b;
  }
  return out;
}

/** Sort key of a heading id: "2.1.3" -> [2, 1, 3], "Article II" -> [2], "XIV" -> [14]. */
function keyOf(id: string): number[] {
  const art = /^Article (\S+)$/.exec(id)?.[1] ?? id;
  if (/^[IVXLC]+$/.test(art)) return [roman(art)];
  return art.split(".").map((x) => Number.parseInt(x, 10));
}
const less = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1;
    const y = b[i] ?? -1;
    if (x !== y) return x < y;
  }
  return false;
};

export function segment(src: string): Segment[] {
  // Pass 1: every line that looks like a heading.
  const cands: { at: number; id: string; key: number[] }[] = [];
  let at = 0;
  for (const line of src.split("\n")) {
    const m = HEADING.exec(line);
    const id = m ? (m[1] ? `Article ${m[2]}` : m[5] ? m[5] : (m[3] ?? m[4])) : undefined;
    if (m && id && !/^0/.test(id)) {
      const key = keyOf(id);
      if (key.every((x) => Number.isFinite(x))) cands.push({ at, id, key });
    }
    at += line.length + 1;
  }
  // Pass 2: the real headings are the longest chain whose numbers strictly increase in document
  // order. A table of contents, numbered sub-lists ("1.", "2." inside section 17) and
  // cross-references break the order, so they fall out; the body, with its subsections, is the
  // longest chain. Ties prefer the later candidate (the body over its table of contents).
  const best = cands.map(() => 1);
  const prev = cands.map(() => -1);
  for (let i = 0; i < cands.length; i++) {
    for (let j = 0; j < i; j++) {
      if (less(cands[j].key, cands[i].key) && best[j] + 1 >= best[i]) { best[i] = best[j] + 1; prev[i] = j; }
    }
  }
  let end = -1;
  best.forEach((b, i) => { if (end < 0 || b >= best[end]) end = i; });
  const lines: { at: number; id: string }[] = [];
  for (let i = end; i >= 0; i = prev[i]) lines.unshift(cands[i]);
  const raw: Segment[] = [];
  if (lines.length >= 5) {
    if (lines[0].at > 0 && clean(src.slice(0, lines[0].at))) raw.push({ section: "preamble", heading: headingOf(src.slice(0, lines[0].at)), text: "", start: 0, end: lines[0].at });
    lines.forEach((l, i) => raw.push({ section: l.id, heading: "", text: "", start: l.at, end: i + 1 < lines.length ? lines[i + 1].at : src.length }));
  } else {
    let a = 0;
    let n = 1;
    while (a < src.length) {
      let b = Math.min(src.length, a + 1_500);
      if (b < src.length) { const p = src.lastIndexOf("\n\n", b); if (p > a + 500) b = p; }
      raw.push({ section: `para-${n++}`, heading: "", text: "", start: a, end: b });
      a = b;
    }
  }
  const seen = new Map<string, number>();
  const out: Segment[] = [];
  for (const s of raw) {
    const text = clean(src.slice(s.start, s.end));
    if (!text) continue;
    const k = (seen.get(s.section) ?? 0) + 1;
    seen.set(s.section, k);
    const seg = { ...s, section: k > 1 ? `${s.section}#${k}` : s.section, heading: s.heading || headingOf(text), text };
    out.push(...splitLong(seg, src));
  }
  return out;
}

/** Sections whose [start, end) overlaps the span [a, b). */
export function overlapping(segs: Segment[], a: number, b: number): string[] {
  return segs.filter((s) => s.start < b && a < s.end).map((s) => s.section);
}

/** True when `quote` appears verbatim (after the shared normalization) in `text`. */
export function quoteIn(quote: string, text: string): boolean {
  const q = normalizeText(quote);
  return q.length >= 20 && normalizeText(text).includes(q);
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "-", mdash: "-", sect: "§", middot: "·", bull: "•", hellip: "..." };

/** Windows-1252 characters for code points 128-159 (EDGAR filings write curly quotes as &#146; and the like). */
const CP1252: Record<number, string> = { 128: "€", 130: "‚", 131: "ƒ", 132: "„", 133: "…", 134: "†", 135: "‡", 136: "ˆ", 137: "‰", 138: "Š", 139: "‹", 140: "Œ", 142: "Ž", 145: "‘", 146: "’", 147: "“", 148: "”", 149: "•", 150: "–", 151: "—", 152: "˜", 153: "™", 154: "š", 155: "›", 156: "œ", 158: "ž", 159: "Ÿ" };
const codePoint = (n: number) => CP1252[n] ?? String.fromCodePoint(n);

/** EDGAR exhibit HTML to plain text: block tags become line breaks, entities decoded. Never executes anything. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|center)>/gi, "\n\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => codePoint(parseInt(n, 16)))
    .replace(/[\u0080-\u009f]/g, (c) => codePoint(c.charCodeAt(0)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
