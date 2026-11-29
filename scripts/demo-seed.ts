/**
 * Write the demo's D1 seed as one SQL file (docs/deploy.md, step 2.5):
 *
 *   npm run demo:seed -- --out .wrangler/demo-seed.sql
 *   npx wrangler d1 execute clarity-demo --env demo --remote --file .wrangler/demo-seed.sql
 *
 * The file holds the world's policy clauses and link table, the recorded runs in
 * scripts/lib/demo-seed.ts (DEMO_RUNS) and their scorecards, as INSERT OR IGNORE rows.
 * Running it twice changes nothing. Makes no network calls and needs no account.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEMO_RUNS, buildSeedDb, seedSql } from "./lib/demo-seed.js";
import { parseArgs } from "./lib/common.js";
import { REPO_ROOT } from "../src/world/load-node.js";

const { flags } = parseArgs();
const out = resolve(REPO_ROOT, typeof flags.out === "string" ? flags.out : ".wrangler/demo-seed.sql");
const { db, runs, head } = await buildSeedDb();
const sql = await seedSql(db, head);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, sql);
console.log(`demo seed: ${runs} of ${DEMO_RUNS.length} recorded runs, ${sql.split("\n").length - 1} lines, ${(sql.length / 1e6).toFixed(1)} MB -> ${out}`);
console.log(`audit head after seeding: seq ${head.seq} ${head.hash.slice(0, 16)}`);
