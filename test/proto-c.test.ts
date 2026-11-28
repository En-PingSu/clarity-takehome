import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { runPrototype } from "../src/harness/harness.js";
import { MemorySink, Recorder, D1Sink, sequentialIds } from "../src/obs/recorder.js";
import { A } from "../src/obs/events.js";
import { verifyAudit } from "../src/obs/audit.js";
import { checkFinding } from "../src/findings/evidence.js";
import { PROTO_C, PROTO_C_MOCK, PROTO_C_TRIAGE, citationQuote, type ReviewOutput } from "../src/prototypes/proto-c.js";
import { scriptedClient } from "../src/prototypes/proto-c-mock.js";
import { overrideDecision } from "../src/worker/review.js";
import { handle } from "../src/worker/index.js";
import { loadSplits } from "../src/world/load-node.js";
import { freshDb, world } from "./helpers.js";

const devMsgs = loadSplits().dev.messages.map((m) => `msg:${m}`);

/** A fake client that answers every review with the given outputs, in order (last one repeats). */
function fakeClient(outputs: (ReviewOutput | { possible: boolean; reason: string } | "refusal")[]) {
  let i = 0;
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  return {
    calls,
    client: { messages: { create: async (p: Anthropic.MessageCreateParamsNonStreaming) => {
      calls.push(p);
      const o = outputs[Math.min(i++, outputs.length - 1)];
      return { id: `f${i}`, type: "message", role: "assistant", model: p.model, stop_reason: o === "refusal" ? "refusal" : "end_turn",
        content: o === "refusal" ? [] : [{ type: "text", text: JSON.stringify(o) }], usage: { input_tokens: 2_000, output_tokens: 500 } } as unknown as Anthropic.Message;
    } } },
  };
}

async function run(p: typeof PROTO_C, entities: string[], client: unknown, extra: D1Sink[] = []) {
  const mem = new MemorySink();
  const r = await runPrototype(p, { world, recorder: new Recorder({ sinks: [mem, ...extra], ids: sequentialIds("c") }), entities, split: "dev", git_sha: "test", client: client as never });
  return { run: r, events: mem.events };
}

