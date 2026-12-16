/**
 * Prototype registry. A prototype registers here once and is then runnable with
 *   npm run agent -- --prototype <id> --split dev|test|holdout
 * and scored with `npm run score`. A, B and C add their entries in their own branches.
 */
import { BASELINE } from "../baseline/rules.js";
import { PROTO_A, PROTO_A_HAIKU } from "../prototypes/proto-a/agent.js";
import { PROTO_B, PROTO_B_DRAFTCHECK, PROTO_B_EARLYSTOP, PROTO_B_MOCK, PROTO_B_NOHINTS, PROTO_B_NOISE, PROTO_B_OWNERSHIP, PROTO_B_REFL, PROTO_B_REFL_NOISE } from "../prototypes/proto-b/agent.js";
import type { MessagesClient } from "../obs/model.js";
import { PROTO_C, PROTO_C_MOCK, PROTO_C_TRIAGE } from "../prototypes/proto-c.js";
import { scriptedClient } from "../prototypes/proto-c-mock.js";
import type { Prototype } from "./harness.js";

export const PROTOTYPES: Record<string, Prototype> = {
  [BASELINE.id]: BASELINE,
  [PROTO_A.id]: PROTO_A,
  [PROTO_A_HAIKU.id]: PROTO_A_HAIKU,
  [PROTO_B.id]: PROTO_B,
  [PROTO_B_NOHINTS.id]: PROTO_B_NOHINTS,
  [PROTO_B_MOCK.id]: PROTO_B_MOCK,
  [PROTO_B_REFL.id]: PROTO_B_REFL,
  [PROTO_B_NOISE.id]: PROTO_B_NOISE,
  [PROTO_B_REFL_NOISE.id]: PROTO_B_REFL_NOISE,
  [PROTO_B_DRAFTCHECK.id]: PROTO_B_DRAFTCHECK,
  [PROTO_B_OWNERSHIP.id]: PROTO_B_OWNERSHIP,
  [PROTO_B_EARLYSTOP.id]: PROTO_B_EARLYSTOP,
  [PROTO_C.id]: PROTO_C,
  [PROTO_C_TRIAGE.id]: PROTO_C_TRIAGE,
  [PROTO_C_MOCK.id]: PROTO_C_MOCK,
};

/** Prototypes whose model is a scripted stand-in (model id "mock-..."): the client that answers them, no network. */
export const MOCK_CLIENTS: Record<string, () => MessagesClient> = {
  [PROTO_C_MOCK.id]: scriptedClient,
};

export function registerPrototype(p: Prototype): void {
  if (PROTOTYPES[p.id]) throw new Error(`prototype ${p.id} already registered`);
  PROTOTYPES[p.id] = p;
}
