import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ABL_ARMS, ABL_CAP_USD, ABL_GUARD_USD, ablContext, bm25Context, localMonthlyCap, reserveSharedLocal, smallestK, tokKey, type TokMatch } from "../scripts/graph3/ablation.js";
import { attribution, sizeExplains } from "../scripts/graph3/ablation-analyze.js";
import { loadRound, R3_RECORDS } from "../scripts/graph3/ablation-tokens.js";
import { userMessage } from "../scripts/graph3/decide.js";
import { renderContext, Retrievers, Sources } from "../scripts/graph3/lib.js";
import { worstCase } from "../scripts/graph3/spend.js";
import { openNodeDb } from "../src/obs/node-db.js";
import { REPO_ROOT } from "../src/world/load-node.js";

describe("ablation token rule: the smallest k that reaches the target", () => {
  const counts = [100, 150, 210, 260, 330];
  const count = async (k: number) => counts[k];
  it("walks up from a start that falls short", async () => {
    expect(await smallestK(200, 1, 4, count)).toMatchObject({ k: 2, tokens: 210, shortfall: false });
  });
  it("walks down from a start that already reaches it", async () => {
    expect(await smallestK(140, 4, 4, count)).toMatchObject({ k: 1, tokens: 150, shortfall: false });
    expect(await smallestK(50, 3, 4, count)).toMatchObject({ k: 0, tokens: 100 });
  });
  it("stops at exactly the target", async () => {
    expect(await smallestK(260, 0, 4, count)).toMatchObject({ k: 3, tokens: 260 });
  });
  it("reports a shortfall when every unit is not enough", async () => {
    expect(await smallestK(1000, 2, 4, count)).toMatchObject({ k: 4, tokens: 330, shortfall: true });
  });
  it("refuses a count that is not a positive number", async () => {
    await expect(smallestK(10, 0, 2, async () => NaN)).rejects.toThrow(/token count/);
  });
});

