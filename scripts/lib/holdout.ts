/**
 * The holdout path, as functions that scripts/run.ts and scripts/score.ts call and that
 * test/holdout-path.test.ts runs end to end on a synthetic fixture without a model or
 * wrangler (pre-freeze review B1, B3). Node only.
 *
 *   preregister        writes the holdout.preregister audit row for a configuration, or
 *                      refuses one that already ran unless rerun is set;
 *   versionsTried      distinct configuration hashes of a system across the committed
 *                      bundles (eval/runs) and the local ones, not the local folder alone;
 *   visibleVsHoldout   the gap against the submission's visible-test runs, with counts.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configHash, type Prototype } from "../../src/harness/harness.js";
import { appendAudit } from "../../src/obs/audit.js";
import type { Db } from "../../src/obs/db.js";
import type { Scorecard } from "../../src/scorer/score.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { listBundles } from "./common.js";

export const COMMITTED_RUNS_DIR = join(REPO_ROOT, "eval/runs");

export class AlreadyRan extends Error {}

/** Pre-register a configuration before its holdout run; refuse a second run of the same hash unless rerun. */
export async function preregister(db: Db, p: Prototype, gitSha: string, keyText: string, opts: { rerun?: boolean; now?: () => Date } = {}): Promise<{ config_hash: string; audit_seq: number; audit_hash: string }> {
  const hash = await configHash(p, gitSha);
  const prior = await db.prepare("SELECT seq FROM audit_log WHERE action = 'holdout.preregister' AND object_id = ?").bind(hash).first();
  if (prior && !opts.rerun) {
    throw new AlreadyRan(`configuration ${hash.slice(0, 12)} already ran on the holdout (audit seq ${(prior as { seq: number }).seq}); pass --rerun to run again (all runs are reported; docs/evaluation/holdout-runbook.md says when a rerun is allowed)`);
  }
  const [row] = await appendAudit(db, [{
    ts: (opts.now?.() ?? new Date()).toISOString(), actor_type: "system", actor_id: "holdout-runner", action: "holdout.preregister", object_type: "config", object_id: hash,
    payload: { config_hash: hash, prototype: p.id, system: p.system, model: p.model, prompt_version: p.prompt_version, git_sha: gitSha, holdout_key_sha256: createHash("sha256").update(keyText).digest("hex") },
  }]);
  return { config_hash: hash, audit_seq: row.seq, audit_hash: row.hash };
}

interface RunHead { run_id?: string; system?: string; config_hash?: string }

/** run.json heads of every bundle under the given folders, each run once (a run copied into both folders counts once). */
export function runHeads(dirs: string[]): RunHead[] {
  const seen = new Map<string, RunHead>();
  for (const root of dirs) {
    for (const d of listBundles(root)) {
      try {
        const r = JSON.parse(readFileSync(join(d, "run.json"), "utf8")) as RunHead;
        seen.set(String(r.run_id ?? d), r);
      } catch { /* unreadable bundle: ignore */ }
    }
  }
  return [...seen.values()];
}

/**
 * Agent versions a system tried: distinct configuration hashes among its runs. The hash binds
 * the commit, so two commits with the same agent code count twice; it is an upper bound on
 * distinct designs, and the committed bundles are what make it cover every earlier run.
 */
export function versionsTried(heads: RunHead[], system: string): number {
  return new Set(heads.filter((h) => h.system === system && h.config_hash).map((h) => String(h.config_hash))).size;
}

interface Manifest { submission?: { system: string; visible_test_runs: string[]; visible_test_scorecard: string } }

export function loadManifest(): Manifest {
  const p = join(COMMITTED_RUNS_DIR, "MANIFEST.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Manifest) : {};
}

export type Gap = NonNullable<Scorecard["visible_vs_holdout"]>[number];

/**
 * Visible-test minus holdout per system, against the committed visible-test scorecard, with the
 * matched-label counts behind both numbers. Warns when that scorecard's column for the submission's
 * system is not the submission's runs (MANIFEST.json "submission"), so a stale column is never
 * compared in silence.
 */
export function visibleVsHoldout(holdout: Scorecard, visible: Scorecard, manifest: Manifest = {}): { gaps: Gap[]; warnings: string[] } {
  const warnings: string[] = [];
  const sub = manifest.submission;
  if (sub) {
    const vc = visible.columns.find((x) => x.system === sub.system);
    const have = (vc?.header.runs ?? []).slice().sort().join(",");
    if (have !== sub.visible_test_runs.slice().sort().join(",")) warnings.push(`the visible-test scorecard's ${sub.system} column (${have || "none"}) is not the submission's runs (${sub.visible_test_runs.join(", ")}); its gap is not the submission's`);
  }
  const gap = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? null : Math.round((a - b) * 10_000) / 10_000);
  const matched = (c: Scorecard["columns"][number] | undefined, of: number) => (c ? `${c.runs.map((r) => Object.keys(r.matched).length).join(", ")} of ${of}` : null);
  const gaps = holdout.columns.map((c) => {
    const vc = visible.columns.find((x) => x.system === c.system);
    return {
      system: c.system, net_score_gap: gap(vc?.headline.net_score, c.headline.net_score), recall_gap: gap(vc?.headline.recall_weighted, c.headline.recall_weighted),
      visible_test_runs: vc?.header.runs ?? [], visible_test_matched: matched(vc, visible.answer_key.labels), holdout_matched: matched(c, holdout.answer_key.labels),
    };
  });
  return { gaps, warnings };
}
