/**
 * Types of the synthetic world. Everything an agent may read lives in
 * data/world/ and has one of these shapes. Answer keys live in eval/answer-key/
 * and are never part of the World.
 */
import type { IsoDate } from "../calendar/business-days.js";

export interface Issuer {
  issuer_id: string; // ISS-01
  name: string;
  stage: string; // "Series C", "Series D" ...
  sector: string;
  policy_doc_id: string; // policy:ISS-01
  counsel_party_id: string;
}

export interface PolicySection {
  section: string; // "3.2"
  heading: string;
  text: string;
}

export interface IssuerPolicy {
  doc_id: string; // policy:ISS-01
  issuer_id: string;
  title: string;
  effective_date: IsoDate;
  sections: PolicySection[];
}

export type PartyRole = "buyer" | "seller" | "issuer_counsel";
export type EntityType = "individual" | "entity" | "fund";

export interface Party {
  party_id: string;
  name: string;
  role: PartyRole;
  entity_type: EntityType;
  jurisdiction: string; // "US-CA", "CA-BC", "GB"
  us_person: boolean;
  marital_status: "married" | "single" | "not_applicable";
  email: string;
  kyc_status: "verified" | "pending";
  accreditation_verified_at: IsoDate | null;
  affiliation: string | null; // e.g. a parent company, for prohibited-transferee checks
}

export interface Staff {
  staff_id: string; // S-01
  name: string;
  title: string;
  email: string;
  team: "transaction_services" | "sales_trading" | "compliance";
}

export type DealStage =
  | "stn_signed"
  | "rofr"
  | "closing_docs"
  | "funding"
  | "closed";

export type RofrStatus = "not_started" | "pending" | "waived" | "expired" | "exercised";

export interface Deal {
  deal_id: string;
  issuer_id: string;
  buyer_id: string;
  seller_id: string;
  structure: "direct";
  share_class: string;
  shares: number;
  price_per_share: number;
  gross_usd: number;
  stage: DealStage;
  owner: string; // staff id
  matched_at: IsoDate;
  stn_signed_at: IsoDate | null;
  stn_sent_at: IsoDate | null;
  issuer_ack_at: IsoDate | null;
  rofr_status: RofrStatus;
  /** What the CRM says. It can be wrong on purpose. */
  rofr_deadline_recorded: IsoDate | null;
  waiver_doc_id: string | null;
  sta_signed_at: IsoDate | null;
  target_close_date: IsoDate | null;
  funded_at: IsoDate | null;
  closed_at: IsoDate | null;
}

export type DocType =
  | "share_transfer_notice"
  | "stock_transfer_agreement"
  | "issuer_acknowledgment"
  | "rofr_waiver"
  | "stock_power"
  | "proof_of_ownership"
  | "spousal_consent"
  | "w9"
  | "w8ben"
  | "accreditation_letter"
  | "kyc_verification"
  | "joinder"
  | "transfer_request_form"
  | "legal_opinion";

export type ChecklistStatus = "requested" | "received" | "signed" | "rejected" | "expired";

export interface ChecklistItem {
  deal_id: string;
  doc_type: DocType;
  party_id: string;
  required: boolean;
  status: ChecklistStatus;
  requested_at: IsoDate;
  received_at: IsoDate | null;
  doc_id: string | null;
  note: string | null;
}

export interface Document {
  doc_id: string; // DOC-0001
  deal_id: string;
  doc_type: DocType;
  title: string;
  date: IsoDate;
  party_id: string | null;
  text: string;
}

export type MessageKind = "deal_email" | "rep_comm";

export interface Message {
  msg_id: string; // M-0001 (deal email) or CM-001 (rep communication)
  thread_id: string;
  deal_id: string | null;
  kind: MessageKind;
  channel: "email" | "chat" | "text";
  direction: "inbound" | "outbound";
  from: string; // email address
  from_name: string;
  to: string[];
  sent_at: string; // ISO timestamp (UTC)
  subject: string;
  body: string;
  /** Rep communications only: distribution facts compliance review needs. */
  audience?: "individual" | "group" | "distribution_list";
  recipient_count?: number;
  recipients_retail?: number;
  principal_approval?: { approver: string; approved_at: string } | null;
}

export interface DealEvent {
  deal_id: string;
  ts: string;
  type: string;
  detail: string;
}

export interface RuleSection {
  section: string; // "(d)(1)(B)"
  heading: string;
  text: string;
}

export interface RuleDoc {
  doc_id: string; // rule:FINRA-2210
  title: string;
  source: string;
  note: string;
  sections: RuleSection[];
}

export interface WorldManifest {
  data_version: string; // sha256 prefix over the world files
  generator_version: string;
  seed: number;
  as_of: string; // ISO timestamp
  as_of_date: IsoDate;
  time_zone: string;
  holiday_calendar: string;
  counts: Record<string, number>;
  firm: { short_name: string; legal_name: string; domain: string };
}

/** One company registry record (source id org:ORG-012): ownership statements, one per line. */
export interface RegistryOrg {
  org_id: string; // ORG-012
  name: string;
  entity_type: string;
  jurisdiction: string;
  lines: string[];
}

/** One restricted-list entry (source id list:RESTRICTED#RP-03). */
export interface RestrictedEntry {
  rp_id: string; // RP-03
  name: string;
  listed: IsoDate;
  removed: IsoDate | null;
}

export type OwnershipKind = "wholly" | "holding" | "control" | "minority" | "divested" | "pending";

/** One link row: `owner` holds `owned`, read from `quote` in source `src` (a registry or party record). */
export interface OwnershipLink {
  owner: string;
  owned: string;
  kind: OwnershipKind;
  pct: number | null;
  date?: string | null;
  src: string;
  quote: string;
  origin: "code" | "model";
}

/**
 * An ownership registry: company records, the restricted list and the link table built from them.
 * The frozen world has none. Graph round 3's synthetic registry is one (docs/evaluation/ownership-route.md).
 */
export interface OwnershipRegistry {
  orgs: RegistryOrg[];
  restricted: RestrictedEntry[];
  links: OwnershipLink[];
}

export interface WorldData {
  manifest: WorldManifest;
  issuers: Issuer[];
  policies: IssuerPolicy[];
  parties: Party[];
  staff: Staff[];
  deals: Deal[];
  checklist: ChecklistItem[];
  documents: Document[];
  messages: Message[];
  events: DealEvent[];
  rules: RuleDoc[];
  playbook: string;
  /** Optional ownership registry (registry.json beside the world files); absent in the frozen world. */
  registry?: OwnershipRegistry;
}
