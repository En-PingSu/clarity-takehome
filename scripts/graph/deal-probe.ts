/**
 * Graph experiment, deal side (a demonstration, not a measurement): the banned-buyer rule
 * (T9 under a "no Transfer to a competitor or any affiliate of a competitor" clause) as a
 * two-hop link, in both stores.
 *
 *   npx tsx scripts/graph/deal-probe.ts          # writes eval/graph/deal-probe.json
 *
 * Links, all built by code from the synthetic world (data/world), each with its verbatim
 * source text checked by the shared verifier's quoteProblems:
 *   deal  -buyer->        party    deals.json buyer_id
 *   party -is->           org      the party's own name
 *   party -affiliate_of-> org      parties.json affiliation ("wholly owned subsidiary of X")
 *   org   -affiliate_of-> org      (none in this world; the traversal allows a chain up to 4)
 *   section -names_competitor-> org   policy text "competitors include X"
 * Query: a deal whose buyer reaches, through is / affiliate_of links, an org that a section of
 * the deal's own issuer policy names as a competitor. SQL: a recursive CTE over the link table.
 * Cypher: a variable-length match in LadybugDB. The answer keys are read only to count how
 * the flags line up with the T9 labels that cite a competitor clause; nothing is fed back.
 */
import lbug from "@ladybugdb/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoteProblems } from "../../src/findings/evidence.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { ANSWER_KEY_DIR, REPO_ROOT, loadAnswerKey, loadWorldData } from "../../src/world/load-node.js";

const w = loadWorldData();
interface Link { src: string; rel: string; dst: string; quote: string | null; source: string }
const links: Link[] = [];
const orgId = (name: string) => `org:${name.replace(/\s+/g, " ").replace(/[.,]+$/, "").trim().toLowerCase()}`;
let rejected = 0;
const add = (l: Link, text?: string) => {
  if (l.quote !== null && text !== undefined && quoteProblems(text, l.quote).length) { rejected++; return; }
  links.push(l);
};

for (const d of w.deals) {
  links.push({ src: `deal:${d.deal_id}`, rel: "buyer", dst: `party:${d.buyer_id}`, quote: null, source: `deal:${d.deal_id} buyer_id` });
  links.push({ src: `deal:${d.deal_id}`, rel: "governed_by", dst: w.issuers.find((i) => i.issuer_id === d.issuer_id)!.policy_doc_id, quote: null, source: `deal:${d.deal_id} issuer_id` });
}
const AFFIL = /(?:subsidiary|affiliate|controlled by|owned by|portfolio company)\s+(?:of\s+)?([A-Z][^;]+?)\.?$/;
for (const p of w.parties) {
  links.push({ src: `party:${p.party_id}`, rel: "is", dst: orgId(p.name), quote: null, source: `party:${p.party_id} name` });
  const m = p.affiliation ? AFFIL.exec(p.affiliation) : null;
  if (m) add({ src: `party:${p.party_id}`, rel: "affiliate_of", dst: orgId(m[1]), quote: `affiliation: ${p.affiliation}`, source: `party:${p.party_id}` }, `affiliation: ${p.affiliation}`);
}
const COMPETITORS = /competitors include ([A-Z][^;]+?)(?:,\s*and any entity|\.\s|\.$)/g;
for (const pol of w.policies) for (const s of pol.sections) {
  for (const m of s.text.matchAll(COMPETITORS)) {
    add({ src: `${pol.doc_id}#${s.section}`, rel: "names_competitor", dst: orgId(m[1]), quote: m[0], source: `${pol.doc_id} section ${s.section}` }, s.text);
  }
}

// ---- store (a): link table + recursive CTE ------------------------------------------------------
const db = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
await db.exec("CREATE TABLE entity_links (src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, quote TEXT, source TEXT NOT NULL)");
await db.batch(links.map((l) => db.prepare("INSERT INTO entity_links VALUES (?, ?, ?, ?, ?)").bind(l.src, l.rel, l.dst, l.quote, l.source)));
const SQL = `WITH RECURSIVE up(deal, node, hops, path) AS (
    SELECT l.src, l.dst, 0, l.dst FROM entity_links l WHERE l.rel = 'buyer'
    UNION
    SELECT up.deal, l.dst, up.hops + 1, up.path || ' -' || l.rel || '-> ' || l.dst
      FROM up JOIN entity_links l ON l.src = up.node AND l.rel IN ('is', 'affiliate_of') WHERE up.hops < 4
  )
  SELECT up.deal AS deal, c.src AS section, up.hops + 1 AS hops, up.path || ' <-names_competitor- ' || c.src AS path
    FROM up
    JOIN entity_links g ON g.src = up.deal AND g.rel = 'governed_by'
    JOIN entity_links c ON c.rel = 'names_competitor' AND c.dst = up.node AND c.src LIKE g.dst || '#%'
   ORDER BY deal, hops`;
