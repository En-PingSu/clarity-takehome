/**
 * Load the local D1 database used by `npm run dev`:
 *   - issuer policy clauses into policy_sections (+ FTS5 index) for B's retrieval;
 *   - every run bundle in runs/ not yet loaded (events replayed through the D1 sink,
 *     so tables and the audit chain are built exactly as a live run would);
 *   - scorecards from eval/scorecards/*.json.
 * Run `npm run db:migrate` first.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditHead } from "../src/obs/audit.js";
import { D1Sink } from "../src/obs/recorder.js";
import { REPO_ROOT, loadWorld } from "../src/world/load-node.js";
import { withLocalD1 } from "./lib/d1.js";
import { listBundles, loadBundle } from "./lib/common.js";

await withLocalD1(async (db) => {
  const world = loadWorld();
  const stmts = [db.prepare("DELETE FROM policy_sections")];
  for (const p of world.data.policies) for (const s of p.sections) {
    stmts.push(db.prepare("INSERT INTO policy_sections (doc_id, issuer_id, section, heading, text) VALUES (?, ?, ?, ?, ?)").bind(p.doc_id, p.issuer_id, s.section, s.heading, s.text));
  }
  stmts.push(db.prepare("INSERT INTO policy_sections_fts(policy_sections_fts) VALUES ('rebuild')"));
  await db.batch(stmts);
  console.log(`policy_sections: ${stmts.length - 2} clauses indexed (FTS5)`);

  let loaded = 0;
  for (const dir of listBundles()) {
    const b = loadBundle(dir);
    const exists = await db.prepare("SELECT 1 AS x FROM runs WHERE run_id = ?").bind(b.run.run_id).first();
    if (exists || b.run.status === "running") continue;
    const sink = new D1Sink(db);
    for (const e of b.events) await sink.write(e);
    await sink.flush();
    loaded++;
  }
  console.log(`runs: ${loaded} new run bundle(s) loaded`);

  const dir = join(REPO_ROOT, "eval/scorecards");
  let cards = 0;
  if (existsSync(dir)) for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const json = readFileSync(join(dir, f), "utf8");
    const name = f.replace(/\.json$/, "");
    const prev = await db.prepare("SELECT json FROM scorecards WHERE name = ? ORDER BY created_at DESC LIMIT 1").bind(name).first<{ json: string }>();
    if (prev?.json === json) continue;
    await db.prepare("INSERT INTO scorecards (scorecard_id, created_at, name, json) VALUES (?, ?, ?, ?)").bind(`${name}-${Date.now()}`, new Date().toISOString(), name, json).run();
    cards++;
  }
  console.log(`scorecards: ${cards} new`);
  const head = await auditHead(db);
  console.log(`audit head: seq ${head.seq} ${head.hash.slice(0, 16)}`);
});
