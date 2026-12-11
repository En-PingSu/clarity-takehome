/**
 * The realism task's spend: model calls logged by the real-rules citation step
 * ($CLARITY_REALISM_DIR/ledger.jsonl) plus every run bundle under
 * $CLARITY_REALISM_DIR/runs (B and A on the noisy split and the mapped deals).
 * The realism task's cap was US$4; a later task with its own CLARITY_REALISM_DIR sets its own
 * cap with CLARITY_REALISM_CAP_USD (the retrieval-fixes task: US$8). Scripts refuse to start work
 * that could cross it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listBundles } from "../lib/common.js";
import { realismDir } from "./lib.js";
import { checkedCost } from "../graph/build-rights.js";

/** The task cap from CLARITY_REALISM_CAP_USD: unset is US$4; anything else must be a finite number above 0. */
export function parseCap(v: string | undefined): number {
  if (v === undefined) return 4;
  const cap = v.trim() === "" ? NaN : Number(v);
  if (!Number.isFinite(cap) || cap <= 0) throw new Error(`CLARITY_REALISM_CAP_USD must be a number of US dollars above 0, got ${JSON.stringify(v)}`);
  return cap;
}

export const TASK_CAP_USD = parseCap(process.env.CLARITY_REALISM_CAP_USD);

export function realismSpend(): { ledger: number; runs: number; total: number } {
  const dir = realismDir();
  const lp = join(dir, "ledger.jsonl");
  const ledger = existsSync(lp) ? readFileSync(lp, "utf8").split("\n").filter(Boolean).reduce((a, l) => a + checkedCost(JSON.parse(l).cost_usd, lp), 0) : 0;
  let runs = 0;
  for (const d of listBundles(join(dir, "runs"))) {
    try { runs += Number(JSON.parse(readFileSync(join(d, "run.json"), "utf8")).totals?.cost_usd ?? 0); } catch { /* unreadable bundle */ }
  }
  return { ledger, runs, total: ledger + runs };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = realismSpend();
  console.log(`realism spend: $${s.total.toFixed(4)} of $${TASK_CAP_USD} (citation step $${s.ledger.toFixed(4)}, agent runs $${s.runs.toFixed(4)})`);
}
