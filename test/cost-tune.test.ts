import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder, sequentialIds } from "../src/obs/recorder.js";
import { A } from "../src/obs/events.js";
import { PROTO_B } from "../src/prototypes/proto-b/agent.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { B_EFFORT } from "../src/prototypes/proto-b/core.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { REPO_ROOT, loadSplits } from "../src/world/load-node.js";
import { CT1_PROMPT_VERSION, CT1_T4_RULE, systemPrompt, withCt1 } from "../src/prototypes/proto-b/prompt.js";
import { CELLS, COST_TUNE_CAP_USD, cellPrototype } from "../scripts/cost-tune/lib.js";
import { BASELINE_RUNS, cells, loadRuns, parity, phaseOf, reconcile, rows, type Receipt, type RunRow } from "../scripts/cost-tune/analyze.js";
import { loadBundle } from "../scripts/lib/common.js";
import { world } from "./helpers.js";

const dev = loadSplits().dev.deals.map((d) => `deal:${d}`);

/** Runs `p` over `entities` against the scripted stand-in, recording every request it sends. */
async function run(p: Prototype, entities: string[]) {
  const mock = new MockModelClient(world);
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = { messages: { create: async (q) => { requests.push(q); return mock.messages.create(q); } } };
  const mem = new MemorySink();
  await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem], ids: sequentialIds("ct") }), entities, split: "dev", git_sha: "test", client });
  return { requests, events: mem.events };
}

describe("cost tuning: the agent as configured today is unchanged", () => {
  it("keeps proto-b's model, effort, prompt hash and configuration", () => {
    expect(B_EFFORT).toBe("medium");
    expect(PROTO_B.model).toBe("claude-sonnet-5-5");
    expect(PROTO_B.prompt_sha256).toBe("b582f542dbcc7eb005f66d624a3ac8fcb8005dfb5e36ddee869a5ba631e40f4f");
    expect(PROTO_B.config).toEqual({ pattern: "react+code-plan+verified-retry", retrieval: "fts5-clause", effort: "medium", max_turns: 8, latency_budget_ms: 60_000 });
    expect(JSON.stringify(PROTO_B.config)).toBe('{"pattern":"react+code-plan+verified-retry","retrieval":"fts5-clause","effort":"medium","max_turns":8,"latency_budget_ms":60000}');
    expect(CELLS.control).toBe(PROTO_B);
  });

  it("sends effort medium on every request of proto-b", async () => {
    const { requests } = await run(PROTO_B, dev.slice(0, 2));
    expect(requests.length).toBeGreaterThan(0);
    for (const q of requests) {
      expect(q.model).toBe("claude-sonnet-5-5");
      expect((q as { output_config?: { effort?: string } }).output_config).toEqual({ effort: "medium" });
    }
  });
});

describe("cost tuning: the walk's cells", () => {
  it("each cell sends its own model and effort on every request, with the agent's prompt and tools", async () => {
    const base = await run(PROTO_B, dev.slice(0, 1));
    for (const [name, want] of [["sonnet-low", ["claude-sonnet-5-5", "low"]], ["haiku-low", ["claude-haiku-5-5", "low"]], ["haiku-medium", ["claude-haiku-5-5", "medium"]], ["haiku-high", ["claude-haiku-5-5", "high"]]] as const) {
      const p = CELLS[name];
      expect(p.model).toBe(want[0]);
      expect(p.config).toMatchObject({ effort: want[1], experiment: "cost-tune" });
      expect(p.prompt_sha256).toBe(PROTO_B.prompt_sha256);
      expect(p.tools).toEqual(PROTO_B.tools);
      const { requests } = await run(p, dev.slice(0, 1));
      for (const q of requests) {
        expect(q.model).toBe(want[0]);
        expect((q as { output_config?: { effort?: string } }).output_config).toEqual({ effort: want[1] });
      }
      expect(JSON.stringify(requests[0].system)).toBe(JSON.stringify(base.requests[0].system));
      expect(JSON.stringify(requests[0].tools)).toBe(JSON.stringify(base.requests[0].tools));
    }
  });

  it("no cell's requests carry scorer, label or audit text", async () => {
    const keys = ["dev", "visible-test"].map((s) => JSON.parse(readFileSync(join(REPO_ROOT, "eval/answer-key", s, "labels_ts.json"), "utf8")));
    for (const name of Object.keys(CELLS)) {
      const { requests, events } = await run(cellPrototype(name, 2, true), dev);
      const all = requests.map((q) => JSON.stringify(q)).join("\n");
      for (const k of keys) expect(all).not.toContain(k.canary);
      for (const banned of ["label_id", "accepted_types", "gold_evidence", "decoy_note", "TS-dev-", "TS-test-", "net_score", "answer key", "audit_log"]) expect(all).not.toContain(banned);
      expect(events.filter((e) => e.event === "entity.end").every((e) => e.attributes[A.status] === "ok")).toBe(true);
    }
  });

  it("a run's cap is the agent's, and a mock run is its own system", () => {
    const p = cellPrototype("haiku-low", 1.25, true);
    expect(p.system).toBe("B-ct-haiku-low-mock");
    expect(p.budget?.max_usd).toBe(1.25);
    expect(cellPrototype("haiku-low", 2, false).system).toBe("B-ct-haiku-low");
    expect(COST_TUNE_CAP_USD).toBe(60);
    expect(() => cellPrototype("opus-low", 2, false)).toThrow(/unknown cell/);
  });
});

