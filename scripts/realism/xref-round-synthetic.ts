/**
 * Cross-reference round, measure (a) (docs/evaluation/xref-round-prereg.md section 4.1), offline, no model call.
 *
 * On the synthetic dev and visible-test deals, every plan check with a policy query (buildPlan): the Deal
 * Monitor agent's plan step searches the issuer's rules for that query at limit max(3, deciding sections)
 * (src/prototypes/proto-b/core.ts) and shows the result as its search tool renders it (renderHits). Flag off
 * is that rendering; flag on appends up to XREF_MAX linked sections (xref-lib.ts renderWithLinks).
 *
 * A deciding section (PlanCheck.policy_sections, the router round's synthetic gate) is delivered in an arm only
 * when it is among that arm's sections (hits; hits and linked) AND its whole block is in that arm's rendered
 * result: the `[policy:X section S] heading` line, then (after an optional clause-number line) the full section
 * text. The script fails (exit 1) when, on any check:
 *   - the flag-on rendering does not begin with the flag-off hit blocks byte for byte (the hits changed);
 *   - a section listed in an arm has no whole block in that arm's rendering (missing or truncated text);
 *   - a deciding section delivered off is not delivered on (a loss).
 * It also fails unless it reproduces the round's archived agent-level measure (eval/realism/xref-round/synthetic.json,
 * produced by the agent wiring at commit 11bd1cf, which read the plan lines of the agent's first request). The
 * archive must exist, with its schema, the same number of linked sections and both splits; a missing archive or
 * split is a failure, not a skipped comparison. Per split it compares deals, checks, deciding sections,
 * deliveries off and on, gains, losses, checks with links, linked sections, missing text, the per-check counts
 * and the top-3 sensitivity (which counts sections among the top 3, not their rendered text: the archive holds
 * no text). Prompt sizes are the archive's own and are not compared.
 *
 *   npx tsx scripts/realism/xref-round-synthetic.ts               # writes eval/realism/xref-round/synthetic-offline.json
 *   npx tsx scripts/realism/xref-round-synthetic.ts --split dev   # one split, printed only
 *
 * A full run first replaces synthetic-offline.json with a failing placeholder, so a run that dies part way
 * leaves no earlier pass behind; test/xref.test.ts recomputes both splits and checks the committed file.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NODE_INDEXES } from "../../src/prototypes/proto-b/agent.js";
import { renderHits, type ClauseHit } from "../../src/prototypes/proto-b/clause-search.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import type { PolicySection } from "../../src/world/types.js";
import { gitSha, parseArgs } from "../lib/common.js";
import { XREF_MAX, linkedHits, renderWithLinks } from "./xref-lib.js";

export const OUT_DIR = join(REPO_ROOT, "eval/realism/xref-round");
const CITE_FOOTER = "\n\nCite a section as {";
const CLAUSE_NUMBERS = "(the agreement's own clause numbers printed in this section:";

/**
 * Whether `rendered` (a search result) holds the section's whole block: its `[docId section S] heading` line
 * (a linked block's line carries a note after the heading), then, after an optional clause-number line, the
 * full section text, ending the block.
 */
export function blockDelivered(rendered: string, docId: string, s: Pick<PolicySection, "section" | "heading" | "text">): boolean {
  const head = `[${docId} section ${s.section}] ${s.heading}`;
  const starts: number[] = [];
  if (rendered.startsWith(head)) starts.push(0);
  for (let i = rendered.indexOf(`\n\n${head}`); i >= 0; i = rendered.indexOf(`\n\n${head}`, i + 1)) starts.push(i + 2);
  for (const start of starts) {
    const lineEnd = rendered.indexOf("\n", start);
    if (lineEnd < 0) continue;
    const after = rendered.slice(start + head.length, lineEnd);
    if (after !== "" && !after.startsWith(" (linked: ")) continue;
    let body = rendered.slice(lineEnd + 1);
    if (body.startsWith(CLAUSE_NUMBERS)) body = body.slice(body.indexOf("\n") + 1);
    if (body.startsWith(s.text) && (body.length === s.text.length || body.startsWith("\n\n", s.text.length))) return true;
  }
  return false;
}

export type SplitResult = {
  deals: number; checks: number; deciding_sections: number; delivered_off: number; delivered_on: number; gained: string[]; lost: string[];
  checks_with_links: number; linked_sections: number; text_missing: string[]; hits_changed: string[];
  by_check: Record<string, { checks: number; deciding: number; off: number; on: number }>;
  sensitivity_top3: { deciding: number; off: number; on: number; gained: string[] };
  tool_result_chars: { off_mean: number; on_mean: number };
};

