/**
 * Build the "mapped deals" world for the end-to-end real-rules check: a copy of the
 * world in which a few synthetic deals have their issuer swapped for a real agreement
 * from the real-rules corpus (build-real-rules.ts). Everything else about each deal
 * (parties, documents, thread, dates) is unchanged, so B reviews a synthetic deal
 * against real transfer rules. There is no answer key: the runs are scored by hand
 * (docs/evaluation/realism.md), and that is stated wherever the results appear.
 *
 *   CLARITY_REALISM_DIR=/outside/repo npx tsx scripts/realism/build-mapped.ts
 *
 * Mapping: eval/realism/mapped-deals.json. Output: $CLARITY_REALISM_DIR/mapped/world/.
 * Issuer counsel stays the original issuer's counsel party, so trust is unchanged.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORLD_FILES, loadWorld, loadWorldData } from "../../src/world/load-node.js";
import type { IssuerPolicy } from "../../src/world/types.js";
import { REALISM_REPO_DIR, realismDir, sub } from "./lib.js";

const map = JSON.parse(readFileSync(join(REALISM_REPO_DIR, "mapped-deals.json"), "utf8")) as { deals: { deal_id: string; issuer_id: string; why?: string }[] };
const policies = JSON.parse(readFileSync(join(realismDir(), "real-rules", "policies.json"), "utf8")) as IssuerPolicy[];
const names = JSON.parse(readFileSync(join(realismDir(), "real-rules", "issuers.json"), "utf8")) as { issuer_id: string; name: string }[];
const data = loadWorldData();
for (const { deal_id, issuer_id } of map.deals) {
  const deal = data.deals.find((d) => d.deal_id === deal_id);
  const pol = policies.find((p) => p.issuer_id === issuer_id);
  if (!deal || !pol) throw new Error(`mapping ${deal_id} -> ${issuer_id}: ${!deal ? "no such deal" : "issuer not in the real-rules corpus (EDGAR file missing?)"}`);
  const orig = data.issuers.find((i) => i.issuer_id === deal.issuer_id)!;
  if (!data.issuers.some((i) => i.issuer_id === issuer_id)) {
    data.issuers.push({ ...orig, issuer_id, name: names.find((n) => n.issuer_id === issuer_id)?.name ?? issuer_id, policy_doc_id: pol.doc_id });
    data.policies.push(pol);
  }
  deal.issuer_id = issuer_id;
}
data.manifest = { ...data.manifest, data_version: `${data.manifest.data_version}+mapped-${map.deals.map((d) => `${d.deal_id}=${d.issuer_id}`).join(",")}` };
const out = sub("mapped", "world");
for (const f of WORLD_FILES) writeFileSync(join(out, `${f}.json`), `${JSON.stringify((data as unknown as Record<string, unknown>)[f], null, 2)}\n`);
writeFileSync(join(out, "manifest.json"), `${JSON.stringify(data.manifest, null, 2)}\n`);
writeFileSync(join(out, "playbook.md"), data.playbook);
const w = loadWorld({ dir: out });
for (const { deal_id } of map.deals) console.log(`${deal_id}: issuer ${w.deal(deal_id)!.issuer_id}, ${w.policy(w.deal(deal_id)!.issuer_id)!.sections.length} sections`);
