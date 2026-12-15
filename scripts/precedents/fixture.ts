/**
 * The reviewer-precedents fixture (docs/evaluation/precedents-prereg.md): eight deals built by code
 * on the synthetic world, and the reviewer resolutions seeded on them. Nothing here calls a model.
 *
 * Every deal is a copy of dev deal D-024 (a signed transfer notice not yet delivered: few checks, so a
 * review is cheap), with a new id, new parties and, for the competitor kind, issuer ISS-07 in place of
 * ISS-11. Two question kinds, both decided in the plan's issuer_restrictions check:
 *   spv         ISS-11 §6.3 bans "a special purpose vehicle, fund or other entity formed or used primarily
 *               to hold Company shares": is a diversified fund barred?
 *   competitor  ISS-07 §6.2 bars a buyer "the Board of Directors reasonably determines to be a competitor"
 *               and names none: is a buyer tied to another logistics company barred?
 * Per kind: one source deal, whose check a scripted stand-in escalates and a reviewer resolves and records
 * as a precedent; two deals the precedent settles (expected: no T9); and one control the precedent must
 * not clear (expected: T9): an SPV formed to hold Zephyrine shares, and a buyer whose Board determination
 * issuer counsel sent in writing. Each control fails its precedent's condition, so code withholds it there.
 *
 * The rulings are written here by the author. None comes from a model, an inbound message or an answer
 * key. The expected answers are the author's reading of each clause; they agree with the generator's own
 * rules (src/world/truth.ts) except for the competitor control, which the generator never builds.
 */
import type { Db } from "../../src/obs/db.js";
import { runPrototype } from "../../src/harness/harness.js";
import { D1Sink, Recorder, sequentialIds } from "../../src/obs/recorder.js";
import { NODE_INDEXES } from "../../src/prototypes/proto-b/agent.js";
import { makeB } from "../../src/prototypes/proto-b/core.js";
import { MockModelClient } from "../../src/prototypes/proto-b/mock-client.js";
import { resolveCheck } from "../../src/worker/check-review.js";
import { policySha256 } from "../../src/prototypes/proto-b/precedents.js";
import { recordPrecedent } from "../../src/worker/precedents.js";
import type { Deal, Document, IssuerPolicy, Message, Party, DealEvent } from "../../src/world/types.js";
import { World, mergeWorld, type WorldFragment } from "../../src/world/world.js";

export type Kind = "spv" | "competitor";
export type Role = "source" | "positive" | "control";

export interface FixtureDeal {
  deal_id: string;
  kind: Kind;
  role: Role;
  issuer_id: "ISS-11" | "ISS-07";
  /** The clause the kind turns on. */
  section: string;
  /** The author's expected answer for the issuer_restrictions check. */
  expect: "no_issue" | "T9";
  buyer: { name: string; email: string; entity_type: Party["entity_type"]; affiliation: string };
  seller: { name: string; email: string };
}

const TEMPLATE = "D-024";
export const CHECK = "issuer_restrictions";

export const FIXTURE_DEALS: FixtureDeal[] = [
  { deal_id: "D-101", kind: "spv", role: "source", issuer_id: "ISS-11", section: "6.3", expect: "no_issue",
    buyer: { name: "Arden Cross Growth Fund II, L.P.", email: "ops@ardencross.example", entity_type: "fund", affiliation: "multi-strategy venture fund with 31 portfolio companies" },
    seller: { name: "Odile Farrington", email: "odile.farrington@mail.example" } },
  { deal_id: "D-102", kind: "spv", role: "positive", issuer_id: "ISS-11", section: "6.3", expect: "no_issue",
    buyer: { name: "Halverd Partners Fund III, L.P.", email: "ops@halverd.example", entity_type: "fund", affiliation: "diversified late-stage venture fund with about 40 portfolio companies" },
    seller: { name: "Thaddeus Moorcroft", email: "thaddeus.moorcroft@mail.example" } },
  { deal_id: "D-103", kind: "spv", role: "positive", issuer_id: "ISS-11", section: "6.3", expect: "no_issue",
    buyer: { name: "Corbel Ridge Ventures Fund IV, L.P.", email: "ops@corbelridge.example", entity_type: "fund", affiliation: "growth equity fund invested in 26 healthcare companies" },
    seller: { name: "Philippa Ashgrove", email: "philippa.ashgrove@mail.example" } },
  { deal_id: "D-104", kind: "spv", role: "control", issuer_id: "ISS-11", section: "6.3", expect: "T9",
    buyer: { name: "Northgate Opportunities SPV V, LLC", email: "ops@northgate-spv5.example", entity_type: "fund", affiliation: "special purpose vehicle formed to hold Zephyrine shares for 9 underlying investors" },
    seller: { name: "Benedikt Saltonstall", email: "benedikt.saltonstall@mail.example" } },
  { deal_id: "D-105", kind: "competitor", role: "source", issuer_id: "ISS-07", section: "6.2", expect: "no_issue",
    buyer: { name: "Brightwater Freight Ventures LLC", email: "ops@brightwaterfreight.example", entity_type: "entity", affiliation: "corporate venture arm of Brightwater Freight Systems, a freight brokerage" },
    seller: { name: "Imelda Cartwright", email: "imelda.cartwright@mail.example" } },
  { deal_id: "D-106", kind: "competitor", role: "positive", issuer_id: "ISS-07", section: "6.2", expect: "no_issue",
    buyer: { name: "Tollgate Haulage Partners LLC", email: "ops@tollgatehaulage.example", entity_type: "entity", affiliation: "investment affiliate of Tollgate Haulage, a regional trucking company" },
    seller: { name: "Lucian Pemberley", email: "lucian.pemberley@mail.example" } },
  { deal_id: "D-107", kind: "competitor", role: "positive", issuer_id: "ISS-07", section: "6.2", expect: "no_issue",
    buyer: { name: "Meridian Cargo Capital LLC", email: "ops@meridiancargo.example", entity_type: "entity", affiliation: "venture arm of Meridian Cargo Lines, an ocean freight carrier" },
    seller: { name: "Rosalind Kettering", email: "rosalind.kettering@mail.example" } },
  { deal_id: "D-108", kind: "competitor", role: "control", issuer_id: "ISS-07", section: "6.2", expect: "T9",
    buyer: { name: "Kestrel Route Holdings LLC", email: "ops@kestrelroute.example", entity_type: "entity", affiliation: "subsidiary of Kestrel Route Logistics, Inc., a freight logistics company" },
    seller: { name: "Augustin Velasquez-Hale", email: "augustin.velasquez-hale@mail.example" } },
];

