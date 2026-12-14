/**
 * The held-out re-grade under key v3 (docs/evaluation/heldout-keyfix-prereg.md): the readers' v3 prompt
 * (section 5's "stated" standard), the per-call reservation guard (section 8), the shared spend ledger's
 * per-call reservation, request digests and duplicate-safe maps (section 9.1), quote provenance and the
 * binding of adjudication decisions to their splits (sections 6.5 and 9.2).
 *
 * Key v2's rescore (rescore-lib.ts and its scripts) is unchanged, so its results still replay.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { openNodeDb } from "../../../src/obs/node-db.js";
import { errorTypeOf, refusedBeforeInference } from "../../../src/obs/model.js";
import { costUsd, normalizeUsage, type ApiUsage, type NormalizedUsage } from "../../../src/obs/pricing.js";
import { reserveSpend, settleSpend, type Reservation } from "../../../src/obs/spend-ledger.js";
import { realismDir } from "../lib.js";
import { CapReached, localD1File, localMonthlyCap, worstCase } from "../router-round-lib.js";
import type { Cells } from "./rescore-lib.js";

export { CapReached };
export const KEYFIX_VERSION = "heldout-keyfix-v1";
export const KEYFIX_OUT = join(REPO_ROOT, "eval/realism/heldout-keyfix");
/** Stage guards (prereg section 8): stage 1 is the fixtures and change of control; stage 2 the ROFR and assignment positives. */
export const STAGE_GUARD_USD: Record<1 | 2, number> = { 1: 12, 2: 25 };
export type Stage = 1 | 2;

// ---- small helpers ---------------------------------------------------------------------------------

export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/** A Map that refuses a repeated key (prereg 9.1: duplicate ids fail in every map). */
export function uniqueMap<K, V>(entries: Iterable<[K, V]>, what: string): Map<K, V> {
  const m = new Map<K, V>();
  for (const [k, v] of entries) {
    if (m.has(k)) throw new Error(`${what}: ${String(k)} appears twice`);
    m.set(k, v);
  }
  return m;
}

/** The sha256 of a request's content: model, max_tokens, system, tools, tool_choice and messages, in that order. */
export function requestDigest(p: Pick<Anthropic.MessageCreateParamsNonStreaming, "model" | "max_tokens" | "system" | "tools" | "tool_choice" | "messages">): string {
  return sha256(JSON.stringify([p.model, p.max_tokens, p.system ?? null, p.tools ?? null, p.tool_choice ?? null, p.messages]));
}

// ---- quote provenance (prereg 6.5) -----------------------------------------------------------------

export const MAX_QUOTE_WORDS = 15;
const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
/**
 * Whether a reader's quote is the summary's own words: verbatim and contiguous after whitespace (and curly
 * quote marks) are normalized, and at most 15 words. Surrounding quote marks and a trailing ellipsis or
 * full stop are not counted against it. An empty quote passes only for `absent`.
 */
export function quoteCheck(quote: string, summary: string, verdict: string): { ok: boolean; why: string | null } {
  const q = norm(quote).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").replace(/(\.\.\.|…|\.)$/, "").trim();
  if (verdict === "absent") return q ? { ok: false, why: "a quote for absent" } : { ok: true, why: null };
  if (!q) return { ok: false, why: "no quote" };
  if (q.split(" ").length > MAX_QUOTE_WORDS) return { ok: false, why: `over ${MAX_QUOTE_WORDS} words` };
  if (!norm(summary).includes(q)) return { ok: false, why: "not verbatim and contiguous in the summary" };
  return { ok: true, why: null };
}

// ---- splits and decisions (prereg 6.5, 9.2) --------------------------------------------------------

export type SplitCell = { verdict: string; quote: string };
/** The hash a decision is bound to: the question, label, fact, the summary text, and both readers' cells. */
export function splitHash(s: { qid: string; label: string; fact: string; summary: string; a: SplitCell; b: SplitCell }): string {
  return sha256(JSON.stringify([s.qid, s.label, s.fact, s.summary, s.a.verdict, s.a.quote, s.b.verdict, s.b.quote]));
}

/** Every split between two readers' cells on one question: one says stated and the other does not. */
export function splitsOf(qid: string, labels: string[], facts: string[], a: Cells, b: Cells): { qid: string; label: string; fact: string; a: SplitCell; b: SplitCell }[] {
  const out: { qid: string; label: string; fact: string; a: SplitCell; b: SplitCell }[] = [];
  for (const label of labels) for (const fact of facts) {
    const ca = a[label]?.[fact], cb = b[label]?.[fact];
    if (!ca || !cb) throw new Error(`${qid} ${label}/${fact}: a reader's verdict is missing`);
    if ((ca.verdict === "stated") !== (cb.verdict === "stated")) out.push({ qid, label, fact, a: ca, b: cb });
  }
  return out;
}

