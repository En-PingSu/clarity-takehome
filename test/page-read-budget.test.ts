import { describe, expect, it } from "vitest";
import type { Db, DbStatement } from "../src/obs/db.js";
import { handle, type Env } from "../src/worker/index.js";
import { buildSeedDb } from "../scripts/lib/demo-seed.js";

/** Counts rows materialized by the D1-compatible interface for one rendered request. */
class CountingDb implements Db {
  rowsRead = 0;
  constructor(private readonly inner: Db) {}
  prepare(sql: string): DbStatement {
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
  it("keeps every measured page below 2,000 materialized D1 rows", async () => {
    const { db } = await buildSeedDb();
    const counted = new CountingDb(db);
    const env: Env = { DB: counted, DEMO_MODE: "1" };
    const trace = "run-20261129T020312-d5400a";
    const pages = [
      "/",
      "/b/queue",
      "/b/queue?entity=deal%3AD-037",
      "/b/deal-map",
      "/b",
      "/monitor",
      "/runs",
      `/runs/${trace}`,
      "/scorecard",
    ];
    const measured: Record<string, number> = {};
    for (const path of pages) {
      counted.rowsRead = 0;
      const response = await handle(new Request(`http://x${path}`), env);
      expect(response.status, path).toBe(200);
      measured[path] = counted.rowsRead;
      expect(counted.rowsRead, path).toBeLessThan(2_000);
    }
    // This assertion makes the measurements useful in failed-test output without
    // coupling the behavior to a particular query plan.
    expect(measured).toMatchObject({ "/": expect.any(Number), "/b/queue": expect.any(Number), "/runs": expect.any(Number) });
  });
});
