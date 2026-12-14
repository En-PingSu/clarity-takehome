/**
 * The held-out build's spend guard. Every paid call or batch reserves its worst case (all input at the
 * estimated token count, the whole max_tokens of output, at list price or the batch discount) before it is
 * sent, and settles at its real cost from the returned usage. A reservation is refused when the settled
 * spend plus every open reservation plus the new worst case would pass the cap (HELDOUT_CAP_USD, default and
 * maximum US$20). A reservation that never settles (a crash, a lost batch) stays counted at its worst case,
 * so the guard overstates spend, never understates it.
 *
 * The state is a JSON-lines file outside the repo ($CLARITY_REALISM_DIR/heldout/spend.jsonl). Settled costs
 * are also appended to $CLARITY_REALISM_DIR/ledger.jsonl, the realism scripts' task ledger (spend.ts).
 *
 * Why not the shared D1 spend ledger (scripts/lib/spend-ledger.ts): it needs a local miniflare listener,
 * and the worker sandbox refuses local port binding (listen EPERM). This file-based guard is the round's
 * cap; the hard stop is the provider's spend limit on the key.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { costUsd, normalizeUsage, type ApiUsage } from "../../../src/obs/pricing.js";
import { worstCaseUsd } from "../../../src/graph/round2.js";
import { realismDir } from "../lib.js";
import { heldoutDir } from "./build.js";

export const MAX_CAP_USD = 20;
/** The batch API bills half the list price. */
export const BATCH_FACTOR = 0.5;

export function capUsd(env = process.env.HELDOUT_CAP_USD): number {
  if (env === undefined || env === "") return MAX_CAP_USD;
  const n = Number(env);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`HELDOUT_CAP_USD must be a number above 0, got ${JSON.stringify(env)}`);
  if (n > MAX_CAP_USD) throw new Error(`HELDOUT_CAP_USD ${n} is above the round's US$${MAX_CAP_USD} cap; it can only lower it`);
  return n;
}

type Line = { kind: "reserve"; id: string; usd: number; what: string; ts: string } | { kind: "settle"; id: string; usd: number; detail: Record<string, unknown>; ts: string };

export const guardFile = (dir = heldoutDir()) => join(dir, "spend.jsonl");

export function readGuard(file = guardFile()): { settled: number; open: number; total: number; openIds: string[] } {
  const lines: Line[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
  const reserved = new Map<string, number>();
  const settledIds = new Set<string>();
  let settled = 0;
  for (const l of lines) {
    if (!Number.isFinite(l.usd) || l.usd < 0) throw new Error(`${file}: ${l.kind} ${l.id} has usd ${l.usd}`);
    if (l.kind === "reserve") { if (reserved.has(l.id)) throw new Error(`${file}: reservation ${l.id} made twice`); reserved.set(l.id, l.usd); }
    else { if (!reserved.has(l.id)) throw new Error(`${file}: settlement of unknown reservation ${l.id}`); if (settledIds.has(l.id)) throw new Error(`${file}: ${l.id} settled twice`); settledIds.add(l.id); settled += l.usd; }
  }
  const openIds = [...reserved.keys()].filter((id) => !settledIds.has(id));
  const open = openIds.reduce((s, id) => s + reserved.get(id)!, 0);
  return { settled, open, total: settled + open, openIds };
}

/** Reserves a worst case; throws (nothing sent) when it would pass the cap. */
export function reserve(id: string, worstUsd: number, what: string, cap = capUsd(), file = guardFile()): void {
  if (!Number.isFinite(worstUsd) || worstUsd <= 0) throw new Error(`worst case for ${id} is ${worstUsd}: refusing without a working estimate`);
  const g = readGuard(file);
  if (g.total + worstUsd > cap) throw new Error(`spend guard: settled $${g.settled.toFixed(4)} + open reservations $${g.open.toFixed(4)} + this worst case $${worstUsd.toFixed(4)} would pass the $${cap} cap; not sending ${what}`);
  appendFileSync(file, `${JSON.stringify({ kind: "reserve", id, usd: round(worstUsd), what, ts: new Date().toISOString() })}\n`);
}

/** Settles a reservation at its real cost, and logs the cost in the realism task ledger. */
export function settle(id: string, actualUsd: number, detail: Record<string, unknown>, file = guardFile(), ledger = join(realismDir(), "ledger.jsonl")): void {
  if (!Number.isFinite(actualUsd) || actualUsd < 0) throw new Error(`actual cost for ${id} is ${actualUsd}`);
  if (!readGuard(file).openIds.includes(id)) throw new Error(`${id} is not an open reservation (never made, or settled twice)`);
  appendFileSync(file, `${JSON.stringify({ kind: "settle", id, usd: round(actualUsd), detail, ts: new Date().toISOString() })}\n`);
  appendFileSync(ledger, `${JSON.stringify({ ts: new Date().toISOString(), run_id: id, ...detail, cost_usd: round(actualUsd) })}\n`);
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;

/** Input tokens of a request, estimated from its JSON at 3.5 characters a token plus 10% (cite-turn.ts's estimate). */
export const inputTokenEstimate = (params: unknown) => (JSON.stringify(params).length / 3.5) * 1.1;

export function worstCase(model: string, params: unknown, maxTokens: number, batch: boolean): number {
  return worstCaseUsd(model, inputTokenEstimate(params), maxTokens) * (batch ? BATCH_FACTOR : 1);
}

export function actualCost(model: string, usage: ApiUsage, batch: boolean): { usd: number; input_tokens: number; output_tokens: number } {
  const u = normalizeUsage(usage);
  return { usd: costUsd(model, u) * (batch ? BATCH_FACTOR : 1), input_tokens: u.input_tokens, output_tokens: u.output_tokens };
}
