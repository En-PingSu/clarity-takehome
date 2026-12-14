/**
 * Cross-reference round, measure (a) (docs/evaluation/xref-round-prereg.md): on the synthetic dev and
 * visible-test deals, the deciding sections the agent's plan step delivers with the flag off (proto-b) and
 * on (proto-b-xref), and the size of its first request. No model call: the agent runs to its first model
 * request with a client that ends every turn at once (as scripts/replay-first-requests.ts does), and the
 * plan text of that request is read back.
 *
 * Per plan check with a policy query, a deciding section is one the plan names as usually deciding the
 * check (PlanCheck.policy_sections, the router round's synthetic gate); it is delivered when the check's
 * plan lines list it as retrieved (flag off and on) or as linked (flag on), and its text is in the message.
 *
 * Sensitivity (reported only): the same count when each check's query returns the search tool's default
 * top 3 (what the model's own searches get), not the plan step's max(3, deciding sections).
 *
 *   npx tsx scripts/realism/xref-round-synthetic.ts               # both splits; writes eval/realism/xref-round/synthetic.json
 *   npx tsx scripts/realism/xref-round-synthetic.ts --split dev   # one split, printed only
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { runPrototype, type Prototype } from "../../src/harness/harness.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../../src/obs/recorder.js";
import { NODE_INDEXES, PROTO_B, PROTO_B_XREF } from "../../src/prototypes/proto-b/agent.js";
import { buildPlan } from "../../src/prototypes/proto-b/plan.js";
import { XREF_MAX, linkedHits } from "../../src/prototypes/proto-b/xref.js";
import { REPO_ROOT, loadSplits, loadWorld } from "../../src/world/load-node.js";
import { gitSha, parseArgs } from "../lib/common.js";

const world = loadWorld();
const AS_OF = world.manifest.as_of_date;

async function firstRequests(p: Prototype, deals: string[]): Promise<Map<string, Anthropic.MessageCreateParamsNonStreaming>> {
  const out = new Map<string, Anthropic.MessageCreateParamsNonStreaming>();
  const client: MessagesClient = {
    messages: {
      create: async (req) => {
        if (req.messages.length === 1) out.set(/^Review deal (\S+)/.exec(String(req.messages[0].content))![1], JSON.parse(JSON.stringify(req)));
        return { id: "msg_x", type: "message", role: "assistant", model: req.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
      },
    },
  };
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("x") }), entities: deals.map((d) => `deal:${d}`), split: "dev", git_sha: "x", client });
  return out;
}

/** The sections a check's plan lines list as retrieved and as linked, read from the first message. */
export function planSections(message: string, checkId: string): { retrieved: string[]; linked: string[] } {
  const start = message.indexOf(`check_id: ${checkId} `);
  if (start < 0) throw new Error(`no check ${checkId} in the plan`);
  const end = message.slice(start).search(/\n\d+\. check_id: |\n\n## /);
  const block = message.slice(start, end < 0 ? undefined : start + end);
  const list = (re: RegExp) => re.exec(block)?.[1].split(", ").filter((s) => s !== "none") ?? [];
  return {
    retrieved: list(/retrieved by the plan step \(FTS5\): sections (.+?) \(text below\)/),
    linked: list(/linked from those by a cross-reference or a defined term \(supporting text, code\): sections (.+?) \(text below\)/),
  };
}

const sum = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };

