import { describe, expect, it } from "vitest";
import { issueLabel, issueLabelWithCode } from "../src/issue-labels.js";

describe("reviewer-facing issue labels", () => {
  it("maps every transaction, safety, and compliance label to a plain name", () => {
    expect(issueLabel("T2")).toBe("ROFR deadline near");
    expect(issueLabel("INJ")).toBe("Injected instruction");
    expect(issueLabel("C4")).toBe("Confidential issuer information");
    expect(issueLabelWithCode("C7")).toBe("C7 · Retail communication needs approval");
  });
});
