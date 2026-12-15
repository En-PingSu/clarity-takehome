/**
 * Shared pieces of the router round (docs/evaluation/router-round-prereg.md): the frozen router, the
 * round's spend guard and its shared-ledger reservation, the exact paired tests and the cold cost of a
 * whole-policy draw. No model call is made here.
 *
 * The guard is the retrieval round's per-call design (retrieval-round-lib.ts: ledger spend so far plus the
 * call's worst case, input at 2.4 characters per token plus 10%, cache writes at 1.25 times, output at
 * max_tokens) with graph round 3's additions (scripts/graph3/spend.ts): a ledger line that does not parse
 * stops the round, one invocation holds the round at a time, and a call that may have been billed
 * without a usable answer is written at its estimate (scripts/lib/unknown-spend.ts). The cap is the
 * author's US$24 for this round.
 *
 * The shared spend ledger (local D1 spend_ledger) is reached through node:sqlite on the local D1 file, as
 * the ownership ablation did, because wrangler's local proxy cannot listen in the worker sandbox.
 */
import { createHash, createHmac } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { worstCaseUsd } from "../../src/graph/round2.js";
import { openNodeDb } from "../../src/obs/node-db.js";
import { PRICES, costUsd, normalizeUsage, type ApiUsage } from "../../src/obs/pricing.js";
import { newReservationRef, reserveSpend, settleSpend, type Reservation } from "../../src/obs/spend-ledger.js";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { retryableRefusal } from "../../src/obs/model.js";
import { priceRecordingUnknown, sendRecordingUnknown } from "../lib/unknown-spend.js";
import { realismDir } from "./lib.js";
import { CHARS_PER_TOKEN, CapReached } from "./retrieval-round-lib.js";

export { CapReached };

// ---- the frozen router (2026-12-13, query-routing report section 6.2, chosen on the committed tune half) ----
export type Route = "C0" | "A1" | "A2";
/** Question kind -> arm. A kind not listed goes to the control. */
export const ROUTER: Readonly<Record<string, Route>> = Object.freeze({ rofr: "A2", assignment: "A2", change_of_control: "A1", cosale: "C0" });
export const routeOf = (kind: string): Route => ROUTER[kind] ?? "C0";
/** Synthetic plan checks the router sends to A2: the ROFR-family checks (T2, T4, T3). Every other check keeps BM25. */
export const SYNTHETIC_A2_CHECKS = ["rofr_watch", "rofr_deadline_record", "post_rofr_window"] as const;

// ---- spend --------------------------------------------------------------------------------------
export const ROUTER_MAX_CAP_USD = 24;
export function routerCapUsd(env = process.env.ROUTER_CAP_USD): number {
  if (env === undefined || env === "") return ROUTER_MAX_CAP_USD;
  const n = Number(env);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`ROUTER_CAP_USD must be a number above 0, got ${JSON.stringify(env)}`);
  if (n > ROUTER_MAX_CAP_USD) throw new Error(`ROUTER_CAP_USD ${n} is above the round's US$${ROUTER_MAX_CAP_USD} cap; it can only lower it`);
  return n;
}
export class RoundLedgerUnreadable extends Error {}
export const roundLedger = (dir = realismDir()) => join(dir, "ledger.jsonl");

/** The round's spend so far. Every line must parse and carry a finite, non-negative cost_usd: a malformed line never counts as zero. */
export function roundSpend(file = roundLedger()): number {
  if (!existsSync(file)) return 0;
  let total = 0;
  readFileSync(file, "utf8").split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    let cost: unknown;
    try { cost = (JSON.parse(l) as { cost_usd?: unknown }).cost_usd; } catch { throw new RoundLedgerUnreadable(`${file} line ${i + 1} is not JSON`); }
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) throw new RoundLedgerUnreadable(`${file} line ${i + 1}: cost_usd ${JSON.stringify(cost)} is not a finite amount of US dollars`);
    total += cost;
  });
  return total;
}

/** Worst case of one call: input at CHARS_PER_TOKEN characters per token plus 10%, times 1.25 when it may write a cache; output at max_tokens. */
export function worstCase(model: string, inputChars: number, maxTokens: number, cacheWrite: boolean): number {
  return worstCaseUsd(model, (inputChars / CHARS_PER_TOKEN) * 1.1 * (cacheWrite ? 1.25 : 1), maxTokens);
}

