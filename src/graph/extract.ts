/**
 * Graph experiment (docs/evaluation/graph-experiment.md): a link graph over one issuer
 * policy's indexed sections, built by code from the text. B's default retrieval does not
 * use it; only the experiment's retriever variants do.
 *
 * Nodes are the policy's sections (the same ids ClauseSearch indexes) and the terms the
 * policy defines. Every section belongs to exactly one document (its policy doc_id), so
 * a node id is always `<doc_id>#<section>` and two documents' "5.3" never meet.
 *
 * Edges, all extracted by code (no model):
 *   contains  section -> sub-section, from the numbering ("2.1" -> "2.1.1", "Article II" -> "2.1",
 *             "14.7" -> "14.7/p2" for the parts a long section was cut into)
 *   defines   section -> term, from '"X" means', '"X" has the meaning', '(the "X")'
 *   uses      section -> term, the defined term written with its capitals in another section
 *   refers    section -> section, from "Section 3.2", "Sections 3.2 and 3.3", "Article XII"
 *   amends    section -> section, from "Section 4.1 ... is hereby amended / deleted / replaced"
 *
 * Every text edge carries a quote: the words in the source section that produced it, at
 * least 20 characters, checked with the shared verifier's quoteProblems (the same verbatim
 * check every citation passes). An edge whose quote fails is dropped and counted. The
 * contains edges come from the numbering alone and carry no quote (basis "numbering").
 */
import { quoteProblems } from "../findings/evidence.js";
import type { IssuerPolicy } from "../world/types.js";

/** next_part is round 2 (opt-in): consecutive parts of one long section ("14.7" -> "14.7/p2" -> "14.7/p3"), from the numbering. */
export type EdgeKind = "contains" | "defines" | "uses" | "refers" | "amends" | "next_part";

export interface GraphEdge {
  doc_id: string;
  kind: EdgeKind;
  /** Source section id. */
  src: string;
  /** Target: a section id, or for defines / uses a term. */
  dst: string;
  /** Verbatim words of the source section that produced the edge (text edges only). */
  quote: string | null;
  basis: "text" | "numbering";
  /** Who produced the edge. Every edge in this experiment comes from code. */
  origin: "code";
  /** How a cross-reference target was resolved: the exact id, its nearest indexed ancestor, the sections under a group heading, or the indexed section whose text holds the clause's own heading. */
  resolved?: "exact" | "ancestor" | "group" | "inner";
}

export interface PolicyGraph {
  doc_id: string;
  issuer_id: string;
  sections: string[];
  terms: string[];
  edges: GraphEdge[];
  stats: {
    sections: number;
    terms: number;
    edges: Record<EdgeKind, number>;
    /** Cross-references that name no indexed section of this policy (or point outside it). */
    unresolved_refs: number;
    /** References to another document (a statute, the "Original Agreement"), skipped. */
    external_refs: number;
    /** Text edges dropped because their quote failed the verbatim check (should be 0). */
    rejected_quotes: number;
  };
}

/** Terms too generic to link on: they occur in almost every section. */
const GENERIC_TERMS = new Set(["agreement", "this agreement", "party", "parties", "company", "the company", "section", "effective date", "policy", "this policy"]);
const MIN_TERM_CHARS = 3;
const MAX_TERM_WORDS = 6;
/** Defined terms used in more than this share of a policy's sections are not linked by uses (a fan-out guard; counted in the stats). */
export const MAX_USE_SHARE = 0.25;

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
export function romanToInt(s: string): number | null {
  if (!/^[IVXLC]+$/.test(s)) return null;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]];
    const next = ROMAN[s[i + 1]] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}

/** The numeric path of a section id: "2.1.3" -> [2,1,3], "Article II" -> [2], "14.7/p2" -> [14,7] (part 2), "1.01" -> [1,1]. */
export function numberPath(id: string): { path: number[]; part: number | null } | null {
  const [base, partStr] = id.split("/p");
  const part = partStr !== undefined && /^\d+$/.test(partStr) ? Number(partStr) : null;
  const art = /^(?:Article|ARTICLE|Section|SECTION)\s+([IVXLC]+|\d+)$/.exec(base);
  if (art) {
    const n = /^\d+$/.test(art[1]) ? Number(art[1]) : romanToInt(art[1]);
    return n === null ? null : { path: [n], part };
  }
  const rom = romanToInt(base);
  if (rom !== null) return { path: [rom], part };
  if (!/^\d+(?:\.\d+)*\.?$/.test(base)) return null;
  return { path: base.replace(/\.$/, "").split(".").map(Number), part };
}