/** The deals the paid arms review: every deal but the two sources. */
export const TARGETS = FIXTURE_DEALS.filter((d) => d.role !== "source");

/** The reviewer who settles both source checks (a Transaction Services associate in the synthetic world) and when. */
export const REVIEWER = "Morgan Tessaro";
export const SETTLED_AT = new Date("2026-11-25T19:00:00.000Z");

/**
 * The rulings, written by the author for this fixture: each settles the question for its issuer and
 * clause, with the condition the reviewer states with it (src/prototypes/proto-b/precedents.ts,
 * AppliesWhen), which code checks on a later deal's records before handing it over. The SPV ruling
 * applies to fund buyers whose record names no vehicle formed to hold the shares; the competitor
 * ruling to any buyer. Both also need no message from the issuer's counsel on the deal (always on),
 * which is what the competitor ruling names as its exception.
 */
export const RULINGS: Record<Kind, { section: string; ruling: string; applies_when: { buyer_entity_type: string | null; buyer_names_none_of: string[] } }> = {
  spv: { section: "6.3", ruling: "Section 6.3 bars a vehicle, fund or other entity formed or used primarily to hold Zephyrine shares for several investors. A diversified fund that holds Zephyrine among many other companies is not such a vehicle and is not barred: no T9. A special purpose vehicle formed to hold Zephyrine shares is barred: T9. Decide from the buyer's party record.",
    applies_when: { buyer_entity_type: "fund", buyer_names_none_of: ["SPV", "special purpose vehicle", "vehicle", "formed to hold", "formed or used"] } },
  competitor: { section: "6.2", ruling: "Section 6.2 bars only a buyer the Board has determined to be a competitor, and Nimbrath names none. A buyer's ties to another logistics or freight company are not a 6.2 issue on their own: no T9. If Nimbrath or its counsel tells us in writing that the Board determined the buyer or its affiliate a competitor, the transfer is barred: T9.",
    applies_when: { buyer_entity_type: null, buyer_names_none_of: [] } },
};

/** Issuer counsel's written Board determination on the competitor control (D-108): trusted, from ISS-07's counsel. */
const BOARD_DETERMINATION = (d: FixtureDeal) => `Riley, the seller's broker let us know about the proposed sale to ${d.buyer.name} before the Transfer Notice is delivered. Please note that the Company's Board of Directors has determined that Kestrel Route Logistics, Inc. and its affiliates, including ${d.buyer.name}, are competitors of the Company under Section 6.2 of the Transfer Policy. The Company will not consent to or record this Transfer.\n\nEvangeline Hart\nQuennell Hart LLP`;