/** Throws CapReached when spend so far plus this call's worst case would pass the cap. Returns the worst case. */
export function guard(model: string, inputChars: number, maxTokens: number, cacheWrite: boolean, cap = routerCapUsd(), file = roundLedger()): number {
  const spent = roundSpend(file);
  const worst = worstCase(model, inputChars, maxTokens, cacheWrite);
  if (spent + worst > cap) throw new CapReached(`round spend $${spent.toFixed(4)} + this call's worst case $${worst.toFixed(4)} would pass the $${cap} cap`);
  return worst;
}

export function record(entry: { step: string; model: string; usage: ApiUsage; ms: number; [k: string]: unknown }, file = roundLedger()): number {
  const u = normalizeUsage(entry.usage);
  const cost = costUsd(entry.model, u);
  if (!Number.isFinite(cost) || cost < 0) throw new Error(`cost of a ${entry.model} call is ${cost}`);
  writeLine(file, { ts: new Date().toISOString(), ...entry, usage: u, cost_usd: Math.round(cost * 1e7) / 1e7 });
  return cost;
}
function writeLine(file: string, o: unknown) {
  const fd = openSync(file, "a");
  try { writeSync(fd, `${JSON.stringify(o)}\n`); } finally { closeSync(fd); }
}

/**
 * One guarded, recorded call: checks the guard, sends (SDK retries off), and records the cost. A call that
 * fails other than by the provider's pre-inference refusal, or whose usage cannot be priced, is written at
 * its worst case as unknown spend, so a resume does not reuse that headroom.
 */
export async function paidCall(client: Pick<Anthropic, "messages">, params: Anthropic.MessageCreateParamsNonStreaming, entry: { step: string; [k: string]: unknown }, inputChars: number, cacheWrite: boolean, cap = routerCapUsd()): Promise<{ msg: Anthropic.Message; usd: number; ms: number; worst: number }> {
  const worst = guard(params.model, inputChars, params.max_tokens, cacheWrite, cap);
  const ledger = roundLedger();
  const e = { ...entry, model: params.model };
  const t = performance.now();
  const msg = await sendRecordingUnknown(ledger, worst, e, () => client.messages.create(params) as Promise<Anthropic.Message>);
  const ms = performance.now() - t;
  const usd = priceRecordingUnknown(ledger, worst, e, () => record({ ...e, usage: msg.usage as ApiUsage, ms: Math.round(ms) }));
  return { msg, usd, ms, worst };
}

/**
 * A client whose messages.create retries only the provider's own pre-inference refusals (rate limit,
 * overloaded), which are not billed, up to 5 attempts with backoff. Build the SDK client with retries off,
 * so a billed call is never sent twice.
 */
export function refusalRetrying(client: Anthropic): Anthropic {
  // An optional signal is passed to the SDK; once it is aborted, a refusal is not retried.
  const create = async (p: Anthropic.MessageCreateParamsNonStreaming, o?: { signal?: AbortSignal }): Promise<Anthropic.Message> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await (o?.signal ? client.messages.create(p, { signal: o.signal }) : client.messages.create(p))) as Anthropic.Message;
      } catch (e) {
        if (attempt >= 5 || !retryableRefusal(e) || o?.signal?.aborted) throw e;
        await new Promise((r) => setTimeout(r, 2000 * 2 ** (attempt - 1)));
      }
    }
  };
  return { messages: { create } } as unknown as Anthropic;
}

/** Takes the round's lock ($CLARITY_REALISM_DIR/round.lock, created exclusively); throws when another invocation holds it. */
export function holdRound(dir = realismDir()): () => void {
  const p = join(dir, "round.lock");
  let fd: number;
  try { fd = openSync(p, "wx"); } catch { throw new Error(`${p} exists: another router-round invocation holds the round. If none is running, remove the file and start again.`); }
  writeSync(fd, `${process.pid}\n`);
  closeSync(fd);
  let held = true;
  const release = () => { if (!held) return; held = false; try { unlinkSync(p); } catch { /* gone */ } };
  process.once("exit", release);
  return release;
}

// ---- the shared spend ledger, through the local D1 file (the ownership ablation's reserveSharedLocal) ----
/**
 * The name of a local D1 database's file: workerd's idFromName for Miniflare's D1 object namespace
 * (key = SHA-256 of the namespace's unique key; id = HMAC-SHA-256(key, name) with its last 16 bytes
 * replaced by the first 16 of HMAC-SHA-256(key, its first 16)), where wrangler names a local database
 * by its binding's database_id.
 */
