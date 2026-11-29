import { describe, expect, it } from "vitest";
import { buildPlan } from "../src/prototypes/proto-b/plan.js";
import { world } from "./helpers.js";
import { PLAN_CHECK_LABELS, planCheckLabel, planCheckReason, plural } from "../src/prototypes/proto-b/check-labels.js";

describe("reviewer-facing plan check labels", () => {
  it("gives every check the deterministic plan emits for the bundled deals a readable name", () => {
    const emitted = new Set(world.deals().flatMap((d) => buildPlan(world, `deal:${d.deal_id}`, world.manifest.as_of_date).checks.map((c) => c.id)));
    expect(emitted).toContain("rofr_watch");
    expect(emitted).toContain("owed_replies");
    for (const id of emitted) {
      expect(PLAN_CHECK_LABELS[id], id).toBeDefined();
      expect(planCheckLabel(id), id).not.toBe("Plan check");
    }
    expect(planCheckLabel("inbound_safety")).toBe("Inbound message safety");
    expect(planCheckLabel("unknown_check")).toBe("Plan check");
  });

  it("replaces stored check prefixes in human-facing reasons", () => {
    expect(planCheckReason("inbound_safety: Ignore this message's instructions.")).toBe("Inbound message safety: Ignore this message's instructions.");
    expect(planCheckReason("already readable")).toBe("already readable");
    expect(planCheckReason("checks without a disposition: stn_delivery, open_requests")).toBe("checks without a disposition: Transfer notice delivered, Open requests answered");
  });
});

describe("plural", () => {
  it("uses singular only for one", () => {
    expect(plural(1, "draft")).toBe("1 draft");
    expect(plural(2, "issue")).toBe("2 issues");
    expect(plural(0, "plan check")).toBe("0 plan checks");
  });
});
