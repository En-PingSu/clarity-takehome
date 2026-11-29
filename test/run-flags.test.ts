import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseArgs, parseMaxTotalUsd } from "../scripts/lib/common.js";
import { REPO_ROOT } from "../src/world/load-node.js";

describe("--max-total-usd refuses a value that would switch the task cap off (review N4)", () => {
  it("parses a positive number and treats an absent flag as no cap", () => {
    expect(parseMaxTotalUsd("6")).toBe(6);
    expect(parseMaxTotalUsd(" 12.80 ")).toBe(12.8);
    expect(parseMaxTotalUsd(undefined)).toBeNull();
  });
  it("refuses a missing value, a non-number, a non-finite number and a value at or below 0", () => {
    expect(() => parseMaxTotalUsd(parseArgs(["--max-total-usd", "--split", "dev"]).flags["max-total-usd"])).toThrow(/no value/);
    expect(() => parseMaxTotalUsd(parseArgs(["--max-total-usd"]).flags["max-total-usd"])).toThrow(/no value/);
    for (const v of ["abc", "", " ", "NaN", "Infinity", "0", "-5", "6usd"]) expect(() => parseMaxTotalUsd(v), v).toThrow(/must be a number of US dollars above 0/);
  });
  it("scripts/run.ts exits 2 before any run starts when the value is not a number", () => {
    const r = spawnSync("npx", ["tsx", "scripts/run.ts", "--prototype", "baseline", "--split", "dev", "--max-total-usd", "abc"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--max-total-usd must be a number");
    expect(r.stdout).not.toMatch(/baseline run-/);
  });
});