const key = (p: number[]) => p.join(".");

/** A quote of at least 20 characters around [start, end) of text, cut at whitespace, that stays inside the text. */
export function quoteAround(text: string, start: number, end: number, min = 24): string {
  let a = start;
  let b = end;
  while (b - a < min && (a > 0 || b < text.length)) {
    if (b < text.length) b++;
    if (b - a < min && a > 0) a--;
  }
  // Extend to whole words so the quote reads cleanly; never past the text.
  while (a > 0 && /\S/.test(text[a - 1])) a--;
  while (b < text.length && /\S/.test(text[b])) b++;
  return text.slice(a, b).trim();
}

function normTerm(t: string): string {
  return t.replace(/\s+/g, " ").trim();
}

const QUOTE_OPEN = `["“”]`;
const QUOTE_CLOSE = `["”“]`;
const DEF_MEANS = new RegExp(`${QUOTE_OPEN}([A-Z][^"“”\\n]{1,60}?)${QUOTE_CLOSE}\\s*(?:\\([^)]{0,40}\\)\\s*)?(?:shall\\s+)?(?:means?|has\\s+the\\s+meaning|have\\s+the\\s+meaning|shall\\s+have\\s+the\\s+meanings?|refers?\\s+to|includes?|is\\s+defined)`, "g");
const DEF_INLINE = new RegExp(`\\((?:the|each|a|an|such|collectively,?\\s+the|individually,?\\s+(?:a|an))?\\s*${QUOTE_OPEN}([A-Z][^"“”\\n]{1,60}?)${QUOTE_CLOSE}`, "g");
/** "Section 3.2", "Sections 3.2(a) and 3.3", "Article XII", "Paragraph 5". The list after the keyword is parsed separately. */
const XREF = /\b(Sections?|Articles?|Paragraphs?|Clauses?|SECTIONS?|ARTICLES?)\s+((?:[IVXLC]+\b|\d+(?:\.\d+)*[A-Za-z]?)(?:\s*\([a-zA-Z0-9]{1,4}\))*(?:\s*(?:,|and|or|through|to|-|–)\s*(?:[IVXLC]+\b|\d+(?:\.\d+)*[A-Za-z]?)(?:\s*\([a-zA-Z0-9]{1,4}\))*)*)/g;
/** A reference into another document: "Section 145 of the General Corporation Law", "Section 4(a)(2) of the Securities Act", "Section 2 of the Original Agreement". */
const EXTERNAL = /^\s*(?:\([a-zA-Z0-9]{1,4}\)\s*)*(?:of|under)\s+(?:the\s+)?(?!this\b|these\b|such\s+Agreement|the\s+Agreement\b|Agreement\b|this\s+Agreement|this\s+Policy)(?:[A-Z][A-Za-z.&-]*\s*){1,6}/;
/** Amendment language after a reference. */
const AMEND = /^[^.;]{0,80}?\b(?:is|are|shall\s+be)\s+(?:hereby\s+)?(?:amended|deleted|replaced|restated|superseded|modified)\b/i;