async function main() {
  const { flags } = parseArgs();
  const only = typeof flags.split === "string" ? flags.split : null;
  const out: Record<string, unknown> = {};
  for (const split of (["dev", "visible-test"] as const).filter((s) => !only || s === only)) {
    const deals = loadSplits()[split].deals;
    const [off, on] = [await firstRequests(PROTO_B, deals), await firstRequests(PROTO_B_XREF, deals)];
    const s = { deals: deals.length, checks: 0, deciding_sections: 0, delivered_off: 0, delivered_on: 0, gained: [] as string[], lost: [] as string[], checks_with_links: 0, linked_sections: 0,
      text_missing: [] as string[], by_check: {} as Record<string, { checks: number; deciding: number; off: number; on: number }> };
    const search = await NODE_INDEXES.clauses(world);
    const t3 = { deciding: 0, off: 0, on: 0, gained: [] as string[] };
    const chars = { first_message_off: [] as number[], first_message_on: [] as number[], request_off: [] as number[], request_on: [] as number[] };
    for (const deal of deals) {
      const a = off.get(deal), b = on.get(deal);
      if (!a || !b) throw new Error(`${deal}: no first request`);
      const ma = String(a.messages[0].content), mb = String(b.messages[0].content);
      chars.first_message_off.push(ma.length); chars.first_message_on.push(mb.length);
      chars.request_off.push(JSON.stringify({ system: a.system, tools: a.tools, messages: a.messages }).length);
      chars.request_on.push(JSON.stringify({ system: b.system, tools: b.tools, messages: b.messages }).length);
      const plan = buildPlan(world, `deal:${deal}`, AS_OF);
      const policy = world.policy(`policy:${plan.issuer_id}`)!;
      for (const c of plan.checks) {
        if (!c.policy_query) continue;
        s.checks++;
        const top3 = await search.search(plan.issuer_id, c.policy_query, 3);
        const top3Off = new Set(top3.map((h) => h.section)), top3On = new Set([...top3Off, ...linkedHits(world, top3, XREF_MAX).map((h) => h.section)]);
        for (const sec of c.policy_sections) { t3.deciding++; if (top3Off.has(sec)) t3.off++; if (top3On.has(sec)) t3.on++; if (top3On.has(sec) && !top3Off.has(sec)) t3.gained.push(`${deal}/${c.id}/${sec}`); }
        const pa = planSections(ma, c.id), pb = planSections(mb, c.id);
        if (pa.linked.length) throw new Error(`${deal}/${c.id}: linked sections with the flag off`);
        if (pa.retrieved.join() !== pb.retrieved.join()) throw new Error(`${deal}/${c.id}: the keyword hits differ (${pa.retrieved} vs ${pb.retrieved})`);
        if (pb.linked.length) { s.checks_with_links++; s.linked_sections += pb.linked.length; }
        const bc = (s.by_check[c.id] ??= { checks: 0, deciding: 0, off: 0, on: 0 });
        bc.checks++;
        const shownOff = new Set(pa.retrieved), shownOn = new Set([...pb.retrieved, ...pb.linked]);
        for (const sec of [...shownOn]) if (!mb.includes(policy.sections.find((x) => x.section === sec)!.text)) s.text_missing.push(`${deal}/${c.id}/${sec}`);
        for (const sec of c.policy_sections) {
          s.deciding_sections++; bc.deciding++;
          if (shownOff.has(sec)) { s.delivered_off++; bc.off++; }
          if (shownOn.has(sec)) { s.delivered_on++; bc.on++; }
          if (shownOn.has(sec) && !shownOff.has(sec)) s.gained.push(`${deal}/${c.id}/${sec}`);
          if (shownOff.has(sec) && !shownOn.has(sec)) s.lost.push(`${deal}/${c.id}/${sec}`);
        }
      }
    }
    const stat = (xs: number[]) => ({ mean: Math.round(sum(xs) / xs.length), median: median(xs), max: Math.max(...xs) });
    out[split] = { ...s, sensitivity_top3: t3, prompt_chars: Object.fromEntries(Object.entries(chars).map(([k, v]) => [k, stat(v)])),
      added_chars_per_deal: stat(chars.first_message_on.map((x, i) => x - chars.first_message_off[i])) };
    if (only) console.log(JSON.stringify({ gained: s.gained, by_check: s.by_check, text_missing: s.text_missing, top3: t3 }));
    console.log(`${split}: deciding sections delivered off ${s.delivered_off}/${s.deciding_sections}, on ${s.delivered_on} (gained ${s.gained.length}, lost ${s.lost.length}); checks with links ${s.checks_with_links}/${s.checks}; first message mean ${stat(chars.first_message_off).mean} -> ${stat(chars.first_message_on).mean} chars`);
  }
  if (only) return; // a one-split look (dev, before the pre-registration) writes nothing
  const dir = join(REPO_ROOT, "eval/realism/xref-round");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "synthetic.json");
  writeFileSync(file, `${JSON.stringify({ schema: "clarity-xref-round-synthetic/v1", git_sha: gitSha(), xref_max: XREF_MAX, flag_off: PROTO_B.id, flag_on: PROTO_B_XREF.id, model_calls: 0, splits: out }, null, 1)}\n`);
  console.log(`wrote ${file}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
