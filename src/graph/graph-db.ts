/**
 * Graph experiment, store (b): the same graph in an embedded property-graph database,
 * LadybugDB (`@ladybugdb/core`, the maintained fork of Kùzu; in-process, Cypher, prebuilt
 * binaries from npm, no server, no key). Node-only: never import this from the Worker.
 *
 * Schema: Sec(id = "<doc_id>#<section>") and Term(id = "<doc_id>#term:<term>") nodes;
 * CONTAINS, REFERS, AMENDS (Sec to Sec), DEFINES and USES (Sec to Term) relationships.
 * The one-hop query returns the same (section, via, from) rows as the link table's SQL
 * (src/graph/link-table.ts); test/graph.test.ts checks that the two agree.
 */
import lbug from "@ladybugdb/core";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PolicyGraph } from "./extract.js";
import { VIA_ORDER, type Neighbour, type Via } from "./link-table.js";

type Conn = InstanceType<typeof lbug.Connection>;
type Result = Awaited<ReturnType<Conn["query"]>>;

const SCHEMA = [
  "CREATE NODE TABLE Sec(id STRING, doc STRING, section STRING, PRIMARY KEY(id))",
  "CREATE NODE TABLE Term(id STRING, doc STRING, term STRING, PRIMARY KEY(id))",
  "CREATE REL TABLE CONTAINS(FROM Sec TO Sec)",
  "CREATE REL TABLE REFERS(FROM Sec TO Sec)",
  "CREATE REL TABLE AMENDS(FROM Sec TO Sec)",
  "CREATE REL TABLE DEFINES(FROM Sec TO Term)",
  "CREATE REL TABLE USES(FROM Sec TO Term)",
];

const secId = (doc: string, s: string) => `${doc}#${s}`;
const termId = (doc: string, t: string) => `${doc}#term:${t}`;

async function rows(r: Result): Promise<Record<string, unknown>[]> {
  const one = Array.isArray(r) ? r[r.length - 1] : r;
  return (await one.getAll()) as Record<string, unknown>[];
}

// Each branch starts from one primary-key lookup ({id: $id}), run once per hit. Measured on
// this corpus: a `WHERE s.id IN $ids` filter scans every Sec node, so its latency grows with
// the corpus, and `UNWIND $ids AS x MATCH (s {id: x})` was slower still.
const ONE_HOP: [Via, string][] = [
  ["refers", "MATCH (s:Sec {id: $id})-[:REFERS]->(t:Sec)"],
  ["definition", "MATCH (s:Sec {id: $id})-[:USES]->(:Term)<-[:DEFINES]-(t:Sec)"],
  ["used_by", "MATCH (s:Sec {id: $id})-[:DEFINES]->(:Term)<-[:USES]-(t:Sec)"],
  ["child", "MATCH (s:Sec {id: $id})-[:CONTAINS]->(t:Sec)"],
  ["parent", "MATCH (t:Sec)-[:CONTAINS]->(s:Sec {id: $id})"],
  ["amended_by", "MATCH (t:Sec)-[:AMENDS]->(s:Sec {id: $id})"],
  ["amends", "MATCH (s:Sec {id: $id})-[:AMENDS]->(t:Sec)"],
];

export class GraphDb {
  private oneHopStmt: Awaited<ReturnType<Conn["prepare"]>> | null = null;
  private readonly reachStmts = new Map<number, Awaited<ReturnType<Conn["prepare"]>>>();

  private constructor(private readonly db: InstanceType<typeof lbug.Database>, readonly conn: Conn) {}

  /**
   * An in-memory database holding every graph. `bulk: "copy"` (the default) writes the
   * nodes and edges to CSV files in a fresh temporary folder and loads them with COPY FROM,
   * the database's bulk path; `"unwind"` inserts them with parameterised Cypher (UNWIND ...
   * CREATE), which is simpler but grows worse than linearly with the corpus
   * (eval/graph/scale-probe.json).
   */
  static async create(graphs: PolicyGraph[], opts: { bulk?: "copy" | "unwind" } = {}): Promise<GraphDb> {
    const db = new lbug.Database(":memory:");
    const conn = new lbug.Connection(db);
    for (const s of SCHEMA) await conn.query(s);
    const g = new GraphDb(db, conn);
    if ((opts.bulk ?? "copy") === "copy") await g.copyLoad(graphs);
    else await g.load(graphs);
    return g;
  }