describe("ablation arms", async () => {
  const { fx, llm } = loadRound(R3_RECORDS);
  const src = new Sources(fx);
  const R = await Retrievers.create(src, llm);
  const test = fx.cases.filter((c) => c.split === "test");
  const tok = new Map<string, TokMatch>();

  it("keeps the graph arms' units and order, and removes every trace of the code-written line", async () => {
    for (const c of test) for (const [noline, ref] of [["graph-noline", "graph"], ["graph-llm-noline", "graph-llm"]] as const) {
      const a = await ablContext(R, c, noline, tok);
      const g = await R.context(c, ref);
      expect(a.units).toEqual(g.units);
      expect(a.facts).toEqual([]);
      const text = userMessage(src, c, a);
      expect(text).not.toMatch(/Code-written graph lines|graph path \(code|graph \(code|no path from the buyer/);
      expect(g.facts.length).toBeGreaterThan(0);
      expect(renderContext(src, g).length - renderContext(src, a).length).toBeGreaterThan(0);
    }
  });
  it("reruns the graph arms exactly, line included", async () => {
    const c = test[0];
    expect(await ablContext(R, c, "graph-rerun", tok)).toEqual(await R.context(c, "graph"));
    expect(await ablContext(R, c, "graph-llm-rerun", tok)).toEqual(await R.context(c, "graph-llm"));
  });
  it("builds a BM25 arm only from its recorded token match, and refuses units that differ", async () => {
    const c = test[0];
    await expect(ablContext(R, c, "bm25-tok", tok)).rejects.toThrow(/no token match/);
    const ctx = await bm25Context(R, c, 3);
    const m: TokMatch = { case_id: c.case_id, split: "test", ref: "graph", target: 1, archived_target: null, k: 3, tokens: 1, units: ctx.units, shortfall: false, available: 10, counts: [] };
    tok.set(tokKey(c.case_id, "graph"), m);
    expect((await ablContext(R, c, "bm25-tok", tok)).units).toEqual(ctx.units);
    tok.set(tokKey(c.case_id, "graph"), { ...m, k: 2 });
    await expect(ablContext(R, c, "bm25-tok", tok)).rejects.toThrow(/differ/);
  });
  it("BM25 lists are prefixes of one ranking, so the token count grows with k", async () => {
    const c = test[5];
    const a = await bm25Context(R, c, 2), b = await bm25Context(R, c, 5);
    expect(b.added.slice(0, 2)).toEqual(a.added);
  });
  it("names six arms", () => {
    expect(ABL_ARMS).toHaveLength(6);
  });
});

describe("ablation attribution rule (pre-registered)", () => {
  const t = (only_first: number, only_second: number, p_holm: number) => ({ only_first, only_second, p: p_holm, p_sci: "", p_holm });
  it("names the line, the units, both, or neither", () => {
    expect(attribution(t(6, 0, 0.03), t(1, 1, 1))).toBe("the path line drives the win");
    expect(attribution(t(0, 0, 1), t(7, 0, 0.03))).toBe("the graph-chosen units drive the win");
    expect(attribution(t(6, 0, 0.03), t(7, 0, 0.03))).toBe("both contribute");
    expect(attribution(t(3, 0, 0.5), t(4, 0, 0.25))).toBe("not separated at n = 60");
  });
  it("reports a significant result in the other direction", () => {
    expect(attribution(t(0, 7, 0.03), t(1, 1, 1))).toMatch(/line hurts/);
    expect(attribution(t(0, 0, 1), t(0, 7, 0.03))).toMatch(/BM25 at equal tokens beats/);
  });
  it("says the extra tokens explain the win only when token-matched BM25 catches the graph", () => {
    expect(sizeExplains(14, 14, { only_first: 1, only_second: 1, p: 1, p_sci: "" })).toBe(true);
    expect(sizeExplains(15, 14, { only_first: 1, only_second: 0, p: 1, p_sci: "" })).toBe(false);
    expect(sizeExplains(14, 14, { only_first: 6, only_second: 0, p: 0.03125, p_sci: "" })).toBe(false);
  });
});

describe("ablation spend", () => {
  it("keeps the guard's threshold at least four worst-case calls below the round's cap", () => {
    const worst = worstCase("claude-sonnet-5-5", 12_000, 6_000);
    expect(ABL_CAP_USD - ABL_GUARD_USD).toBeGreaterThanOrEqual(3.5 * worst);
  });
  it("reads the local Worker's monthly cap from wrangler.toml's top-level vars", () => {
    expect(localMonthlyCap(REPO_ROOT)).toBe(Number(/^MONTHLY_SPEND_CAP_USD = "(\d+)"/m.exec(readFileSync(join(REPO_ROOT, "wrangler.toml"), "utf8"))![1]));
  });
  it("reserves in a migrated ledger file, settles at the real cost, and refuses past the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "abl-ledger-"));
    const file = join(dir, "d1.sqlite");
    openNodeDb(file, { migrationsDir: join(REPO_ROOT, "migrations") }).close();
    const r = await reserveSharedLocal("graph3-ablation-test", 2, file);
    await r.settle(0.5);
    const db = openNodeDb(file);
    const rows = db.raw.prepare("SELECT kind, cost_micro FROM spend_ledger ORDER BY id").all() as { kind: string; cost_micro: number }[];
    db.close();
    expect(rows).toEqual([{ kind: "reserve", cost_micro: 2_000_000 }, { kind: "settle", cost_micro: -1_500_000 }]);
    await expect(reserveSharedLocal("graph3-ablation-test", localMonthlyCap(REPO_ROOT), file)).rejects.toThrow(/would pass/);
  });
  it("refuses a file with no spend ledger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "abl-empty-"));
    const file = join(dir, "empty.sqlite");
    openNodeDb(file).close();
    await expect(reserveSharedLocal("x", 1, file)).rejects.toThrow(/no spend_ledger/);
  });
  it("loads only round 3's own fixture and edges", () => {
    const dir = mkdtempSync(join(tmpdir(), "abl-round-"));
    copyFileSync(join(R3_RECORDS, "fixture.json"), join(dir, "fixture.json"));
    copyFileSync(join(R3_RECORDS, "llm-edges.run1-iddrop.json"), join(dir, "llm-edges.json")); // the discarded first build
    expect(() => loadRound(dir)).toThrow(/not round 3's/);
  });
});
