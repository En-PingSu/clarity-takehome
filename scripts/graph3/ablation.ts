/**
 * The graph round 3 ablation (docs/evaluation/ownership-ablation-prereg.md): the arms, the token
 * rule for the BM25 controls, and the shared spend ledger through the local D1 file. No model is
 * called here.
 *
 * Arms, all built from round 3's retrievers (lib.ts) with nothing else changed:
 * - graph-noline, graph-llm-noline: the graph arm's units in the same order, without the code-written lines;
 * - bm25-tok, bm25-tok-llm: base plus round 3's BM25 units, k the smallest for which the decision
 *   call's input tokens reach those of the graph (or graph-llm) call for the same case;
 * - graph-rerun, graph-llm-rerun: the graph arm's context exactly, line included.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openNodeDb } from "../../src/obs/node-db.js";
import { newReservationRef, reserveSpend, settleSpend, type Reservation } from "../../src/obs/spend-ledger.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { scriptCapUsd } from "../lib/spend-ledger.js";
import type { Case } from "./fixture.js";
import type { Context, Retrievers } from "./lib.js";

export const ABL_ARMS = ["graph-noline", "graph-llm-noline", "bm25-tok", "bm25-tok-llm", "graph-rerun", "graph-llm-rerun"] as const;
export type AblArm = (typeof ABL_ARMS)[number];
/** The four new contexts, on round 3's three smoke cases. */
export const SMOKE_ARMS: AblArm[] = ["graph-noline", "graph-llm-noline", "bm25-tok", "bm25-tok-llm"];
export const SMOKE_CASES = ["R3-005", "R3-006", "R3-010"];
/** The round's cap for model calls, and the guard's threshold below it (about four worst-case calls of margin). */
export const ABL_CAP_USD = 6.0;
export const ABL_GUARD_USD = 5.75;

/** The round 3 arm each ablation arm is built from (and, for the BM25 arms, matched to). */
export const REF: Record<AblArm, "graph" | "graph-llm"> = {
  "graph-noline": "graph", "graph-rerun": "graph", "bm25-tok": "graph",
  "graph-llm-noline": "graph-llm", "graph-llm-rerun": "graph-llm", "bm25-tok-llm": "graph-llm",
};

/** One case's token match: the reference call's input tokens and the BM25 k that reaches them. */
export interface TokMatch {
  case_id: string; split: string; ref: "graph" | "graph-llm";
  target: number; archived_target: number | null;
  k: number; tokens: number; units: string[]; shortfall: boolean; available: number;
  counts: { k: number; tokens: number }[];
}
export const tokKey = (caseId: string, ref: string) => `${caseId}|${ref}`;

/**
 * The smallest k in [0, kMax] with count(k) >= target, for a count that does not decrease with k
 * (BM25's top-k lists are prefixes of one ranking). Starts at kStart and walks down or up, so a good
 * start costs one or two counts. If even kMax falls short, returns kMax with shortfall set.
 */
export async function smallestK(target: number, kStart: number, kMax: number, count: (k: number) => Promise<number>): Promise<{ k: number; tokens: number; shortfall: boolean; counts: { k: number; tokens: number }[] }> {
  if (!Number.isInteger(kMax) || kMax < 0) throw new Error(`kMax must be a whole number >= 0, got ${kMax}`);
  const seen = new Map<number, number>();
  const c = async (k: number) => {
    if (!seen.has(k)) {
      const n = await count(k);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`token count for k=${k} is ${n}`);
      seen.set(k, n);
    }
    return seen.get(k)!;
  };
  const done = (k: number, shortfall: boolean) => ({ k, tokens: seen.get(k)!, shortfall, counts: [...seen].sort((a, b) => a[0] - b[0]).map(([k2, t]) => ({ k: k2, tokens: t })) });
  let k = Math.max(0, Math.min(kStart, kMax));
  if ((await c(k)) >= target) {
    while (k > 0 && (await c(k - 1)) >= target) k--;
    return done(k, false);
  }
  while (k < kMax) {
    k++;
    if ((await c(k)) >= target) return done(k, false);
  }
  return done(kMax, true);
}

