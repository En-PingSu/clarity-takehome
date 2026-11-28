/**
 * Shared helpers for the realism tests (docs/evaluation/realism.md).
 *
 * Every download, the Enron corpus, the noisy split and the realism run bundles live
 * OUTSIDE the repository, in the folder named by CLARITY_REALISM_DIR. The repo holds
 * only the scripts, the deal ids used, and the CUAD and EDGAR excerpts the tests need
 * (with their citations). No Enron text is ever written inside the repo.
 *
 * Downloaded files are untrusted data: these scripts parse them as text and never
 * execute anything from them.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { REPO_ROOT } from "../../src/world/load-node.js";

export const REALISM_ENV = "CLARITY_REALISM_DIR";

/** The realism data folder (outside the repo). */
export function realismDir(): string {
  const d = process.env[REALISM_ENV];
  if (!d) throw new Error(`${REALISM_ENV} is not set: realism data lives outside the repo (see docs/evaluation/realism.md)`);
  const abs = resolve(d);
  if (abs === REPO_ROOT || abs.startsWith(REPO_ROOT + sep)) throw new Error(`${REALISM_ENV} points inside the repo (${abs}); it must stay outside it`);
  mkdirSync(abs, { recursive: true });
  return abs;
}

export function sub(...parts: string[]): string {
  const p = join(realismDir(), ...parts);
  mkdirSync(p, { recursive: true });
  return p;
}

export const REALISM_REPO_DIR = join(REPO_ROOT, "eval/realism");

/** Small deterministic PRNG (mulberry32) so the noisy split regenerates byte for byte. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedOf(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

export const exists = existsSync;
