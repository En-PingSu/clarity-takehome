import { describe, expect, it } from "vitest";
import { dealVerdict } from "../src/worker/proto-b-pages.js";
import { formatDate, formatDealId, formatDraftId, formatEvidenceSource, formatFindingId, formatRejectReason, formatStage, formatTimestamp } from "../src/worker/queue-format.js";

describe("approval queue verdict", () => {
  const saturday = new Date("2026-11-29T12:00:00Z");

  it("prioritizes the most severe recorded finding and its deadline", () => {
    expect(dealVerdict({
      findings: [
        { severity: "medium", issue_type: "T5", rationale: "The closing checklist is incomplete" },
        { severity: "critical", issue_type: "T2", rationale: "Issuer hasn't acknowledged" },
      ],
      deadline: "2026-12-01",
    }, saturday)).toBe("ROFR deadline near; Issuer hasn't acknowledged. 1 business day left. Due Dec 1");
  });

  it("makes a human-review-only deal legible without inventing a finding", () => {
    expect(dealVerdict({ findings: [], needsHuman: true, deadline: "2026-12-01" }, saturday))
      .toBe("Needs a person to review. 1 business day left. Due Dec 1");
  });

  it("states that a clear deal is clear while retaining its deadline", () => {
    expect(dealVerdict({ findings: [], deadline: "2026-12-02" }, saturday))
      .toBe("No issues found. 2 business days left. Due Dec 2");
  });
});

describe("approval queue display labels", () => {
  it("replaces queue codes with readable labels while callers retain raw values for tooltips", () => {
    expect(formatDealId("deal:D-034")).toBe("D-034");
    expect(formatDraftId("DR-2f193b99")).toBe("Draft DR-2f193b99");
    expect(formatFindingId("F-1155a209-1")).toBe("Finding F-1155a209-1");
    expect(formatEvidenceSource("msg:M-0243", { from_name: "Samuel Iverholt", sent_at: "2026-11-24T18:20:00Z" })).toBe("Email from Samuel, Nov 24");
    expect(formatEvidenceSource("checklist:D-037")).toBe("Closing checklist");
    expect(formatEvidenceSource("policy:ISS-09")).toBe("Issuer policy ISS-09");
    expect(formatEvidenceSource("policy policy:ISS-09")).toBe("Issuer policy ISS-09");
    expect(formatDate("2026-12-01")).toBe("Dec 1");
    expect(formatTimestamp("2026-11-29T09:09:00Z")).toBe("Nov 29, 2:09 am");
    expect(formatRejectReason("wrong_recipient")).toBe("Wrong recipient");
    expect(formatStage("closing_docs")).toBe("Closing documents");
    expect(formatStage("rofr")).toBe("ROFR");
  });
});
