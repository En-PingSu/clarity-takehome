import { describe, expect, it } from "vitest";
import { agentName, runName, shortRunName, splitName } from "../src/worker/run-labels.js";

describe("reviewer-facing run names", () => {
  const visible = [
    { run_id: "run-a", system: "B", split: "visible-test", started_at: "2026-11-29T02:03:12.000Z" },
    { run_id: "run-b", system: "B", split: "visible-test", started_at: "2026-11-29T02:11:51.000Z" },
    { run_id: "run-c", system: "B", split: "visible-test", started_at: "2026-11-29T02:20:41.000Z" },
  ];

  it("turns opaque identifiers into split, ordinal and date", () => {
    expect(runName(visible[1], visible)).toBe("Visible test · run 2 of 3 · Nov 29 UTC");
    expect(shortRunName(visible[1], visible)).toBe("Visible\n2 of 3");
  });

  it("names the two unseen holdouts and plain agent roles", () => {
    expect(splitName({ split: "holdout", source_set: "holdout-1-ts" })).toBe("Holdout 1 (unseen, pre-registered)");
    expect(splitName({ split: "holdout", source_set: "holdout-2-ts" })).toBe("Holdout 2 (unseen)");
    expect(splitName({ split: "holdout" })).toBe("Holdout (unseen)");
    expect(agentName("B")).toBe("Deal Monitor agent (submitted)");
  });

  it("counts run ordinals within one holdout, not across both", () => {
    const runs = [
      { run_id: "h1", system: "B", split: "holdout", source_set: "holdout-1-ts", started_at: "2026-11-29T04:33:59Z" },
      { run_id: "h2", system: "B", split: "holdout", source_set: "holdout-2-ts", started_at: "2026-11-29T06:47:07Z" },
    ];
    expect(runName(runs[1], runs)).toBe("Holdout 2 (unseen) · Nov 29 UTC");
    expect(shortRunName(runs[0], runs)).toBe("Holdout 1");
  });

  it("numbers repeated runs on any split and names mock checks apart from real runs", () => {
    const dev = [
      { run_id: "d1", system: "B", split: "dev", started_at: "2026-11-28T01:00:00Z" },
      { run_id: "d2", system: "B", split: "dev", started_at: "2026-11-28T02:00:00Z" },
    ];
    expect(shortRunName(dev[0], dev)).toBe("Development set\n1 of 2");
    const real = { run_id: "h", system: "B", split: "holdout", source_set: "holdout-1-ts", started_at: "2026-11-29T04:33:59Z" };
    const mock = { ...real, run_id: "m", system: "B-mock" };
    expect(runName(mock, [real, mock])).toBe("Mock check · Holdout 1 (unseen, pre-registered) · Nov 29 UTC");
    expect(runName(real, [real, mock])).toBe("Holdout 1 (unseen, pre-registered) · Nov 29 UTC");
  });

  it("names a run of the variant with the advisory draft check apart from the submitted agent's run on the same day", () => {
    const real = { run_id: "v", system: "B", split: "visible-test", started_at: "2026-12-15T00:02:57Z" };
    const variant = { ...real, run_id: "w", system: "B-draftcheck" };
    expect(runName(variant, [real, variant])).toBe("With the draft check · Visible test · Dec 15 UTC");
    expect(runName(real, [real, variant])).toBe("Visible test · Dec 15 UTC");
    expect(agentName("B-draftcheck")).toBe("Deal Monitor agent with the advisory draft check (off by default)");
    expect(agentName("B-draftcheck")).not.toContain("ablation");
  });
});
