/**
 * The key v3 re-grade's fail-closed code (docs/evaluation/heldout-keyfix-prereg.md, sections 8 and 9): the
 * round ledger and its per-call reservation, the shared-ledger reservation, resume digests, duplicate
 * lines, quote provenance, bound decisions, and the checks the report makes before the seal is read.
 * No model call: the client and the shared ledger are fakes.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { checkDecisions, type Decision3, type Split3 } from "../scripts/realism/heldout/keyfix-adjudicate.js";
import { CapReached, RoundLedgerError, initLedger, paidCallKeyfix, quoteCheck, readLedger, requestDigest, sha256, splitHash, splitsOf, uniqueMap, type SharedLedger } from "../scripts/realism/heldout/keyfix-lib.js";
import { fixtureVerdict3, joinChunks, loadReadings3, readerParams, type ReadingLine3 } from "../scripts/realism/heldout/keyfix-read.js";
import { BASELINES, GATE_SHA256, checkSeal, preflight } from "../scripts/realism/heldout/keyfix-report.js";
import { READER_SYSTEM_V3 } from "../scripts/realism/heldout/keyfix-prompt.js";
import { worstCase } from "../scripts/realism/router-round-lib.js";
import type { Reservation } from "../src/obs/spend-ledger.js";
import type { Cells } from "../scripts/realism/heldout/rescore-lib.js";

const dir = () => mkdtempSync(join(tmpdir(), "keyfix-"));
const lines = (f: string) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

function fakeShared(refuse: Error | null = null) {
  const calls: { op: string; ref: string; usd: number }[] = [];
  const shared: SharedLedger = {
    async reserve(ref, usd) {
      if (refuse) throw refuse;
      calls.push({ op: "reserve", ref, usd });
      return { ref, ts: "t", source: "script", parts: { call: usd } } as Reservation;
    },
    async settle(r, usd) { calls.push({ op: "settle", ref: r.ref, usd }); },
  };
  return { shared, calls };
}
const message = (usage: unknown) => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: "end_turn", stop_sequence: null, usage }) as unknown as Anthropic.Message;
const goodUsage = { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const params = readerParams("A", "a question");
const entry = { step: "test", stage: 1 as const };

describe("the round ledger", () => {
  it("refuses a missing ledger rather than reading zero spend", () => {
    expect(() => readLedger(join(dir(), "ledger.jsonl"))).toThrow(RoundLedgerError);
  });
  it("is created once, and refuses a malformed or inconsistent file", () => {
    const f = join(dir(), "ledger.jsonl");
    initLedger(f);
    expect(() => initLedger(f)).toThrow();
    expect(readLedger(f).spend).toBe(0);
    const init = readFileSync(f, "utf8");
    const bad = (extra: string, why: RegExp) => { writeFileSync(f, init + extra); expect(() => readLedger(f)).toThrow(why); };
    bad("not json\n", /not JSON/);
    bad(`${JSON.stringify({ kind: "settle", ref: "r1", cost_usd: 1 })}\n`, /no reservation before it/);
    const r1 = JSON.stringify({ kind: "reserve", ref: "r1", worst_usd: 2 });
    bad(`${r1}\n${r1}\n`, /repeats/);
    bad(`${r1}\n${JSON.stringify({ kind: "settle", ref: "r1", cost_usd: 1 })}\n${JSON.stringify({ kind: "settle", ref: "r1", cost_usd: 1 })}\n`, /settled twice/);
    bad(`${JSON.stringify({ kind: "reserve", ref: "r2", worst_usd: -1 })}\n`, /not a finite/);
    writeFileSync(f, `${r1}\n`);
    expect(() => readLedger(f)).toThrow(/first line/);
  });
  it("counts an open reservation at its worst case and a settled one at its cost", () => {
    const f = join(dir(), "ledger.jsonl");
    initLedger(f);
    writeFileSync(f, readFileSync(f, "utf8") + [{ kind: "reserve", ref: "a", worst_usd: 2 }, { kind: "reserve", ref: "b", worst_usd: 3 }, { kind: "settle", ref: "a", cost_usd: 0.5 }].map((x) => JSON.stringify(x)).join("\n") + "\n");
    const l = readLedger(f);
    expect(l.spend).toBeCloseTo(3.5, 9);
    expect(l.open).toEqual(["b"]);
  });
});

describe("one guarded call", () => {
  const setup = () => { const f = join(dir(), "ledger.jsonl"); initLedger(f); return f; };
  it("reserves in both ledgers before sending, then settles both at the priced usage", async () => {
    const f = setup(), { shared, calls } = fakeShared();
    let sent = 0;
    const client = { messages: { create: async () => { sent++; expect(lines(f).at(-1)!.kind).toBe("reserve"); expect(calls.map((c) => c.op)).toEqual(["reserve"]); return message(goodUsage); } } } as unknown as Anthropic;
    const r = await paidCallKeyfix(client, params, entry, 1000, { ledger: f, shared });
    expect(sent).toBe(1);
    expect(r.usd).toBeCloseTo((1000 * 4 + 100 * 20) / 1e6, 9);
    const ls = lines(f);
    expect(ls.map((l) => l.kind)).toEqual(["init", "reserve", "settle"]);
    expect(ls[1].ref).toBe(r.ref);
    expect(ls[1].request_sha256).toBe(requestDigest(params));
    expect(ls[2].response_id).toBe("msg_1");
    expect(calls).toEqual([{ op: "reserve", ref: r.ref, usd: expect.any(Number) }, { op: "settle", ref: r.ref, usd: r.usd }]);
    expect(r.ref).toMatch(/^heldout-keyfix-test-/);
    expect(readLedger(f).open).toEqual([]);
  });
  it("stops before sending when the round's spend plus this call's worst case would pass the stage guard", async () => {
    const f = setup(), { shared, calls } = fakeShared();
    writeFileSync(f, readFileSync(f, "utf8") + `${JSON.stringify({ kind: "reserve", ref: "old", worst_usd: 11.99 })}\n`);
    const client = { messages: { create: async () => { throw new Error("must not be sent"); } } } as unknown as Anthropic;
    await expect(paidCallKeyfix(client, params, entry, 1000, { ledger: f, shared })).rejects.toBeInstanceOf(CapReached);
    expect(calls).toEqual([]);
    expect(lines(f).length).toBe(2);
  });
  it("lets stage 2 run on to its own guard", async () => {
    const f = setup(), { shared } = fakeShared();
    writeFileSync(f, readFileSync(f, "utf8") + `${JSON.stringify({ kind: "reserve", ref: "old", worst_usd: 11.99 })}\n`);
    const client = { messages: { create: async () => message(goodUsage) } } as unknown as Anthropic;
    await expect(paidCallKeyfix(client, params, { step: "t", stage: 2 }, 1000, { ledger: f, shared })).resolves.toBeTruthy();
  });
  it("releases the round's reservation at zero and stops when the shared ledger refuses", async () => {
    const f = setup(), { shared } = fakeShared(new CapReached("shared cap"));
    const client = { messages: { create: async () => { throw new Error("must not be sent"); } } } as unknown as Anthropic;
    await expect(paidCallKeyfix(client, params, entry, 1000, { ledger: f, shared })).rejects.toThrow(/shared cap/);
    const ls = lines(f);
    expect(ls.map((l) => l.kind)).toEqual(["init", "reserve", "settle"]);
    expect(ls[2]).toMatchObject({ cost_usd: 0, released: true });
  });
  it("settles an unbilled refusal at zero, and a call that may have been billed at its worst case", async () => {
    const worst = Math.round(worstCase(params.model, 1000, params.max_tokens, true) * 1e6) / 1e6;
    const cases: [unknown, number][] = [
      [new Anthropic.APIError(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, "rate limited", new Headers()), 0],
      [new Error("socket hang up"), worst],
    ];
    for (const [err, usd] of cases) {
      const f = setup(), { shared, calls } = fakeShared();
      const client = { messages: { create: async () => { throw err; } } } as unknown as Anthropic;
      await expect(paidCallKeyfix(client, params, entry, 1000, { ledger: f, shared })).rejects.toBe(err);
      expect(lines(f).at(-1)!.cost_usd).toBeCloseTo(usd, 6);
      expect(calls.at(-1)).toMatchObject({ op: "settle" });
      expect(calls.at(-1)!.usd).toBeCloseTo(usd, 6);
    }
  });
  it("settles a reply whose usage cannot be priced at its worst case", async () => {
    const f = setup(), { shared } = fakeShared();
    const client = { messages: { create: async () => message({ input_tokens: "lots" }) } } as unknown as Anthropic;
    await expect(paidCallKeyfix(client, params, entry, 1000, { ledger: f, shared })).rejects.toThrow();
    expect(lines(f).at(-1)).toMatchObject({ kind: "settle", unknown: true, usage_unreadable: true });
  });
  it("refuses to send without an initialized ledger", async () => {
    const { shared, calls } = fakeShared();
    const client = { messages: { create: async () => { throw new Error("must not be sent"); } } } as unknown as Anthropic;
    await expect(paidCallKeyfix(client, params, entry, 1000, { ledger: join(dir(), "ledger.jsonl"), shared })).rejects.toBeInstanceOf(RoundLedgerError);
    expect(calls).toEqual([]);
  });
});

describe("requests, readings and resume", () => {
  it("sends the v3 prompt as a cached system block, and digests the request", () => {
    const p = readerParams("B", "q");
    expect(p.model).toBe("claude-fable-5-2");
    expect(p.system).toEqual([{ type: "text", text: READER_SYSTEM_V3, cache_control: { type: "ephemeral" } }]);
    expect(requestDigest(p)).toBe(requestDigest(readerParams("B", "q")));
    expect(requestDigest(p)).not.toBe(requestDigest(readerParams("B", "q2")));
    expect(requestDigest(p)).not.toBe(requestDigest(readerParams("A", "q")));
  });
  const line = (qid: string, chunk: number, chunks: number, extra: Partial<ReadingLine3> = {}): ReadingLine3 => ({ qid, chunk, chunks, reader: "A", model: "m", labels: [`S${chunk + 1}`], facts: ["f"], request_sha256: "d", cells: { [`S${chunk + 1}`]: { f: { verdict: "stated", quote: "x" } } }, unread: [], problems: [], long_quotes: 0, attempts: 1, stop_reasons: [], response_ids: [], refs: [], usd: 0.1, ms: 1, at: "t", ...extra });
  it("refuses a repeated (question, chunk) line and a line of the other reader", () => {
    const f = join(dir(), "readings-A.jsonl");
    writeFileSync(f, `${JSON.stringify(line("q", 0, 1))}\n${JSON.stringify(line("q", 0, 1))}\n`);
    expect(() => loadReadings3("A", f)).toThrow(/appears twice/);
    writeFileSync(f, `${JSON.stringify(line("q", 0, 1, { reader: "B" }))}\n`);
    expect(() => loadReadings3("A", f)).toThrow(/reader B/);
  });
  it("joins a question's chunks only when every chunk is there and they read the same facts", () => {
    expect(joinChunks("q", [line("q", 0, 2), line("q", 1, 2)]).labels).toEqual(["S1", "S2"]);
    expect(() => joinChunks("q", [line("q", 0, 2)])).toThrow(/chunks 0 of 2/);
    expect(() => joinChunks("q", [line("q", 0, 2), line("q", 1, 2, { facts: ["g"] })])).toThrow(/different facts/);
  });
});

describe("quote provenance", () => {
  const s = "Either party may terminate  the Agreement\non a change of control, within 30 days.";
  it("passes a verbatim, contiguous quote of at most 15 words, after whitespace is normalized", () => {
    expect(quoteCheck("may terminate the Agreement on a change", s, "stated").ok).toBe(true);
    expect(quoteCheck("“may terminate the Agreement”", s, "partial").ok).toBe(true);
    expect(quoteCheck("", s, "absent").ok).toBe(true);
  });
  it("fails a paraphrase, a joined span, an over-long quote, a missing quote, and a quote for absent", () => {
    expect(quoteCheck("may end the Agreement", s, "stated").why).toMatch(/not verbatim/);
    expect(quoteCheck("Either party may terminate within 30 days", s, "stated").why).toMatch(/not verbatim/);
    expect(quoteCheck("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen", `${"x "}one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen`, "stated").why).toMatch(/over 15/);
    expect(quoteCheck("", s, "stated").why).toBe("no quote");
    expect(quoteCheck("Either party", s, "absent").ok).toBe(false);
  });
});

describe("splits and bound decisions", () => {
  const a: Cells = { S1: { f: { verdict: "stated", quote: "q1" }, g: { verdict: "absent", quote: "" } } };
  const b: Cells = { S1: { f: { verdict: "partial", quote: "q2" }, g: { verdict: "absent", quote: "" } } };
  const fresh = splitsOf("Q", ["S1"], ["f", "g"], a, b).map((s) => ({ ...s, hash: splitHash({ ...s, summary: "sum" }), a: { ...s.a, quote_ok: true, quote_why: null }, b: { ...s.b, quote_ok: true, quote_why: null } }));
  const stored: Split3[] = fresh.map((s, i) => ({ id: `K${i + 1}`, ...s }));
  const decided = (hash: string) => new Map<string, Decision3>([["K1", { stated: false, why: "w", hash }]]);
  it("finds each split once, and passes a decision bound to it", () => {
    expect(fresh.map((s) => s.fact)).toEqual(["f"]);
    expect(checkDecisions(stored, fresh, decided(fresh[0].hash))).toEqual([]);
  });
  it("refuses a stale decision, a missing one, an extra one, and a split the stored file lacks", () => {
    expect(checkDecisions(stored, fresh, decided("0".repeat(64))).join()).toMatch(/stale/);
    expect(checkDecisions(stored, fresh, new Map()).join()).toMatch(/no decision/);
    const extra = decided(fresh[0].hash).set("K9", { stated: true, why: "w", hash: "h" });
    expect(checkDecisions(stored, fresh, extra).join()).toMatch(/decision for no split/);
    const moved = fresh.map((s) => ({ ...s, hash: splitHash({ ...s, summary: "changed" }) }));
    expect(checkDecisions(stored, moved, decided(fresh[0].hash)).join()).toMatch(/differs from a fresh derivation/);
    expect(checkDecisions([...stored, { ...stored[0], id: "K2" }], fresh, decided(fresh[0].hash)).join()).toMatch(/twice/);
  });
  it("refuses a missing verdict", () => {
    expect(() => splitsOf("Q", ["S1", "S2"], ["f"], a, b)).toThrow(/missing/);
  });
});

describe("the report's checks before the seal", () => {
  type Pre = Parameters<typeof preflight>[0];
  const good = (): Pre => ({
    digests: { recorded: { x: "1" }, actual: { x: "1" } },
    requestDigests: [{ where: "A q#0", stored: "d", planned: "d" }],
    missingA: [] as string[], incompleteB: [] as string[], readingErrors: [] as string[], decisionProblems: [] as string[],
    frozen: { change_of_control: [...BASELINES.frozen.change_of_control], whole_router: [...BASELINES.frozen.whole_router] },
    keyV2: {
      change_of_control: [...BASELINES.key_v2.change_of_control], change_of_control_p: BASELINES.key_v2.change_of_control_p, whole_router: [...BASELINES.key_v2.whole_router],
      strict: { change_of_control: [...BASELINES.key_v2.strict.change_of_control], whole_router: [...BASELINES.key_v2.strict.whole_router] },
      all_groups: { change_of_control: [...BASELINES.key_v2.all_groups.change_of_control], whole_router: [...BASELINES.key_v2.all_groups.whole_router] },
    },
    gate: { sha256: GATE_SHA256, passes: false },
  });
  it("passes when everything reproduces", () => {
    expect(preflight(good())).toEqual([]);
  });
  it("fails on a changed input, a stale request digest, an unread chunk, a stale decision, a broken baseline or a gate that does not say failed", () => {
    const breaks: [(g: Pre) => void, RegExp][] = [
      [(g) => { g.digests.actual.x = "2"; }, /input digest/],
      [(g) => { g.requestDigests[0].planned = "e"; }, /request digest/],
      [(g) => { g.missingA.push("q#0"); }, /reader A has not read/],
      [(g) => { g.incompleteB.push("q#1"); }, /reader B/],
      [(g) => { g.decisionProblems.push("K1: stale"); }, /adjudication/],
      [(g) => { g.frozen.change_of_control[0] = 90; }, /frozen baseline/],
      [(g) => { g.keyV2.change_of_control_p = 0.05; }, /key v2 baseline/],
      [(g) => { g.keyV2.whole_router[1] = 239; }, /key v2 baseline/],
      [(g) => { g.keyV2.all_groups.change_of_control[0] = 141; }, /all_groups/],
      [(g) => { g.gate.passes = true; }, /gate.passes/],
      [(g) => { g.gate.sha256 = "0"; }, /gate file/],
    ];
    for (const [br, re] of breaks) { const g = good(); br(g); expect(preflight(g).join("\n")).toMatch(re); }
  });
  it("checks the seal against its recorded digest, the saved records and the blinded summaries", () => {
    const seal = { schema: "s", version: "v", seed: "x", map: { Q: { S1: { arm: "R", draw: 1, route: "r" }, S2: { arm: "C0", draw: 1, route: "r" } } } };
    const text = JSON.stringify(seal);
    const blinded = { seal_sha256: sha256(text), questions: [{ qid: "Q", kind: "k", items: [{ label: "S1", summary: "a", summary_sha256: sha256("a") }, { label: "S2", summary: "b", summary_sha256: sha256("b") }] }] } as never;
    const recs = [{ qid: "Q", arm: "R", draw: 1, answered: true, summary: "a" }, { qid: "Q", arm: "C0", draw: 1, answered: true, summary: "b" }];
    expect(checkSeal(seal, text, blinded, recs)).toEqual([]);
    expect(checkSeal(seal, `${text} `, blinded, recs).join()).toMatch(/sha256 differs/);
    expect(checkSeal(seal, text, blinded, [recs[0], { ...recs[1], summary: "c" }]).join()).toMatch(/differs from the blinded item/);
    expect(checkSeal(seal, text, blinded, [...recs, recs[0]]).join()).toMatch(/appears twice/);
    const twice = { ...seal, map: { Q: { S1: seal.map.Q.S1, S2: seal.map.Q.S1 } } };
    expect(checkSeal(twice, JSON.stringify(twice), { ...(blinded as object), seal_sha256: sha256(JSON.stringify(twice)) } as never, recs).join()).toMatch(/sealed twice/);
  });
});

describe("maps and the fixture rule", () => {
  it("refuses a repeated key", () => {
    expect(() => uniqueMap([["a", 1], ["a", 2]], "things")).toThrow(/a appears twice/);
  });
  it("needs 14 of the 16 pair fixtures right, on top of key v2's three rules", () => {
    const fx = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, qid: "Q", summary: "s", expect: "complete" as const, tests: "t", ...(i < 16 ? { pair: `S${(i % 8) + 1}` } : {}) }));
    const stated = { f: { verdict: "stated" as const, quote: "q" } }, partial = { f: { verdict: "partial" as const, quote: "q" } };
    const run = (wrong: number[]) => fixtureVerdict3(fx, (f) => (wrong.includes(Number(f.id.slice(1))) ? partial : stated), () => ["f"]);
    expect(run([0, 1]).passes).toBe(true);
    const three = run([0, 1, 2]);
    expect(three.rate).toBeGreaterThanOrEqual(0.85);
    expect(three.pair_right).toBe(13);
    expect(three.passes).toBe(false);
  });
});