  private async copyLoad(graphs: PolicyGraph[]): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "graph-copy-"));
    const csv = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const files: string[] = [];
    const copy = async (table: string, header: string[], rowsOf: string[][]) => {
      const f = join(dir, `${table}.csv`);
      files.push(f);
      writeFileSync(f, `${header.join(",")}\n${rowsOf.map((r) => r.map(csv).join(",")).join("\n")}${rowsOf.length ? "\n" : ""}`);
      if (rowsOf.length) await this.conn.query(`COPY ${table} FROM '${f}' (HEADER=true, QUOTE='"', ESCAPE='"')`);
    };
    try {
      await copy("Sec", ["id", "doc", "section"], graphs.flatMap((g) => g.sections.map((s) => [secId(g.doc_id, s), g.doc_id, s])));
      await copy("Term", ["id", "doc", "term"], graphs.flatMap((g) => g.terms.map((t) => [termId(g.doc_id, t), g.doc_id, t])));
      const edges = graphs.flatMap((g) => g.edges);
      for (const [kind, rel, toTerm] of [["contains", "CONTAINS", false], ["refers", "REFERS", false], ["amends", "AMENDS", false], ["defines", "DEFINES", true], ["uses", "USES", true]] as const) {
        await copy(rel, ["from", "to"], edges.filter((e) => e.kind === kind).map((e) => [secId(e.doc_id, e.src), toTerm ? termId(e.doc_id, e.dst) : secId(e.doc_id, e.dst)]));
      }
    } finally {
      for (const f of files) unlinkSync(f);
      rmdirSync(dir);
    }
  }

  private async unwind(cypher: string, list: Record<string, string>[]): Promise<void> {
    if (!list.length) return;
    const stmt = await this.conn.prepare(cypher);
    // Batches keep each parameter list small.
    for (let i = 0; i < list.length; i += 2_000) await this.conn.execute(stmt, { rows: list.slice(i, i + 2_000) });
  }

  private async load(graphs: PolicyGraph[]): Promise<void> {
    const secs = graphs.flatMap((g) => g.sections.map((s) => ({ id: secId(g.doc_id, s), doc: g.doc_id, section: s })));
    const terms = graphs.flatMap((g) => g.terms.map((t) => ({ id: termId(g.doc_id, t), doc: g.doc_id, term: t })));
    await this.unwind("UNWIND $rows AS r CREATE (:Sec {id: r.id, doc: r.doc, section: r.section})", secs);
    await this.unwind("UNWIND $rows AS r CREATE (:Term {id: r.id, doc: r.doc, term: r.term})", terms);
    const edges = graphs.flatMap((g) => g.edges);
    for (const [kind, rel, toTerm] of [["contains", "CONTAINS", false], ["refers", "REFERS", false], ["amends", "AMENDS", false], ["defines", "DEFINES", true], ["uses", "USES", true]] as const) {
      const list = edges.filter((e) => e.kind === kind).map((e) => ({ a: secId(e.doc_id, e.src), b: toTerm ? termId(e.doc_id, e.dst) : secId(e.doc_id, e.dst) }));
      await this.unwind(`UNWIND $rows AS r MATCH (a:Sec {id: r.a}), (b:${toTerm ? "Term" : "Sec"} {id: r.b}) CREATE (a)-[:${rel}]->(b)`, list);
    }
  }

  async count(): Promise<{ nodes: number; edges: number }> {
    const n = await rows(await this.conn.query("MATCH (n) RETURN count(n) AS c"));
    const e = await rows(await this.conn.query("MATCH ()-[r]->() RETURN count(r) AS c"));
    return { nodes: Number(n[0].c), edges: Number(e[0].c) };
  }

  /** One hop from `hits` (section ids of `docId`), the same rows and order as the link table's oneHop. */
  async oneHop(docId: string, hits: string[]): Promise<Neighbour[]> {
    if (!hits.length) return [];
    this.oneHopStmt ??= await this.conn.prepare(ONE_HOP.map(([via, m]) => `${m} RETURN DISTINCT t.section AS section, '${via}' AS via, s.section AS src`).join(" UNION ALL "));
    const out: Record<string, unknown>[] = [];
    for (const h of new Set(hits)) out.push(...(await rows(await this.conn.execute(this.oneHopStmt, { id: secId(docId, h) }))));
    const pos = new Map(hits.map((h, i) => [h, i]));
    const hitSet = new Set(hits);
    return out
      .map((r) => ({ section: String(r.section), via: r.via as Via, from: String(r.src) }))
      .filter((r) => !hitSet.has(r.section))
      .sort((a, b) => VIA_ORDER.indexOf(a.via) - VIA_ORDER.indexOf(b.via) || pos.get(a.from)! - pos.get(b.from)! || (a.section < b.section ? -1 : a.section > b.section ? 1 : 0));
  }

  /** Sections reachable in 1..depth forward hops over CONTAINS, REFERS and AMENDS, with the fewest hops to each (as the link table's reachable). */
  async reachable(docId: string, start: string[], depth: number): Promise<{ section: string; hops: number }[]> {
    let stmt = this.reachStmts.get(depth);
    if (!stmt) {
      stmt = await this.conn.prepare(`MATCH p = (s:Sec {id: $id})-[:CONTAINS|REFERS|AMENDS*1..${depth}]->(t:Sec) RETURN t.section AS section, min(length(p)) AS hops`);
      this.reachStmts.set(depth, stmt);
    }
    const startSet = new Set(start);
    const best = new Map<string, number>();
    for (const h of startSet) {
      for (const r of await rows(await this.conn.execute(stmt, { id: secId(docId, h) }))) {
        const sec = String(r.section);
        best.set(sec, Math.min(best.get(sec) ?? Infinity, Number(r.hops)));
      }
    }
    return [...best].map(([section, hops]) => ({ section, hops })).filter((r) => !startSet.has(r.section))
      .sort((a, b) => a.hops - b.hops || (a.section < b.section ? -1 : a.section > b.section ? 1 : 0));
  }

  /** Run any Cypher statement (used by the deal-side probe, which adds its own tables). */
  async cypher(statement: string, params?: Record<string, unknown>): Promise<Record<string, unknown>[]> {
    if (!params) return rows(await this.conn.query(statement));
    const stmt = await this.conn.prepare(statement);
    return rows(await this.conn.execute(stmt, params as never));
  }

  async close(): Promise<void> {
    await this.conn.close();
    await this.db.close();
  }
}
