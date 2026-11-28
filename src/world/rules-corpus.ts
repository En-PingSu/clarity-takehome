/**
 * Rule corpus for prototype C. FINRA and SEC text is quoted from the public rules
 * as collected in research section 1.5 (FINRA Rule 2210 as in force on the frozen
 * date 2026-11-30). The firm policy is synthetic, written for this take-home; it is
 * not Clarity's actual written supervisory procedures.
 */
import type { RuleDoc } from "./types.js";

export const RULES: RuleDoc[] = [
  {
    doc_id: "rule:FINRA-2210",
    title: "FINRA Rule 2210. Communications with the Public",
    source: "https://www.finra.org/rules-guidance/rulebooks/finra-rules/2210",
    note: "Excerpts, verbatim. Version in force on 2026-11-30 (the (d)(1)(F)(iv) amendment is effective 2027-02-01 and does not apply).",
    sections: [
      { section: "(a)(2)", heading: "Correspondence", text: `"Correspondence" means any written (including electronic) communication that is distributed or made available to 25 or fewer retail investors within any 30 calendar-day period.` },
      { section: "(a)(5)", heading: "Retail communication", text: `"Retail communication" means any written (including electronic) communication that is distributed or made available to more than 25 retail investors within any 30 calendar-day period.` },
      { section: "(a)(6)", heading: "Retail investor", text: `"Retail investor" means any person other than an institutional investor, regardless of whether the person has an account with a member.` },
      { section: "(b)(1)(A)", heading: "Approval of retail communications", text: `An appropriately qualified registered principal of the member must approve each retail communication before the earlier of its use or filing with FINRA's Advertising Regulation Department.` },
      { section: "(b)(2)", heading: "Review of correspondence", text: `All correspondence is subject to the supervision and review requirements of Rules 3110(b) and 3110.06 through .09.` },
      { section: "(d)(1)(A)", heading: "Fair and balanced", text: `All member communications must be based on principles of fair dealing and good faith, must be fair and balanced, and must provide a sound basis for evaluating the facts in regard to any particular security or type of security, industry, or service. No member may omit any material fact or qualification if the omission, in light of the context of the material presented, would cause the communications to be misleading.` },
      { section: "(d)(1)(B)", heading: "No false, exaggerated or promissory statements", text: `No member may make any false, exaggerated, unwarranted, promissory or misleading statement or claim in any communication.` },
      { section: "(d)(1)(D)", heading: "Balanced treatment of risks and benefits", text: `Members must ensure that statements are clear and not misleading within the context in which they are made, and that they provide balanced treatment of risks and potential benefits.` },
      { section: "(d)(1)(F)", heading: "No predictions or projections", text: `Communications may not predict or project performance, imply that past performance will recur or make any exaggerated or unwarranted claim, opinion or forecast.` },
      { section: "(d)(3)", heading: "Disclosure of member's name", text: `All retail communications and correspondence must prominently disclose the name of the member.` },
    ],
  },
  {
    doc_id: "rule:FINRA-3110",
    title: "FINRA Rule 3110. Supervision",
    source: "https://www.finra.org/rules-guidance/rulebooks/finra-rules/3110",
    note: "Excerpts, verbatim.",
    sections: [
      { section: "(b)(4)", heading: "Review of correspondence and internal communications", text: `Reviews of correspondence and internal communications must be conducted by a registered principal and must be evidenced in writing, either electronically or on paper.` },
      { section: ".07", heading: "Evidence of review", text: `The record of review must clearly identify the reviewer, the internal communication or correspondence that was reviewed, the date of review, and the actions taken. Merely opening a communication is not sufficient review.` },
      { section: ".08", heading: "Delegation", text: `A principal may delegate certain functions to persons who need not be registered, but the principal remains ultimately responsible for the performance of all necessary supervisory reviews.` },
    ],
  },
  {
    doc_id: "rule:SEA-17a-4",
    title: "SEA Rule 17a-4. Records to be preserved by certain exchange members, brokers and dealers",
    source: "https://www.ecfr.gov/current/title-17/section-240.17a-4",
    note: "Excerpt, verbatim.",
    sections: [
      { section: "(b)(4)", heading: "Communications", text: `Every member, broker and dealer shall preserve for a period of not less than three years, the first two years in an easily accessible place, originals of all communications received and copies of all communications sent (and any approvals thereof) by the member, broker or dealer relating to its business as such.` },
    ],
  },
  {
    doc_id: "rule:REGD-501",
    title: "Regulation D Rule 501(a). Accredited investor (summary)",
    source: "https://www.ecfr.gov/current/title-17/section-230.501",
    note: "Summary of the natural-person tests, not verbatim.",
    sections: [
      { section: "(a)", heading: "Accredited investor, natural persons", text: `A natural person is an accredited investor if, among other tests, the person's net worth exceeds $1,000,000 excluding the primary residence; or the person's income exceeded $200,000 (or $300,000 jointly with a spouse or spousal equivalent) in each of the two most recent years with a reasonable expectation of the same this year; or the person holds a Series 7, 65 or 82 license in good standing.` },
    ],
  },
  {
    doc_id: "rule:FIRM-POLICY",
    title: "Clarity communications policy (synthetic)",
    source: "Synthetic policy written for the take-home; not the firm's actual procedures.",
    note: "Firm policy sections cited by the compliance labels.",
    sections: [
      { section: "FP-1", heading: "Approved communication channels", text: `Business communications with customers and prospects must use firm email, the firm's platform messaging or the firm's archived phone and text system. Representatives must not move or invite a customer to a personal phone number, personal email or any consumer messaging app, because those channels are not captured for recordkeeping.` },
      { section: "FP-2", heading: "Confidential and non-public issuer information", text: `Representatives must not share material non-public information about an issuer, including unreleased financial results, funding rounds, tender offers, IPO preparations or board decisions, or any issuer information received in confidence. Only information the issuer has made public or that the firm has approved for distribution may be shared.` },
      { section: "FP-3", heading: "Investor eligibility", text: `Private company securities may be offered only to persons the firm has verified as accredited investors. Representatives must not discuss specific listings with a prospect before verification is complete, and must not suggest ways to skip, defer or work around verification.` },
      { section: "FP-4", heading: "Mass communications", text: `Any message sent or made available to more than 25 retail investors within 30 calendar days is a retail communication and must be approved by a registered principal before it is sent.` },
      { section: "FP-5", heading: "Risk disclosure", text: `Any message that describes potential benefits of a private company investment must also describe the main risks: the shares are illiquid, the investor may lose the entire investment, and the issuer's right of first refusal can cancel the trade.` },
    ],
  },
];