/** Base plus round 3's BM25 units for the buyer, top k. */
export async function bm25Context(R: Retrievers, c: Case, k: number): Promise<Context> {
  const base = await R.base(c);
  const a = R.bm25(R.buyerQuery(c), k);
  return { variant: "bm25", units: [...base, ...a], added: a, facts: [] };
}

/** Every BM25 unit the buyer query matches, in rank order: the most a BM25 arm can add. */
export function bm25Available(R: Retrievers, c: Case): number {
  return R.bm25(R.buyerQuery(c), 10_000).length;
}

/** One arm's context for one case. The BM25 arms need the case's token match, and refuse without it. */
export async function ablContext(R: Retrievers, c: Case, arm: AblArm, tok: Map<string, TokMatch>): Promise<Context> {
  switch (arm) {
    case "graph-rerun": return R.context(c, "graph");
    case "graph-llm-rerun": return R.context(c, "graph-llm");
    case "graph-noline": return { ...(await R.context(c, "graph")), facts: [] };
    case "graph-llm-noline": return { ...(await R.context(c, "graph-llm")), facts: [] };
    case "bm25-tok":
    case "bm25-tok-llm": {
      const m = tok.get(tokKey(c.case_id, REF[arm]));
      if (!m) throw new Error(`${c.case_id} ${arm}: no token match recorded; run scripts/graph3/ablation-tokens.ts first`);
      const ctx = await bm25Context(R, c, m.k);
      if (JSON.stringify(ctx.units) !== JSON.stringify(m.units)) throw new Error(`${c.case_id} ${arm}: the BM25 units differ from the recorded token match`);
      return ctx;
    }
  }
}

// ---- the shared spend ledger, through the local D1 file ----------------------------------------------------
/**
 * The local D1 file of this checkout's `clarity` database: the one sqlite file wrangler keeps under
 * .wrangler/state/v3/d1 besides its metadata. scripts/lib/spend-ledger.ts reaches the same file through
 * wrangler's local proxy; this opens it with node:sqlite instead, for a sandbox where the proxy cannot
 * listen on 127.0.0.1. Refuses unless there is exactly one such file and it holds spend_ledger.
 */
export function localD1File(root = REPO_ROOT): string {
  const dir = join(root, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  if (files.length !== 1) throw new Error(`expected one local D1 file in ${dir}, found ${files.length}`);
  return join(dir, files[0]);
}

/** MONTHLY_SPEND_CAP_USD from wrangler.toml's top-level [vars] (the local Worker's cap on this ledger). */
export function localMonthlyCap(root = REPO_ROOT): number {
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  const top = toml.split(/^\[env\./m)[0];
  const vars = top.split(/^\[vars\]\s*$/m)[1];
  const m = vars ? /^MONTHLY_SPEND_CAP_USD\s*=\s*"([^"]+)"/m.exec(vars.split(/^\[/m)[0]) : null;
  return scriptCapUsd(m?.[1]);
}

/**
 * Reserves `usd` for this round in the local D1 spend_ledger (source "script"), under the ledger's
 * monthly cap. Returns the settle function, or throws with the refusal. A run that dies before
 * settling leaves its reservation counted.
 */
export async function reserveSharedLocal(label: string, usd: number, file = localD1File()): Promise<{ reservation: Reservation; settle(actualUsd: number): Promise<void> }> {
  const cap = localMonthlyCap();
  const db = openNodeDb(file);
  try {
    const t = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'").get();
    if (!t) throw new Error(`${file} has no spend_ledger table; run npm run db:migrate`);
    const r = await reserveSpend(db, { source: "script", ref: newReservationRef(label), parts: { run: Math.max(0, usd) }, cap_usd: cap });
    if (!r.ok) throw new Error(r.reason === "cap" ? `this month's shared ledger total ($${r.spent_usd.toFixed(4)}) plus $${usd.toFixed(2)} would pass the $${cap} cap` : `spend reservation refused: ${r.detail}`);
    const reservation = r.reservation;
    return {
      reservation,
      async settle(actualUsd: number) {
        const again = openNodeDb(file);
        try { await settleSpend(again, reservation, "run", actualUsd); } finally { again.close(); }
      },
    };
  } finally {
    db.close();
  }
}
