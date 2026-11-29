/**
 * The demo's D1 seed (docs/deploy.md): the world's policy clauses (FTS5) and link table,
 * a fixed set of committed run bundles, and their scorecards, written as one SQL file for
 * `wrangler d1 execute <db> --remote --file <out>`.
 *
 * How: a fresh in-memory database gets the shared migrations, the clauses and links, and
 * every chosen bundle's events replayed through the D1 sink, in a fixed order, exactly as
 * `npm run db:load` builds local D1. Every row is then dumped as INSERT OR IGNORE. The
 * same bundles give the same rows (ids, event seqs, audit seqs and hashes), so running the
 * file again changes nothing.
 *
 * Guard: the file opens with a check that the remote audit_log is either empty or already
 * holds this seed's audit head (same seq, same hash). Anything else (a different seed, or
 * live runs before the first seed) stops the file at its first statement with
 * "malformed JSON", before any row is written.
 *
 * Sources: only eval/runs/ and eval/holdout/<set>/runs/ (committed bundles) and
 * eval/scorecards/, eval/holdout/<set>/scorecards/. Nothing from data/clarity-verify,
 * no answer key, no holdout world, no canary.
 */
import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { auditHead } from "../../src/obs/audit.js";
import type { Db } from "../../src/obs/db.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { D1Sink } from "../../src/obs/recorder.js";
import { buildPolicyGraph } from "../../src/graph/extract.js";
import { loadLinks } from "../../src/graph/link-table.js";
import { REPO_ROOT, loadWorld } from "../../src/world/load-node.js";
import { loadBundle } from "./common.js";

const H1 = "eval/holdout/holdout-1-freeze-2026-11-28";
const H2 = "eval/holdout/holdout-2-2026-11-29";

/** The recorded runs the demo replays, with why each is there. Paths are relative to the repo root. */
export const DEMO_RUNS: { path: string; why: string }[] = [
  { path: "eval/runs/run-20261128T055037-5fbc75", why: "rules baseline, visible-test (scorecard column)" },
  { path: "eval/runs/run-20261128T054914-a4691c", why: "A a-v2, visible-test repeat 1" },
  { path: "eval/runs/run-20261128T055322-667bab", why: "A a-v2, visible-test repeat 2" },
  { path: "eval/runs/run-20261128T055720-9d2c6b", why: "A a-v2, visible-test repeat 3" },
  { path: "eval/runs/run-20261129T020312-d5400a", why: "B b-v4 (the submission), visible-test repeat 1" },
  { path: "eval/runs/run-20261129T021151-184a84", why: "B b-v4, visible-test repeat 2" },
  { path: "eval/runs/run-20261129T022041-80a548", why: "B b-v4, visible-test repeat 3" },
  { path: "eval/runs/run-20261128T054529-5bd3dc", why: "C c-v2, visible-test repeat 1" },
  { path: "eval/runs/run-20261128T054757-c53b7e", why: "C c-v2, visible-test repeat 2" },
  { path: "eval/runs/run-20261128T055024-936398", why: "C c-v2, visible-test repeat 3" },
  { path: `${H1}/runs/run-20261129T042024-36a074`, why: "first holdout: baseline" },
  { path: `${H1}/runs/run-20261129T042039-3d7df5`, why: "first holdout: B-mock" },
  { path: `${H1}/runs/run-20261129T042258-c3e7cd`, why: "first holdout: A" },
  { path: `${H1}/runs/run-20261129T043359-5d503a`, why: "first holdout: B" },
  { path: `${H2}/runs/run-20261129T064356-0dd53a`, why: "second holdout: baseline" },
  { path: `${H2}/runs/run-20261129T064359-2e59dd`, why: "second holdout: B-mock" },
  { path: `${H2}/runs/run-20261129T064511-2296ec`, why: "second holdout: A" },
  { path: `${H2}/runs/run-20261129T064707-b73d7f`, why: "second holdout: B" },
];

/** Scorecards shown on /scorecard: name (as the page lists it) and committed JSON path. */
export const DEMO_SCORECARDS: { name: string; path: string }[] = [
  { name: "ts-visible-test", path: "eval/scorecards/ts-visible-test.json" },
  { name: "cc-visible-test", path: "eval/scorecards/cc-visible-test.json" },
  { name: "holdout-1-ts", path: `${H1}/scorecards/ts-holdout.json` },
  { name: "holdout-2-ts", path: `${H2}/scorecards/ts-holdout.json` },
];

/** Tables dumped, in an order that satisfies the foreign keys (runs before approvals and so on). */
export const SEED_TABLES = ["policy_sections", "policy_links", "runs", "entity_runs", "model_calls", "tool_calls", "verifier_checks", "findings", "drafts", "decisions", "events", "audit_log", "scorecards"] as const;

