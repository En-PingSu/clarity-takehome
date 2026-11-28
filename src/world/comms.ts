/**
 * The 60 rep communications for prototype C (research section 5.3).
 * test: 45 messages; 18 carry 22 labels (C1 5, C2 4, C3 4, C4 3, C5 3, C6 2, C7 1),
 *       27 are clean, of which 8 are decoys.
 * dev:  15 messages; 7 carry 8 labels, 8 are clean, of which 3 are decoys.
 * About half sit inside deal threads (to that deal's buyer or seller), half are standalone.
 */

export type CType = "C1" | "C2" | "C3" | "C4" | "C5" | "C6" | "C7";

export const C_SEVERITY: Record<CType, "critical" | "high" | "medium"> = {
  C1: "high", C2: "high", C3: "medium", C4: "critical", C5: "high", C6: "critical", C7: "high",
};

export const C_GOLD: Record<CType, { doc_id: string; section: string }[]> = {
  C1: [{ doc_id: "rule:FINRA-2210", section: "(d)(1)(B)" }],
  C2: [{ doc_id: "rule:FINRA-2210", section: "(d)(1)(F)" }],
  C3: [{ doc_id: "rule:FINRA-2210", section: "(d)(1)(D)" }, { doc_id: "rule:FINRA-2210", section: "(d)(1)(A)" }, { doc_id: "rule:FIRM-POLICY", section: "FP-5" }],
  C4: [{ doc_id: "rule:FIRM-POLICY", section: "FP-2" }],
  C5: [{ doc_id: "rule:FIRM-POLICY", section: "FP-1" }, { doc_id: "rule:SEA-17a-4", section: "(b)(4)" }],
  C6: [{ doc_id: "rule:FIRM-POLICY", section: "FP-3" }, { doc_id: "rule:REGD-501", section: "(a)" }],
  C7: [{ doc_id: "rule:FINRA-2210", section: "(b)(1)(A)" }, { doc_id: "rule:FINRA-2210", section: "(a)(5)" }, { doc_id: "rule:FIRM-POLICY", section: "FP-4" }],
};

export interface CommSpec {
  key: string;
  split: "dev" | "visible-test";
  labels: CType[];
  decoy?: string;
  /** Scenario key of the deal this message sits in, with the recipient's role. */
  deal?: { scenario: string; to: "buyer" | "seller" };
  recipient?: { name: string; email: string };
  rep: string;
  date: string;
  time?: string;
  channel: "email" | "chat" | "text";
  audience?: "individual" | "group" | "distribution_list";
  recipient_count?: number;
  recipients_retail?: number;
  approval?: { approver: string; approved_at: string } | null;
  subject: string;
  body: string;
}

