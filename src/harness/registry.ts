/**
 * Prototype registry. A prototype registers here once and is then runnable with
 *   npm run agent -- --prototype <id> --split dev|test|holdout
 * and scored with `npm run score`. A, B and C add their entries in their own branches.
 */
import { BASELINE } from "../baseline/rules.js";
import { PROTO_B, PROTO_B_MOCK } from "../prototypes/proto-b/agent.js";
import type { Prototype } from "./harness.js";

export const PROTOTYPES: Record<string, Prototype> = {
  [BASELINE.id]: BASELINE,
  [PROTO_B.id]: PROTO_B,
  [PROTO_B_MOCK.id]: PROTO_B_MOCK,
};

export function registerPrototype(p: Prototype): void {
  if (PROTOTYPES[p.id]) throw new Error(`prototype ${p.id} already registered`);
  PROTOTYPES[p.id] = p;
}
