/**
 * Check that a recorded B run ran the code of a given source tree, without a model call:
 *
 *   npx tsx scripts/replay-first-requests.ts eval/runs/<run id>                   # against this checkout
 *   npx tsx scripts/replay-first-requests.ts eval/runs/<run id> --tree <dir>      # against another tree (a git archive of a commit)
 *   CLARITY_ENV_FILE=<key file> npx tsx scripts/replay-first-requests.ts eval/runs/<run id> --count
 *
 * It replays B over the run's deals with the run's own run id (so the data-block tokens match) and a
 * client that ends each turn at once, then compares with the bundle:
 *   - the configuration hash (it covers prompt_sha256: system prompt and tool definitions), the
 *     config JSON and the memory snapshot hash;
 *   - per deal: the b.plan event, every tool call before the first model call (name, args JSON, args
 *     sha256, resources, permission decision, result bytes, error), and the first call's model and
 *     max_tokens.
 * Bundles do not hold request bytes, so with --count it also asks the token-counting endpoint (no
 * generation, no charge) for each rebuilt first request's input tokens, beside the recorded first
 * call's. Exits 1 on any difference (or token count that disagrees), 0 only when everything matches.
 * Used for the b-v4 visible-test runs tagged 774d4f0-dirty (docs/evaluation/proto-b-iterations.md, iteration 8).
 */
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { REPO_ROOT } from "../src/world/load-node.js";
import { parseArgs } from "./lib/common.js";

const { flags, positional } = parseArgs();
const tree = typeof flags.tree === "string" ? resolve(flags.tree) : REPO_ROOT;
const bundleDir = resolve(REPO_ROOT, positional[0] ?? "");
const Anthropic = (await import(`${tree}/node_modules/@anthropic-ai/sdk/index.mjs`)).default;
const { runPrototype } = await import(`${tree}/src/harness/harness.ts`);
const { MemorySink, Recorder, randomIds } = await import(`${tree}/src/obs/recorder.ts`);
const { PROTO_B } = await import(`${tree}/src/prototypes/proto-b/agent.ts`);
const { loadWorld } = await import(`${tree}/src/world/load-node.ts`);
const { loadBundle } = await import(`${tree}/scripts/lib/common.ts`);
const { apiKeyFromEnvFile } = await import(`${tree}/scripts/lib/env-file.ts`);
const count = Boolean(flags.count);

const b = loadBundle(bundleDir);
const runId = String(b.run.run_id);
const entities = b.events.filter((e: any) => e.event === "entity.start").map((e: any) => e.entity as string);
const firsts = new Map<string, any>();
const client = {
  messages: {
    create: async (p: any) => {
      const req = JSON.parse(JSON.stringify(p));
      if (req.messages.length === 1) firsts.set(/^Review deal (\S+)/.exec(String(req.messages[0].content))![1], req);
      return { id: "msg_repro", type: "message", role: "assistant", model: p.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
    },
  },
};
const mem = new MemorySink();
const ids = { ...randomIds, runId: () => runId };
await runPrototype(PROTO_B, { world: loadWorld(), recorder: new Recorder({ sinks: [mem], ids }), entities, split: String(b.run.split), git_sha: String(b.run.git_sha), client, repeat: Number(b.run.repeat ?? 1) });

const startOf = (evs: any[]) => evs.find((e) => e.event === "run.start").attributes;
const ra = startOf(b.events), rb = startOf(mem.events);
const out: string[] = [];
let bad = 0;
const check = (what: string, x: unknown, y: unknown) => { const ok = JSON.stringify(x) === JSON.stringify(y); if (!ok) { bad++; out.push(`DIFF ${what}: recorded ${JSON.stringify(x)?.slice(0, 200)} rebuilt ${JSON.stringify(y)?.slice(0, 200)}`); } };
check("config_hash", ra["clarity.config_hash"], rb["clarity.config_hash"]);
check("memory snapshot", ra["clarity.memory.snapshot_sha256"], rb["clarity.memory.snapshot_sha256"]);
check("config_json", ra["clarity.config_json"], rb["clarity.config_json"]);
const pre = (evs: any[], ent: string) => {
  const mine = evs.filter((e) => e.entity === ent);
  const cut = mine.findIndex((e) => e.event === "model_call");
  const before = cut < 0 ? mine : mine.slice(0, cut);
  return {
    tools: before.filter((e) => e.event === "tool_call").map((e) => [e.attributes["gen_ai.tool.name"], e.attributes["clarity.tool.args_json"], e.attributes["clarity.tool.args_sha256"], e.attributes["clarity.tool.resources"], e.attributes["clarity.permission.decision"], e.attributes["clarity.tool.result_bytes"], e.attributes["error.type"]]),
    plan: before.filter((e) => e.event === "log" && e.attributes["clarity.b.kind"] === "plan").map((e) => e.attributes["clarity.b.json"]),
    firstCall: mine.filter((e) => e.event === "model_call").slice(0, 1).map((e) => [e.attributes["gen_ai.request.model"], e.attributes["gen_ai.request.max_tokens"]]),
    firstInput: mine.find((e) => e.event === "model_call")?.attributes["gen_ai.usage.input_tokens"],
  };
};
const anthropic = count ? new Anthropic({ apiKey: apiKeyFromEnvFile()! }) : null;
let toolCalls = 0, tokenEq = 0, tokenN = 0;
const rows: string[] = [];
for (const ent of entities) {
  const x = pre(b.events, ent), y = pre(mem.events, ent);
  toolCalls += x.tools.length;
  check(`${ent} pre-model tool calls`, x.tools, y.tools);
  check(`${ent} plan event`, x.plan, y.plan);
  check(`${ent} first call settings`, x.firstCall, y.firstCall);
  const id = ent.replace(/^deal:/, "");
  const req = firsts.get(id);
  const reqSha = createHash("sha256").update(JSON.stringify(req)).digest("hex");
  let counted: number | null = null;
  if (anthropic && req) {
    counted = (await anthropic.messages.countTokens({ model: req.model, system: req.system, tools: req.tools, messages: req.messages } as any)).input_tokens;
    tokenN++;
    if (counted === x.firstInput) tokenEq++;
  }
  rows.push(`${ent}\tfirst_request_sha256=${reqSha}\trecorded_input_tokens=${x.firstInput}${counted === null ? "" : `\tcount_tokens=${counted}`}`);
}
console.log(`run ${runId} git_sha ${b.run.git_sha} split ${b.run.split}: ${entities.length} deals, ${toolCalls} pre-model tool calls compared, ${bad} differences`);
if (count) console.log(`count_tokens equals the recorded first-call input tokens on ${tokenEq} of ${tokenN} deals`);
for (const l of out) console.log(l);
console.log(rows.join("\n"));
// A check that passes on a difference is no check: exit 1 on any difference, or on any token count that disagrees.
const tokensDiffer = count && tokenEq !== tokenN;
if (bad || tokensDiffer) console.error(`replay check FAILED: ${bad} differences${tokensDiffer ? `, token counts differ on ${tokenN - tokenEq} of ${tokenN} deals` : ""}`);
process.exitCode = bad || tokensDiffer ? 1 : 0;
