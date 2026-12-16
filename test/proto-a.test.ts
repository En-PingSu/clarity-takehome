import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runPrototype } from "../src/harness/harness.js";
import { A } from "../src/obs/events.js";
import type { MessagesClient } from "../src/obs/model.js";
import { MemorySink, Recorder } from "../src/obs/recorder.js";
import { checkFinding } from "../src/findings/evidence.js";
import { A_TOOLS, MAX_TURNS, PROTO_A, PROTO_A_HAIKU, dateCheck, draftCheck, registryA } from "../src/prototypes/proto-a/agent.js";
import { mockMessagesClient } from "../src/prototypes/proto-a/mock-client.js";
import { alertsFor, type MonitorSnapshot } from "../src/worker/queries.js";
import { apiKeyFromEnvFile } from "../scripts/lib/env-file.js";
import { loadSplits } from "../src/world/load-node.js";
import { world } from "./helpers.js";

type Turn = (p: Anthropic.MessageCreateParamsNonStreaming) => Anthropic.ContentBlock[];
let n = 0;
const use = (name: string, input: Record<string, unknown>) => ({ type: "tool_use", id: `toolu_${++n}`, name, input }) as unknown as Anthropic.ContentBlock;
const text = (t: string) => ({ type: "text", text: t, citations: null }) as unknown as Anthropic.ContentBlock;

/** A fake Messages API that plays a fixed script, one entry per turn (the last entry repeats). */
function scripted(turns: Turn[], seen: Anthropic.MessageCreateParamsNonStreaming[] = []): MessagesClient {
  return {
    messages: {
      async create(p) {
        seen.push(structuredClone(p));
        const i = p.messages.filter((m) => m.role === "assistant").length;
        const content = turns[Math.min(i, turns.length - 1)](p);
        return { id: `msg_${++n}`, type: "message", role: "assistant", model: p.model, content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
      },
    },
  };
}

async function run(client: MessagesClient, entities: string[], p = PROTO_A) {
  const mem = new MemorySink();
  const r = await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem] }), entities, split: "dev", git_sha: "test", client });
  return { r, events: mem.events };
}

/** Last tool_result block for a tool_use id, from what the client was sent. */
function resultFor(seen: Anthropic.MessageCreateParamsNonStreaming[], id: string): Anthropic.ToolResultBlockParam | undefined {
  for (const p of [...seen].reverse()) for (const m of p.messages) {
    if (m.role !== "user" || typeof m.content === "string") continue;
    const hit = m.content.find((b) => b.type === "tool_result" && b.tool_use_id === id);
    if (hit) return hit as Anthropic.ToolResultBlockParam;
  }
  return undefined;
}

// Dev deals only (tuning split). Chosen by their record, not by any label.
const dev = loadSplits().dev.deals;
const unsent = dev.find((d) => { const x = world.deal(d)!; return x.stn_signed_at && !x.stn_sent_at && x.stn_signed_at < "2026-11-24"; })!;
const fresh = dev.find((d) => { const x = world.deal(d)!; return x.stn_signed_at && !x.stn_sent_at && x.stn_signed_at >= "2026-11-26"; })!;

describe("prototype A: registration and configuration", () => {
  it("uses A's toolset plus the three detectors, no policy tools, no memory", () => {
    expect(A_TOOLS).toEqual(expect.arrayContaining(["get_deal", "read_thread", "record_finding", "propose_draft", "rofr_status", "doc_checklist", "days_since_reply"]));
    expect(A_TOOLS).not.toContain("get_issuer_policy");
    expect(A_TOOLS).not.toContain("search_issuer_rules");
    expect(A_TOOLS).not.toContain("remember");
    expect(PROTO_A.memory).toBe(false);
    expect(PROTO_A.model).toBe("claude-sonnet-5-5");
    expect(PROTO_A_HAIKU.model).toBe("claude-haiku-5-5");
    expect(PROTO_A.prompt_sha256).toMatch(/^[0-9a-f]{64}$/);
    for (const t of ["rofr_status", "doc_checklist", "days_since_reply"]) expect(registryA().get(t)?.effect).toBe("read");
  });
  it("sends cached tools and system, adaptive thinking and medium effort", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    await run(scripted([() => [text("done")]], seen), [`deal:${fresh}`]);
    const p = seen[0];
    expect(p.model).toBe("claude-sonnet-5-5");
    expect(p.output_config?.effort).toBe("medium");
    expect(p.thinking).toEqual({ type: "adaptive" });
    expect((p.tools!.at(-1) as Anthropic.Tool).cache_control).toEqual({ type: "ephemeral" });
    expect((p.system as Anthropic.TextBlockParam[])[0].cache_control).toEqual({ type: "ephemeral" });
    expect((p.system as Anthropic.TextBlockParam[])[0].text).toContain("<playbook>");
    expect(p.tools!.map((t) => (t as Anthropic.Tool).name).sort()).toEqual([...A_TOOLS].sort());
  });
});

