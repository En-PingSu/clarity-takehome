/**
 * Build the "real rules" corpus and question set for B's retrieval and citation test.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/build-real-rules.ts
 *
 * Sources (both outside the repo, under $CLARITY_REALISM_DIR/downloads/):
 *   - CUAD v1 (The Atticus Project, CC BY 4.0, https://zenodo.org/records/4595826):
 *     contracts with lawyer-labelled spans. Expected sections for a question are the
 *     sections overlapping a lawyer span of that category.
 *   - EDGAR exhibits listed in eval/realism/edgar-filings.json, saved by hand (SEC's
 *     archive refuses automated clients without contact details). Their expected
 *     sections are labelled by the builder in that file (self-labelled, with reasons).
 *
 * Each real agreement becomes one "issuer" (REAL-C01 ..., REAL-E01 ...) whose policy is
 * the segmented agreement, so B's own ClauseSearch indexes it unchanged.
 *
 * Writes $CLARITY_REALISM_DIR/real-rules/{policies.json,issuers.json,questions.json,segments-report.json}
 * and eval/realism/real-rules-questions.json (ids, questions, expected sections, and
 * short CUAD/EDGAR excerpts of the expected spans with their citation).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssuerPolicy } from "../../src/world/types.js";
import { REALISM_REPO_DIR, sub } from "./lib.js";
import { clean, htmlToText, overlapping, segment, type Segment } from "./segment.js";
import { addressWarnings } from "../../src/prototypes/proto-b/addresses.js";

export const CUAD_CITATION = "The Atticus Project, Contract Understanding Atticus Dataset (CUAD) v1, 2021, https://zenodo.org/records/4595826 (doi:10.5281/zenodo.4595826), CC BY 4.0. Hendrycks, Burns, Chen and Ball, \"CUAD: An Expert-Annotated NLP Dataset for Legal Contract Review\", NeurIPS 2021, arXiv:2103.06268.";

/** CUAD contracts with a ROFR/ROFO/ROFN label whose spans concern shares, equity or interests (the closest to an issuer's transfer policy). */
export const CUAD_POSITIVE = [
  "TRANSPHORM,INC_02_14_2020-EX-10.12(1)-JOINT VENTURE AGREEMENT",
  "GOLDRESOURCECORP_12_11_2008-EX-10.1-STRATEGIC ALLIANCE AGREEMENT",
  "MOELIS_CO_03_24_2014-EX-10.19-STRATEGIC ALLIANCE AGREEMENT",
  "ROCKYMOUNTAINCHOCOLATEFACTORY,INC_12_23_2019-EX-10.2-STRATEGIC ALLIANCE AGREEMENT",
  "NEONSYSTEMSINC_03_01_1999-EX-10.5-DISTRIBUTOR AGREEMENT_Amendment",
  "MRSFIELDSORIGINALCOOKIESINC_01_29_1998-EX-10-FRANCHISE AGREEMENT",
  "INTERNATIONALFASTFOODCORP_04_04_1997-EX-99-FRANCHISE AGREEMENT",
  "RevolutionMedicinesInc_20200117_S-1_EX-10.1_11948417_EX-10.1_Development Agreement",
  "IMPCOTECHNOLOGIESINC_04_15_2003-EX-10.65-JOINT VENTURE AGREEMENT",
  "JOINTCORP_09_19_2014-EX-10.15-FRANCHISE AGREEMENT",
  "PfHospitalityGroupInc_20150923_10-12G_EX-10.1_9266710_EX-10.1_Franchise Agreement1",
  "BUFFALOWILDWINGSINC_06_05_1998-EX-10.3-FRANCHISE AGREEMENT",
  "AIRTECHINTERNATIONALGROUPINC_05_08_2000-EX-10.4-FRANCHISE AGREEMENT",
];
/** How many CUAD contracts with NO ROFR label (but an anti-assignment label) to add as negatives. */
export const CUAD_NEGATIVES = 5;
const NEGATIVE_TYPES = /(JOINT VENTURE|FRANCHISE|STRATEGIC ALLIANCE)/i;

export const QUESTIONS = {
  rofr: {
    category: "Rofr/Rofo/Rofn",
    question: "Does any party have a right of first refusal, right of first offer or right of first negotiation over a sale or transfer, and how long does it have to exercise it?",
    query: "right of first refusal first offer first negotiation transfer offer purchase same terms notice exercise days",
  },
  assignment: {
    category: "Anti-Assignment",
    question: "Can a party assign or transfer this agreement, or its interest in it, without the other party's consent?",
    query: "assign assignment transfer consent prior written approval",
  },
  cosale: {
    category: "(none in CUAD; EDGAR only)",
    question: "Do other holders have a right of co-sale (to join a holder's sale on the same terms), and how and when must they exercise it?",
    query: "right of co-sale participate proposed transfer notice same terms exercise days",
  },
  change_of_control: {
    category: "Change Of Control",
    question: "What happens if a party has a change of control, merger, or sale of all or substantially all of its assets or stock?",
    query: "change of control merger acquisition sale substantially all assets stock control",
  },
} as const;
export type QKind = keyof typeof QUESTIONS;

