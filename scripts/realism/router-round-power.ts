/**
 * The router round's power, for the tests it pre-registers (docs/evaluation/router-round-prereg.md): the
 * exact sign-flip test (primary) and the exact sign test, on terms complete paired by question over 3 draws
 * per arm, two-sided p < 0.05. The model is the held-out build's (scripts/realism/heldout/power.ts): C0's
 * per-draw complete rate is drawn from the committed set's three saved C0 draws; the router fixes some
 * questions (rate 0.97), breaks 5% (rate 0.03) and leaves the rest. No model call, and nothing from the
 * held-out set's answers. power.ts's sign-flip column uses a normal approximation; this script runs the
 * exact test the round uses.
 *
 *   npx tsx scripts/realism/router-round-power.ts      # writes eval/realism/router-round/power.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/world/load-node.js";
import { rng, seedOf } from "./lib.js";
import { HARM, c0Rates, gainFor } from "./heldout/power.js";
import { signFlipExact, signTest } from "./router-round-lib.js";

const DRAWS = 3, ALPHA = 0.05, SIMS = 2000;
const binom = (n: number, p: number, r: () => number) => { let k = 0; for (let i = 0; i < n; i++) if (r() < p) k++; return k; };

/** Share of simulated rounds in which the router wins (ahead, two-sided p < ALPHA) under each test. */
export function simulate(pool: number[], n: number, delta: number, seed: string): { signflip: number; sign: number } | null {
  const g = gainFor(pool, delta);
  if (!Number.isFinite(g)) return null;
  const r = rng(seedOf(seed));
  let sf = 0, st = 0;
  for (let s = 0; s < SIMS; s++) {
    const d: number[] = [];
    for (let q = 0; q < n; q++) {
      const p0 = pool[Math.floor(r() * pool.length)];
      const u = r();
      const p1 = u < g ? 0.97 : u < g + HARM ? 0.03 : p0;
      d.push(binom(DRAWS, p1, r) - binom(DRAWS, p0, r));
    }
    const f = signFlipExact(d), t = signTest(d);
    if (f.sum > 0 && f.p < ALPHA) sf++;
    if (t.plus > t.minus && t.p < ALPHA) st++;
  }
  return { signflip: sf / SIMS, sign: st / SIMS };
}

function main() {
  const rates = c0Rates();
  const cases = [
    { name: "all graded positives (136), primary", pool: rates.all, n: 136 },
    { name: "change of control (51)", pool: rates.change_of_control, n: 51 },
    { name: "assignment (67)", pool: rates.assignment, n: 67 },
    { name: "ROFR (18)", pool: rates.rofr, n: 18 },
  ];
  const deltas = [0, 0.05, 0.1, 0.15, 0.2, 0.25];
  const out: Record<string, Record<string, { signflip: number; sign: number } | null>> = {};
  for (const c of cases) {
    out[c.name] = {};
    for (const d of deltas) out[c.name][`+${Math.round(d * 100)}pp`] = simulate(c.pool, c.n, d, `router-power:${c.name}:${d}`);
    console.log(c.name, JSON.stringify(out[c.name]));
  }
  const file = join(REPO_ROOT, "eval/realism/router-round/power.json");
  mkdirSync(join(REPO_ROOT, "eval/realism/router-round"), { recursive: true });
  writeFileSync(file, `${JSON.stringify({
    schema: "clarity-router-round-power/v1",
    note: "Power of the router round's tests (exact sign-flip, primary; exact sign test, secondary) on terms complete, paired by question, 3 draws per arm, two-sided p < 0.05, by simulation from the committed set's three saved C0 draws (eval/realism/rubric-rescore.json ma-C0-d1..d3), with the held-out build's model (router fixes some questions, breaks 5%). Effect = the router's mean per-draw complete rate minus C0's, in percentage points; +0pp is the false-win rate. null = the effect cannot be reached from that pool. No held-out answer is used.",
    method: { draws: DRAWS, alpha: ALPHA, sims: SIMS, harm: HARM, pools: Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, v.length])) },
    power: out,
  }, null, 1)}\n`);
  console.log(`wrote ${file}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
