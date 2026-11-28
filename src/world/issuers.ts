/**
 * The 12 fictional issuers and their transfer policies.
 *
 * `IssuerParams` is generator-internal ground truth: agents only ever see the
 * rendered policy text (numbered clauses), never these structured values.
 * The clause skeleton is modeled on the NVCA model ROFR and Co-Sale Agreement
 * and the practices in research section 1.4; it is not any real issuer's policy.
 */
import type { IssuerPolicy, PolicySection } from "./types.js";

export interface IssuerParams {
  issuer_id: string;
  name: string;
  short: string;
  stage: string;
  sector: string;
  rofr_days: number;
  rofr_day_type: "calendar" | "business";
  investor_rofr_days: number; // 0 = no investor secondary right
  post_rofr_window_days: number; // calendar days after the ROFR period ends
  board_approval: boolean;
  min_lot_usd: number; // 0 = none
  prohibited: string[]; // named competitors
  spv_ban: boolean;
  blackout: { from: string; to: string; label: string } | null;
  joinder: boolean;
  transfer_form: boolean;
  legal_opinion_entity: boolean;
  transfer_fee_usd: number;
  counsel_firm: string;
}

export const ISSUERS: IssuerParams[] = [
  {
    issuer_id: "ISS-01", name: "Vantorra Robotics, Inc.", short: "Vantorra", stage: "Series D", sector: "warehouse robotics",
    rofr_days: 30, rofr_day_type: "calendar", investor_rofr_days: 0, post_rofr_window_days: 45,
    board_approval: false, min_lot_usd: 100_000, prohibited: ["Cindervale Analytics, Inc."], spv_ban: false, blackout: null,
    joinder: true, transfer_form: false, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Pellham & Ostrow LLP",
  },
  {
    issuer_id: "ISS-02", name: "Kelpfield Energy, Inc.", short: "Kelpfield", stage: "Series C", sector: "offshore energy storage",
    rofr_days: 20, rofr_day_type: "calendar", investor_rofr_days: 15, post_rofr_window_days: 60,
    board_approval: true, min_lot_usd: 250_000, prohibited: [], spv_ban: false,
    blackout: { from: "2026-12-07", to: "2027-01-12", label: "Year-End Blackout" },
    joinder: false, transfer_form: true, legal_opinion_entity: true, transfer_fee_usd: 500, counsel_firm: "Marlowe Tasker LLP",
  },
  {
    issuer_id: "ISS-03", name: "Orrinwave Health, Inc.", short: "Orrinwave", stage: "Series E", sector: "remote patient monitoring",
    rofr_days: 30, rofr_day_type: "business", investor_rofr_days: 0, post_rofr_window_days: 90,
    board_approval: false, min_lot_usd: 100_000, prohibited: [], spv_ban: true, blackout: null,
    joinder: true, transfer_form: false, legal_opinion_entity: false, transfer_fee_usd: 1_500, counsel_firm: "Quennell Hart LLP",
  },
  {
    issuer_id: "ISS-04", name: "Lumaquill Software, Inc.", short: "Lumaquill", stage: "Series C", sector: "document automation software",
    rofr_days: 15, rofr_day_type: "business", investor_rofr_days: 10, post_rofr_window_days: 45,
    board_approval: false, min_lot_usd: 0, prohibited: [], spv_ban: false, blackout: null,
    joinder: true, transfer_form: true, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Pellham & Ostrow LLP",
  },
  {
    issuer_id: "ISS-05", name: "Brindlecore Materials, Inc.", short: "Brindlecore", stage: "Series D", sector: "battery materials",
    rofr_days: 45, rofr_day_type: "calendar", investor_rofr_days: 0, post_rofr_window_days: 60,
    board_approval: true, min_lot_usd: 100_000, prohibited: ["Ostrander Metals Corp."], spv_ban: false, blackout: null,
    joinder: false, transfer_form: false, legal_opinion_entity: true, transfer_fee_usd: 0, counsel_firm: "Dunleavy Rourke LLP",
  },
  {
    issuer_id: "ISS-06", name: "Halcyra Payments, Inc.", short: "Halcyra", stage: "Series F", sector: "cross-border payments",
    rofr_days: 30, rofr_day_type: "calendar", investor_rofr_days: 15, post_rofr_window_days: 45,
    board_approval: false, min_lot_usd: 500_000, prohibited: [], spv_ban: true, blackout: null,
    joinder: false, transfer_form: false, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Marlowe Tasker LLP",
  },
  {
    issuer_id: "ISS-07", name: "Nimbrath Logistics, Inc.", short: "Nimbrath", stage: "Series D", sector: "freight logistics",
    rofr_days: 25, rofr_day_type: "business", investor_rofr_days: 0, post_rofr_window_days: 90,
    board_approval: false, min_lot_usd: 0, prohibited: [], spv_ban: false,
    blackout: { from: "2026-12-14", to: "2027-01-20", label: "Annual Audit Blackout" },
    joinder: false, transfer_form: true, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Quennell Hart LLP",
  },
  {
    issuer_id: "ISS-08", name: "Sorrelvane Foods, Inc.", short: "Sorrelvane", stage: "Series C", sector: "plant-based food",
    rofr_days: 30, rofr_day_type: "calendar", investor_rofr_days: 0, post_rofr_window_days: 45,
    board_approval: false, min_lot_usd: 100_000, prohibited: [], spv_ban: false, blackout: null,
    joinder: false, transfer_form: false, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Dunleavy Rourke LLP",
  },
  {
    issuer_id: "ISS-09", name: "Quorbit Space Systems, Inc.", short: "Quorbit", stage: "Series E", sector: "satellite launch services",
    rofr_days: 20, rofr_day_type: "business", investor_rofr_days: 10, post_rofr_window_days: 60,
    board_approval: true, min_lot_usd: 100_000, prohibited: ["Tessaline Orbital, Inc."], spv_ban: false, blackout: null,
    joinder: true, transfer_form: false, legal_opinion_entity: true, transfer_fee_usd: 0, counsel_firm: "Pellham & Ostrow LLP",
  },
  {
    issuer_id: "ISS-10", name: "Tindalux Climate, Inc.", short: "Tindalux", stage: "Series C", sector: "carbon accounting",
    rofr_days: 40, rofr_day_type: "calendar", investor_rofr_days: 0, post_rofr_window_days: 60,
    board_approval: false, min_lot_usd: 250_000, prohibited: [], spv_ban: false, blackout: null,
    joinder: false, transfer_form: true, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Marlowe Tasker LLP",
  },
  {
    issuer_id: "ISS-11", name: "Zephyrine Bio, Inc.", short: "Zephyrine", stage: "Series D", sector: "enzyme therapeutics",
    rofr_days: 30, rofr_day_type: "calendar", investor_rofr_days: 0, post_rofr_window_days: 45,
    board_approval: false, min_lot_usd: 100_000, prohibited: [], spv_ban: true, blackout: null,
    joinder: true, transfer_form: false, legal_opinion_entity: false, transfer_fee_usd: 0, counsel_firm: "Quennell Hart LLP",
  },
  {
    issuer_id: "ISS-12", name: "Marrowind Security, Inc.", short: "Marrowind", stage: "Series E", sector: "identity security",
    rofr_days: 35, rofr_day_type: "calendar", investor_rofr_days: 10, post_rofr_window_days: 90,
    board_approval: false, min_lot_usd: 100_000, prohibited: [], spv_ban: false, blackout: null,
    joinder: false, transfer_form: false, legal_opinion_entity: true, transfer_fee_usd: 0, counsel_firm: "Dunleavy Rourke LLP",
  },
];

