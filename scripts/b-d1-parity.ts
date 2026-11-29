/**
 * Parity check for B's D1 clause index (the Worker's deployment adapter, src/worker/live-b.ts)
 * against the in-memory node:sqlite index every reported number came from.
 *
 *   npm run b:parity                                          # 12 synthetic policies
 *   CLARITY_REALISM_DIR=/outside/repo npm run b:parity        # plus the 31 real agreements
 *
 * D1 here is wrangler's local D1 (the same workerd and SQLite build as the deployed one), in a
 * fresh state folder under .wrangler/parity-<time>/ (gitignored). Steps:
 *   1. apply the migrations and execute the demo seed SQL (scripts/demo-seed.ts), the same file
 *      the deploy runs remotely; then check the seeded index holds the world's clauses (bIndexSeeded) and open it as the Worker does;
 *   2. run every search_issuer_rules query in the committed B bundles (plan and model queries,
 *      also at limit 8 and in "others" mode) through both indexes: hits, order and scores must match;
 *   3. build B's first model request for every world deal both ways and compare the JSON bytes;
 *   4. with CLARITY_REALISM_DIR set: index the world plus the 31 real agreements on both sides
 *      (ClauseSearch.load) and compare the real questions' queries and the B queries again.
 * Writes the results to --out (default .wrangler/b-d1-parity.json). Exits 1 on any difference.
 * Needs local port binding (workerd), so it does not run inside the Claude Code sandbox.
 * Makes no network calls and no model calls.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getPlatformProxy } from "wrangler";
import type { Db } from "../src/obs/db.js";
import { openNodeDb } from "../src/obs/node-db.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { ClauseSearch } from "../src/prototypes/proto-b/clause-search.js";
import { bIndexSeeded, liveB } from "../src/worker/live-b.js";
import { REPO_ROOT, loadWorld } from "../src/world/load-node.js";
import { bQueries, compareFirstRequests, compareSearch, firstRequests, realCorpus, withPolicies } from "./lib/b-parity.js";
import { parseArgs } from "./lib/common.js";
import { buildSeedDb, seedSql } from "./lib/demo-seed.js";

const { flags } = parseArgs();
const out = resolve(REPO_ROOT, typeof flags.out === "string" ? flags.out : ".wrangler/b-d1-parity.json");
const state = join(REPO_ROOT, ".wrangler", `parity-${Date.now()}`);
mkdirSync(state, { recursive: true });
const wrangler = (args: string[]) => execFileSync("npx", ["wrangler", ...args, "--local", "--persist-to", state], { cwd: REPO_ROOT, stdio: "inherit" });

const world = loadWorld();
const node = () => openNodeDb(":memory:", { migrationsDir: join(REPO_ROOT, "migrations") });

wrangler(["d1", "migrations", "apply", "clarity"]);
const seed = await buildSeedDb();
const seedFile = join(state, "demo-seed.sql");
writeFileSync(seedFile, await seedSql(seed.db, seed.head));
wrangler(["d1", "execute", "clarity", "--file", seedFile, "-y"]);

const proxy = await getPlatformProxy<{ DB: unknown }>({ persist: { path: join(state, "v3") } });
const results: Record<string, unknown> = { at: new Date().toISOString(), d1: "wrangler local D1 (workerd)", node: "node:sqlite :memory:" };
let failed = false;
try {
  const d1 = proxy.env.DB as Db;
  const nodeSearch = await ClauseSearch.load(node(), world);
  const sections = (await d1.prepare("SELECT COUNT(*) AS n FROM policy_sections").first<{ n: number }>())!.n;
  if (!(await bIndexSeeded(d1, world))) throw new Error(`the seeded policy_sections holds ${sections} rows, not the world's clauses`);
  const d1Search = new ClauseSearch(d1);
  const { queries, recorded_calls, bundles } = bQueries();
  const synthetic = await compareSearch(nodeSearch, d1Search, queries);
  results.synthetic = { policies: world.data.policies.length, sections, bundles, recorded_calls, ...synthetic, diffs: synthetic.diffs.slice(0, 50) };
  console.log(`synthetic: ${synthetic.queries} queries from ${recorded_calls} recorded calls in ${bundles} B bundles, ${synthetic.hits} hits, ${synthetic.diffs.length} differences`);
  failed ||= synthetic.diffs.length > 0;

  const deals = world.deals().map((d) => d.deal_id);
  const first = compareFirstRequests(await firstRequests(PROTO_B, world, deals), await firstRequests(liveB(d1), world, deals));
  results.first_requests = first;
  console.log(`first requests: ${first.deals} deals, ${first.bytes} bytes, ${first.diffs.length} differences`);
  failed ||= first.diffs.length > 0 || first.deals !== deals.length;

  const real = realCorpus();
  if (!real) {
    results.real = "not run: CLARITY_REALISM_DIR is unset or has no real-rules/policies.json and questions.json";
    console.log(String(results.real));
  } else {
    const both = withPolicies(world, real.policies);
    const r = await compareSearch(await ClauseSearch.load(node(), both), await ClauseSearch.load(d1, both), [...real.queries, ...queries]);
    results.real = { agreements: real.policies.length, sections: real.policies.reduce((n, p) => n + p.sections.length, 0), ...r, diffs: r.diffs.slice(0, 50) };
    console.log(`real agreements: ${real.policies.length} agreements, ${r.queries} queries, ${r.hits} hits, ${r.diffs.length} differences`);
    failed ||= r.diffs.length > 0;
  }
} finally {
  await proxy.dispose();
}
results.ok = !failed;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(results, null, 1)}\n`);
console.log(`${failed ? "PARITY FAILED" : "parity ok"} -> ${out}`);
process.exit(failed ? 1 : 0);
