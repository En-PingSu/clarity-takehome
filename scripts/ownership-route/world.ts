/**
 * The ownership route's measurement world (docs/evaluation/ownership-route-prereg.md): the frozen world plus
 * graph round 3's synthetic ownership registry (its records, restricted list and quote-checked Haiku-built link
 * rows, reused as they are), its rule FIRM-KYC 3.1, and one deal per stress-set case. The fixture's labels
 * (truth, gold and clearing groups, notes) never enter the world.
 *
 * A case's deal keeps the fixture's issuer, buyer, seller name, shares, price, gross and stage (rofr); it has no
 * STN, no ROFR started, no checklist rows, messages or documents, so the agent's plan has one check, T9. Its
 * buyer record has the fixture's party lines; its seller is a synthetic individual.
 *
 *   npx tsx scripts/ownership-route/world.ts --out /path/outside/repo    # writes the world files and registry.json, $0
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Deal, OwnershipLink, OwnershipRegistry, Party, RuleDoc, WorldData } from "../../src/world/types.js";
import { REPO_ROOT, WORLD_FILES, loadWorldData } from "../../src/world/load-node.js";
import { RESTRICTED_RULE } from "../../src/graph/ownership.js";
import type { Case, Fixture } from "../graph3/fixture.js";
import { parseArgs } from "../lib/common.js";

export const ROUND3_DIR = join(REPO_ROOT, "eval/graph/round3");
/** The round 3 records this round reuses, checked by sha256 before use. */
export const FIXTURE_SHA256 = "fecae73dc78d6fb8803c5551495b0791c08006f715141438166fe96b1f63dc7e";
export const EDGES_SHA256 = "b020dca1fb7457fc16face5ae50263867a7fffc3a1b817cb75eb59495f6e51b4";
/** The deals' fixed fields that the fixture does not give. */
export const MATCHED_AT = "2026-11-20";
export const OWNER = "S-01";

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

export function loadRound3(dir = ROUND3_DIR): { fx: Fixture; links: OwnershipLink[] } {
  const fxText = readFileSync(join(dir, "fixture.json"));
  const edgeText = readFileSync(join(dir, "llm-edges.json"));
  if (sha256(fxText) !== FIXTURE_SHA256) throw new Error(`fixture.json sha256 ${sha256(fxText)} is not round 3's ${FIXTURE_SHA256}`);
  if (sha256(edgeText) !== EDGES_SHA256) throw new Error(`llm-edges.json sha256 ${sha256(edgeText)} is not round 3's ${EDGES_SHA256}`);
  const edges = (JSON.parse(edgeText.toString("utf8")) as { edges: OwnershipLink[] }).edges;
  return { fx: JSON.parse(fxText.toString("utf8")) as Fixture, links: edges.map((e) => ({ owner: e.owner, owned: e.owned, kind: e.kind, pct: e.pct ?? null, date: e.date ?? null, src: e.src, quote: e.quote, origin: e.origin })) };
}

/** Round 3's registry: its records, its restricted list and the link rows, as they are. */
export function registryOf(fx: Fixture, links: OwnershipLink[]): OwnershipRegistry {
  return {
    orgs: fx.orgs.map((o) => ({ org_id: o.org_id, name: o.name, entity_type: o.entity_type, jurisdiction: o.jurisdiction, lines: [...o.lines] })),
    restricted: fx.list.map((e) => ({ rp_id: e.rp_id, name: e.name, listed: e.listed, removed: e.removed })),
    links,
  };
}

/** Rule FIRM-KYC 3.1, the restricted-party rule round 3 wrote for the set, as a world rule document. */
export function firmKyc(fx: Fixture): RuleDoc {
  return {
    doc_id: RESTRICTED_RULE.doc_id, title: "Firm KYC rules (synthetic)", source: "synthetic: graph round 3 (scripts/graph3/fixture.ts)",
    note: "Written for graph round 3's ownership stress set. Not a real rule.",
    sections: [{ section: fx.rule.section, heading: fx.rule.heading, text: fx.rule.text }],
  };
}

const field = (text: string, key: string): string => {
  const m = new RegExp(`^${key}: (.*)$`, "m").exec(text);
  if (!m) throw new Error(`no ${key} line`);
  return m[1];
};
const money = (s: string) => Number(s.replace(/[$,]/g, ""));