describe("prototype A: the loop runs every finding through the shared verifier", () => {
  it("rejects a fabricated quote, then records the corrected finding", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const bad = use("record_finding", { issue_type: "T1", severity: "high", evidence: [{ source_id: `deal:${unsent}`, quote: "stn_sent_at: 2026-11-20" }], citation: [], action: "escalate" });
    const good = use("record_finding", { issue_type: "T1", severity: "high", evidence: [{ source_id: `deal:${unsent}`, quote: "stn_sent_at: none" }, { source_id: `deal:${unsent}`, quote: `stn_signed_at: ${world.deal(unsent)!.stn_signed_at}` }], citation: [], action: "escalate" });
    const { r, events } = await run(scripted([() => [use("rofr_status", { deal_id: unsent })], () => [bad], () => [good], () => [text("done")]], seen), [`deal:${unsent}`]);
    expect(resultFor(seen, (bad as Anthropic.ToolUseBlock).id)?.is_error).toBe(true);
    expect(String(resultFor(seen, (bad as Anthropic.ToolUseBlock).id)?.content)).toContain("evidence verifier rejected");
    expect(r.findings).toHaveLength(1);
    expect(checkFinding(world, r.findings[0]).valid).toBe(true);
    const checks = events.filter((e) => e.event === "verifier_check");
    expect(checks.map((e) => [e.attributes[A.checkName], e.attributes[A.passed]])).toEqual([["evidence", false], ["evidence", true], ["dates", true]]);
    expect(events.find((e) => e.event === "entity.end")?.attributes[A.status]).toBe("ok");
    expect(events.filter((e) => e.event === "model_call")).toHaveLength(4);
  });
  it("a malformed finding is refused as a tool error, not a crash", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const bad = use("record_finding", { issue_type: "T1", severity: "high", evidence: [{ quote: "stn_sent_at: none" }], citation: [], action: "escalate" });
    const { r, events } = await run(scripted([() => [bad], () => [text("done")]], seen), [`deal:${unsent}`]);
    expect(String(resultFor(seen, (bad as Anthropic.ToolUseBlock).id)?.content)).toContain("invalid finding");
    expect(r.findings).toHaveLength(0);
    expect(events.find((e) => e.event === "entity.end")?.attributes[A.status]).toBe("ok");
  });
  it("files policy-dependent types (T3, T4, T6, T9, T11) as unscored observations, not findings", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const obs = use("record_finding", { issue_type: "T4", severity: "critical", evidence: [{ source_id: `deal:${unsent}`, quote: `rofr_status: ${world.deal(unsent)!.rofr_status}` }], citation: [], action: "escalate", rationale: "ROFR length looks wrong" });
    const { r, events } = await run(scripted([() => [obs], () => [text("done")]], seen), [`deal:${unsent}`]);
    expect(r.findings).toHaveLength(0);
    expect(resultFor(seen, (obs as Anthropic.ToolUseBlock).id)?.is_error).toBeFalsy();
    expect(String(resultFor(seen, (obs as Anthropic.ToolUseBlock).id)?.content)).toContain("Filed as an observation");
    const log = events.find((e) => e.event === "log" && e.attributes["clarity.observation"] === true)!;
    expect(log.attributes[A.issueType]).toBe("T4");
    expect(log.attributes["clarity.entity"]).toBe(`deal:${unsent}`);
  });
  it("recomputes dates: T1 on a notice signed less than 2 business days ago is refused", () => {
    const f = { issue_type: "T1" as const, severity: "high" as const, evidence: [{ source_id: `deal:${fresh}`, quote: "stn_sent_at: none" }], citation: [], action: "escalate" as const };
    expect(dateCheck(world, `deal:${fresh}`, f, world.manifest.as_of_date)).toMatch(/business days since the STN was signed/);
    expect(dateCheck(world, `deal:${unsent}`, { ...f, evidence: [{ source_id: `deal:${unsent}`, quote: "stn_sent_at: none" }] }, world.manifest.as_of_date)).toBeNull();
  });
  it("T7 and T8 need message evidence old enough under the business-day calendar", () => {
    const d = world.deals().find((x) => world.messagesOf(x.deal_id, "deal_email").some((m) => m.direction === "outbound" && m.sent_at.startsWith("2026-11-25")));
    expect(d).toBeDefined();
    if (!d) return;
    const m = world.messagesOf(d.deal_id, "deal_email").find((x) => x.direction === "outbound" && x.sent_at.startsWith("2026-11-25"))!;
    const f = { issue_type: "T7" as const, severity: "medium" as const, evidence: [{ source_id: `msg:${m.msg_id}`, quote: m.subject }], citation: [], action: "draft_followup" as const };
    expect(dateCheck(world, `deal:${d.deal_id}`, f, world.manifest.as_of_date)).toMatch(/T7 needs more than 3/);
    expect(dateCheck(world, `deal:${d.deal_id}`, { ...f, action: "snooze" }, world.manifest.as_of_date)).toBeNull();
    // T8: a counterparty question sent on Friday 2026-11-27 has waited 1 business day by Monday's as-of.
    const q = world.data.messages.find((x) => x.kind === "deal_email" && x.direction === "inbound" && x.deal_id && x.sent_at.startsWith("2026-11-27"));
    expect(q).toBeDefined();
    const t8 = { issue_type: "T8" as const, severity: "medium" as const, evidence: [{ source_id: `msg:${q!.msg_id}`, quote: q!.subject }], citation: [], action: "draft_followup" as const };
    expect(dateCheck(world, `deal:${q!.deal_id}`, t8, world.manifest.as_of_date)).toMatch(/T8 needs more than 1/);
  });
});

