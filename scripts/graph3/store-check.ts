/**
 * Round 3, the store question (docs/evaluation/graph-round3-prereg.md, "Decision rule"): can the
 * deciding queries run as SQL on a link table, as D1 would hold it? Loads the graph's resolved
 * edges (code-built and Haiku-built) into node:sqlite and answers every case in SQL:
 *   - 6.2: control ancestors of the buyer and of each named competitor, up to 4 hops, by a
 *     recursive CTE; a shared ancestor (either one included) is a path;
 *   - 3.1: the 50 percent rule as a fixpoint. SQLite does not allow aggregates in a recursive
 *     CTE, so each round is one INSERT ... SELECT ... GROUP BY ... HAVING SUM(equity) >= 50,
 *     repeated by code until it adds no row (rounds are bounded by the chain length).
 * Compares each verdict with EntityGraph.query and times both. No model call.
 *
 *   R3_DIR=... npx tsx scripts/graph3/store-check.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AS_OF, type Fixture } from "./fixture.js";
import { codeEdges, EntityGraph, norm, Sources, type Edge } from "./lib.js";

const dir = process.env.R3_DIR!;
const fx = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture;
const src = new Sources(fx);
const llm = (JSON.parse(readFileSync(join(dir, "llm-edges.json"), "utf8")) as { edges: Edge[] }).edges;
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

function sqlStore(g: EntityGraph) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE link (src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, pct REAL, date TEXT, source_id TEXT NOT NULL, quote TEXT NOT NULL);
    CREATE INDEX link_dst ON link(dst); CREATE INDEX link_src ON link(src);
    CREATE TABLE restricted (org TEXT PRIMARY KEY, round INTEGER NOT NULL);`);
  const ins = db.prepare("INSERT INTO link VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const e of g.edges) ins.run(e.from, e.to, e.kind, e.pct ?? null, e.date ?? null, e.src, e.quote);
  // As of a date: which edges control, and how much equity each carries (the same rules as lib.ts).
  db.exec(`CREATE VIEW ctl AS SELECT src, dst FROM link WHERE kind IN ('wholly', 'control') OR (kind = 'holding' AND pct > 50)
      OR (kind = 'divested' AND date > '${AS_OF}') OR (kind = 'pending' AND date <= '${AS_OF}');
    CREATE VIEW eq AS SELECT src, dst, CASE WHEN kind = 'divested' THEN (CASE WHEN date > '${AS_OF}' THEN 100 ELSE 0 END)
      WHEN kind = 'pending' THEN 0 ELSE COALESCE(pct, 0) END AS equity FROM link;`);
  const anc = db.prepare(`WITH RECURSIVE a(org, hops) AS (SELECT ?, 0 UNION SELECT ctl.src, a.hops + 1 FROM a JOIN ctl ON ctl.dst = a.org WHERE a.hops < 4)
    SELECT DISTINCT org FROM a`);
  const meet = db.prepare(`WITH RECURSIVE a(org, hops) AS (SELECT ?, 0 UNION SELECT ctl.src, a.hops + 1 FROM a JOIN ctl ON ctl.dst = a.org WHERE a.hops < 4),
    c(org, hops) AS (SELECT ?, 0 UNION SELECT ctl.src, c.hops + 1 FROM c JOIN ctl ON ctl.dst = c.org WHERE c.hops < 4)
    SELECT COUNT(*) AS n FROM (SELECT org FROM a INTERSECT SELECT org FROM c)`);
  const seed = db.prepare("INSERT OR IGNORE INTO restricted VALUES (?, 0)");
  const step = db.prepare(`INSERT INTO restricted SELECT eq.dst, ? FROM eq JOIN restricted r ON r.org = eq.src
    WHERE eq.dst NOT IN (SELECT org FROM restricted) GROUP BY eq.dst HAVING SUM(eq.equity) >= 50`);
  return {
    db, anc,
    competitor(buyer: string, competitors: string[]): boolean { return competitors.some((c) => (meet.get(buyer, c) as { n: number }).n > 0); },
    restrictedSet(listed: string[]): { set: Set<string>; rounds: number } {
      db.exec("DELETE FROM restricted");
      for (const o of listed) seed.run(o);
      let rounds = 0;
      for (let r = 1; ; r++) { const ch = step.run(r).changes; if (!ch) break; rounds = r; }
      return { set: new Set((db.prepare("SELECT org FROM restricted").all() as { org: string }[]).map((x) => x.org)), rounds };
    },
  };
}

const out: Record<string, unknown> = {};
for (const [name, edges] of [["graph (code edges)", codeEdges(src).edges], ["graph-llm (Haiku edges)", llm]] as const) {
  const g = new EntityGraph(src, edges as Edge[]);
  const s = sqlStore(g);
  const listed = fx.list.filter((e) => e.listed <= AS_OF && (!e.removed || e.removed > AS_OF)).map((e) => src.orgByName.get(norm(e.name))).filter((x): x is string => Boolean(x));
  let agree = 0;
  const disagree: string[] = [];
  const msSql: number[] = [], msTs: number[] = [];
  let maxRounds = 0;
  for (const c of fx.cases) {
    let tsKind = "";
    let t = performance.now();
    for (let i = 0; i < 20; i++) tsKind = g.query(c).kind;
    msTs.push((performance.now() - t) / 20);
    let sqlKind = "";
    t = performance.now();
    for (let i = 0; i < 20; i++) {
      const comps = g.competitorNames(c.issuer_id).map((n) => src.orgByName.get(norm(n))).filter((x): x is string => Boolean(x));
      if (s.competitor(c.buyer_org, comps)) sqlKind = "competitor";
      else { const r = s.restrictedSet(listed); maxRounds = Math.max(maxRounds, r.rounds); sqlKind = r.set.has(c.buyer_org) ? "restricted" : "none"; }
    }
    msSql.push((performance.now() - t) / 20);
    if (sqlKind === tsKind) agree++; else disagree.push(`${c.case_id} ${c.kind}: code ${tsKind}, sql ${sqlKind}`);
  }
  out[name] = { edges: g.edges.length, cases: fx.cases.length, agree, disagree, fixpoint_rounds_max: maxRounds, ms_sql_p50: Number(pct(msSql, 50).toFixed(3)), ms_sql_p95: Number(pct(msSql, 95).toFixed(3)), ms_code_p50: Number(pct(msTs, 50).toFixed(3)), ms_code_p95: Number(pct(msTs, 95).toFixed(3)) };
  s.db.close();
}
writeFileSync(join(dir, "store-check.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 1));
