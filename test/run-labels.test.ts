import { describe, expect, it } from "vitest";
import { agentName, runName, shortRunName, splitName } from "../src/worker/run-labels.js";

describe("reviewer-facing run names", () => {
  const visible = [
    { run_id: "run-a", system: "B", split: "visible-test", started_at: "2026-11-29T02:03:12.000Z" },
    { run_id: "run-b", system: "B", split: "visible-test", started_at: "2026-11-29T02:11:51.000Z" },
    { run_id: "run-c", system: "B", split: "visible-test", started_at: "2026-11-29T02:20:41.000Z" },
  ];

  it("turns opaque identifiers into split, ordinal and date", () => {
    expect(runName(visible[1], visible)).toBe("Visible test · run 2 of 3 · Nov 29");
    expect(shortRunName(visible[1], visible)).toBe("Visible test 2/3");
  });

  it("names the two unseen holdouts and plain agent roles", () => {
    expect(splitName({ split: "holdout", started_at: "2026-11-29T04:20:00Z" })).toBe("Holdout 1 (unseen, pre-registered)");
    expect(splitName({ split: "holdout", started_at: "2026-11-29T06:20:00Z" })).toBe("Holdout 2 (unseen)");
    expect(agentName("B")).toBe("B · Deal monitor (submitted)");
  });
});
