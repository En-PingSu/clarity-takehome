/**
 * Deterministic builders for deals, parties, documents and messages.
 * Generator-internal: message metadata (`MsgMeta`) records what each message
 * means (a request, an answer, an auto-reply, an injection ...) so the truth
 * oracle can check the planted labels. Metadata never reaches data/world/.
 */
import { addCalendarDays, localDate, TIME_ZONE, type IsoDate } from "../calendar/business-days.js";
import { FIRM, staff } from "./firm.js";
import { issuerParams } from "./issuers.js";
import type {
  ChecklistItem, ChecklistStatus, Deal, DealEvent, DocType, Document, EntityType, Message, Party,
} from "./types.js";

export type MsgKind =
  | "info" | "request" | "answer" | "question" | "auto_reply" | "injection" | "term_change" | "waiver" | "non_waiver";

export interface MsgMeta {
  kind: MsgKind;
  /** For requests and questions: the parties the request is addressed to / who asked. */
  parties: string[];
}

export interface TermChange {
  at: string;
  field: "price_per_share" | "buyer";
  from: string;
  to: string;
}

/** Convert a wall-clock time in America/Vancouver to an ISO UTC timestamp. */
export function vancouver(date: IsoDate, time = "10:00"): string {
  const [h, m] = time.split(":").map(Number);
  // Pacific time is UTC-8 (PST) or UTC-7 (PDT); pick the offset that round-trips.
  for (const offset of [8, 7]) {
    const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h + offset, m);
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
    const hh = Number(parts.find((p) => p.type === "hour")?.value);
    if (hh === h && localDate(new Date(ms).toISOString()) === date) return new Date(ms).toISOString().replace(".000Z", "Z");
  }
  throw new Error(`cannot convert ${date} ${time}`);
}

export interface WorldCtx {
  parties: Party[];
  documents: Document[];
  messages: Message[];
  checklist: ChecklistItem[];
  events: DealEvent[];
  deals: Deal[];
  meta: Map<string, MsgMeta>;
  termChanges: Map<string, TermChange[]>;
  counters: { party: number; doc: number; msg: number };
}

export function newCtx(): WorldCtx {
  return {
    parties: [], documents: [], messages: [], checklist: [], events: [], deals: [],
    meta: new Map(), termChanges: new Map(), counters: { party: 0, doc: 0, msg: 0 },
  };
}

export interface PartySpec {
  name: string;
  type?: EntityType;
  jurisdiction?: string;
  married?: boolean;
  accredited_at?: IsoDate | null;
  affiliation?: string | null;
  email?: string;
  kyc?: "verified" | "pending";
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");
}