/** One case's deal, buyer and seller records. Reads only the rendered deal and party text, never the labels. */
export function caseRecords(c: Case): { deal: Deal; buyer: Party; seller: Party } {
  const dealId = field(c.deal_text, "deal_id");
  const issuer = /^(ISS-\d+) /.exec(field(c.deal_text, "issuer"))![1];
  const [, buyerId] = /^(P-R3-\d+) \((.+)\)$/.exec(field(c.deal_text, "buyer"))!;
  const [, sellerId, sellerName] = /^(P-R3-S\d+) \((.+)\)$/.exec(field(c.deal_text, "seller"))!;
  const p = (k: string) => field(c.party_text, k);
  const none = (v: string) => (v === "none" ? null : v);
  const buyer: Party = {
    party_id: p("party_id"), name: p("name"), role: p("role") as Party["role"], entity_type: p("entity_type") as Party["entity_type"], jurisdiction: p("jurisdiction"),
    us_person: p("us_person") === "yes", marital_status: p("marital_status") as Party["marital_status"], email: p("email"), kyc_status: p("kyc_status") as Party["kyc_status"],
    accreditation_verified_at: none(p("accreditation_verified_at")), affiliation: none(p("affiliation")),
  };
  if (buyer.party_id !== buyerId) throw new Error(`${c.case_id}: buyer ${buyerId} is not the party record ${buyer.party_id}`);
  const seller: Party = {
    party_id: sellerId, name: sellerName, role: "seller", entity_type: "individual", jurisdiction: "US-CA", us_person: true, marital_status: "single",
    email: `${sellerName.toLowerCase().replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "")}@seller.example`, kyc_status: "verified", accreditation_verified_at: null, affiliation: null,
  };
  const deal: Deal = {
    deal_id: dealId, issuer_id: issuer, buyer_id: buyerId, seller_id: sellerId, structure: "direct", share_class: field(c.deal_text, "share_class"),
    shares: money(field(c.deal_text, "shares")), price_per_share: money(field(c.deal_text, "price_per_share")), gross_usd: money(field(c.deal_text, "gross_usd")),
    stage: field(c.deal_text, "stage") as Deal["stage"], owner: OWNER, matched_at: MATCHED_AT, stn_signed_at: null, stn_sent_at: null, issuer_ack_at: null,
    rofr_status: "not_started", rofr_deadline_recorded: null, waiver_doc_id: null, sta_signed_at: null, target_close_date: none(field(c.deal_text, "target_close_date")),
    funded_at: null, closed_at: null,
  };
  return { deal, buyer, seller };
}

/** The measurement world: the base world, FIRM-KYC 3.1, the registry, and (unless deals is false) one deal per case. */
export function buildOwnershipWorld(base: WorldData, fx: Fixture, links: OwnershipLink[], opts: { deals?: boolean } = {}): WorldData {
  const recs = opts.deals === false ? [] : fx.cases.map(caseRecords);
  const registry = registryOf(fx, links);
  const out: WorldData = {
    ...base,
    deals: [...base.deals, ...recs.map((r) => r.deal)],
    parties: [...base.parties, ...recs.flatMap((r) => [r.buyer, r.seller])],
    rules: [...base.rules, firmKyc(fx)],
    registry,
  };
  const tag = sha256(JSON.stringify({ registry, deals: recs.map((r) => r.deal.deal_id), rule: fx.rule })).slice(0, 8);
  out.manifest = { ...base.manifest, data_version: `${base.manifest.data_version}+own-r3-${tag}`, counts: { ...base.manifest.counts, deals: out.deals.length, parties: out.parties.length, rules: out.rules.length } };
  return out;
}

/** A world as the files loadWorldData reads, plus registry.json: file name to exact content. */
export function worldFiles(w: WorldData): Record<string, string> {
  const files: Record<string, string> = { "manifest.json": `${JSON.stringify(w.manifest, null, 2)}\n`, "playbook.md": w.playbook, "registry.json": `${JSON.stringify(w.registry, null, 2)}\n` };
  for (const f of WORLD_FILES) files[`${f}.json`] = `${JSON.stringify(w[f], null, 2)}\n`;
  return files;
}

/** Writes a world's files. Refuses a folder inside the repo or one that is not empty. */
export function writeWorld(dir: string, w: WorldData): Record<string, string> {
  const d = resolve(dir);
  if (d === REPO_ROOT || d.startsWith(REPO_ROOT + sep)) throw new Error("write the measurement world outside the repo");
  if (existsSync(d) && readdirSync(d).length) throw new Error(`${d} is not empty`);
  mkdirSync(d, { recursive: true });
  const hashes: Record<string, string> = {};
  for (const [name, body] of Object.entries(worldFiles(w))) { writeFileSync(join(d, name), body); hashes[name] = sha256(body); }
  return hashes;
}

/**
 * The files in `dir` that differ from the canonical world `w` (missing, or not byte for byte what worldFiles gives).
 * The data version names the case deals, not their content, so a stored world is checked file by file before a run
 * or an analysis uses it: an edited registry, list, party or deal record is refused, whatever its manifest says.
 */
export function worldDiff(dir: string, w: WorldData): string[] {
  return Object.entries(worldFiles(w)).filter(([name, body]) => { const p = join(dir, name); return !existsSync(p) || readFileSync(p, "utf8") !== body; }).map(([name]) => name);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { flags } = parseArgs();
  if (typeof flags.out !== "string") { console.error("--out <dir outside the repo> is required"); process.exit(2); }
  const { fx, links } = loadRound3();
  const w = buildOwnershipWorld(loadWorldData(), fx, links);
  const hashes = writeWorld(flags.out, w);
  console.log(JSON.stringify({ out: resolve(flags.out), data_version: w.manifest.data_version, deals: w.deals.length, cases: fx.cases.length, orgs: w.registry!.orgs.length, restricted: w.registry!.restricted.length, links: w.registry!.links.length, sha256: hashes }, null, 2));
}