export function issuerParams(issuerId: string): IssuerParams {
  const p = ISSUERS.find((i) => i.issuer_id === issuerId);
  if (!p) throw new Error(`unknown issuer ${issuerId}`);
  return p;
}

function usd(n: number): string {
  return `$${n.toLocaleString("en-US")}`;
}

function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${months[m - 1]} ${d}, ${y}`;
}

function dayWord(t: "calendar" | "business"): string {
  return t === "calendar" ? "calendar days" : "Business Days";
}

/** Render the policy as numbered clauses. Section ids are stable across issuers. */
export function renderPolicy(p: IssuerParams): IssuerPolicy {
  const co = p.short;
  const s: PolicySection[] = [];
  const add = (section: string, heading: string, text: string) => s.push({ section, heading, text });

  add("1.1", "Purpose",
    `This Transfer Policy of ${p.name} (the "Company") sets out how a stockholder may Transfer shares of the Company's capital stock and the rights the Company and its Major Investors hold over any proposed Transfer. A Transfer that does not comply with this Policy is null and void, and the Company will not record it on its books.`);
  add("1.2", "Definitions",
    `"Transfer" means any sale, assignment, pledge or other disposition of shares, directly or indirectly. "Business Day" means a day other than a Saturday, Sunday or a day on which banks in New York, New York are authorized to close. "Transfer Notice" means the written notice described in Section 2.1. "Proposed Transferee" means the person named in the Transfer Notice as the buyer.`);
  add("2.1", "Contents of the Transfer Notice",
    `A stockholder proposing a Transfer must deliver a Transfer Notice to the Company, signed by the stockholder and the Proposed Transferee, stating the number and class of shares, the price per share, the form of consideration, the identity of the Proposed Transferee and the proposed closing date. An incomplete Transfer Notice does not start any period under this Policy.`);
  add("2.2", "Delivery and effective date",
    `A Transfer Notice is delivered when the Company's General Counsel receives it by email at the address in Section 9.1. Periods under Section 3 begin on the day after delivery.`);
  add("2.3", "Material changes",
    `If the price per share, the number of shares or the identity of the Proposed Transferee changes after a Transfer Notice is delivered, the earlier Transfer Notice lapses. The stockholder must deliver a new Transfer Notice, and every period under Section 3 starts again from the delivery of the new Transfer Notice.`);
  add("3.1", "Company right of first refusal",
    `The Company has a right of first refusal to purchase all, but not less than all, of the shares described in a Transfer Notice on the same terms. The Company may assign this right in whole or in part.`);
  add("3.2", "Company ROFR period",
    `The Company may exercise its right of first refusal by written notice to the stockholder within ${p.rofr_days} ${dayWord(p.rofr_day_type)} after delivery of a complete Transfer Notice (the "Company ROFR Period").`);
  if (p.investor_rofr_days > 0) {
    add("3.3", "Investor secondary right",
      `If the Company does not exercise its right in full, each Major Investor has a secondary right of first refusal over the remaining shares, exercisable within ${p.investor_rofr_days} ${dayWord(p.rofr_day_type)} after the end of the Company ROFR Period (the "Investor ROFR Period"). The ROFR process ends only when the Investor ROFR Period has expired or every Major Investor has waived in writing.`);
  } else {
    add("3.3", "Investor secondary right", `Reserved. Major Investors hold no secondary right of first refusal under this Policy.`);
  }
  add("3.4", "Waiver",
    `The Company's right of first refusal may be waived only by a written waiver signed by an authorized officer of the Company. Silence, a failure to respond, or informal comments by Company personnel or counsel do not waive any right under this Policy.`);
  add("4.1", "Closing after the ROFR process",
    `If the rights under Section 3 are not exercised, the stockholder may complete the Transfer to the Proposed Transferee on terms no more favorable to the Proposed Transferee than those in the Transfer Notice, provided the Transfer closes within ${p.post_rofr_window_days} calendar days after the end of the ROFR process. If it does not close in that time, the shares again become subject to this Policy and a new Transfer Notice is required.`);
  add("5.1", "Board approval",
    p.board_approval
      ? `In addition to the Company's rights under Section 3, no Transfer may be recorded unless the Company's Board of Directors has approved it. The Company will present a complete Transfer Notice to the Board at its next scheduled meeting.`
      : `Reserved. Transfers that comply with this Policy do not require approval of the Board of Directors.`);
  add("6.1", "Minimum transfer size",
    p.min_lot_usd > 0
      ? `The Company will not consent to a Transfer of shares with an aggregate purchase price of less than ${usd(p.min_lot_usd)} to a Proposed Transferee who is not already a stockholder of the Company.`
      : `Reserved. The Company does not set a minimum transfer size.`);
  add("6.2", "Prohibited transferees",
    p.prohibited.length > 0
      ? `No Transfer may be made to a competitor of the Company or to any affiliate of a competitor. For this Policy the Company's competitors include ${p.prohibited.join(" and ")}, and any entity controlling, controlled by or under common control with ${p.prohibited.length > 1 ? "any of them" : "it"}.`
      : `No Transfer may be made to a person the Board of Directors reasonably determines to be a competitor of the Company. The Company has not designated any competitor by name.`);
  add("6.3", "Indirect transfers and special purpose vehicles",
    p.spv_ban
      ? `No shares may be Transferred to a special purpose vehicle, fund or other entity formed or used primarily to hold Company shares on behalf of multiple underlying investors, and no interest in any such vehicle may be sold where the vehicle's main asset is Company shares.`
      : `The Company permits Transfers to investment funds and other entities, provided the Proposed Transferee signs every document required by Section 7.`);
  add("6.4", "Blackout periods",
    p.blackout
      ? `No Transfer may close and no Transfer will be recorded during the ${p.blackout.label}, which runs from ${longDate(p.blackout.from)} through ${longDate(p.blackout.to)}, inclusive. A Transfer whose proposed closing date falls in the ${p.blackout.label} must be rescheduled.`
      : `Reserved. The Company does not impose blackout periods on Transfers that comply with this Policy.`);
  add("7.1", "Joinder",
    p.joinder
      ? `Before the Company records any Transfer, the Proposed Transferee must sign and deliver a joinder agreeing to be bound by the Company's Right of First Refusal and Co-Sale Agreement and Voting Agreement as a "Key Holder".`
      : `Reserved. The Company does not require a joinder from a Proposed Transferee.`);
  add("7.2", "Transfer request form",
    p.transfer_form
      ? `Before closing, the stockholder must deliver the Company's Stock Transfer Request Form (Form TR-1), signed by the stockholder and the Proposed Transferee, to the Company's transfer agent.`
      : `Reserved. The Company does not use a separate transfer request form.`);
  add("7.3", "Legal opinion",
    p.legal_opinion_entity
      ? `If the Proposed Transferee is an entity, the stockholder must, at the stockholder's expense, deliver before closing an opinion of counsel reasonably satisfactory to the Company that the Transfer is exempt from registration under the Securities Act of 1933.`
      : `The Company may, but need not, request an opinion of counsel. No opinion is required unless the Company asks for one in writing.`);
  add("7.4", "Stock power",
    `The stockholder must deliver a stock power, duly endorsed, for the shares being Transferred, together with any share certificate or evidence of book-entry ownership.`);
  add("8.1", "Transfer fee",
    p.transfer_fee_usd > 0
      ? `The stockholder will pay the Company a transfer processing fee of ${usd(p.transfer_fee_usd)} for each Transfer, due at closing.`
      : `The Company does not charge a transfer fee.`);
  add("9.1", "Notices",
    `Transfer Notices and other notices under this Policy go to the Company's General Counsel, with a copy to ${p.counsel_firm}, at legal@${p.short.toLowerCase()}.example.`);

  return {
    doc_id: `policy:${p.issuer_id}`,
    issuer_id: p.issuer_id,
    title: `${p.name} Transfer Policy`,
    effective_date: "2025-06-01",
    sections: s,
  };
}

export function policyMarkdown(policy: IssuerPolicy): string {
  const lines = [`# ${policy.title}`, "", `Document id: ${policy.doc_id}. Effective ${policy.effective_date}. Fictional; synthetic data for the Clarity take-home.`, ""];
  for (const sec of policy.sections) {
    lines.push(`## ${sec.section} ${sec.heading}`, "", sec.text, "");
  }
  return lines.join("\n");
}
