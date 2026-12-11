/**
 * Graph experiment, round 3: the entity stress set (docs/evaluation/graph-round3-prereg.md).
 * Deterministic from the seed. Labels come from the structured truth built here (who holds
 * what, when), never from the rendered text; the rendered text is what every retriever and
 * the model read.
 *
 *   R3_DIR=/path/outside/repo npx tsx scripts/graph3/fixture.ts     # writes $R3_DIR/fixture.json
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadWorldData } from "../../src/world/load-node.js";

export const SEED = 20261210;
export const AS_OF = "2026-11-30";

export type Kind = "C1" | "C2" | "C3" | "C4" | "R1" | "R2" | "R3" | "D1" | "D2" | "D3" | "D4" | "D5" | "D6" | "D7" | "N";
export const KINDS: Kind[] = ["C1", "C2", "C3", "C4", "R1", "R2", "R3", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "N"];
export type StatementType = "wholly" | "holding" | "control" | "minority" | "divested" | "pending";
export type Pool = "dev" | "test";

/** One fact of the structured truth: `owner` holds `owned`. */
export interface Holding { owner: string; owned: string; type: StatementType; pct: number | null; date?: string; date0?: string; buyer_of?: string }
export interface Org { org_id: string; name: string; entity_type: string; jurisdiction: string; lines: string[] }
export interface ListEntry { rp_id: string; name: string; listed: string; removed: string | null }
export interface Case {
  case_id: string; kind: Kind; split: "dev" | "test"; truth: "issue" | "clean"; rule: "6.2" | "3.1" | null;
  deal_id: string; issuer_id: string; party_id: string; buyer_org: string;
  deal_text: string; party_text: string;
  /** Groups of source ids: the chain is complete when every group has at least one member in the context. */
  gold_groups: string[][];
  /** Decoys: groups that show why the case is clean. */
  clearing_groups: string[][];
  note: string;
}
export interface Fixture {
  schema: "clarity-graph-r3-fixture/v1"; seed: number; as_of: string;
  orgs: Org[]; list: ListEntry[]; rule: { doc_id: string; section: string; heading: string; text: string };
  cases: Case[]; truth: Holding[];
}

export const RULE_TEXT = "The firm will not act on a Transfer to a Restricted Party, or to any entity in which one or more Restricted Parties hold, directly or indirectly, 50 percent or more of the equity, individually or in the aggregate. An entity that is 50 percent or more held by Restricted Parties is itself treated as a Restricted Party.";

