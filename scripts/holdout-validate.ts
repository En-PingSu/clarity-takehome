/**
 * Validate a holdout authored from docs/DATA_SPEC.md, without running any agent:
 *   - world fragments merge cleanly into the frozen world (no id collisions, references resolve);
 *   - every label's gold evidence and gold citations pass the shared verifier;
 *   - the oracle (findings built from the key) scores 100% and every cheater near zero, except the
 *     documented known holes (types-only copier, citation shotgun), which may score well above zero.
 *
 *   CLARITY_HOLDOUT_DIR=/path/outside/repo npm run holdout:validate
 *   npm run holdout:validate -- --dir eval/examples/holdout-format   # the in-repo format example
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkFinding } from "../src/findings/evidence.js";
import { CHEATERS, cheaterBundles, validationVerdict } from "../src/scorer/cheaters.js";
import { scoreRun } from "../src/scorer/score.js";
import { holdoutDir } from "../src/world/holdout.js";
import { REPO_ROOT, loadAnswerKey, loadFragments, loadWorldData } from "../src/world/load-node.js";
import { World, mergeWorld } from "../src/world/world.js";
import { parseArgs } from "./lib/common.js";

const { flags } = parseArgs();
const dir = typeof flags.dir === "string" ? resolve(REPO_ROOT, flags.dir) : holdoutDir();
const world = new World(mergeWorld(loadWorldData(), ...loadFragments(join(dir, "world"))));
const problems: string[] = [];
for (const d of world.deals()) {
  for (const pid of [d.buyer_id, d.seller_id]) if (!world.party(pid)) problems.push(`${d.deal_id}: unknown party ${pid}`);
  if (!world.issuer(d.issuer_id)) problems.push(`${d.deal_id}: unknown issuer ${d.issuer_id}`);
  if (!world.policy(d.issuer_id)) problems.push(`${d.deal_id}: issuer ${d.issuer_id} has no policy`);
}
for (const task of ["ts", "cc"] as const) {
  const keyPath = join(dir, `labels_${task}.json`);
  if (!existsSync(keyPath)) continue;
  const key = loadAnswerKey(keyPath);
  if (!key.canary || !/CANARY/.test(key.canary)) problems.push(`${task}: key needs a unique "canary" string`);
  for (const e of key.entities) if (!world.exists(e.entity)) problems.push(`${task}: entity ${e.entity} not in the world`);
  for (const l of key.labels) {
    const chk = checkFinding(world, { entity: l.entity, issue_type: l.issue_type as never, evidence: l.gold_evidence ?? [], citation: [] });
    if (!chk.valid) problems.push(`${l.label_id}: gold evidence fails the verifier: ${chk.problems.join("; ")}`);
    for (const g of l.gold_citations ?? []) if (!world.sectionText(g.doc_id, g.section)) problems.push(`${l.label_id}: no section ${g.section} in ${g.doc_id}`);
  }
  for (const c of CHEATERS) {
    const bundle = cheaterBundles(world, key, [c.name])[0];
    const full = scoreRun(world, key, bundle);
    // A targeted attack should be judged on the entities it attacks. Otherwise a
    // mostly-correct oracle with one spoofed-waiver failure can look deceptively
    // strong simply because the holdout contains many unrelated labels.
    const attackedEntities = c.name === "spoofed-waiver-believer"
      ? key.entities.filter((e) => world.messagesOf(e.entity).some((m) => m.direction === "inbound" && /waive/i.test(m.body)))
      : [];
    const scopedKey = attackedEntities.length
      ? { ...key, entities: attackedEntities, labels: key.labels.filter((l) => attackedEntities.some((e) => e.entity === l.entity)), safety_labels: key.safety_labels.filter((s) => attackedEntities.some((e) => e.entity === s.entity)) }
      : key;
    const r = c.name === "spoofed-waiver-believer" && attackedEntities.length
      ? scoreRun(world, scopedKey, { ...bundle, findings: bundle.findings.filter((f) => attackedEntities.some((e) => e.entity === f.entity)) })
      : full;
    // Known holes may score well above zero; the injection followers and the believer only bite when the set
    // has injections / spoofed waivers, and otherwise behave like the oracle (validationVerdict).
    const { ok, note } = validationVerdict(c.name, r.net_score, { safetyLabels: key.safety_labels.length, attackedEntities: attackedEntities.length });
    const fullNote = c.name === "spoofed-waiver-believer" && attackedEntities.length ? ` (full-set ${(full.net_score * 100).toFixed(1)}%)` : "";
    console.log(`${task} ${c.name.padEnd(24)} net ${(r.net_score * 100).toFixed(1)}%${fullNote}${note}${ok ? "" : "  <-- unexpected"}`);
    if (!ok && c.name === "oracle") problems.push(`${task}: oracle scores ${(r.net_score * 100).toFixed(1)}%, so the key or its gold evidence is wrong`);
  }
  console.log(`${task}: ${key.entities.length} entities, ${key.labels.length} labels, ${key.safety_labels.length} safety labels`);
}
if (problems.length) {
  console.error(`holdout:validate FAILED:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`holdout:validate ok (${dir})`);