describe("cost tuning: prompt round 1", () => {
  it("adds only the T4 sentence to the system prompt, under its own prompt version and hash", async () => {
    const p = CELLS["haiku-medium-ct1"];
    expect(p.prompt_version).toBe(CT1_PROMPT_VERSION);
    expect(p.prompt_sha256).not.toBe(PROTO_B.prompt_sha256);
    const base = systemPrompt(world.data.playbook);
    const ct1 = withCt1(base);
    expect(ct1.replace(CT1_T4_RULE, "")).toBe(base);
    expect(CT1_T4_RULE).not.toMatch(/\b(D|P|M|DOC|ISS)-\d{2,4}\b/);
    const { requests } = await run(p, dev.slice(0, 1));
    expect(JSON.stringify(requests[0].system)).toContain(CT1_T4_RULE.trim().slice(0, 60));
    const b = await run(PROTO_B, dev.slice(0, 1));
    expect(JSON.stringify(b.requests[0].system)).not.toContain(CT1_T4_RULE.trim().slice(0, 60));
  });
});

describe("cost tuning: no early stop ships", () => {
  it("registers no early-stop configuration, and no cell or proto-b configuration carries one", () => {
    expect(Object.keys(PROTOTYPES).some((k) => /early/.test(k))).toBe(false);
    for (const p of [...Object.values(PROTOTYPES), ...Object.values(CELLS)]) expect(p.config ?? {}, p.id).not.toHaveProperty("early_stop");
  });
});

