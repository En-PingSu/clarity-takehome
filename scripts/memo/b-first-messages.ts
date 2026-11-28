/**
 * Snapshot B's first user message (plan, retrieved clauses, deal record) for every
 * deal, with a stand-in client that ends each deal at once (no API calls, $0).
 * Used by the MeMo experiment to show that B's default first message is unchanged
 * by the reflections and noise code:
 *
 *   npx tsx scripts/memo/b-first-messages.ts --prototype proto-b --out <file.json>
 *   npx tsx scripts/memo/b-first-messages.ts --prototype proto-b --compare <file.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../../src/harness/harness.js";
import { PROTOTYPES } from "../../src/harness/registry.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../../src/obs/recorder.js";
import { loadSplits, loadWorld } from "../../src/world/load-node.js";
import { parseArgs } from "../lib/common.js";

const { flags } = parseArgs();
const p = PROTOTYPES[String(flags.prototype ?? "proto-b")];
if (!p) throw new Error(`unknown prototype ${String(flags.prototype)}`);
const world = loadWorld();
const s = loadSplits();
const deals = [...s.dev.deals, ...s["visible-test"].deals].map((d) => `deal:${d}`);
const first = new Map<string, string>();
let current = "";
const client: MessagesClient = {
  messages: {
    create: async (req: Anthropic.MessageCreateParamsNonStreaming) => {
      if (!first.has(current)) first.set(current, String(req.messages[0].content));
      return { id: "msg_snapshot", type: "message", role: "assistant", model: req.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
    },
  },
};
for (const d of deals) {
  current = d;
  await runPrototype({ ...p, budget: { ...p.budget, max_usd: 1 } }, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("snap") }), entities: [d], split: "dev", git_sha: "snapshot", client });
}
const out = Object.fromEntries(first);
if (typeof flags.out === "string") { writeFileSync(flags.out, JSON.stringify(out, null, 1)); console.log(`wrote ${Object.keys(out).length} first messages to ${flags.out}`); }
if (typeof flags.compare === "string") {
  const before = JSON.parse(readFileSync(flags.compare, "utf8")) as Record<string, string>;
  const diff = deals.filter((d) => before[d] !== out[d]);
  console.log(`${deals.length - diff.length} of ${deals.length} first messages identical${diff.length ? `; different: ${diff.join(", ")}` : ""}`);
  if (diff.length) process.exit(1);
}
