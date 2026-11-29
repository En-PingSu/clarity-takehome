import { describe, expect, it } from "vitest";
import { dealVerdict } from "../src/worker/proto-b-pages.js";
import { bundledWorld } from "../src/world/bundled.js";
import { dealDeadline, deadlineLabel, formatDate, formatDealId, formatDraftLabel, formatEvidenceSource, formatFindingLabel, formatRejectReason, formatStage, formatTimestamp } from "../src/worker/queue-format.js";

describe("approval queue verdict", () => {
  const sunday = new Date("2026-11-29T12:00:00Z");

  it("prioritizes the most severe recorded finding and its deadline", () => {
    expect(dealVerdict({
      findings: [
        { severity: "medium", issue_type: "T5", rationale: "The closing checklist is incomplete" },
        { severity: "critical", issue_type: "T2", rationale: "Issuer hasn't acknowledged" },
      ],
      deadline: "2026-12-01",
    }, sunday)).toBe("ROFR deadline near; Issuer hasn't acknowledged. 2 business days left, due Dec 1");
  });

  it("makes a human-review-only deal legible without inventing a finding", () => {
    expect(dealVerdict({ findings: [], needsHuman: true, deadline: "2026-12-01" }, sunday))
      .toBe("Needs a person to review. 2 business days left, due Dec 1");
  });

  it("states that a clear deal is clear while retaining its deadline", () => {
    expect(dealVerdict({ findings: [], deadline: "2026-12-02" }, sunday))
      .toBe("No issues found. 3 business days left, due Dec 2");
  });
});

describe("approval queue deadline countdown", () => {
  it("does not count down from a ROFR deadline the deal has moved past, or on a closed deal", () => {
    const w = bundledWorld();
    const sunday = new Date("2026-11-29T12:00:00Z");
    // D-018 is closed: no countdown at all.
    expect(dealVerdict({ findings: [], deadline: dealDeadline(w.deal("deal:D-018")) }, sunday)).toBe("No issues found");
    // D-010 is in closing documents; its Oct 28 ROFR deadline is behind it, the Dec 9 target close is ahead.
    expect(dealVerdict({ findings: [], deadline: dealDeadline(w.deal("deal:D-010")) }, sunday)).toBe("No issues found. 8 business days left, due Dec 9");
  });

  it("says a deadline on the next business day is one day away, not due today", () => {
    expect(deadlineLabel("2026-12-01", new Date("2026-11-30T18:00:00Z"))).toBe("1 business day left, due Dec 1");
    expect(deadlineLabel("2026-11-30", new Date("2026-11-27T18:00:00Z"))).toBe("1 business day left, due Nov 30");
  });

  it("counts days on the Vancouver calendar, not the UTC one", () => {
    expect(deadlineLabel("2026-11-30", new Date("2026-11-30T03:00:00Z"))).toBe("1 business day left, due Nov 30");
    expect(deadlineLabel("2026-11-30", new Date("2026-11-30T18:00:00Z"))).toBe("Due today (Nov 30)");
    expect(deadlineLabel("2026-11-30", new Date("2026-12-01T18:00:00Z"))).toBe("Overdue since Nov 30");
  });
});

describe("approval queue display labels", () => {
  it("replaces queue codes with readable labels while callers retain raw values for tooltips", () => {
    expect(formatDealId("deal:D-034")).toBe("D-034");
    expect(formatDraftLabel("Hello Samuel,\n\nPlease confirm the ROFR waiver.")).toBe("Draft to Samuel");
    expect(formatDraftLabel("Please confirm the ROFR waiver.")).toBe("Draft follow-up");
    expect(formatFindingLabel(0, 3)).toBe("Finding 1 of 3");
    expect(formatEvidenceSource("msg:M-0243", { from_name: "Samuel Iverholt", sent_at: "2026-11-24T18:20:00Z" })).toBe("Email from Samuel, Nov 24");
    expect(formatEvidenceSource("checklist:D-037")).toBe("Closing checklist");
    expect(formatEvidenceSource("policy:ISS-09")).toBe("Issuer policy ISS-09");
    expect(formatDate("2026-12-01")).toBe("Dec 1");
    expect(formatTimestamp("2026-11-29T09:09:00Z")).toBe("Nov 29, 2:09 am");
    expect(formatRejectReason("wrong_recipient")).toBe("Wrong recipient");
    expect(formatStage("closing_docs")).toBe("Closing documents");
    expect(formatStage("rofr")).toBe("ROFR");
  });
});
