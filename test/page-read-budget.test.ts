import { describe, expect, it } from "vitest";
import type { Db, DbStatement } from "../src/obs/db.js";
import { handle, type Env } from "../src/worker/index.js";
import { buildSeedDb } from "../scripts/lib/demo-seed.js";

/** Counts rows materialized by the D1-compatible interface for one rendered request. */
class CountingDb implements Db {
  rowsRead = 0;
  prepared = 0;
  constructor(private readonly inner: Db) {}
  prepare(sql: string): DbStatement {
    this.prepared++;
    const wrap = (statement: DbStatement): DbStatement => ({
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      first: async <T>() => {
        const row = await statement.first<T>();
        if (row !== null) this.rowsRead++;
        return row;
      },
      all: async <T>() => {
        const result = await statement.all<T>();
        this.rowsRead += result.results.length;
        return result;
      },
      run: () => statement.run(),
    });
    return wrap(this.inner.prepare(sql));
  }
  batch(statements: DbStatement[]) { return this.inner.batch(statements); }
  exec(sql: string) { return this.inner.exec(sql); }
}

describe("seeded replay page read budgets", () => {
  // Ceilings from docs/page-read-budgets.md: below the pre-change count where the change cut reads.
  const ceilings: Record<string, number> = {
    "/": 50,
    "/b/queue": 600,
    "/b/queue?entity=deal%3AD-037": 600,
    "/b/deal-map": 400,
    "/b": 1_500,
    "/monitor": 1_200,
    "/runs": 100,
    "/runs/run-20261129T020312-d5400a": 1_700,
    "/scorecard": 50,
    "/approvals": 100,
  };

  it("keeps every measured page below its documented row ceiling", async () => {
    const { db } = await buildSeedDb();
    const counted = new CountingDb(db);
    const env: Env = { DB: counted, DEMO_MODE: "1" };
    for (const [path, ceiling] of Object.entries(ceilings)) {
      counted.rowsRead = 0;
      const response = await handle(new Request(`http://x${path}`), env);
      expect(response.status, path).toBe(200);
      expect(counted.rowsRead, path).toBeLessThan(ceiling);
    }
  });

  it("the approvals page reads its drafts in one statement when no draft comes from a run with the advisory draft check", async () => {
    const { db } = await buildSeedDb();
    const counted = new CountingDb(db);
    const response = await handle(new Request("http://x/approvals"), { DB: counted, DEMO_MODE: "1" });
    expect(response.status).toBe(200);
    expect(counted.prepared).toBe(1);
  });
});
