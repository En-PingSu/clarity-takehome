/**
 * D1-compatible adapter over node:sqlite, for tests and Node scripts that do not
 * need wrangler's local state. Node-only: never import this from the Worker.
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Db, DbStatement } from "./db.js";

type SqlValue = null | number | bigint | string | Uint8Array;

function toSql(v: unknown): SqlValue {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined is not a supported bind value");
  if (v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw new Error(`D1_TYPE_ERROR: unsupported bind value ${typeof v}`);
}

class NodeStatement implements DbStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly values: SqlValue[] = [],
  ) {}

  bind(...values: unknown[]): DbStatement {
    return new NodeStatement(this.db, this.sql, values.map(toSql));
  }

  private stmt(): StatementSync {
    return this.db.prepare(this.sql);
  }

  async first<T>(): Promise<T | null> {
    const row = this.stmt().get(...this.values);
    return (row as T | undefined) ?? null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.stmt().all(...this.values) as T[] };
  }

  async run(): Promise<unknown> {
    const r = this.stmt().run(...this.values);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }

  runSync(): unknown {
    const s = this.stmt();
    // Statements that return rows (e.g. INSERT ... RETURNING) are read with all().
    if (/\breturning\b/i.test(this.sql)) return { results: s.all(...this.values) };
    const r = s.run(...this.values);
    return { success: true, meta: { changes: Number(r.changes) } };
  }
}

export class NodeDb implements Db {
  constructor(readonly raw: DatabaseSync) {}

  prepare(sql: string): DbStatement {
    return new NodeStatement(this.raw, sql);
  }

  async batch(statements: DbStatement[]): Promise<unknown[]> {
    this.raw.exec("BEGIN");
    try {
      const out = statements.map((s) => (s as NodeStatement).runSync());
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }

  async exec(sql: string): Promise<unknown> {
    this.raw.exec(sql);
    return { success: true };
  }

  close(): void {
    this.raw.close();
  }
}

/** Open a database (":memory:" by default) and optionally apply migrations. */
export function openNodeDb(path = ":memory:", opts: { migrationsDir?: string } = {}): NodeDb {
  const raw = new DatabaseSync(path);
  const db = new NodeDb(raw);
  if (opts.migrationsDir) applyMigrations(db, opts.migrationsDir);
  return db;
}

export function applyMigrations(db: NodeDb, dir: string): void {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) db.raw.exec(readFileSync(join(dir, f), "utf8"));
}