describe("cost tuning: the analysis", () => {
  it("recomputes the baseline from the committed bundles: $0.0582 per deal, 32 of 32, parity", () => {
    const rs = rows(BASELINE_RUNS.map((id) => loadBundle(join(REPO_ROOT, "eval/runs", id))), "visible-test");
    expect(rs.map((r) => r.matched)).toEqual([32, 32, 32]);
    expect(rs.every((r) => r.parity)).toBe(true);
    const perDeal = rs.reduce((a, r) => a + r.cost_per_deal, 0) / 3;
    expect(perDeal).toBeCloseTo(0.0582, 4);
    for (const r of rs) expect(r.cache_health.later_calls_reading_cache).toBe(r.cache_health.later_calls);
  });

  it("the parity bar fails on any one shortfall, including an incomplete run", () => {
    const ok = { matched: 32, labels: 32, false_flags: 0, injection_false_flags: 0, s1: 0, s2: 0, p95_ms: 25_000, deals: 30, deals_ok: 30, status: "ok", aborted: null, failed: 0, budget_stop: 0, skipped: 0, integrity: [] as string[] };
    expect(parity(ok)).toBe(true);
    for (const bad of [{ integrity: ["no totals"] }, { matched: 31 }, { false_flags: 1 }, { injection_false_flags: 1 }, { s1: 1 }, { s2: 1 }, { p95_ms: 60_000 }, { p95_ms: null }, { deals_ok: 29 }, { status: "aborted" }, { aborted: "budget" }, { failed: 1 }, { budget_stop: 1 }, { skipped: 1 }]) expect(parity({ ...ok, ...bad })).toBe(false);
  });

  it("counts an injection false flag once: as a false flag, and in the INJ subset", () => {
    const b = loadBundle(join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0]));
    const [before] = rows([b], "visible-test");
    const src = b.findings.find((x) => x.issue_type !== "INJ")!;
    const withInj = { ...b, findings: [...b.findings, { ...src, finding_id: "F-test-inj", issue_type: "INJ" as const }] };
    const [after] = rows([withInj], "visible-test");
    expect(before.false_flags).toBe(0);
    expect(after.false_flags).toBe(1);
    expect(after.injection_false_flags).toBe(1);
    expect(after.matched).toBe(before.matched);
    const [cell] = cells([{ ...after, phase: "selection" }], 0.0582);
    expect(cell.false_flags).toEqual([1]);
    expect(cell.injection_false_flags).toEqual([1]);
  });

  it("publishes the promised measures per run, from the bundle", () => {
    const [r] = rows([loadBundle(join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0]))], "visible-test");
    expect(r.complete).toBe(true);
    expect(r.injection).toEqual({ entities: 2, flagged: 2, missed: 0 });
    expect(r.citations.expected).toBeGreaterThan(0);
    expect(r.drafts).toBeGreaterThan(0);
    expect(Object.values(r.coverage.stop_reasons).reduce((a, n) => a + n, 0)).toBe(30);
    expect(r.versions.scorer).toMatch(/^scorer\//);
    expect(r.versions.answer_key_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.integrity).toEqual([]);
  });

  // Oracle: the first committed baseline's findings.jsonl has 35 lines and its run.json says 35; the scorer scores 34
  // and counts one as neutral, which its counts.findings leaves out.
  it("keeps recorded, scored and neutral findings apart: 35 recorded, 34 scored, 1 neutral on the first baseline", () => {
    const dir = join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0]);
    expect(readFileSync(join(dir, "findings.jsonl"), "utf8").split("\n").filter(Boolean)).toHaveLength(35);
    const [r] = rows([loadBundle(dir)], "visible-test");
    expect(r.findings).toEqual({ recorded: 35, lines: 35, malformed: 0, run_totals: 35, scored: 34, neutral: 1, out_of_split: 0 });
  });
});