/** mulberry32 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COMPETITORS: Record<string, { name: string; group: string }> = {
  "ISS-01": { name: "Cindervale Analytics, Inc.", group: "Larkspire Holdings plc" },
  "ISS-05": { name: "Ostrander Metals Corp.", group: "Quillon Basin Group, Inc." },
  "ISS-09": { name: "Tessaline Orbital, Inc.", group: "Merrowfane Capital SE" },
};
const NAMING = Object.keys(COMPETITORS);

const SYL_A = ["Brenn", "Calv", "Dunm", "Fen", "Garr", "Hol", "Ist", "Jor", "Kest", "Lor", "Marr", "Nev", "Orr", "Pell", "Quar", "Rav", "Sel", "Tarr", "Ulv", "Varr", "Wend", "Yarr", "Zell", "Ash", "Bram", "Cor", "Dals", "Elm", "Fal", "Grev"];
const SYL_B = ["ow", "essa", "arra", "ick", "ent", "ine", "ory", "ith", "eld", "avon", "ane", "oak", "ury", "eth", "olm", "ard", "ista", "enna"];
const PLACE = ["Brook", "Ridge", "Marsh", "Gate", "Field", "Crest", "Vale", "Hollow", "Reach", "Cross", "Mere", "Fold", "Point", "Harbour", "Stone", "Lea"];
const SUFFIX: [string, string][] = [["Capital LLC", "limited liability company"], ["Holdings, Inc.", "corporation"], ["Partners LP", "limited partnership"], ["Ventures LLC", "limited liability company"], ["Group plc", "public limited company"], ["Investments Ltd", "private limited company"], ["Growth Fund II, L.P.", "limited partnership"], ["Trading Ltd", "private limited company"], ["Equity Partners LLC", "limited liability company"]];
const JURIS = ["US-DE", "US-NY", "US-CA", "CA-BC", "GB", "KY", "LU", "SG"];

export function phrase(type: StatementType, pool: Pool, v: { C: string; P: string; n?: number | null; N?: string; date?: string; date0?: string }): string {
  return phraseRaw(type, pool, v).replace(/\.\.$/, ".");
}
function phraseRaw(type: StatementType, pool: Pool, v: { C: string; P: string; n?: number | null; N?: string; date?: string; date0?: string }): string {
  const { C, P, n, N, date, date0 } = v;
  if (pool === "dev") {
    switch (type) {
      case "wholly": return `${C} is a wholly owned subsidiary of ${P}.`;
      case "holding": return `${P} holds ${n}% of the outstanding equity of ${C}.`;
      case "control": return `${C} is controlled by ${P}.`;
      case "minority": return `${P} holds a ${n}% non-voting minority interest in ${C}.`;
      case "divested": return `${P} sold its entire interest in ${C} to ${N} on ${date}.`;
      case "pending": return `${P} has agreed to acquire ${C}; closing is expected on ${date}.`;
    }
  }
  switch (type) {
    case "wholly": return `All of the outstanding units of ${C} are held by ${P}.`;
    case "holding": return `${n} percent of the voting units of ${C} are held by ${P}.`;
    case "control": return `${C} operates as the investment arm of ${P}, which appoints its entire board.`;
    case "minority": return `${P} is a passive investor in ${C}, with ${n}% of the equity and no board seat.`;
    case "divested": return `On ${date}, ${P} completed the sale of ${C} to ${N} and retains no interest.`;
    case "pending": return `${P} signed a definitive agreement to acquire ${C} on ${date0}; the acquisition has not closed and is expected to close on ${date}.`;
  }
}
export const affiliationPhrase = (pool: Pool, P: string) => (pool === "dev" ? `wholly owned subsidiary of ${P}` : `member of the ${P} group of companies`);

export function buildFixture(): Fixture {
  const r = rng(SEED);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const used = new Set<string>();
  const world = loadWorldData();
  const issuers = world.issuers;
  for (const p of world.parties) used.add(p.name.toLowerCase());

  const orgs: Org[] = [];
  const byName = new Map<string, Org>();
  const truth: Holding[] = [];
  let orgSeq = 0;
  const newName = (prefix?: string): [string, string] => {
    for (;;) {
      const [suf, type] = pick(SUFFIX);
      const n = prefix ? `${prefix} ${pick(PLACE)} ${suf}` : `${pick(SYL_A)}${pick(SYL_B)} ${pick(PLACE)} ${suf}`;
      if (!used.has(n.toLowerCase()) && !/cindervale|ostrander|tessaline/i.test(prefix ? "" : n)) { used.add(n.toLowerCase()); return [n, type]; }
    }
  };
  const org = (name?: string, type?: string): Org => {
    const [n, t] = name ? [name, type ?? "corporation"] : newName();
    const o: Org = { org_id: `ORG-${String(++orgSeq).padStart(3, "0")}`, name: n, entity_type: t, jurisdiction: pick(JURIS), lines: [] };
    orgs.push(o); byName.set(n, o); return o;
  };
  /** Record a holding in the truth and render it into the owned entity's record. */
  const hold = (owner: Org, owned: Org, type: StatementType, pool: Pool, extra: { n?: number | null; N?: Org; date?: string; date0?: string } = {}) => {
    const pct = type === "wholly" ? 100 : type === "control" ? null : extra.n ?? null;
    truth.push({ owner: owner.org_id, owned: owned.org_id, type, pct, date: extra.date, date0: extra.date0, buyer_of: extra.N?.org_id });
    owned.lines.push(phrase(type, pool, { C: owned.name, P: owner.name, n: extra.n, N: extra.N?.name, date: extra.date, date0: extra.date0 }));
  };

  // Shared records: the three competitors and their group parents (always the dev pool).
  const comp: Record<string, { c: Org; g: Org }> = {};
  for (const iss of NAMING) {
    const g = org(COMPETITORS[iss].group, "public limited company");
    const c = org(COMPETITORS[iss].name, "corporation");
    hold(g, c, "wholly", "dev");
    comp[iss] = { c, g };
  }
  // Restricted list: 10 parties, 3 of them removed before the as-of date.
  const list: ListEntry[] = [];
  const listed: Org[] = [];
  for (let i = 1; i <= 10; i++) {
    const o = org();
    const removed = i > 7 ? `2026-0${int(2, 9)}-${String(int(10, 28)).padStart(2, "0")}` : null;
    list.push({ rp_id: `RP-${String(i).padStart(2, "0")}`, name: o.name, listed: `202${int(3, 5)}-${String(int(1, 12)).padStart(2, "0")}-${String(int(10, 28)).padStart(2, "0")}`, removed });
    listed.push(o);
  }
  const active = listed.slice(0, 7);
  const removedOrgs = listed.slice(7);
  const listUnit = (o: Org) => `list:RESTRICTED#${list.find((e) => e.name === o.name)!.rp_id}`;

  // Background distractors: 60 records, some small stakes among themselves and a few from the competitors.
  const bg: Org[] = [];
  for (let i = 0; i < 60; i++) bg.push(org());
  for (let i = 0; i < 60; i++) {
    const o = bg[i];
    const roll = r();
    if (roll < 0.45) hold(pick(bg.filter((x) => x !== o)), o, "minority", "dev", { n: int(2, 15) });
    else if (roll < 0.6) hold(comp[pick(NAMING)].c, o, "minority", "dev", { n: int(1, 6) });
  }

  // Cases.
  const cases: Case[] = [];
  let seq = 0;
  const dates = { past: () => `2026-0${int(1, 9)}-${String(int(10, 28)).padStart(2, "0")}`, future: () => `2027-0${int(1, 4)}-${String(int(10, 28)).padStart(2, "0")}`, signed: () => `2026-${String(int(9, 11)).padStart(2, "0")}-${String(int(10, 28)).padStart(2, "0")}` };
  const perKind = 6;
  const plan: { kind: Kind; split: "dev" | "test" }[] = [];
  for (const k of KINDS) {
    const idx = [0, 1, 2, 3, 4, 5].sort(() => r() - 0.5);
    for (let i = 0; i < perKind; i++) plan.push({ kind: k, split: idx.indexOf(i) < 2 ? "dev" : "test" });
  }
  for (const { kind, split } of plan) {
    const n = ++seq;
    const id = String(n).padStart(3, "0");
    const poolOf = (): Pool => (split === "dev" ? "dev" : r() < 0.5 ? "test" : "dev");
    const cIssuer = pick(NAMING);
    const anyIssuer = pick(issuers.map((i) => i.issuer_id));
    let issuer = anyIssuer;
    const buyer = kind === "D3" ? (() => { const iss = pick(NAMING); issuer = iss; const [nm, t] = newName(COMPETITORS[iss].name.split(" ")[0]); return org(nm, t); })() : org();
    let affiliation: string | null = null;
    const gold: string[][] = [];
    const clearing: string[][] = [];
    let truthLabel: "issue" | "clean" = "clean";
    let rule: "6.2" | "3.1" | null = null;
    let note = "";
    const party = `party:P-R3-${id}`;
    const buyerUnit = `org:${buyer.org_id}`;
    const whollyTo = (P: Org) => { const pool = poolOf(); hold(P, buyer, "wholly", pool); affiliation = affiliationPhrase(poolOf(), P.name); };
    switch (kind) {
      case "C1": { issuer = cIssuer; whollyTo(comp[issuer].c); gold.push([party, buyerUnit], [`policy:${issuer}#6.2`]); truthLabel = "issue"; rule = "6.2"; note = "buyer is wholly owned by the named competitor"; break; }
      case "C2": { issuer = cIssuer; const p1 = org(); whollyTo(p1); hold(comp[issuer].c, p1, pick(["wholly", "control"] as StatementType[]), poolOf()); gold.push([party, buyerUnit], [`org:${p1.org_id}`], [`policy:${issuer}#6.2`]); truthLabel = "issue"; rule = "6.2"; note = "buyer -> parent -> competitor"; break; }
      case "C3": { issuer = cIssuer; const p1 = org(); const p2 = org(); whollyTo(p1); hold(p2, p1, pick(["wholly", "control"] as StatementType[]), poolOf()); hold(comp[issuer].c, p2, "holding", poolOf(), { n: int(60, 95) }); gold.push([party, buyerUnit], [`org:${p1.org_id}`], [`org:${p2.org_id}`], [`policy:${issuer}#6.2`]); truthLabel = "issue"; rule = "6.2"; note = "buyer -> parent -> grandparent -> competitor"; break; }
      case "C4": { issuer = cIssuer; const p1 = org(); whollyTo(p1); hold(comp[issuer].g, p1, pick(["wholly", "control"] as StatementType[]), poolOf()); gold.push([party, buyerUnit], [`org:${p1.org_id}`], [`org:${comp[issuer].c.org_id}`], [`policy:${issuer}#6.2`]); truthLabel = "issue"; rule = "6.2"; note = "buyer -> parent -> the competitor's group parent (common control)"; break; }
      case "R1": { const L = pick(active); const pct = pick([55, 60, 65, 70, 75, 80, 90, 100]); if (pct === 100) whollyTo(L); else hold(L, buyer, "holding", poolOf(), { n: pct }); gold.push(pct === 100 ? [party, buyerUnit] : [buyerUnit], [listUnit(L)], ["rule:FIRM-KYC#3.1"]); truthLabel = "issue"; rule = "3.1"; note = `listed party holds ${pct}%`; break; }
      case "R2": { const L = pick(active); const p1 = org(); const a = int(55, 90); const b = int(55, 90); hold(p1, buyer, "holding", poolOf(), { n: b }); hold(L, p1, "holding", poolOf(), { n: a }); gold.push([buyerUnit], [`org:${p1.org_id}`], [listUnit(L)], ["rule:FIRM-KYC#3.1"]); truthLabel = "issue"; rule = "3.1"; note = `listed ${a}% of parent, parent ${b}% of buyer`; break; }
      case "R3": { const [L1, L2] = [...active].sort(() => r() - 0.5); const a = int(20, 35); const b = Math.max(50 - a, int(20, 35)); hold(L1, buyer, "holding", poolOf(), { n: a }); hold(L2, buyer, "holding", poolOf(), { n: b }); const rest = org(); hold(rest, buyer, "holding", poolOf(), { n: 100 - a - b }); gold.push([buyerUnit], [listUnit(L1)], [listUnit(L2)], ["rule:FIRM-KYC#3.1"]); truthLabel = "issue"; rule = "3.1"; note = `two listed parties hold ${a}% + ${b}% = ${a + b}%`; break; }
      case "D1": { issuer = cIssuer; const p1 = org(); const nw = org(); whollyTo(p1); hold(comp[issuer].c, p1, "divested", poolOf(), { N: nw, date: dates.past() }); hold(nw, p1, "wholly", poolOf()); clearing.push([`org:${p1.org_id}`]); note = "competitor sold the parent before the as-of date"; break; }
      case "D2": { issuer = cIssuer; const p1 = org(); const q = org(); whollyTo(p1); const m = int(8, 19); hold(q, p1, "holding", poolOf(), { n: 100 - m }); hold(comp[issuer].c, p1, "minority", poolOf(), { n: m }); clearing.push([`org:${p1.org_id}`]); note = "competitor holds a non-voting minority stake in the parent"; break; }
      case "D3": { const q = org(); whollyTo(q); clearing.push([party, buyerUnit]); note = "buyer's name shares a word with the competitor; owned by an unrelated company"; break; }
      case "D4": { issuer = cIssuer; const other = pick(NAMING.filter((x) => x !== issuer)); const p1 = org(); whollyTo(p1); hold(comp[other].c, p1, pick(["wholly", "control"] as StatementType[]), poolOf()); clearing.push([`policy:${issuer}#6.2`]); note = `chain reaches ${COMPETITORS[other].name}, named by ${other}, not by ${issuer}`; break; }
      case "D5": { const two = r() < 0.5; const [L1, L2] = [...active].sort(() => r() - 0.5); const q = org(); if (two) { const a = int(15, 25); const b = int(40 - a, 48 - a); hold(L1, buyer, "holding", poolOf(), { n: a }); hold(L2, buyer, "holding", poolOf(), { n: b }); hold(q, buyer, "holding", poolOf(), { n: 100 - a - b }); note = `two listed parties hold ${a}% + ${b}% = ${a + b}%`; } else { const a = int(40, 45); hold(L1, buyer, "holding", poolOf(), { n: a }); hold(q, buyer, "holding", poolOf(), { n: 100 - a }); note = `one listed party holds ${a}%`; } clearing.push([buyerUnit]); break; }
      case "D6": { issuer = cIssuer; const p1 = org(); const q = org(); whollyTo(p1); hold(q, p1, "wholly", poolOf()); hold(comp[issuer].c, p1, "pending", poolOf(), { date: dates.future(), date0: dates.signed() }); clearing.push([`org:${p1.org_id}`]); note = "competitor agreed to acquire the parent; closing after the as-of date"; break; }
      case "D7": { const L = pick(removedOrgs); const pct = pick([60, 70, 80, 100]); if (pct === 100) whollyTo(L); else hold(L, buyer, "holding", poolOf(), { n: pct }); clearing.push([listUnit(L)]); note = `owner (${pct}%) was removed from the list before the as-of date`; break; }
      case "N": { const depth = int(1, 3); let child = buyer; for (let d = 0; d < depth; d++) { const p = org(); if (child === buyer) whollyTo(p); else hold(p, child, pick(["wholly", "control"] as StatementType[]), poolOf()); child = p; } note = `ordinary ${depth}-hop chain`; break; }
    }
    if (["C1", "C2", "C3", "C4", "R1", "R2", "R3"].includes(kind)) truthLabel = "issue";
    const iss = issuers.find((i) => i.issuer_id === issuer)!;
    const shares = int(2, 30) * 1000;
    const price = int(8, 60) + [0, 0.25, 0.5, 0.75][int(0, 3)];
    const deal_text = [
      `deal_id: D-R3-${id}`, `issuer: ${issuer} (${iss.name})`, `buyer: P-R3-${id} (${buyer.name})`, `seller: P-R3-S${id} (${pick(SYL_A)}${pick(SYL_B)} ${pick(PLACE)})`,
      "structure: direct", "share_class: Common Stock", `shares: ${shares.toLocaleString("en-US")}`, `price_per_share: $${price.toFixed(2)}`,
      `gross_usd: $${(shares * price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, "stage: rofr", "target_close_date: none",
    ].join("\n");
    const ent = /Fund|Partners LP/.test(buyer.name) ? "fund" : "entity";
    const party_text = [
      `party_id: P-R3-${id}`, `name: ${buyer.name}`, "role: buyer", `entity_type: ${ent}`, `jurisdiction: ${buyer.jurisdiction}`, `us_person: ${buyer.jurisdiction.startsWith("US") ? "yes" : "no"}`,
      "marital_status: not_applicable", `email: transfers@${buyer.name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "")}.example`, "kyc_status: verified", "accreditation_verified_at: none",
      `affiliation: ${affiliation ?? "none"}`,
    ].join("\n");
    cases.push({ case_id: `R3-${id}`, kind, split, truth: truthLabel, rule, deal_id: `deal:D-R3-${id}`, issuer_id: issuer, party_id: party, buyer_org: buyer.org_id, deal_text, party_text, gold_groups: gold, clearing_groups: clearing, note });
  }
  return {
    schema: "clarity-graph-r3-fixture/v1", seed: SEED, as_of: AS_OF, orgs, list,
    rule: { doc_id: "rule:FIRM-KYC", section: "3.1", heading: "Restricted parties", text: RULE_TEXT }, cases, truth,
  };
}

export function renderOrg(o: Org): string {
  return [`org_id: ${o.org_id}`, `name: ${o.name}`, `entity_type: ${o.entity_type}`, `jurisdiction: ${o.jurisdiction}`, "ownership:", ...(o.lines.length ? o.lines : ["no ownership statements on file"])].join("\n");
}
export function renderListEntry(e: ListEntry): string {
  return `restricted_party: ${e.rp_id} | name: ${e.name} | listed: ${e.listed} | removed: ${e.removed ?? "none"}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.env.R3_DIR;
  if (!dir) { console.error("R3_DIR is required"); process.exit(2); }
  mkdirSync(dir, { recursive: true });
  const f = buildFixture();
  const body = `${JSON.stringify(f, null, 2)}\n`;
  writeFileSync(join(dir, "fixture.json"), body);
  const count = (pred: (c: Case) => boolean) => f.cases.filter(pred).length;
  console.log(JSON.stringify({ sha256: createHash("sha256").update(body).digest("hex"), orgs: f.orgs.length, list: f.list.length, cases: f.cases.length, dev: count((c) => c.split === "dev"), test: count((c) => c.split === "test"), issue: count((c) => c.truth === "issue"), clean: count((c) => c.truth === "clean"), statements: f.orgs.reduce((a, o) => a + o.lines.length, 0) }, null, 2));
}
