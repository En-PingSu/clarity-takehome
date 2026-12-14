/**
 * How many graded questions the router round needs: the power of its planned test (terms complete, paired by
 * question, a two-sided exact sign test at p < 0.05 over 3 draws per arm), by simulation. No model call, and
 * nothing from the held-out set's answers: the only data are the committed set's three saved C0 draws
 * (eval/realism/rubric-rescore.json, the miss analysis's ma-C0-d1..d3), which give how often each question's
 * answer is terms-complete under C0.
 *
 *   npx tsx scripts/realism/heldout/power.ts            # writes eval/realism/heldout/power.json and prints the table
 *
 * Model, per simulated question:
 * - C0's per-draw chance of a complete answer, p0, is drawn from the committed questions' observed C0 rate
 *   (k of 3 draws), kept inside [0.03, 0.97] so that "always" and "never" are not certain.
 * - The router either fixes the question (p1 = 0.97, chance g), breaks it (p1 = 0.03, chance HARM = 5%), or
 *   leaves it (p1 = p0). g is set so the router's mean per-draw rate is `delta` above C0's.
 * - Each arm makes 3 draws; a question counts for the router when its 3 draws are complete more often than
 *   C0's, against it when less often, and ties drop out. The sign test is exact and two-sided; a "win" needs
 *   p < 0.05 with more questions for the router.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../src/world/load-node.js";
import { rng, seedOf } from "../lib.js";
import { HELDOUT_REPO_DIR } from "./lib.js";

export const DRAWS = 3;
export const HARM = 0.05;
export const ALPHA = 0.05;
const CLIP = (p: number) => Math.min(0.97, Math.max(0.03, p));

/** log of n choose k. */
function logChoose(n: number, k: number): number {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

/** Exact two-sided sign-test p-value for `wins` of `n` discordant pairs. */
export function signTestP(wins: number, n: number): number {
  if (n === 0) return 1;
  const k = Math.max(wins, n - wins);
  let tail = 0;
  for (let i = k; i <= n; i++) tail += Math.exp(logChoose(n, i) - n * Math.LN2);
  return Math.min(1, 2 * tail);
}

/** The smallest net margin (wins and losses) that reaches p < alpha with no losses, and with two losses. */
export function minimumWins(alpha = ALPHA): { clean: number; with_two_losses: number } {
  let clean = 1;
  while (signTestP(clean, clean) >= alpha) clean++;
  let w = 1;
  while (signTestP(w, w + 2) >= alpha) w++;
  return { clean, with_two_losses: w };
}

const binom = (n: number, p: number, r: () => number) => { let k = 0; for (let i = 0; i < n; i++) if (r() < p) k++; return k; };

/** The fix chance g that makes the router's mean rate `delta` above C0's, for this pool of C0 rates. */
export function gainFor(pool: number[], delta: number, harm = HARM): number {
  const mean = (g: number) => pool.reduce((s, p) => s + (g * 0.97 + harm * 0.03 + (1 - g - harm) * p) - p, 0) / pool.length;
  let lo = 0, hi = 1 - harm;
  if (mean(hi) < delta) return Number.NaN;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (mean(m) < delta) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/** Standard normal upper tail. */
function normalUpper(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? p : 1 - p;
}

/**
 * Two tests of the same paired data: "sign" (the planned test: each question's sign of router minus C0
 * complete draws, ties dropped, exact two-sided sign test) and "signflip" (a sign-flip permutation test on
 * the per-question differences, -draws..+draws, in its normal approximation: z = sum d / sqrt(sum d^2)).
 */
export type Test = "sign" | "signflip";

export function power(pool: number[], n: number, delta: number, sims: number, seed: string, test: Test = "sign", draws = DRAWS): number {
  const g = gainFor(pool, delta);
  if (!Number.isFinite(g)) return Number.NaN;
  const r = rng(seedOf(seed));
  let wins = 0;
  for (let s = 0; s < sims; s++) {
    let plus = 0, minus = 0, sum = 0, sq = 0;
    for (let q = 0; q < n; q++) {
      const p0 = pool[Math.floor(r() * pool.length)];
      const u = r();
      const p1 = u < g ? 0.97 : u < g + HARM ? 0.03 : p0;
      const d = binom(draws, p1, r) - binom(draws, p0, r);
      if (d > 0) plus++; else if (d < 0) minus++;
      sum += d; sq += d * d;
    }
    if (test === "sign" ? plus > minus && signTestP(plus, plus + minus) < ALPHA : sq > 0 && sum > 0 && 2 * normalUpper(sum / Math.sqrt(sq)) < ALPHA) wins++;
  }
  return wins / sims;
}

type PerQuestion = { qid: string; prose?: { stated: number; of: number } };

/** C0's per-draw complete rate for each committed graded question, by kind, from the three saved C0 draws. */
export function c0Rates(file = join(REPO_ROOT, "eval/realism/rubric-rescore.json")): Record<string, number[]> {
  const draws = (JSON.parse(readFileSync(file, "utf8")) as { draws: Record<string, { per_question: PerQuestion[] }> }).draws;
  const runs = ["ma-C0-d1", "ma-C0-d2", "ma-C0-d3"].map((k) => new Map(draws[k].per_question.filter((q) => q.prose).map((q) => [q.qid, q.prose!.stated === q.prose!.of])));
  const out: Record<string, number[]> = { all: [] };
  for (const qid of runs[0].keys()) {
    const k = runs.filter((m) => m.get(qid)).length;
    const kind = qid.split("-").slice(1).join("-");
    (out[kind] ??= []).push(CLIP(k / DRAWS));
    out.all.push(CLIP(k / DRAWS));
  }
  return out;
}

export const SIZES = [9, 15, 20, 30, 40, 50, 60, 70, 80, 100, 120, 150];
export const DELTAS = [0.1, 0.15, 0.2, 0.25, 0.3];
export const SIMS = 4000;

function main() {
  const rates = c0Rates();
  const pools = { change_of_control: rates.change_of_control, all: rates.all };
  const variants: { name: string; pool: number[]; test: Test; draws: number }[] = [
    { name: "change_of_control: sign test, 3 draws (planned)", pool: pools.change_of_control, test: "sign", draws: 3 },
    { name: "all kinds: sign test, 3 draws (planned)", pool: pools.all, test: "sign", draws: 3 },
    { name: "change_of_control: sign-flip test, 3 draws", pool: pools.change_of_control, test: "signflip", draws: 3 },
    { name: "change_of_control: sign test, 5 draws", pool: pools.change_of_control, test: "sign", draws: 5 },
  ];
  const table: Record<string, Record<string, Record<string, number | null>>> = {};
  const needed: Record<string, Record<string, number | null>> = {};
  for (const v of variants) {
    table[v.name] = {};
    needed[v.name] = {};
    for (const delta of DELTAS) {
      const row: Record<string, number | null> = {};
      for (const n of SIZES) {
        const p = power(v.pool, n, delta, SIMS, `heldout-power:${v.name}:${delta}:${n}`, v.test, v.draws);
        row[n] = Number.isFinite(p) ? Math.round(p * 1000) / 1000 : null;
      }
      table[v.name][`+${Math.round(delta * 100)}pp`] = row;
      needed[v.name][`+${Math.round(delta * 100)}pp`] = SIZES.find((n) => (row[n] ?? 0) >= 0.8) ?? null;
    }
  }
  const out = {
    schema: "clarity-realism-heldout-power/v1",
    note: "Power of the router round's planned test (terms complete, paired by question, 3 draws per arm, exact two-sided sign test, p < 0.05), by simulation from the committed set's three saved C0 draws, with two alternatives (a sign-flip test on the per-question differences; 5 draws). Effect = the router's mean per-draw terms-complete rate minus C0's, in percentage points; harm = 5% of questions broken; null = the effect cannot be reached from this pool. No held-out answer is used.",
    method: { draws: DRAWS, harm: HARM, alpha: ALPHA, sims: SIMS, clip: [0.03, 0.97], source: "eval/realism/rubric-rescore.json ma-C0-d1..d3" },
    c0_pool: Object.fromEntries(Object.entries(pools).map(([k, v]) => [k, { questions: v.length, mean_rate: Math.round((v.reduce((s, p) => s + p, 0) / v.length) * 1000) / 1000 }])),
    minimum_wins: minimumWins(),
    null_check: {
      note: "Share of simulated rounds the router 'wins' (p < 0.05, router ahead) when its net effect is zero (the 5% harm offset by fixes); a calibrated two-sided test at 0.05 gives at most 0.025 here.",
      change_of_control: Object.fromEntries([20, 50, 80].map((n) => [n, { sign: power(pools.change_of_control, n, 0, SIMS, `heldout-null:${n}`, "sign"), signflip: power(pools.change_of_control, n, 0, SIMS, `heldout-null:${n}`, "signflip") }])),
    },
    power: table,
    smallest_n_for_80_percent: needed,
  };
  writeFileSync(join(HELDOUT_REPO_DIR, "power.json"), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify({ c0_pool: out.c0_pool, minimum_wins: out.minimum_wins, smallest_n_for_80_percent: needed }, null, 1));
  for (const [name, rows] of Object.entries(table)) {
    console.log(`\n${name}`);
    console.log(`delta  ${SIZES.map((n) => String(n).padStart(5)).join("")}`);
    for (const [d, row] of Object.entries(rows)) console.log(`${d.padEnd(6)} ${SIZES.map((n) => (row[n] === null ? "  n/a" : row[n]!.toFixed(2).padStart(5))).join("")}`);
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