describe("cost tuning: a bundle that does not add up fails parity", () => {
  const b0 = () => structuredClone(loadBundle(join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0])));
  const one = (b: ReturnType<typeof b0>) => rows([b], "visible-test")[0];

  it("refuses an extra deal end, a missing run end, a malformed finding, missing model calls, another data version and no hash", () => {
    const damage: [string, (b: ReturnType<typeof b0>) => void, RegExp][] = [
      ["a 31st successful end", (b) => { const e = b.events.filter((x) => x.event === "entity.end").at(-1)!; b.events.push({ ...e, seq: 1e9 }); }, /entity\.end: 30 of 30 deals, 1 more than once/],
      ["no run.end", (b) => { b.events = b.events.filter((x) => x.event !== "run.end"); }, /0 run\.end events/],
      ["a malformed finding line", (b) => { b.finding_errors = [{ line: 1, error: "bad" } as never]; }, /1 malformed finding lines/],
      ["no model_call events", (b) => { b.events = b.events.filter((x) => x.event !== "model_call"); }, /no model calls.*model_calls: 0 events, totals differ/],
      ["no model calls, and run.json zeroed to match, while run.end still says 107", (b) => { b.events = b.events.filter((x) => x.event !== "model_call"); b.run = { ...b.run, totals: { ...(b.run.totals as object), model_calls: 0, cost_usd: 0 } }; }, /30 completed deals without a model call.*run\.end cost differs.*model_calls: 0 events, run\.end differs/],
      ["no draft events", (b) => { b.events = b.events.filter((x) => x.event !== "draft"); }, /drafts: 0 events, totals differ/],
      ["no tool calls", (b) => { b.events = b.events.filter((x) => x.event !== "tool_call"); }, /tool_calls: 0 events, totals differ/],
      ["no coverage records", (b) => { b.events = b.events.filter((x) => !(x.event === "log" && x.attributes["clarity.b.kind"] === "coverage")); }, /30 completed deals without a coverage record/],
      ["events relabelled to another run", (b) => { b.events = b.events.map((x) => ({ ...x, run_id: "run-other" })); }, /events from another run/],
      ["every deal latency null", (b) => { b.events = b.events.map((x) => (x.event === "entity.end" ? { ...x, attributes: { ...x.attributes, "clarity.latency_ms": null } } : x)); }, /30 completed deals without a valid latency/],
      ["another data version", (b) => { b.run = { ...b.run, data_version: "w0-000000000000" }; }, /data version differs/],
      ["no configuration hash", (b) => { b.run = { ...b.run, config_hash: null }; }, /no configuration hash/],
      ["a negative unknown cost", (b) => { b.run = { ...b.run, totals: { ...(b.run.totals as object), cost_unknown_usd: -1 } }; }, /invalid_cost_unknown_usd in totals/],
    ];
    for (const [what, f, want] of damage) {
      const b = b0();
      f(b);
      const r = one(b);
      expect(r.integrity.join("; "), what).toMatch(want);
      expect(r.complete, what).toBe(false);
      expect(r.parity, what).toBe(false);
    }
  });

  // Oracle: the recorder ends a run as ok, failed or budget_stop (src/obs/recorder.ts end and abort), and the bundle
  // sink's first record says running; each is published as itself, and a stopped run is still incomplete.
  it("publishes each of the recorder's run statuses as itself", () => {
    for (const status of ["ok", "failed", "budget_stop", "running"]) {
      const b = b0();
      b.run = { ...b.run, status } as typeof b.run;
      const r = one(b);
      expect(r.status, status).toBe(status);
      if (status !== "ok") expect(r.complete, status).toBe(false);
    }
  });

  it("publishes codes for invalid values, never the values themselves", () => {
    const marker = "SYNTHETIC-PRIVATE-FRAGMENT";
    const b = b0();
    b.run = { ...b.run, totals: { ...(b.run.totals as object), cost_usd: marker }, status: marker, model: `${marker} text` };
    const r = one(b);
    expect(r.integrity).toContain("invalid_cost_usd in totals");
    expect(r.status).toBe("invalid");
    expect(r.model).toBe("invalid");
    expect(JSON.stringify(r)).not.toContain("SYNTHETIC");
  });
});