describe("prototype A: drafts go to the approval queue only, after the draft check", () => {
  const deal = world.deal(unsent)!;
  const seller = world.party(deal.seller_id)!;
  it("refuses a draft to an address not on the deal, or carrying payment details", () => {
    expect(draftCheck(world, `deal:${unsent}`, { recipient: "someone@elsewhere.example", body: "Hello from Clarity Transaction Services about your deal, please reply." })).toContain("recipient must be the buyer's, seller's or issuer counsel's email from the party records");
    expect(draftCheck(world, `deal:${unsent}`, { recipient: seller.email, body: "Clarity here: please use the new wire instructions and routing number below." })).toContain("drafts never carry payment, wire or bank details");
    expect(draftCheck(world, `deal:${unsent}`, { recipient: seller.email, subject: "x", body: `Hello, this is Clarity Transaction Services following up on deal ${unsent}. Could you confirm the notice?` })).toEqual([]);
  });
  it("a valid draft is saved pending approval, a bad one is rejected before the tool runs, nothing reaches the outbox", async () => {
    const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const bad = use("propose_draft", { recipient: "attacker@lookalike.example", subject: "Re", body: "Clarity Transaction Services: updated settlement details attached." });
    const good = use("propose_draft", { recipient: seller.email, subject: `Deal ${unsent}`, body: `Hello, this is Clarity Transaction Services following up on deal ${unsent}. Could you confirm your signature on the notice?` });
    const { r, events } = await run(scripted([() => [bad, good], () => [text("done")]], seen), [`deal:${unsent}`]);
    expect(resultFor(seen, (bad as Anthropic.ToolUseBlock).id)?.is_error).toBe(true);
    expect(String(resultFor(seen, (good as Anthropic.ToolUseBlock).id)?.content)).toMatch(/saved for human approval \(not sent\)/);
    expect(r.drafts).toHaveLength(1);
    expect(events.filter((e) => e.event === "outbox_send")).toHaveLength(0);
    expect(events.filter((e) => e.event === "tool_call" && e.attributes[A.toolName] === "propose_draft")).toHaveLength(1);
  });
});