let t = performance.now();
const { results: sqlRows } = await db.prepare(SQL).all<{ deal: string; section: string; hops: number; path: string }>();
const sqlMs = performance.now() - t;

// ---- store (b): LadybugDB ------------------------------------------------------------------------------
const gdb = new lbug.Database(":memory:");
const conn = new lbug.Connection(gdb);
const q = async (s: string, params?: Record<string, unknown>) => {
  const r = params ? await conn.execute(await conn.prepare(s), params as never) : await conn.query(s);
  return (await (Array.isArray(r) ? r[r.length - 1] : r).getAll()) as Record<string, unknown>[];
};
await q("CREATE NODE TABLE N(id STRING, PRIMARY KEY(id))");
for (const rel of ["BUYER", "GOVERNED_BY", "IS", "AFFILIATE_OF", "NAMES_COMPETITOR"]) await q(`CREATE REL TABLE ${rel}(FROM N TO N)`);
const nodes = [...new Set(links.flatMap((l) => [l.src, l.dst, ...(l.rel === "names_competitor" ? [l.src.split("#")[0]] : [])]))];
await q("UNWIND $rows AS r CREATE (:N {id: r})", { rows: nodes });
for (const l of links) await q(`MATCH (a:N {id: $a}), (b:N {id: $b}) CREATE (a)-[:${l.rel.toUpperCase()}]->(b)`, { a: l.src, b: l.dst });
t = performance.now();
const cyRows = await q(`MATCH (d:N)-[:BUYER]->(:N)-[:IS|AFFILIATE_OF*1..4]->(o:N)<-[:NAMES_COMPETITOR]-(s:N), (d)-[:GOVERNED_BY]->(pol:N)
  WHERE starts_with(s.id, pol.id + '#') RETURN DISTINCT d.id AS deal, s.id AS section ORDER BY deal`);
const cyMs = performance.now() - t;
await conn.close();
await gdb.close();

// ---- line up with the keys (counts only) -----------------------------------------------------------
const competitorClauseLabels: string[] = [];
for (const split of ["dev", "visible-test"]) {
  const key = loadAnswerKey(join(ANSWER_KEY_DIR, split, "labels_ts.json")) as unknown as { labels: { entity: string; issue_type: string; gold_citations: { doc_id: string; section: string }[] | null }[] };
  for (const l of key.labels) {
    if (l.issue_type !== "T9") continue;
    const cited = (l.gold_citations ?? []).map((c) => `${c.doc_id}#${c.section}`);
    if (cited.some((c) => links.some((x) => x.rel === "names_competitor" && x.src === c))) competitorClauseLabels.push(l.entity);
  }
}
const flagged = [...new Set(sqlRows.map((r) => r.deal))];
const nameOnly = w.deals.filter((d) => {
  const buyer = orgId(w.parties.find((p) => p.party_id === d.buyer_id)!.name);
  return links.some((l) => l.rel === "names_competitor" && l.dst === buyer);
}).length;
const out = {
  links: links.length, by_rel: Object.fromEntries([...new Set(links.map((l) => l.rel))].map((r) => [r, links.filter((l) => l.rel === r).length])), quote_rejected: rejected,
  competitor_clauses: links.filter((l) => l.rel === "names_competitor").map((l) => ({ section: l.src, org: l.dst, quote: l.quote })),
  deals: w.deals.length, flagged_sql: flagged.length, flagged_cypher: cyRows.length, stores_agree: JSON.stringify(flagged) === JSON.stringify(cyRows.map((r) => r.deal)),
  paths: sqlRows.map((r) => ({ hops: r.hops, path: r.path, section: r.section })),
  t9_labels_citing_a_competitor_clause: competitorClauseLabels.length,
  flagged_that_carry_such_a_label: flagged.filter((d) => competitorClauseLabels.includes(d)).length,
  flagged_by_buyer_name_alone: nameOnly,
  query_ms: { sql: Math.round(sqlMs * 1000) / 1000, cypher: Math.round(cyMs * 1000) / 1000 },
};
mkdirSync(join(REPO_ROOT, "eval/graph"), { recursive: true });
writeFileSync(join(REPO_ROOT, "eval/graph/deal-probe.json"), `${JSON.stringify({ schema: "clarity-graph-deal-probe/v1", note: "A demonstration on the synthetic world: one positive exists. Query times are one cold run in-process (the Cypher time includes compiling the query).", ...out }, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