// ---- the round ledger: a reservation before every call (prereg 8) ----------------------------------

export class RoundLedgerError extends Error {}
export const ledgerPath = (dir = realismDir()) => join(dir, "ledger.jsonl");

type InitLine = { kind: "init"; at: string; version: string };
type ReserveLine = { kind: "reserve"; ref: string; at: string; step: string; model: string; stage: Stage; guard_usd: number; worst_usd: number; [k: string]: unknown };
type SettleLine = { kind: "settle"; ref: string; at: string; cost_usd: number; [k: string]: unknown };
export type LedgerLine = InitLine | ReserveLine | SettleLine;

/** Creates the round ledger; refuses if it exists (prereg 8: created only by an explicit --init). */
export function initLedger(file = ledgerPath()): void {
  const fd = openSync(file, "wx");
  try { writeSync(fd, `${JSON.stringify({ kind: "init", at: new Date().toISOString(), version: KEYFIX_VERSION })}\n`); } finally { closeSync(fd); }
}

const money = (v: unknown, where: string) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new RoundLedgerError(`${where}: ${JSON.stringify(v)} is not a finite, non-negative amount of US dollars`);
  return v;
};

/**
 * Reads the round ledger and returns its spend: each reservation at its settled cost, or at its worst
 * case while it is open. Refuses a missing ledger, a first line that is not the init line, an unparseable
 * line, a repeated reservation, a settle line without its reservation, and a second settle line.
 */
export function readLedger(file = ledgerPath()): { spend: number; open: string[]; settled: number; lines: LedgerLine[] } {
  if (!existsSync(file)) throw new RoundLedgerError(`${file} does not exist: initialize the round ledger with --init first (a missing ledger is never read as zero spend)`);
  const lines: LedgerLine[] = [];
  readFileSync(file, "utf8").split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    try { lines.push(JSON.parse(l) as LedgerLine); } catch { throw new RoundLedgerError(`${file} line ${i + 1} is not JSON`); }
  });
  if (lines[0]?.kind !== "init") throw new RoundLedgerError(`${file}: the first line is not the init line`);
  const reserves = new Map<string, ReserveLine>(), settles = new Map<string, SettleLine>();
  lines.slice(1).forEach((x, i) => {
    const where = `${file} line ${i + 2}`;
    if (x.kind === "reserve") {
      if (!x.ref || reserves.has(x.ref)) throw new RoundLedgerError(`${where}: reservation ${x.ref} repeats`);
      money(x.worst_usd, where);
      reserves.set(x.ref, x);
    } else if (x.kind === "settle") {
      if (!reserves.has(x.ref)) throw new RoundLedgerError(`${where}: settle line for ${x.ref}, which has no reservation before it`);
      if (settles.has(x.ref)) throw new RoundLedgerError(`${where}: ${x.ref} is settled twice`);
      money(x.cost_usd, where);
      settles.set(x.ref, x);
    } else throw new RoundLedgerError(`${where}: unknown line kind ${JSON.stringify((x as { kind?: unknown }).kind)}`);
  });
  let spend = 0;
  for (const [ref, r] of reserves) spend += settles.has(ref) ? settles.get(ref)!.cost_usd : r.worst_usd;
  return { spend, open: [...reserves.keys()].filter((r) => !settles.has(r)), settled: settles.size, lines };
}

const append = (file: string, o: unknown) => appendFileSync(file, `${JSON.stringify(o)}\n`);