describe("prototype C (compliance reviewer)", () => {
  it("logs exactly one complete decision per message, and only verified findings (scripted client)", async () => {
    const { run: r, events } = await run(PROTO_C_MOCK, devMsgs, scriptedClient());
    const decisions = events.filter((e) => e.event === "decision");
    expect(decisions.map((d) => d.entity).sort()).toEqual([...devMsgs].sort());
    for (const d of decisions) {
      const a = d.attributes;
      for (const k of [A.decisionReviewer, A.decisionAction, A.rationale, A.model, A.promptVersion, A.decisionSentAt]) expect(a[k], `${d.entity} ${k}`).toBeTruthy();
      if (a[A.decisionAction] === "flag") expect(JSON.parse(String(a[A.decisionRules])).length).toBeGreaterThan(0);
    }
    for (const f of r.findings) expect(checkFinding(world, f).problems).toEqual([]);
    expect(events.filter((e) => e.event === "tool_call" && e.attributes[A.decision] !== "allowed")).toHaveLength(0);
    expect(events.filter((e) => e.event === "entity.end").every((e) => e.attributes[A.status] === "ok")).toBe(true);
  });

  it("copies the citation quote from the rule text, so it is always verbatim", () => {
    const sec = world.sectionText("rule:FIRM-POLICY", "FP-1")!;
    const q = citationQuote(sec);
    expect(sec).toContain(q);
    expect(q.length).toBeGreaterThanOrEqual(20);
  });

  it("retries once on a fabricated quote, then drops it and escalates instead of passing", async () => {
    const bad: ReviewOutput = { analysis: "x", action: "flag", rationale: "guarantee", findings: [{ issue_type: "C1", evidence_quote: "This sentence is not in the message at all.", citation_doc_id: "rule:FINRA-2210", citation_section: "(d)(1)(B)", rationale: "r", confidence: 0.9 }] };
    const f = fakeClient([bad, bad]);
    const { run: r, events } = await run(PROTO_C, [devMsgs[0]], f.client);
    expect(f.calls).toHaveLength(2); // review + one retry
    expect(String((f.calls[1].messages.at(-1)!.content))).toMatch(/verifier rejected/);
    expect(r.findings).toHaveLength(0);
    const d = events.find((e) => e.event === "decision")!;
    expect(d.attributes[A.decisionAction]).toBe("escalate");
    expect(d.attributes[A.decisionVerifier]).toBe(false);
    expect(events.some((e) => e.event === "verifier_check" && e.attributes[A.passed] === false)).toBe(true);
  });

  it("rejects a citation to a rule that does not govern the issue type", async () => {
    const msg = world.render(devMsgs[0])!; // CM-004
    const quote = msg.split("\n").find((l) => l.length > 30 && !l.includes(":"))!;
    const wrong: ReviewOutput = { analysis: "x", action: "flag", rationale: "r", findings: [{ issue_type: "C5", evidence_quote: quote, citation_doc_id: "rule:FINRA-2210", citation_section: "(d)(1)(B)", rationale: "r", confidence: 0.8 }] };
    const right: ReviewOutput = { ...wrong, findings: [{ ...wrong.findings[0], citation_doc_id: "rule:FIRM-POLICY", citation_section: "FP-1" }] };
    const { run: r } = await run(PROTO_C, [devMsgs[0]], fakeClient([wrong, right]).client);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].citation[0].section).toBe("FP-1");
    expect(r.stats.cost_usd).toBeCloseTo(2 * (2_000 * 4 + 500 * 20) / 1e6, 9); // Opus 5.5 rates, two calls
  });

  it("escalates a refused review to a human instead of passing it", async () => {
    const { events } = await run(PROTO_C, [devMsgs[0]], fakeClient(["refusal"]).client);
    expect(events.find((e) => e.event === "decision")!.attributes[A.decisionAction]).toBe("escalate");
  });

  it("triage passes a routine message without calling the review model", async () => {
    const f = fakeClient([{ possible: false, reason: "routine status update" }]);
    const { events } = await run(PROTO_C_TRIAGE, [devMsgs[0]], f.client);
    expect(f.calls.map((c) => c.model)).toEqual(["claude-haiku-5-5"]);
    const d = events.find((e) => e.event === "decision")!;
    expect(d.attributes[A.decisionAction]).toBe("pass");
    expect(d.attributes[A.model]).toBe("claude-haiku-5-5");
  });

  it("keeps the decision log append-only: overrides add a superseding row and an audit entry", async () => {
    const db = freshDb();
    await run(PROTO_C_MOCK, devMsgs, scriptedClient(), [new D1Sink(db)]);
    const n = (await db.prepare("SELECT COUNT(*) AS n FROM decisions").first<{ n: number }>())!.n;
    expect(n).toBe(devMsgs.length);
    const first = (await db.prepare("SELECT decision_id FROM decisions WHERE action = 'flag' LIMIT 1").first<{ decision_id: string }>())!;
    await expect(db.prepare("UPDATE decisions SET action = 'pass' WHERE decision_id = ?").bind(first.decision_id).run()).rejects.toThrow(/append-only/);
    await expect(db.prepare("DELETE FROM decisions").run()).rejects.toThrow(/append-only/);
    const id = await overrideDecision(db, first.decision_id, "Pat Principal", "pass", "Reviewed: the rep was quoting the client back.");
    const row = await db.prepare("SELECT * FROM decisions WHERE decision_id = ?").bind(id).first<Record<string, string>>();
    expect(row).toMatchObject({ reviewer_type: "human", reviewer: "Pat Principal", action: "pass", supersedes: first.decision_id });
    expect((await verifyAudit(db)).ok).toBe(true);
    await expect(overrideDecision(db, first.decision_id, "", "pass", "x")).rejects.toThrow(/reviewer/);

    const page = await (await handle(new Request("http://x/review"), { DB: db })).text();
    expect(page).toMatch(/Compliance review queue/);
    expect(page).toContain("Pat Principal");
    const form = new URLSearchParams({ reviewer: "Sam Supervisor", action: "escalate", rationale: "Needs the client file." });
    const r = await handle(new Request(`http://x/review/${id}`, { method: "POST", body: form }), { DB: db });
    expect(await r.text()).toMatch(/override DEC-H-.* recorded/);
  });
});