export interface Question {
  qid: string;
  issuer_id: string;
  source: "cuad" | "edgar";
  kind: QKind;
  question: string;
  query: string;
  /** Sections that contain the labelled clause; empty means the agreement has none (a negative). */
  expected: string[];
  labelled_by: "cuad-lawyers" | "builder (self-labelled)";
  label_note?: string;
  excerpts: { section: string; text: string }[];
}

interface CuadQa { id: string; answers: { text: string; answer_start: number }[] }
const cuadPath = join(sub("downloads", "cuad"), "extracted/CUAD_v1/CUAD_v1.json");
const cuad = JSON.parse(readFileSync(cuadPath, "utf8")).data as { title: string; paragraphs: { context: string; qas: CuadQa[] }[] }[];
const out = sub("real-rules");

const policies: IssuerPolicy[] = [];
const issuers: { issuer_id: string; name: string; source: string; citation: string }[] = [];
const questions: Question[] = [];
const report: Record<string, unknown>[] = [];
const excerpt = (s: string) => { const c = clean(s).replace(/\n/g, " "); return c.length > 240 ? `${c.slice(0, 237)}...` : c; };

function addPolicy(issuer: string, title: string, date: string, segs: Segment[]) {
  policies.push({ doc_id: `policy:${issuer}`, issuer_id: issuer, title, effective_date: date, sections: segs.map((s) => ({ section: s.section, heading: s.heading, text: s.text })) });
}

// ---- CUAD ---------------------------------------------------------------------------
const byTitle = new Map(cuad.map((c) => [c.title, c]));
const answersOf = (c: (typeof cuad)[number]) => new Map(c.paragraphs[0].qas.map((q) => [q.id.split("__").at(-1)!, q.answers]));
const negatives = cuad.filter((c) => NEGATIVE_TYPES.test(c.title) && !(answersOf(c).get("Rofr/Rofo/Rofn") ?? []).length && (answersOf(c).get("Anti-Assignment") ?? []).length)
  .map((c) => c.title).sort().slice(0, CUAD_NEGATIVES);
[...CUAD_POSITIVE, ...negatives].forEach((title, i) => {
  const c = byTitle.get(title);
  if (!c) throw new Error(`CUAD title not found: ${title}`);
  const issuer = `REAL-C${String(i + 1).padStart(2, "0")}`;
  const ctx = c.paragraphs[0].context;
  const segs = segment(ctx);
  const date = /_(\d{2})_(\d{2})_(\d{4})-/.exec(title);
  addPolicy(issuer, title, date ? `${date[3]}-${date[1]}-${date[2]}` : (/_(\d{4})(\d{2})(\d{2})_/.exec(title)?.slice(1).join("-") ?? "unknown"), segs);
  issuers.push({ issuer_id: issuer, name: title, source: "cuad", citation: CUAD_CITATION });
  const ans = answersOf(c);
  const spanSections: Record<string, number[]> = {};
  for (const [kind, q] of Object.entries(QUESTIONS) as [QKind, (typeof QUESTIONS)[QKind]][]) {
    const spans = ans.get(q.category) ?? [];
    // Every contract gets the ROFR question (negatives included); assignment and change of control only where CUAD labels them.
    if (kind !== "rofr" && !spans.length) continue;
    const expected = [...new Set(spans.flatMap((a) => overlapping(segs, a.answer_start, a.answer_start + a.text.length)))];
    spanSections[kind] = spans.map((a) => overlapping(segs, a.answer_start, a.answer_start + a.text.length).length);
    questions.push({
      qid: `${issuer}-${kind}`, issuer_id: issuer, source: "cuad", kind, question: q.question, query: q.query, expected, labelled_by: "cuad-lawyers",
      excerpts: spans.slice(0, 3).map((a) => ({ section: overlapping(segs, a.answer_start, a.answer_start + a.text.length)[0], text: excerpt(a.text) })),
    });
  }
  report.push({ issuer, title, chars: ctx.length, sections: segs.length, max_section_chars: Math.max(...segs.map((s) => s.text.length)), para_fallback: segs.some((s) => s.section.startsWith("para-")), sections_per_span: spanSections });
});

