/**
 * Resumed script runs keep historical and ambiguous spend (third review): an older bundle's unknown
 * cost is read from its run.end event, and a paid call that fails without a usable answer leaves its
 * estimate in the round or task ledger, so a resume does not reuse that headroom.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { costUsd, normalizeUsage } from "../src/obs/pricing.js";
import { loggedSpendUsd } from "../scripts/lib/common.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../scripts/lib/unknown-spend.js";
import { CapReached, guard, ledgerSpend } from "../scripts/graph3/spend.js";
import { REPO_ROOT } from "../src/world/load-node.js";

describe("an older bundle's unknown cost", () => {
  it("is read from its run.end event when run.json does not carry it", () => {
    const root = mkdtempSync(join(tmpdir(), "bundle-legacy-"));
    const dir = join(root, "run-old");
    mkdirSync(dir);
    // Written by the first fix round: run.json totals without cost_unknown_usd, the event with it.
    writeFileSync(join(dir, "run.json"), JSON.stringify({ run_id: "run-old", prototype: "C", config: { spend_group: "g" }, budget_usd: 0.5, totals: { cost_usd: 0.1 } }));
    writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ event: "run.start", attributes: {} })}\n${JSON.stringify({ event: "run.end", attributes: { "clarity.cost_usd": 0.1, "clarity.run.cost_unknown_usd": 0.204058 } })}\n`);
    expect(loggedSpendUsd(root, (r) => r.prototype === "C")).toBeCloseTo(0.304058, 9);
    expect(loggedSpendUsd(root, (r) => (r.config as { spend_group?: string }).spend_group === "g")).toBeCloseTo(0.304058, 9);
  });
});

describe("ambiguous failures in the experiment ledgers", () => {
  const providerRefusal = () => new Anthropic.APIError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());

  it("round 3: an unknown outcome is written at its estimate, so a resume sees less headroom (the review's $3.92 + $0.0644 probe)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-unknown-"));
    const ledger = join(dir, "ledger.jsonl");
    writeFileSync(ledger, `${JSON.stringify({ step: "decide", cost_usd: 3.92 })}\n`);
    const { worst } = guard(dir, "claude-sonnet-5-5", 20_000, 4_000);
    expect(3.92 + worst).toBeLessThanOrEqual(4);
    await expect(sendRecordingUnknown(ledger, worst, { step: "decide", case_id: "R3-001" }, () => Promise.reject(new Error("socket hang up")))).rejects.toThrow(/hang up/);
    expect(ledgerSpend(dir)).toBeCloseTo(3.92 + Math.round(worst * 1e6) / 1e6, 9);
    const line = JSON.parse(readFileSync(ledger, "utf8").trim().split("\n").at(-1)!);
    expect(line).toMatchObject({ step: "decide", case_id: "R3-001", unknown: true, error_type: "Error" });
    // The resumed run's same call no longer fits.
    expect(() => guard(dir, "claude-sonnet-5-5", 20_000, 4_000)).toThrow(CapReached);
  });

  it("writes nothing for the provider's own pre-inference refusal, and writes the estimate for a null rejection or unreadable usage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-refusal-"));
    const ledger = join(dir, "ledger.jsonl");
    await expect(sendRecordingUnknown(ledger, 0.05, { step: "x" }, () => Promise.reject(providerRefusal()))).rejects.toThrow();
    expect(ledgerSpend(dir)).toBe(0);
    await expect(sendRecordingUnknown(ledger, 0.05, { step: "x" }, () => Promise.reject(null))).rejects.toBeNull();
    expect(ledgerSpend(dir)).toBeCloseTo(0.05, 9);
    expect(() => priceRecordingUnknown(ledger, 0.05, { step: "x" }, () => { throw new Error("usage is null"); })).toThrow(/usage is null/);
    expect(ledgerSpend(dir)).toBeCloseTo(0.1, 9);
    expect(await sendRecordingUnknown(ledger, 0.05, { step: "x" }, async () => "answer")).toBe("answer");
    expect(ledgerSpend(dir)).toBeCloseTo(0.1, 9);
  });

});

/**
 * The send paths of round 3 (paidCall, used by decide.ts and edges-llm.ts) and of the realism citation
 * run (citeTurn), driven with fake clients. The oracle is the Anthropic API's error contract: only a
 * response whose status and own error type agree (rate_limit_error 429, overloaded_error 529) was
 * refused before inference and is not billed. A 5xx, or a status without that error type (a gateway's
 * own reply), may have been billed and must leave an unknown line in the ledger.
 */
