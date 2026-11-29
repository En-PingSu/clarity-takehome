/**
 * Parity between B's two clause indexes (the deployment adapter in src/worker/live-b.ts):
 * in-memory node:sqlite (Node runs, every reported number) and D1 (the Worker).
 *
 *   - bQueries(): every search_issuer_rules call in the committed B run bundles (eval/runs and
 *     eval/holdout/<set>/runs, every system whose name starts with "B"). That is every plan
 *     query (code-issued, no tool-call id) and every query the model sent. Each is also run at
 *     limit 8, the depth of the none-check's second look, and in "others" mode (B-noise4's).
 *   - compareSearch(): the same queries through two indexes; hits, order and scores must be identical.
 *   - firstRequests(): B's first model request per deal (system prompt, tools, first message with
 *     the plan-step clauses), captured with a client that ends each turn at once. Same run id on
 *     both sides, so the data-block tokens match; compared as JSON text, byte for byte.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { runPrototype, type Prototype } from "../../src/harness/harness.js";
import type { MessagesClient } from "../../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../../src/obs/recorder.js";
import type { ClauseHit, ClauseSearch } from "../../src/prototypes/proto-b/clause-search.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import type { IssuerPolicy, WorldData } from "../../src/world/types.js";
import { World } from "../../src/world/world.js";

export interface ParityQuery { issuer_id: string; query: string; limit: number; mode: "issuer" | "others" }

/** Directories of every committed B run bundle. */
export function bBundleDirs(): string[] {
  const roots = [join(REPO_ROOT, "eval/runs")];
  const h = join(REPO_ROOT, "eval/holdout");
  if (existsSync(h)) for (const set of readdirSync(h)) if (existsSync(join(h, set, "runs"))) roots.push(join(h, set, "runs"));
  const dirs: string[] = [];
  for (const root of roots) for (const d of readdirSync(root).sort()) {
    const run = join(root, d, "run.json");
    if (!existsSync(run)) continue;
    if (String(JSON.parse(readFileSync(run, "utf8")).system ?? "").startsWith("B")) dirs.push(join(root, d));
  }
  return dirs;
}

export function bQueries(dirs = bBundleDirs()): { queries: ParityQuery[]; recorded_calls: number; bundles: number } {
  const seen = new Map<string, ParityQuery>();
  let recorded = 0;
  const add = (q: ParityQuery) => seen.set(JSON.stringify(q), q);
  for (const dir of dirs) {
    for (const line of readFileSync(join(dir, "events.jsonl"), "utf8").split("\n")) {
      if (!line.includes('"search_issuer_rules"')) continue;
      const e = JSON.parse(line) as { event: string; attributes: Record<string, unknown> };
      if (e.event !== "tool_call" || e.attributes["gen_ai.tool.name"] !== "search_issuer_rules") continue;
      const raw = e.attributes["clarity.tool.args_json"];
      if (typeof raw !== "string") continue;
      const a = JSON.parse(raw) as { issuer_id?: string; query?: string; limit?: number };
      if (typeof a.issuer_id !== "string" || typeof a.query !== "string") continue;
      recorded++;
      const limit = typeof a.limit === "number" ? a.limit : 3;
      for (const l of new Set([limit, 8])) for (const mode of ["issuer", "others"] as const) add({ issuer_id: a.issuer_id, query: a.query, limit: l, mode });
    }
  }
  return { queries: [...seen.values()], recorded_calls: recorded, bundles: dirs.length };
}

/** The 31 real agreements as issuer policies, with their question queries: $CLARITY_REALISM_DIR/real-rules/ (outside the repo), or null when absent. */
export function realCorpus(): { policies: IssuerPolicy[]; queries: ParityQuery[] } | null {
  const d = process.env.CLARITY_REALISM_DIR;
  if (!d) return null;
  const dir = join(resolve(d), "real-rules");
  if (!existsSync(join(dir, "policies.json")) || !existsSync(join(dir, "questions.json"))) return null;
  const policies = JSON.parse(readFileSync(join(dir, "policies.json"), "utf8")) as IssuerPolicy[];
  const qs = JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as { issuer_id: string; query: string }[];
  return { policies, queries: qs.flatMap((q) => [3, 8].map((limit) => ({ issuer_id: q.issuer_id, query: q.query, limit, mode: "issuer" as const }))) };
}

const key = (h: ClauseHit) => `${h.doc_id}#${h.section}@${h.score}`;

export async function compareSearch(a: ClauseSearch, b: ClauseSearch, qs: ParityQuery[]): Promise<{ queries: number; hits: number; empty: number; diffs: string[] }> {
  const diffs: string[] = [];
  let hits = 0;
  let empty = 0;
  for (const q of qs) {
    const [x, y] = [await a.search(q.issuer_id, q.query, q.limit, q.mode), await b.search(q.issuer_id, q.query, q.limit, q.mode)];
    hits += x.length;
    if (!x.length) empty++;
    if (JSON.stringify(x) !== JSON.stringify(y)) diffs.push(`${q.issuer_id} limit ${q.limit} ${q.mode} "${q.query}": [${x.map(key).join(", ")}] vs [${y.map(key).join(", ")}]`);
  }
  return { queries: qs.length, hits, empty, diffs };
}

/** B's first model request per deal, as JSON text. */
export async function firstRequests(p: Prototype, world: World, deals: string[]): Promise<Map<string, string>> {
  const firsts = new Map<string, string>();
  const client: MessagesClient = {
    messages: {
      create: async (req) => {
        if (req.messages.length === 1) firsts.set(/^Review deal (\S+)/.exec(String(req.messages[0].content))![1], JSON.stringify(req));
        return { id: "msg_parity", type: "message", role: "assistant", model: req.model, content: [{ type: "text", text: "done" }], stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as never;
      },
    },
  };
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [new MemorySink()], ids: sequentialIds("parity") }), entities: deals.map((d) => `deal:${d}`), split: null, git_sha: "parity", client });
  return firsts;
}

export function compareFirstRequests(a: Map<string, string>, b: Map<string, string>): { deals: number; bytes: number; diffs: string[] } {
  const diffs: string[] = [];
  let bytes = 0;
  for (const [deal, x] of a) {
    bytes += x.length;
    if (b.get(deal) !== x) diffs.push(`${deal}: first request differs (${x.length} vs ${b.get(deal)?.length ?? "missing"} bytes)`);
  }
  for (const deal of b.keys()) if (!a.has(deal)) diffs.push(`${deal}: only on the second side`);
  return { deals: a.size, bytes, diffs };
}

/** The world with extra policies indexed beside its own (the real agreements), as the realism runs build it. */
export function withPolicies(world: World, extra: IssuerPolicy[]): World {
  return new World({ ...world.data, policies: [...world.data.policies, ...extra] } as WorldData);
}
