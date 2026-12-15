/**
 * The required-terms round's report (scripts/realism/required-terms-report.ts) on copies of the committed draws in a
 * temporary folder. Oracles: the committed summary, which an independent review rebuilt from the raw draws with the
 * unchanged grader and its own sign-flip enumeration; the pre-registration's rules (six distinct draws, three per
 * arm, never resumed; a draw stopped at its cap graded on what it answered); and the unknown-spend contract
 * (scripts/lib/unknown-spend.ts): a call that may have been billed keeps its estimate counted. A report that took six
 * file names as six draws would turn one draw copied three times into a positive result; one that read a missing
 * verdict as "not stated" would publish a decision on undecided terms.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { OFF_FILES, ON_FILES, ROUND_CACHE_NAME, SUMMARY_NAME, report } from "../scripts/realism/required-terms-report.js";
import { RUBRIC_RUN_DIR } from "../scripts/realism/rubric-rescore.js";
import { REQUIRED_TERMS } from "../src/prototypes/proto-b/required-terms.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { mockedEnv } from "./fixtures/paid-script/env.js";

type Json = Record<string, unknown> & { citation: Record<string, unknown>[]; verdicts: Record<string, { field: number | null; why: string }> };
const read = (name: string): Json => JSON.parse(readFileSync(join(RUBRIC_RUN_DIR, name), "utf8"));
const COMMITTED_SUMMARY = readFileSync(join(RUBRIC_RUN_DIR, SUMMARY_NAME), "utf8");

/** A folder with copies of the six draws and this round's judge cache; `edit` may replace any file's contents. */
function archive(edit: Record<string, (j: Json) => Json> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "required-terms-report-"));
  for (const name of [...OFF_FILES, ...ON_FILES, ROUND_CACHE_NAME]) {
    if (edit[name]) writeFileSync(join(dir, name), JSON.stringify(edit[name](read(name))));
    else copyFileSync(join(RUBRIC_RUN_DIR, name), join(dir, name));
  }
  return dir;
}
const quiet = { log: () => {} };
/** Two of this round's cached verdicts that found no field (field null), so a judge answering null restores them in either order. */
const NULL_KEYS = Object.entries(read(ROUND_CACHE_NAME).verdicts).filter(([, v]) => v.field === null && !v.why.startsWith("unreadable")).map(([k]) => k).slice(0, 2);
const withoutVerdicts = (keys: string[]) => (j: Json) => ({ ...j, verdicts: Object.fromEntries(Object.entries(j.verdicts).filter(([k]) => !keys.includes(k))) });

describe("the report on the committed draws", () => {
  it("passes the draw checks and writes the committed summary byte for byte", async () => {
    const dir = archive();
    const r = await report({ dir, ...quiet });
    expect(r.problems).toEqual([]);
    expect(r.status).toBe("complete");
    expect(readFileSync(join(dir, SUMMARY_NAME), "utf8")).toBe(COMMITTED_SUMMARY);
    // The review's own counts from the raw records: nine terms retries, six of them complete on the rubric; 81 raw
    // exclusion entries, 79 naming a checklist id; three unreadable judge replies in this round's cache (two more in the earlier round's).
    expect(r.retried).toEqual({ answers: 9, complete_after: 6 });
    expect(r.audit).toMatchObject({ exclusion_entries: 81, naming_checklist_ids: 79, other_labels: ["threshold", "later holder"], no_final_answer: [] });
    const roundUnreadable = Object.entries(read(ROUND_CACHE_NAME).verdicts).filter(([, v]) => v.why.startsWith("unreadable reply")).map(([k]) => k);
    expect(roundUnreadable).toHaveLength(3);
    expect(r.unreadable).toEqual(expect.arrayContaining(roundUnreadable));
    expect(r.pending).toEqual([]);
  });
});

