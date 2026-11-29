import { describe, expect, it } from "vitest";
import { filterQueueItems, type QueueItem } from "../src/worker/proto-b-pages.js";

const items: QueueItem[] = [
  { entity: "deal:D-002", deal: "D-002", issuer: "Pine", deadline: "2026-12-10", status: "ok", draft_status: "pending_approval", pending: 1, findings: 1, critical: 0, top_severity: "high", top_issue: "KYC", needs_human: false },
  { entity: "deal:D-001", deal: "D-001", issuer: "Ash", deadline: "2026-12-02", status: "ok", draft_status: "pending_approval", pending: 1, findings: 1, critical: 1, top_severity: "critical", top_issue: "ROFR", needs_human: true },
  { entity: "deal:D-003", deal: "D-003", issuer: "Cedar", deadline: null, status: "ok", draft_status: "approved", pending: 0, findings: 0, critical: 0, top_severity: null, top_issue: null, needs_human: false },
];

describe("approval queue filter and sort", () => {
  it("defaults to urgency, then supports the URL filter dimensions", () => {
    expect(filterQueueItems(items).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { severity: "high", issue: "KYC", status: "pending_approval", deal: "pine" }).map((x) => x.deal)).toEqual(["D-002"]);
  });

  it("sorts by deadline or deal and gives an empty result when nothing matches", () => {
    expect(filterQueueItems(items, { sort: "deadline" }).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { sort: "deal" }).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { deal: "missing" })).toEqual([]);
  });
});