describe("round 3 and realism send paths with fake clients", () => {
  const typed = (status: number, type: string) => new Anthropic.APIError(status, { type: "error", error: { type, message: "x" } }, "x", new Headers());
  const notBilled: [string, () => unknown][] = [["typed 429", () => typed(429, "rate_limit_error")], ["typed 529", () => typed(529, "overloaded_error")]];
  const mayBeBilled: [string, () => unknown][] = [
    ["5xx", () => new Anthropic.APIError(502, undefined, "bad gateway", new Headers())],
    ["bare-status gateway 429", () => new Anthropic.APIError(429, undefined, "too many", new Headers())],
    ["bare-status 529", () => new Anthropic.APIError(529, { error: { type: "api_error" } }, "x", new Headers())],
    ["plain error with a status", () => Object.assign(new Error("gateway"), { status: 429 })],
  ];
  const rejecting = (err: () => unknown) => { let sent = 0; return { get sent() { return sent; }, messages: { create: async (): Promise<Anthropic.Message> => { sent++; throw err(); } } }; };
  const reply = { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } } as unknown as Anthropic.Message;
  const lines = (ledger: string): Record<string, unknown>[] => { try { return readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const params = { model: "claude-haiku-5-5", max_tokens: 100, messages: [{ role: "user" as const, content: "x" }] };

  it("round 3 (paidCall): an unknown line at the estimate for every failure except the provider's typed refusal", async () => {
    const { paidCall } = await import("../scripts/graph3/spend.js");
    for (const [label, err] of mayBeBilled) {
      const dir = mkdtempSync(join(tmpdir(), "r3-send-"));
      await expect(paidCall(dir, 0.07, { step: "decide", model: "claude-haiku-5-5", case_id: "R3-001" }, rejecting(err), params), label).rejects.toBeDefined();
      expect(lines(join(dir, "ledger.jsonl")), label).toMatchObject([{ step: "decide", case_id: "R3-001", unknown: true, cost_usd: 0.07 }]);
      expect(ledgerSpend(dir), label).toBeCloseTo(0.07, 9);
    }
    for (const [label, err] of notBilled) {
      const dir = mkdtempSync(join(tmpdir(), "r3-send-"));
      await expect(paidCall(dir, 0.07, { step: "decide", model: "claude-haiku-5-5" }, rejecting(err), params), label).rejects.toBeDefined();
      expect(lines(join(dir, "ledger.jsonl")), label).toEqual([]);
    }
    const dir = mkdtempSync(join(tmpdir(), "r3-send-"));
    const ok = await paidCall(dir, 0.07, { step: "edges-llm", model: "claude-haiku-5-5", batch: 0 }, { messages: { create: async () => reply } }, params);
    expect(ok.msg).toBe(reply);
    // The reply's 1,000 input and 100 output tokens at the shared price table's Haiku 5.5 rates.
    const priced = costUsd("claude-haiku-5-5", normalizeUsage({ input_tokens: 1000, output_tokens: 100 }));
    expect(priced).toBeGreaterThan(0);
    expect(ok.usd).toBeCloseTo(priced, 12);
    expect(lines(join(dir, "ledger.jsonl"))).toMatchObject([{ step: "edges-llm", batch: 0 }]);
    expect(lines(join(dir, "ledger.jsonl"))[0].cost_usd).toBeCloseTo(priced, 12);
    expect(lines(join(dir, "ledger.jsonl"))[0].unknown).toBeUndefined();
    const nul = mkdtempSync(join(tmpdir(), "r3-send-"));
    await expect(paidCall(nul, 0.07, { step: "decide", model: "claude-haiku-5-5" }, { messages: { create: async () => null as unknown as Anthropic.Message } }, params)).rejects.toThrow();
    expect(lines(join(nul, "ledger.jsonl"))).toMatchObject([{ unknown: true, usage_unreadable: true, cost_usd: 0.07 }]);
  });

  it("realism (citeTurn): sends nothing when the turn's estimate would pass --max-usd, and writes the same unknown lines", async () => {
    const { citeTurn } = await import("../scripts/realism/cite-turn.js");
    const dir = mkdtempSync(join(tmpdir(), "realism-turn-"));
    const ledger = join(dir, "ledger.jsonl");
    // Bounds from the documented rule (cite-turn.ts), priced by the shared table, not by turnEstimate:
    // the estimate covers the whole 8,000-token output allowance, and estimates input below one token
    // per character of the request.
    const atLeast = costUsd("claude-haiku-5-5", normalizeUsage({ input_tokens: 0, output_tokens: 8_000 }));
    const atMost = costUsd("claude-haiku-5-5", normalizeUsage({ input_tokens: JSON.stringify(params).length, output_tokens: 8_000 }));
    expect(atLeast).toBeGreaterThan(0);
    const idle = rejecting(() => new Error("must not be sent"));
    // Less headroom than the output allowance alone costs: no call is sent.
    const stopped = await citeTurn(idle, ledger, { qid: "q1" }, 1 - atLeast / 2, 1, params);
    expect(stopped.answered).toBeNull();
    expect(stopped.estimate).toBeGreaterThanOrEqual(atLeast);
    expect(stopped.estimate).toBeLessThanOrEqual(atMost);
    expect(idle.sent).toBe(0);
    for (const [label, err] of mayBeBilled) {
      const l = join(mkdtempSync(join(tmpdir(), "realism-turn-")), "ledger.jsonl");
      await expect(citeTurn(rejecting(err), l, { qid: "q1" }, 0, 1, params), label).rejects.toBeDefined();
      expect(lines(l), label).toMatchObject([{ qid: "q1", unknown: true }]);
      const cost = lines(l)[0].cost_usd as number;
      expect(cost, label).toBeGreaterThanOrEqual(Math.round(atLeast * 1e6) / 1e6);
      expect(cost, label).toBeLessThanOrEqual(Math.round(atMost * 1e6) / 1e6);
    }
    for (const [label, err] of notBilled) {
      const l = join(mkdtempSync(join(tmpdir(), "realism-turn-")), "ledger.jsonl");
      await expect(citeTurn(rejecting(err), l, { qid: "q1" }, 0, 1, params), label).rejects.toBeDefined();
      expect(lines(l), label).toEqual([]);
    }
    const ok = await citeTurn({ messages: { create: async () => reply } }, ledger, { qid: "q1" }, 0, 1, params);
    expect(ok.answered?.usage.input_tokens).toBe(1000);
    expect(ok.answered?.usd).toBeGreaterThan(0);
    expect(lines(ledger)).toEqual([]);
  });

  it("scripts/graph3/edges-llm.ts reads --monthly-cap-usd for its shared-ledger reservation, before any call", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-edges-flag-"));
    copyFileSync(join(REPO_ROOT, "eval/graph/round3/fixture.json"), join(dir, "fixture.json"));
    const envFile = join(dir, "anthropic.env");
    writeFileSync(envFile, "ANTHROPIC_API_KEY=sk-test-not-a-key\n");
    const env: NodeJS.ProcessEnv = { ...process.env, R3_DIR: dir, CLARITY_ENV_FILE: envFile };
    delete env.CLARITY_MONTHLY_CAP_USD;
    const r = spawnSync("npx", ["tsx", "scripts/graph3/edges-llm.ts", "--monthly-cap-usd", "lots"], { cwd: REPO_ROOT, encoding: "utf8", env });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--monthly-cap-usd \(or CLARITY_MONTHLY_CAP_USD\) must be a number of US dollars above 0, got "lots"/);
    expect(existsSync(join(dir, "ledger.jsonl"))).toBe(false);
    expect(existsSync(join(dir, "llm-edges.json"))).toBe(false);
  });
});