// ---- EDGAR (hand-downloaded; self-labelled) -------------------------------------------
interface Filing { n: number; company: string; doc_type: string; doc_type_confirmed?: string; filing_date: string; form: string; exhibit: string; url: string; save_as: string; questions: { kind: QKind; expected: string[]; note: string }[] }
const filingsPath = join(REALISM_REPO_DIR, "edgar-filings.json");
const filings: Filing[] = existsSync(filingsPath) ? JSON.parse(readFileSync(filingsPath, "utf8")).filings : [];
const edgarDir = sub("downloads", "edgar");
let edgarLoaded = 0;
for (const f of filings) {
  const p = join(edgarDir, f.save_as);
  if (!existsSync(p)) continue;
  const issuer = `REAL-E${String(f.n).padStart(2, "0")}`;
  const text = htmlToText(readFileSync(p, "utf8"));
  const segs = segment(text);
  addPolicy(issuer, `${f.company} ${f.doc_type_confirmed ?? f.doc_type} (${f.form} ${f.exhibit}, filed ${f.filing_date})`, f.filing_date, segs);
  issuers.push({ issuer_id: issuer, name: f.company, source: "edgar", citation: `${f.company}, ${f.doc_type_confirmed ?? f.doc_type}, ${f.form} exhibit ${f.exhibit}, filed ${f.filing_date}, ${f.url}` });
  edgarLoaded++;
  for (const q of f.questions ?? []) {
    const missing = q.expected.filter((s) => !segs.some((x) => x.section === s));
    if (missing.length) throw new Error(`${issuer}: labelled sections not in the segmentation: ${missing.join(", ")}`);
    questions.push({
      qid: `${issuer}-${q.kind}`, issuer_id: issuer, source: "edgar", kind: q.kind, question: QUESTIONS[q.kind].question, query: QUESTIONS[q.kind].query, expected: q.expected,
      labelled_by: "builder (self-labelled)", label_note: q.note, excerpts: q.expected.slice(0, 2).map((s) => ({ section: s, text: excerpt(segs.find((x) => x.section === s)!.text) })),
    });
  }
  report.push({ issuer, title: f.company, chars: text.length, sections: segs.length, max_section_chars: Math.max(...segs.map((s) => s.text.length)), para_fallback: segs.some((s) => s.section.startsWith("para-")) });
}

// Load-time check (addresses.ts): an agreement that prints the same clause number in several index
// sections makes a citation of that number ambiguous. Warned here, counted in the segments report.
const warnings = policies.map((p) => ({ issuer: p.issuer_id, warnings: addressWarnings(p) }));
for (const r of report) (r as Record<string, unknown>).repeated_clause_numbers = warnings.find((w) => w.issuer === r.issuer)?.warnings.length ?? 0;
const warned = warnings.filter((w) => w.warnings.length);
if (warned.length) console.warn(`repeated clause numbering in ${warned.length} of ${policies.length} agreements: ${warned.map((w) => `${w.issuer} (${w.warnings.length})`).join(", ")}; details in segments-report.json`);
writeFileSync(join(out, "address-warnings.json"), `${JSON.stringify(warnings, null, 1)}\n`);
writeFileSync(join(out, "policies.json"), `${JSON.stringify(policies, null, 1)}\n`);
writeFileSync(join(out, "issuers.json"), `${JSON.stringify(issuers, null, 1)}\n`);
writeFileSync(join(out, "questions.json"), `${JSON.stringify(questions, null, 1)}\n`);
writeFileSync(join(out, "segments-report.json"), `${JSON.stringify(report, null, 1)}\n`);
writeFileSync(join(REALISM_REPO_DIR, "real-rules-questions.json"), `${JSON.stringify({
  schema: "clarity-realism-real-rules/v1",
  sources: { cuad: CUAD_CITATION, edgar: "SEC EDGAR exhibits listed in eval/realism/edgar-filings.json (public filings)" },
  note: "Excerpts are short quotations of the labelled clauses, kept for review of the expected sections. The full corpora are rebuilt from the downloads outside the repo.",
  questions: questions.map(({ qid, issuer_id, source, kind, expected, labelled_by, label_note, excerpts }) => ({ qid, issuer_id, source, kind, expected, labelled_by, ...(label_note ? { label_note } : {}), excerpts })),
  issuers: issuers.map(({ issuer_id, name, source }) => ({ issuer_id, name, source })),
}, null, 2)}\n`);
const pos = questions.filter((q) => q.expected.length).length;
console.log(`real rules: ${policies.length} agreements (${policies.length - edgarLoaded} CUAD, ${edgarLoaded} EDGAR of ${filings.length} listed), ${policies.reduce((a, p) => a + p.sections.length, 0)} sections, ${questions.length} questions (${pos} with an expected clause, ${questions.length - pos} negatives)`);