export const SPLITS = ["dev", "visible-test"] as const;
export const ARCHIVE_SCHEMA = "clarity-xref-round-synthetic/v1";

export async function measure(split: (typeof SPLITS)[number]): Promise<SplitResult> {
  const world = loadWorld();
  const search = await NODE_INDEXES.clauses(world);
  const deals = loadSplits()[split].deals;
  const s: SplitResult = { deals: deals.length, checks: 0, deciding_sections: 0, delivered_off: 0, delivered_on: 0, gained: [], lost: [], checks_with_links: 0, linked_sections: 0, text_missing: [], hits_changed: [],
    by_check: {}, sensitivity_top3: { deciding: 0, off: 0, on: 0, gained: [] }, tool_result_chars: { off_mean: 0, on_mean: 0 } };
  let offChars = 0, onChars = 0;
  for (const deal of deals) {
    const plan = buildPlan(world, `deal:${deal}`, world.manifest.as_of_date);
    const docId = `policy:${plan.issuer_id}`;
    const policy = world.policy(docId)!;
    const section = (id: string) => policy.sections.find((x) => x.section === id)!;
    for (const c of plan.checks) {
      if (!c.policy_query) continue;
      s.checks++;
      const where = `${deal}/${c.id}`;
      const hits: ClauseHit[] = await search.search(plan.issuer_id, c.policy_query, Math.max(3, c.policy_sections.length));
      const linked = linkedHits(world, hits, XREF_MAX);
      const off = renderHits(hits), on = renderWithLinks(hits, linked);
      offChars += off.length; onChars += on.length;
      const cut = off.lastIndexOf(CITE_FOOTER);
      if (!on.startsWith(cut >= 0 ? off.slice(0, cut) : off)) s.hits_changed.push(where);
      if (linked.length) { s.checks_with_links++; s.linked_sections += linked.length; }
      const listedOff = hits.map((h) => h.section), listedOn = [...listedOff, ...linked.map((h) => h.section)];
      for (const id of listedOff) if (!blockDelivered(off, docId, section(id))) s.text_missing.push(`${where}/${id} (off)`);
      for (const id of listedOn) if (!blockDelivered(on, docId, section(id))) s.text_missing.push(`${where}/${id} (on)`);
      const bc = (s.by_check[c.id] ??= { checks: 0, deciding: 0, off: 0, on: 0 });
      bc.checks++;
      for (const id of c.policy_sections) {
        const dOff = listedOff.includes(id) && blockDelivered(off, docId, section(id));
        const dOn = listedOn.includes(id) && blockDelivered(on, docId, section(id));
        s.deciding_sections++; bc.deciding++;
        if (dOff) { s.delivered_off++; bc.off++; }
        if (dOn) { s.delivered_on++; bc.on++; }
        if (dOn && !dOff) s.gained.push(`${where}/${id}`);
        if (dOff && !dOn) s.lost.push(`${where}/${id}`);
      }
      // Sensitivity: the search tool's default top 3, which is what the model's own searches get.
      const top3 = await search.search(plan.issuer_id, c.policy_query, 3);
      const t3Off = new Set(top3.map((h) => h.section)), t3On = new Set([...t3Off, ...linkedHits(world, top3, XREF_MAX).map((h) => h.section)]);
      for (const id of c.policy_sections) {
        s.sensitivity_top3.deciding++;
        if (t3Off.has(id)) s.sensitivity_top3.off++;
        if (t3On.has(id)) s.sensitivity_top3.on++;
        if (t3On.has(id) && !t3Off.has(id)) s.sensitivity_top3.gained.push(`${where}/${id}`);
      }
    }
  }
  s.tool_result_chars = { off_mean: Math.round(offChars / s.checks), on_mean: Math.round(onChars / s.checks) };
  return s;
}

/** Why the archived agent-level record cannot be the reference: missing, another schema or link count, or a split absent. */
export function archiveProblems(archive: unknown): string[] {
  if (archive === null || typeof archive !== "object") return ["the archived agent-level measure (synthetic.json) is missing: nothing to reproduce"];
  const a = archive as { schema?: unknown; xref_max?: unknown; splits?: Record<string, unknown> | null };
  const p: string[] = [];
  if (a.schema !== ARCHIVE_SCHEMA) p.push(`synthetic.json has schema ${JSON.stringify(a.schema)}, not ${ARCHIVE_SCHEMA}`);
  if (a.xref_max !== XREF_MAX) p.push(`synthetic.json ran ${JSON.stringify(a.xref_max)} linked sections, this measure ${XREF_MAX}`);
  for (const split of SPLITS) if (!a.splits || typeof a.splits[split] !== "object" || a.splits[split] === null) p.push(`synthetic.json has no ${split} split to compare`);
  return p;
}

