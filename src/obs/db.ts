/**
 * The minimal database surface the shared modules use. Cloudflare D1's
 * `D1Database` satisfies it, so the same code runs in the Worker (real D1) and
 * in Node scripts and tests (`openNodeDb`, an adapter over node:sqlite).
 */

export interface DbStatement {
  bind(...values: unknown[]): DbStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface Db {
  prepare(sql: string): DbStatement;
  /** Runs all statements in one transaction (D1 semantics): all or nothing. */
  batch(statements: DbStatement[]): Promise<unknown[]>;
  exec(sql: string): Promise<unknown>;
}

/** Cast a Worker binding to the shared surface. */
export function asDb(binding: unknown): Db {
  return binding as Db;
}
