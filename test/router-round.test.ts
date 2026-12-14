/**
 * The router round's statistics, route map, population, cold cost, spend guard, corpus switch and grading
 * (scripts/realism/router-round-*.ts, docs/evaluation/router-round-prereg.md). No model or network call;
 * the held-out corpus files outside the repo are not needed (the switch is tested on a temporary copy).
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { corpusName, loadCorpus } from "../scripts/realism/retrieval-round-lib.js";
import { CapReached, ROUTER, agreementBlocks, coldUsd, dbBindingId, localD1File, localD1Name, guard, holm, population, routeOf, roundSpend, routerCapUsd, signFlipExact, signTest, worstCase } from "../scripts/realism/router-round-lib.js";
import { frozenExternal, loadHeldoutCorpus, loadKey } from "../scripts/realism/heldout/corpus.js";
import { gradeRecords, paired, testsOf, type Rec } from "../scripts/realism/router-round-report.js";
import type { RubricRow } from "../scripts/realism/rubric-lib.js";
import type { HeldoutRow } from "../scripts/realism/heldout/corpus.js";

describe("the frozen router", () => {
  it("routes exactly as pre-registered, and anything else to the control", () => {
    expect(ROUTER).toEqual({ rofr: "A2", assignment: "A2", change_of_control: "A1", cosale: "C0" });
    expect(Object.isFrozen(ROUTER)).toBe(true);
    expect(routeOf("change_of_control")).toBe("A1");
    expect(routeOf("rofr")).toBe("A2");
    expect(routeOf("something_else")).toBe("C0");
  });
});

describe("exact paired tests", () => {
  it("the sign-flip test enumerates the null exactly", () => {
    expect(signFlipExact([1, 1, 1, 1, 1, 1]).p).toBeCloseTo(1 / 32, 12);
    // +-3 +-1 +-2: 8 equally likely sums 6,4,2,0,0,-2,-4,-6; |S| >= 4 in 4 of them.
    expect(signFlipExact([3, -1, 0, 2])).toEqual({ sum: 4, nonzero: 3, p: 0.5 });
    expect(signFlipExact([0, 0]).p).toBe(1);
    expect(signFlipExact([]).p).toBe(1);
    expect(() => signFlipExact([0.5])).toThrow();
  });
  it("the sign-flip test is symmetric and uses the size of each difference", () => {
    const d = [3, 3, 2, -1, 0, 1, 2];
    expect(signFlipExact(d).p).toBeCloseTo(signFlipExact(d.map((x) => -x)).p, 12);
    expect(signFlipExact([3, 3, 3, 3, 3, -1]).p).toBeLessThan(signTest([3, 3, 3, 3, 3, -1]).p);
  });
  it("matches a brute-force enumeration", () => {
    const d = [2, -1, 3, 1, -2, 1, 0, 3];
    const nz = d.filter((x) => x !== 0);
    let hit = 0;
    for (let m = 0; m < 2 ** nz.length; m++) {
      const s = nz.reduce((a, x, i) => a + ((m >> i) & 1 ? Math.abs(x) : -Math.abs(x)), 0);
      if (Math.abs(s) >= Math.abs(d.reduce((a, x) => a + x, 0))) hit++;
    }
    expect(signFlipExact(d).p).toBeCloseTo(hit / 2 ** nz.length, 12);
  });
  it("the sign test drops ties and is two-sided", () => {
    expect(signTest([1, 2, 3, 0, 0, 1, 1, 2])).toMatchObject({ plus: 6, minus: 0 });
    expect(signTest([1, 1, 1, 1, 1, 1]).p).toBeCloseTo(0.03125, 12);
    expect(signTest([1, -1]).p).toBe(1);
  });
  it("Holm adjusts step-down and keeps the order", () => {
    expect(holm([0.01, 0.04, 0.03])).toEqual([0.03, 0.06, 0.06]);
    expect(holm([0.5])).toEqual([0.5]);
  });
});

describe("population", () => {
  const rows = loadKey();
  it("full is the recommended 156 plus the 6 disputed rows, on splits A and B only", () => {
    const full = population(rows, "full");
    expect(full.length).toBe(162);
    const by = (qs: string[], g: string) => qs.filter((q) => rows.find((r) => r.qid === q)!.grade === g).length;
    expect(by(full, "positive")).toBe(136);
    expect(by(full, "none")).toBe(20);
    expect(by(full, "scope_disputed")).toBe(6);
    expect(full.every((q) => ["A", "B"].includes(rows.find((r) => r.qid === q)!.half))).toBe(true);
    expect(full.filter((q) => rows.find((r) => r.qid === q)!.grade === "none").every((q) => q.endsWith("change_of_control"))).toBe(true);
  });
  it("shrinks in the pre-registered order", () => {
    expect(population(rows, "no-disputed").length).toBe(156);
    const coc = population(rows, "coc");
    expect(coc.length).toBe(72);
    expect(coc.every((q) => q.endsWith("change_of_control"))).toBe(true);
  });
  it("amendment 1's stage 2 is the ROFR and assignment positives, with then without their disputed rows, and never overlaps stage 1", () => {
    const s2 = population(rows, "s2"), s2p = population(rows, "s2-positives"), coc = population(rows, "coc");
    expect(s2.length).toBe(90);
    expect(s2p.length).toBe(85);
    expect(s2.filter((q) => coc.includes(q))).toEqual([]);
    expect(new Set([...coc, ...s2p]).size).toBe(72 + 85);
    expect(s2p.every((q) => rows.find((r) => r.qid === q)!.grade === "positive")).toBe(true);
  });
});

describe("cold cost", () => {
  it("re-prices a draw that read the agreement block as though it wrote it, and leaves a writer alone", () => {
    // Sonnet 5.5: input $2, cache read $0.10 per million; a write costs 1.25 x input.
    expect(coldUsd("claude-sonnet-5-5", 0.01, 0, 20_000)).toBeCloseTo(0.01 + (20_000 * (2.5 - 0.1)) / 1e6, 12);
    expect(coldUsd("claude-sonnet-5-5", 0.06, 20_000, 20_000)).toBe(0.06);
    expect(() => coldUsd("no-such-model", 0, 0, 1)).toThrow();
  });
});

describe("the round's guard", () => {
  const dirs: string[] = [];
  afterEach(() => { delete process.env.ROUTER_CAP_USD; });
  it("caps at $24 and can only be lowered", () => {
    expect(routerCapUsd(undefined)).toBe(24);
    expect(routerCapUsd("5")).toBe(5);
    expect(() => routerCapUsd("25")).toThrow();
    expect(() => routerCapUsd("x")).toThrow();
  });
  it("refuses a call whose worst case would pass the cap, and stops on a malformed ledger line", () => {
    const d = mkdtempSync(join(tmpdir(), "router-guard-"));
    dirs.push(d);
    const file = join(d, "ledger.jsonl");
    writeFileSync(file, `${JSON.stringify({ cost_usd: 23.95 })}\n`);
    expect(roundSpend(file)).toBeCloseTo(23.95, 9);
    const worst = worstCase("claude-sonnet-5-5", 10_000, 8_000, true);
    expect(worst).toBeGreaterThan(0.05);
    expect(() => guard("claude-sonnet-5-5", 10_000, 8_000, true, 24, file)).toThrow(CapReached);
    expect(guard("claude-haiku-5-5", 1_000, 10, false, 24, file)).toBeGreaterThan(0);
    writeFileSync(file, "not json\n");
    expect(() => roundSpend(file)).toThrow(/not JSON/);
    writeFileSync(file, `${JSON.stringify({ cost_usd: -1 })}\n`);
    expect(() => roundSpend(file)).toThrow();
  });
});

describe("the shared ledger's local file", () => {
  it("is the DB binding's, named by workerd's idFromName of its database_id, never SANDBOX_DB's", () => {
    expect(dbBindingId()).toBe("00000000-0000-0000-0000-000000000000");
    // The file this checkout's earlier rounds recorded spend in, and the one SANDBOX_DB (id ...0001) would use.
    expect(localD1Name("00000000-0000-0000-0000-000000000000")).toBe("9ba2b04bf514d9facfd57ed57d849e77241a7adc99d1c1545d06688b43d84248");
    expect(localD1Name("00000000-0000-0000-0000-000000000001")).toBe("a36f84ea60804f30bb0c7f7cad9f5336a6cca0165abdab8b9241d93dbf0b6006");
    const d = mkdtempSync(join(tmpdir(), "router-d1-"));
    writeFileSync(join(d, "wrangler.toml"), '[[d1_databases]]\nbinding = "SANDBOX_DB"\ndatabase_id = "s"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_id = "d"\n\n[[env.demo.d1_databases]]\nbinding = "DB"\ndatabase_id = "x"\n');
    expect(dbBindingId(d)).toBe("d");
    expect(() => localD1File(d)).toThrow(/does not exist/);
  });
});

describe("the corpus switch", () => {
  const realismDirBefore = process.env.CLARITY_REALISM_DIR;
  afterEach(() => {
    delete process.env.CLARITY_REALISM_CORPUS;
    if (realismDirBefore === undefined) delete process.env.CLARITY_REALISM_DIR; else process.env.CLARITY_REALISM_DIR = realismDirBefore;
  });
  it("defaults to the committed set and refuses an unknown corpus", () => {
    expect(corpusName(undefined)).toBe("real-rules");
    expect(corpusName("heldout")).toBe("heldout");
    expect(() => corpusName("heldout ")).toThrow();
  });
  it("an older caller (loadCorpus with no argument) stays on real-rules even with CLARITY_REALISM_CORPUS=heldout", async () => {
    const d = mkdtempSync(join(tmpdir(), "router-oldcaller-"));
    mkdirSync(join(d, "real-rules"));
    writeFileSync(join(d, "real-rules", "policies.json"), "[]");
    writeFileSync(join(d, "real-rules", "questions.json"), "[]");
    process.env.CLARITY_REALISM_DIR = d;
    process.env.CLARITY_REALISM_CORPUS = "heldout";
    const c = await loadCorpus();
    expect(c.corpus).toBe("real-rules");
    expect(c.halfOf("REAL-C07-assignment")).toBe("test");
    await expect(loadCorpus("heldout")).rejects.toThrow();
  });
  it("reads the held-out corpus only when every file matches FROZEN.sha256", () => {
    const frozen = frozenExternal();
    expect([...frozen.keys()].sort()).toEqual(["issuers.json", "policies.json", "questions.json"]);
    const d = mkdtempSync(join(tmpdir(), "router-corpus-"));
    // A stand-in corpus cannot match the frozen hashes: the loader must refuse it.
    writeFileSync(join(d, "policies.json"), "[]");
    writeFileSync(join(d, "issuers.json"), "[]");
    writeFileSync(join(d, "questions.json"), "[]");
    expect(() => loadHeldoutCorpus(d)).toThrow(/not the frozen/);
    const sha = createHash("sha256").update("[]").digest("hex");
    expect(frozen.get("policies.json")).not.toBe(sha);
  });
});

describe("grading a record", () => {
  const key = new Map<string, HeldoutRow>([
    ["HO-T01-assignment", { qid: "HO-T01-assignment", half: "A", source: "cuad", kind: "assignment", grade: "positive", required: ["9"], accepted: ["9", "9/p2"], stratum: "x" } as unknown as HeldoutRow],
    ["HO-T01-change_of_control", { qid: "HO-T01-change_of_control", half: "A", source: "cuad", kind: "change_of_control", grade: "none", required: [], accepted: [], stratum: "x" } as unknown as HeldoutRow],
    ["HO-T01-rofr", { qid: "HO-T01-rofr", half: "A", source: "cuad", kind: "rofr", grade: "scope_disputed", required: [], accepted: [], yes_reading: ["5.1"], stratum: "x" } as unknown as HeldoutRow],
  ]);
  const rubric = new Map<string, RubricRow>([["HO-T01-assignment", { qid: "HO-T01-assignment", half: "A", kind: "assignment", required: ["9"], terms: [
    { id: "consent", kind: "consent", statement: "No assignment without consent", sections: ["9"], match: [["assign"], ["consent"]], audit: null, second: null, graded: true, why_optional: null },
  ] }]]);
  const rec = (over: Partial<Rec>): Rec => ({ qid: "HO-T01-assignment", arm: "C0", route: "C0", draw: 1, half: "A", kind: "assignment", positive: true, answered: true, found: true, raw_citations: 1, summary: "Neither party may assign without the other's consent.", ms: 1000, usd: 0.01, sonnet_usd: 0.01, rerank_usd: 0, rerank_fills: 0, rerank_errors: 0, turns: 1, searches: 0, retried: false, none_check: null, outcome: "found_and_cited", first_turn: { cache_read: 0, cache_write: 0 }, cited: [{ section: "9", faithful: true, correct: true, quote: "q" }], ...over });
  it("grades citations on the settled key and terms on the rubric, and keeps disputed rows apart", () => {
    const gs = gradeRecords([
      rec({}),
      rec({ arm: "R", route: "A2", summary: "Assignment is restricted.", cited: [{ section: "9", faithful: true, correct: true, quote: "q" }, { section: "12", faithful: true, correct: false, quote: "q" }, { section: "13", faithful: true, correct: false, quote: "q" }], raw_citations: 3 }),
      rec({ qid: "HO-T01-change_of_control", kind: "change_of_control", positive: false, found: false, cited: [], raw_citations: 0, outcome: "correct_none" }),
      rec({ qid: "HO-T01-rofr", kind: "rofr", positive: false, cited: [{ section: "5.1", faithful: true, correct: false, quote: "q" }] }),
    ], key, rubric, () => undefined);
    expect(gs[0]).toMatchObject({ strict: true, complete: true, offLabel: 0 });
    // Outnumbered on-label citation fails strict; "restricted" does not carry "consent".
    expect(gs[1]).toMatchObject({ strict: false, clause: false, complete: false, offLabel: 2 });
    expect(gs[2]).toMatchObject({ grade: "none", correctNone: true, complete: null });
    expect(gs[3]).toMatchObject({ grade: "scope_disputed", yesStrict: true, complete: null });
    const rows = paired(gs, ["HO-T01-assignment"], (g) => Boolean(g.complete));
    expect(rows).toEqual([{ qid: "HO-T01-assignment", a: 0, b: 1, d: -1 }]);
    expect(testsOf(rows)).toMatchObject({ n: 1, sum_d: -1, nonzero: 1, signflip_p: 1 });
  });
  it("takes the agreement block from the draw that wrote it, not the system prompt a draw read", () => {
    const b = agreementBlocks([
      { qid: "q", route: "A1", first_turn: { cache_read: 840, cache_write: 9_000 } },
      { qid: "q", route: "A1", first_turn: { cache_read: 9_840, cache_write: 0 } },
      { qid: "w", route: "A1", first_turn: { cache_read: 5_000, cache_write: 0 } },
      { qid: "c", route: "C0", first_turn: { cache_read: 0, cache_write: 900 } },
    ]);
    expect(b).toEqual(new Map([["q", 9_000], ["w", 5_000]]));
  });
  it("prices an A1 draw cold from the question's agreement block", () => {
    const gs = gradeRecords([
      rec({ route: "A1", arm: "R", usd: 0.05, first_turn: { cache_read: 0, cache_write: 10_000 } }),
      rec({ route: "A1", arm: "R", draw: 2, usd: 0.01, first_turn: { cache_read: 10_000, cache_write: 0 } }),
    ], key, rubric, () => undefined);
    expect(gs[0].coldUsd).toBe(0.05);
    expect(gs[1].coldUsd).toBeCloseTo(0.01 + (10_000 * 2.4) / 1e6, 12);
  });
});

describe("the frozen held-out files the round reads", () => {
  it("key.json and rubric.json are the frozen ones", () => {
    const frozen = readFileSync(join(__dirname, "../eval/realism/heldout/FROZEN.sha256"), "utf8");
    for (const f of ["key.json", "rubric.json", "split.json"]) {
      const h = createHash("sha256").update(readFileSync(join(__dirname, "../eval/realism/heldout", f))).digest("hex");
      expect(frozen).toContain(`${h}  eval/realism/heldout/${f}`);
    }
  });
});
