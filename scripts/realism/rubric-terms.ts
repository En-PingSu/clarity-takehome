/**
 * The terms of the rubric (rubric-v1), authored from the two blind readings of the 53 graded positives of
 * the settled key: the question audit's `facts` and `period`, and the second reader's `key_terms`. Each
 * term quotes the words of each reader that names it (`audit`, `second`); build-rubric.ts checks every
 * excerpt against the readings and marks a term graded only when both readers name it and it sits in a
 * required clause. Terms one reader names are listed as optional and not graded.
 *
 * Keyword groups are regular-expression fragments matched from a word start, case ignored; every group
 * needs one alternative. They are written for paraphrase, not for the agreement's wording.
 */
import type { Groups, TermSpec } from "./rubric-lib.js";

const NOTICE: Groups = [["notice", "notif", "deliver", "receipt", "receiv"]];
const CONSENT: Groups = [["consent", "approv"]];
const VOID: Groups = [["void", "null", "invalid", "no effect", "conveys? no"]];
const ROFR: Groups = [["first refusal", "rofr", "right of first", "first right", "match", "option to (buy|purchase)", "purchase option"]];
const FRANCHISOR_FREE = (who: string): Groups => [[`(${who}|franchisor)\\W+(may|can)\\W+(freely\\W+)?(assign|transfer)`, "freely", "without (the )?franchisee", "without (any )?(the )?consent of (the )?franchisee"]];
const t = (s: TermSpec): TermSpec => s;

