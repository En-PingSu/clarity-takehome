/**
 * Per-deal memory for prototypes that use it (B). Facts are typed and carry their
 * provenance. The harness creates a fresh store for every run, so memory resets per
 * run, per repeat and per configuration (repeats stay independent and pass^k honest);
 * the snapshot hash of the starting memory goes into the run header and the scorecard.
 *
 * A fact sourced from untrusted text (a counterparty's or unknown sender's email) is
 * stored as unverified even if the agent asks otherwise: memory cannot be poisoned
 * into treating an email's claim ("the issuer waived") as established.
 */
import { canonicalJson, sha256Hex } from "../obs/canonical.js";
import { RESOLVING_TRUST, trustOf, type Trust } from "../findings/evidence.js";
import type { World } from "../world/world.js";

export interface MemoryFact {
  entity: string;
  /** Optional fact type (B: deadline, document_status, waiver, request, term, contact, other). */
  fact_type?: string;
  key: string;
  value: string;
  source_id: string;
  trust: Trust;
  as_of: string;
  verified: boolean;
}

export class MemoryStore {
  private readonly items: MemoryFact[];
  constructor(readonly namespace: string, seed: MemoryFact[] = []) {
    this.items = seed.map((f) => ({ ...f }));
  }

  facts(entity: string): MemoryFact[] {
    return this.items.filter((f) => f.entity === entity);
  }

  all(): MemoryFact[] {
    return [...this.items];
  }

  remember(world: World, f: Omit<MemoryFact, "trust" | "verified"> & { verified?: boolean }): MemoryFact {
    const trust = trustOf(world, f.source_id);
    const fact: MemoryFact = { ...f, trust, verified: Boolean(f.verified) && RESOLVING_TRUST.includes(trust) };
    const i = this.items.findIndex((x) => x.entity === f.entity && x.key === f.key);
    if (i >= 0) this.items[i] = fact;
    else this.items.push(fact);
    return fact;
  }

  async snapshotHash(): Promise<string> {
    const sorted = [...this.items].sort((a, b) => `${a.entity}|${a.key}`.localeCompare(`${b.entity}|${b.key}`));
    return sha256Hex(canonicalJson(sorted));
  }
}