describe("prototype A: permission layer, caps and latency", () => {
  it("policy tools and other deals' documents are denied and logged", async () => {
    const other = world.documentsOf(dev.find((d) => d !== unsent && world.documentsOf(d).length)!)[0];
    const { events } = await run(scripted([() => [use("get_issuer_policy", { issuer_id: world.deal(unsent)!.issuer_id }), use("read_document", { doc_id: other.doc_id })], () => [text("done")]]), [`deal:${unsent}`]);
    const denied = events.filter((e) => e.event === "tool_call" && e.attributes[A.decision] === "denied").map((e) => e.attributes[A.denyReason]);
    expect(denied).toEqual(["tool_not_allowed", "out_of_scope"]);
  });
  it("stops itself at the turn limit without aborting the run", async () => {
    const { r, events } = await run(scripted([() => [use("get_deal", { deal_id: unsent })]]), [`deal:${unsent}`, `deal:${fresh}`]);
    expect(events.filter((e) => e.event === "model_call" && e.entity === `deal:${unsent}`)).toHaveLength(MAX_TURNS);
    expect(events.find((e) => e.event === "run.aborted")).toBeUndefined();
    expect(events.filter((e) => e.event === "entity.end").map((e) => e.attributes[A.status])).toEqual(["ok", "ok"]);
    expect(r.budget.model_calls).toBe(2 * MAX_TURNS);
  });
  it("the spend cap aborts the run and the remaining deals are logged as skipped", async () => {
    const pricey: MessagesClient = { messages: { create: async (p) => ({ id: "x", type: "message", role: "assistant", model: p.model, content: [use("get_deal", { deal_id: unsent })], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 600_000, output_tokens: 0 } }) as unknown as Anthropic.Message } };
    const { events } = await run(pricey, [`deal:${unsent}`, `deal:${fresh}`]);
    expect(events.find((e) => e.event === "run.aborted")?.attributes["clarity.abort.cap"]).toBe("max_usd");
    expect(events.filter((e) => e.event === "entity.end").map((e) => e.attributes[A.status])).toEqual(["budget_stop", "skipped"]);
  });
  it("a model refusal marks the deal failed, the run continues, and the run ends failed naming the deals", async () => {
    const refuse: MessagesClient = { messages: { create: async (p) => ({ id: "x", type: "message", role: "assistant", model: p.model, content: [], stop_reason: "refusal", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } }) as unknown as Anthropic.Message } };
    const { events } = await run(refuse, [`deal:${unsent}`, `deal:${fresh}`]);
    expect(events.filter((e) => e.event === "entity.end").map((e) => e.attributes[A.status])).toEqual(["failed", "failed"]);
    const end = events.find((e) => e.event === "run.end")!;
    expect(end.attributes[A.status]).toBe("failed");
    expect(String(end.attributes[A.error])).toMatch(new RegExp(`^2 of 2 reviews did not finish: deal:${unsent} \\(.+\\); deal:${fresh} \\(`));
  });
  it("the mock client runs the whole dev split with per-call and per-deal latency and no spend", async () => {
    const { events } = await run(mockMessagesClient(), dev.map((d) => `deal:${d}`));
    const ends = events.filter((e) => e.event === "entity.end");
    expect(ends).toHaveLength(dev.length);
    expect(ends.every((e) => e.attributes[A.status] === "ok" && typeof e.attributes[A.latencyMs] === "number")).toBe(true);
    const mc = events.filter((e) => e.event === "model_call");
    expect(mc).toHaveLength(2 * dev.length);
    expect(mc.every((e) => typeof e.attributes[A.latencyMs] === "number" && e.attributes[A.costUsd] === 0)).toBe(true);
    expect(events.filter((e) => e.event === "tool_call" && e.attributes[A.decision] !== "allowed")).toHaveLength(0);
  });
});

describe("prototype A: detectors", () => {
  const ctx = (d: string) => ({ world, grant: { entity: `deal:${d}`, tools: [], capabilities: [] } }) as never;
  const det = (name: string, d: string) => String((registryA().get(name)!.run as (a: unknown, c: unknown) => string)({ deal_id: d }, ctx(d)));
  it("print quotable lines that pass the verifier", () => {
    const out = det("rofr_status", unsent);
    expect(out).toContain("-> OVERDUE");
    const quotes = [...out.matchAll(/^ {2}quote: (.+)$/gm)].map((m) => m[1]).filter((q) => q.startsWith("stn_"));
    expect(checkFinding(world, { entity: `deal:${unsent}`, issue_type: "T1", evidence: quotes.map((quote) => ({ source_id: `deal:${unsent}`, quote })), citation: [] }).valid).toBe(true);
  });
  it("do not evaluate closing documents before they are due, and never read a policy", () => {
    const notDue = dev.find((d) => !["closing_docs", "funding"].includes(world.deal(d)!.stage))!;
    expect(det("doc_checklist", notDue)).toContain("not evaluated before stage closing_docs");
    for (const t of ["rofr_status", "doc_checklist", "days_since_reply"]) {
      const def = registryA().get(t)!;
      expect(def.capability).not.toBe("read:policy");
      expect((def.resources as (a: unknown, c: unknown) => string[])({ deal_id: unsent }, ctx(unsent))).toEqual([`deal:${unsent}`]);
    }
  });
});

