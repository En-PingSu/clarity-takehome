/**
 * Summarize the real-rules citation results for docs/evaluation/realism.md.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/report.ts [--retry <results-retry-*.json>]
 *
 * "First pass" is the full citation run (eval/realism/real-rules-results.json). With
 * --retry, the questions re-asked with B's verifier retry replace their first-pass
 * records in the "with retry" columns (the retry only fires on a verifier rejection, so
 * the other questions would run the same way).
 *
 * Scoring rule (same as scorer/2.0.0 for policy citations): a positive question counts as
 * "found and cited" only when the answer cites the labelled clause AND its on-label citations
 * are not outnumbered by the others (off-label or false). Citing several sections and hoping
 * one is right does not count. `found_and_cited_any` keeps the earlier rule (any one citation
 * on the labelled clause) for comparison; `citation_precision` is on-label over all citations.
 *
 *   npx tsx scripts/realism/report.ts --retry eval/realism/real-rules-results-retry.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "../lib/common.js";
import { REALISM_REPO_DIR } from "./lib.js";

interface R { qid: string; source: string; kind: string; positive: boolean; outcome: string; first_pass_outcome?: string; citations: number; faithful: number; correct: number; false_citations: number; first_pass_false_citations?: number; off_label: number; retried?: boolean }

const { flags } = parseArgs();
const full = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-results.json"), "utf8")) as { run_id: string; cost_usd_all_attempts_of_these_questions?: number; citation: R[] };
const retry = typeof flags.retry === "string" ? JSON.parse(readFileSync(flags.retry, "utf8")) as { run_id: string; cost_usd_this_invocation: number; citation: R[] } : null;
const withRetry = full.citation.map((r) => retry?.citation.find((x) => x.qid === r.qid) ?? r);

/** Found and cited the labelled clause, with on-label citations not outnumbered by the rest. */
const strictFound = (r: R) => r.positive && r.correct > 0 && r.correct >= r.citations - r.correct;
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 10_000) / 10_000 : null);

function summarize(rs: R[]) {
  const pos = rs.filter((r) => r.positive);
  const neg = rs.filter((r) => !r.positive);
  const sum = (k: keyof R) => rs.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  return {
    positives: pos.length, found_and_cited: pos.filter(strictFound).length, found_and_cited_any: pos.filter((r) => r.outcome === "found_and_cited").length,
    mostly_off_label: pos.filter((r) => r.outcome === "found_and_cited" && !strictFound(r)).map((r) => r.qid),
    cited_wrong_clause: pos.filter((r) => r.outcome === "cited_wrong_clause").length, missed: pos.filter((r) => r.outcome === "missed").length,
    negatives: neg.length, correct_none: neg.filter((r) => r.outcome === "correct_none").length, false_positive: neg.filter((r) => r.outcome === "false_positive").length,
    citations: sum("citations"), faithful: sum("faithful"), on_label: sum("correct"), off_label: sum("off_label"), false_citations: sum("false_citations"),
    citation_precision: pct(sum("correct"), sum("citations")),
  };
}
const groups = (rs: R[]) => {
  const keys = [...new Set(rs.map((r) => `${r.source}/${r.kind}`))].sort();
  return [...keys.map((k) => [k, summarize(rs.filter((r) => `${r.source}/${r.kind}` === k))] as const), ["all", summarize(rs)] as const];
};
const out = {
  schema: "clarity-realism-real-rules-summary/v1", full_run: full.run_id, retry_run: retry?.run_id ?? null, retry_file: typeof flags.retry === "string" ? basename(flags.retry) : null,
  retried_questions: retry?.citation.map((r) => ({ qid: r.qid, first_pass: full.citation.find((x) => x.qid === r.qid)?.outcome, rerun_first_pass: r.first_pass_outcome, after_retry: r.outcome, retried: r.retried })) ?? [],
  first_pass: Object.fromEntries(groups(full.citation)), with_retry: Object.fromEntries(groups(withRetry)),
};
writeFileSync(join(REALISM_REPO_DIR, "real-rules-summary.json"), `${JSON.stringify(out, null, 2)}\n`);
const row = (k: string, s: ReturnType<typeof summarize>) => `| ${k} | ${s.positives ? `${s.found_and_cited} of ${s.positives} (any citation: ${s.found_and_cited_any})` : "n/a"} | ${s.cited_wrong_clause} | ${s.missed} | ${s.negatives ? `${s.correct_none} of ${s.negatives}` : "n/a"} | ${s.citations} | ${s.faithful} | ${s.on_label} | ${s.off_label} | ${s.false_citations} |`;
for (const [name, g] of [["First pass", groups(full.citation)], ["With B's verifier retry", groups(withRetry)]] as const) {
  console.log(`\n${name}\n\n| Group | Found and cited the labelled clause | Cited only other clauses | Said none (missed) | No clause: correctly said none | Citations | Faithful | On a labelled clause | Off-label (faithful) | False |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const [k, s] of g) console.log(row(k, s));
}
// EDGAR: the citation step already ran with B's verifier retry, so first pass and after-retry come from one run.
const edgarPath = join(REALISM_REPO_DIR, "real-rules-results-edgar.json");
if (existsSync(edgarPath)) {
  const e = JSON.parse(readFileSync(edgarPath, "utf8")) as { run_id: string; citation: (R & { first_pass_false_citations: number; first_pass_outcome: string })[] };
  const byKind = [...new Set(e.citation.map((r) => r.kind))].sort().map((k) => [k, e.citation.filter((r) => r.kind === k)] as const);
  const rows = [...byKind, ["all", e.citation] as const].map(([k, rs]) => ({
    group: `edgar/${k}`, questions: rs.length,
    first_pass_found_and_cited: rs.filter((r) => r.first_pass_outcome === "found_and_cited").length, found_and_cited: rs.filter(strictFound).length,
    found_and_cited_any: rs.filter((r) => r.outcome === "found_and_cited").length, mostly_off_label: rs.filter((r) => r.outcome === "found_and_cited" && !strictFound(r)).map((r) => r.qid),
    retried: rs.filter((r) => r.retried).length, first_pass_false_citations: rs.reduce((a, r) => a + r.first_pass_false_citations, 0), false_citations: rs.reduce((a, r) => a + r.false_citations, 0),
    citations: rs.reduce((a, r) => a + r.citations, 0), on_label: rs.reduce((a, r) => a + r.correct, 0), off_label: rs.reduce((a, r) => a + r.off_label, 0),
    citation_precision: pct(rs.reduce((a, r) => a + r.correct, 0), rs.reduce((a, r) => a + r.citations, 0)),
  }));
  (out as Record<string, unknown>).edgar = { run_id: e.run_id, rows };
  writeFileSync(join(REALISM_REPO_DIR, "real-rules-summary.json"), `${JSON.stringify(out, null, 2)}\n`);
  console.log("\nEDGAR (self-labelled; one run with B's verifier retry)\n\n| Group | Questions | Found and cited, first pass | Found and cited, after retry | Retried | False citations, first pass | False citations, after retry | Citations | Off-label (faithful) |\n|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) console.log(`| ${r.group} | ${r.questions} | ${r.first_pass_found_and_cited} | ${r.found_and_cited} | ${r.retried} | ${r.first_pass_false_citations} | ${r.false_citations} | ${r.citations} | ${r.off_label} |`);
}
for (const r of out.retried_questions) console.log(`retried ${r.qid}: first run ${r.first_pass}, rerun first pass ${r.rerun_first_pass}, after retry ${r.after_retry}`);
