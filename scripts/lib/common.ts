/** Shared helpers for the CLI scripts (Node only). */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ObsEvent } from "../../src/obs/events.js";
import { parseFindingsJsonl } from "../../src/findings/schema.js";
import type { RunBundle } from "../../src/scorer/score.js";
import { REPO_ROOT } from "../../src/world/load-node.js";

export const RUNS_DIR = join(REPO_ROOT, "runs");

export function gitSha(): string {
  try {
    const sha = execSync("git rev-parse HEAD", { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain", { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "unknown";
  }
}

/**
 * The --max-total-usd value: absent is no task cap (null); a flag with no value, a non-number,
 * a non-finite number or one at or below 0 is refused, so a typo can never switch the guard off
 * (pre-freeze review N4; the realism cap got the same check in parseCap).
 */
export function parseMaxTotalUsd(v: string | true | undefined): number | null {
  if (v === undefined) return null;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--max-total-usd must be a number of US dollars above 0, got ${v === true ? "no value" : JSON.stringify(v)}`);
  return n;
}

/**
 * The spend a run bundle's run.json accounts for: its known cost plus its unknown cost (calls that
 * may have been billed without an answer, at their bound). A bundle with no totals never reached
 * run.end (it threw, or is still running), so its real cost is not known: it counts at its budget,
 * as the shared ledger keeps that run's whole reservation.
 */
export function bundleSpendUsd(run: { totals?: { cost_usd?: unknown; cost_unknown_usd?: unknown } | null; budget_usd?: unknown }): number {
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (!run.totals) return n(run.budget_usd);
  return n(run.totals.cost_usd) + n(run.totals.cost_unknown_usd);
}

/** The summed bundleSpendUsd of the bundles under `root` that `match` selects; an unreadable run.json is skipped. */
export function loggedSpendUsd(root: string, match: (run: Record<string, unknown>) => boolean): number {
  let usd = 0;
  for (const dir of listBundles(root)) {
    let run: Record<string, unknown>;
    try { run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")); } catch { continue; }
    if (run && match(run)) usd += bundleSpendUsd(run);
  }
  return usd;
}

/** Minimal flag parser: --key value, --flag, and positional arguments. */
export function parseArgs(argv = process.argv.slice(2)): { flags: Record<string, string | true>; multi: Record<string, string[]>; positional: string[] } {
  const flags: Record<string, string | true> = {};
  const multi: Record<string, string[]> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
      flags[k] = v;
      if (typeof v === "string") (multi[k] ??= []).push(v);
    } else positional.push(a);
  }
  return { flags, multi, positional };
}

export function loadBundle(dir: string): RunBundle {
  const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ObsEvent);
  const { findings, errors } = parseFindingsJsonl(readFileSync(join(dir, "findings.jsonl"), "utf8"));
  return { run, events, findings, finding_errors: errors };
}

export function listBundles(root = RUNS_DIR): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root).map((d) => join(root, d)).filter((d) => existsSync(join(d, "run.json"))).sort();
}
