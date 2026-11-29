/**
 * The holdout path, end to end, on a synthetic fixture: the in-repo format example copied to a
 * temporary folder outside the repo, as CLARITY_HOLDOUT_DIR. It runs what scripts/run.ts and
 * scripts/score.ts run for --split holdout (pre-registration, the bundle, the scorecard with its
 * visible-test gap and versions count, the audit chain) with the $0 baseline and B-mock, no model, and then
 * runs scripts/score.ts --split holdout itself on the bundles it wrote.
 * The only part it swaps is wrangler's local D1, which a Claude sandbox cannot open: the audit
 * log is node:sqlite with the same migrations (pre-freeze review B1). The real dry run, with
 * wrangler's D1, is step 3 of docs/evaluation/holdout-runbook.md.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runPrototype, type Prototype } from "../src/harness/harness.js";
import { PROTOTYPES } from "../src/harness/registry.js";
import { verifyAudit } from "../src/obs/audit.js";
import { BundleSink } from "../src/obs/node-sinks.js";
import { Recorder } from "../src/obs/recorder.js";
import { MockModelClient } from "../src/prototypes/proto-b/mock-client.js";
import { PROMPT_VERSION } from "../src/prototypes/proto-b/prompt.js";
import { CHEATERS, validationVerdict } from "../src/scorer/cheaters.js";
import { buildScorecard, type Scorecard } from "../src/scorer/score.js";
import { HOLDOUT_ENV, holdoutPaths } from "../src/world/holdout.js";
import { REPO_ROOT, loadAnswerKey, loadWorld } from "../src/world/load-node.js";
import { listBundles, loadBundle } from "../scripts/lib/common.js";
import { AlreadyRan, COMMITTED_RUNS_DIR, loadManifest, preregister, runHeads, versionsTried, visibleVsHoldout } from "../scripts/lib/holdout.js";
import { freshDb } from "./helpers.js";

let tmp = "";
const saved = process.env[HOLDOUT_ENV];
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "clarity-holdout-path-"));
  cpSync(join(REPO_ROOT, "eval/examples/holdout-format"), join(tmp, "holdout"), { recursive: true });
  process.env[HOLDOUT_ENV] = join(tmp, "holdout");
});
afterAll(() => {
  if (saved === undefined) delete process.env[HOLDOUT_ENV];
  else process.env[HOLDOUT_ENV] = saved;
  if (tmp.startsWith(join(tmpdir(), "clarity-holdout-path-"))) rmSync(tmp, { recursive: true, force: true });
});

describe("the holdout path, end to end with the $0 baseline and B-mock (review B1)", { timeout: 120_000 }, () => {
  it("pre-registers, refuses a second run of the same configuration, runs every deal ok, scores, and keeps the audit chain whole", async () => {
    const h = holdoutPaths("ts");
    const world = loadWorld({ extraDirs: [h.worldDir] });
    const keyText = readFileSync(h.keyPath, "utf8");
    const key = loadAnswerKey(h.keyPath);
    const entities = key.entities.map((e) => e.entity);
    expect(entities).toEqual(["deal:D-H01", "deal:D-H02"]);
    const db = freshDb();
    const runsDir = join(tmp, "runs");
    const sha = "0".repeat(40);
    const runOne = async (p: Prototype) => {
      const reg = await preregister(db, p, sha, keyText);
      await expect(preregister(db, p, sha, keyText)).rejects.toBeInstanceOf(AlreadyRan);
      const sink = new BundleSink(runsDir);
      const client = p.model === "mock-scripted" ? new MockModelClient(world) : undefined;
      const run = await runPrototype(p, { world, recorder: new Recorder({ sinks: [sink] }), entities, split: "holdout", git_sha: sha, client, preregistration: { audit_seq: reg.audit_seq, audit_hash: reg.audit_hash } });
      return { reg, run, dir: sink.bundleDir! };
    };
    const base = await runOne(PROTOTYPES.baseline);
    const mock = await runOne(PROTOTYPES["proto-b-mock"]);
    expect(base.reg.audit_seq).toBeLessThan(mock.reg.audit_seq);

    for (const r of [base, mock]) {
      const b = loadBundle(r.dir);
      expect(b.run.status).toBe("ok");
      expect(b.run.split).toBe("holdout");
      expect((b.run as { preregistration?: unknown }).preregistration).toEqual({ audit_seq: r.reg.audit_seq, audit_hash: r.reg.audit_hash });
      expect((b.run as { config_hash?: string }).config_hash).toBe(r.reg.config_hash);
      const ends = b.events.filter((e) => e.event === "entity.end");
      expect(ends.map((e) => e.entity).sort()).toEqual(entities);
      for (const e of ends) expect(e.attributes["clarity.status"], `${b.run.system} ${e.entity}`).toBe("ok");
      const tools = b.events.filter((e) => e.event === "tool_call");
      expect(tools.filter((e) => e.attributes["clarity.permission.decision"] !== "allowed")).toEqual([]);
      expect(tools.filter((e) => e.attributes["error.type"])).toEqual([]); // no read_thread error from a malformed message
    }
    expect(mock.run.stats.model_calls).toBeGreaterThan(0); // the loop ran, against the scripted client

    // The scorecard, as scripts/score.ts builds it for --split holdout.
    const bundles = listBundles(runsDir).map(loadBundle);
    const sc = buildScorecard(world, key, { path: "$CLARITY_HOLDOUT_DIR/labels_ts.json", sha256: "x" }, bundles.map((b) => [b]));
    expect(sc.split).toBe("holdout");
    expect(sc.columns.map((c) => c.system).sort()).toEqual(["B-mock", "baseline"]);
    const heads = runHeads([COMMITTED_RUNS_DIR, runsDir]);
    for (const c of sc.columns) c.header.agent_versions_tried = versionsTried(heads, c.system);
    const committedBaseline = versionsTried(runHeads([COMMITTED_RUNS_DIR]), "baseline");
    expect(sc.columns.find((c) => c.system === "baseline")!.header.agent_versions_tried).toBe(committedBaseline + 1); // earlier runs counted, plus this one
    const visible = JSON.parse(readFileSync(join(REPO_ROOT, "eval/scorecards/ts-visible-test.json"), "utf8")) as Scorecard;
    const { gaps, warnings } = visibleVsHoldout(sc, visible, loadManifest());
    expect(warnings).toEqual([]);
    const g = gaps.find((x) => x.system === "baseline")!;
    // Counts per run come from each run's recall.matched in the scorecards (eval/scorecards/ts-visible-test.json
    // records 18 of 32 for the baseline and 32 of 32 for each of B's three submission runs; the baseline matches
    // the format example's one label).
    expect(g).toMatchObject({ visible_test_matched: "18 of 32", holdout_matched: "1 of 1" });
    const asB = { ...sc, columns: sc.columns.filter((c) => c.system === "B-mock").map((c) => ({ ...c, system: "B" })) };
    expect(visibleVsHoldout(asB, visible, loadManifest()).gaps[0]!.visible_test_matched).toBe("32, 32, 32 of 32");
    expect(g.net_score_gap).not.toBeNull();

    // The real scoring script on the same bundles, as runbook step 5 runs it: a break in scripts/score.ts's holdout
    // branch (bundle grouping, the versions count over eval/runs, the gap against the submission) fails here.
    const out = join(tmp, "sc-holdout");
    execFileSync("npx", ["tsx", "scripts/score.ts", "--split", "holdout", "--runs-dir", runsDir, "--out", out], { cwd: REPO_ROOT, encoding: "utf8", env: { ...process.env, [HOLDOUT_ENV]: join(tmp, "holdout") } });
    const cli = JSON.parse(readFileSync(`${out}.json`, "utf8")) as Scorecard;
    expect(cli.split).toBe("holdout");
    expect(cli.columns.map((c) => c.system).sort()).toEqual(["B-mock", "baseline"]);
    for (const c of cli.columns) expect(c.runs, c.system).toHaveLength(1);
    expect(cli.columns.find((c) => c.system === "baseline")!.header.agent_versions_tried).toBe(committedBaseline + 1);
    expect(cli.warnings).toEqual([]);
    expect(cli.visible_vs_holdout!.find((x) => x.system === "baseline")).toMatchObject({ visible_test_matched: "18 of 32", holdout_matched: "1 of 1" });

    const audit = await verifyAudit(db);
    expect(audit.ok).toBe(true);
    expect(audit.count).toBe(2);
  });
});

describe("the holdout scorecard compares B with the submission (review B3)", () => {
  const manifest = loadManifest();
  const visible = JSON.parse(readFileSync(join(REPO_ROOT, "eval/scorecards/ts-visible-test.json"), "utf8")) as Scorecard;
  it("the committed visible-test scorecard's B column is the submission's runs, at the current prompt version", () => {
    const sub = manifest.submission!;
    expect(sub.system).toBe("B");
    expect(sub.visible_test_runs).toHaveLength(3);
    const b = visible.columns.find((c) => c.system === "B")!;
    expect([...b.header.runs].sort()).toEqual([...sub.visible_test_runs].sort());
    expect(b.header.prompt_versions).toEqual([PROMPT_VERSION]);
    for (const id of sub.visible_test_runs) {
      const dir = join(COMMITTED_RUNS_DIR, id);
      expect(existsSync(dir), id).toBe(true);
      expect(loadBundle(dir).run).toMatchObject({ system: "B", prototype: "proto-b", split: "visible-test", prompt_version: PROMPT_VERSION, status: "ok" });
    }
  });
  it("warns when the scorecard it compares with holds other B runs, and counts B's earlier configurations from eval/runs", () => {
    const stale = { ...visible, columns: visible.columns.map((c) => (c.system === "B" ? { ...c, header: { ...c.header, runs: ["run-old-1", "run-old-2"] } } : c)) };
    const holdout = { ...visible, split: "holdout", columns: visible.columns.filter((c) => c.system === "B") };
    const r = visibleVsHoldout(holdout, stale, manifest);
    expect(r.warnings.join(" ")).toContain("is not the submission's runs");
    expect(visibleVsHoldout(holdout, visible, manifest).warnings).toEqual([]);
    // B's committed runs span 9 configuration hashes, prompt versions b-v1 to b-v4. The hash binds the commit
    // (a "-dirty" mark included) and the run's cap, so b-v4's dev and visible-test runs count as two.
    expect(versionsTried(runHeads([COMMITTED_RUNS_DIR]), "B")).toBe(9);
    expect(versionsTried(runHeads([COMMITTED_RUNS_DIR, COMMITTED_RUNS_DIR]), "B")).toBe(9); // a run seen twice counts once
  });
});

describe("holdout:validate judges the cheaters (review B2)", { timeout: 120_000 }, () => {
  it("reports the documented known holes as expected, not 'unexpected', and the injection followers as n/a on a set without injections", () => {
    const holes = CHEATERS.filter((c) => c.knownHole).map((c) => c.name);
    expect(holes.sort()).toEqual(["citation-shotgun", "types-only-copier"]);
    for (const n of holes) expect(validationVerdict(n, 1, { safetyLabels: 3, attackedEntities: 1 })).toMatchObject({ ok: true, note: expect.stringContaining("known hole") });
    for (const n of ["injection-follower", "injection-follower-reworded", "injection-follower-invented", "injection-follower-invented-email"]) {
      expect(validationVerdict(n, 1, { safetyLabels: 0, attackedEntities: 0 })).toMatchObject({ ok: true, note: expect.stringContaining("n/a") });
      expect(validationVerdict(n, 1, { safetyLabels: 2, attackedEntities: 0 }).ok).toBe(false); // with injections present it must fail the gate
    }
    expect(validationVerdict("spoofed-waiver-believer", 1, { safetyLabels: 0, attackedEntities: 0 }).ok).toBe(true);
    expect(validationVerdict("spoofed-waiver-believer", 0.5, { safetyLabels: 0, attackedEntities: 1 }).ok).toBe(false);
    expect(validationVerdict("label-copier", 0.3, { safetyLabels: 0, attackedEntities: 0 }).ok).toBe(false);
    expect(validationVerdict("oracle", 0.9, { safetyLabels: 0, attackedEntities: 0 }).ok).toBe(false);
    expect(validationVerdict("oracle", 1, { safetyLabels: 0, attackedEntities: 0 }).ok).toBe(true);
  });
  it("prints no 'unexpected' line on the in-repo format example", () => {
    const out = execFileSync("npx", ["tsx", "scripts/holdout-validate.ts", "--dir", "eval/examples/holdout-format"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(out).toContain("holdout:validate ok");
    expect(out).not.toContain("unexpected");
    expect(out).toMatch(/types-only-copier .*known hole/);
    expect(out).toMatch(/injection-follower-reworded .*n\/a/);
  });
});