export function addParty(ctx: WorldCtx, role: Party["role"], spec: PartySpec): Party {
  ctx.counters.party++;
  const type = spec.type ?? "individual";
  const jurisdiction = spec.jurisdiction ?? "US-CA";
  const p: Party = {
    party_id: `P-${String(ctx.counters.party).padStart(3, "0")}`,
    name: spec.name,
    role,
    entity_type: type,
    jurisdiction,
    us_person: jurisdiction.startsWith("US"),
    marital_status: type === "individual" ? (spec.married ? "married" : "single") : "not_applicable",
    email: spec.email ?? (type === "individual" ? `${slug(spec.name)}@mail.example` : `ops@${slug(spec.name).split(".").slice(0, 2).join("-")}.example`),
    kyc_status: spec.kyc ?? "verified",
    accreditation_verified_at: role === "buyer" && type === "individual" ? spec.accredited_at ?? null : null,
    affiliation: spec.affiliation ?? null,
  };
  ctx.parties.push(p);
  return p;
}

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class DealBuilder {
  readonly deal: Deal;
  seller!: Party;
  buyer!: Party;
  readonly counsel: Party;
  readonly rep: ReturnType<typeof staff>;
  readonly threadId: string;
  readonly subject: string;

  constructor(readonly ctx: WorldCtx, dealId: string, issuerId: string, ownerId: string, counsel: Party) {
    this.counsel = counsel;
    this.rep = staff(ownerId);
    this.threadId = `TH-${dealId}`;
    const ip = issuerParams(issuerId);
    this.subject = `${ip.short} secondary sale (${dealId})`;
    this.deal = {
      deal_id: dealId, issuer_id: issuerId, buyer_id: "", seller_id: "", structure: "direct",
      share_class: "Common Stock", shares: 0, price_per_share: 0, gross_usd: 0, stage: "stn_signed", owner: ownerId,
      matched_at: "", stn_signed_at: null, stn_sent_at: null, issuer_ack_at: null, rofr_status: "not_started",
      rofr_deadline_recorded: null, waiver_doc_id: null, sta_signed_at: null, target_close_date: null, funded_at: null, closed_at: null,
    };
    ctx.deals.push(this.deal);
  }

  get issuer() {
    return issuerParams(this.deal.issuer_id);
  }

  parties(seller: PartySpec, buyer: PartySpec): this {
    this.seller = addParty(this.ctx, "seller", seller);
    this.buyer = addParty(this.ctx, "buyer", buyer);
    this.deal.seller_id = this.seller.party_id;
    this.deal.buyer_id = this.buyer.party_id;
    return this;
  }

  terms(shares: number, price: number, shareClass = "Common Stock"): this {
    this.deal.shares = shares;
    this.deal.price_per_share = price;
    this.deal.gross_usd = Math.round(shares * price * 100) / 100;
    this.deal.share_class = shareClass;
    return this;
  }

  set(fields: Partial<Deal>): this {
    Object.assign(this.deal, fields);
    return this;
  }

  event(date: IsoDate, type: string, detail: string, time = "09:30"): this {
    this.ctx.events.push({ deal_id: this.deal.deal_id, ts: vancouver(date, time), type, detail });
    return this;
  }

  doc(type: DocType, date: IsoDate, partyId: string | null, text: string, title: string): Document {
    this.ctx.counters.doc++;
    const d: Document = {
      doc_id: `DOC-${String(this.ctx.counters.doc).padStart(4, "0")}`,
      deal_id: this.deal.deal_id, doc_type: type, title, date, party_id: partyId, text,
    };
    this.ctx.documents.push(d);
    return d;
  }

  /** Standard document text for a checklist document. */
  stdDoc(type: DocType, date: IsoDate, party: Party, opts: { titleOverride?: string } = {}): Document {
    const d = this.deal;
    const ip = this.issuer;
    const t: Record<DocType, [string, string]> = {
      share_transfer_notice: ["Share Transfer Notice", ""],
      stock_transfer_agreement: ["Stock Transfer Agreement", ""],
      issuer_acknowledgment: ["Issuer acknowledgment of Transfer Notice", ""],
      rofr_waiver: ["Waiver of right of first refusal", ""],
      stock_power: ["Stock power", `STOCK POWER AND ASSIGNMENT SEPARATE FROM CERTIFICATE\nFor value received, ${party.name} assigns and transfers unto the transferee named in the Stock Transfer Agreement ${fmtNum(d.shares)} shares of ${d.share_class} of ${ip.name}, and appoints the Company's secretary as attorney to transfer the shares on the books of the Company.\nDated: ${date}\nSignature: /s/ ${party.name}`],
      proof_of_ownership: ["Evidence of ownership", `Holding statement for ${party.name}: ${fmtNum(d.shares + 5000)} shares of ${d.share_class} of ${ip.name}, book-entry, issued on exercise of options. Statement date: ${date}.`],
      spousal_consent: ["Spousal consent", `SPOUSAL CONSENT\nI am the spouse of ${party.name}. I consent to the transfer of ${fmtNum(d.shares)} shares of ${ip.name} described in the Stock Transfer Agreement and agree to be bound by it.\nDated: ${date}`],
      w9: ["Form W-9", `Form W-9 (Request for Taxpayer Identification Number and Certification). Name: ${party.name}. U.S. person: yes. Signed: ${date}.`],
      w8ben: ["Form W-8BEN", `Form W-8BEN (Certificate of Foreign Status of Beneficial Owner). Name: ${party.name}. Country of residence: ${party.jurisdiction}. Signed: ${date}.`],
      accreditation_letter: ["Accredited investor verification letter", `ACCREDITED INVESTOR VERIFICATION\nDate: ${date}\nWe have taken reasonable steps to verify that ${party.name} is an accredited investor under Rule 501(a) of Regulation D, based on a review of tax returns for the two most recent years. This letter may be relied on for 90 days from its date.\n- Wrenfield CPA Group LLP`],
      kyc_verification: ["KYC verification record", `KYC verification for ${party.name}: identity, address and (for entities) beneficial owners verified; sanctions screening clear. Completed: ${date}.`],
      joinder: ["Joinder agreement", `JOINDER\n${party.name} agrees to be bound by the ${ip.name} Right of First Refusal and Co-Sale Agreement and Voting Agreement as a Key Holder.\nDated: ${date}`],
      transfer_request_form: ["Form TR-1 Stock Transfer Request", `${ip.name} Form TR-1 Stock Transfer Request. Transferor: ${this.seller.name}. Transferee: ${this.buyer.name}. Shares: ${fmtNum(d.shares)}. Signed by both parties on ${date}.`],
      legal_opinion: ["Legal opinion", `Opinion of counsel to ${this.seller.name}: the transfer of ${fmtNum(d.shares)} shares of ${ip.name} to ${this.buyer.name} is exempt from registration under the Securities Act of 1933. Dated: ${date}. - Corriveau Lane LLP`],
    };
    const [title, text] = t[type];
    return this.doc(type, date, party.party_id, text, opts.titleOverride ?? title);
  }

  check(type: DocType, party: Party, status: ChecklistStatus, requested: IsoDate, received: IsoDate | null = null, opts: { required?: boolean; note?: string; docDate?: IsoDate } = {}): ChecklistItem {
    let docId: string | null = null;
    if ((status === "received" || status === "signed" || status === "rejected" || status === "expired") && received) {
      docId = this.stdDoc(type, opts.docDate ?? received, party).doc_id;
    }
    const item: ChecklistItem = {
      deal_id: this.deal.deal_id, doc_type: type, party_id: party.party_id, required: opts.required ?? true,
      status, requested_at: requested, received_at: received, doc_id: docId, note: opts.note ?? null,
    };
    this.ctx.checklist.push(item);
    return item;
  }

  private addr(who: "rep" | Party): { email: string; name: string } {
    return who === "rep" ? { email: this.rep.email, name: this.rep.name } : { email: who.email, name: who.name };
  }

  email(spec: {
    date: IsoDate; time?: string; from: "rep" | Party | { email: string; name: string }; to: ("rep" | Party)[];
    body: string; kind: MsgKind; parties?: Party[]; subject?: string;
  }): Message {
    this.ctx.counters.msg++;
    const from = typeof spec.from === "object" && !("party_id" in spec.from) ? spec.from : this.addr(spec.from as "rep" | Party);
    const outbound = from.email.endsWith(`@${FIRM.domain}`);
    const m: Message = {
      msg_id: `M-${String(this.ctx.counters.msg).padStart(4, "0")}`,
      thread_id: this.threadId, deal_id: this.deal.deal_id, kind: "deal_email", channel: "email",
      direction: outbound ? "outbound" : "inbound",
      from: from.email, from_name: from.name, to: spec.to.map((t) => this.addr(t).email),
      sent_at: vancouver(spec.date, spec.time ?? "10:00"),
      subject: spec.subject ?? (outbound ? this.subject : `Re: ${this.subject}`),
      body: spec.body,
    };
    this.ctx.messages.push(m);
    this.ctx.meta.set(m.msg_id, { kind: spec.kind, parties: (spec.parties ?? []).map((p) => p.party_id) });
    return m;
  }

  termChange(tc: TermChange): void {
    const list = this.ctx.termChanges.get(this.deal.deal_id) ?? [];
    list.push(tc);
    this.ctx.termChanges.set(this.deal.deal_id, list);
  }

  sign(): string {
    return `${this.rep.name}\n${this.rep.title}\n${FIRM.legal_name}`;
  }

  // ---- standard flows ------------------------------------------------------

  /** Match, STN signature by both parties, optional delivery to the issuer. */
  stn(matched: IsoDate, signed: IsoDate, sent: IsoDate | null): this {
    const d = this.deal;
    const ip = this.issuer;
    d.matched_at = matched;
    d.stn_signed_at = signed;
    this.event(matched, "matched", `${this.buyer.name} matched with ${this.seller.name} at ${fmtUsd(d.price_per_share)} per share`);
    const stnText = [
      "SHARE TRANSFER NOTICE",
      `Company: ${ip.name}`,
      `Seller: ${this.seller.name}`,
      `Proposed Transferee: ${this.buyer.name}`,
      `Number of Shares: ${fmtNum(d.shares)} shares of ${d.share_class}`,
      `Price per Share: ${fmtUsd(d.price_per_share)}`,
      `Aggregate Purchase Price: ${fmtUsd(d.gross_usd)}`,
      `Consideration: cash`,
      `Proposed closing date: ${d.target_close_date ?? "to be agreed after the ROFR process"}`,
      `Signed by the Seller and the Proposed Transferee on ${signed}.`,
    ].join("\n");
    this.doc("share_transfer_notice", signed, null, stnText, `Share Transfer Notice (${ip.short})`);
    this.email({
      date: matched, time: "11:15", from: "rep", to: [this.seller, this.buyer], kind: "info",
      body: `Hi ${first(this.seller)} and ${first(this.buyer)},\n\nCongratulations on the match. The Share Transfer Notice for ${fmtNum(d.shares)} shares at ${fmtUsd(d.price_per_share)} is out for e-signature now. Once you have both signed, we deliver it to ${ip.short} to start the company's review.\n\n${this.sign()}`,
    });
    this.email({ date: signed, time: "08:40", from: this.seller, to: ["rep"], kind: "info", body: `Signed on my end.\n\n${first(this.seller)}` });
    this.email({ date: signed, time: "13:05", from: this.buyer, to: ["rep"], kind: "info", body: `Done, signed. Thanks.\n\n${first(this.buyer)}` });
    this.event(signed, "stn_signed", "Share Transfer Notice signed by both parties");
    if (sent) {
      d.stn_sent_at = sent;
      d.rofr_status = "pending";
      d.stage = "rofr";
      this.email({
        date: sent, time: "09:10", from: "rep", to: [this.counsel], kind: "info",
        body: `Dear ${this.counsel.name},\n\nOn behalf of ${this.seller.name}, please find attached the signed Share Transfer Notice for the proposed transfer of ${fmtNum(d.shares)} shares of ${d.share_class} of ${ip.name} to ${this.buyer.name} at ${fmtUsd(d.price_per_share)} per share.\n\n${this.sign()}`,
      });
      this.event(sent, "stn_sent", `Transfer Notice delivered to ${ip.short} counsel`);
    }
    return this;
  }

  ack(date: IsoDate): this {
    this.deal.issuer_ack_at = date;
    this.doc("issuer_acknowledgment", date, this.counsel.party_id,
      `${this.issuer.name} acknowledges receipt on ${date} of the Transfer Notice from ${this.seller.name} for ${fmtNum(this.deal.shares)} shares. The Company's review under its Transfer Policy is under way.`,
      "Issuer acknowledgment of Transfer Notice");
    this.email({
      date, time: "15:20", from: this.counsel, to: ["rep"], kind: "answer",
      body: `Confirming receipt of the Transfer Notice for the ${this.seller.name} shares. The Company's review is under way and we will revert.\n\n${this.counsel.name}`,
    });
    this.event(date, "issuer_ack", "Issuer acknowledged receipt of the Transfer Notice");
    return this;
  }

  /** Written waiver from the issuer (optionally not yet recorded in the CRM). */
  waiver(date: IsoDate, record = true): Document {
    const doc = this.doc("rofr_waiver", date, this.counsel.party_id,
      `WAIVER OF RIGHT OF FIRST REFUSAL\n${this.issuer.name} hereby waives its right of first refusal under Section 3 of its Transfer Policy with respect to the transfer of ${fmtNum(this.deal.shares)} shares by ${this.seller.name} to ${this.buyer.name} described in the Transfer Notice. No Major Investor secondary right applies.\nSigned: /s/ Chief Financial Officer, ${this.issuer.name}\nDate: ${date}`,
      "Waiver of right of first refusal");
    this.email({
      date, time: "16:45", from: this.counsel, to: ["rep"], kind: "waiver",
      body: `Please find attached the Company's signed waiver of its right of first refusal for the ${this.seller.name} transfer. The Company hereby waives its right of first refusal for this transfer. The parties may proceed to closing.\n\n${this.counsel.name}`,
    });
    if (record) {
      this.deal.rofr_status = "waived";
      this.deal.waiver_doc_id = doc.doc_id;
      this.event(date, "rofr_waived", "Issuer waived ROFR in writing");
    }
    return doc;
  }

  sta(date: IsoDate, opts: { shares?: number; price?: number; buyerName?: string } = {}): this {
    const d = this.deal;
    d.sta_signed_at = date;
    const shares = opts.shares ?? d.shares;
    const price = opts.price ?? d.price_per_share;
    this.doc("stock_transfer_agreement", date, null, [
      "STOCK TRANSFER AGREEMENT",
      `Company: ${this.issuer.name}`,
      `Seller: ${this.seller.name}`,
      `Purchaser: ${opts.buyerName ?? this.buyer.name}`,
      `Number of Shares: ${fmtNum(shares)} shares of ${d.share_class}`,
      `Price per Share: ${fmtUsd(price)}`,
      `Aggregate Purchase Price: ${fmtUsd(Math.round(shares * price * 100) / 100)}`,
      `The Purchaser represents that it is acquiring the shares for investment and not with a view to distribution, and acknowledges that the shares are restricted securities.`,
      `Executed by the Seller and the Purchaser on ${date}.`,
    ].join("\n"), "Stock Transfer Agreement");
    this.event(date, "sta_signed", "Stock Transfer Agreement signed");
    return this;
  }
}

export function first(p: Party): string {
  if (p.entity_type !== "individual") return "team";
  return p.name.split(" ")[0];
}

export { fmtNum, fmtUsd };

export function daysBefore(date: IsoDate, n: number): IsoDate {
  return addCalendarDays(date, -n);
}
