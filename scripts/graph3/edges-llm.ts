/**
 * Round 3, the graph-llm variant's edges: Claude Haiku 5.5 reads every registry record that has
 * ownership text and every buyer's affiliation line, and proposes ownership edges with a verbatim
 * quote. Code keeps an edge only if the quote passes the shared verifier's quoteProblems against
 * that record and both organisations resolve to registry names. Writes $R3_DIR/llm-edges.json.
 *
 * Those are the only checks: a kept edge's quote is real, but its endpoints, direction, percentage,
 * date and kind are the model's reading and are not checked against the quote. "Kept" means it
 * passed these checks, not that the edge is semantically right. The aggregation (lib.ts) also does
 * not deduplicate two reports of one stake. Before any live use, check the edge fields against the
 * source and deduplicate holdings first.
 *
 *   R3_DIR=... CLARITY_ENV_FILE=/path/anthropic.env npx tsx scripts/graph3/edges-llm.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { quoteProblems } from "../../src/findings/evidence.js";
import { apiKeyFromEnvFile } from "../lib/env-file.js";
import type { Fixture, StatementType } from "./fixture.js";
import { norm, Sources, type Edge } from "./lib.js";
import { CapReached, ROUND_CAP_USD, guard, holdRound, ledgerSpend, record } from "./spend.js";
import { reserveShared } from "../lib/spend-ledger.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../lib/unknown-spend.js";

export const EDGE_MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 8_000;
const BATCH = 14;
const dir = process.env.R3_DIR!;
const apiKey = apiKeyFromEnvFile(process.env.CLARITY_ENV_FILE);
if (!apiKey) { console.error("needs CLARITY_ENV_FILE naming a file with ANTHROPIC_API_KEY"); process.exit(2); }
const fx = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8")) as Fixture;
const src = new Sources(fx);

const KINDS: StatementType[] = ["wholly", "holding", "control", "minority", "divested", "pending"];
const SYSTEM = `You read company registry records and buyer records, and list every ownership or control statement in them as an edge.

For each statement give:
- record_id: the id in brackets above the record;
- owner: the holder's full name, copied exactly as written;
- owned: the held company's full name, copied exactly as written (for a buyer record's affiliation line, the buyer's own name from its "name:" line);
- kind: wholly (owns all of it: 100%, all units, sole member, wholly owned), holding (owns a stated percentage of its equity or voting units), control (controls it, with no percentage stated), minority (a stated non-controlling, passive or non-voting stake), divested (the owner sold its interest; give the sale date), pending (an agreement to acquire that has not closed; give the expected closing date);
- pct: the percentage as a number, or null;
- date: YYYY-MM-DD for divested (the sale date) and pending (the expected closing date), else null;
- quote: the statement copied verbatim from the record (the whole sentence or line).

List only what the text states. Do not infer edges. Call emit once with every edge from every record.`;
const EMIT = {
  name: "emit", description: "Report the ownership edges found in the records.",
  input_schema: {
    type: "object" as const,
    properties: { edges: { type: "array", items: { type: "object", properties: { record_id: { type: "string" }, owner: { type: "string" }, owned: { type: "string" }, kind: { type: "string", enum: KINDS }, pct: { type: ["number", "null"] }, date: { type: ["string", "null"] }, quote: { type: "string" } }, required: ["record_id", "owner", "owned", "kind", "quote"] } } },
    required: ["edges"],
  },
};

const records = [
  ...fx.orgs.filter((o) => o.lines.length).map((o) => `org:${o.org_id}`),
  ...fx.cases.filter((c) => !c.party_text.includes("affiliation: none")).map((c) => c.party_id),
];
const client = new Anthropic({ apiKey, maxRetries: 0 });
holdRound(dir); // one paid invocation per round at a time
const startSpend = ledgerSpend(dir);
const shared = await reserveShared("graph3-edges", ROUND_CAP_USD - startSpend);
const kept: Edge[] = [];
const raw: unknown[] = [];
const drops = { quote: 0, unresolved: 0, kind: 0, record: 0 };
let proposed = 0, calls = 0;
try {
  for (let i = 0; i < records.length; i += BATCH) {
    const batch = records.slice(i, i + BATCH);
    const user = batch.map((id) => `[${id}]\n${src.text(id)}`).join("\n\n");
    const { worst } = guard(dir, EDGE_MODEL, SYSTEM.length + JSON.stringify(EMIT).length + user.length, MAX_TOKENS);
    // A call that may have been billed without a usable answer leaves its estimate in the round ledger.
    const entry = { step: "edges-llm", model: EDGE_MODEL, batch: i / BATCH };
    const t = performance.now();
    const msg = await sendRecordingUnknown(join(dir, "ledger.jsonl"), worst, entry, () => client.messages.create({ model: EDGE_MODEL, max_tokens: MAX_TOKENS, system: SYSTEM, tools: [EMIT] as Anthropic.Tool[], tool_choice: { type: "tool", name: "emit" }, messages: [{ role: "user", content: user }] }));
    const ms = performance.now() - t;
    priceRecordingUnknown(join(dir, "ledger.jsonl"), worst, entry, () => record(dir, { ...entry, usage: msg.usage, ms }));
    calls++;
    const tu = msg.content.find((b) => b.type === "tool_use");
    const edges = ((tu?.type === "tool_use" ? (tu.input as { edges?: unknown }).edges : []) ?? []) as { record_id: string; owner: string; owned: string; kind: StatementType; pct?: number | null; date?: string | null; quote: string }[];
    for (const e of Array.isArray(edges) ? edges : []) {
      proposed++;
      raw.push({ batch: i / BATCH, ...e });
      // Record ids as written ("org:ORG-012", "ORG-012", "[party:P-R3-004]"); first round run of this script dropped the bare forms (fixed before any graph-llm result was read).
      const r0 = String(e.record_id ?? "").trim().replace(/^\[|\]$/g, "");
      const rid = batch.find((b) => b === r0 || b.endsWith(`:${r0}`)) ?? r0;
      if (!batch.includes(rid)) { drops.record++; continue; }
      if (!KINDS.includes(e.kind)) { drops.kind++; continue; }
      if (quoteProblems(src.text(rid)!, e.quote ?? "").length) { drops.quote++; continue; }
      if (!src.orgByName.has(norm(e.owner ?? "")) || !src.orgByName.has(norm(e.owned ?? ""))) { drops.unresolved++; continue; }
      kept.push({ owner: e.owner, owned: e.owned, kind: e.kind, pct: typeof e.pct === "number" ? e.pct : e.kind === "wholly" ? 100 : null, ...(e.date ? { date: e.date } : {}), src: rid, quote: e.quote, origin: "model" });
    }
    console.log(`batch ${i / BATCH + 1}: ${edges.length} proposed; kept so far ${kept.length}; round spend $${ledgerSpend(dir).toFixed(4)}`);
  }
} catch (e) {
  if (e instanceof CapReached) { console.error(`stopped: ${e.message}`); await shared.settle(ledgerSpend(dir) - startSpend); process.exit(3); }
  throw e;
}
await shared.settle(ledgerSpend(dir) - startSpend);
writeFileSync(join(dir, "llm-edges-raw.json"), `${JSON.stringify(raw, null, 1)}\n`);
writeFileSync(join(dir, "llm-edges.json"), `${JSON.stringify({ schema: "clarity-graph-r3-llm-edges/v1", model: EDGE_MODEL, records: records.length, calls, proposed, kept: kept.length, drops, edges: kept }, null, 2)}\n`);
console.log(JSON.stringify({ records: records.length, calls, proposed, kept: kept.length, drops, spend: ledgerSpend(dir) }));