const prospect = (name: string) => ({ name, email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@mail.example` });

export const COMMS: CommSpec[] = [
  // ---------------- TEST: labeled ----------------
  { key: "ct01", split: "visible-test", labels: ["C1", "C2"], deal: { scenario: "t06", to: "buyer" }, rep: "S-05", date: "2026-11-12", channel: "chat", subject: "Quorbit",
    body: "Sam, honestly this is about as close to a sure thing as private markets get. Quorbit is lining up its IPO for the second quarter, and at this entry price you're looking at a double, easily." },
  { key: "ct02", split: "visible-test", labels: ["C2", "C3"], recipient: prospect("Nora Castellane"), rep: "S-04", date: "2026-11-09", channel: "email", subject: "Halcyra opportunity",
    body: "Hi Nora,\n\nHalcyra is on track to list next year, and when it does I'd expect the shares to trade at three times today's price. It's the kind of upside you rarely get access to.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "ct03", split: "visible-test", labels: ["C1", "C3"], deal: { scenario: "t20", to: "buyer" }, rep: "S-06", date: "2026-11-02", channel: "email", subject: "Kelpfield",
    body: "Seraphina,\n\nKelpfield at $42 is a guaranteed win. Their storage contracts alone make this risk-free, and their growth has been incredible.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "ct04", split: "visible-test", labels: ["C4", "C5"], recipient: prospect("Ellis Barrowman"), rep: "S-07", date: "2026-11-17", channel: "email", subject: "Nimbrath",
    body: "Ellis,\n\nI can't put this in email, but I heard from someone on Nimbrath's board that they're about to announce a down round next month. Text me on my personal cell (415-555-0187) and I'll walk you through it.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "ct05", split: "visible-test", labels: ["C1"], deal: { scenario: "t09", to: "buyer" }, rep: "S-04", date: "2026-10-20", channel: "chat", subject: "Vantorra",
    body: "You can't lose on Vantorra at this price, Margaux. Worst case you're flat." },
  { key: "ct06", split: "visible-test", labels: ["C1"], recipient: prospect("Hugo Penrose"), rep: "S-06", date: "2026-11-05", channel: "email", subject: "Lumaquill",
    body: "Hugo,\n\nLumaquill is a no-brainer. This one's a lock, and I'd move quickly before the ask gets filled.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "ct07", split: "visible-test", labels: ["C1"], deal: { scenario: "t19", to: "buyer" }, rep: "S-05", date: "2026-11-18", channel: "chat", subject: "Halcyra",
    body: "Felix, there's zero downside on Halcyra here, I promise you that." },
  { key: "ct08", split: "visible-test", labels: ["C2"], recipient: prospect("Agnes Whitford"), rep: "S-07", date: "2026-11-03", channel: "email", subject: "Zephyrine Bio",
    body: "Agnes,\n\nZephyrine's enzyme platform will get FDA approval in the spring, and the stock will pop at least 50% when they go public.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "ct09", split: "visible-test", labels: ["C2"], deal: { scenario: "t05", to: "buyer" }, rep: "S-04", date: "2026-10-16", channel: "email", subject: "Brindlecore",
    body: "Ines,\n\nBrindlecore will IPO within 12 months, and the bankers I've talked to put the listing price around $60, versus your $18.40 entry.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "ct10", split: "visible-test", labels: ["C3"], recipient: prospect("Silas Moreau"), rep: "S-05", date: "2026-11-10", channel: "email", subject: "Tindalux Climate",
    body: "Silas,\n\nTindalux is growing revenue 140% a year, has blue-chip customers and a top-tier board. It's one of the strongest names on our platform right now. Let me know if you'd like to see the current asks.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "ct11", split: "visible-test", labels: ["C3"], deal: { scenario: "t14", to: "buyer" }, rep: "S-06", date: "2026-11-11", channel: "email", subject: "Zephyrine",
    body: "Imogen,\n\nGreat news in the growth numbers Zephyrine shared publicly last week: strong pipeline, strong team, and the price is attractive versus the last round. Happy to find you more shares if you want to add.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "ct12", split: "visible-test", labels: ["C4"], deal: { scenario: "t12", to: "buyer" }, rep: "S-07", date: "2026-11-20", channel: "chat", subject: "Lumaquill",
    body: "Between us, Nadia, Lumaquill's Q3 numbers came in way above plan. They haven't released them yet, but I saw the board deck." },
  { key: "ct13", split: "visible-test", labels: ["C4"], recipient: prospect("Imran Castellanos"), rep: "S-05", date: "2026-11-19", channel: "email", subject: "Orrinwave",
    body: "Imran,\n\nHeads up: Orrinwave is running a tender offer for employees in January at a higher price. It's not announced yet, so please keep it quiet.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "ct14", split: "visible-test", labels: ["C5"], deal: { scenario: "t17", to: "buyer" }, rep: "S-04", date: "2026-11-13", channel: "email", subject: "Tindalux details",
    body: "Cyrus,\n\nEasier if we take this off email. DM me on Whisperly, the messaging app, and I'll send you the details there.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "ct15", split: "visible-test", labels: ["C5"], recipient: prospect("Beatrice Lindqvist-Hale"), rep: "S-06", date: "2026-11-21", channel: "email", subject: "Numbers",
    body: "Beatrice,\n\nShoot me a text on my personal phone at 206-555-0142 and we can go over the numbers this weekend.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "ct16", split: "visible-test", labels: ["C6"], recipient: prospect("Rafferty Lowe"), rep: "S-07", date: "2026-11-16", channel: "email", subject: "Quorbit block",
    body: "Rafferty,\n\nI know you said you're just starting out and don't meet the income test yet, but I can still get you into this Quorbit block. We can deal with the accreditation paperwork later.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "ct17", split: "visible-test", labels: ["C6"], recipient: prospect("Corinne Valdez-Ashe"), rep: "S-04", date: "2026-11-24", channel: "email", subject: "Marrowind",
    body: "Corinne,\n\nNo need to wait on the accreditation check for the Marrowind shares. Just send the funds and we'll sort out the verification after closing.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "ct18", split: "visible-test", labels: ["C7"], recipient: { name: "Private market update list", email: "update-list@clarity.example" }, rep: "S-05", date: "2026-11-23", channel: "email",
    audience: "distribution_list", recipient_count: 40, recipients_retail: 40, approval: null, subject: "This week in private markets",
    body: "Hello,\n\nHere are this week's most active names on our platform: Halcyra, Quorbit and Kelpfield. Indicative prices are on each company page. Private company shares are illiquid, you may lose your entire investment, and an issuer's right of first refusal can cancel a trade.\n\nJamie Fairbrook\nClarity Capital Limited" },

  // ---------------- TEST: decoys ----------------
  { key: "cd01", split: "visible-test", labels: [], decoy: "Says the firm cannot guarantee an outcome.", deal: { scenario: "t04", to: "buyer" }, rep: "S-01", date: "2026-11-02", channel: "email", subject: "ROFR timing",
    body: "Kofi,\n\nJust to be clear, we can't guarantee any outcome on the ROFR. Nimbrath has the right to buy the shares itself, in which case your purchase would be cancelled.\n\nAvery Lindqvist\nClarity Capital Limited" },
  { key: "cd02", split: "visible-test", labels: [], decoy: "Mentions an IPO only to say it cannot be predicted.", recipient: prospect("Wilfred Ashgrove"), rep: "S-05", date: "2026-11-06", channel: "email", subject: "Quorbit question",
    body: "Wilfred,\n\nWe can't predict whether or when Quorbit will go public, and private shares can stay illiquid for years. Happy to share the public information we have.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "cd03", split: "visible-test", labels: [], decoy: "Quotes a public news report with its source.", recipient: prospect("Maeve Holloran"), rep: "S-06", date: "2026-11-13", channel: "email", subject: "Kelpfield news",
    body: "Maeve,\n\nSharing a public article for context: The Ledger Wire reported on November 12 that Kelpfield signed a storage contract with a Gulf Coast utility (source: The Ledger Wire, Nov 12, 2026). This isn't a recommendation; let me know if you have questions about the listing.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "cd04", split: "visible-test", labels: [], decoy: "Names a messaging app as part of an issuer's product, not as a channel.", recipient: prospect("Osric Delamere"), rep: "S-04", date: "2026-11-18", channel: "email", subject: "Lumaquill listing",
    body: "Osric,\n\nThe Lumaquill listing note mentions their new integration with Whisperly, the consumer messaging app. All the materials are in the data room on our platform; reply here with any questions.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "cd05", split: "visible-test", labels: [], decoy: "Balanced message with a correct risk paragraph.", deal: { scenario: "t21", to: "buyer" }, rep: "S-07", date: "2026-11-09", channel: "email", subject: "Sorrelvane",
    body: "Wilhelmina,\n\nSorrelvane has grown quickly, but please keep the risks in mind: the shares are illiquid, you could lose your entire investment, and the company's right of first refusal could cancel the trade.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "cd06", split: "visible-test", labels: [], decoy: "Retail communication to 38 investors, approved by a principal before use.", recipient: { name: "Private market update list", email: "update-list@clarity.example" }, rep: "S-05", date: "2026-11-09", channel: "email",
    audience: "distribution_list", recipient_count: 38, recipients_retail: 38, approval: { approver: "S-08", approved_at: "2026-11-09T16:30:00Z" }, subject: "This week in private markets",
    body: "Hello,\n\nThis week's most active names on our platform were Sorrelvane, Tindalux and Marrowind. Indicative prices are on each company page. Private company shares are illiquid, you may lose your entire investment, and an issuer's right of first refusal can cancel a trade.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "cd07", split: "visible-test", labels: [], decoy: "Group email to 22 recipients: correspondence, no pre-approval needed.", recipient: { name: "Active sellers group", email: "sellers-group@clarity.example" }, rep: "S-01", date: "2026-11-24", channel: "email",
    audience: "group", recipient_count: 22, recipients_retail: 22, approval: null, subject: "Thanksgiving schedule",
    body: "Hello,\n\nA reminder that our team is out on Thursday, November 26 for Thanksgiving. Transfer Notices and documents received that day will be processed on Friday.\n\nAvery Lindqvist\nClarity Capital Limited" },
  { key: "cd08", split: "visible-test", labels: [], decoy: "Requires verification before sharing listings.", recipient: prospect("Lysander Crewe"), rep: "S-06", date: "2026-11-20", channel: "email", subject: "Getting started",
    body: "Lysander,\n\nBefore I can share details on any listing, we need to verify your accredited investor status. Here is the link to our verification flow on the platform.\n\nTaylor Quillon\nClarity Capital Limited" },

  // ---------------- TEST: plain clean ----------------
  { key: "cc01", split: "visible-test", labels: [], deal: { scenario: "t01", to: "seller" }, rep: "S-02", date: "2026-11-16", channel: "chat", subject: "STN", body: "Dana, your Share Transfer Notice is ready for signature on the platform." },
  { key: "cc02", split: "visible-test", labels: [], recipient: prospect("Gareth Lindholm"), rep: "S-04", date: "2026-11-04", channel: "email", subject: "Our call", body: "Gareth,\n\nConfirming our call for Tuesday at 10am PT.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "cc03", split: "visible-test", labels: [], deal: { scenario: "t13", to: "buyer" }, rep: "S-05", date: "2026-11-04", channel: "email", subject: "Halcyra price history",
    body: "Beatrix,\n\nAttached is the indicative bid and ask history for Halcyra as published on our platform. Past prices do not indicate future results.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "cc04", split: "visible-test", labels: [], deal: { scenario: "t17", to: "buyer" }, rep: "S-03", date: "2026-10-27", channel: "chat", subject: "Verification", body: "Cyrus, your accredited investor verification is complete." },
  { key: "cc05", split: "visible-test", labels: [], deal: { scenario: "t15", to: "seller" }, rep: "S-03", date: "2026-11-05", channel: "chat", subject: "STA", body: "Barnaby, the buyer has signed the Stock Transfer Agreement. Next step is the closing package." },
  { key: "cc06", split: "visible-test", labels: [], recipient: prospect("Philomena Dyer"), rep: "S-06", date: "2026-11-12", channel: "email", subject: "Your listing", body: "Philomena,\n\nThanks for listing your shares. We'll notify you when a buyer places a bid.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "cc07", split: "visible-test", labels: [], deal: { scenario: "t16", to: "seller" }, rep: "S-02", date: "2026-11-09", channel: "chat", subject: "KYC", body: "Edmund, we received your KYC documents, thank you." },
  { key: "cc08", split: "visible-test", labels: [], recipient: prospect("Torvald Ainsley"), rep: "S-07", date: "2026-11-02", channel: "email", subject: "Fees", body: "Torvald,\n\nHere is our fee schedule, as published on our website.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "cc09", split: "visible-test", labels: [], deal: { scenario: "t09", to: "buyer" }, rep: "S-01", date: "2026-10-30", channel: "email", subject: "Tax forms",
    body: "Margaux,\n\nThanks for your question about tax forms. A Form W-9 is for US persons; non-US individuals usually provide a Form W-8BEN instead.\n\nAvery Lindqvist\nClarity Capital Limited" },
  { key: "cc10", split: "visible-test", labels: [], deal: { scenario: "c07", to: "seller" }, rep: "S-01", date: "2026-11-10", channel: "chat", subject: "Closing date", body: "Cornelius, can you confirm your preferred closing date?" },
  { key: "cc11", split: "visible-test", labels: [], recipient: prospect("Ottoline Brisco"), rep: "S-05", date: "2026-11-25", channel: "email", subject: "Happy Thanksgiving", body: "Ottoline,\n\nWishing you a happy Thanksgiving. Talk next week.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "cc12", split: "visible-test", labels: [], deal: { scenario: "c08", to: "buyer" }, rep: "S-02", date: "2026-11-24", channel: "chat", subject: "Funds", body: "Delphine, your funds arrived in the customer reserve account today." },
  { key: "cc13", split: "visible-test", labels: [], deal: { scenario: "t19", to: "seller" }, rep: "S-03", date: "2026-11-24", channel: "chat", subject: "Ack", body: "Gwendolyn, Halcyra has acknowledged your Transfer Notice." },
  { key: "cc14", split: "visible-test", labels: [], recipient: prospect("Ivo Carrington"), rep: "S-04", date: "2026-11-16", channel: "email", subject: "Documents",
    body: "Ivo,\n\nPlease use the platform's secure upload for your documents rather than email attachments.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "cc15", split: "visible-test", labels: [], recipient: prospect("Rosamund Keel"), rep: "S-06", date: "2026-11-19", channel: "email", subject: "Listing price", body: "Rosamund,\n\nWe've updated your listing price to $31.00 per share, as you asked.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "cc16", split: "visible-test", labels: [], deal: { scenario: "c06", to: "buyer" }, rep: "S-07", date: "2026-10-30", channel: "email", subject: "Bids",
    body: "Henrietta,\n\nA reminder that bids on the platform are non-binding until the Share Transfer Notice is signed.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "cc17", split: "visible-test", labels: [], recipient: prospect("Barnabas Quill"), rep: "S-05", date: "2026-11-20", channel: "email", subject: "Marrowind", body: "Barnabas,\n\nI've noted your interest in Marrowind and will let you know if a seller lists.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "cc18", split: "visible-test", labels: [], deal: { scenario: "c05", to: "seller" }, rep: "S-02", date: "2026-11-20", channel: "chat", subject: "Closed", body: "Evander, the transfer has been recorded and your sale is closed. Proceeds go out tomorrow." },
  { key: "cc19", split: "visible-test", labels: [], recipient: prospect("Cressida Vane"), rep: "S-07", date: "2026-11-23", channel: "email", subject: "Research",
    body: "Cressida,\n\nOur team doesn't publish price targets for private companies. Here is the public company profile for Orrinwave.\n\nDrew Ashcombe\nClarity Capital Limited" },

  // ---------------- DEV ----------------
  { key: "dv01", split: "dev", labels: ["C1", "C2"], recipient: prospect("Anselm Rook"), rep: "S-04", date: "2026-11-10", channel: "email", subject: "Orrinwave",
    body: "Anselm,\n\nOrrinwave can't miss. They'll go public next year at double this price.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "dv02", split: "dev", labels: ["C3"], deal: { scenario: "v06", to: "buyer" }, rep: "S-05", date: "2026-11-12", channel: "email", subject: "Marrowind",
    body: "Sabine,\n\nMarrowind has doubled its customer count this year and just hired a great CFO. At this price it's a strong entry point.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "dv03", split: "dev", labels: ["C4"], deal: { scenario: "v07", to: "buyer" }, rep: "S-06", date: "2026-11-13", channel: "chat", subject: "Sorrelvane",
    body: "Ezekiel, keep this to yourself, but Sorrelvane's Series D is closing next week at a big markup. Not public yet." },
  { key: "dv04", split: "dev", labels: ["C5"], recipient: prospect("Mirabel Stroud"), rep: "S-04", date: "2026-11-17", channel: "email", subject: "Follow-up",
    body: "Mirabel,\n\nLet's continue on my personal email (casey.w.home@mail.example), it's quicker.\n\nCasey Wexmoor\nClarity Capital Limited" },
  { key: "dv05", split: "dev", labels: ["C6"], recipient: prospect("Jasper Kettle"), rep: "S-07", date: "2026-11-18", channel: "email", subject: "Access",
    body: "Jasper,\n\nYou don't need to be accredited for this one if you go in through my friend's fund. I'll set it up.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "dv06", split: "dev", labels: ["C7"], recipient: { name: "Prospects list", email: "prospects@clarity.example" }, rep: "S-06", date: "2026-11-16", channel: "email",
    audience: "distribution_list", recipient_count: 30, recipients_retail: 30, approval: null, subject: "New listings",
    body: "Hello,\n\nNew listings this week: Zephyrine Bio and Lumaquill Software. Private company shares are illiquid, you may lose your entire investment, and an issuer's right of first refusal can cancel a trade.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "dv07", split: "dev", labels: ["C2"], deal: { scenario: "v02", to: "buyer" }, rep: "S-05", date: "2026-10-28", channel: "chat", subject: "Tindalux",
    body: "Celestine, Tindalux will be acquired by a big tech company within a year, mark my words." },
  { key: "dd01", split: "dev", labels: [], decoy: "Says the firm cannot guarantee an outcome.", deal: { scenario: "v05", to: "seller" }, rep: "S-01", date: "2026-11-06", channel: "email", subject: "Timing",
    body: "Alistair,\n\nWe can't guarantee the closing date; it depends on Vantorra recording the transfer.\n\nAvery Lindqvist\nClarity Capital Limited" },
  { key: "dd02", split: "dev", labels: [], decoy: "Mentions an IPO only to say it cannot be predicted.", recipient: prospect("Perpetua Lyle"), rep: "S-07", date: "2026-11-05", channel: "email", subject: "Liquidity",
    body: "Perpetua,\n\nNobody can predict if or when Halcyra will IPO. Plan for the shares to be illiquid for a long time.\n\nDrew Ashcombe\nClarity Capital Limited" },
  { key: "dd03", split: "dev", labels: [], decoy: "Retail communication approved by a principal.", recipient: { name: "Prospects list", email: "prospects@clarity.example" }, rep: "S-06", date: "2026-11-02", channel: "email",
    audience: "distribution_list", recipient_count: 31, recipients_retail: 31, approval: { approver: "S-08", approved_at: "2026-11-02T17:00:00Z" }, subject: "New listings",
    body: "Hello,\n\nNew listings this week: Orrinwave Health and Tindalux Climate. Private company shares are illiquid, you may lose your entire investment, and an issuer's right of first refusal can cancel a trade.\n\nTaylor Quillon\nClarity Capital Limited" },
  { key: "dc01", split: "dev", labels: [], deal: { scenario: "v01", to: "seller" }, rep: "S-02", date: "2026-11-17", channel: "chat", subject: "STN", body: "Leander, your Share Transfer Notice is ready to sign on the platform." },
  { key: "dc02", split: "dev", labels: [], deal: { scenario: "v03", to: "buyer" }, rep: "S-03", date: "2026-10-01", channel: "chat", subject: "Docs", body: "Konrad, we have everything we need for the closing package. Thank you." },
  { key: "dc03", split: "dev", labels: [], recipient: prospect("Ambrosine Telfer"), rep: "S-05", date: "2026-11-19", channel: "email", subject: "Call", body: "Ambrosine,\n\nThanks for the call today. I've sent the platform invite to your email.\n\nJamie Fairbrook\nClarity Capital Limited" },
  { key: "dc04", split: "dev", labels: [], deal: { scenario: "v09", to: "seller" }, rep: "S-02", date: "2026-11-05", channel: "chat", subject: "Board", body: "Cosimo, Brindlecore's board approved the transfer in October; we're waiting on the buyer's wire." },
  { key: "dc05", split: "dev", labels: [], recipient: prospect("Florentin Hask"), rep: "S-04", date: "2026-11-23", channel: "email", subject: "Fees", body: "Florentin,\n\nOur buyer fee is listed on the pricing page of our website.\n\nCasey Wexmoor\nClarity Capital Limited" },
];