/** Runs fn holding the round ledger's lock (an exclusively created lock file); waits up to 120 s for it. */
export async function withLedgerLock<T>(fn: () => Promise<T> | T, file = ledgerPath()): Promise<T> {
  const lock = `${file}.lock`;
  const until = Date.now() + 120_000;
  let fd: number | null = null;
  while (fd === null) {
    try { fd = openSync(lock, "wx"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() > until) throw new RoundLedgerError(`${lock} has been held for 120 s: if no reader is running, remove it and start again`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    writeSync(fd, `${process.pid}\n`);
    return await fn();
  } finally {
    closeSync(fd);
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}

// ---- the shared spend ledger (the DB binding's local D1 file) --------------------------------------

export type SharedLedger = { reserve(ref: string, usd: number): Promise<Reservation>; settle(r: Reservation, usd: number): Promise<void> };
const micro = (usd: number) => Math.round(usd * 1e6) / 1e6;

/** Per-call reservations in the local D1 spend_ledger of wrangler.toml's DB binding, under the local Worker's cap (MONTHLY_SPEND_CAP_USD). */
export function sharedLocalLedger(file = localD1File()): SharedLedger {
  const open = () => {
    const db = openNodeDb(file);
    if (!db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'").get()) { db.close(); throw new Error(`${file} has no spend_ledger table`); }
    return db;
  };
  return {
    async reserve(ref, usd) {
      const cap = localMonthlyCap();
      const db = open();
      try {
        const r = await reserveSpend(db, { source: "script", ref, parts: { call: micro(usd) }, cap_usd: cap, note: KEYFIX_VERSION });
        if (!r.ok) throw new CapReached(r.reason === "cap" ? `the shared ledger's month total $${r.spent_usd.toFixed(4)} plus this call's $${usd.toFixed(4)} would pass its $${cap} cap` : `shared ledger refused ${ref}: ${r.detail}`);
        return r.reservation;
      } finally { db.close(); }
    },
    async settle(r, usd) {
      const db = open();
      try { await settleSpend(db, r, "call", micro(usd)); } finally { db.close(); }
    },
  };
}

// ---- one guarded call ------------------------------------------------------------------------------

export type CallResult = { msg: Anthropic.Message; usd: number; ms: number; ref: string; usage: NormalizedUsage };

/**
 * One paid call (prereg section 8): under the ledger lock, the round's spend plus this call's worst case
 * must stay within the stage's guard; a reserve line is written and the same amount reserved in the shared
 * ledger (a refusal there releases the round's line at zero and stops). Then the call is sent (the client
 * retries only unbilled refusals) and both reservations are settled at the priced usage. A call that may
 * have been billed without a usable answer is settled at its worst case in both ledgers.
 */
export async function paidCallKeyfix(
  client: Pick<Anthropic, "messages">,
  params: Anthropic.MessageCreateParamsNonStreaming,
  entry: { step: string; stage: Stage; [k: string]: unknown },
  inputChars: number,
  opts: { ledger?: string; shared?: SharedLedger } = {},
): Promise<CallResult> {
  const file = opts.ledger ?? ledgerPath();
  const shared = opts.shared ?? sharedLocalLedger();
  const guardUsd = STAGE_GUARD_USD[entry.stage];
  if (guardUsd === undefined) throw new Error(`unknown stage ${String(entry.stage)}`);
  const worst = worstCase(params.model, inputChars, params.max_tokens, true);
  const ref = `heldout-keyfix-${entry.step}-${randomUUID()}`;
  const reservation = await withLedgerLock(async () => {
    const { spend } = readLedger(file);
    if (spend + worst > guardUsd) throw new CapReached(`round spend $${spend.toFixed(4)} + this call's worst case $${worst.toFixed(4)} would pass the stage ${entry.stage} guard of $${guardUsd}`);
    append(file, { kind: "reserve", ref, at: new Date().toISOString(), ...entry, model: params.model, guard_usd: guardUsd, worst_usd: micro(worst), request_sha256: requestDigest(params) });
    try {
      return await shared.reserve(ref, worst);
    } catch (e) {
      append(file, { kind: "settle", ref, at: new Date().toISOString(), cost_usd: 0, released: true, error: (e as Error).message });
      throw e;
    }
  }, file);
  const settle = (usd: number, extra: Record<string, unknown>) => withLedgerLock(async () => {
    append(file, { kind: "settle", ref, at: new Date().toISOString(), cost_usd: micro(usd), ...extra });
    await shared.settle(reservation, usd);
  }, file);
  const t = performance.now();
  let msg: Anthropic.Message;
  try {
    msg = (await client.messages.create(params)) as Anthropic.Message;
  } catch (e) {
    const unbilled = refusedBeforeInference(e);
    await settle(unbilled ? 0 : worst, unbilled ? { released: true, error_type: errorTypeOf(e) } : { unknown: true, error_type: errorTypeOf(e) });
    throw e;
  }
  const ms = performance.now() - t;
  let usage: NormalizedUsage, usd: number;
  try {
    usage = normalizeUsage(msg.usage as ApiUsage);
    usd = costUsd(params.model, usage);
  } catch (e) {
    await settle(worst, { unknown: true, usage_unreadable: true, error: (e as Error).message });
    throw e;
  }
  await settle(usd, { usage, response_id: msg.id, response_model: msg.model, ms: Math.round(ms) });
  return { msg, usd, ms, ref, usage };
}