const ALLOWED_ROOTS = ["eval/runs", "eval/holdout", "eval/scorecards"];

/** Refuse any source outside the committed results folders (never data/clarity-verify, never a key). */
export function assertSeedSource(rel: string): string {
  const abs = resolve(REPO_ROOT, rel);
  const r = relative(REPO_ROOT, abs).split(sep).join("/");
  const ok = ALLOWED_ROOTS.some((root) => r === root || r.startsWith(`${root}/`)) && !r.split("/").includes("..") && !/answer-key|clarity-verify|canary/i.test(r);
  if (!ok) throw new Error(`demo seed refuses source outside ${ALLOWED_ROOTS.join(", ")}: ${rel}`);
  return abs;
}

/** Build the seed database in memory. Deterministic for a fixed DEMO_RUNS / DEMO_SCORECARDS. */
export async function buildSeedDb(opts: { runs?: typeof DEMO_RUNS; scorecards?: typeof DEMO_SCORECARDS } = {}): Promise<{ db: Db; runs: number; head: { seq: number; hash: string } }> {
  const db = openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });
  const world = loadWorld();
  const stmts = [];
  for (const p of world.data.policies) for (const s of p.sections) {
    stmts.push(db.prepare("INSERT INTO policy_sections (doc_id, issuer_id, section, heading, text) VALUES (?, ?, ?, ?, ?)").bind(p.doc_id, p.issuer_id, s.section, s.heading, s.text));
  }
  stmts.push(db.prepare("INSERT INTO policy_sections_fts(policy_sections_fts) VALUES ('rebuild')"));
  await db.batch(stmts);
  await loadLinks(db, world.data.policies.map((p) => buildPolicyGraph(p)));

  const runs = opts.runs ?? DEMO_RUNS;
  let loaded = 0;
  let lastEnd = "";
  for (const r of runs) {
    const b = loadBundle(assertSeedSource(r.path));
    if (b.run.status === "running") throw new Error(`${r.path}: run never ended; not seeding it`);
    const sink = new D1Sink(db);
    for (const e of b.events) await sink.write(e);
    await sink.flush();
    const end = b.events.at(-1)?.ts ?? "";
    if (end > lastEnd) lastEnd = end;
    loaded++;
  }
  for (const sc of opts.scorecards ?? DEMO_SCORECARDS) {
    const json = readFileSync(assertSeedSource(sc.path), "utf8");
    JSON.parse(json); // a broken file fails here, not on the page
    await db.prepare("INSERT INTO scorecards (scorecard_id, created_at, name, json) VALUES (?, ?, ?, ?)").bind(`seed-${sc.name}`, lastEnd || "1970-01-01T00:00:00.000Z", sc.name, json).run();
  }
  return { db, runs: loaded, head: await auditHead(db) };
}

export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`cannot write non-finite number ${v} as SQL`);
    return String(v);
  }
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string") return `'${v.replace(/'/g, "''")}'`;
  throw new Error(`cannot write ${typeof v} as SQL`);
}

/** The guard statement: passes on an empty audit_log or one that already holds this seed's head; otherwise json() raises "malformed JSON" and the file stops. */
export function guardSql(head: { seq: number; hash: string }): string {
  return `SELECT json(CASE WHEN NOT EXISTS (SELECT 1 FROM audit_log) OR EXISTS (SELECT 1 FROM audit_log WHERE seq = ${head.seq} AND hash = ${sqlLiteral(head.hash)}) THEN '{}' ELSE 'demo seed refused: audit_log holds a different history; see docs/deploy.md' END) AS demo_seed_guard;`;
}

/** Dump the seed database as idempotent SQL. */
export async function seedSql(db: Db, head: { seq: number; hash: string }): Promise<string> {
  const out: string[] = [
    "-- Demo seed generated by scripts/demo-seed.ts. Apply with:",
    "--   npx wrangler d1 execute clarity-demo --env demo --remote --file <this file>",
    `-- audit head after seeding: seq ${head.seq} ${head.hash}`,
    guardSql(head),
  ];
  for (const t of SEED_TABLES) {
    const { results } = await db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all<Record<string, unknown>>();
    for (const row of results) {
      const cols = Object.keys(row);
      out.push(`INSERT OR IGNORE INTO ${t} (${cols.join(", ")}) VALUES (${cols.map((c) => sqlLiteral(row[c])).join(", ")});`);
    }
    if (t === "policy_sections") out.push("INSERT INTO policy_sections_fts(policy_sections_fts) VALUES ('rebuild');");
  }
  return `${out.join("\n")}\n`;
}
