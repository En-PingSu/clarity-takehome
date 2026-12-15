/**
 * The paid scripts end to end, each run as a subprocess with no model, network or local server
 * (test/fixtures/paid-script/preload.mjs): every Messages request gets a 502 from a gateway, with no
 * Anthropic error type, and the shared spend ledger is a node:sqlite file. Oracle: the Anthropic API's
 * error contract (src/obs/model.ts) says such a reply may have been billed, so each script must leave
 * that call's estimate as unknown spend in its own ledger, sent once and never retried. A script that
 * sent its calls around the shared helpers (paidCall, citeTurn, reflectionCaller) would leave no
 * unknown line, retry, or send a call its --max-usd does not allow. Each subprocess gets a scrubbed
 * environment (test/fixtures/paid-script/env.ts), so a setting the test runner exported cannot send its
 * spend to this checkout's own ledger.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PRICES } from "../src/obs/pricing.js";
import { REPO_ROOT } from "../src/world/load-node.js";
import { dbBindingId, localD1Name } from "../scripts/realism/router-round-lib.js";
import { mockedEnv } from "./fixtures/paid-script/env.js";

const PRELOAD = join(REPO_ROOT, "test/fixtures/paid-script/preload.mjs");

/** Runs a paid script against the fakes. `caller` stands for the environment the test runner was started with (mockedEnv scrubs it). */
function runScript(dir: string, script: string, args: string[], env: Record<string, string> = {}, caller: NodeJS.ProcessEnv = process.env) {
  const envFile = join(dir, "anthropic.env");
  writeFileSync(envFile, "ANTHROPIC_API_KEY=sk-test-not-a-key\n");
  const r = spawnSync(process.execPath, ["--import", "tsx", "--import", PRELOAD, script, ...args], {
    cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000,
    env: mockedEnv({ CLARITY_ENV_FILE: envFile, FAKE_LEDGER_DB: join(dir, "shared.sqlite"), FAKE_ANTHROPIC: "502", FAKE_ANTHROPIC_LOG: join(dir, "requests.log"), ...env }, caller),
  });
  const requests = existsSync(join(dir, "requests.log")) ? readFileSync(join(dir, "requests.log"), "utf8").split("\n").filter(Boolean).length : 0;
  return { status: r.status, stderr: r.stderr, requests };
}
const ledgerLines = (path: string): Record<string, unknown>[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sharedRows = (dir: string) => {
  const db = new DatabaseSync(join(dir, "shared.sqlite"), { readOnly: true });
  try { return db.prepare("SELECT source, kind, part, cost_micro FROM spend_ledger ORDER BY id").all() as { source: string; kind: string; part: string; cost_micro: number }[]; } finally { db.close(); }
};
/** A realism data folder with one test agreement and one ROFR question. */
const realismFixture = () => {
  const dir = mkdtempSync(join(tmpdir(), "paid-realism-"));
  const realism = join(dir, "realism");
  mkdirSync(join(realism, "real-rules"), { recursive: true });
  const text = "No holder may transfer shares without first offering them to the Company under this right of first refusal.";
  writeFileSync(join(realism, "real-rules", "policies.json"), JSON.stringify([{ doc_id: "policy:REAL-T01", issuer_id: "REAL-T01", title: "Test Agreement", sections: [{ section: "1.1", heading: "Transfers", text }] }]));
  writeFileSync(join(realism, "real-rules", "questions.json"), JSON.stringify([{ qid: "T-01", issuer_id: "REAL-T01", source: "edgar", kind: "rofr", question: "Does the agreement give the Company a right of first refusal?", query: "right of first refusal transfer", expected: ["1.1"], labelled_by: "builder (self-labelled)", excerpts: [{ section: "1.1", text: "No holder may transfer shares" }] }]));
  return { dir, realism };
};
/** This checkout's own shared ledger (the DB binding's local D1 file), read only: its rows, or null where the file does not exist (as in CI). */
const checkoutLedger = (): unknown => {
  const file = join(REPO_ROOT, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject", `${localD1Name(dbBindingId(REPO_ROOT))}.sqlite`);
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT * FROM spend_ledger ORDER BY id").all(); } catch (e) { return `unreadable: ${(e as Error).message}`; } finally { db.close(); }
};
const round3Dir = (files: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), "paid-r3-"));
  for (const f of files) copyFileSync(join(REPO_ROOT, "eval/graph/round3", f), join(dir, f));
  return dir;
};