describe("the draw checks", () => {
  const refused = async (dir: string, capStopped?: string[]) => {
    const r = await report({ dir, capStopped, ...quiet });
    expect(r.status).toBe("refused");
    expect(existsSync(join(dir, SUMMARY_NAME))).toBe(false);
    return r.problems.join("\n");
  };

  it("refuse one on draw copied into all three on slots (the same run three times)", async () => {
    const d2 = read("required-terms-on-d2.json");
    const problems = await refused(archive({ "required-terms-on-d1.json": () => d2, "required-terms-on-d3.json": () => d2 }));
    expect(problems).toMatch(new RegExp(`run ${String(d2.run_id)} is in required-terms-on-d1.json, required-terms-on-d2.json, required-terms-on-d3.json`));
  });

  it("refuse an off draw and an on draw swapped between the arms", async () => {
    const problems = await refused(archive({ "required-terms-off-d3.json": () => read("required-terms-on-d1.json"), "required-terms-on-d1.json": () => read("required-terms-off-d3.json") }));
    expect(problems).toMatch(/required-terms-off-d3\.json: prompt "rr-v2-structured-rt", but the off arm's is rr-v2-structured/);
    expect(problems).toMatch(/required-terms-on-d1\.json: prompt "rr-v2-structured", but the on arm's is rr-v2-structured-rt/);
  });

  it("refuse a resumed draw, and off answers finished under the on arm's label", async () => {
    expect(await refused(archive({ "required-terms-on-d1.json": (j) => ({ ...j, resumed_from: "results-rr-x.partial.json" }) }))).toMatch(/resumed from "results-rr-x\.partial\.json"; the round's draws are never resumed/);
    // A partial from the off arm resumed with the check on: the header says on, the records are off answers.
    const mixed = (j: Json) => ({ ...read("required-terms-off-d3.json"), run_id: "rr-mixed", prompt_version: "rr-v2-structured-rt", required_terms: REQUIRED_TERMS, cost_usd_this_invocation: j.cost_usd_this_invocation });
    expect(await refused(archive({ "required-terms-on-d3.json": mixed }))).toMatch(/required-terms-on-d3\.json: 53 of its 53 records carry no required_terms record of their own kind/);
  });

  it("refuse a changed checklist, a question twice and a question from outside the graded set", async () => {
    const changed = (j: Json) => ({ ...j, required_terms: { ...REQUIRED_TERMS, rofr: REQUIRED_TERMS.rofr.slice(1) } });
    expect(await refused(archive({ "required-terms-on-d2.json": changed }))).toMatch(/on-d2\.json: its checklist is not the frozen one/);
    const twice = (j: Json) => ({ ...j, citation: [...j.citation, j.citation[0]] });
    expect(await refused(archive({ "structured-d1.json": twice }))).toMatch(new RegExp(`structured-d1\\.json: ${read("structured-d1.json").citation[0].qid} appears 2 times`));
    const other = (j: Json) => ({ ...j, citation: [{ ...j.citation[0], qid: "REAL-Z99-rofr" }, ...j.citation.slice(1)] });
    const p = await refused(archive({ "structured-d2.json": other }));
    expect(p).toMatch(/structured-d2\.json: REAL-Z99-rofr is not one of the 53 graded questions/);
    expect(p).toMatch(/structured-d2\.json: no record for 1 of the 53 questions/);
  });

  it("take a draw short of questions only when it is named as stopped at its cap, then count the rest as failed", async () => {
    const short = (j: Json) => ({ ...j, citation: j.citation.slice(0, 48) });
    expect(await refused(archive({ "required-terms-on-d3.json": short }))).toMatch(/on-d3\.json: no record for 5 of the 53 questions; if it stopped at its cap, name it with --cap-stopped/);
    expect(await refused(archive(), ["required-terms-on-d3.json"])).toMatch(/on-d3\.json: named with --cap-stopped, but it has every question/);
    const dir = archive({ "required-terms-on-d3.json": short });
    const r = await report({ dir, capStopped: ["required-terms-on-d3.json"], ...quiet });
    expect(r.status).toBe("complete");
    const s = JSON.parse(readFileSync(join(dir, SUMMARY_NAME), "utf8"));
    expect(s.cap_stopped).toEqual(["required-terms-on-d3.json"]);
    expect(s.on.draws[2].no_record).toHaveLength(5);
    // Five questions with no record each fail strict and state no terms: the committed draw's 52 strict passes lose those it had among them.
    expect(s.on.draws[2].strict).toBeLessThanOrEqual(52 - 4);
  });
});

describe("missing judge verdicts", () => {
  it("offline: no decision and no summary while a verdict is missing", async () => {
    const dir = archive({ [ROUND_CACHE_NAME]: withoutVerdicts(NULL_KEYS) });
    const r = await report({ dir, ...quiet });
    expect(r.status).toBe("incomplete");
    expect(r.pending).toEqual([...NULL_KEYS].sort());
    expect(existsSync(join(dir, SUMMARY_NAME))).toBe(false);
  });

  // The judge, end to end against a scripted fake API and a fake shared ledger (test/fixtures/paid-script/preload.mjs).
  const PRELOAD = join(REPO_ROOT, "test/fixtures/paid-script/preload.mjs");
  const verdict = { content: [{ type: "text", text: '{"field": null, "why": "no field states it"}' }], stop_reason: "end_turn" };
  const judgeRun = (replies: unknown[], maxUsd = "0.2") => {
    const dir = archive({ [ROUND_CACHE_NAME]: withoutVerdicts(NULL_KEYS) });
    const work = mkdtempSync(join(tmpdir(), "required-terms-judge-"));
    mkdirSync(join(work, "realism"));
    writeFileSync(join(work, "anthropic.env"), "ANTHROPIC_API_KEY=sk-test-not-a-key\n");
    writeFileSync(join(work, "script.json"), JSON.stringify(replies));
    const r = spawnSync(process.execPath, ["--import", "tsx", "--import", PRELOAD, "scripts/realism/required-terms-report.ts", "--dir", dir, "--judge", "--judge-max-usd", maxUsd], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000,
      env: mockedEnv({ CLARITY_REALISM_DIR: join(work, "realism"), CLARITY_ENV_FILE: join(work, "anthropic.env"), FAKE_LEDGER_DB: join(work, "shared.sqlite"), FAKE_ANTHROPIC: "script", FAKE_ANTHROPIC_SCRIPT: join(work, "script.json"), FAKE_ANTHROPIC_LOG: join(work, "requests.log") }),
    });
    const lines = existsSync(join(work, "realism", "ledger.jsonl")) ? readFileSync(join(work, "realism", "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { cost_usd: number; unknown?: boolean }) : [];
    const db = new DatabaseSync(join(work, "shared.sqlite"), { readOnly: true });
    const shared = db.prepare("SELECT kind, cost_micro FROM spend_ledger ORDER BY id").all() as { kind: string; cost_micro: number }[];
    db.close();
    const requests = existsSync(join(work, "requests.log")) ? readFileSync(join(work, "requests.log"), "utf8").split("\n").filter(Boolean).length : 0;
    const cached = JSON.parse(readFileSync(join(dir, ROUND_CACHE_NAME), "utf8")).verdicts as Record<string, unknown>;
    return { status: r.status, out: r.stdout + r.stderr, lines, shared, requests, kept: shared.reduce((a, x) => a + x.cost_micro, 0), cached: NULL_KEYS.filter((k) => k in cached).length, summary: existsSync(join(dir, SUMMARY_NAME)) ? readFileSync(join(dir, SUMMARY_NAME), "utf8") : null };
  };
  const linesMicro = (lines: { cost_usd: number }[]) => lines.reduce((a, l) => a + Math.round(l.cost_usd * 1e6), 0);

  it("a 502 on the first call: its estimate stays counted in the shared ledger, and nothing is decided", () => {
    const r = judgeRun([{ status: 502 }]);
    expect(r.status, r.out).toBe(1);
    expect(r.requests).toBe(1);
    expect(r.lines).toMatchObject([{ unknown: true }]);
    expect(r.shared).toMatchObject([{ kind: "reserve", cost_micro: 200_000 }, { kind: "settle" }]);
    expect(r.kept).toBeGreaterThan(0);
    expect(r.kept).toBe(linesMicro(r.lines));
    expect(r.cached).toBe(0);
    expect(r.summary).toBeNull();
    expect(r.out).toMatch(/provisional: 2 judge verdicts are missing/);
  }, 90_000);

  it("a 502 after one verdict: keeps that verdict and both calls' cost, and decides nothing", () => {
    const r = judgeRun([verdict, { status: 502 }]);
    expect(r.status, r.out).toBe(1);
    expect(r.requests).toBe(2);
    expect(r.lines.map((l) => Boolean(l.unknown))).toEqual([false, true]);
    expect(r.kept).toBe(linesMicro(r.lines));
    expect(r.cached).toBe(1);
    expect(r.summary).toBeNull();
    expect(r.out).toMatch(/provisional: 1 judge verdicts are missing/);
  }, 90_000);

  it("a refusal before inference (429 rate_limit_error) is not billed: nothing kept, nothing decided", () => {
    const r = judgeRun([{ status: 429, error: { type: "rate_limit_error", message: "rate limited" } }]);
    expect(r.status, r.out).toBe(1);
    expect(r.requests).toBe(1);
    expect(r.lines).toEqual([]);
    expect(r.kept).toBe(0);
    expect(r.summary).toBeNull();
  }, 90_000);

  it("a judge cap too small for one call sends nothing and decides nothing", () => {
    const r = judgeRun([], "0.0001");
    expect(r.status, r.out).toBe(1);
    expect(r.requests).toBe(0);
    expect(r.kept).toBe(0);
    expect(r.summary).toBeNull();
    expect(r.out).toMatch(/judge stopped at its cap/);
  }, 90_000);

  it("with every verdict answered (the same verdicts as before), writes the committed summary", () => {
    const r = judgeRun([verdict, verdict]);
    expect(r.status, r.out).toBe(0);
    expect(r.cached).toBe(2);
    expect(r.kept).toBe(linesMicro(r.lines));
    expect(r.summary).toBe(COMMITTED_SUMMARY);
  }, 90_000);
});
