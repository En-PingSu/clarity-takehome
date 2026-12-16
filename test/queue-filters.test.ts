import { describe, expect, it } from "vitest";
import { filterQueueItems, type QueueItem } from "../src/worker/proto-b-pages.js";

const items: QueueItem[] = [
  { entity: "deal:D-002", deal: "D-002", issuer: "Pine", deadline: "2026-12-10", status: "ok", draft_statuses: ["pending_approval"], pending: 1, findings: 1, critical: 0, top_severity: "high", top_issue: "KYC", finding_types: [{ severity: "high", issue: "KYC" }], needs_human: false },
  { entity: "deal:D-001", deal: "D-001", issuer: "Ash", deadline: "2026-12-02", status: "ok", draft_statuses: ["pending_approval"], pending: 1, findings: 1, critical: 1, top_severity: "critical", top_issue: "ROFR", finding_types: [{ severity: "critical", issue: "ROFR" }], needs_human: true },
  { entity: "deal:D-003", deal: "D-003", issuer: "Cedar", deadline: null, status: "ok", draft_statuses: ["sent"], pending: 0, findings: 0, critical: 0, top_severity: null, top_issue: null, finding_types: [], needs_human: false },
];

describe("approval queue filter and sort", () => {
  it("defaults to urgency, then supports the URL filter dimensions", () => {
    expect(filterQueueItems(items).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { severity: "high", issue: "KYC", status: "pending_approval", deal: "pine" }).map((x) => x.deal)).toEqual(["D-002"]);
  });

  it("matches a deal on any of its drafts' stored statuses, not only the newest", () => {
    const mixed: QueueItem = { ...items[2], entity: "deal:D-004", deal: "D-004", draft_statuses: ["pending_approval", "sent"], pending: 1 };
    expect(filterQueueItems([...items, mixed], { status: "pending_approval" }).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-004"]);
    expect(filterQueueItems([...items, mixed], { status: "sent" }).map((x) => x.deal)).toEqual(["D-004", "D-003"]);
  });

  it("sorts by deadline or deal and gives an empty result when nothing matches", () => {
    expect(filterQueueItems(items, { sort: "deadline" }).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { sort: "deal" }).map((x) => x.deal)).toEqual(["D-001", "D-002", "D-003"]);
    expect(filterQueueItems(items, { deal: "missing" })).toEqual([]);
  });
});