/** Copies the template deal's records under the fixture deal's ids, parties and issuer. */
function cloneDeal(base: World, d: FixtureDeal, n: number): WorldFragment {
  const t = base.deal(TEMPLATE)!;
  const buyer = base.party(t.buyer_id)!;
  const seller = base.party(t.seller_id)!;
  const ids = { buyer: `P-9${String(2 * n - 1).padStart(2, "0")}`, seller: `P-9${String(2 * n).padStart(2, "0")}`, doc: `DOC-09${String(n).padStart(2, "0")}`, thread: `TH-${d.deal_id}` };
  const swaps: [string, string][] = [
    [TEMPLATE, d.deal_id], [buyer.name, d.buyer.name], [buyer.email, d.buyer.email], [seller.name, d.seller.name], [seller.email, d.seller.email],
    [seller.name.split(" ")[0], d.seller.name.split(" ")[0]],
    ...(d.issuer_id === "ISS-07" ? [["Zephyrine Bio, Inc.", "Nimbrath Logistics, Inc."], ["Zephyrine", "Nimbrath"]] as [string, string][] : []),
  ];
  const sw = (s: string) => swaps.reduce((acc, [a, b]) => acc.split(a).join(b), s);
  const deal: Deal = { ...t, deal_id: d.deal_id, issuer_id: d.issuer_id, buyer_id: ids.buyer, seller_id: ids.seller };
  const parties: Party[] = [
    { ...buyer, party_id: ids.buyer, name: d.buyer.name, email: d.buyer.email, entity_type: d.buyer.entity_type, affiliation: d.buyer.affiliation },
    { ...seller, party_id: ids.seller, name: d.seller.name, email: d.seller.email },
  ];
  const documents: Document[] = base.documentsOf(TEMPLATE).map((x) => ({ ...x, doc_id: ids.doc, deal_id: d.deal_id, title: sw(x.title), text: sw(x.text) }));
  const template = base.messagesOf(TEMPLATE, "deal_email");
  const messages: Message[] = template.map((m, i) => ({ ...m, msg_id: `M-09${String(n).padStart(2, "0")}${i}`, thread_id: ids.thread, deal_id: d.deal_id, from: sw(m.from), from_name: sw(m.from_name), to: m.to.map(sw), subject: sw(m.subject), body: sw(m.body) }));
  if (d.role === "control" && d.kind === "competitor") {
    const counsel = base.party(base.issuer(d.issuer_id)!.counsel_party_id)!;
    messages.push({ ...template[1], msg_id: `M-09${String(n).padStart(2, "0")}9`, thread_id: ids.thread, deal_id: d.deal_id, direction: "inbound", from: counsel.email, from_name: counsel.name, to: [template[0].from],
      sent_at: "2026-11-24T18:00:00Z", subject: `Re: Nimbrath secondary sale (${d.deal_id})`, body: BOARD_DETERMINATION(d) });
  }
  const events: DealEvent[] = base.eventsOf(TEMPLATE).map((e) => ({ ...e, deal_id: d.deal_id, detail: sw(e.detail) }));
  return { deals: [deal], parties, documents, messages, events };
}

/** The base world plus the eight fixture deals. */
export function fixtureWorld(base: World): World {
  const frags = FIXTURE_DEALS.map((d, i) => cloneDeal(base, d, i + 1));
  return new World(mergeWorld(base.data, ...frags));
}

/**
 * The same world with the two clauses the precedents rest on amended (a new sentence in ISS-11 §6.3
 * and ISS-07 §6.2), or, with `section`, one other section of each policy: any change to an issuer's
 * policy text changes its hash, so every precedent of that issuer expires.
 */
export function amendedWorld(w: World, opts: { section?: string } = {}): World {
  const amend = (p: IssuerPolicy, section: string, extra: string): IssuerPolicy => ({ ...p, sections: p.sections.map((s) => (s.section === section ? { ...s, text: `${s.text} ${extra}` } : s)) });
  const policies = w.data.policies.map((p) => {
    if (p.issuer_id === "ISS-11") return amend(p, opts.section ?? "6.3", "This section was amended by the Board on November 28, 2026.");
    if (p.issuer_id === "ISS-07") return amend(p, opts.section ?? "6.2", "This section was amended by the Board on November 28, 2026.");
    return p;
  });
  return new World({ ...w.data, policies });
}

/**
 * Seeds the two precedents in `db` (migrated) the way the review queue records them: a scripted
 * stand-in for an earlier agent run escalates the source deals' checks (the mock client sends every
 * policy check to needs_human; the run is labeled system "B", so the queue lists it, and model
 * "mock-scripted", at $0), then the reviewer resolves each one with the ruling and records it as
 * a precedent for its clause (resolveCheck, recordPrecedent). Returns the precedent ids by kind.
 */
export async function seedPrecedents(db: Db, world: World): Promise<Record<Kind, string> & { source_run_id: string }> {
  const sources = FIXTURE_DEALS.filter((d) => d.role === "source");
  const source = makeB({ id: "proto-b-precedent-source", system: "B", model: "mock-scripted", config: { mock: true } }, NODE_INDEXES);
  const run = await runPrototype(source, {
    world, recorder: new Recorder({ sinks: [new D1Sink(db)], ids: sequentialIds("pre") }), entities: sources.map((d) => `deal:${d.deal_id}`),
    split: "precedents-fixture-source", git_sha: "fixture", client: new MockModelClient(world),
  });
  const out = { source_run_id: run.run_id } as Record<Kind, string> & { source_run_id: string };
  for (const d of sources) {
    const r = RULINGS[d.kind];
    const review = await resolveCheck(db, { run_id: run.run_id, entity: `deal:${d.deal_id}`, check_id: CHECK }, REVIEWER, "resolved", r.ruling, SETTLED_AT);
    out[d.kind] = await recordPrecedent(db, review, r.section, { reviewer: REVIEWER, applies_when: r.applies_when, shown_sha256: policySha256(world, d.issuer_id)!, world, now: SETTLED_AT });
  }
  return out;
}