export const TERMS: Record<string, TermSpec[]> = {
  "REAL-C01-assignment": [
    t({ id: "consent", kind: "consent", statement: "no party may assign without the prior written consent of all other parties", sections: ["11.8"], match: CONSENT, audit: "No party may assign without all other Parties' prior written consent", second: { section: "11.8", excerpt: "Prior written consent of all other parties" } }),
    t({ id: "affiliate", kind: "exception", statement: "consent to an assignment to an Affiliate is not to be unreasonably withheld", sections: ["11.8"], match: [["affiliate"]], audit: "consent to an Affiliate assignment not unreasonably withheld", second: { section: "11.8", excerpt: "with the qualified affiliate consent standard" } }),
    t({ id: "parent-transfer", kind: "exception", statement: "specified all-share transfers to the controlling parent carry assumption of obligations", sections: ["8.2"], match: [["parent"]], audit: null, second: { section: "8.2", excerpt: "Specified all-share transfers to the controlling parent or an entity it controls carry assumption of obligations." } }),
  ],
  "REAL-C01-change_of_control": [
    t({ id: "terminate", kind: "consequence", statement: "either party may terminate if the other has a change of control", sections: ["7.3.1"], match: [["terminat"]], audit: "Either party may terminate on 30 days' notice if the other has a change in Control", second: { section: "7.3.1", excerpt: "the other side may terminate on 30 days' notice" } }),
    t({ id: "notice-30", kind: "period", statement: "termination is on 30 days' notice", sections: ["7.3.1"], period: { n: 30, unit: "day", from: [["notice"]] }, audit: "terminate on 30 days' notice", second: { section: "7.3.1", excerpt: "terminate on 30 days' notice" } }),
    t({ id: "objectionable", kind: "limit", statement: "only where the acquirer is objectionable (to the specified government or counterpart)", sections: ["7.3.1"], match: [["objection"]], audit: "to an objectionable acquirer", second: { section: "7.3.1", excerpt: "if the acquirer or successor can reasonably be believed objectionable" } }),
    t({ id: "board-unanimity", kind: "consequence", statement: "qualifying control transactions need board unanimity and the other shareholder's approval", sections: ["4.7"], match: [["unanim"]], audit: null, second: { section: "4.7", excerpt: "qualifying control transactions require unanimity of directors" } }),
  ],
  "REAL-C02-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without the other party's prior written consent", sections: ["12.9"], match: CONSENT, audit: "No assignment without the other parties' prior written consent", second: { section: "12.9", excerpt: "Either party needs the other party's prior written consent to assign." } }),
  ],
  "REAL-C03-rofr": [
    t({ id: "holder", kind: "holder", statement: "SMBC holds the right", sections: ["12.3"], match: [["smbc", "sumitomo"]], audit: "right to buy Partnership Interests a Partner proposes to sell to an SMBC Competitor (12.3)", second: { section: "12.3", excerpt: "SMBC gets the first opportunity to buy all covered Partnership Interests" } }),
    t({ id: "competitor", kind: "limit", statement: "only on a proposed sale or transfer to an SMBC Competitor", sections: ["12.3"], match: [["competitor"]], audit: "a Partner proposes to sell to an SMBC Competitor", second: { section: "12.3", excerpt: "when a partner proposes a sale or transfer to an SMBC Competitor" } }),
    t({ id: "exercise-10", kind: "period", statement: "10 days to exercise, after delivery of written notice", sections: ["12.3"], period: { n: 10, unit: "day" }, audit: "10 days", second: { section: "12.3", excerpt: "SMBC has 10 days after delivery of written notice" } }),
    t({ id: "sale-180", kind: "period", statement: "the seller then has 180 days to sell on no better terms", sections: ["12.3"], period: { n: 180, unit: "day" }, audit: "180-day free-sale window", second: { section: "12.3", excerpt: "The seller then has 180 days after the election period to sell" } }),
    t({ id: "pre-ipo", kind: "limit", statement: "before the IPO and during the alliance", sections: ["12.3"], match: [["ipo", "public offering"]], audit: null, second: { section: "12.3", excerpt: "Before IPO and during the alliance" } }),
  ],
  "REAL-C03-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without the other parties' written consent", sections: ["Article XV/p2"], match: CONSENT, audit: "No assignment without the other parties' written consent", second: { section: "Article XV/p2", excerpt: "Assignment requires the written consent of the other parties" } }),
    t({ id: "subsidiary", kind: "exception", statement: "except to a subsidiary or controlled affiliate that succeeds to the Covered Businesses", sections: ["Article XV/p2"], match: [["subsidiar", "affiliate"]], audit: "except to a subsidiary or controlled affiliate succeeding to the Covered Businesses", second: { section: "Article XV/p2", excerpt: "except to a subsidiary or controlled affiliate that succeeds" } }),
  ],
  "REAL-C04-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Company (or its designee) holds the rights", sections: ["6.10/p2", "6.10/p4"], match: [["company", "designee"]], audit: "Company ROFO over 144 Sales", second: { section: "6.10/p2", excerpt: "The Company or designee can buy" } }),
    t({ id: "rule-144", kind: "trigger", statement: "a first offer on Rule 144 sales of a Threshold Block", sections: ["6.10", "6.10/p2"], match: [["144"]], audit: "ROFO over 144 Sales", second: { section: "6.10", excerpt: "non-Permitted Rule 144 sale of a Threshold Block" } }),
    t({ id: "rofo-deadline", kind: "period", statement: "the first-offer purchase notice is due by 8:00 a.m. New York time on the proposed sale day", sections: ["6.10/p2"], match: [["8:00", "8 ?a\\.?m"]], audit: "purchase notice by 8:00 a.m. New York time on the proposed sale day", second: { section: "6.10/p2", excerpt: "no later than 8:00 a.m. New York time on the proposed sale business day" } }),
    t({ id: "competitor", kind: "limit", statement: "a first refusal on block transfers to the specified competitor", sections: ["6.10/p3"], match: [["competitor"]], audit: "ROFR over block sales to competitors", second: { section: "6.10/p3", excerpt: "transfer to the specified competitor or affiliate" } }),
    t({ id: "rofr-3bd", kind: "period", statement: "3 business days to elect after receipt of the sale notice", sections: ["6.10/p4"], period: { n: 3, unit: "business_day" }, audit: "purchase notice within 3 business days", second: { section: "6.10/p4", excerpt: "within three business days after receipt of the sale notice" } }),
  ],
  "REAL-C04-assignment": [
    t({ id: "consent", kind: "consent", statement: "neither party may assign without the other's express written consent", sections: ["8.4"], match: CONSENT, audit: "Neither party may assign without express written consent", second: { section: "8.4", excerpt: "without the other's express written consent" } }),
    t({ id: "permitted", kind: "exception", statement: "except Permitted Transfers", sections: ["8.4"], match: [["permitted"]], audit: "except Permitted Transfers", second: { section: "8.4", excerpt: "Except in connection with Permitted Transfers" } }),
    t({ id: "void", kind: "consequence", statement: "an unauthorised assignment is void", sections: ["8.4"], match: VOID, audit: "void otherwise", second: { section: "8.4", excerpt: "unauthorized transfers are void" } }),
  ],
  "REAL-C05-rofr": [
    t({ id: "holder", kind: "holder", statement: "the licensee (NEON) holds the right", sections: ["8"], match: [["neon", "licensee"]], audit: "Licensee ROFR", second: { section: "8", excerpt: "NEON as licensee can match" } }),
    t({ id: "trigger", kind: "trigger", statement: "a bona fide offer for the licensor's stock or assets", sections: ["8"], match: [["offer", "sale", "sell", "transfer"], ["stock", "asset", "share"]], audit: "on any bona fide offer for Licensor's stock or assets", second: { section: "8", excerpt: "a bona fide third-party offer for all or part of the licensor's stock or assets" } }),
    t({ id: "exercise-90", kind: "period", statement: "90 days after the Offering Notice", sections: ["8"], period: { n: 90, unit: "day", from: [["offering notice", "notice"]] }, audit: "90 days after the Offering Notice", second: { section: "8", excerpt: "within 90 days after the Offering Notice is given" } }),
    t({ id: "void", kind: "consequence", statement: "a sale that breaks the right is void", sections: ["8/p2"], match: VOID, audit: "non-complying sale void", second: { section: "8/p2", excerpt: "a violating transfer is void" } }),
    t({ id: "closing", kind: "period", statement: "closing on the later of the offer's date or 90 days after the exercise notice", sections: ["8"], match: [["clos"]], audit: null, second: { section: "8", excerpt: "Closing occurs on the later of the date in the offer notice or 90 days after the exercise notice." } }),
  ],
  "REAL-C05-change_of_control": [
    t({ id: "consent", kind: "consent", statement: "while the option exists the licensor may not merge, consolidate or sell substantially all assets without the licensee's consent", sections: ["8/p4"], match: CONSENT, audit: "Licensor may not merge, consolidate or sell substantially all assets without Licensee's consent", second: { section: "8/p4", excerpt: "the Licensor cannot merge, consolidate or sell all or substantially all its assets without the Licensee's prior written consent" } }),
    t({ id: "sole-stockholder", kind: "limit", statement: "Skunkware must remain the sole stockholder", sections: ["8/p4"], match: [["sole"]], audit: "Skunkware must remain sole stockholder", second: { section: "8/p4", excerpt: "Skunkware must remain the sole shareholder" } }),
    t({ id: "rofr-90", kind: "period", statement: "a sale of the licensor's stock or assets triggers the 90-day first refusal", sections: ["8"], period: { n: 90, unit: "day" }, audit: "triggers the 90-day ROFR", second: { section: "8", excerpt: "first goes to NEON, with 90 days from giving the Offering Notice" } }),
    t({ id: "void", kind: "consequence", statement: "a sale that breaks the first refusal is void", sections: ["8/p2"], match: VOID, audit: "a non-complying sale is void", second: { section: "8/p2", excerpt: "Violation of the ROFR makes the transfer void." } }),
    t({ id: "option", kind: "consequence", statement: "NEON's separate option over all stock or all assets", sections: ["8/p3"], match: [["option"]], audit: null, second: { section: "8/p3", excerpt: "NEON's separate option covers all stock or all assets" } }),
  ],
  "REAL-C06-rofr": [
    t({ id: "holder", kind: "holder", statement: "Pretzel Time (the franchisor) holds the right", sections: ["16/p8"], match: [["pretzel", "franchisor"]], audit: "Pretzel Time ROFR", second: { section: "16/p8", excerpt: "Pretzel Time can match" } }),
    t({ id: "trigger", kind: "trigger", statement: "a bona fide offer for (a proposed sale of) the Agreement, an ownership interest or the Unit", sections: ["16/p7"], match: [["offer", "sale", "sell", "transfer"]], audit: "on any bona fide offer for the Agreement, an Ownership Interest or the Unit", second: { section: "16/p7", excerpt: "obtain a bona fide executed written offer" } }),
    t({ id: "exercise-60", kind: "period", statement: "60 days from delivery of the copy of the offer", sections: ["16/p8"], period: { n: 60, unit: "day", from: [["offer", "copy"]] }, audit: "60 days from delivery of the offer", second: { section: "16/p8", excerpt: "within 60 days of delivery of the exact offer copy" } }),
    t({ id: "sale-120", kind: "period", statement: "a sale not completed within 120 days revives the right", sections: ["16/p9"], period: { n: 120, unit: "day" }, audit: "then 120 days to close on the same terms", second: { section: "16/p9", excerpt: "A sale not completed within 120 days of offer delivery" } }),
    t({ id: "revive-30", kind: "period", statement: "Pretzel Time then has another 30 days", sections: ["16/p9"], period: { n: 30, unit: "day" }, audit: "else the right revives for 30 days", second: { section: "16/p9", excerpt: "gives Pretzel Time another 30 days" } }),
  ],
  "REAL-C06-assignment": [
    t({ id: "franchisor-free", kind: "exception", statement: "Pretzel Time may transfer the agreement freely", sections: ["16"], match: FRANCHISOR_FREE("pretzel time"), audit: "Pretzel Time may transfer the Agreement freely", second: { section: "16", excerpt: "Pretzel Time can transfer freely" } }),
    t({ id: "approval", kind: "consent", statement: "the franchisee and owners need Pretzel Time's prior written approval", sections: ["16/p2"], match: CONSENT, audit: "may not Transfer without Pretzel Time's prior written approval", second: { section: "16/p2", excerpt: "Franchisee transfers require Pretzel Time's prior written approval" } }),
    t({ id: "void", kind: "consequence", statement: "an unapproved transfer is void", sections: ["16/p2"], match: VOID, audit: "void otherwise", second: { section: "16/p2", excerpt: "an unauthorized transfer is void and a breach" } }),
    t({ id: "reasonable", kind: "limit", statement: "approval is not unreasonably withheld if the conditions are met", sections: ["16/p2"], match: [["unreasonabl", "reasonabl"]], audit: "approval not unreasonably withheld if conditions are met", second: { section: "16/p2", excerpt: "Approval cannot be unreasonably withheld" } }),
    t({ id: "own-corporation", kind: "exception", statement: "transfer to the franchisee's own wholly owned operating corporation", sections: ["16/p5"], match: [["corporation"]], audit: null, second: { section: "16/p5", excerpt: "transfer the agreement to its exclusively unit-operating and fully owned and controlled corporation" } }),
  ],
  "REAL-C06-change_of_control": [
    t({ id: "is-transfer", kind: "trigger", statement: "a merger or consolidation or a transfer of a controlling interest is a Transfer", sections: ["1/p5"], match: [["merger", "consolidat", "controlling"]], audit: "A merger or consolidation of Franchisee and a transfer of a Controlling Interest are Transfers", second: { section: "1/p5", excerpt: "Transfer includes a controlling interest, a merger or consolidation" } }),
    t({ id: "approval", kind: "consent", statement: "it needs Pretzel Time's prior written approval", sections: ["16/p2"], match: CONSENT, audit: "they need Pretzel Time's approval", second: { section: "16/p2", excerpt: "Pretzel Time must approve in writing in advance" } }),
    t({ id: "void", kind: "consequence", statement: "an unapproved transfer is void", sections: ["16/p2"], match: VOID, audit: "void otherwise (17.B)", second: { section: "16/p2", excerpt: "unauthorized transfers are void" } }),
    t({ id: "majority-stock", kind: "limit", statement: "majority stock of a corporate franchisee may not be sold without consent", sections: ["16/p6"], match: [["majority"]], audit: "majority stock of a corporate franchisee may not be sold without consent", second: { section: "16/p6", excerpt: "Transfers of a corporate franchisee's majority stock require prior written consent." } }),
    t({ id: "rofr", kind: "consequence", statement: "Pretzel Time's first refusal applies", sections: ["16/p8"], match: ROFR, audit: "the ROFR applies", second: { section: "16/p8", excerpt: "Pretzel Time can exercise its matching right within 60 days" } }),
  ],
  "REAL-C07-rofr": [
    t({ id: "holder", kind: "holder", statement: "BKC (or its designee) holds the option", sections: ["15.4.1"], match: [["bkc", "burger king", "franchisor"]], audit: "BKC prior option", second: { section: "15.4.1", excerpt: "BKC or its designee may match" } }),
    t({ id: "trigger", kind: "trigger", statement: "a bona fide offer for all or substantially all assets or a majority of voting stock (including a merger)", sections: ["15.4.1"], match: [["substantially all", "majority", "merger"]], audit: "on a bona fide offer for all or substantially all assets or majority voting stock (incl. merger)", second: { section: "15.4.1", excerpt: "a bona fide third-party offer for all or substantially all restaurant assets or a majority of voting stock" } }),
    t({ id: "exercise-20bd", kind: "period", statement: "20 business days after the notice and all requested information", sections: ["15.4.1"], period: { n: 20, unit: "business_day", from: [["information", "info"]] }, audit: "20 business days after notice and requested information", second: { section: "15.4.1", excerpt: "The 20-business-day period runs after receipt of the offer notice and all reasonably requested information." } }),
    t({ id: "silence", kind: "consequence", statement: "silence is a rejection", sections: ["15.4.1"], match: [["silen", "no response", "does not respond", "fails? to (respond|exercise|reply)"]], audit: "silence = rejection", second: { section: "15.4.1", excerpt: "Silence rejects." } }),
    t({ id: "consent-after", kind: "consent", statement: "a sale to the offeror after rejection still needs BKC's consent", sections: ["15.4.1", "15.4.4"], match: CONSENT, audit: "then sale to the offeror with BKC consent", second: { section: "15.4.1", excerpt: "subject to BKC approval" } }),
    t({ id: "sale-90", kind: "period", statement: "after rejection the franchisee has 90 days to sell on the offered terms", sections: ["15.4.1"], period: { n: 90, unit: "day" }, audit: null, second: { section: "15.4.1", excerpt: "After rejection the franchisee has 90 days to sell on the offered terms" } }),
  ],
  "REAL-C07-assignment": [
    t({ id: "consent", kind: "consent", statement: "the franchisee may not transfer without BKC's prior written consent", sections: ["15.1"], match: CONSENT, audit: "Franchisee may not transfer without BKC's prior written consent (15.1)", second: { section: "15.1", excerpt: "without prior written consent from an authorized BKC officer" } }),
    t({ id: "bkc-assign", kind: "exception", statement: "BKC may assign to an acquirer of its business", sections: ["15.9"], match: [["acquir"]], audit: "BKC may assign to an acquirer of its business (15.9)", second: { section: "15.9", excerpt: "BKC can assign to an acquirer of its Burger King business" } }),
    t({ id: "principals", kind: "consent", statement: "Principals may not transfer their equity without consent", sections: ["15.2"], match: [["principal"]], audit: "nor Principals their equity (15.2)", second: null }),
  ],
  "REAL-C07-change_of_control": [
    t({ id: "trigger", kind: "trigger", statement: "a sale of substantially all assets or majority voting stock, or a merger", sections: ["15.4.1"], match: [["substantially all", "majority", "merger"]], audit: "A sale of substantially all assets or majority voting stock, or a merger", second: { section: "15.4.1", excerpt: "A bona fide substantially-all restaurant asset or majority voting-stock offer, including a merger" } }),
    t({ id: "option-20bd", kind: "period", statement: "it triggers BKC's option, exercisable within 20 business days", sections: ["15.4.1"], period: { n: 20, unit: "business_day" }, audit: "triggers BKC's 20-business-day option", second: { section: "15.4.1", excerpt: "exercisable within 20 business days after notice" } }),
    t({ id: "consent", kind: "consent", statement: "transfers need BKC's prior written consent", sections: ["15.1"], match: CONSENT, audit: "transfers need consent (15.1, 15.2)", second: { section: "15.1", excerpt: "require prior written BKC officer consent" } }),
    t({ id: "principals", kind: "consent", statement: "a Principal's equity disposition needs the same consent", sections: ["15.2"], match: [["principal", "owner", "equity"]], audit: "transfers need consent (15.1, 15.2)", second: { section: "15.2", excerpt: "A Principal needs the same prior written consent for a direct or indirect equity disposition" } }),
    t({ id: "conditions", kind: "limit", statement: "on reasonable conditions", sections: ["15.5", "15.5.1"], match: [["condition"]], audit: "on reasonable conditions (15.5, 15.5.1)", second: null }),
  ],
  "REAL-C08-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without consent by default", sections: ["15.2"], match: CONSENT, audit: "No assignment without consent", second: { section: "15.2", excerpt: "Mutual consent is the default for assignment or delegation" } }),
    t({ id: "sanofi-affiliates", kind: "exception", statement: "Sanofi may assign to its Affiliates without consent", sections: ["15.2"], match: [["sanofi"], ["affiliate"]], audit: "except Sanofi to Affiliates", second: { section: "15.2", excerpt: "Sanofi may assign in whole or part to its affiliates without consent" } }),
    t({ id: "revmed-affiliates", kind: "exception", statement: "RevMed may assign to its Affiliates with consent not unreasonably withheld", sections: ["15.2"], match: [["revmed", "revolution"], ["affiliate"], ["unreasonabl", "reasonabl", "qualified"]], audit: "RevMed to Affiliates with consent not unreasonably withheld", second: { section: "15.2", excerpt: "RevMed needs qualified Sanofi consent for its affiliate assignments" } }),
    t({ id: "successor", kind: "exception", statement: "either party may assign to a successor on a change of control or sale of substantially all assets", sections: ["15.2"], match: [["successor", "change of control", "substantially all", "merger", "acqui"]], audit: "either party to a successor on a Change of Control or sale of substantially all assets", second: { section: "15.2", excerpt: "Either may assign the whole agreement without consent to a qualifying successor" } }),
    t({ id: "void", kind: "consequence", statement: "nonconforming assignments are void", sections: ["15.2/p2"], match: VOID, audit: null, second: { section: "15.2/p2", excerpt: "Nonconforming assignments are void" } }),
  ],
  "REAL-C08-change_of_control": [
    t({ id: "notify", kind: "trigger", statement: "RevMed must notify Sanofi of a change of control", sections: ["12.2"], match: [["notif", "notice"]], audit: "RevMed must notify Sanofi of a Change of Control", second: { section: "12.2", excerpt: "RevMed must notify Sanofi in writing" } }),
    t({ id: "terminate", kind: "consequence", statement: "Sanofi may terminate the agreement", sections: ["12.2"], match: [["terminat"]], audit: "Sanofi may terminate", second: { section: "12.2", excerpt: "Sanofi can terminate the entire agreement by written notice" } }),
    t({ id: "redacted", kind: "limit", statement: "the period to terminate is redacted", sections: ["12.2"], match: [["redact", "\\[\\*\\*\\*\\]", "\\*\\*\\*", "omitted", "confidential", "not (stated|given|specified|disclosed)", "unspecified"]], audit: "within [***]", second: { section: "12.2", excerpt: "within a redacted period from the effective date" } }),
    t({ id: "alternative", kind: "consequence", statement: "or Sanofi may elect the alternative", sections: ["12.2"], match: [["alternative", "instead", "elect"]], audit: "or choose the alternative", second: { section: "12.2", excerpt: "or elect a redacted alternative" } }),
    t({ id: "assign-successor", kind: "consequence", statement: "either party may assign to its successor without consent", sections: ["15.2"], match: [["assign"]], audit: "either party may assign to its successor without consent (15.2)", second: { section: "15.2", excerpt: "RevMed can assign in full without consent on a qualifying control change" } }),
    t({ id: "royalties", kind: "consequence", statement: "royalties end on a Sanofi change of control after termination", sections: ["12.3"], match: [["royalt"]], audit: "royalties end on a Sanofi Change of Control after termination (12.3)", second: null }),
  ],
  "REAL-C09-rofr": [
    t({ id: "holder", kind: "holder", statement: "the other parties hold the right, pro rata", sections: ["para-19"], match: [["other"]], audit: "must first offer its JVC shares to the others pro rata", second: { section: "para-19", excerpt: "must offer them in writing to the others pro rata" } }),
    t({ id: "lockup", kind: "period", statement: "only after the five-year lock-up", sections: ["para-19"], period: { n: 5, unit: "year" }, audit: "After the 5-year lock-up", second: { section: "para-19", excerpt: "After five years from allotment" } }),
    t({ id: "pro-rata", kind: "limit", statement: "pro rata", sections: ["para-19"], match: [["pro rata", "pro-rata", "proportion"]], audit: "to the others pro rata", second: { section: "para-19", excerpt: "to the others pro rata" } }),
    t({ id: "accept-3w", kind: "period", statement: "acceptance within three weeks", sections: ["para-19"], period: { n: 3, unit: "week" }, audit: "acceptance within three weeks", second: { section: "para-19", excerpt: "within three weeks after receipt" } }),
    t({ id: "over-allotment", kind: "consequence", statement: "if one declines, the other may buy all the offered shares", sections: ["para-20"], match: [["over-?allot", "remain", "the rest", "all (of )?the offered", "all offered", "declin", "other transferee"]], audit: "over-allotment", second: { section: "para-20", excerpt: "If one offeree declines in whole or part, the other can buy all offered shares." } }),
    t({ id: "third-party", kind: "consequence", statement: "then a sale to a third party on no better terms", sections: ["para-20"], match: [["third"]], audit: "then sale to a third party on no better terms", second: { section: "para-20", excerpt: "a third-party sale cannot be on more favorable terms" } }),
  ],
  "REAL-C10-rofr": [
    t({ id: "holder", kind: "holder", statement: "the franchisor (The Joint Corp.) holds the right", sections: ["14.6"], match: [["franchisor", "joint corp", "company"]], audit: "Franchisor ROFR", second: { section: "14.6", excerpt: "The Joint Corp. can match" } }),
    t({ id: "trigger", kind: "trigger", statement: "on any transfer of an Interest", sections: ["14.6"], match: [["transfer", "sale", "sell"]], audit: "on any Transfer of an Interest", second: { section: "14.6", excerpt: "a covered franchisee or Principal Owner transfer of any Interest" } }),
    t({ id: "exercise-15", kind: "period", statement: "15 days after the last delivery of the offer and requested documents", sections: ["14.6"], period: { n: 15, unit: "day", from: [["offer", "document", "deliver"]] }, audit: "notice within 15 days of last delivery of the offer and documents", second: { section: "14.6", excerpt: "within 15 days after last delivery of the offer and requested documents" } }),
    t({ id: "info-5", kind: "period", statement: "information requests within five days of receiving the offer", sections: ["14.6"], period: { n: 5, unit: "day" }, audit: null, second: { section: "14.6", excerpt: "information requests are due within five days from offer receipt" } }),
  ],
  "REAL-C10-assignment": [
    t({ id: "franchisor-free", kind: "exception", statement: "the franchisor may transfer freely", sections: ["14.3"], match: FRANCHISOR_FREE("the joint corp\\.?|joint corp"), audit: "Franchisor may transfer freely (14.3)", second: { section: "14.3", excerpt: "The Joint Corp. may freely transfer the agreement." } }),
    t({ id: "approval", kind: "consent", statement: "the franchisee needs advance written approval", sections: ["14.3"], match: CONSENT, audit: "without advance written approval", second: { section: "14.3", excerpt: "require advance written approval" } }),
    t({ id: "threshold-75", kind: "limit", statement: "where the Principal Owners would fall below 75%", sections: ["14.3"], match: [["75"]], audit: "where Principal Owners would fall below 75%", second: { section: "14.3", excerpt: "if the listed Principal Owners would fall below 75%" } }),
    t({ id: "conditions", kind: "limit", statement: "approval on the 14.5 conditions", sections: ["14.5"], match: [["condition", "unreasonabl"]], audit: "on the 14.5 conditions", second: { section: "14.5", excerpt: "approval will not be unreasonably withheld" } }),
  ],
  "REAL-C10-change_of_control": [
    t({ id: "is-transfer", kind: "trigger", statement: "a merger, consolidation or change in ownership is a Transfer", sections: ["14.3"], match: [["merger", "consolidat"]], audit: "A merger or consolidation or change in ownership is a Transfer", second: { section: "14.3", excerpt: "Merger, consolidation, equity issuance and other ownership-changing events are transfers." } }),
    t({ id: "approval", kind: "consent", statement: "it needs advance written approval", sections: ["14.3"], match: CONSENT, audit: "a Transfer needing approval", second: { section: "14.3", excerpt: "Advance written approval is required" } }),
    t({ id: "threshold-75", kind: "limit", statement: "if the Principal Owners would fall below 75%", sections: ["14.3"], match: [["75"]], audit: "if Principal Owners fall below 75%", second: { section: "14.3", excerpt: "when the listed Principal Owners would fall below 75%" } }),
    t({ id: "conveys-nothing", kind: "consequence", statement: "an unapproved transfer conveys nothing", sections: ["14.3"], match: [["convey", "no rights", "breach", "void"]], audit: "unapproved Transfer is a breach and conveys nothing", second: { section: "14.3", excerpt: "an unauthorized transfer conveys no rights" } }),
    t({ id: "conditions", kind: "limit", statement: "a controlling-interest transfer must meet the 14.5 conditions", sections: ["14.5"], match: [["condition"]], audit: "conditions for a controlling-interest transfer (14.5)", second: { section: "14.5", excerpt: "must satisfy the applicable approval conditions" } }),
  ],
  "REAL-C11-rofr": [
    t({ id: "holder", kind: "holder", statement: "the franchisor (Pizza Fusion, or its designee) holds the right", sections: ["14.7"], match: [["franchisor", "pizza fusion", "designee"]], audit: "Franchisor ROFR", second: { section: "14.7", excerpt: "Pizza Fusion franchisor or its designee can match" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days after the 14.2 notice", sections: ["14.7"], period: { n: 30, unit: "day", from: NOTICE }, audit: "notice within 30 days after the 14.2 notice", second: { section: "14.7", excerpt: "within 30 days of receipt of the notice specified in section 14.2" } }),
    t({ id: "same-terms", kind: "limit", statement: "on the same economic terms", sections: ["14.7"], match: [["same"]], audit: "same economic terms", second: { section: "14.7", excerpt: "the same economic sale terms" } }),
    t({ id: "exclusions", kind: "exception", statement: "not for transfers to an owners' entity or listed family members", sections: ["14.7"], match: [["family", "exclu", "except", "not appl", "does not apply"]], audit: "not for transfers to an entity under 14.5 or to listed family members", second: { section: "14.7", excerpt: "specified family and convenience-of-ownership entity transfers are excluded" } }),
  ],
  "REAL-C11-assignment": [
    t({ id: "franchisor-free", kind: "exception", statement: "the franchisor may assign freely", sections: ["13"], match: FRANCHISOR_FREE("pizza fusion"), audit: "Franchisor may assign freely (13)", second: { section: "13", excerpt: "Franchisor may transfer or delegate all or part of its rights or obligations without franchisee consent" } }),
    t({ id: "consent", kind: "consent", statement: "the franchisee and owners need prior written consent", sections: ["13", "14.2"], match: CONSENT, audit: "franchisee and Owners may not Transfer without prior written consent (14.2)", second: { section: "13", excerpt: "Franchisee or owners need prior written consent" } }),
  ],
  "REAL-C11-change_of_control": [
    t({ id: "consent", kind: "consent", statement: "a transfer of ownership interests that changes control of the franchisee needs prior written consent", sections: ["13"], match: CONSENT, audit: "needs prior written consent", second: { section: "13", excerpt: "requires prior written consent" } }),
    t({ id: "conditions", kind: "limit", statement: "and must meet the transfer conditions", sections: ["13/p2"], match: [["condition"]], audit: "must meet 14.3's conditions", second: { section: "13/p2", excerpt: "Entire-business conditions include" } }),
    t({ id: "void", kind: "consequence", statement: "a nonconforming transfer is void", sections: ["14.7"], match: VOID, audit: "non-conforming Transfer void (14.7)", second: { section: "14.7", excerpt: "Nonconforming transfers are void" } }),
    t({ id: "notice-60", kind: "period", statement: "at least 60 days from written notice", sections: ["13"], period: { n: 60, unit: "day" }, audit: null, second: { section: "13", excerpt: "with a 60-day minimum from receipt of written notice" } }),
  ],
  "REAL-C12-rofr": [
    t({ id: "holder", kind: "holder", statement: "the franchisor (BW-3) holds the right", sections: ["XX"], match: [["franchisor", "bw-?3", "buffalo"]], audit: "Franchisor ROFR", second: { section: "XX", excerpt: "BW-3 can match" } }),
    t({ id: "trigger", kind: "trigger", statement: "on a sale of the restaurant, its assets or a controlling interest", sections: ["XX"], match: [["restaurant", "asset", "controlling"]], audit: "on a sale of the Restaurant, its assets or a controlling interest", second: { section: "XX", excerpt: "a bona fide executed written offer for the restaurant, its assets or a controlling interest" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days from delivery of the offer", sections: ["XX"], period: { n: 30, unit: "day", from: [["offer", "deliver"]] }, audit: "30 days from delivery of the offer", second: { section: "XX", excerpt: "within 30 days of delivery of the offer to BW-3" } }),
    t({ id: "revive-6m", kind: "period", statement: "the right returns if the third-party sale is not made within six months", sections: ["XX"], period: { n: 6, unit: "month" }, audit: "revives if not accepted within six months", second: { section: "XX", excerpt: "must occur within six months of the date of the offer or the ROFR returns" } }),
    t({ id: "controlling-49", kind: "limit", statement: "a 49% or greater ownership change is controlling", sections: ["XVIII/p3"], match: [["49"]], audit: null, second: { section: "XVIII/p3", excerpt: "A 49% or greater ownership change" } }),
  ],
  "REAL-C12-assignment": [
    t({ id: "franchisor-free", kind: "exception", statement: "the franchisor may assign", sections: ["XVIII"], match: FRANCHISOR_FREE("bw-?3"), audit: "Franchisor may assign", second: { section: "XVIII", excerpt: "BW-3 can assign the agreement and its rights." } }),
    t({ id: "consent", kind: "consent", statement: "the franchisee may not transfer without prior written consent", sections: ["XVIII"], match: CONSENT, audit: "franchisee may not Transfer without prior written consent", second: { section: "XVIII", excerpt: "need BW-3's prior written consent" } }),
    t({ id: "not-withheld", kind: "limit", statement: "consent is not withheld if the conditions are met", sections: ["XVIII"], match: [["withh", "condition", "requirement"]], audit: "not withheld if conditions are met", second: { section: "XVIII", excerpt: "Consent cannot be withheld if the stated requirements are satisfied." } }),
  ],
  "REAL-C12-change_of_control": [
    t({ id: "is-transfer", kind: "trigger", statement: "a merger, consolidation or share exchange is a Transfer needing consent", sections: ["XVIII"], match: [["merger", "consolidat", "share exchange"]], audit: "Merger, consolidation or share exchange is a Transfer needing consent", second: { section: "XVIII", excerpt: "Mergers, consolidations, share exchanges" } }),
    t({ id: "consent", kind: "consent", statement: "it needs prior written consent", sections: ["XVIII"], match: CONSENT, audit: "a Transfer needing consent", second: { section: "XVIII", excerpt: "subject to BW-3's prior written consent" } }),
    t({ id: "controlling-49", kind: "limit", statement: "a change of 49% or more of ownership is a controlling-interest transfer", sections: ["XVIII/p3"], match: [["49"]], audit: "a change of 49% or more of ownership", second: { section: "XVIII/p3", excerpt: "A direct or indirect 49% or greater change" } }),
    t({ id: "three-years", kind: "period", statement: "aggregated over three years", sections: ["XVIII/p3"], period: { n: 3, unit: "year" }, audit: "within 3 years", second: { section: "XVIII/p3", excerpt: "aggregated over three years" } }),
    t({ id: "rofr", kind: "consequence", statement: "the franchisor's first refusal applies", sections: ["XX"], match: ROFR, audit: "the ROFR applies (XX)", second: { section: "XX", excerpt: "BW-3 can match within 30 days of delivery of the offer" } }),
    t({ id: "fee", kind: "consequence", statement: "a transfer fee applies", sections: ["XVIII/p3"], match: [["fee"]], audit: "subject to consent, ROFR and fee", second: { section: "XVIII/p3", excerpt: "invokes consent, ROFR and transfer fee" } }),
  ],
  "REAL-C13-rofr": [
    t({ id: "holder", kind: "holder", statement: "AIRSOPURE (the franchisor) holds the right", sections: ["12.03"], match: [["airsopure", "franchisor"]], audit: "AIRSOPURE ROFR", second: { section: "12.03", excerpt: "AIRSOPURE can match" } }),
    t({ id: "trigger", kind: "trigger", statement: "on a bona fide offer for the Center and franchise, or the franchisee's stock", sections: ["12.03"], match: [["offer", "sale", "sell"]], audit: "on a sale of the Center and franchise or stock", second: { section: "12.03", excerpt: "a bona fide written offer for the center and franchise rights/licence" } }),
    t({ id: "exercise-15", kind: "period", statement: "15 days after written notice of the offer's terms", sections: ["12.03"], period: { n: 15, unit: "day", from: NOTICE }, audit: "within 15 days after written notice", second: { section: "12.03", excerpt: "by 15 days after receipt of written notice of the terms" } }),
    t({ id: "thirty-day", kind: "period", statement: "the same clause also refers to a 30-day period of nonexercise", sections: ["12.03"], period: { n: 30, unit: "day" }, audit: "within the thirty day period", second: { section: "12.03", excerpt: "Another sentence refers to nonexercise within 30 days before sale can proceed." } }),
  ],
  "REAL-C13-assignment": [
    t({ id: "consent", kind: "consent", statement: "the franchisee may not transfer any interest without prior written consent", sections: ["12.02"], match: CONSENT, audit: "Franchisee may not transfer any interest without prior written consent", second: { section: "12.02", excerpt: "The franchisee needs prior written AIRSOPURE consent" } }),
    t({ id: "void", kind: "consequence", statement: "a transfer without consent is void", sections: ["12.02"], match: VOID, audit: "void otherwise (12.02)", second: { section: "12.02", excerpt: "Violation is void and a material breach." } }),
    t({ id: "franchisor-free", kind: "exception", statement: "AIRSOPURE may assign freely", sections: ["12.01"], match: FRANCHISOR_FREE("airsopure"), audit: "AIRSOPURE may assign freely (12.01)", second: { section: "12.01", excerpt: "AIRSOPURE may assign any or all agreement rights or obligations to any person or entity." } }),
    t({ id: "reasonable", kind: "limit", statement: "consent is not unreasonably withheld where the conditions are met", sections: ["12.02"], match: [["unreasonabl"]], audit: null, second: { section: "12.02", excerpt: "Consent cannot be unreasonably withheld where the listed conditions are met" } }),
  ],
  "REAL-C14-assignment": [
    t({ id: "consent", kind: "consent", statement: "no sale or transfer of a joint-venture interest without the other's consent", sections: ["12"], match: CONSENT, audit: "No sale or transfer of a JV interest, and no successor or assignee becomes a Joint Venturer, without the other's consent", second: { section: "12", excerpt: "A joint venturer needs the other's consent to sell, transfer or encumber a venture interest" } }),
    t({ id: "successor", kind: "limit", statement: "no successor or assignee becomes a joint venturer without consent", sections: ["12"], match: [["successor", "assignee"]], audit: "no successor or assignee becomes a Joint Venturer", second: { section: "12", excerpt: "confer joint-venturer status on a successor or assignee" } }),
  ],
  "REAL-C15-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without the other party's prior written approval", sections: ["Article 8/p2"], match: CONSENT, audit: "No assignment without the other party's prior written approval", second: { section: "Article 8/p2", excerpt: "either side needs the other's prior written approval to assign" } }),
    t({ id: "void", kind: "consequence", statement: "an unauthorised transfer is void", sections: ["Article 8/p2"], match: VOID, audit: "void otherwise (8.5)", second: { section: "Article 8/p2", excerpt: "An unauthorized transfer is void." } }),
  ],
  "REAL-C15-change_of_control": [
    t({ id: "terminate", kind: "consequence", statement: "either party may terminate", sections: ["6.2/p2"], match: [["terminat"]], audit: "Either party may terminate", second: { section: "6.2/p2", excerpt: "Either party may elect in writing to terminate" } }),
    t({ id: "trigger", kind: "trigger", statement: "if the other's assets are transferred, sold or liquidated, or its ownership or operations materially change", sections: ["6.2/p2"], match: [["substantially all", "asset", "ownership"]], audit: "if all or substantially all assets of the other are transferred, sold or liquidated, or its ownership or operations materially change", second: { section: "6.2/p2", excerpt: "when the other transfers, sells or liquidates all or substantially all assets, dissolves, or changes ownership or operations materially" } }),
  ],
  "REAL-C16-assignment": [
    t({ id: "economic", kind: "exception", statement: "a member may assign its economic rights", sections: ["para-10"], match: [["economic", "distribution", "profit"]], audit: "A Member may assign economic rights", second: { section: "para-10", excerpt: "Members may assign proprietary assets and distribution interests as economic rights only." } }),
    t({ id: "all-members", kind: "consent", statement: "assigning member status needs the consent of all remaining members", sections: ["para-10"], match: [["consent", "approv"], ["all (the )?(remaining |other )?members", "remaining members", "unanim"]], audit: "assigning Member status needs consent of all remaining Members", second: { section: "para-10", excerpt: "Transfer of member status with management and voting rights requires consent of all remaining members." } }),
  ],
  "REAL-C17-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without the other party's prior written consent", sections: ["6"], match: CONSENT, audit: "No assignment without the other party's prior written consent", second: { section: "6", excerpt: "without the other's prior written consent" } }),
  ],
  "REAL-C18-assignment": [
    t({ id: "consent", kind: "consent", statement: "no assignment without the other party's prior written consent", sections: ["3.2"], match: CONSENT, audit: "No assignment without the other party's prior written consent", second: { section: "3.2", excerpt: "without the other party's prior written consent" } }),
  ],
  "REAL-E01-rofr": [
    t({ id: "company", kind: "holder", statement: "the Company holds the first right", sections: ["2.1"], match: [["company", "yext"]], audit: "Company ROFR", second: { section: "2.1", excerpt: "Yext may match" } }),
    t({ id: "company-15", kind: "period", statement: "the Company has 15 days after the Proposed Transfer Notice", sections: ["2.1"], period: { n: 15, unit: "day", from: [["transfer notice", "notice", "deliver"]] }, audit: "Company Notice within 15 days after the Proposed Transfer Notice", second: { section: "2.1", excerpt: "within 15 days after delivery of the Proposed Transfer Notice" } }),
    t({ id: "investors", kind: "holder", statement: "the Investors hold a secondary right", sections: ["2.1"], match: [["investor"]], audit: "Investors' Secondary Refusal Right", second: { section: "2.1", excerpt: "Investors may match for the remainder" } }),
    t({ id: "investors-10", kind: "period", statement: "the Investors have 10 days after the Company's deadline", sections: ["2.1"], period: { n: 10, unit: "day", from: [["compan", "secondary"]] }, audit: "within 10 days after the Company's deadline", second: { section: "2.1", excerpt: "within 10 days after the company's deadline to deliver its Secondary Notice" } }),
    t({ id: "tolling", kind: "limit", statement: "the periods are tolled by the amendment", sections: ["2.4", "6.18/p17"], match: [["toll", "extend", "impediment"]], audit: "periods tolled by the First Amendment (2.4)", second: { section: "6.18/p17", excerpt: "tolls stated periods" } }),
    t({ id: "over-allotment-10", kind: "period", statement: "fully exercising investors get another 10 days for unsubscribed shares", sections: ["2.1/p2"], period: { n: 10, unit: "day" }, audit: null, second: { section: "2.1/p2", excerpt: "Fully exercising investors get another 10 days" } }),
  ],
  "REAL-E01-cosale": [
    t({ id: "holder", kind: "holder", statement: "the Investors hold the right", sections: ["2.2"], match: [["investor"]], audit: "Investors' co-sale", second: { section: "2.2", excerpt: "Investors can join a nonexempt proposed Key Holder Transfer" } }),
    t({ id: "exercise-15", kind: "period", statement: "notice within 15 days after the Secondary Notice deadline", sections: ["2.2"], period: { n: 15, unit: "day", from: [["secondary"]] }, audit: "notice within 15 days after the Secondary Notice deadline", second: { section: "2.2", excerpt: "within 15 days after the Secondary Notice delivery deadline" } }),
    t({ id: "pro-rata", kind: "limit", statement: "pro rata", sections: ["2.2"], match: [["pro rata", "pro-rata", "proportion"]], audit: "pro rata (2.2)", second: { section: "2.2", excerpt: "pro rata on notice terms" } }),
  ],
  "REAL-E02-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Eligible Stockholders hold the right", sections: ["2.1"], match: [["eligible", "investor", "founder"]], audit: "Eligible Stockholders' ROFR", second: { section: "2.1", excerpt: "Eligible Stockholders can match" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days after the Proposed Transfer Notice (the Offer Period)", sections: ["2.1"], period: { n: 30, unit: "day", from: NOTICE }, audit: "within 30 days after the Proposed Transfer Notice", second: { section: "2.1", excerpt: "within 30 days after transfer-notice delivery" } }),
    t({ id: "undersubscription-10", kind: "period", statement: "10 days for the undersubscribed shares", sections: ["2.1/p2"], period: { n: 10, unit: "day" }, audit: "10-day undersubscription", second: { section: "2.1/p2", excerpt: "get 10 days after expiry of the Offer Period" } }),
    t({ id: "investors-founders", kind: "holder", statement: "Eligible Stockholders are the Investors and Founders", sections: ["1"], match: [["investor"], ["founder"]], audit: null, second: { section: "1", excerpt: "Eligible Stockholders are Investors and Founders." } }),
  ],
  "REAL-E02-cosale": [
    t({ id: "exercise-30", kind: "period", statement: "a Co-Sale Notice within the Offer Period: 30 days after the Proposed Transfer Notice", sections: ["2.1/p4", "2.1"], period: { n: 30, unit: "day" }, audit: "within the Offer Period, i.e. 30 days after the Proposed Transfer Notice", second: { section: "2.1", excerpt: "The Offer Period is 30 days after delivery of the Proposed Transfer Notice." } }),
    t({ id: "pro-rata", kind: "limit", statement: "pro rata: up to the same fraction of its holdings as the seller", sections: ["2.1/p4"], match: [["pro rata", "pro-rata", "proportion", "fraction", "same percentage"]], audit: "pro rata", second: { section: "2.1/p4", excerpt: "for up to the same fraction of its holdings as the seller" } }),
    t({ id: "holder", kind: "holder", statement: "an Investor that does not exercise its first refusal", sections: ["2.1/p4"], match: [["investor"]], audit: null, second: { section: "2.1/p4", excerpt: "An Investor that does not exercise its ROFR" } }),
  ],
  "REAL-E03-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Company (Turo) or its assignees holds the right", sections: ["5.3/p29"], match: [["company", "turo", "assignee"]], audit: "The Company (or its assignees) has a refusal right", second: { section: "5.3/p29", excerpt: "Turo or its assignees can match" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days after the notice becomes effective", sections: ["5.3/p29", "8.3.3/p16"], period: { n: 30, unit: "day", from: NOTICE }, audit: "30 days after the Notice is effective", second: { section: "5.3/p29", excerpt: "within 30 days after the transfer notice becomes effective" } }),
    t({ id: "sale-120", kind: "period", statement: "the holder may then sell within 120 days", sections: ["8.3.3/p17", "5.5"], period: { n: 120, unit: "day" }, audit: "holder may then sell within 120 days", second: { section: "8.3.3/p17", excerpt: "must close within 120 days of the notice" } }),
    t({ id: "vested-only", kind: "limit", statement: "in the early-exercise form the right covers Vested Shares only", sections: ["8.3.3/p16"], match: [["vested"]], audit: "one covers Vested Shares (notice under 10.2)", second: { section: "8.3.3/p16", excerpt: "covers Vested Shares only" } }),
  ],
  "REAL-E04-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Major Investors hold the right", sections: ["4.1"], match: [["major investor", "investor"]], audit: "Major Investors have a right of first offer", second: { section: "4.1", excerpt: "Adaptive must first offer covered New Securities to each Major Investor" } }),
    t({ id: "new-securities", kind: "limit", statement: "a right of first offer on New Securities the Company issues, not on transfers", sections: ["4.1"], match: [["new securities", "issu"]], audit: "on New Securities the Company issues", second: { section: "4.1", excerpt: "first offer covered New Securities" } }),
    t({ id: "exercise-20", kind: "period", statement: "20 days after the Offer Notice", sections: ["4.1"], period: { n: 20, unit: "day", from: [["offer notice", "notice"]] }, audit: "20 days after the Offer Notice", second: { section: "4.1", excerpt: "within 20 days after the Offer Notice is given" } }),
    t({ id: "over-allotment-10", kind: "period", statement: "then 10 days for the over-allotment", sections: ["4.1/p2"], period: { n: 10, unit: "day" }, audit: "then 10 days over-allotment", second: { section: "4.1/p2", excerpt: "have ten days after the company gives the shortfall notice" } }),
    t({ id: "sale-90", kind: "period", statement: "the Company may then sell the rest for 90 days", sections: ["4.1/p2"], period: { n: 90, unit: "day" }, audit: null, second: { section: "4.1/p2", excerpt: "for 90 days after the election periods" } }),
  ],
  "REAL-E04-cosale": [
    t({ id: "holder", kind: "holder", statement: "the Major Investors hold the right", sections: ["5.2"], match: [["major investor", "investor"]], audit: "Major Investors' co-sale", second: { section: "5.2", excerpt: "Major Investors may join" } }),
    t({ id: "exercise-15", kind: "period", statement: "notice within 15 days after the deadline for the Proposed Transfer Notice", sections: ["5.2"], period: { n: 15, unit: "day", from: [["deadline"]] }, audit: "notice within 15 days after the deadline for the Proposed Transfer Notice", second: { section: "5.2", excerpt: "within 15 days after the deadline for delivery of that notice" } }),
    t({ id: "notice-30", kind: "period", statement: "the seller's notice is due 30 days before closing", sections: ["5.2"], period: { n: 30, unit: "day", from: [["clos"]] }, audit: "(30 days before closing)", second: { section: "5.2", excerpt: "at least 30 days before closing" } }),
    t({ id: "pro-rata", kind: "limit", statement: "pro rata", sections: ["5.2"], match: [["pro rata", "pro-rata", "proportion"]], audit: null, second: { section: "5.2", excerpt: "pro rata on the offered terms" } }),
  ],
  "REAL-E05-rofr": [
    t({ id: "company", kind: "holder", statement: "the Company holds the first right", sections: ["2.1"], match: [["company", "receptos"]], audit: "Company ROFR", second: { section: "2.1", excerpt: "Receptos may match" } }),
    t({ id: "company-15", kind: "period", statement: "the Company has 15 days", sections: ["2.1"], period: { n: 15, unit: "day" }, audit: "Company ROFR within 15 days", second: { section: "2.1", excerpt: "within 15 days of Proposed Transfer Notice delivery" } }),
    t({ id: "investors", kind: "holder", statement: "the Investors hold a secondary right", sections: ["2.1/p2"], match: [["investor"]], audit: "Investors' secondary right", second: { section: "2.1/p2", excerpt: "Investors may match the unpurchased amount" } }),
    t({ id: "investors-10", kind: "period", statement: "the Investors have 10 days after the Company's deadline", sections: ["2.1/p2"], period: { n: 10, unit: "day", from: [["compan", "secondary"]] }, audit: "within 10 days after the Company's deadline", second: { section: "2.1/p2", excerpt: "within 10 days after the company deadline for Secondary Notice" } }),
  ],
  "REAL-E05-cosale": [
    t({ id: "exercise-15", kind: "period", statement: "notice within 15 days after the Secondary Notice deadline", sections: ["2.2"], period: { n: 15, unit: "day", from: [["secondary"]] }, audit: "Co-sale notice within 15 days after the Secondary Notice deadline", second: { section: "2.2", excerpt: "within 15 days after the Secondary Notice delivery deadline" } }),
    t({ id: "holder", kind: "holder", statement: "an Investor holds the right", sections: ["2.2"], match: [["investor"]], audit: null, second: { section: "2.2", excerpt: "An Investor may join" } }),
    t({ id: "pro-rata", kind: "limit", statement: "pro rata", sections: ["2.2"], match: [["pro rata", "pro-rata", "proportion"]], audit: null, second: { section: "2.2", excerpt: "pro rata, on the offered terms" } }),
  ],
  "REAL-E06-rofr": [
    t({ id: "company", kind: "holder", statement: "the Company holds the first right", sections: ["2.1"], match: [["company"]], audit: "Company ROFR within 15 days", second: { section: "2.1", excerpt: "Company can buy all or part" } }),
    t({ id: "company-15", kind: "period", statement: "the Company has 15 days", sections: ["2.1"], period: { n: 15, unit: "day" }, audit: "Company ROFR within 15 days", second: { section: "2.1", excerpt: "by notice within 15 days from Proposed Transfer Notice delivery" } }),
    t({ id: "class-a", kind: "holder", statement: "then the Class A majority holder", sections: ["2.1/p2"], match: [["class a"]], audit: "then the Class A majority holder", second: { section: "2.1/p2", excerpt: "Majority Class A holder has 15 days" } }),
    t({ id: "class-b", kind: "holder", statement: "then the Class B holders", sections: ["2.1/p2"], match: [["class b"]], audit: "the Class B holders", second: { section: "2.1/p2", excerpt: "Class B holders have 15 days" } }),
    t({ id: "later-15", kind: "period", statement: "15 days each after the prior deadline", sections: ["2.1/p2"], period: { n: 15, unit: "day", from: [["deadline", "secondary", "tertiary", "prior", "expir"]] }, audit: "15 days each after the prior deadline", second: { section: "2.1/p2", excerpt: "has 15 days from the company's Secondary Notice deadline" } }),
  ],
  "REAL-E06-cosale": [
    t({ id: "exercise-10", kind: "period", statement: "notice within 10 days after the Exercising Common B Holder Notice Period", sections: ["2.2"], period: { n: 10, unit: "day", from: [["class b", "common b", "b holder"]] }, audit: "Co-sale notice within 10 days after the Exercising Common B Holder Notice Period", second: { section: "2.2", excerpt: "within 10 days after the Exercising Common B Holder Notice Period expires" } }),
    t({ id: "holder", kind: "holder", statement: "the Investors hold the right", sections: ["2.2"], match: [["investor"]], audit: null, second: { section: "2.2", excerpt: "Investors may sell their pro rata share" } }),
  ],
  "REAL-E07-rofr": [
    t({ id: "company", kind: "holder", statement: "the Company holds the first right", sections: ["2.1"], match: [["company"]], audit: "Company ROFR within 15 days", second: { section: "2.1", excerpt: "Company may match" } }),
    t({ id: "company-15", kind: "period", statement: "the Company has 15 days", sections: ["2.1"], period: { n: 15, unit: "day" }, audit: "Company ROFR within 15 days", second: { section: "2.1", excerpt: "within 15 days after delivery of Proposed Transfer Notice" } }),
    t({ id: "investors", kind: "holder", statement: "the Investors hold a secondary right", sections: ["2.1/p2"], match: [["investor"]], audit: "Investors within 10 days", second: { section: "2.1/p2", excerpt: "Investors may match stock the company leaves" } }),
    t({ id: "investors-10", kind: "period", statement: "the Investors have 10 days after the Company's deadline", sections: ["2.1/p2"], period: { n: 10, unit: "day", from: [["compan", "secondary"]] }, audit: "Investors within 10 days after the Company's deadline", second: { section: "2.1/p2", excerpt: "within ten days after the Secondary Notice deadline" } }),
  ],
  "REAL-E07-cosale": [
    t({ id: "exercise-15", kind: "period", statement: "notice within 15 days after the Secondary Notice deadline", sections: ["2.2"], period: { n: 15, unit: "day", from: [["secondary"]] }, audit: "Co-sale notice within 15 days after the Secondary Notice deadline", second: { section: "2.2", excerpt: "within 15 days after the Secondary Notice delivery deadline" } }),
    t({ id: "holder", kind: "holder", statement: "the Investors hold the right", sections: ["2.2"], match: [["investor"]], audit: null, second: { section: "2.2", excerpt: "Investors may join pro rata" } }),
  ],
  "REAL-E09-rofr": [
    t({ id: "new-securities", kind: "limit", statement: "the Holders' right of first offer is on New Securities", sections: ["4.1"], match: [["new securities", "issu"]], audit: "Holders' right of first offer on New Securities", second: { section: "4.1", excerpt: "When Carbon Black proposes to offer or sell New Securities" } }),
    t({ id: "exercise-20", kind: "period", statement: "20 calendar days after mailing of the Offer Notice", sections: ["4.1"], period: { n: 20, unit: "day", from: [["offer notice", "notice", "mail"]] }, audit: "20 calendar days after mailing of the Offer Notice", second: { section: "4.1", excerpt: "within 20 calendar days after mailing of the Offer Notice" } }),
    t({ id: "over-allotment-10", kind: "period", statement: "then 10 days for the remainder", sections: ["4.1"], period: { n: 10, unit: "day" }, audit: "+10 days (4.1)", second: { section: "4.1", excerpt: "Fully exercising holders have ten days after receipt of the shortfall information" } }),
    t({ id: "employee-rofr", kind: "trigger", statement: "the Company keeps a first refusal on employee transfers", sections: ["5.3"], match: [["employee"]], audit: "the Company must keep a ROFR on employee transfers", second: { section: "5.3", excerpt: "Carbon Black retains a first refusal right over employee transfers" } }),
    t({ id: "until-ipo", kind: "limit", statement: "until the IPO", sections: ["5.3"], match: [["ipo", "public offering"]], audit: "until the IPO", second: { section: "5.3", excerpt: "until IPO" } }),
    t({ id: "no-period", kind: "limit", statement: "5.3 states no exercise period", sections: ["5.3"], match: [["no (stated |specified |per-transfer |election |exercise )*(period|deadline|time)", "not stat", "(does|do) not (state|specify|give)", "unspecified", "not specified", "silent"]], audit: "no period stated (5.3)", second: { section: "5.3", excerpt: "This clause gives no per-transfer election period" } }),
  ],
  "REAL-E10-rofr": [
    t({ id: "holders", kind: "holder", statement: "the ROFR Holders (Investors and Founders) hold the first right", sections: ["9/p4"], match: [["investor", "founder", "rofr holder"]], audit: "ROFR Holders (Investors and Founders)", second: { section: "9/p4", excerpt: "Each may buy its as-converted pro rata portion" } }),
    t({ id: "exercise-15bd", kind: "period", statement: "15 business days after delivery of the Transfer Notice", sections: ["9/p4"], period: { n: 15, unit: "business_day", from: NOTICE }, audit: "15 Business Days after delivery of the Transfer Notice", second: { section: "9/p4", excerpt: "within 15 business days after delivery to that ROFR Holder" } }),
    t({ id: "over-allotment-10bd", kind: "period", statement: "then 10 business days for the overallotment", sections: ["9/p5"], period: { n: 10, unit: "business_day" }, audit: "overallotment 10 Business Days", second: { section: "9/p5", excerpt: "have ten business days after the initial exercise period" } }),
    t({ id: "company", kind: "holder", statement: "the Company holds a secondary right", sections: ["9/p5"], match: [["company", "semrush"]], audit: "the Company's secondary ROFR", second: { section: "9/p5", excerpt: "the company may then take the remaining amount" } }),
    t({ id: "company-30", kind: "period", statement: "the Company has 30 days after the overallotment period", sections: ["9/p5"], period: { n: 30, unit: "day", from: [["over-?allot"]] }, audit: "within 30 days after the Overallotment Notice Period", second: { section: "9/p5", excerpt: "by notice within 30 days after the overallotment period" } }),
  ],
  "REAL-E11-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Corporation (Uber) or its assignees holds the right", sections: ["Article VIII/p11"], match: [["corporation", "company", "uber", "assignee"]], audit: "Corporation (or assignees) ROFR", second: { section: "Article VIII/p11", excerpt: "Uber or assignees can elect" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days after receipt of the notice", sections: ["Article VIII/p11"], period: { n: 30, unit: "day", from: NOTICE }, audit: "within 30 days after receipt of the Notice", second: { section: "Article VIII/p11", excerpt: "within 30 days after receipt" } }),
    t({ id: "sale-60", kind: "period", statement: "the holder may then sell within 60 days", sections: ["Article VIII/p12"], period: { n: 60, unit: "day" }, audit: "holder may sell within 60 days", second: { section: "Article VIII/p12", excerpt: "holder may sell to the named buyer at no lower price within 60 days from the notice date" } }),
  ],
  "REAL-E12-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Corporation (Facebook) or its assignees holds the right", sections: ["Article VIII/p6"], match: [["corporation", "company", "facebook", "assignee"]], audit: "Corporation (or assignees) ROFR", second: { section: "Article VIII/p6", excerpt: "Facebook or assignees may elect" } }),
    t({ id: "exercise-30", kind: "period", statement: "30 days after receipt of the notice", sections: ["Article VIII/p6"], period: { n: 30, unit: "day", from: NOTICE }, audit: "within 30 days after receipt of the Notice", second: { section: "Article VIII/p6", excerpt: "within 30 days after receipt" } }),
    t({ id: "sale-60", kind: "period", statement: "the holder may then sell within 60 days", sections: ["Article VIII/p6"], period: { n: 60, unit: "day" }, audit: "holder may sell within 60 days", second: { section: "Article VIII/p6", excerpt: "may close within 60 days of the notice date" } }),
  ],
  "REAL-E13-rofr": [
    t({ id: "holder", kind: "holder", statement: "the Corporation (Braze) or its assigns holds the option", sections: ["16/p14"], match: [["corporation", "company", "braze", "assign"]], audit: "Corporation (or assigns) option", second: { section: "16/p14", excerpt: "Braze or its assigns can buy" } }),
    t({ id: "exercise-15bd", kind: "period", statement: "15 business days after receipt of the notice", sections: ["16/p14"], period: { n: 15, unit: "business_day", from: NOTICE }, audit: "15 business days after receipt of the notice", second: { section: "16/p14", excerpt: "within 15 business days after receipt" } }),
    t({ id: "settle-30bd", kind: "period", statement: "settlement within 30 business days", sections: ["16/p14"], period: { n: 30, unit: "business_day" }, audit: "settlement within 30 business days", second: { section: "16/p14", excerpt: "settle within 30 business days" } }),
    t({ id: "ends", kind: "limit", statement: "the right ends on 1 July 2029 or at the IPO", sections: ["16/p15"], match: [["2029", "ipo", "public offering"]], audit: "ends 1 July 2029 or at the IPO", second: { section: "16/p15", excerpt: "the right ends at the earlier of July 1, 2029 or the first registered public common-stock offer" } }),
    t({ id: "sale-60", kind: "period", statement: "unsold shares may be sold elsewhere within 60 days", sections: ["16/p15"], period: { n: 60, unit: "day" }, audit: null, second: { section: "16/p15", excerpt: "within 60 days after the option expires" } }),
  ],
};
