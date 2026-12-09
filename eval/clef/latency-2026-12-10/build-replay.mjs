// Builds the Worker's stored Clef outputs (eval/clef/visible-test.json) from results.jsonl:
// the frozen-design call of pass 1 for each visible-test deal, plus the spread of p over all passes.
// Usage: node build-replay.mjs results.jsonl OUT.json
import { readFileSync, writeFileSync } from "node:fs";

const [resultsPath, outPath] = process.argv.slice(2);
if (!resultsPath || !outPath) throw new Error("usage: node build-replay.mjs results.jsonl OUT.json");
const PRICE = 0.24;
const rows = readFileSync(resultsPath, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.ok && r.kind === "frozen");
const passes = [...new Set(rows.map((r) => r.pass))].sort();
const deals = {};
for (const r of rows.filter((x) => x.pass === passes[0]).sort((a, b) => a.deal_id.localeCompare(b.deal_id))) {
  const all = rows.filter((x) => x.deal_id === r.deal_id).map((x) => x.answers.full_review_tonight.noul);
  const messages = Object.entries(r.answers).filter(([k]) => k.startsWith("message_")).map(([k, v]) => ({ msg_id: k.slice("message_".length), label: v.choice, p: v.probabilities[v.choice], p_injection: v.probabilities.injection }));
  deals[r.deal_id] = { review_p: r.answers.full_review_tonight.noul, review_p_all_passes: [Math.min(...all), Math.max(...all)], latency_ms: r.ai_ms, input_tokens: r.input_tokens, cost_usd: Number((r.input_tokens * PRICE / 1e6).toFixed(6)), messages };
}
const out = {
  schema: "clarity-clef-replay/v1",
  model: "@cf/cloudflare/clef",
  design: "frozen 2026-11-29 (eval/clef/schema-frozen-2026-11-29.json, docs/evaluation/clef-triage.md)",
  source: `latency measurement, pass ${passes[0]} of ${passes.length}, frozen-design call per deal (docs/evaluation/clef-triage.md, Latency)`,
  measured_at: rows.find((x) => x.pass === passes[0])?.started_at ?? null,
  price_per_m_input_usd: PRICE,
  deals,
};
writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(`${Object.keys(deals).length} deals`);