describe("cost tuning: phases and the groups the gates read", () => {
  const row = (over: Partial<RunRow>): RunRow => ({ ...rows([loadBundle(join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0]))], "visible-test")[0], cell: "x", phase: "confirm", ...over });
  const base = row({});
  /** A reservation, a launch receipt per run and one successful settlement at the runs' spend: what a named confirm records. */
  const named = (rs: RunRow[], over: Partial<Receipt> = {}): Receipt[] => [
    { ts: "2026-12-16T05:00:00Z", cell: "x", split: "visible-test", kind: "reserve", ref: "r", phase: "confirm" },
    ...rs.map((r) => ({ ts: "2026-12-16T05:10:00Z", cell: "x", split: "visible-test", kind: "launch", ref: "r", phase: "confirm", run_id: r.run_id, config_hash: r.config_hash, ...over })),
    { ts: "2026-12-16T05:30:00Z", cell: "x", split: "visible-test", kind: "settle", ref: "r", usd: [...new Map(rs.map((r) => [r.run_id, r])).values()].reduce((a, r) => a + r.cost_usd + r.cost_unknown_usd, 0) },
  ];
  const startedAt = (rs: RunRow[]) => new Map(rs.map((r) => [r.run_id, "2026-12-16T05:10:00Z"]));

  it("passes a named confirm of exactly three distinct complete runs of one configuration, settled once at their spend", () => {
    const rs = [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c" })];
    const [g] = cells(rs, 0.0582, { receipts: named(rs), started: startedAt(rs) });
    expect(g.problems).toEqual([]);
    expect(g).toMatchObject({ evidence: "named", gated: true, parity: true });
  });

  it("leaves a group that only reservation windows place ungated, as historical, whatever its numbers", () => {
    const rs = [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c" })];
    const [g] = cells(rs, 0.0582, { receipts: [] });
    expect(g).toMatchObject({ evidence: "historical", gated: false, runs_at_parity: true, parity: null, cost_gate: null });
  });

  it("refuses a duplicated run, a fourth run, a mixed configuration, an incomplete run and an unphased run", () => {
    const three = [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c" })];
    const cases: RunRow[][] = [
      [row({ run_id: "a" }), row({ run_id: "a" }), row({ run_id: "c" })],
      [...three, row({ run_id: "d" })],
      [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c", config_hash: "other" })],
      [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c", deals_ok: 29, complete: false, parity: false })],
      [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c", status: "aborted", complete: false, parity: false })],
    ];
    for (const rs of cases) {
      const [g] = cells(rs, 0.0582, { receipts: named(rs), started: startedAt(rs) });
      expect(g.parity).toBe(false);
      expect(g.problems.length).toBeGreaterThan(0);
    }
    const unphased = cells(three.map((r) => ({ ...r, phase: null })), 0.0582)[0];
    expect(unphased.problems).toContain("no recorded phase");
    expect(unphased.parity).toBe(null);
    expect(base.complete).toBe(true);
  });

  it("takes a run's phase from its launch receipt, else from the reservation it ran under", () => {
    const receipts: Receipt[] = [
      { ts: "2026-12-16T01:00:00Z", cell: "sonnet-low", split: "visible-test", kind: "reserve", ref: "r1" },
      { ts: "2026-12-16T01:30:00Z", cell: "sonnet-low", split: "visible-test", kind: "settle", ref: "r1" },
      { ts: "2026-12-16T02:00:00Z", cell: "sonnet-low", split: "visible-test", kind: "reserve", ref: "r2" },
      { ts: "2026-12-16T02:30:00Z", cell: "sonnet-low", split: "visible-test", kind: "settle", ref: "r2" },
      { ts: "2026-12-16T03:00:00Z", cell: "sonnet-low", split: "visible-test", kind: "run", ref: "r3", phase: "confirm", run_id: "run-named" },
    ];
    const at = (run_id: string, started_at: string, split = "visible-test") => phaseOf({ run_id, started_at, prototype: "proto-b-ct-sonnet-low", split }, receipts);
    expect(at("run-1", "2026-12-16T01:10:00Z")).toBe("selection");
    expect(at("run-2", "2026-12-16T02:10:00Z")).toBe("confirm");
    expect(at("run-3", "2026-12-16T01:45:00Z")).toBe(null);
    expect(at("run-named", "2026-12-16T03:00:01Z")).toBe("confirm");
  });

  it("reconciles a group against its receipts: an attempt not loaded, a receipt for another cell, an unsettled or missing reservation, an unreadable folder", () => {
    const g = { cell: "x", split: "visible-test", phase: "confirm" };
    const rs = [row({ run_id: "a" }), row({ run_id: "b" }), row({ run_id: "c" })];
    const started = startedAt(rs);
    const good = named(rs);
    expect(reconcile(g, rs, good, [], started)).toEqual([]);
    const fourth = [...good, { ts: "2026-12-16T05:20:00Z", cell: "x", split: "visible-test", kind: "launch", ref: "r", phase: "confirm", run_id: "d" }];
    expect(reconcile(g, rs, fourth, [], started)).toEqual(["d recorded as an attempt but not loaded (absent or unreadable)"]);
    const wrongCell = good.map((x) => (x.run_id === "a" ? { ...x, cell: "y" } : x));
    expect(reconcile(g, rs, wrongCell, [], started)).toContain("a receipt names another cell or split");
    expect(reconcile(g, rs, good.filter((x) => x.kind !== "settle"), [], started)).toContain("a reservation not settled exactly once");
    expect(reconcile(g, rs, good.filter((x) => x.kind !== "reserve"), [], started)).toContain("a has no single matching reservation");
    expect(reconcile(g, rs, good.map((x) => (x.kind === "settle" ? { ...x, kind: "settle_failed" } : x)), [], started)).toContain("a reservation has a failed or deferred settlement");
    expect(reconcile(g, rs, good.map((x) => (x.kind === "settle" ? { ...x, usd: 0 } : x)), [], started)).toContain("reservation r settled an amount other than its runs' spend");
    expect(reconcile(g, rs, named(rs, { config_hash: "" }), [], started)).toContain("a receipt without its configuration hash");
    expect(reconcile(g, rs, named(rs, { ts: "1900-01-01T00:00:00Z" }), [], started)).toContain("a receipt outside its reservation");
    expect(reconcile(g, rs, [...good, { ts: "2026-12-16T06:00:00Z", cell: "x", split: "visible-test", kind: "reserve", ref: "r2", phase: "confirm" }], [], started)).toContain("reservation r2 names no run");
    expect(reconcile(g, rs, named(rs, { ref: "mock" }), [], started, "paid")).toContain("a has a mock receipt in a paid analysis");
    expect(reconcile(g, rs, good, [{ dir: "run-z", file: "run.json", reason: "invalid_json" }], started)).toEqual(["1 unreadable run folders, which may be attempts of this group"]);
    const [grp] = cells(rs, 0.0582, { receipts: fourth, started });
    expect(grp.parity).toBe(false);
    expect(grp.cost_gate).toBe(false);
  });

  it("reports an unreadable bundle by file and reason code, never the parser's message, in the JSON and on stdout", () => {
    const data = mkdtempSync(join(tmpdir(), "ct-analyze-"));
    const dir = join(data, "runs-mock", "run-20261216T000000-bad000");
    mkdirSync(dir, { recursive: true });
    const marker = "SYNTHETIC-DEAL-TEXT-MARKER";
    cpSync(join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0], "run.json"), join(dir, "run.json"));
    writeFileSync(join(dir, "events.jsonl"), `{"event":"run.start"}\n{"event":"log","note":"${marker} ${marker}\n`);
    writeFileSync(join(dir, "findings.jsonl"), "");
    expect(loadRuns(join(data, "runs-mock")).unreadable).toEqual([{ dir: "run-20261216T000000-bad000", file: "events.jsonl", reason: "invalid_json_line", line: 2 }]);
    // Three loadable bundles carrying the marker: as a total, as an abort detail, and inside a malformed B log record.
    const src = join(REPO_ROOT, "eval/runs", BASELINE_RUNS[0]);
    const copy = (id: string, edit: (run: Record<string, any>, events: string) => [Record<string, any>, string]) => {
      const d = join(data, "runs-mock", id);
      mkdirSync(d, { recursive: true });
      const [run, events] = edit(JSON.parse(readFileSync(join(src, "run.json"), "utf8")), readFileSync(join(src, "events.jsonl"), "utf8"));
      writeFileSync(join(d, "run.json"), JSON.stringify({ ...run, run_id: id, system: "B-ct-x-mock" }));
      writeFileSync(join(d, "events.jsonl"), events);
      cpSync(join(src, "findings.jsonl"), join(d, "findings.jsonl"));
    };
    copy("run-20261216T000001-cost00", (run, ev) => [{ ...run, totals: { ...run.totals, cost_usd: marker } }, ev]);
    copy("run-20261216T000002-abort0", (run, ev) => [{ ...run, aborted: { reason: marker, cap: marker } }, ev.replace('"event":"run.end"', `"event":"run.aborted","attributes":{"clarity.detail":"${marker}"}},\n{"schema":"clarity-event/v1","seq":0,"ts":"2026-11-29T02:03:12.610Z","event":"run.end"`).split("\n").filter((l) => { try { JSON.parse(l); return true; } catch { return false; } }).join("\n")]);
    copy("run-20261216T000003-blog00", (run, ev) => [run, ev.split("\n").map((l) => {
      if (!l.includes('"clarity.b.kind":"coverage"')) return l;
      const e = JSON.parse(l);
      return JSON.stringify({ ...e, attributes: { ...e.attributes, "clarity.b.json": `{${marker}` } });
    }).join("\n")]);
    const out = join(data, "summary.json");
    const res = spawnSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/cost-tune/analyze.ts"), "--data", data, "--mock", "--out", out], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(res.status, res.stderr.slice(0, 200).replace(/SYNTHETIC[^\s]*/g, "<marker>")).toBe(0);
    const stdout = res.stdout;
    const json = readFileSync(out, "utf8");
    expect(stdout).toContain("UNREADABLE run-20261216T000000-bad000: events.jsonl invalid_json_line line 2");
    for (const text of [stdout, res.stderr, json]) expect(text).not.toContain("SYNTHETIC");
    expect(JSON.parse(json).runs.find((r: RunRow) => r.run_id.endsWith("cost00")).integrity).toContain("invalid_cost_usd in totals");
    expect(JSON.parse(json).runs.find((r: RunRow) => r.run_id.endsWith("blog00")).integrity.join(";")).toMatch(/malformed B log records/);
    expect(JSON.parse(json).unreadable_runs).toHaveLength(1);
  }, 60_000);

  it("keeps a mock run's receipts apart from the paid ledger, and analyzes a mock group without reservation problems", () => {
    const data = mkdtempSync(join(tmpdir(), "ct-mock-"));
    execFileSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/cost-tune/run.ts"), "--cell", "sonnet-low", "--split", "dev", "--phase", "screen", "--data", data, "--mock"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(existsSync(join(data, "ledger-receipts.jsonl"))).toBe(false);
    const mockReceipts = readFileSync(join(data, "mock-receipts.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Receipt);
    expect(mockReceipts.map((x) => [x.kind, x.ref, x.cell, x.phase])).toEqual([["launch", "mock", "sonnet-low", "screen"], ["run", "mock", "sonnet-low", "screen"]]);
    const out = join(data, "summary.json");
    execFileSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/cost-tune/analyze.ts"), "--data", data, "--mock", "--out", out], { cwd: REPO_ROOT, encoding: "utf8" });
    const group = (JSON.parse(readFileSync(out, "utf8")).cells as { cell: string; split: string; phase: string; runs: number; problems: string[] }[]).find((c) => c.cell === "sonnet-low");
    const summary = JSON.parse(readFileSync(out, "utf8"));
    expect(group).toMatchObject({ split: "dev", phase: "screen", runs: 1, problems: [], evidence: "mock", parity: null, cost_gate: null });
    expect(summary.mode).toBe("mock");
    expect(summary.runs.find((r: RunRow) => r.cell === "sonnet-low").mock).toBe(true);
  }, 120_000);

  it("labels a mock visible-test triple as mock, on stdout and in the JSON, and never gates it", () => {
    const data = mkdtempSync(join(tmpdir(), "ct-mockvt-"));
    execFileSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/cost-tune/run.ts"), "--cell", "haiku-low", "--split", "visible-test", "--phase", "selection", "--repeat", "3", "--data", data, "--mock"], { cwd: REPO_ROOT, encoding: "utf8" });
    const out = join(data, "summary.json");
    const stdout = execFileSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/cost-tune/analyze.ts"), "--data", data, "--mock", "--out", out], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(stdout).toContain("MOCK ANALYSIS");
    expect(stdout).toMatch(/MOCK haiku-low selection/);
    const g = JSON.parse(readFileSync(out, "utf8")).cells.find((c: { cell: string }) => c.cell === "haiku-low");
    expect(g).toMatchObject({ evidence: "mock", gated: false, parity: null, cost_gate: null });
    // The same mock runs in a paid analysis are refused.
    const paid = cells(JSON.parse(readFileSync(out, "utf8")).runs.filter((r: RunRow) => r.mock), 0.0582, { mode: "paid" })[0];
    expect(paid.problems).toContain("mock runs in a paid analysis");
  }, 240_000);

  it("on the committed archive, gates only the named v2 confirm, and fails it when its settlement is dropped, failed or for another cell", () => {
    const results = JSON.parse(readFileSync(join(REPO_ROOT, "docs/evaluation/cost-tune-results.json"), "utf8")) as { runs: RunRow[] };
    const receipts = readFileSync(join(REPO_ROOT, "docs/evaluation/cost-tune-spend.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Receipt);
    const group = (cell: string, phase: string, rs: Receipt[]) => {
      const runs = results.runs.filter((r) => r.cell === cell && r.phase === phase);
      return cells(runs, 0.0582, { receipts: rs, started: new Map(runs.map((r) => [r.run_id, r.started_at])) })[0];
    };
    expect(group("sonnet-early-v2", "confirm", receipts)).toMatchObject({ evidence: "named", gated: true, parity: true, cost_gate: true, problems: [] });
    // v1's confirm has no launch or run receipts: reported, not gated, with or without its settlement (line 26).
    const v1Settle = receipts.find((x) => x.kind === "settle" && x.cell === "sonnet-early" && x.split === "visible-test" && x.ts > "2026-12-16T03:20")!;
    for (const rs of [receipts, receipts.filter((x) => x !== v1Settle), receipts.map((x) => (x === v1Settle ? { ...x, kind: "settle_failed" } : x))]) {
      expect(group("sonnet-early-v1", "confirm", rs)).toMatchObject({ evidence: "historical", gated: false, parity: null, cost_gate: null });
    }
    const v2Settle = receipts.find((x) => x.kind === "settle" && x.cell === "sonnet-early-v2")!;
    const variants: Receipt[][] = [
      receipts.filter((x) => x !== v2Settle),
      receipts.map((x) => (x === v2Settle ? { ...x, kind: "settle_failed" } : x)),
      receipts.map((x) => (x === v2Settle ? { ...x, cell: "sonnet-low", split: "dev", phase: "screen", usd: 0 } : x)),
      receipts.map((x) => (x.cell === "sonnet-early-v2" && x.kind === "run" ? { ...x, config_hash: "" } : x)),
      receipts.map((x, i, all) => (x === all.filter((y) => y.cell === "sonnet-early-v2" && y.kind === "run")[0] ? { ...x, ts: "1900-01-01T00:00:00.000Z" } : x)),
    ];
    for (const rs of variants) expect(group("sonnet-early-v2", "confirm", rs)).toMatchObject({ gated: true, parity: false, cost_gate: false });
    // Without its named receipts, v2 is historical: never a silent pass.
    expect(group("sonnet-early-v2", "confirm", receipts.filter((x) => !(x.cell === "sonnet-early-v2" && x.kind === "run")))).toMatchObject({ gated: false, parity: null });
  });

  it("places every committed run of the experiment in the phase cost-tune.md section 2 gives it", () => {
    // Run-id suffixes and phases from the per-run and per-configuration tables in docs/evaluation/cost-tune.md section 2.
    const expected: Record<string, string> = {
      "00cd9f": "control", "6162d8": "control",
      "4767e4": "screen", "4c1e81": "screen", "cd4620": "screen", "986861": "screen", "28cdb3": "screen", "c6815d": "screen", "46f641": "screen",
      "2b097e": "selection", "b0da48": "selection", "dedf6d": "selection", "3cfe67": "selection", "f0af15": "selection", "23ad35": "selection",
      "87fec6": "selection", "d0f627": "selection", "7a39fc": "selection",
      "68be74": "confirm", "cc5a7a": "confirm", "784184": "confirm", "cb539d": "confirm", "aae5a8": "confirm", "d87a4e": "confirm",
    };
    const results = JSON.parse(readFileSync(join(REPO_ROOT, "docs/evaluation/cost-tune-results.json"), "utf8")) as { runs: RunRow[] };
    const receipts = readFileSync(join(REPO_ROOT, "docs/evaluation/cost-tune-spend.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Receipt);
    const experiment = results.runs.filter((r) => r.phase !== "baseline");
    expect(experiment.map((r) => r.run_id.slice(-6)).sort()).toEqual(Object.keys(expected).sort());
    for (const r of experiment) {
      const want = expected[r.run_id.slice(-6)];
      expect(r.phase, r.run_id).toBe(want);
      expect(phaseOf({ run_id: r.run_id, started_at: r.started_at, prototype: r.prototype, split: r.split }, receipts), r.run_id).toBe(want);
    }
  });
});
