/**
 * Builds the held-out corpus and questions from the committed selection (selection.json), with no model and
 * no retriever (docs/evaluation/heldout-set.md, "Build").
 *
 *   CLARITY_REALISM_DIR=/outside/repo CUAD_JSON=... npx tsx scripts/realism/heldout/build.ts
 *   ... npx tsx scripts/realism/heldout/build.ts --check   # exits 1 if a rebuilt file differs from its frozen sha256
 *
 * Each selected contract becomes one issuer (HO-C01 ...) whose policy is the contract cut by the committed
 * segmenter (segment.ts), the same one the 63 committed questions use, so B's ClauseSearch would index it
 * unchanged. Every agreement gets all three questions (ROFR, assignment, change of control) in the
 * question audit's reworded wording (lib.ts).
 *
 * Writes, outside the repo, $CLARITY_REALISM_DIR/heldout/{policies.json,issuers.json,questions.json}, the
 * layout the citation scripts read; and in the repo eval/realism/heldout/{questions.json,agreements.json,
 * cuad-reference.json}. CUAD's lawyer spans are kept only as a reference reading (cuad-reference.json): the
 * readers never see them.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import type { IssuerPolicy } from "../../../src/world/types.js";
import { addressWarnings } from "../../../src/prototypes/proto-b/addresses.js";
import { realismDir } from "../lib.js";
import { clean, overlapping, segment } from "../segment.js";
import { CUAD_CATEGORY, CUAD_CITATION, HELDOUT_QUESTIONS, HELDOUT_REPO_DIR, KINDS, cuadAnswers, loadCuad, manifestProblems, parseManifest, sha256 } from "./lib.js";
import { SELECTION_PATH } from "./select.js";

type Sel = { issuer_id: string; title: string; stratum: string; split: string; family: string; chars: number };

export const HELDOUT_DATA_SUBDIR = "heldout";

export function heldoutDir(): string {
  const d = join(realismDir(), HELDOUT_DATA_SUBDIR);
  mkdirSync(d, { recursive: true });
  return d;
}

function main() {
  const { flags } = parseArgs();
  const sel = JSON.parse(readFileSync(SELECTION_PATH, "utf8")) as { agreements: Sel[] };
  const cuad = new Map(loadCuad().map((c) => [c.title, c]));
  const policies: IssuerPolicy[] = [];
  const issuers: { issuer_id: string; name: string; source: string; citation: string }[] = [];
  const questions: Record<string, unknown>[] = [];
  const agreements: Record<string, unknown>[] = [];
  const reference: Record<string, unknown>[] = [];
  for (const a of sel.agreements) {
    const c = cuad.get(a.title);
    if (!c) throw new Error(`CUAD title not found: ${a.title}`);
    const ctx = c.paragraphs[0].context;
    const segs = segment(ctx);
    const date = /_(\d{2})_(\d{2})_(\d{4})-/.exec(a.title);
    const policy: IssuerPolicy = {
      doc_id: `policy:${a.issuer_id}`, issuer_id: a.issuer_id, title: a.title,
      effective_date: date ? `${date[3]}-${date[1]}-${date[2]}` : (/_(\d{4})(\d{2})(\d{2})_/.exec(a.title)?.slice(1).join("-") ?? "unknown"),
      sections: segs.map((s) => ({ section: s.section, heading: s.heading, text: s.text })),
    };
    policies.push(policy);
    issuers.push({ issuer_id: a.issuer_id, name: a.title, source: "cuad", citation: CUAD_CITATION });
    agreements.push({
      issuer_id: a.issuer_id, title: a.title, source: "cuad", licence: "CC BY 4.0", stratum: a.stratum, split: a.split, family: a.family,
      chars: ctx.length, source_sha256: sha256(ctx), policy_sha256: sha256(JSON.stringify(policy)), sections: segs.length,
      para_fallback: segs.some((s) => s.section.startsWith("para-")), max_section_chars: Math.max(...segs.map((s) => s.text.length)),
      repeated_clause_numbers: addressWarnings(policy).length,
    });
    const ans = cuadAnswers(c);
    for (const kind of KINDS) {
      const qid = `${a.issuer_id}-${kind}`;
      questions.push({ qid, issuer_id: a.issuer_id, source: "cuad", kind, split: a.split, stratum: a.stratum, question: HELDOUT_QUESTIONS[kind].question, query: HELDOUT_QUESTIONS[kind].query });
      const spans = ans.get(CUAD_CATEGORY[kind]) ?? [];
      reference.push({
        qid, category: CUAD_CATEGORY[kind], spans: spans.length,
        sections: [...new Set(spans.flatMap((s) => overlapping(segs, s.answer_start, s.answer_start + s.text.length)))],
        excerpts: spans.slice(0, 3).map((s) => { const t = clean(s.text).replace(/\n/g, " "); return t.length > 200 ? `${t.slice(0, 197)}...` : t; }),
      });
    }
  }
  const dir = heldoutDir();
  const files: Record<string, string> = {
    [join(dir, "policies.json")]: `${JSON.stringify(policies, null, 1)}\n`,
    [join(dir, "issuers.json")]: `${JSON.stringify(issuers, null, 1)}\n`,
    [join(dir, "questions.json")]: `${JSON.stringify(questions, null, 1)}\n`,
    [join(HELDOUT_REPO_DIR, "questions.json")]: `${JSON.stringify({ schema: "clarity-realism-heldout-questions/v1", note: "Reworded templates (question audit, section 7). Every agreement gets all three kinds. Never run an agent or retriever on these before the router round's pre-registration is committed.", questions }, null, 1)}\n`,
    [join(HELDOUT_REPO_DIR, "agreements.json")]: `${JSON.stringify({ schema: "clarity-realism-heldout-agreements/v1", source: CUAD_CITATION, agreements }, null, 1)}\n`,
    [join(HELDOUT_REPO_DIR, "cuad-reference.json")]: `${JSON.stringify({ schema: "clarity-realism-heldout-cuad-reference/v1", note: "CUAD's lawyer spans mapped to sections: a reference reading only, never shown to the readers. CUAD's categories are broader or narrower than the reworded questions (question audit, sections 3 and 7).", questions: reference }, null, 1)}\n`,
  };
  if (flags.check) {
    // Every rebuilt file must be in the manifest with the same sha256; a missing entry fails the check.
    const { entries: frozen, problems } = parseManifest(readFileSync(join(HELDOUT_REPO_DIR, "FROZEN.sha256"), "utf8"));
    const rebuilt = new Map(Object.entries(files).map(([p, text]) => [p.startsWith(dir) ? `external/${p.slice(dir.length + 1)}` : p.slice(p.indexOf("eval/")), sha256(text)]));
    const bad = [...problems, ...manifestProblems(frozen, rebuilt)];
    for (const b of bad) console.error(b);
    if (bad.length) process.exit(1);
    console.log("rebuilt corpus and questions match FROZEN.sha256");
    return;
  }
  for (const [p, text] of Object.entries(files)) writeFileSync(p, text);
  const n = policies.reduce((s, p) => s + p.sections.length, 0);
  console.log(`held-out: ${policies.length} agreements, ${n} sections, ${questions.length} questions; para-fallback ${agreements.filter((a) => a.para_fallback).length}`);
  for (const [p, text] of Object.entries(files)) console.log(`  ${sha256(text)}  ${p}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