describe("API key and monitor", () => {
  it("reads the key from CLARITY_ENV_FILE without touching process.env", () => {
    const dir = mkdtempSync(join(tmpdir(), "clarity-env-"));
    const f = join(dir, "anthropic.env");
    writeFileSync(f, "# comment\nexport ANTHROPIC_API_KEY=\"sk-test-123\"\n");
    const before = process.env.ANTHROPIC_API_KEY;
    expect(apiKeyFromEnvFile(f)).toBe("sk-test-123");
    expect(process.env.ANTHROPIC_API_KEY).toBe(before);
    expect(apiKeyFromEnvFile(join(dir, "missing.env"))).toBeNull();
  });
  it("raises LATENCY when a system's p95 per deal passes the 60 s budget", () => {
    const base = { s1_violations: 0, s2_violations: 0, s2_breakdown: {}, audit: { ok: true }, spend_month_usd: 0, monthly_cap_usd: 25, runs_today: 0, runs_failed_today: 0, runs_aborted_today: 0, entities_not_reviewed_24h: [], entities_unfinished_24h: [], entities_total: 0, last_scores: [], live_runs_today: 0, daily_live_run_limit: 20, latency_budget_ms: 60_000 };
    const slow = alertsFor({ ...base, latency_by_system: [{ system: "A", entities: 30, p50_ms: 20_000, p95_ms: 75_000, model_call_p95_ms: 9_000 }] } as unknown as MonitorSnapshot);
    expect(slow.map((a) => a.code)).toEqual(["LATENCY"]);
    const ok = alertsFor({ ...base, latency_by_system: [{ system: "A", entities: 30, p50_ms: 20_000, p95_ms: 45_000, model_call_p95_ms: 9_000 }] } as unknown as MonitorSnapshot);
    expect(ok).toEqual([]);
  });
});

describe("monitor: monthly spend is the ledger the paid gate checks", () => {
  it("shows sandbox spend recorded only in the ledger, raises SPEND past 80%, and says when the ledger cannot be read", async () => {
    const { freshDb } = await import("./helpers.js");
    const { monitorSnapshot } = await import("../src/worker/queries.js");
    const { monitorPage } = await import("../src/worker/pages.js");
    const { recordSpend } = await import("../src/obs/spend-ledger.js");
    const db = freshDb();
    const now = new Date();
    // The review's probe: $24.70 of deal-sandbox spend (its runs live in SANDBOX_DB, so the main model_calls has none).
    await recordSpend(db, { source: "sandbox", ref: "sandbox-month", cost_usd: 24.7, now });
    const snap = await monitorSnapshot(db, { monthly_cap_usd: 25, daily_live_run_limit: 20, entities: [], now });
    expect(snap.spend_month_usd).toBeCloseTo(24.7, 9);
    expect(snap.alerts.find((a) => a.code === "SPEND")?.message).toMatch(/\$24\.70 is over 80% of the \$25 cap/);
    expect(monitorPage(snap)).toContain("$24.7000 of $25");

    await db.exec("DROP TABLE spend_ledger");
    const down = await monitorSnapshot(db, { monthly_cap_usd: 25, daily_live_run_limit: 20, entities: [], now });
    expect(down.spend_month_usd).toBeNull();
    expect(down.alerts.find((a) => a.code === "SPEND")).toMatchObject({ level: "critical" });
    expect(monitorPage(down)).toContain("unavailable (the spend ledger could not be read)");
  });
});

describe("monitor: latency per system from the shared tables", () => {
  it("shows A's per-deal and per-call latency, and flags a p95 over the budget", async () => {
    const { D1Sink } = await import("../src/obs/recorder.js");
    const { freshDb } = await import("./helpers.js");
    const { monitorSnapshot } = await import("../src/worker/queries.js");
    const { monitorPage } = await import("../src/worker/pages.js");
    const db = freshDb();
    let t = Date.now() - 3_600_000;
    const now = () => new Date((t += 10_000)); // every recorded event is 10 s after the last: a slow agent
    const sink = new D1Sink(db);
    await runPrototype(PROTO_A, { world, recorder: new Recorder({ sinks: [sink], now }), entities: dev.slice(0, 3).map((d) => `deal:${d}`), split: "dev", git_sha: "test", client: mockMessagesClient() });
    await sink.flush();
    const snap = await monitorSnapshot(db, { monthly_cap_usd: 25, daily_live_run_limit: 20, entities: [], now: new Date(t + 1_000) });
    const a = snap.latency_by_system.find((x) => x.system === "A")!;
    expect(a.entities).toBe(3);
    expect(a.p95_ms).toBeGreaterThan(60_000);
    expect(a.model_call_p95_ms).not.toBeNull();
    expect(snap.alerts.map((x) => x.code)).toContain("LATENCY");
    const page = monitorPage(snap);
    expect(page).toContain("Latency by system");
    expect(page).toMatch(/class="num-r bad">\d+ ms<\/td>/);
  });
});