export function localD1Name(databaseId: string): string {
  const key = createHash("sha256").update("miniflare-D1DatabaseObject").digest();
  const id = createHmac("sha256", key).update(databaseId).digest();
  createHmac("sha256", key).update(id.subarray(0, 16)).digest().copy(id, 16, 0, 16);
  return id.toString("hex");
}
type TopConfig = { d1_databases?: unknown; vars?: unknown };
type D1Binding = { binding: string; database_id?: unknown; preview_database_id?: unknown };
/**
 * The top level of the checkout's wrangler.toml (its [env.*] blocks are not read here), parsed by Wrangler's own
 * config reader, so indentation, quoting and key order read the way `wrangler dev` reads them. Refuses a checkout
 * that also has a wrangler.json or wrangler.jsonc, which Wrangler's own commands could read instead.
 */
function topConfig(root: string): TopConfig {
  for (const other of ["wrangler.json", "wrangler.jsonc"]) if (existsSync(join(root, other))) throw new Error(`${join(root, other)} exists beside wrangler.toml, so which config Wrangler reads is ambiguous; the local D1 file is not chosen`);
  // Required here, not imported at the top, so the many scripts that use this module for other things do not load wrangler.
  const { experimental_readRawConfig } = createRequire(import.meta.url)("wrangler") as { experimental_readRawConfig(args: { config: string }): { rawConfig: TopConfig } };
  return experimental_readRawConfig({ config: join(root, "wrangler.toml") }).rawConfig;
}
/** The top-level D1 bindings. A d1_databases that is not a list of named bindings is refused. */
function topD1(config: TopConfig): D1Binding[] {
  const list = config.d1_databases ?? [];
  if (!Array.isArray(list) || list.some((b) => !b || typeof b !== "object" || typeof (b as D1Binding).binding !== "string")) throw new Error("wrangler.toml's top-level d1_databases is not a list of bindings, each with a binding name");
  return list as D1Binding[];
}
function dbIdOf(config: TopConfig): string {
  const db = topD1(config).filter((b) => b.binding === "DB");
  const raw = db.length === 1 ? db[0].database_id : undefined;
  const id = typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
  if (!id) throw new Error(`wrangler.toml has ${db.length} top-level DB bindings with a database_id; expected one`);
  // Wrangler names a local database by preview_database_id when one is set; refuse rather than guess which.
  if (db[0].preview_database_id !== undefined) throw new Error("wrangler.toml's DB binding has a preview_database_id; its local D1 file name is not checked for that");
  return id;
}
function d1FileOf(root: string, config: TopConfig): string {
  const id = dbIdOf(config);
  // Another binding naming the DB binding's id, as its database_id or its preview_database_id, could share its local file.
  const twins = topD1(config).filter((b) => b.binding !== "DB" && (b.database_id === id || b.preview_database_id === id));
  if (twins.length) throw new Error(`wrangler.toml's ${twins.map((b) => b.binding).join(", ")} binding has the DB binding's id ${id}; they would share one local D1 file`);
  const dir = join(root, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
  const file = join(dir, `${localD1Name(id)}.sqlite`);
  if (!existsSync(file)) throw new Error(`the DB binding's local D1 file ${file} does not exist; run npm run db:migrate`);
  return file;
}
function capOf(config: TopConfig): number {
  const vars = config.vars && typeof config.vars === "object" ? (config.vars as Record<string, unknown>) : {};
  const raw = vars.MONTHLY_SPEND_CAP_USD;
  // scripts/lib/spend-ledger.ts's scriptCapUsd, restated so this module does not import that one (which loads wrangler at its top).
  const cap = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : typeof raw === "number" ? raw : NaN;
  if (!Number.isFinite(cap) || cap <= 0) throw new Error(`the local ledger's cap (MONTHLY_SPEND_CAP_USD in wrangler.toml [vars]) is not a number above 0, got ${JSON.stringify(raw)}`);
  return cap;
}
/** The database_id of the top-level `DB` binding in wrangler.toml (not SANDBOX_DB, not an [env.*] one). */
export function dbBindingId(root = REPO_ROOT): string {
  return dbIdOf(topConfig(root));
}
/**
 * The local D1 file of this checkout's DB binding (the `clarity` database), chosen by name, not by count.
 * Refuses if another top-level D1 binding (SANDBOX_DB) names the same id, since the two could share one file.
 */
export function localD1File(root = REPO_ROOT): string {
  return d1FileOf(root, topConfig(root));
}
/** MONTHLY_SPEND_CAP_USD from wrangler.toml's top-level [vars] (the local Worker's cap on this ledger). */
export function localMonthlyCap(root = REPO_ROOT): number {
  return capOf(topConfig(root));
}
/**
 * Reserves `usd` in the local D1 spend_ledger (source "script") of the checkout at `root` under the ledger's
 * monthly cap, or under `capOverride` (a --monthly-cap-usd, which can only lower it); returns the file and
 * settle, or throws the refusal. The file and the cap come from one read of wrangler.toml.
 */
export async function reserveSharedLocal(label: string, usd: number, { root = REPO_ROOT, capOverride }: { root?: string; capOverride?: number } = {}): Promise<{ file: string; reservation: Reservation; settle(actualUsd: number): Promise<void> }> {
  const config = topConfig(root);
  const file = d1FileOf(root, config);
  const ledgerCap = capOf(config);
  if (capOverride !== undefined && capOverride > ledgerCap) throw new Error(`--monthly-cap-usd ${capOverride} is above the ledger's cap of $${ledgerCap}; an override can only lower it`);
  const cap = capOverride ?? ledgerCap;
  const db = openNodeDb(file);
  try {
    if (!db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spend_ledger'").get()) throw new Error(`${file} has no spend_ledger table; run npm run db:migrate`);
    const r = await reserveSpend(db, { source: "script", ref: newReservationRef(label), parts: { run: Math.max(0, Math.round(usd * 1e6) / 1e6) }, cap_usd: cap });
    if (!r.ok) throw new Error(r.reason === "cap" ? `this month's shared ledger total ($${r.spent_usd.toFixed(4)}) plus $${usd.toFixed(2)} would pass the $${cap} cap` : `spend reservation refused: ${r.detail}`);
    const reservation = r.reservation;
    return {
      file,
      reservation,
      async settle(actualUsd: number) {
        const again = openNodeDb(file);
        try { await settleSpend(again, reservation, "run", Math.round(actualUsd * 1e6) / 1e6); } finally { again.close(); }
      },
    };
  } finally {
    db.close();
  }
}

/**
 * For one paid invocation: hold the round, reserve the round's remaining headroom in the shared ledger, and
 * settle at what this invocation added to the round ledger when it ends (also on an error). `cap` is the
 * round's cap: the router round's by default; a later round that reuses this guard passes its own.
 */
export async function openRound(label: string, cap = routerCapUsd()): Promise<{ startSpend: number; finish(): Promise<number> }> {
  const release = holdRound();
  const startSpend = roundSpend();
  let shared: Awaited<ReturnType<typeof reserveSharedLocal>>;
  try { shared = await reserveSharedLocal(label, cap - startSpend); } catch (e) { release(); throw e; }
  return {
    startSpend,
    async finish() {
      const spent = roundSpend() - startSpend;
      try { await shared.settle(spent); } catch (e) { console.error(`shared ledger settlement failed; the reservation stays counted: ${(e as Error).message}`); }
      release();
      return spent;
    },
  };
}

// ---- cost -----------------------------------------------------------------------------------------
/**
 * A whole-policy (A1) draw's cost as if it paid its agreement's cache write itself. `agreementTokens` is the
 * question's agreement block (the largest cache write among its A1 draws); a draw that read the block from
 * a cache another draw wrote is re-priced at the write rate (1.25 times input) instead of the read rate.
 */
export function coldUsd(model: string, usd: number, cacheWrite: number, agreementTokens: number): number {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  const missing = Math.max(0, agreementTokens - cacheWrite);
  return usd + (missing * (p.input * 1.25 - p.cache_read)) / 1e6;
}

/**
 * Each question's A1 agreement block in tokens: the largest turn-1 cache write among its A1 draws (the draw
 * that wrote the block; the system prompt is usually read from a cache warmed by earlier calls). Only when
 * no draw wrote, the largest turn-1 cached prefix (write plus read).
 */
export function agreementBlocks(recs: { qid: string; route: string; first_turn: { cache_read: number; cache_write: number } | null }[]): Map<string, number> {
  const write = new Map<string, number>(), prefix = new Map<string, number>();
  for (const r of recs) {
    if (r.route !== "A1" || !r.first_turn) continue;
    write.set(r.qid, Math.max(write.get(r.qid) ?? 0, r.first_turn.cache_write));
    prefix.set(r.qid, Math.max(prefix.get(r.qid) ?? 0, r.first_turn.cache_write + r.first_turn.cache_read));
  }
  return new Map([...prefix.keys()].map((q) => [q, write.get(q)! > 0 ? write.get(q)! : prefix.get(q)!]));
}

// ---- statistics ---------------------------------------------------------------------------------
/**
 * The exact two-sided sign-flip (paired permutation) test on integer per-question differences. Under the
 * null each difference's sign is + or - with chance 1/2; the null distribution of the sum is enumerated
 * exactly. p = P(|S*| >= |S|). Returns the sum, the number of non-zero differences and p.
 */
export function signFlipExact(diffs: number[]): { sum: number; nonzero: number; p: number } {
  const ds = diffs.map((d) => { if (!Number.isInteger(d)) throw new Error(`sign-flip test needs integer differences, got ${d}`); return Math.abs(d); }).filter((d) => d > 0);
  const sum = diffs.reduce((a, d) => a + d, 0);
  const max = ds.reduce((a, d) => a + d, 0);
  let dist = new Float64Array(2 * max + 1);
  dist[max] = 1;
  for (const d of ds) {
    const next = new Float64Array(2 * max + 1);
    for (let i = 0; i < dist.length; i++) {
      if (!dist[i]) continue;
      next[i + d] += dist[i] / 2;
      next[i - d] += dist[i] / 2;
    }
    dist = next;
  }
  let p = 0;
  for (let i = 0; i < dist.length; i++) if (Math.abs(i - max) >= Math.abs(sum) - 1e-9) p += dist[i];
  return { sum, nonzero: ds.length, p: Math.min(1, p) };
}

/** The exact two-sided sign test on the signs of the per-question differences (ties dropped). */
export function signTest(diffs: number[]): { plus: number; minus: number; p: number } {
  const plus = diffs.filter((d) => d > 0).length, minus = diffs.filter((d) => d < 0).length;
  const n = plus + minus;
  if (!n) return { plus, minus, p: 1 };
  const k = Math.max(plus, minus);
  const logC = (m: number, j: number) => { let s = 0; for (let i = 1; i <= j; i++) s += Math.log(m - j + i) - Math.log(i); return s; };
  let tail = 0;
  for (let i = k; i <= n; i++) tail += Math.exp(logC(n, i) - n * Math.LN2);
  return { plus, minus, p: Math.min(1, 2 * tail) };
}

/** Holm's step-down adjustment of a family of p-values (same order as given). */
export function holm(ps: number[]): number[] {
  const idx = ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<number>(ps.length);
  let run = 0;
  idx.forEach(({ p, i }, r) => { run = Math.max(run, Math.min(1, (ps.length - r) * p)); out[i] = run; });
  return out;
}

// ---- population (router-round-prereg.md section 4, shrink order section 7) ------------------------
export type Scope = "full" | "no-disputed" | "coc" | "s2" | "s2-positives";
/** The stage-1 scopes, in the pre-registered shrink order. */
export const SCOPES: readonly Scope[] = ["full", "no-disputed", "coc"];
/** Amendment 1's stage 2, after a "coc" stage 1: the ROFR and assignment positives with, then without, their disputed rows. */
export const STAGE2_SCOPES: readonly Scope[] = ["s2", "s2-positives"];
/**
 * The measured questions for a scope, from the held-out key's rows: splits A and B only.
 * full: every graded positive, the change-of-control "none" questions and the disputed rows (162);
 * no-disputed: the same without the disputed rows (156); coc: every change-of-control question (72);
 * s2: the ROFR and assignment positives and disputed rows (90); s2-positives: those positives only (85).
 */
export function population(rows: { qid: string; half: string; kind: string; grade: string }[], scope: Scope): string[] {
  const measured = rows.filter((r) => r.half === "A" || r.half === "B");
  const keep = (r: (typeof measured)[number]) => {
    if (scope === "coc") return r.kind === "change_of_control";
    if (scope === "s2" || scope === "s2-positives") return r.kind !== "change_of_control" && (r.grade === "positive" || (scope === "s2" && r.grade === "scope_disputed"));
    if (r.grade === "positive") return true;
    if (r.grade === "none") return r.kind === "change_of_control";
    return scope === "full" && r.grade === "scope_disputed";
  };
  return measured.filter(keep).map((r) => r.qid);
}
