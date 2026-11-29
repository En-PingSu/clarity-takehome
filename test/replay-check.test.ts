import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../src/world/load-node.js";

const replay = (run: string) => spawnSync("npx", ["tsx", "scripts/replay-first-requests.ts", `eval/runs/${run}`], { cwd: REPO_ROOT, encoding: "utf8" });

describe("scripts/replay-first-requests.ts fails on any difference (it is the evidence for the 774d4f0-dirty runs)", () => {
  it("exits 0 on a run made with this tree's B (the b-v4 dev run 809bad)", () => {
    const r = replay("run-20261129T020019-809bad");
    expect(r.stdout).toContain("10 deals, 109 pre-model tool calls compared, 0 differences");
    expect(r.status).toBe(0);
  }, 120_000);
  it("exits 1 on a run made with a different B (b-v3's dev run 7ce0b3: its T11 plan facts quoted the messages)", () => {
    const r = replay("run-20261128T203305-7ce0b3");
    expect(r.stdout).toMatch(/plan event: recorded/);
    expect(r.stderr).toContain("replay check FAILED");
    expect(r.status).toBe(1);
  }, 120_000);
});