/** JSON with object keys sorted, so two records compare by content. */
const canon = (v: unknown): string => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const COMPARED = ["deals", "checks", "deciding_sections", "delivered_off", "delivered_on", "gained", "lost", "checks_with_links", "linked_sections", "text_missing", "by_check", "sensitivity_top3"] as const;

/** Problems with a split's result: a changed hit list, missing text, a lost section, no archived record for the split, or a mismatch with it. */
export function problemsOf(split: string, r: Pick<SplitResult, "hits_changed" | "text_missing" | "lost"> & Partial<SplitResult>, archived: unknown): string[] {
  const p: string[] = [];
  if (r.hits_changed.length) p.push(`${split}: keyword hits changed on ${r.hits_changed.join(", ")}`);
  if (r.text_missing.length) p.push(`${split}: section text missing or truncated: ${r.text_missing.join(", ")}`);
  if (r.lost.length) p.push(`${split}: deciding sections lost: ${r.lost.join(", ")}`);
  if (archived === null || typeof archived !== "object") {
    p.push(`${split}: no archived agent-level record to compare: not a reproduction`);
    return p;
  }
  const a = archived as Record<string, unknown>;
  for (const k of COMPARED) if (canon(r[k]) !== canon(a[k])) p.push(`${split}: ${k} ${canon(r[k])} differs from the archived agent-level measure's ${canon(a[k])}`);
  return p;
}

/** Measures the given splits and compares them with the archive (null when synthetic.json is absent): every problem found, and the results. */
export async function reproduce(archive: unknown, which: readonly (typeof SPLITS)[number][] = SPLITS): Promise<{ problems: string[]; splits: Record<string, SplitResult> }> {
  const splits: Record<string, SplitResult> = {};
  const problems = archiveProblems(archive);
  const archived = archive !== null && typeof archive === "object" ? (archive as { splits?: Record<string, unknown> | null }).splits : undefined;
  for (const split of which) {
    const r = await measure(split);
    splits[split] = r;
    problems.push(...problemsOf(split, r, archived?.[split]));
  }
  return { problems, splits };
}

async function main() {
  const { flags } = parseArgs();
  const only = typeof flags.split === "string" ? flags.split : null;
  if (only && !(SPLITS as readonly string[]).includes(only)) { console.error(`--split is one of ${SPLITS.join(", ")}`); process.exit(2); }
  const file = join(OUT_DIR, "synthetic-offline.json");
  if (!only) writeFileSync(file, `${JSON.stringify({ schema: "clarity-xref-round-synthetic-offline/v1", passes: false, problems: ["incomplete: the measure has not finished"] }, null, 1)}\n`);
  const archivePath = join(OUT_DIR, "synthetic.json");
  const archive: unknown = existsSync(archivePath) ? JSON.parse(readFileSync(archivePath, "utf8")) : null;
  const { problems, splits } = await reproduce(archive, SPLITS.filter((x) => !only || x === only));
  for (const [split, r] of Object.entries(splits)) {
    console.log(`${split}: deciding sections delivered off ${r.delivered_off}/${r.deciding_sections}, on ${r.delivered_on} (gained ${r.gained.length}, lost ${r.lost.length}); checks with links ${r.checks_with_links}/${r.checks}; search result mean ${r.tool_result_chars.off_mean} -> ${r.tool_result_chars.on_mean} chars; top 3: ${r.sensitivity_top3.off} -> ${r.sensitivity_top3.on}`);
  }
  for (const p of problems) console.error(p);
  if (!only) {
    writeFileSync(file, `${JSON.stringify({ schema: "clarity-xref-round-synthetic-offline/v1", git_sha: gitSha(), xref_max: XREF_MAX, model_calls: 0, passes: problems.length === 0,
      reproduces: "eval/realism/xref-round/synthetic.json (the agent-level measure, wiring at commit 11bd1cf)", problems, splits }, null, 1)}\n`);
    console.log(`wrote ${file}`);
  }
  if (problems.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
