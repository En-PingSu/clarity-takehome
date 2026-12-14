/**
 * Selects the held-out set's agreements from CUAD v1, before any labelling and without any model
 * (docs/evaluation/heldout-set.md, "Selection").
 *
 *   CLARITY_REALISM_DIR=/outside/repo CUAD_JSON=... OLD_EDGAR_DIR=... npx tsx scripts/realism/heldout/select.ts [--stats]
 *   ... npx tsx scripts/realism/heldout/select.ts --check     # exits 1 if the committed selection differs
 *
 * Rules (fixed here, in this order):
 *  1. Pool: the 510 CUAD contracts minus the 18 the committed 63 questions use.
 *  2. Families, over all 510 CUAD contracts and the 13 committed EDGAR exhibits: two documents are one
 *     family when the same company filed them or their distinctive text overlaps (containment >=
 *     FAMILY_OVERLAP), closed transitively. Exclude every contract whose family holds a committed agreement:
 *     the same template family must not straddle the committed set and the held-out set.
 *  3. Exclude contracts over MAX_CHARS characters (labelling and the router round's whole-policy arm price
 *     by length) or under MIN_CHARS.
 *  4. At most one contract per family is drawn.
 *  5. Strata, from CUAD's lawyer labels only (the labels are never shown to the readers):
 *       coc      - a Change Of Control span;
 *       rofr     - a Rofr/Rofo/Rofn span and no Change Of Control span;
 *       asg_only - an Anti-Assignment span and neither of the above (hard negatives for ROFR and change of control);
 *       bare     - none of the three (tests "none" on assignment).
 *     Each stratum is shuffled with the seed and drawn in order, skipping a contract whose family is
 *     already drawn, until its target count.
 *  6. Split by family: a small smoke split (for the next round's harness check, never measured), then
 *     halves A and B dealt alternately within each stratum. Every question of an agreement, and every
 *     agreement of a family, stays in one split.
 * "Distinctive" shingles are 8-word shingles found in at most DF_MAX contracts of the pool and the
 * committed set together, so shared legal boilerplate does not make two contracts one family.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../lib/common.js";
import { REALISM_REPO_DIR, rng, seedOf } from "../lib.js";
import { htmlToText } from "../segment.js";
import { HELDOUT_REPO_DIR, HELDOUT_SEED, companyKey, cuadAnswers, edgarCompanyKey, loadCuad, seededShuffle, shingles, CUAD_CATEGORY } from "./lib.js";

export const SELECTION_PATH = join(HELDOUT_REPO_DIR, "selection.json");
export const RULES = {
  MAX_CHARS: 100_000,
  MIN_CHARS: 3_000,
  DF_MAX: 8,
  FAMILY_OVERLAP: 0.2,
  TARGETS: { coc: 46, rofr: 16, asg_only: 10, bare: 6 } as Record<string, number>,
  SMOKE: { coc: 3, rofr: 1, asg_only: 1, bare: 1 } as Record<string, number>,
};
type Stratum = "coc" | "rofr" | "asg_only" | "bare";

type Doc = { key: string; text: string; company: string; old: boolean };

function main() {
  const { flags } = parseArgs();
  const cuad = loadCuad();
  const committed = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "real-rules-questions.json"), "utf8")) as { issuers: { issuer_id: string; name: string; source: string }[] };
  const oldCuad = new Set(committed.issuers.filter((i) => i.source === "cuad").map((i) => i.name));
  const oldEdgar = committed.issuers.filter((i) => i.source === "edgar");
  const edgarDir = process.env.OLD_EDGAR_DIR;
  if (!edgarDir) throw new Error("OLD_EDGAR_DIR must name the folder of the committed EDGAR exhibits (the realism downloads/edgar)");
  const filings = (JSON.parse(readFileSync(join(REALISM_REPO_DIR, "edgar-filings.json"), "utf8")) as { filings: { company: string; save_as: string }[] }).filings;
  const edgarFiles = new Set(readdirSync(edgarDir));

  const docs: Doc[] = [];
  for (const c of cuad) docs.push({ key: c.title, text: c.paragraphs[0].context, company: companyKey(c.title), old: oldCuad.has(c.title) });
  for (const f of filings) {
    if (!edgarFiles.has(f.save_as)) throw new Error(`committed EDGAR exhibit missing: ${f.save_as}`);
    docs.push({ key: `EDGAR:${f.company}`, text: htmlToText(readFileSync(join(edgarDir, f.save_as), "utf8")), company: edgarCompanyKey(f.company), old: true });
  }
  if (docs.filter((d) => d.old).length !== oldCuad.size + oldEdgar.length) throw new Error("committed agreements not all found");
  const oldCompanies = new Set(docs.filter((d) => d.old).map((d) => d.company));

  // Distinctive shingles and pairwise containment through an inverted index.
  const sh = docs.map((d) => shingles(d.text));
  const df = new Map<number, number>();
  for (const s of sh) for (const h of s) df.set(h, (df.get(h) ?? 0) + 1);
  const distinct = sh.map((s) => [...s].filter((h) => (df.get(h) ?? 0) <= RULES.DF_MAX));
  const postings = new Map<number, number[]>();
  distinct.forEach((hs, i) => { for (const h of hs) { const p = postings.get(h); if (p) p.push(i); else postings.set(h, [i]); } });
  const overlap = new Map<string, number>();
  for (const p of postings.values()) {
    if (p.length < 2) continue;
    for (let a = 0; a < p.length; a++) for (let b = a + 1; b < p.length; b++) { const k = `${p[a]},${p[b]}`; overlap.set(k, (overlap.get(k) ?? 0) + 1); }
  }
  const containment = (i: number, j: number) => {
    const o = overlap.get(i < j ? `${i},${j}` : `${j},${i}`) ?? 0;
    const m = Math.min(distinct[i].length, distinct[j].length);
    return m ? o / m : 0;
  };
  const neighbours = docs.map(() => [] as { j: number; c: number }[]);
  for (const k of overlap.keys()) {
    const [i, j] = k.split(",").map(Number);
    const c = containment(i, j);
    if (c >= RULES.FAMILY_OVERLAP) { neighbours[i].push({ j, c }); neighbours[j].push({ j: i, c }); }
  }

  // Families over every document (CUAD and the committed EDGAR exhibits): union-find on company and overlap.
  const parent = docs.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const byCompany = new Map<string, number>();
  docs.forEach((d, i) => {
    if (byCompany.has(d.company)) union(i, byCompany.get(d.company)!); else byCompany.set(d.company, i);
    for (const n of neighbours[i]) if (n.c >= RULES.FAMILY_OVERLAP) union(i, n.j);
  });
  const oldRoots = new Set(docs.map((d, i) => (d.old ? find(i) : -1)).filter((r) => r >= 0));
  const familyId = (i: number) => `F-${docs[find(i)].company}`;

  // Exclusions.
  const exclusions: { title: string; reason: string }[] = [];
  const pool: number[] = [];
  docs.forEach((d, i) => {
    if (d.old || d.key.startsWith("EDGAR:")) return;
    if (oldCompanies.has(d.company)) return void exclusions.push({ title: d.key, reason: `same filer as a committed agreement (${d.company})` });
    if (oldRoots.has(find(i))) {
      const via = docs.map((x, j) => ({ x, j })).filter(({ x, j }) => x.old && find(j) === find(i)).map(({ x }) => x.key);
      return void exclusions.push({ title: d.key, reason: `same template family as committed ${via.join("; ")}` });
    }
    if (d.text.length > RULES.MAX_CHARS) return void exclusions.push({ title: d.key, reason: `over ${RULES.MAX_CHARS} characters (${d.text.length})` });
    if (d.text.length < RULES.MIN_CHARS) return void exclusions.push({ title: d.key, reason: `under ${RULES.MIN_CHARS} characters (${d.text.length})` });
    pool.push(i);
  });

  // Strata from CUAD's labels.
  const cuadBy = new Map(cuad.map((c) => [c.title, c]));
  const stratumOf = (i: number): Stratum => {
    const a = cuadAnswers(cuadBy.get(docs[i].key)!);
    const has = (cat: string) => (a.get(cat) ?? []).length > 0;
    if (has(CUAD_CATEGORY.change_of_control)) return "coc";
    if (has(CUAD_CATEGORY.rofr)) return "rofr";
    if (has(CUAD_CATEGORY.assignment)) return "asg_only";
    return "bare";
  };
  const strata = new Map<Stratum, number[]>();
  for (const i of pool) { const s = stratumOf(i); strata.set(s, [...(strata.get(s) ?? []), i]); }

  if (flags.stats) {
    const pairs = [...overlap.keys()].map((k) => { const [i, j] = k.split(",").map(Number); return { i, j, c: containment(i, j) }; }).filter((p) => p.c >= 0.05).sort((a, b) => b.c - a.c);
    console.log(`pool ${pool.length}; excluded ${exclusions.length}`);
    for (const [s, xs] of strata) console.log(`  stratum ${s}: ${xs.length}, families ${new Set(xs.map(familyId)).size}`);
    const bins = [0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.8];
    for (const b of bins) console.log(`  pairs with containment >= ${b}: ${pairs.filter((p) => p.c >= b).length} (with a committed agreement: ${pairs.filter((p) => p.c >= b && (docs[p.i].old || docs[p.j].old)).length})`);
    for (const p of pairs.slice(0, 40)) console.log(`   ${p.c.toFixed(2)}  ${docs[p.i].key.slice(0, 70)}  ~  ${docs[p.j].key.slice(0, 70)}`);
    return;
  }

  // Draw.
  const next = rng(seedOf(HELDOUT_SEED));
  const drawnFamilies = new Set<string>();
  const selected: { i: number; stratum: Stratum }[] = [];
  for (const s of ["coc", "rofr", "asg_only", "bare"] as Stratum[]) {
    const order = seededShuffle(strata.get(s) ?? [], next, (i) => docs[i].key);
    let n = 0;
    for (const i of order) {
      if (n >= RULES.TARGETS[s]) break;
      const f = familyId(i);
      if (drawnFamilies.has(f)) continue;
      drawnFamilies.add(f);
      selected.push({ i, stratum: s });
      n++;
    }
    if (n < RULES.TARGETS[s]) throw new Error(`stratum ${s}: only ${n} families for a target of ${RULES.TARGETS[s]}`);
  }

  // Split by family (one agreement per family drawn, so by agreement here): smoke first, then A/B alternately per stratum.
  const split = new Map<number, string>();
  let turn = 0;
  for (const s of ["coc", "rofr", "asg_only", "bare"] as Stratum[]) {
    const xs = seededShuffle(selected.filter((x) => x.stratum === s).map((x) => x.i), next, (i) => docs[i].key);
    xs.forEach((i, k) => split.set(i, k < RULES.SMOKE[s] ? "smoke" : turn++ % 2 === 0 ? "A" : "B"));
  }

  // Ids in stratum order, then title order within a stratum, so an id says nothing about the split.
  const order: Stratum[] = ["coc", "rofr", "asg_only", "bare"];
  const rows = selected
    .sort((a, b) => order.indexOf(a.stratum) - order.indexOf(b.stratum) || (docs[a.i].key < docs[b.i].key ? -1 : 1))
    .map((x, k) => ({
      issuer_id: `HO-C${String(k + 1).padStart(2, "0")}`,
      title: docs[x.i].key,
      company: docs[x.i].company,
      stratum: x.stratum,
      chars: docs[x.i].text.length,
      family: familyId(x.i),
      family_members: docs.map((d, j) => ({ d, j })).filter(({ j }) => find(j) === find(x.i)).map(({ d }) => d.key).sort(),
      split: split.get(x.i)!,
    }));
  const out = {
    schema: "clarity-realism-heldout-selection/v1",
    seed: HELDOUT_SEED,
    rules: RULES,
    source: "CUAD v1 (The Atticus Project, CC BY 4.0, https://zenodo.org/records/4595826)",
    pool: { cuad_contracts: cuad.length, committed_cuad: oldCuad.size, eligible: pool.length, excluded: exclusions.length, strata: Object.fromEntries(order.map((s) => [s, { eligible: (strata.get(s) ?? []).length, families: new Set((strata.get(s) ?? []).map(familyId)).size, drawn: rows.filter((r) => r.stratum === s).length }])) },
    splits: Object.fromEntries(["smoke", "A", "B"].map((sp) => [sp, rows.filter((r) => r.split === sp).map((r) => r.issuer_id)])),
    agreements: rows,
    exclusions: exclusions.sort((a, b) => (a.title < b.title ? -1 : 1)),
  };
  const text = `${JSON.stringify(out, null, 1)}\n`;
  if (flags.check) {
    if (readFileSync(SELECTION_PATH, "utf8") !== text) { console.error("selection.json differs from what the rules and seed produce"); process.exit(1); }
    console.log("selection matches its rules and seed");
    return;
  }
  writeFileSync(SELECTION_PATH, text);
  console.log(`selected ${rows.length} agreements: ${order.map((s) => `${s} ${rows.filter((r) => r.stratum === s).length}`).join(", ")}; splits ${["smoke", "A", "B"].map((sp) => `${sp} ${out.splits[sp].length}`).join(", ")}; excluded ${exclusions.length}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