describe("paid scripts with a gateway 502 on every call", () => {
  it("scripts/graph3/decide.ts sends the call once and leaves its estimate in the round ledger", () => {
    const dir = round3Dir(["fixture.json", "llm-edges.json"]);
    const r = runScript(dir, "scripts/graph3/decide.ts", ["--split", "test", "--arms", "base"], { R3_DIR: dir });
    expect(r.status).not.toBe(0);
    expect(r.requests).toBe(1);
    const lines = ledgerLines(join(dir, "ledger.jsonl"));
    expect(lines).toMatchObject([{ step: "decide", arm: "base", unknown: true }]);
    expect(lines[0].cost_usd as number).toBeGreaterThan(0);
    // The round's shared reservation stays open: the call may have been billed.
    expect(sharedRows(dir)).toMatchObject([{ source: "script", kind: "reserve" }]);
  }, 90_000);

  it("scripts/graph3/edges-llm.ts sends the call once and leaves its estimate in the round ledger", () => {
    const dir = round3Dir(["fixture.json"]);
    const r = runScript(dir, "scripts/graph3/edges-llm.ts", [], { R3_DIR: dir });
    expect(r.status).not.toBe(0);
    expect(r.requests).toBe(1);
    const lines = ledgerLines(join(dir, "ledger.jsonl"));
    expect(lines).toMatchObject([{ step: "edges-llm", unknown: true }]);
    expect(lines[0].cost_usd as number).toBeGreaterThan(0);
  }, 90_000);

  it("scripts/graph3/edges-llm.ts honours a valid --monthly-cap-usd below its reservation: refused before any call", () => {
    const dir = round3Dir(["fixture.json"]);
    // The round reserves its whole remaining $4 cap; a $2 monthly threshold (below the ledger's $25) cannot hold it.
    const r = runScript(dir, "scripts/graph3/edges-llm.ts", ["--monthly-cap-usd", "2"], { R3_DIR: dir });
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/would pass the \$2 cap; not starting/);
    expect(r.requests).toBe(0);
    expect(sharedRows(dir)).toEqual([]);
    expect(ledgerLines(join(dir, "ledger.jsonl"))).toEqual([]);
  }, 90_000);

  it("scripts/realism/real-rules-eval.ts --cite sends the turn once and leaves its estimate in the task ledger", () => {
    const { dir, realism } = realismFixture();
    const r = runScript(dir, "scripts/realism/real-rules-eval.ts", ["--cite", "--tag", "test", "--max-usd", "0.5"], { CLARITY_REALISM_DIR: realism });
    expect(r.status).not.toBe(0);
    expect(r.requests).toBe(1);
    const lines = ledgerLines(join(realism, "ledger.jsonl"));
    expect(lines).toMatchObject([{ qid: "T-01", unknown: true }]);
    expect(lines[0].cost_usd as number).toBeGreaterThan(0);
  }, 90_000);

  it("a mocked run reserves only in the fake ledger, whatever the test runner exported, also when the run fails", () => {
    // The caller exports the node:sqlite path to this checkout's own local D1 file, a monthly cap below this run's
    // $0.50 reservation and a task cap below its --max-usd. A mocked run that read any of them would reserve in the
    // checkout's ledger or refuse before sending anything. It must reserve in the fake ledger and then fail on the 502.
    const caller = { ...process.env, CLARITY_SHARED_LEDGER: "local-file", CLARITY_MONTHLY_CAP_USD: "0.01", CLARITY_REALISM_CAP_USD: "0.01" };
    const before = checkoutLedger();
    const { dir, realism } = realismFixture();
    const r = runScript(dir, "scripts/realism/real-rules-eval.ts", ["--cite", "--tag", "test", "--max-usd", "0.5"], { CLARITY_REALISM_DIR: realism }, caller);
    expect(r.status).not.toBe(0);
    expect(r.requests).toBe(1);
    expect(r.stderr).not.toContain("(node:sqlite)");
    // The 502 may have been billed, so the run's reservation stays open, in the fake ledger only.
    expect(sharedRows(dir)).toMatchObject([{ source: "script", kind: "reserve", cost_micro: 500_000 }]);
    expect(checkoutLedger()).toEqual(before);
  }, 90_000);

  it("scripts/memo/build-reflections.ts sends nothing when one call's estimate would pass --max-usd", () => {
    const dir = mkdtempSync(join(tmpdir(), "paid-memo-"));
    const r = runScript(dir, "scripts/memo/build-reflections.ts", ["--max-usd", "0.0001", "--issuers", "ISS-01", "--raw-dir", dir]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/would pass --max-usd 0\.0001/);
    expect(r.requests).toBe(0);
  }, 90_000);

  it("scripts/memo/build-reflections.ts sends each call that gets a 502 once, never retrying it", () => {
    const dir = mkdtempSync(join(tmpdir(), "paid-memo-"));
    // One issuer: its first two steps (direct and indirect) are sent together, so two requests means neither was retried.
    // The second reply is held back, so that call is still in flight when the first 502 stops the build.
    const r = runScript(dir, "scripts/memo/build-reflections.ts", ["--max-usd", "0.4", "--issuers", "ISS-01", "--raw-dir", dir], { FAKE_ANTHROPIC: "502-first-slow" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/502/);
    expect(r.requests).toBe(2);
    // The build settles its $0.40 reservation keeping both calls' estimates: either may have been
    // billed, including the one still in flight when the first 502 stopped the build. Each estimate is
    // at least a full max_tokens (16,000) answer at the published Haiku 5.5 output price, so a build
    // that dropped one of them (or both, settling at $0) keeps less than two of those.
    const rows = sharedRows(dir);
    expect(rows).toMatchObject([{ source: "script", kind: "reserve", cost_micro: 400_000 }, { source: "script", kind: "settle" }]);
    const kept = rows.reduce((a, r) => a + r.cost_micro, 0);
    const fullAnswerMicro = 16_000 * PRICES["claude-haiku-5-5"].output;
    expect(kept).toBeGreaterThanOrEqual(2 * fullAnswerMicro);
    expect(kept).toBeLessThan(400_000);
  }, 90_000);
});