/** `nextParts` (round 2) adds next_part links; off by default, so round 1's graph and results stay as they were. */
export function buildPolicyGraph(policy: IssuerPolicy, opts: { nextParts?: boolean } = {}): PolicyGraph {
  const doc = policy.doc_id;
  const ids = policy.sections.map((s) => s.section);
  const idSet = new Set(ids);
  const textOf = new Map(policy.sections.map((s) => [s.section, s.text]));
  const edges: GraphEdge[] = [];
  let rejected = 0;
  let unresolved = 0;
  let external = 0;
  const seen = new Set<string>();
  const add = (e: Omit<GraphEdge, "doc_id" | "origin">) => {
    if (e.src === e.dst && e.kind !== "defines" && e.kind !== "uses") return;
    const k = `${e.kind}|${e.src}|${e.dst}`;
    if (seen.has(k)) return;
    if (e.quote !== null && quoteProblems(textOf.get(e.src) ?? "", e.quote).length) { rejected++; return; }
    seen.add(k);
    edges.push({ doc_id: doc, origin: "code", ...e });
  };

  // ---- contains: numbering --------------------------------------------------------------
  const byPath = new Map<string, string>();
  for (const id of ids) {
    const np = numberPath(id);
    if (np && np.part === null && !byPath.has(key(np.path))) byPath.set(key(np.path), id);
  }
  for (const id of ids) {
    const np = numberPath(id);
    if (id.includes("/p")) {
      // A part of a long section: the section's first chunk holds it.
      const base = id.split("/p")[0];
      if (idSet.has(base)) add({ kind: "contains", src: base, dst: id, quote: null, basis: "numbering" });
      continue;
    }
    if (!np) continue;
    for (let n = np.path.length - 1; n >= 1; n--) {
      const parent = byPath.get(key(np.path.slice(0, n)));
      if (parent && parent !== id) { add({ kind: "contains", src: parent, dst: id, quote: null, basis: "numbering" }); break; }
    }
  }

  // ---- next_part (round 2, opt-in): base -> /p2 -> /p3 ..., in document order ----------------
  if (opts.nextParts) {
    const parts = new Map<string, string[]>();
    for (const id of ids) {
      const base = id.split("/p")[0];
      if (id !== base && !/^\d+$/.test(id.slice(base.length + 2))) continue;
      parts.set(base, [...(parts.get(base) ?? []), id]);
    }
    for (const chain of parts.values()) for (let i = 1; i < chain.length; i++) add({ kind: "next_part", src: chain[i - 1], dst: chain[i], quote: null, basis: "numbering" });
  }

  // ---- defines ----------------------------------------------------------------------------
  const definedIn = new Map<string, string[]>();
  for (const s of policy.sections) {
    for (const re of [DEF_MEANS, DEF_INLINE]) {
      re.lastIndex = 0;
      for (const m of s.text.matchAll(re)) {
        const term = normTerm(m[1]);
        if (term.length < MIN_TERM_CHARS || term.split(" ").length > MAX_TERM_WORDS || GENERIC_TERMS.has(term.toLowerCase())) continue;
        add({ kind: "defines", src: s.section, dst: term, quote: quoteAround(s.text, m.index!, m.index! + m[0].length), basis: "text" });
        definedIn.set(term, [...new Set([...(definedIn.get(term) ?? []), s.section])]);
      }
    }
  }

  // ---- uses ---------------------------------------------------------------------------------
  const terms = [...definedIn.keys()];
  for (const term of terms) {
    const re = new RegExp(`(?<![A-Za-z])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z])`);
    const users = policy.sections.filter((s) => !definedIn.get(term)!.includes(s.section) && re.test(s.text));
    if (users.length > Math.max(3, MAX_USE_SHARE * ids.length)) continue; // too common to be a useful link
    for (const s of users) {
      const m = re.exec(s.text)!;
      add({ kind: "uses", src: s.section, dst: term, quote: quoteAround(s.text, m.index, m.index + m[0].length), basis: "text" });
    }
  }

  // ---- refers and amends -------------------------------------------------------------------
  const resolve = (ref: string, keyword: string): { ids: string[]; how: GraphEdge["resolved"] } => {
    const clean = ref.replace(/\s+/g, "");
    const noParen = clean.replace(/\(.*$/, "");
    const isArticle = /^art/i.test(keyword);
    if (idSet.has(clean)) return { ids: [clean], how: "exact" };
    if (idSet.has(noParen)) return { ids: [noParen], how: clean === noParen ? "exact" : "ancestor" };
    const candidates = isArticle ? [`Article ${noParen}`, `ARTICLE ${noParen}`] : [`Section ${noParen}`, `${noParen}.`];
    for (const c of candidates) if (idSet.has(c)) return { ids: [c], how: "exact" };
    const rom = romanToInt(noParen);
    const path = rom !== null ? [rom] : /^\d+(?:\.\d+)*$/.test(noParen) ? noParen.split(".").map(Number) : null;
    if (!path) return { ids: [], how: undefined };
    const direct = byPath.get(key(path));
    if (direct) return { ids: [direct], how: "exact" };
    // The clause's own heading inside a larger indexed section ("14.8" written at a line start
    // inside indexed 14.7): the segmenter kept it in the text but not as an id. At most 2 holders.
    const inner = innerHeading(key(path));
    if (inner.length) return { ids: inner, how: "inner" };
    // The nearest indexed ancestor holds the clause ("14.8" inside 14.7 is not resolvable this way; "2.1.3" inside "2.1" is).
    for (let n = path.length - 1; n >= 1; n--) {
      const anc = byPath.get(key(path.slice(0, n)));
      if (anc) return { ids: [anc], how: "ancestor" };
    }
    // A group heading that is not itself indexed ("Section 3" over 3.1 to 3.4).
    const kids = ids.filter((id) => { const np = numberPath(id); return np && np.part === null && np.path.length === path.length + 1 && key(np.path.slice(0, path.length)) === key(path); });
    if (kids.length) return { ids: kids, how: "group" };
    return { ids: [], how: undefined };
  };
  const innerCache = new Map<string, string[]>();
  function innerHeading(num: string): string[] {
    if (innerCache.has(num)) return innerCache.get(num)!;
    const re = new RegExp(`(?:^|\\n)[ \\t]*(?:Section|SECTION)?[ \\t]*${num.replace(/\./g, "\\.")}\\.?[ \\t]+[A-Z("\u201C]`);
    const holders = policy.sections.filter((s) => re.test(s.text)).map((s) => s.section);
    const out = holders.length <= 2 ? holders : [];
    innerCache.set(num, out);
    return out;
  }
  for (const s of policy.sections) {
    XREF.lastIndex = 0;
    for (const m of s.text.matchAll(XREF)) {
      const after = s.text.slice(m.index! + m[0].length, m.index! + m[0].length + 90);
      if (EXTERNAL.test(after)) { external++; continue; }
      const amends = AMEND.test(after);
      const refs = m[2].split(/\s*(?:,|and|or|through|to|-|–)\s*/).map((r) => r.trim()).filter(Boolean);
      const quote = quoteAround(s.text, m.index!, m.index! + m[0].length);
      for (const ref of refs) {
        const { ids: targets, how } = resolve(ref, m[1]);
        if (!targets.length) { unresolved++; continue; }
        for (const t of targets) {
          if (t === s.section) continue;
          add({ kind: amends ? "amends" : "refers", src: s.section, dst: t, quote, basis: "text", resolved: how });
        }
      }
    }
  }

  const count = (k: EdgeKind) => edges.filter((e) => e.kind === k).length;
  return {
    doc_id: doc,
    issuer_id: policy.issuer_id,
    sections: ids,
    terms,
    edges,
    stats: {
      sections: ids.length,
      terms: terms.length,
      edges: { contains: count("contains"), defines: count("defines"), uses: count("uses"), refers: count("refers"), amends: count("amends"), next_part: count("next_part") },
      unresolved_refs: unresolved,
      external_refs: external,
      rejected_quotes: rejected,
    },
  };
}

/** Recheck every text edge against the policy with the shared verifier; returns the edges that fail (should be none). */
export function verifyEdges(policy: IssuerPolicy, edges: GraphEdge[]): { edge: GraphEdge; problems: string[] }[] {
  const textOf = new Map(policy.sections.map((s) => [s.section, s.text]));
  const bad: { edge: GraphEdge; problems: string[] }[] = [];
  for (const e of edges) {
    const src = textOf.get(e.src);
    const problems: string[] = [];
    if (src === undefined) problems.push(`no section ${e.src}`);
    if (e.kind !== "defines" && e.kind !== "uses" && !textOf.has(e.dst)) problems.push(`no section ${e.dst}`);
    if (e.basis === "text") {
      if (!e.quote) problems.push("text edge without a quote");
      else if (src !== undefined) problems.push(...quoteProblems(src, e.quote));
    }
    if (problems.length) bad.push({ edge: e, problems });
  }
  return bad;
}