describe("the round 2 rights builder's call (scripts/graph/build-rights.ts, callRightsBatch)", () => {
  const params = { model: "claude-haiku-5-5", max_tokens: 10, messages: [{ role: "user" as const, content: "x" }] };
  const reply = { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } } as unknown as Anthropic.Message;
  const ledgerOf = (dir: string) => (readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").filter(Boolean)).map((l) => JSON.parse(l) as Record<string, unknown>);
  const noSleep = async () => {};
  const providerRefusal = () => new Anthropic.APIError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "x", new Headers());

  it("sends a fulfilled null once, writes its estimate as unknown spend and stops (it used to loop)", async () => {
    const { callRightsBatch } = await import("../scripts/graph/build-rights.js");
    const dir = mkdtempSync(join(tmpdir(), "rights-null-"));
    let sent = 0;
    const client = { messages: { create: async () => { sent++; return (sent <= 4 ? null : reply) as Anthropic.Message; } } };
    await expect(callRightsBatch(client, join(dir, "ledger.jsonl"), 0.03, { issuer: "REAL-C01" }, params, noSleep)).rejects.toThrow();
    expect(sent).toBe(1);
    expect(ledgerOf(dir)).toMatchObject([{ issuer: "REAL-C01", unknown: true, usage_unreadable: true, cost_usd: 0.03 }]);
  });

  it("retries the provider's typed refusal (unbilled, nothing written) at most three attempts, and writes a 5xx at its estimate without retrying", async () => {
    const { callRightsBatch } = await import("../scripts/graph/build-rights.js");
    const dir = mkdtempSync(join(tmpdir(), "rights-refusal-"));
    let sent = 0;
    const refusing = { messages: { create: async () => { sent++; throw providerRefusal(); } } };
    await expect(callRightsBatch(refusing, join(dir, "ledger.jsonl"), 0.03, {}, params, noSleep)).rejects.toThrow();
    expect(sent).toBe(3);
    sent = 0;
    const thenOk = { messages: { create: async () => (++sent === 1 ? Promise.reject(providerRefusal()) : reply) } };
    const ok = await callRightsBatch(thenOk, join(dir, "ledger.jsonl"), 0.03, {}, params, noSleep);
    expect(sent).toBe(2);
    expect(ok.usage.input_tokens).toBe(100);
    expect(ok.usd).toBeGreaterThan(0);
    sent = 0;
    const failing = { messages: { create: async () => { sent++; throw new Anthropic.APIError(502, undefined, "bad gateway", new Headers()); } } };
    await expect(callRightsBatch(failing, join(dir, "ledger.jsonl"), 0.03, {}, params, noSleep)).rejects.toThrow();
    expect(sent).toBe(1);
    expect(ledgerOf(dir)).toMatchObject([{ unknown: true, cost_usd: 0.03 }]);
  });
});
